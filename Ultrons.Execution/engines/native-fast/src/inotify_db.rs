use crate::dl::{cstr_to_string, data_root, home_dir, load_lib, monotonic_s, now_ms, sym};
use crate::json::Val;
use crate::sys_fs::ultron_inotify_drain;
use std::collections::{BTreeMap, HashMap, VecDeque};
use std::ffi::{c_char, c_int, c_void, CString};
use std::fs;
use std::os::unix::fs::MetadataExt;
use std::os::unix::io::RawFd;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};

const IN_MODIFY: u32 = 0x0000_0002;
const IN_CLOSE_WRITE: u32 = 0x0000_0008;
const IN_MOVED_FROM: u32 = 0x0000_0040;
const IN_MOVED_TO: u32 = 0x0000_0080;
const IN_CREATE: u32 = 0x0000_0100;
const IN_DELETE: u32 = 0x0000_0200;
const IN_DELETE_SELF: u32 = 0x0000_0400;
const WATCH_MASK: u32 = IN_CREATE | IN_CLOSE_WRITE | IN_MODIFY | IN_DELETE | IN_MOVED_FROM | IN_MOVED_TO | IN_DELETE_SELF;
const IN_NONBLOCK: c_int = 0o4000;
const IN_CLOEXEC: c_int = 0o2000000;

extern "C" {
    fn inotify_init1(flags: c_int) -> c_int;
    fn inotify_add_watch(fd: c_int, pathname: *const c_char, mask: u32) -> c_int;
    fn inotify_rm_watch(fd: c_int, wd: c_int) -> c_int;
    fn close(fd: c_int) -> c_int;
}

#[derive(Clone, Copy)]
struct SqliteFns {
    open: extern "C" fn(*const c_char, *mut *mut c_void) -> c_int,
    exec: extern "C" fn(*mut c_void, *const c_char, *const c_void, *mut c_void, *mut *mut c_char) -> c_int,
    prepare_v2: extern "C" fn(*mut c_void, *const c_char, c_int, *mut *mut c_void, *mut *const c_char) -> c_int,
    bind_text: extern "C" fn(*mut c_void, c_int, *const c_char, c_int, isize) -> c_int,
    bind_int64: extern "C" fn(*mut c_void, c_int, i64) -> c_int,
    step: extern "C" fn(*mut c_void) -> c_int,
    column_text: extern "C" fn(*mut c_void, c_int) -> *const c_char,
    column_int64: extern "C" fn(*mut c_void, c_int) -> i64,
    finalize: extern "C" fn(*mut c_void) -> c_int,
    close: extern "C" fn(*mut c_void) -> c_int,
    free: extern "C" fn(*mut c_void),
}

static SQLITE: OnceLock<Option<SqliteFns>> = OnceLock::new();
fn sq() -> Option<&'static SqliteFns> {
    SQLITE.get_or_init(|| unsafe {
        let lib = load_lib(&["libsqlite3.so.0", "libsqlite3.so"])?;
        macro_rules! s { ($n:expr) => {{ let p = sym(lib, $n); if p.is_null() { return None; } std::mem::transmute(p) }}; }
        Some(SqliteFns {
            open: s!("sqlite3_open"),
            exec: s!("sqlite3_exec"),
            prepare_v2: s!("sqlite3_prepare_v2"),
            bind_text: s!("sqlite3_bind_text"),
            bind_int64: s!("sqlite3_bind_int64"),
            step: s!("sqlite3_step"),
            column_text: s!("sqlite3_column_text"),
            column_int64: s!("sqlite3_column_int64"),
            finalize: s!("sqlite3_finalize"),
            close: s!("sqlite3_close"),
            free: s!("sqlite3_free"),
        })
    }).as_ref()
}

fn sq_exec(f: &SqliteFns, db: *mut c_void, sql: &str) -> bool {
    let Ok(cs) = CString::new(sql) else { return false };
    let mut err: *mut c_char = std::ptr::null_mut();
    let rc = (f.exec)(db, cs.as_ptr(), std::ptr::null(), std::ptr::null_mut(), &mut err);
    if !err.is_null() { (f.free)(err as *mut c_void); }
    rc == 0
}

fn is_ignored_dir(name: &str) -> bool {
    name.is_empty() || matches!(
        name.to_ascii_lowercase().as_str(),
        ".cache" | ".git" | ".venv" | "node_modules" | "__pycache__" | "target" | "cache"
    )
}

fn is_transient(name: &str) -> bool {
    let low = name.to_ascii_lowercase();
    if low.is_empty() || low.starts_with("~$") || low.starts_with(".goutputstream") { return true; }
    [".crdownload", ".part", ".tmp", ".swp", ".swx", ".lock"].iter().any(|e| low.ends_with(e))
}

#[derive(Clone)]
struct FileEntry {
    scope: String,
    name: String,
    lower_name: String,
    path: String,
    size: i64,
    modified: String,
    mtime_ns: i64,
}

pub struct InotifyState {
    fd: Option<RawFd>,
    roots: Vec<(String, PathBuf)>,
    wd_to_info: HashMap<i32, (String, PathBuf)>,
    index: BTreeMap<String, FileEntry>,
    recent: VecDeque<Val>,
    db: *mut c_void,
    db_path: PathBuf,
    writes_since_ckp: usize,
    last_ckp: f64,
    started: bool,
    last_err: String,
}

unsafe impl Send for InotifyState {}

impl InotifyState {
    pub fn new(custom_roots: Option<Vec<(String, PathBuf)>>, db_path: Option<PathBuf>) -> Self {
        let roots = custom_roots.unwrap_or_else(default_roots);
        Self {
            fd: None,
            roots,
            wd_to_info: HashMap::new(),
            index: BTreeMap::new(),
            recent: VecDeque::with_capacity(200),
            db: std::ptr::null_mut(),
            db_path: db_path.unwrap_or_else(|| data_root().join("inotify-index.sqlite")),
            writes_since_ckp: 0,
            last_ckp: 0.0,
            started: false,
            last_err: String::new(),
        }
    }

    pub fn start(&mut self) -> Val {
        if self.started && self.fd.is_some() {
            return self.status();
        }
        let fd = unsafe { inotify_init1(IN_NONBLOCK | IN_CLOEXEC) };
        if fd < 0 {
            self.last_err = "inotify_init1 failed".into();
            return Val::obj([("ok", false.into()), ("error", self.last_err.clone().into())]);
        }
        self.fd = Some(fd);
        self.init_fts5();
        let roots = self.roots.clone();
        for (scope, root) in roots {
            if root.is_dir() {
                self.add_tree(&scope, &root, 2, 1500);
            }
        }
        self.checkpoint_wal(true);
        self.started = true;
        self.status()
    }

    pub fn stop(&mut self) {
        self.checkpoint_wal(true);
        if let Some(fd) = self.fd.take() {
            for &wd in self.wd_to_info.keys() {
                unsafe { let _ = inotify_rm_watch(fd, wd); }
            }
            unsafe { let _ = close(fd); }
        }
        self.wd_to_info.clear();
        if !self.db.is_null() {
            if let Some(f) = sq() { (f.close)(self.db); }
            self.db = std::ptr::null_mut();
        }
        self.started = false;
    }

    fn init_fts5(&mut self) {
        if std::env::var("ULTRON_DISABLE_INOTIFY_FTS5").as_deref() == Ok("1") { return; }
        let Some(f) = sq() else { return; };
        if let Some(par) = self.db_path.parent() { let _ = fs::create_dir_all(par); }
        let Ok(cp) = CString::new(self.db_path.to_string_lossy().as_bytes()) else { return; };
        let mut db: *mut c_void = std::ptr::null_mut();
        if (f.open)(cp.as_ptr(), &mut db) != 0 || db.is_null() { return; }
        sq_exec(f, db, "PRAGMA journal_mode=WAL;");
        sq_exec(f, db, "PRAGMA synchronous=NORMAL;");
        sq_exec(f, db, "PRAGMA journal_size_limit=2097152;");
        sq_exec(f, db, "CREATE VIRTUAL TABLE IF NOT EXISTS file_index USING fts5(path UNINDEXED, scope UNINDEXED, name, directory UNINDEXED, size UNINDEXED, modified UNINDEXED, tokenize='unicode61');");
        sq_exec(f, db, "CREATE TABLE IF NOT EXISTS file_index_meta (path TEXT PRIMARY KEY, mtime_ns INTEGER NOT NULL);");
        self.db = db;
    }

    fn checkpoint_wal(&mut self, force: bool) {
        if self.db.is_null() { return; }
        let now = monotonic_s();
        if !force && self.writes_since_ckp < 128 && !(self.writes_since_ckp > 0 && now - self.last_ckp >= 30.0) {
            return;
        }
        if let Some(f) = sq() {
            sq_exec(f, self.db, "PRAGMA wal_checkpoint(TRUNCATE);");
            self.last_ckp = now;
            self.writes_since_ckp = 0;
        }
    }

    fn add_watch(&mut self, scope: &str, dir: &Path) -> bool {
        let Some(fd) = self.fd else { return false };
        let Ok(cs) = CString::new(dir.to_string_lossy().as_bytes()) else { return false };
        let wd = unsafe { inotify_add_watch(fd, cs.as_ptr(), WATCH_MASK) };
        if wd < 0 { return false; }
        self.wd_to_info.insert(wd, (scope.to_string(), dir.to_path_buf()));
        true
    }

    fn add_tree(&mut self, scope: &str, root: &Path, max_depth: usize, max_files: usize) {
        let mut stack = vec![(root.to_path_buf(), 0usize)];
        let mut visited = 0usize;
        while let Some((cur, depth)) = stack.pop() {
            if !self.add_watch(scope, &cur) { continue; }
            let Ok(entries) = fs::read_dir(&cur) else { continue };
            for entry in entries.flatten() {
                let p = entry.path();
                let name = entry.file_name().to_string_lossy().into_owned();
                let Ok(meta) = fs::symlink_metadata(&p) else { continue };
                if meta.file_type().is_symlink() { continue; }
                if meta.is_dir() {
                    if depth < max_depth && !is_ignored_dir(&name) {
                        stack.push((p, depth + 1));
                    }
                } else if meta.is_file() && visited < max_files {
                    self.index_add(scope, &p, Some(&meta));
                    visited += 1;
                }
            }
        }
    }

    fn index_add(&mut self, scope: &str, path: &Path, meta_opt: Option<&fs::Metadata>) {
        let name = path.file_name().and_then(|s| s.to_str()).unwrap_or("");
        if is_transient(name) { return; }
        let owned;
        let meta = match meta_opt {
            Some(m) => m,
            None => {
                let Ok(m) = fs::metadata(path) else { return; };
                owned = m;
                &owned
            }
        };
        if !meta.is_file() { return; }
        let key = path.to_string_lossy().into_owned();
        let size = meta.len() as i64;
        let mtime_s = meta.mtime();
        let mtime_ns = mtime_s.saturating_mul(1_000_000_000).saturating_add(meta.mtime_nsec());
        let modified = format!("{mtime_s}");
        let entry = FileEntry {
            scope: scope.to_string(),
            name: name.to_string(),
            lower_name: name.to_ascii_lowercase(),
            path: key.clone(),
            size,
            modified: modified.clone(),
            mtime_ns,
        };
        let unchanged = self.index.get(&key).map(|prev| prev.mtime_ns == mtime_ns && prev.size == size).unwrap_or(false);
        self.index.insert(key.clone(), entry);
        if self.db.is_null() || unchanged { return; }
        let Some(f) = sq() else { return };
        let parent = path.parent().map(|p| p.to_string_lossy().into_owned()).unwrap_or_default();
        self.db_delete(&key);
        let Ok(c_ins) = CString::new("INSERT INTO file_index(path, scope, name, directory, size, modified) VALUES (?, ?, ?, ?, ?, ?)") else { return };
        let mut stmt: *mut c_void = std::ptr::null_mut();
        if (f.prepare_v2)(self.db, c_ins.as_ptr(), -1, &mut stmt, std::ptr::null_mut()) == 0 {
            let bind_s = |idx: i32, s: &str| {
                let ok = CString::new(s).ok();
                if let Some(cs) = ok { (f.bind_text)(stmt, idx, cs.as_ptr(), -1, -1); }
            };
            bind_s(1, &key);
            bind_s(2, scope);
            bind_s(3, name);
            bind_s(4, &parent);
            (f.bind_int64)(stmt, 5, size);
            bind_s(6, &modified);
            (f.step)(stmt);
            (f.finalize)(stmt);
        }
        if let Ok(c_m) = CString::new("INSERT OR REPLACE INTO file_index_meta(path, mtime_ns) VALUES (?, ?)") {
            let mut sm: *mut c_void = std::ptr::null_mut();
            if (f.prepare_v2)(self.db, c_m.as_ptr(), -1, &mut sm, std::ptr::null_mut()) == 0 {
                if let Ok(ck) = CString::new(key.as_bytes()) { (f.bind_text)(sm, 1, ck.as_ptr(), -1, -1); }
                (f.bind_int64)(sm, 2, mtime_ns);
                (f.step)(sm);
                (f.finalize)(sm);
            }
        }
        self.writes_since_ckp += 1;
    }

    fn db_delete(&mut self, key: &str) {
        if self.db.is_null() { return; }
        let Some(f) = sq() else { return };
        for sql in ["DELETE FROM file_index WHERE path = ?", "DELETE FROM file_index_meta WHERE path = ?"] {
            if let Ok(cs) = CString::new(sql) {
                let mut stmt: *mut c_void = std::ptr::null_mut();
                if (f.prepare_v2)(self.db, cs.as_ptr(), -1, &mut stmt, std::ptr::null_mut()) == 0 {
                    if let Ok(ck) = CString::new(key.as_bytes()) { (f.bind_text)(stmt, 1, ck.as_ptr(), -1, -1); }
                    (f.step)(stmt);
                    (f.finalize)(stmt);
                }
            }
        }
    }

    fn index_remove(&mut self, path: &Path) {
        let key = path.to_string_lossy().into_owned();
        self.index.remove(&key);
        self.db_delete(&key);
        self.writes_since_ckp += 1;
    }

    pub fn drain_events(&mut self) -> Vec<Val> {
        let Some(fd) = self.fd else { return vec![]; };
        let mut buf = vec![0u8; 65536];
        let n = ultron_inotify_drain(fd, buf.as_mut_ptr(), buf.len() as i32);
        if n <= 0 { return vec![]; }
        let text = String::from_utf8_lossy(&buf[..n as usize]).into_owned();
        let mut emitted = Vec::new();
        for line in text.lines() {
            let mut parts = line.splitn(5, '\t');
            let (Some(wds), Some(_m), Some(_id), Some(kind), Some(name)) = (parts.next(), parts.next(), parts.next(), parts.next(), parts.next()) else { continue };
            let Ok(wd) = wds.parse::<i32>() else { continue };
            let Some((scope, watch_dir)) = self.wd_to_info.get(&wd).cloned() else { continue };
            if kind == "self_del" {
                self.wd_to_info.remove(&wd);
                continue;
            }
            let full_path = watch_dir.join(name);
            if kind == "dir_add" {
                if !is_ignored_dir(name) && full_path.is_dir() {
                    self.add_tree(&scope, &full_path, 1, 200);
                }
                continue;
            }
            if kind == "dir_del" { continue; }
            if matches!(kind, "saved" | "moved_in" | "created") && full_path.is_file() {
                self.index_add(&scope, &full_path, None);
            } else if kind == "deleted" {
                self.index_remove(&full_path);
            }
            let ev = Val::obj([
                ("kind", kind.into()),
                ("scope", scope.into()),
                ("name", name.into()),
                ("path", full_path.to_string_lossy().into_owned().into()),
                ("tsMs", (now_ms() as i64).into()),
            ]);
            if self.recent.len() >= 200 { self.recent.pop_front(); }
            self.recent.push_back(ev.clone());
            emitted.push(ev);
        }
        self.checkpoint_wal(false);
        emitted
    }

    pub fn search_index(&mut self, query: &str, scope: &str, limit: usize) -> Vec<Val> {
        self.drain_events();
        let needle = query.trim().to_ascii_lowercase();
        let clean_scope = if scope.trim().is_empty() { "profile".to_string() } else { scope.trim().to_ascii_lowercase() };
        let max_items = limit.clamp(1, 100);
        let tokens: Vec<String> = needle.split(|c: char| !c.is_alphanumeric() && c != '_').filter(|t| t.chars().count() >= 2).map(str::to_string).collect();

        if !self.db.is_null() && !tokens.is_empty() {
            if let Some(f) = sq() {
                let fts_q: Vec<String> = tokens.iter().take(6).map(|t| format!("\"{t}\"*")).collect();
                let fts_str = fts_q.join(" AND ");
                let sql = if clean_scope == "profile" {
                    "SELECT path, scope, name, size, modified FROM file_index WHERE name MATCH ? ORDER BY modified DESC LIMIT ?"
                } else {
                    "SELECT path, scope, name, size, modified FROM file_index WHERE name MATCH ? AND scope = ? ORDER BY modified DESC LIMIT ?"
                };
                if let Ok(cs) = CString::new(sql) {
                    let mut stmt: *mut c_void = std::ptr::null_mut();
                    if (f.prepare_v2)(self.db, cs.as_ptr(), -1, &mut stmt, std::ptr::null_mut()) == 0 {
                        if let Ok(cf) = CString::new(fts_str) { (f.bind_text)(stmt, 1, cf.as_ptr(), -1, -1); }
                        if clean_scope == "profile" {
                            (f.bind_int64)(stmt, 2, max_items as i64);
                        } else {
                            if let Ok(csc) = CString::new(clean_scope.as_bytes()) { (f.bind_text)(stmt, 2, csc.as_ptr(), -1, -1); }
                            (f.bind_int64)(stmt, 3, max_items as i64);
                        }
                        let mut fts_rows = Vec::new();
                        while (f.step)(stmt) == 100 {
                            let path_s = unsafe { cstr_to_string((f.column_text)(stmt, 0)) };
                            let scope_s = unsafe { cstr_to_string((f.column_text)(stmt, 1)) };
                            let name_s = unsafe { cstr_to_string((f.column_text)(stmt, 2)) };
                            let size_i = (f.column_int64)(stmt, 3);
                            let mod_s = unsafe { cstr_to_string((f.column_text)(stmt, 4)) };
                            let low = name_s.to_ascii_lowercase();
                            if tokens.iter().all(|t| low.contains(t)) {
                                fts_rows.push(Val::obj([("scope", scope_s.into()), ("name", name_s.into()), ("path", path_s.into()), ("size", size_i.into()), ("modified", mod_s.into())]));
                            }
                        }
                        (f.finalize)(stmt);
                        if !fts_rows.is_empty() {
                            fts_rows.truncate(max_items);
                            return fts_rows;
                        }
                    }
                }
            }
        }
        let mut rows: Vec<&FileEntry> = self.index.values().filter(|row| {
            (clean_scope == "profile" || row.scope == clean_scope)
                && (if tokens.is_empty() { needle.is_empty() || row.lower_name.contains(&needle) } else { tokens.iter().all(|t| row.lower_name.contains(t)) })
        }).collect();
        rows.sort_by(|a, b| b.modified.cmp(&a.modified));
        rows.into_iter().take(max_items).map(|r| Val::obj([("scope", r.scope.clone().into()), ("name", r.name.clone().into()), ("path", r.path.clone().into()), ("size", r.size.into()), ("modified", r.modified.clone().into())])).collect()
    }

    pub fn recent_events(&mut self, limit: usize, scope: &str) -> Vec<Val> {
        self.drain_events();
        let max_items = limit.clamp(1, 100);
        self.recent.iter().rev()
            .filter(|e| scope.is_empty() || e.get_str("scope") == Some(scope))
            .take(max_items)
            .cloned()
            .collect()
    }

    pub fn status(&self) -> Val {
        let roots: Vec<Val> = self.roots.iter().map(|(s, p)| Val::obj([("scope", s.clone().into()), ("path", p.to_string_lossy().into_owned().into())])).collect();
        let mut out = Val::obj([
            ("ok", (self.started && self.fd.is_some()).into()),
            ("backend", "linux_kernel_inotify".into()),
            ("fts5Enabled", (!self.db.is_null()).into()),
            ("fd", self.fd.unwrap_or(-1).into()),
            ("watchCount", (self.wd_to_info.len() as i64).into()),
            ("indexedFiles", (self.index.len() as i64).into()),
            ("recentEventCount", (self.recent.len() as i64).into()),
            ("roots", Val::Arr(roots)),
        ]);
        if !self.last_err.is_empty() { out.set("error", self.last_err.clone().into()); }
        out
    }
}

fn default_roots() -> Vec<(String, PathBuf)> {
    let home = home_dir();
    let cand = [
        ("downloads", home.join("Downloads")),
        ("desktop", home.join("Desktop")),
        ("documents", home.join("Documents")),
        ("ultron", home.join("ultron")),
    ];
    let out: Vec<_> = cand.into_iter().filter(|(_, p)| p.is_dir()).map(|(s, p)| (s.to_string(), p)).collect();
    if out.is_empty() { vec![("home".into(), home)] } else { out }
}

static INOTIFY: OnceLock<Mutex<InotifyState>> = OnceLock::new();
fn watcher() -> &'static Mutex<InotifyState> {
    INOTIFY.get_or_init(|| Mutex::new(InotifyState::new(None, None)))
}

pub fn ensure_started() -> Val {
    let Ok(mut w) = watcher().lock() else { return Val::obj([("ok", false.into())]); };
    w.start()
}

pub fn stop_watcher() {
    if let Ok(mut w) = watcher().lock() { w.stop(); }
}

pub fn inotify_fd() -> Option<RawFd> {
    watcher().lock().ok().and_then(|w| w.fd)
}

pub fn drain_background_events() -> Vec<Val> {
    let Ok(mut w) = watcher().lock() else { return vec![]; };
    w.drain_events()
}

pub fn cmd_inotify_status() -> Val {
    ensure_started()
}

pub fn cmd_inotify_events(args: &Val) -> Val {
    let Ok(mut w) = watcher().lock() else { return Val::obj([("ok", false.into())]); };
    if !w.started { w.start(); }
    let limit = args.get_i64("limit").unwrap_or(25) as usize;
    let scope = args.get_str("scope").unwrap_or("");
    let evs = w.recent_events(limit, scope);
    Val::obj([("ok", true.into()), ("backend", "linux_kernel_inotify".into()), ("count", (evs.len() as i64).into()), ("events", Val::Arr(evs))])
}

pub fn cmd_file_index_search(args: &Val) -> Val {
    let Ok(mut w) = watcher().lock() else { return Val::obj([("ok", false.into())]); };
    if !w.started { w.start(); }
    let q = args.get_str("query").unwrap_or("");
    let scope = args.get_str("scope").unwrap_or("profile");
    let limit = args.get_i64("limit").unwrap_or(20) as usize;
    let rows = w.search_index(q, scope, limit);
    Val::obj([("ok", true.into()), ("backend", "linux_kernel_inotify_index".into()), ("count", (rows.len() as i64).into()), ("files", Val::Arr(rows))])
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    #[test]
    fn fts5_inotify_transient_filter_and_search() {
        let nanos = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos();
        let dir = std::env::temp_dir().join(format!("ultron-rust-inotify-{nanos}"));
        fs::create_dir_all(&dir).unwrap();
        let db_p = dir.join("idx.sqlite");
        let mut w = InotifyState::new(Some(vec![("downloads".into(), dir.clone())]), Some(db_p));
        let st = w.start();
        assert_eq!(st.get_bool("ok"), Some(true));
        fs::write(dir.join("archive.zip.crdownload"), b"partial").unwrap();
        let ev1 = w.drain_events();
        assert_eq!(ev1.len(), 0);
        fs::write(dir.join("invoice_ultron_2026_final.pdf"), b"%PDF-1.4").unwrap();
        std::thread::sleep(std::time::Duration::from_millis(20));
        let ev2 = w.drain_events();
        assert!(ev2.iter().any(|e| e.get_str("name") == Some("invoice_ultron_2026_final.pdf") && e.get_str("kind") == Some("saved")));
        let hits = w.search_index("invoice ultron", "downloads", 10);
        assert!(hits.iter().any(|h| h.get_str("name") == Some("invoice_ultron_2026_final.pdf")));

        let sensitive_named = ["id_rsa", ".env", "server.pem", "credentials.json", "secret.txt", "private.key", "api_token.json"];
        for name in sensitive_named {
            fs::write(dir.join(name), b"data").unwrap();
        }
        std::thread::sleep(std::time::Duration::from_millis(20));
        let ev3 = w.drain_events();
        for name in sensitive_named {
            assert!(ev3.iter().any(|e| e.get_str("name") == Some(name)), "expected watcher event for {name}");
            assert!(w.index.keys().any(|p| p.ends_with(name)), "expected index entry for {name}");
        }
        w.stop();
        let _ = fs::remove_dir_all(&dir);
    }
}

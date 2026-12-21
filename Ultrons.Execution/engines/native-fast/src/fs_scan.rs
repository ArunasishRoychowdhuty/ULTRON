use std::{collections::HashSet, fs, path::Path, slice, time::UNIX_EPOCH};

fn json_esc(s: &str) -> String {
    let mut out = String::with_capacity(s.len() + 4);
    for ch in s.chars() {
        match ch {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\n' | '\r' | '\t' => out.push(' '),
            c if (c as u32) < 0x20 => {}
            c => out.push(c),
        }
    }
    out
}

fn write_str(s: &str, out_buf: *mut u8, out_cap: i32) -> i32 {
    let b = s.as_bytes();
    if out_buf.is_null() || b.len() >= out_cap.max(0) as usize {
        return -(b.len() as i32 + 1);
    }
    let dst = unsafe { slice::from_raw_parts_mut(out_buf, out_cap as usize) };
    dst[..b.len()].copy_from_slice(b);
    dst[b.len()] = 0;
    b.len() as i32
}

fn is_user_sensitive(name: &str) -> bool {
    let low = name.to_ascii_lowercase();
    low == ".env"
        || low.starts_with(".env.")
        || low.contains("id_rsa")
        || low.contains("id_ed25519")
        || [".pem", ".pfx", ".p12", ".key", ".secret"].iter().any(|e| low.ends_with(e))
}

fn is_code_sensitive(name: &str) -> bool {
    let low = name.to_ascii_lowercase();
    is_user_sensitive(name)
        || low.contains("secret")
        || low.contains("credential")
        || low.contains("token")
        || low.contains("private")
}

fn mtime_ms(meta: &fs::Metadata) -> u64 {
    meta.modified().ok().and_then(|t| t.duration_since(UNIX_EPOCH).ok()).map(|d| d.as_millis() as u64).unwrap_or(0)
}

/// Scans XDG .desktop directories in Rust and emits JSON array of { name, target, source }.
#[no_mangle]
pub extern "C" fn ultron_scan_desktop_apps(dirs_nl: *const u8, dirs_len: i32, out_buf: *mut u8, out_cap: i32) -> i32 {
    if dirs_nl.is_null() || dirs_len <= 0 { return write_str("[]", out_buf, out_cap); }
    let dirs_str = std::str::from_utf8(unsafe { slice::from_raw_parts(dirs_nl, dirs_len as usize) }).unwrap_or("");
    let mut seen: HashSet<String> = HashSet::new();
    let mut rows: Vec<(String, String, String)> = Vec::new();

    for dir in dirs_str.lines().map(str::trim).filter(|s| !s.is_empty()) {
        let Ok(rd) = fs::read_dir(dir) else { continue; };
        for ent in rd.flatten() {
            let Ok(ft) = ent.file_type() else { continue; };
            if !ft.is_file() && !ft.is_symlink() { continue; }
            let fname = ent.file_name();
            let Some(name_s) = fname.to_str() else { continue; };
            if !name_s.ends_with(".desktop") { continue; }
            let Ok(raw) = fs::read_to_string(ent.path()) else { continue; };
            let (mut hidden, mut app_name, mut exec_val) = (false, "", "");
            for line in raw.lines() {
                let l = line.trim();
                if l == "NoDisplay=true" || l == "Hidden=true" { hidden = true; break; }
                if app_name.is_empty() { if let Some(v) = l.strip_prefix("Name=") { app_name = v.trim(); } }
                if exec_val.is_empty() { if let Some(v) = l.strip_prefix("Exec=") { exec_val = v.trim(); } }
            }
            if hidden || app_name.is_empty() || exec_val.is_empty() { continue; }
            let cmd = exec_val
                .split_whitespace()
                .next()
                .unwrap_or("")
                .trim_matches(|c| c == '"' || c == '\'');
            if cmd.is_empty() { continue; }
            let key = format!("{}|{}", app_name.to_ascii_lowercase(), cmd.to_ascii_lowercase());
            if seen.insert(key) {
                rows.push((app_name.to_string(), cmd.to_string(), dir.to_string()));
            }
        }
    }
    rows.sort_by(|a, b| a.0.to_ascii_lowercase().cmp(&b.0.to_ascii_lowercase()));

    let mut json = String::with_capacity(rows.len() * 64 + 8);
    json.push('[');
    for (idx, (name, target, src)) in rows.iter().enumerate() {
        if idx > 0 { json.push(','); }
        json.push_str(&format!("{{\"name\":\"{}\",\"target\":\"{}\",\"kind\":\"desktop\",\"source\":\"{}\"}}", json_esc(name), json_esc(target), json_esc(src)));
    }
    json.push(']');
    write_str(&json, out_buf, out_cap)
}

/// Lists non-symlink, non-sensitive entries in `dir_path`, filtered & bounded.
#[no_mangle]
pub extern "C" fn ultron_list_user_dir(
    dir_utf8: *const u8,
    dir_len: i32,
    filter_utf8: *const u8,
    filter_len: i32,
    max_items: i32,
    out_buf: *mut u8,
    out_cap: i32,
) -> i32 {
    if dir_utf8.is_null() || dir_len <= 0 { return write_str("[]", out_buf, out_cap); }
    let dir = std::str::from_utf8(unsafe { slice::from_raw_parts(dir_utf8, dir_len as usize) }).unwrap_or("");
    let filter_low = if filter_utf8.is_null() || filter_len <= 0 {
        String::new()
    } else {
        std::str::from_utf8(unsafe { slice::from_raw_parts(filter_utf8, filter_len as usize) }).unwrap_or("").trim().to_ascii_lowercase()
    };
    let cap_items = max_items.clamp(1, 200) as usize;
    let Ok(rd) = fs::read_dir(dir) else { return write_str("[]", out_buf, out_cap); };

    let mut json = String::from("[");
    let mut count = 0usize;
    for ent in rd.flatten() {
        if count >= cap_items { break; }
        let fname = ent.file_name();
        let Some(name) = fname.to_str() else { continue; };
        let Ok(meta) = fs::symlink_metadata(ent.path()) else { continue; };
        if meta.file_type().is_symlink() || is_user_sensitive(name) { continue; }
        if !filter_low.is_empty() && !name.to_ascii_lowercase().contains(&filter_low) { continue; }
        let is_dir = meta.is_dir();
        let size = if is_dir { 0 } else { meta.len() };
        let ms = mtime_ms(&meta);
        if count > 0 { json.push(','); }
        json.push_str(&format!(
            "{{\"name\":\"{}\",\"type\":\"{}\",\"size\":{},\"mtimeMs\":{}}}",
            json_esc(name), if is_dir { "directory" } else { "file" }, size, ms
        ));
        count += 1;
    }
    json.push(']');
    write_str(&json, out_buf, out_cap)
}

/// Discovers allowlisted source/doc files under APP_ROOT for system-graph without JS fs.walk churn.
#[no_mangle]
pub extern "C" fn ultron_walk_code_files(
    app_root_utf8: *const u8,
    root_len: i32,
    dirs_nl: *const u8,
    dirs_len: i32,
    max_files: i32,
    max_bytes: i32,
    out_buf: *mut u8,
    out_cap: i32,
) -> i32 {
    if app_root_utf8.is_null() || root_len <= 0 || dirs_nl.is_null() || dirs_len <= 0 {
        return write_str("[]", out_buf, out_cap);
    }
    let app_root = std::str::from_utf8(unsafe { slice::from_raw_parts(app_root_utf8, root_len as usize) }).unwrap_or("");
    let dirs_str = std::str::from_utf8(unsafe { slice::from_raw_parts(dirs_nl, dirs_len as usize) }).unwrap_or("");
    let cap_files = max_files.clamp(1, 5000) as usize;
    let cap_bytes = max_bytes.max(1024) as u64;

    const SKIP: &[&str] = &[".git", ".venv", "node_modules", "build", "dist", "target", "storage", "logs", "backups", "workspaces", "graphify-out", ".pytest_cache", ".mypy_cache", "__pycache__", "coverage", "CLI-Anything"];
    const EXTS: &[&str] = &[".mjs", ".js", ".cjs", ".py", ".sh", ".md", ".json", ".toml", ".yml", ".yaml", ".txt"];

    let mut stack: Vec<(String, String)> = Vec::new();
    for root in dirs_str.lines().map(str::trim).filter(|s| !s.is_empty()) {
        stack.push((format!("{app_root}/{root}"), root.to_string()));
    }
    let mut found: Vec<(String, u64, u64, String)> = Vec::new();
    while let Some((abs_dir, rel_base)) = stack.pop() {
        if found.len() >= cap_files { break; }
        let Ok(rd) = fs::read_dir(&abs_dir) else { continue; };
        for ent in rd.flatten() {
            if found.len() >= cap_files { break; }
            let fname = ent.file_name();
            let Some(name) = fname.to_str() else { continue; };
            let Ok(meta) = fs::symlink_metadata(ent.path()) else { continue; };
            if meta.file_type().is_symlink() { continue; }
            let rel = if rel_base.is_empty() { name.to_string() } else { format!("{rel_base}/{name}") };
            if meta.is_dir() {
                if !SKIP.contains(&name) && !name.starts_with('.') {
                    stack.push((ent.path().to_string_lossy().into_owned(), rel));
                }
                continue;
            }
            if !meta.is_file() || is_code_sensitive(name) || meta.len() > cap_bytes { continue; }
            if let Some(ext) = Path::new(name).extension().and_then(|e| e.to_str()) {
                let dot_ext = format!(".{}", ext.to_ascii_lowercase());
                if EXTS.contains(&dot_ext.as_str()) {
                    found.push((rel, meta.len(), mtime_ms(&meta), dot_ext));
                }
            }
        }
    }
    found.sort_by(|a, b| a.0.cmp(&b.0));

    let mut json = String::with_capacity(found.len() * 64 + 8);
    json.push('[');
    for (idx, (rel, size, ms, ext)) in found.iter().enumerate() {
        if idx > 0 { json.push(','); }
        json.push_str(&format!("{{\"rel\":\"{}\",\"size\":{},\"mtimeMs\":{},\"ext\":\"{}\"}}", json_esc(rel), size, ms, json_esc(ext)));
    }
    json.push(']');
    write_str(&json, out_buf, out_cap)
}

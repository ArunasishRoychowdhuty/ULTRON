use std::collections::HashMap;
use std::env;
use std::ffi::{c_char, c_int, c_void, CStr, CString};
use std::fs;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

const RTLD_LAZY: c_int = 1;
const RTLD_GLOBAL: c_int = 0x100;

extern "C" {
    fn dlopen(filename: *const c_char, flags: c_int) -> *mut c_void;
    fn dlsym(handle: *mut c_void, symbol: *const c_char) -> *mut c_void;
    pub fn sysconf(name: c_int) -> i64;
    pub fn getuid() -> u32;
}

pub unsafe fn load_lib(names: &[&str]) -> Option<*mut c_void> {
    for name in names {
        let Ok(c) = CString::new(*name) else { continue };
        let h = dlopen(c.as_ptr(), RTLD_LAZY | RTLD_GLOBAL);
        if !h.is_null() {
            return Some(h);
        }
    }
    None
}

pub unsafe fn sym(lib: *mut c_void, name: &str) -> *mut c_void {
    let Ok(c) = CString::new(name) else { return std::ptr::null_mut(); };
    dlsym(lib, c.as_ptr())
}

pub unsafe fn cstr_to_string(p: *const c_char) -> String {
    if p.is_null() {
        return String::new();
    }
    CStr::from_ptr(p).to_string_lossy().into_owned()
}

pub fn data_root() -> PathBuf {
    if let Ok(v) = env::var("ULTRON_DATA_DIR") {
        let trimmed = v.trim();
        if !trimmed.is_empty() {
            return PathBuf::from(trimmed);
        }
    }
    let xdg = env::var("XDG_DATA_HOME").unwrap_or_else(|_| {
        let home = env::var("HOME").unwrap_or_else(|_| "/tmp".into());
        format!("{home}/.local/share")
    });
    PathBuf::from(xdg).join("ultron")
}

pub fn home_dir() -> PathBuf {
    PathBuf::from(env::var("HOME").unwrap_or_else(|_| "/tmp".into()))
}

pub fn which(bin: &str) -> Option<PathBuf> {
    if bin.contains('/') {
        let p = PathBuf::from(bin);
        return is_executable(&p).then_some(p);
    }
    let path_var = env::var_os("PATH")?;
    for dir in env::split_paths(&path_var) {
        let p = dir.join(bin);
        if is_executable(&p) {
            return Some(p);
        }
    }
    None
}

fn is_executable(p: &Path) -> bool {
    use std::os::unix::fs::PermissionsExt;
    fs::metadata(p)
        .map(|m| m.is_file() && (m.permissions().mode() & 0o111 != 0))
        .unwrap_or(false)
}

pub fn now_ms() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}

pub fn now_secs_f64() -> f64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs_f64()).unwrap_or(0.0)
}

static BOOT_INSTANT: OnceLock<Instant> = OnceLock::new();

pub fn monotonic_s() -> f64 {
    BOOT_INSTANT.get_or_init(Instant::now).elapsed().as_secs_f64()
}

pub fn proc_exe(pid: i32) -> String {
    if pid <= 0 {
        return String::new();
    }
    static CACHE: OnceLock<Mutex<HashMap<i32, (f64, String)>>> = OnceLock::new();
    let now = monotonic_s();
    let cache = CACHE.get_or_init(|| Mutex::new(HashMap::new()));
    if let Ok(guard) = cache.lock() {
        if let Some((ts, path)) = guard.get(&pid) {
            if now - *ts < 10.0 {
                return path.clone();
            }
        }
    }
    let exe = fs::read_link(format!("/proc/{pid}/exe"))
        .map(|p| p.to_string_lossy().into_owned())
        .unwrap_or_else(|_| {
            fs::read_to_string(format!("/proc/{pid}/comm"))
                .map(|s| s.trim().to_string())
                .unwrap_or_default()
        });
    if let Ok(mut guard) = cache.lock() {
        if guard.len() > 256 {
            guard.clear();
        }
        guard.insert(pid, (now, exe.clone()));
    }
    exe
}

pub fn cpu_count() -> i64 {
    std::thread::available_parallelism().map(|n| n.get() as i64).unwrap_or(1)
}

pub fn has_display() -> bool {
    env::var_os("DISPLAY").is_some_and(|v| !v.is_empty())
        || env::var_os("WAYLAND_DISPLAY").is_some_and(|v| !v.is_empty())
}

pub fn is_wayland() -> bool {
    env::var_os("WAYLAND_DISPLAY").is_some_and(|v| !v.is_empty())
        || env::var("XDG_SESSION_TYPE").map(|v| v == "wayland").unwrap_or(false)
}

#[repr(C)]
#[derive(Default)]
struct GdkRectangle {
    x: c_int,
    y: c_int,
    width: c_int,
    height: c_int,
}

static GDK_INIT: OnceLock<bool> = OnceLock::new();

pub fn screen_dimensions() -> (i32, i32) {
    if !has_display() {
        return (1920, 1080);
    }
    unsafe {
        let Some(gdk) = load_lib(&["libgdk-3.so.0"]) else { return (1920, 1080); };
        let ok = *GDK_INIT.get_or_init(|| {
            let f_ptr = sym(gdk, "gdk_init_check");
            if f_ptr.is_null() {
                return false;
            }
            let init_fn: extern "C" fn(*mut c_int, *mut *mut *mut c_char) -> c_int = std::mem::transmute(f_ptr);
            init_fn(std::ptr::null_mut(), std::ptr::null_mut()) != 0
        });
        if !ok {
            return (1920, 1080);
        }
        let get_disp: extern "C" fn() -> *mut c_void = std::mem::transmute(sym(gdk, "gdk_display_get_default"));
        let disp = get_disp();
        if disp.is_null() {
            return (1920, 1080);
        }
        let get_prim: extern "C" fn(*mut c_void) -> *mut c_void = std::mem::transmute(sym(gdk, "gdk_display_get_primary_monitor"));
        let mut mon = get_prim(disp);
        if mon.is_null() {
            let n_mons_fn: extern "C" fn(*mut c_void) -> c_int = std::mem::transmute(sym(gdk, "gdk_display_get_n_monitors"));
            if n_mons_fn(disp) > 0 {
                let get_mon: extern "C" fn(*mut c_void, c_int) -> *mut c_void = std::mem::transmute(sym(gdk, "gdk_display_get_monitor"));
                mon = get_mon(disp, 0);
            }
        }
        if mon.is_null() {
            return (1920, 1080);
        }
        let get_geo: extern "C" fn(*mut c_void, *mut GdkRectangle) = std::mem::transmute(sym(gdk, "gdk_monitor_get_geometry"));
        let mut rect = GdkRectangle::default();
        get_geo(mon, &mut rect);
        if rect.width > 0 && rect.height > 0 {
            return (rect.width, rect.height);
        }
    }
    (1920, 1080)
}

pub fn run_cmd(prog: &str, args: &[&str], stdin_data: Option<&[u8]>, timeout_ms: u64) -> (i32, String, String) {
    let mut cmd = Command::new(prog);
    cmd.args(args)
        .stdin(if stdin_data.is_some() { Stdio::piped() } else { Stdio::null() })
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    let Ok(mut child) = cmd.spawn() else {
        return (1, String::new(), format!("failed to spawn {prog}"));
    };
    if let Some(data) = stdin_data {
        if let Some(mut si) = child.stdin.take() {
            let _ = si.write_all(data);
        }
    }
    let out_pipe = child.stdout.take();
    let err_pipe = child.stderr.take();
    let t_out = std::thread::spawn(move || {
        let mut buf = Vec::new();
        if let Some(mut p) = out_pipe {
            let _ = p.read_to_end(&mut buf);
        }
        String::from_utf8_lossy(&buf).trim().to_string()
    });
    let t_err = std::thread::spawn(move || {
        let mut buf = Vec::new();
        if let Some(mut p) = err_pipe {
            let _ = p.read_to_end(&mut buf);
        }
        String::from_utf8_lossy(&buf).trim().to_string()
    });
    let deadline = Instant::now() + Duration::from_millis(timeout_ms.max(100));
    let mut code = 1;
    loop {
        match child.try_wait() {
            Ok(Some(st)) => {
                code = st.code().unwrap_or(1);
                break;
            }
            Ok(None) => {
                if Instant::now() >= deadline {
                    let _ = child.kill();
                    let _ = child.wait();
                    return (124, String::new(), format!("{prog} timed out"));
                }
                std::thread::sleep(Duration::from_millis(10));
            }
            Err(_) => break,
        }
    }
    (code, t_out.join().unwrap_or_default(), t_err.join().unwrap_or_default())
}

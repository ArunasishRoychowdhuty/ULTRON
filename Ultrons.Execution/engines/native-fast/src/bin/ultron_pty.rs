use std::{
    ffi::{c_char, c_int, c_ulong, c_void, CString},
    fs::File,
    io::{self, BufRead, Read, Write},
    os::unix::io::FromRawFd,
    thread,
};

#[repr(C)]
struct Winsize {
    ws_row: u16,
    ws_col: u16,
    ws_xpixel: u16,
    ws_ypixel: u16,
}

const TIOCSWINSZ: c_ulong = 0x5414;
const TIOCSCTTY: c_ulong = 0x540E;
const SIGINT: c_int = 2;
const SIGKILL: c_int = 9;
const STDIN_FILENO: c_int = 0;
const STDOUT_FILENO: c_int = 1;
const STDERR_FILENO: c_int = 2;

extern "C" {
    fn openpty(amaster: *mut c_int, aslave: *mut c_int, name: *mut c_char, termp: *const c_void, winp: *const Winsize) -> c_int;
    fn fork() -> c_int;
    fn setsid() -> c_int;
    fn dup2(oldfd: c_int, newfd: c_int) -> c_int;
    fn close(fd: c_int) -> c_int;
    fn chdir(path: *const c_char) -> c_int;
    fn setenv(name: *const c_char, value: *const c_char, overwrite: c_int) -> c_int;
    fn execvp(file: *const c_char, argv: *const *const c_char) -> c_int;
    fn ioctl(fd: c_int, req: c_ulong, ...) -> c_int;
    fn kill(pid: c_int, sig: c_int) -> c_int;
    fn waitpid(pid: c_int, status: *mut c_int, options: c_int) -> c_int;
    fn _exit(status: c_int) -> !;
}

fn b64_encode(bytes: &[u8]) -> String {
    const TBL: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(((bytes.len() + 2) / 3) * 4);
    for ch in bytes.chunks(3) {
        let b0 = ch[0] as u32;
        let b1 = if ch.len() > 1 { ch[1] as u32 } else { 0 };
        let b2 = if ch.len() > 2 { ch[2] as u32 } else { 0 };
        let v = (b0 << 16) | (b1 << 8) | b2;
        out.push(TBL[((v >> 18) & 63) as usize] as char);
        out.push(TBL[((v >> 12) & 63) as usize] as char);
        out.push(if ch.len() > 1 { TBL[((v >> 6) & 63) as usize] as char } else { '=' });
        out.push(if ch.len() > 2 { TBL[(v & 63) as usize] as char } else { '=' });
    }
    out
}

fn json_str_field(line: &str, key: &str) -> Option<String> {
    let pat = format!("\"{key}\":");
    let start = line.find(&pat)? + pat.len();
    let rest = line[start..].trim_start();
    if !rest.starts_with('"') { return None; }
    let mut out = String::new();
    let b = rest.as_bytes();
    let mut i = 1usize;
    while i < b.len() {
        if b[i] == b'\\' && i + 1 < b.len() {
            match b[i + 1] {
                b'"' => out.push('"'),
                b'\\' => out.push('\\'),
                b'n' => out.push('\n'),
                b'r' => out.push('\r'),
                b't' => out.push('\t'),
                c => out.push(c as char),
            }
            i += 2;
        } else if b[i] == b'"' {
            break;
        } else {
            let valid = match std::str::from_utf8(&b[i..]) {
                Ok(s) => s,
                Err(e) => std::str::from_utf8(&b[i..i + e.valid_up_to()]).unwrap_or(""),
            };
            if let Some(ch) = valid.chars().next() {
                out.push(ch);
                i += ch.len_utf8();
            } else { i += 1; }
        }
    }
    Some(out)
}

fn json_num_field(line: &str, key: &str) -> Option<u16> {
    let pat = format!("\"{key}\":");
    let start = line.find(&pat)? + pat.len();
    let tok: String = line[start..].trim_start().chars().take_while(|c| c.is_ascii_digit()).collect();
    tok.parse().ok()
}

fn emit_json(line: &str) {
    let mut out = io::stdout().lock();
    let _ = out.write_all(line.as_bytes());
    let _ = out.write_all(b"\n");
    let _ = out.flush();
}

fn main() {
    let mut args = std::env::args().skip(1);
    let cmd = args.next().unwrap_or_else(|| "true".into());
    let cwd = args.next().unwrap_or_else(|| "/tmp".into());
    let cols: u16 = args.next().and_then(|s| s.parse().ok()).unwrap_or(120).clamp(20, 400);
    let rows: u16 = args.next().and_then(|s| s.parse().ok()).unwrap_or(34).clamp(10, 200);

    let (mut master, mut slave) = (-1i32, -1i32);
    let ws = Winsize { ws_row: rows, ws_col: cols, ws_xpixel: 0, ws_ypixel: 0 };
    if unsafe { openpty(&mut master, &mut slave, std::ptr::null_mut(), std::ptr::null(), &ws) } != 0 {
        emit_json("{\"type\":\"exit\",\"code\":1}");
        std::process::exit(1);
    }

    let pid = unsafe { fork() };
    if pid == 0 {
        unsafe {
            close(master);
            setsid();
            ioctl(slave, TIOCSCTTY, 0 as c_int);
            dup2(slave, STDIN_FILENO);
            dup2(slave, STDOUT_FILENO);
            dup2(slave, STDERR_FILENO);
            if slave > 2 { close(slave); }
            if let Ok(c_cwd) = CString::new(cwd) { chdir(c_cwd.as_ptr()); }
            let k = CString::new("TERM").unwrap();
            let v = CString::new("xterm-256color").unwrap();
            setenv(k.as_ptr(), v.as_ptr(), 0);
            let bash = CString::new("bash").unwrap();
            let flag = CString::new("-lc").unwrap();
            let c_cmd = CString::new(cmd).unwrap_or_else(|_| CString::new("true").unwrap());
            let argv = [bash.as_ptr(), flag.as_ptr(), c_cmd.as_ptr(), std::ptr::null()];
            execvp(bash.as_ptr(), argv.as_ptr());
            _exit(127);
        }
    }
    unsafe { close(slave); }
    emit_json(&format!("{{\"type\":\"ready\",\"pid\":{pid}}}"));

    let reader = thread::spawn(move || {
        let mut f = unsafe { File::from_raw_fd(master) };
        let mut buf = [0u8; 4096];
        loop {
            match f.read(&mut buf) {
                Ok(0) | Err(_) => break,
                Ok(n) => emit_json(&format!("{{\"type\":\"data\",\"b64\":\"{}\"}}", b64_encode(&buf[..n]))),
            }
        }
        let mut status: c_int = 0;
        unsafe { waitpid(pid, &mut status, 0); }
        let code = if (status & 0x7f) == 0 { (status >> 8) & 0xff } else { 128 + (status & 0x7f) };
        emit_json(&format!("{{\"type\":\"exit\",\"code\":{code}}}"));
        std::process::exit(0);
    });

    let stdin = io::stdin();
    let mut m_write = std::mem::ManuallyDrop::new(unsafe { File::from_raw_fd(master) });
    for line in stdin.lock().lines().flatten() {
        let trimmed = line.trim();
        if trimmed.is_empty() { continue; }
        match json_str_field(trimmed, "type").as_deref() {
            Some("input") => {
                if let Some(data) = json_str_field(trimmed, "data") {
                    let _ = m_write.write_all(data.as_bytes());
                    let _ = m_write.flush();
                }
            }
            Some("ctrl_c") => {
                let _ = m_write.write_all(&[0x03]);
                let _ = m_write.flush();
                unsafe { kill(-pid, SIGINT); }
            }
            Some("resize") => {
                let r = json_num_field(trimmed, "rows").unwrap_or(34).clamp(10, 200);
                let c = json_num_field(trimmed, "cols").unwrap_or(120).clamp(20, 400);
                let ws_new = Winsize { ws_row: r, ws_col: c, ws_xpixel: 0, ws_ypixel: 0 };
                unsafe { ioctl(master, TIOCSWINSZ, &ws_new); }
            }
            Some("kill") => {
                unsafe { kill(-pid, SIGKILL); kill(pid, SIGKILL); }
                break;
            }
            _ => {}
        }
    }
    unsafe { kill(-pid, SIGKILL); kill(pid, SIGKILL); }
    let _ = reader.join();
}

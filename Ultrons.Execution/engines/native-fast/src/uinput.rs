use crate::dl::{run_cmd, screen_dimensions, which};
use crate::json::Val;
use std::collections::BTreeSet;
use std::ffi::{c_char, c_int, c_ulong, c_void};
use std::fs::OpenOptions;
use std::os::unix::fs::OpenOptionsExt;
use std::os::unix::io::RawFd;
use std::path::Path;
use std::sync::{Mutex, OnceLock};
use std::thread;
use std::time::Duration;

const O_WRONLY: c_int = 1;
const O_NONBLOCK: c_int = 0o4000;

const UI_SET_EVBIT: c_ulong = 0x4004_5564;
const UI_SET_KEYBIT: c_ulong = 0x4004_5565;
const UI_SET_RELBIT: c_ulong = 0x4004_5566;
const UI_SET_ABSBIT: c_ulong = 0x4004_5567;
const UI_SET_PROPBIT: c_ulong = 0x4004_556E;
const UI_DEV_CREATE: c_ulong = 0x5501;
const UI_DEV_DESTROY: c_ulong = 0x5502;
const UI_DEV_SETUP: c_ulong = 0x405C_5503;
const UI_ABS_SETUP: c_ulong = 0x401C_5504;

const EV_SYN: u16 = 0x00;
const EV_KEY: u16 = 0x01;
const EV_REL: u16 = 0x02;
const EV_ABS: u16 = 0x03;
const REL_HWHEEL: u16 = 0x06;
const REL_WHEEL: u16 = 0x08;
const ABS_X: u16 = 0x00;
const ABS_Y: u16 = 0x01;
const BTN_LEFT: u16 = 0x110;
const BTN_RIGHT: u16 = 0x111;
const BTN_MIDDLE: u16 = 0x112;
const BTN_TOUCH: u16 = 0x14A;
const INPUT_PROP_DIRECT: c_int = 0x01;

#[repr(C)]
struct InputEvent {
    tv_sec: i64,
    tv_usec: i64,
    ev_type: u16,
    code: u16,
    value: i32,
}

#[repr(C)]
struct InputId {
    bustype: u16,
    vendor: u16,
    product: u16,
    version: u16,
}

#[repr(C)]
struct UinputSetup {
    id: InputId,
    name: [u8; 80],
    ff_effects_max: u32,
}

#[repr(C)]
struct InputAbsInfo {
    value: i32,
    minimum: i32,
    maximum: i32,
    fuzz: i32,
    flat: i32,
    resolution: i32,
}

#[repr(C)]
struct UinputAbsSetup {
    code: u16,
    _pad: u16,
    absinfo: InputAbsInfo,
}

extern "C" {
    fn open(path: *const c_char, oflag: c_int, ...) -> c_int;
    fn close(fd: c_int) -> c_int;
    fn write(fd: c_int, buf: *const c_void, count: usize) -> isize;
    fn ioctl(fd: c_int, req: c_ulong, ...) -> c_int;
    fn atexit(cb: extern "C" fn()) -> c_int;
}

struct UinputState {
    kbd_fd: Option<RawFd>,
    ptr_fd: Option<RawFd>,
    atexit_registered: bool,
    held_keys: BTreeSet<u16>,
    held_btns: BTreeSet<u16>,
}

static UINPUT: OnceLock<Mutex<UinputState>> = OnceLock::new();

fn state_lock() -> &'static Mutex<UinputState> {
    UINPUT.get_or_init(|| {
        Mutex::new(UinputState {
            kbd_fd: None,
            ptr_fd: None,
            atexit_registered: false,
            held_keys: BTreeSet::new(),
            held_btns: BTreeSet::new(),
        })
    })
}

pub fn keycode_from_name(name: &str) -> Option<u16> {
    Some(match name.trim().to_ascii_uppercase().as_str() {
        "ESC" | "ESCAPE" => 1,
        "1" => 2, "2" => 3, "3" => 4, "4" => 5, "5" => 6, "6" => 7, "7" => 8, "8" => 9, "9" => 10, "0" => 11,
        "-" => 12, "=" => 13, "BACKSPACE" => 14, "TAB" => 15,
        "Q" => 16, "W" => 17, "E" => 18, "R" => 19, "T" => 20, "Y" => 21, "U" => 22, "I" => 23, "O" => 24, "P" => 25,
        "[" => 26, "]" => 27, "ENTER" | "RETURN" => 28, "CTRL" | "CONTROL" | "LEFTCTRL" => 29, "RIGHTCTRL" => 97,
        "A" => 30, "S" => 31, "D" => 32, "F" => 33, "G" => 34, "H" => 35, "J" => 36, "K" => 37, "L" => 38,
        ";" => 39, "'" => 40, "`" => 41, "SHIFT" | "LEFTSHIFT" => 42, "RIGHTSHIFT" => 54, "\\" => 43,
        "Z" => 44, "X" => 45, "C" => 46, "V" => 47, "B" => 48, "N" => 49, "M" => 50, "," => 51, "." => 52, "/" => 53,
        "ALT" | "LEFTALT" => 56, "RIGHTALT" => 100, "SPACE" => 57, "CAPSLOCK" => 58,
        "F1" => 59, "F2" => 60, "F3" => 61, "F4" => 62, "F5" => 63, "F6" => 64,
        "F7" => 65, "F8" => 66, "F9" => 67, "F10" => 68, "F11" => 87, "F12" => 88,
        "PRINT" | "PRINTSCREEN" | "SYSRQ" => 99, "PAUSE" => 119,
        "HOME" => 102, "UP" => 103, "PAGEUP" => 104, "LEFT" => 105, "RIGHT" => 106, "END" => 107,
        "DOWN" => 108, "PAGEDOWN" => 109, "INSERT" => 110, "DELETE" => 111,
        "SUPER" | "LEFTMETA" | "META" | "WIN" => 125, "MENU" => 139,
        _ => return None,
    })
}

const ALL_KEYCODES: &[u16] = &[
    1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15,
    16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29,
    30, 31, 32, 33, 34, 35, 36, 37, 38, 39, 40, 41, 42, 43,
    44, 45, 46, 47, 48, 49, 50, 51, 52, 53, 54, 56, 57, 58,
    59, 60, 61, 62, 63, 64, 65, 66, 67, 68, 87, 88, 97, 99,
    100, 102, 103, 104, 105, 106, 107, 108, 109, 110, 111, 119, 125, 139,
];

fn emit_raw(fd: RawFd, ev_type: u16, code: u16, value: i32) {
    let ev = InputEvent { tv_sec: 0, tv_usec: 0, ev_type, code, value };
    unsafe {
        let _ = write(fd, &ev as *const InputEvent as *const c_void, std::mem::size_of::<InputEvent>());
    }
}

fn syn_raw(fd: RawFd) {
    emit_raw(fd, EV_SYN, 0, 0);
}

extern "C" fn atexit_destroy_uinput() {
    destroy_uinput_fds();
}

pub fn destroy_uinput_fds() {
    let _ = release_inputs();
    let Ok(mut st) = state_lock().lock() else { return; };
    for fd in [st.kbd_fd.take(), st.ptr_fd.take()].into_iter().flatten() {
        unsafe {
            let _ = ioctl(fd, UI_DEV_DESTROY);
            let _ = close(fd);
        }
    }
}

pub fn uinput_writable() -> bool {
    let p = Path::new("/dev/uinput");
    p.exists() && OpenOptions::new().write(true).custom_flags(O_NONBLOCK).open(p).is_ok()
}

fn open_uinput_device<F>(name: &[u8], product_id: u16, configure: F) -> Option<RawFd>
where
    F: FnOnce(RawFd) -> bool,
{
    let dev = std::ffi::CString::new("/dev/uinput").ok()?;
    let fd = unsafe { open(dev.as_ptr(), O_WRONLY | O_NONBLOCK) };
    if fd < 0 {
        return None;
    }
    if !configure(fd) {
        unsafe { close(fd); }
        return None;
    }
    let mut setup = UinputSetup {
        id: InputId { bustype: 0x03, vendor: 0x1234, product: product_id, version: 1 },
        name: [0u8; 80],
        ff_effects_max: 0,
    };
    let cp = name.len().min(79);
    setup.name[..cp].copy_from_slice(&name[..cp]);
    unsafe {
        if ioctl(fd, UI_DEV_SETUP, &setup as *const UinputSetup) < 0 || ioctl(fd, UI_DEV_CREATE) < 0 {
            close(fd);
            return None;
        }
    }
    thread::sleep(Duration::from_millis(50));
    Some(fd)
}

pub fn ensure_keyboard_fd() -> Option<RawFd> {
    let mut st = state_lock().lock().ok()?;
    if let Some(fd) = st.kbd_fd {
        return Some(fd);
    }
    let fd = open_uinput_device(b"ULTRON Virtual Keyboard", 0x5678, |fd| unsafe {
        if ioctl(fd, UI_SET_EVBIT, EV_SYN as c_int) < 0 || ioctl(fd, UI_SET_EVBIT, EV_KEY as c_int) < 0 {
            return false;
        }
        ALL_KEYCODES.iter().all(|&c| ioctl(fd, UI_SET_KEYBIT, c as c_int) >= 0)
    })?;
    if !st.atexit_registered {
        unsafe { atexit(atexit_destroy_uinput); }
        st.atexit_registered = true;
    }
    st.kbd_fd = Some(fd);
    Some(fd)
}

pub fn ensure_pointer_fd() -> Option<RawFd> {
    let sw_sh = screen_dimensions();
    let mut st = state_lock().lock().ok()?;
    if let Some(fd) = st.ptr_fd {
        return Some(fd);
    }
    let (sw, sh) = (sw_sh.0.max(1), sw_sh.1.max(1));
    let fd = open_uinput_device(b"ULTRON Virtual Pointer", 0x5679, |fd| unsafe {
        if ioctl(fd, UI_SET_EVBIT, EV_SYN as c_int) < 0
            || ioctl(fd, UI_SET_EVBIT, EV_KEY as c_int) < 0
            || ioctl(fd, UI_SET_EVBIT, EV_REL as c_int) < 0
            || ioctl(fd, UI_SET_EVBIT, EV_ABS as c_int) < 0
        {
            return false;
        }
        for b in [BTN_LEFT, BTN_RIGHT, BTN_MIDDLE, BTN_TOUCH] {
            if ioctl(fd, UI_SET_KEYBIT, b as c_int) < 0 {
                return false;
            }
        }
        if ioctl(fd, UI_SET_RELBIT, REL_WHEEL as c_int) < 0
            || ioctl(fd, UI_SET_RELBIT, REL_HWHEEL as c_int) < 0
            || ioctl(fd, UI_SET_ABSBIT, ABS_X as c_int) < 0
            || ioctl(fd, UI_SET_ABSBIT, ABS_Y as c_int) < 0
        {
            return false;
        }
        let ax = UinputAbsSetup {
            code: ABS_X,
            _pad: 0,
            absinfo: InputAbsInfo { value: 0, minimum: 0, maximum: sw, fuzz: 0, flat: 0, resolution: 0 },
        };
        let ay = UinputAbsSetup {
            code: ABS_Y,
            _pad: 0,
            absinfo: InputAbsInfo { value: 0, minimum: 0, maximum: sh, fuzz: 0, flat: 0, resolution: 0 },
        };
        ioctl(fd, UI_ABS_SETUP, &ax as *const UinputAbsSetup) >= 0
            && ioctl(fd, UI_ABS_SETUP, &ay as *const UinputAbsSetup) >= 0
            && ioctl(fd, UI_SET_PROPBIT, INPUT_PROP_DIRECT) >= 0
    })?;
    if !st.atexit_registered {
        unsafe { atexit(atexit_destroy_uinput); }
        st.atexit_registered = true;
    }
    st.ptr_fd = Some(fd);
    Some(fd)
}

pub fn release_inputs() -> Val {
    let mut released = 0i64;
    let Ok(mut st) = state_lock().lock() else {
        return Val::obj([("ok", true.into()), ("backend", "linux_atspi2".into()), ("released", true.into())]);
    };
    let active = st.kbd_fd.is_some() || st.ptr_fd.is_some();
    if let Some(fd) = st.kbd_fd {
        let mut codes: BTreeSet<u16> = st.held_keys.iter().copied().collect();
        for c in [29u16, 42, 54, 56, 97, 100, 125] {
            codes.insert(c);
        }
        for c in codes {
            emit_raw(fd, EV_KEY, c, 0);
            syn_raw(fd);
            released += 1;
        }
        st.held_keys.clear();
    }
    if let Some(fd) = st.ptr_fd {
        let mut btns: BTreeSet<u16> = st.held_btns.iter().copied().collect();
        for b in [BTN_LEFT, BTN_RIGHT, BTN_MIDDLE, BTN_TOUCH] {
            btns.insert(b);
        }
        for b in btns {
            emit_raw(fd, EV_KEY, b, 0);
            syn_raw(fd);
            released += 1;
        }
        st.held_btns.clear();
    }
    Val::obj([
        ("ok", true.into()),
        ("backend", (if active { "linux_kernel_uinput" } else { "linux_atspi2" }).into()),
        ("released", true.into()),
        ("eventsReleased", released.into()),
    ])
}

pub fn clamp_xy(x: i64, y: i64, sw: i32, sh: i32) -> (i32, i32) {
    (
        x.clamp(0, (sw - 1).max(0) as i64) as i32,
        y.clamp(0, (sh - 1).max(0) as i64) as i32,
    )
}

fn char_to_evdev(ch: char) -> Option<(u16, bool)> {
    match ch {
        '\n' => Some((28, false)),
        '\t' => Some((15, false)),
        ' ' => Some((57, false)),
        '!' => Some((2, true)),
        '@' => Some((3, true)),
        '#' => Some((4, true)),
        '$' => Some((5, true)),
        '%' => Some((6, true)),
        '^' => Some((7, true)),
        '&' => Some((8, true)),
        '*' => Some((9, true)),
        '(' => Some((10, true)),
        ')' => Some((11, true)),
        '_' => Some((12, true)),
        '+' => Some((13, true)),
        '{' => Some((26, true)),
        '}' => Some((27, true)),
        '|' => Some((43, true)),
        ':' => Some((39, true)),
        '"' => Some((40, true)),
        '<' => Some((51, true)),
        '>' => Some((52, true)),
        '?' => Some((53, true)),
        '~' => Some((41, true)),
        _ => {
            let need_shift = ch.is_ascii_uppercase();
            let mut s = [0u8; 4];
            let name = ch.to_ascii_uppercase().encode_utf8(&mut s);
            keycode_from_name(name).map(|c| (c, need_shift))
        }
    }
}

pub fn dispatch_uinput_or_ydotool(cmd: &str, args: &Val) -> Option<Val> {
    if cmd == "key_combo" || cmd == "type_text" {
        if let Some(fd) = ensure_keyboard_fd() {
            return dispatch_keyboard_fd(fd, cmd, args);
        }
    } else if cmd == "mouse" {
        if let Some(fd) = ensure_pointer_fd() {
            return dispatch_pointer_fd(fd, cmd, args);
        }
    }

    // ydotool fallback only if /dev/uinput is unavailable
    if which("ydotool").is_some() {
        if cmd == "type_text" {
            let txt = args.get_str("text").unwrap_or("");
            let (rc, _, _) = run_cmd("ydotool", &["type", "--key-delay", "4", txt], None, 10000);
            if rc == 0 {
                return Some(Val::obj([("ok", true.into()), ("backend", "linux_ydotool_fallback".into()), ("eventsSent", (txt.chars().count() as i64).into())]));
            }
        } else if cmd == "key_combo" {
            let combo = args.get_str("combo").unwrap_or("");
            let codes: Option<Vec<u16>> = combo.split('+').map(|s| s.trim()).filter(|s| !s.is_empty()).map(keycode_from_name).collect();
            if let Some(cs) = codes {
                if !cs.is_empty() {
                    let mut seq: Vec<String> = cs.iter().map(|c| format!("{c}:1")).collect();
                    seq.extend(cs.iter().rev().map(|c| format!("{c}:0")));
                    let mut a: Vec<&str> = vec!["key"];
                    a.extend(seq.iter().map(|s| s.as_str()));
                    let (rc, _, _) = run_cmd("ydotool", &a, None, 6000);
                    if rc == 0 {
                        return Some(Val::obj([("ok", true.into()), ("backend", "linux_ydotool_fallback".into()), ("eventsSent", (seq.len() as i64).into())]));
                    }
                }
            }
        } else if cmd == "mouse" {
            let (sw, sh) = screen_dimensions();
            let (x, y) = clamp_xy(args.get_i64("x").unwrap_or(0), args.get_i64("y").unwrap_or(0), sw, sh);
            let act = args.get_str("action").unwrap_or("move").to_ascii_lowercase();
            let (xs, ys) = (x.to_string(), y.to_string());
            let _ = run_cmd("ydotool", &["mousemove", "--absolute", "-x", &xs, "-y", &ys], None, 5000);
            let btn = match act.as_str() {
                "click" | "left_click" | "double_click" => Some("0xC0"),
                "right_click" => Some("0xC1"),
                "middle_click" => Some("0xC2"),
                _ => None,
            };
            if let Some(b) = btn {
                let rep = if act == "double_click" { 2 } else { 1 };
                let mut rc = 0;
                for _ in 0..rep {
                    rc = run_cmd("ydotool", &["click", b], None, 5000).0;
                }
                if rc == 0 {
                    return Some(Val::obj([("ok", true.into()), ("backend", "linux_ydotool_fallback".into()), ("eventsSent", ((rep + 1) as i64).into())]));
                }
            } else if act == "scroll_up" || act == "scroll_down" {
                let delta = if act == "scroll_up" { "2" } else { "-2" };
                let (rc, _, _) = run_cmd("ydotool", &["mousemove", "-w", "--", "0", delta], None, 5000);
                if rc == 0 {
                    return Some(Val::obj([("ok", true.into()), ("backend", "linux_ydotool_fallback".into()), ("eventsSent", 2.into())]));
                }
            } else {
                return Some(Val::obj([("ok", true.into()), ("backend", "linux_ydotool_fallback".into()), ("eventsSent", 1.into())]));
            }
        }
    }
    None
}

fn dispatch_keyboard_fd(fd: RawFd, cmd: &str, args: &Val) -> Option<Val> {
    let mut sent = 0i64;
    if cmd == "key_combo" {
        let combo = args.get_str("combo").unwrap_or("");
        let codes: Option<Vec<u16>> = combo.split('+').map(|s| s.trim()).filter(|s| !s.is_empty()).map(keycode_from_name).collect();
        let cs = codes?;
        if cs.is_empty() {
            return None;
        }
        for &c in &cs {
            if let Ok(mut st) = state_lock().lock() { st.held_keys.insert(c); }
            emit_raw(fd, EV_KEY, c, 1);
            syn_raw(fd);
            sent += 1;
        }
        for &c in cs.iter().rev() {
            emit_raw(fd, EV_KEY, c, 0);
            syn_raw(fd);
            if let Ok(mut st) = state_lock().lock() { st.held_keys.remove(&c); }
            sent += 1;
        }
        return Some(Val::obj([("ok", true.into()), ("backend", "linux_kernel_uinput".into()), ("eventsSent", sent.into())]));
    }
    if cmd == "type_text" {
        let text = args.get_str("text").unwrap_or("");
        for ch in text.chars() {
            let Some((code, shift)) = char_to_evdev(ch) else { continue };
            if shift {
                if let Ok(mut st) = state_lock().lock() { st.held_keys.insert(42); }
                emit_raw(fd, EV_KEY, 42, 1);
                syn_raw(fd);
            }
            if let Ok(mut st) = state_lock().lock() { st.held_keys.insert(code); }
            emit_raw(fd, EV_KEY, code, 1);
            syn_raw(fd);
            emit_raw(fd, EV_KEY, code, 0);
            syn_raw(fd);
            if let Ok(mut st) = state_lock().lock() { st.held_keys.remove(&code); }
            if shift {
                emit_raw(fd, EV_KEY, 42, 0);
                syn_raw(fd);
                if let Ok(mut st) = state_lock().lock() { st.held_keys.remove(&42); }
            }
            sent += 2;
        }
        return Some(Val::obj([("ok", true.into()), ("backend", "linux_kernel_uinput".into()), ("eventsSent", sent.into())]));
    }
    None
}

fn dispatch_pointer_fd(fd: RawFd, _cmd: &str, args: &Val) -> Option<Val> {
    let (sw, sh) = screen_dimensions();
    let (x, y) = clamp_xy(args.get_i64("x").unwrap_or(0), args.get_i64("y").unwrap_or(0), sw, sh);
    let act = args.get_str("action").unwrap_or("move").to_ascii_lowercase();
    let mut sent = 0i64;
    emit_raw(fd, EV_ABS, ABS_X, x);
    emit_raw(fd, EV_ABS, ABS_Y, y);
    syn_raw(fd);
    sent += 1;

    if matches!(act.as_str(), "click" | "left_click" | "right_click" | "middle_click" | "double_click" | "drag" | "hold") {
        thread::sleep(Duration::from_millis(5));
    }
    let btn = match act.as_str() {
        "right_click" => BTN_RIGHT,
        "middle_click" => BTN_MIDDLE,
        _ => BTN_LEFT,
    };
    if act == "drag" {
        let (ex, ey) = clamp_xy(
            args.get_i64("endX").unwrap_or(x as i64),
            args.get_i64("endY").unwrap_or(y as i64),
            sw, sh,
        );
        let steps = args.get_i64("steps").unwrap_or(10).clamp(2, 30) as usize;
        if let Ok(mut st) = state_lock().lock() { st.held_btns.insert(BTN_LEFT); }
        emit_raw(fd, EV_KEY, BTN_LEFT, 1);
        syn_raw(fd);
        sent += 1;
        for i in 1..=steps {
            let t = i as f64 / steps as f64;
            let (ix, iy) = clamp_xy(
                (x as f64 + (ex - x) as f64 * t) as i64,
                (y as f64 + (ey - y) as f64 * t) as i64,
                sw, sh,
            );
            emit_raw(fd, EV_ABS, ABS_X, ix);
            emit_raw(fd, EV_ABS, ABS_Y, iy);
            syn_raw(fd);
            sent += 1;
            thread::sleep(Duration::from_millis(10));
        }
        emit_raw(fd, EV_KEY, BTN_LEFT, 0);
        syn_raw(fd);
        if let Ok(mut st) = state_lock().lock() { st.held_btns.remove(&BTN_LEFT); }
        sent += 1;
        return Some(Val::obj([("ok", true.into()), ("backend", "linux_kernel_uinput".into()), ("eventsSent", sent.into())]));
    }
    if act == "hold" {
        let dur_ms = args.get_f64("durationMs").unwrap_or(300.0).clamp(50.0, 4000.0) as u64;
        if let Ok(mut st) = state_lock().lock() { st.held_btns.insert(BTN_LEFT); }
        emit_raw(fd, EV_KEY, BTN_LEFT, 1);
        syn_raw(fd);
        sent += 1;
        thread::sleep(Duration::from_millis(dur_ms));
        emit_raw(fd, EV_KEY, BTN_LEFT, 0);
        syn_raw(fd);
        if let Ok(mut st) = state_lock().lock() { st.held_btns.remove(&BTN_LEFT); }
        sent += 1;
        return Some(Val::obj([("ok", true.into()), ("backend", "linux_kernel_uinput".into()), ("eventsSent", sent.into())]));
    }
    let clicks = match act.as_str() {
        "double_click" => 2,
        "click" | "left_click" | "right_click" | "middle_click" => 1,
        _ => 0,
    };
    for _ in 0..clicks {
        if let Ok(mut st) = state_lock().lock() { st.held_btns.insert(btn); }
        emit_raw(fd, EV_KEY, btn, 1);
        syn_raw(fd);
        emit_raw(fd, EV_KEY, btn, 0);
        syn_raw(fd);
        if let Ok(mut st) = state_lock().lock() { st.held_btns.remove(&btn); }
        sent += 2;
    }
    if act == "scroll_up" || act == "scroll_down" {
        emit_raw(fd, EV_REL, REL_WHEEL, if act == "scroll_up" { 1 } else { -1 });
        syn_raw(fd);
        sent += 1;
    } else if act == "scroll_left" || act == "scroll_right" {
        emit_raw(fd, EV_REL, REL_HWHEEL, if act == "scroll_left" { -1 } else { 1 });
        syn_raw(fd);
        sent += 1;
    }
    Some(Val::obj([("ok", true.into()), ("backend", "linux_kernel_uinput".into()), ("eventsSent", sent.into())]))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn clamp_bounds_and_keycodes() {
        assert_eq!(clamp_xy(5000, -10, 1920, 1200), (1919, 0));
        assert_eq!(clamp_xy(960, 600, 1920, 1200), (960, 600));
        assert_eq!(keycode_from_name("CTRL"), Some(29));
        assert_eq!(keycode_from_name("V"), Some(47));
    }
}

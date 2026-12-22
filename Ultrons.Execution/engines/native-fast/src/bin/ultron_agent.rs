use std::env;
use std::ffi::{c_char, c_int, c_void};
use std::fs;
use std::io::{self, BufRead, BufReader, Write};
use std::os::unix::net::{UnixListener, UnixStream};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use ultron_fast::dl::{data_root, proc_exe, run_cmd, which};
use ultron_fast::gio_dbus::{
    active_remotedesktop_session, cmd_dbus_native, cmd_mpris, cmd_portal_session, cmd_portal_status,
    compositor_ping, compositor_move_resize, compositor_simple, compositor_workspaces,
    dispatch_remotedesktop_input,
};
use ultron_fast::json::Val;
use ultron_fast::png_screen::{cmd_screen_grab, cmd_screen_ocr};
use ultron_fast::pulse::{
    close_pulse, cmd_audio_app_list, cmd_audio_app_volume, cmd_audio_devices, cmd_audio_duck,
    cmd_audio_volume, cmd_mic_capture, cmd_volume_key, pulse_available,
};
use ultron_fast::sys_hw::{cmd_camera_capture, cmd_camera_devices, cmd_hardware_drivers, cmd_power, cmd_processes, cmd_serial_ports};
use ultron_fast::uinput::{destroy_uinput_fds, dispatch_uinput_or_ydotool, release_inputs};
use ultron_fast::{atspi, inotify_db};

static RUNNING: AtomicBool = AtomicBool::new(true);
static STDIO_EVENTS: AtomicBool = AtomicBool::new(false);
static ACTIVE_SOCK: OnceLock<Mutex<Option<PathBuf>>> = OnceLock::new();
static STDOUT_LOCK: OnceLock<Mutex<()>> = OnceLock::new();

extern "C" {
    fn signal(sig: c_int, handler: extern "C" fn(c_int)) -> usize;
    fn poll(fds: *mut PollFd, nfds: usize, timeout: c_int) -> c_int;
}

#[repr(C)]
struct PollFd {
    fd: c_int,
    events: i16,
    revents: i16,
}

extern "C" fn on_term_signal(_sig: c_int) {
    RUNNING.store(false, Ordering::SeqCst);
}

fn cleanup_all() {
    inotify_db::stop_watcher();
    close_pulse();
    destroy_uinput_fds();
    if let Some(m) = ACTIVE_SOCK.get() {
        if let Ok(mut g) = m.lock() {
            if let Some(p) = g.take() { let _ = fs::remove_file(p); }
        }
    }
}

fn resolve_unix_socket_path() -> Option<PathBuf> {
    if env::var("ULTRON_DISABLE_UNIX_SOCKET").as_deref() == Ok("1") { return None; }
    if let Ok(v) = env::var("ULTRON_UNIX_SOCKET") {
        let s = v.trim();
        if !s.is_empty() { return Some(PathBuf::from(s)); }
    }
    let rt = env::var("XDG_RUNTIME_DIR").unwrap_or_else(|_| env::temp_dir().to_string_lossy().into_owned());
    let data_env = env::var("ULTRON_DATA_DIR").unwrap_or_default().trim().to_string();
    let home = env::var("HOME").unwrap_or_else(|_| "/tmp".into());
    let default_data = format!("{home}/.local/share/ultron");
    if !data_env.is_empty() && fs::canonicalize(&data_env).ok() != fs::canonicalize(&default_data).ok() {
        // Stable deterministic tag matching store/native-client when isolated ULTRON_DATA_DIR is set
        let p = Path::new(&data_env).to_string_lossy();
        let sum = simple_sha1_8(p.as_bytes());
        return Some(PathBuf::from(rt).join(format!("ultron-{sum}.sock")));
    }
    Some(PathBuf::from(rt).join("ultron.sock"))
}

fn simple_sha1_8(data: &[u8]) -> String {
    let mut h = [0x67452301u32, 0xEFCDAB89, 0x98BADCFE, 0x10325476, 0xC3D2E1F0];
    let bit_len = (data.len() as u64) * 8;
    let mut padded = data.to_vec();
    padded.push(0x80);
    while (padded.len() % 64) != 56 { padded.push(0); }
    padded.extend_from_slice(&bit_len.to_be_bytes());
    for chunk in padded.chunks_exact(64) {
        let mut w = [0u32; 80];
        for i in 0..16 { w[i] = u32::from_be_bytes(chunk[i * 4..i * 4 + 4].try_into().unwrap()); }
        for i in 16..80 { w[i] = (w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16]).rotate_left(1); }
        let (mut a, mut b, mut c, mut d, mut e) = (h[0], h[1], h[2], h[3], h[4]);
        for (i, &wi) in w.iter().enumerate() {
            let (f, k) = match i {
                0..=19 => ((b & c) | ((!b) & d), 0x5A827999u32),
                20..=39 => (b ^ c ^ d, 0x6ED9EBA1),
                40..=59 => ((b & c) | (b & d) | (c & d), 0x8F1BBCDC),
                _ => (b ^ c ^ d, 0xCA62C1D6),
            };
            let tmp = a.rotate_left(5).wrapping_add(f).wrapping_add(e).wrapping_add(k).wrapping_add(wi);
            e = d; d = c; c = b.rotate_left(30); b = a; a = tmp;
        }
        h[0] = h[0].wrapping_add(a); h[1] = h[1].wrapping_add(b); h[2] = h[2].wrapping_add(c);
        h[3] = h[3].wrapping_add(d); h[4] = h[4].wrapping_add(e);
    }
    format!("{:08x}", h[0])
}

fn reap_stale_sockets(dir: &Path) {
    let cutoff = SystemTime::now().checked_sub(Duration::from_secs(30)).unwrap_or(UNIX_EPOCH);
    let Ok(entries) = fs::read_dir(dir) else { return };
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        if !name.starts_with("ultron-") || !name.ends_with(".sock") { continue; }
        let p = entry.path();
        let Ok(m) = fs::symlink_metadata(&p) else { continue };
        let old = m.modified().map(|mt| mt < cutoff).unwrap_or(false);
        if old && UnixStream::connect(&p).is_err() {
            let _ = fs::remove_file(&p);
        }
    }
}

fn clipboard_set_text(text: &str) -> String {
    if compositor_simple("SetClipboard", text, None, "").get_bool("ok") == Some(true) {
        return "ultron_gnome_compositor".into();
    }
    for (bin, args, label) in [
        ("wl-copy", &[][..], "wl_copy"),
        ("xclip", &["-selection", "clipboard"], "xclip"),
        ("xsel", &["--clipboard", "--input"], "xsel"),
    ] {
        if which(bin).is_some() {
            use std::process::{Command, Stdio};
            if let Ok(mut ch) = Command::new(bin).args(args).stdin(Stdio::piped()).stdout(Stdio::null()).stderr(Stdio::null()).spawn() {
                if let Some(mut si) = ch.stdin.take() { let _ = si.write_all(text.as_bytes()); }
                if let Ok(st) = ch.wait() { if st.success() { return label.into(); } }
            }
        }
    }
    String::new()
}

fn attach_screenshot_fallback(mut res: Val, hwnd: i64) -> Val {
    let grab = cmd_screen_grab(&Val::obj([("hwnd", hwnd.into())]));
    let mut fb = Val::obj([
        ("captured", (grab.get_bool("ok") == Some(true)).into()),
        ("backend", grab.get_str("backend").unwrap_or("").into()),
        ("outputPath", grab.get_str("outputPath").unwrap_or("").into()),
        ("width", grab.get_i64("width").unwrap_or(0).into()),
        ("height", grab.get_i64("height").unwrap_or(0).into()),
    ]);
    if grab.get_bool("ok") != Some(true) {
        if let Some(e) = grab.get_str("error") { fb.set("error", e.into()); }
    }
    res.set("fallbackScreenshot", fb);
    res
}

fn compositor_selector(row: Option<&Val>, args: &Val) -> String {
    if let Some(r) = row {
        let cid = r.get_string_lossy("compositorId"); if !cid.is_empty() { return cid; }
        let pid = r.get_string_lossy("pid"); if !pid.is_empty() { return pid; }
        let t = r.get_string_lossy("title"); if !t.is_empty() { return t; }
    }
    let hw = args.get_i64("hwnd").unwrap_or(0);
    if hw > 0 { return hw.to_string(); }
    let t = args.get_str("title").or_else(|| args.get_str("app")).unwrap_or("").trim();
    t.to_string()
}

fn cmd_window_or_input_action(cmd: &str, args: &Val) -> Val {
    let t0 = Instant::now();
    let dry_run = args.get_bool("dryRun").unwrap_or(false);
    let want_fb = args.get_bool("screenshotFallback").unwrap_or(false);

    if dry_run {
        if matches!(cmd, "window_minimize" | "window_maximize" | "window_restore" | "window_close_safe" | "window_move_resize" | "window_tile") {
            let hwnd = args.get_i64("hwnd").unwrap_or(0);
            let row = if hwnd > 0 { atspi::find_window_acc(hwnd).0 } else { None };
            if row.is_none() && args.get_str("title").or_else(|| args.get_str("app")).unwrap_or("").trim().is_empty() {
                return Val::obj([("ok", false.into()), ("dryRun", true.into()), ("command", cmd.into()), ("error", "Target window HWND not found.".into())]);
            }
        }
        if cmd == "focus" {
            let hwnd = args.get_i64("hwnd").unwrap_or(0);
            let title = args.get_str("title").or_else(|| args.get_str("app")).unwrap_or("").trim().to_ascii_lowercase();
            let (rows, _) = atspi::collect_windows(40, "", &[], false, 0);
            let matched = rows.iter().any(|r| {
                (hwnd > 0 && r.get_i64("hwnd") == Some(hwnd))
                    || (!title.is_empty() && (r.get_str("title").unwrap_or("").to_ascii_lowercase().contains(&title) || r.get_str("wmClass").unwrap_or("").to_ascii_lowercase().contains(&title)))
            });
            if !matched {
                return Val::obj([("ok", false.into()), ("dryRun", true.into()), ("command", cmd.into()), ("error", "Target window not found.".into())]);
            }
        }
        let ms = ((t0.elapsed().as_secs_f64() * 1000.0) * 1000.0).round() / 1000.0;
        return Val::obj([("ok", true.into()), ("dryRun", true.into()), ("command", cmd.into()), ("backend", "ultron_gnome_compositor".into()), ("dispatchLatencyMs", ms.into())]);
    }

    if cmd == "focus" {
        let hwnd = args.get_i64("hwnd").unwrap_or(0);
        let title = args.get_str("title").or_else(|| args.get_str("app")).unwrap_or("").trim().to_ascii_lowercase();
        let (rows, _) = atspi::collect_windows(40, "", &[], false, 0);
        let target = rows.into_iter().find(|r| {
            (hwnd > 0 && r.get_i64("hwnd") == Some(hwnd))
                || (!title.is_empty() && (r.get_str("title").unwrap_or("").to_ascii_lowercase().contains(&title)
                    || r.get_str("wmClass").unwrap_or("").to_ascii_lowercase().contains(&title)
                    || r.get_str("app").unwrap_or("").to_ascii_lowercase().contains(&title)))
        });
        let Some(t) = target else {
            let res = Val::obj([("ok", false.into()), ("error", "Target window not found.".into())]);
            return if want_fb { attach_screenshot_fallback(res, 0) } else { res };
        };
        let sel = compositor_selector(Some(&t), args);
        if compositor_simple("FocusWindow", &sel, None, "").get_bool("ok") == Some(true) {
            let th = t.get_i64("hwnd").unwrap_or(0);
            let ms = ((t0.elapsed().as_secs_f64() * 1000.0) * 1000.0).round() / 1000.0;
            return Val::obj([("ok", true.into()), ("backend", "ultron_gnome_compositor".into()), ("focusedHwnd", th.into()), ("foregroundHwnd", th.into()), ("title", t.get_str("title").unwrap_or("").into()), ("dispatchLatencyMs", ms.into())]);
        }
        let res = Val::obj([("ok", false.into()), ("error", "FocusWindow failed via compositor.".into())]);
        return if want_fb { attach_screenshot_fallback(res, t.get_i64("hwnd").unwrap_or(0)) } else { res };
    }

    if matches!(cmd, "window_minimize" | "window_maximize" | "window_restore" | "window_close_safe" | "window_move_resize" | "window_tile") {
        let hwnd = args.get_i64("hwnd").unwrap_or(0);
        let row = if hwnd > 0 { atspi::find_window_acc(hwnd).0 } else { None };
        let sel = compositor_selector(row.as_ref(), args);
        if sel.is_empty() {
            let res = Val::obj([("ok", false.into()), ("error", "Target window not found or invalid HWND.".into())]);
            return if want_fb { attach_screenshot_fallback(res, hwnd) } else { res };
        }
        if cmd == "window_move_resize" {
            let (x, y, w, h) = (args.get_i64("x").unwrap_or(0) as i32, args.get_i64("y").unwrap_or(0) as i32, args.get_i64("width").unwrap_or(960).max(100) as i32, args.get_i64("height").unwrap_or(640).max(100) as i32);
            let mut r = compositor_move_resize(&sel, x, y, w, h);
            if r.get_bool("ok") == Some(true) {
                r.set("command", cmd.into()); r.set("hwnd", hwnd.into());
                return r;
            }
        } else if cmd == "window_tile" {
            let mode = args.get_str("mode").or_else(|| args.get_str("tile")).unwrap_or("left").trim().to_ascii_lowercase();
            let mut r = compositor_simple("TileWindow", &sel, Some(&mode), "mode");
            if r.get_bool("ok") == Some(true) {
                r.set("command", cmd.into()); r.set("hwnd", hwnd.into());
                return r;
            }
        } else {
            let act = cmd.trim_start_matches("window_");
            let act_name = if act == "close_safe" { "close" } else { act };
            let mut r = compositor_simple("ManageWindow", &sel, Some(act_name), "action");
            if r.get_bool("ok") == Some(true) {
                r.set("command", cmd.into()); r.set("hwnd", hwnd.into());
                return r;
            }
        }
        let combo = match cmd {
            "window_minimize" => Some("SUPER+H"),
            "window_maximize" => Some("SUPER+UP"),
            "window_restore" => Some("SUPER+DOWN"),
            "window_close_safe" => Some("ALT+F4"),
            _ => None,
        };
        if let Some(c) = combo {
            let c_args = Val::obj([("combo", c.into())]);
            if let Some((sh, si)) = active_remotedesktop_session(args) {
                if let Ok(Some(mut r)) = dispatch_remotedesktop_input(&sh, &si, "key_combo", &c_args) {
                    if r.get_bool("ok") == Some(true) { r.set("command", cmd.into()); r.set("hwnd", hwnd.into()); return r; }
                }
            }
            if let Some(mut u) = dispatch_uinput_or_ydotool("key_combo", &c_args) {
                if u.get_bool("ok") == Some(true) { u.set("command", cmd.into()); u.set("hwnd", hwnd.into()); return u; }
            }
        }
        let res = Val::obj([("ok", false.into()), ("error", format!("{cmd} requires org.ultron.Compositor extension or RemoteDesktop/uinput.").into())]);
        return if want_fb { attach_screenshot_fallback(res, hwnd) } else { res };
    }

    if matches!(cmd, "type_text" | "key_combo" | "mouse") {
        let exp = args.get_i64("expectedHwnd").unwrap_or(0);
        if exp > 0 {
            let (row_opt, _) = atspi::find_window_acc(exp);
            let Some(row) = row_opt else {
                let res = Val::obj([("ok", false.into()), ("eventsSent", 0.into()), ("error", format!("Expected target window HWND {exp} not found.").into())]);
                return if want_fb { attach_screenshot_fallback(res, exp) } else { res };
            };
            if row.get_bool("minimized") == Some(true) {
                let res = Val::obj([("ok", false.into()), ("eventsSent", 0.into()), ("error", format!("Expected target window HWND {exp} is minimized.").into())]);
                return if want_fb { attach_screenshot_fallback(res, exp) } else { res };
            }
        }
        if let Some((sh, si)) = active_remotedesktop_session(args) {
            match dispatch_remotedesktop_input(&sh, &si, cmd, args) {
                Ok(Some(res)) => return res,
                Ok(None) => {}
                Err(e) => return Val::obj([("ok", false.into()), ("eventsSent", 0.into()), ("backend", "xdg_portal_remotedesktop".into()), ("permissionRequired", true.into()), ("error", e.into())]),
            }
        }
        if cmd == "type_text" {
            let text = args.get_str("text").unwrap_or("");
            let paste_flag = args.get_bool("paste");
            let wants_clip = paste_flag == Some(true) || (paste_flag != Some(false) && (text.len() > 16 || !text.is_ascii()));
            if wants_clip && !text.is_empty() {
                let cb = clipboard_set_text(text);
                if !cb.is_empty() {
                    if let Some(pr) = dispatch_uinput_or_ydotool("key_combo", &Val::obj([("combo", "CTRL+V".into())])) {
                        if pr.get_bool("ok") == Some(true) {
                            let ms = ((t0.elapsed().as_secs_f64() * 1000.0) * 1000.0).round() / 1000.0;
                            return Val::obj([
                                ("ok", true.into()),
                                ("backend", format!("{cb}+uinput_paste").into()),
                                ("clipboardBackend", cb.into()),
                                ("eventsSent", pr.get_i64("eventsSent").unwrap_or(4).into()),
                                ("pastedChars", (text.chars().count() as i64).into()),
                                ("dispatchLatencyMs", ms.into()),
                            ]);
                        }
                    }
                }
            }
        }
        if let Some(u) = dispatch_uinput_or_ydotool(cmd, args) { return u; }
        if env::var_os("DISPLAY").is_some() && which("xdotool").is_some() {
            if cmd == "type_text" {
                let text = args.get_str("text").unwrap_or("");
                let (rc, _, err) = run_cmd("xdotool", &["type", "--clearmodifiers", "--delay", "8", text], None, 5000);
                let mut out = Val::obj([("ok", (rc == 0).into()), ("backend", "x11_xdotool".into()), ("eventsSent", (if rc == 0 { text.len() as i64 } else { 0 }).into())]);
                if rc != 0 { out.set("error", err.into()); }
                return out;
            }
            if cmd == "mouse" {
                let (x, y) = (args.get_i64("x").unwrap_or(0).to_string(), args.get_i64("y").unwrap_or(0).to_string());
                let act = args.get_str("action").unwrap_or("move").to_ascii_lowercase();
                let _ = run_cmd("xdotool", &["mousemove", "--sync", &x, &y], None, 4000);
                if matches!(act.as_str(), "click" | "left_click" | "right_click" | "double_click") {
                    let btn = if act == "right_click" { "3" } else { "1" };
                    let rep = if act == "double_click" { "2" } else { "1" };
                    let (rc, _, err) = run_cmd("xdotool", &["click", "--repeat", rep, btn], None, 4000);
                    let mut out = Val::obj([("ok", (rc == 0).into()), ("backend", "x11_xdotool".into()), ("eventsSent", (if rc == 0 { 2 } else { 0 }).into())]);
                    if rc != 0 { out.set("error", err.into()); }
                    return out;
                }
                return Val::obj([("ok", true.into()), ("backend", "x11_xdotool".into()), ("eventsSent", 1.into())]);
            }
        }
    }

    Val::obj([
        ("ok", false.into()),
        ("eventsSent", 0.into()),
        ("error", format!("Input dispatch failed for '{cmd}': no configured backend (xdg-desktop-portal RemoteDesktop, uinput/ydotool, or xdotool) completed the request.").into()),
    ])
}

fn is_fast_parallel(cmd: &str) -> bool {
    matches!(
        cmd,
        "enable_events" | "power" | "dbus_native" | "compositor_status" | "workspaces" | "workspace_switch"
            | "workspace_move_window" | "mpris" | "inotify_status" | "inotify_events"
            | "file_index_search" | "nervous_status" | "audio_devices" | "audio_volume"
            | "audio_app_list" | "audio_app_volume" | "audio_duck" | "audio_unduck"
            | "volume_key" | "processes" | "window_tile"
    )
}

fn execute_request(command: &str, args: &Val) -> Val {
    let cmd = command.trim().to_ascii_lowercase().replace('-', "_");
    let dispatch = || match cmd.as_str() {
        "enable_events" => {
            STDIO_EVENTS.store(args.get_bool("enabled").unwrap_or(true), Ordering::Release);
            let st = inotify_db::ensure_started();
            Val::obj([("ok", true.into()), ("stdioEventsEnabled", STDIO_EVENTS.load(Ordering::Acquire).into()), ("tier1Running", st.get_bool("ok").unwrap_or(false).into())])
        }
        "metrics" => atspi::cmd_metrics(),
        "power" => cmd_power(args),
        "windows" => atspi::cmd_windows(args),
        "context" => atspi::cmd_context(args),
        "uia_tree" => atspi::cmd_uia_tree(args),
        "uia_read_text" => atspi::cmd_uia_read_text(args),
        "uia_action" => atspi::cmd_uia_action(args),
        "uia_invoke" => { let mut a = args.clone(); a.set("action", "invoke".into()); atspi::cmd_uia_action(&a) }
        "uia_toggle" => { let mut a = args.clone(); a.set("action", "toggle".into()); atspi::cmd_uia_action(&a) }
        "uia_select" => { let mut a = args.clone(); a.set("action", "select".into()); atspi::cmd_uia_action(&a) }
        "uia_expand" => { let mut a = args.clone(); a.set("action", "expand".into()); atspi::cmd_uia_action(&a) }
        "uia_collapse" => { let mut a = args.clone(); a.set("action", "collapse".into()); atspi::cmd_uia_action(&a) }
        "uia_set_text" => { let mut a = args.clone(); a.set("action", "set_text".into()); atspi::cmd_uia_action(&a) }
        "desktop_events" => atspi::cmd_desktop_events(args),
        "portal_status" => cmd_portal_status(),
        "portal_screencast_session" => cmd_portal_session("org.freedesktop.portal.ScreenCast", args),
        "portal_remotedesktop_session" => cmd_portal_session("org.freedesktop.portal.RemoteDesktop", args),
        "screen_grab" => cmd_screen_grab(args),
        "screen_ocr" => cmd_screen_ocr(args),
        "dbus_native" => cmd_dbus_native(args),
        "compositor_status" => compositor_ping(),
        "workspaces" => compositor_workspaces(args),
        "workspace_switch" => { let mut a = args.clone(); a.set("action", "switch".into()); compositor_workspaces(&a) }
        "workspace_move_window" => { let mut a = args.clone(); a.set("action", "move_window".into()); compositor_workspaces(&a) }
        "mpris" => cmd_mpris(args),
        "inotify_status" => inotify_db::cmd_inotify_status(),
        "inotify_events" => inotify_db::cmd_inotify_events(args),
        "file_index_search" => inotify_db::cmd_file_index_search(args),
        "nervous_status" => {
            let inot = inotify_db::cmd_inotify_status();
            let comp = compositor_ping();
            let sock_s = ACTIVE_SOCK.get().and_then(|m| m.lock().ok()).and_then(|g| g.as_ref().map(|p| p.to_string_lossy().into_owned())).unwrap_or_default();
            let mut t1_obj = Val::obj([("ok", true.into()), ("backend", "rust_native_daemon".into()), ("inotify", inot), ("compositor", comp)]);
            if !sock_s.is_empty() { t1_obj.set("unixSocket", sock_s.into()); }
            Val::obj([
                ("ok", true.into()),
                ("tier1", t1_obj),
                ("audio", Val::obj([("libpulseAvailable", pulse_available().into())])),
            ])
        }
        "hardware_drivers" => cmd_hardware_drivers(args),
        "serial_ports" => cmd_serial_ports(args),
        "audio_devices" => cmd_audio_devices(args),
        "audio_volume" => cmd_audio_volume(args),
        "audio_app_list" => cmd_audio_app_list(),
        "audio_app_volume" => cmd_audio_app_volume(args),
        "audio_duck" => cmd_audio_duck(args),
        "audio_unduck" => { let mut a = args.clone(); a.set("action", "unduck".into()); cmd_audio_duck(&a) }
        "audio_capture" | "mic_capture" => cmd_mic_capture(args),
        "volume_key" => cmd_volume_key(args),
        "camera_devices" => cmd_camera_devices(),
        "camera_capture" => cmd_camera_capture(args),
        "processes" => cmd_processes(args),
        "release_inputs" | "release_all" => release_inputs(),
        "benchmark_input" => {
            let t0 = Instant::now();
            let _ = atspi::collect_windows(40, "", &[], false, 0);
            let ms = ((t0.elapsed().as_secs_f64() * 1000.0) * 100.0).round() / 100.0;
            Val::obj([("ok", true.into()), ("backend", "linux_atspi2".into()), ("dispatchLatencyMs", ms.into())])
        }
        "focus" | "window_minimize" | "window_maximize" | "window_restore" | "window_move_resize" | "window_close_safe"
        | "window_tile" | "type_text" | "key_combo" | "mouse" => cmd_window_or_input_action(&cmd, args),
        _ => Val::obj([("ok", false.into()), ("error", format!("Unsupported Linux native command: {command}").into())]),
    };

    if is_fast_parallel(&cmd) {
        dispatch()
    } else {
        let _guard = atspi::lock_atspi();
        dispatch()
    }
}

fn write_stdout_json(v: &Val) {
    let lock = STDOUT_LOCK.get_or_init(|| Mutex::new(()));
    let _g = lock.lock();
    let mut out = io::stdout().lock();
    let _ = out.write_all(v.to_json_string().as_bytes());
    let _ = out.write_all(b"\n");
    let _ = out.flush();
}

fn handle_json_line(raw: &str, reply_fn: &dyn Fn(&Val)) {
    let req = match Val::parse(raw) {
        Ok(v) => v,
        Err(e) => {
            reply_fn(&Val::obj([("ok", false.into()), ("error", e.into())]));
            return;
        }
    };
    let req_id = req.get("id").cloned();
    let cmd = req.get_str("command").or_else(|| req.get_str("cmd")).unwrap_or("").to_string();
    let args = req.get("args").filter(|a| matches!(a, Val::Obj(_))).cloned().unwrap_or_else(|| req.clone());
    let mut res = execute_request(&cmd, &args);
    if let Some(id) = req_id { res.set("id", id); }
    reply_fn(&res);
}

fn start_unix_socket_server() {
    let Some(sock_path) = resolve_unix_socket_path() else { return };
    if let Some(par) = sock_path.parent() {
        let _ = fs::create_dir_all(par);
        reap_stale_sockets(par);
    }
    let _ = fs::remove_file(&sock_path);
    let Ok(listener) = UnixListener::bind(&sock_path) else { return };
    use std::os::unix::fs::PermissionsExt;
    let _ = fs::set_permissions(&sock_path, fs::Permissions::from_mode(0o600));
    let _ = listener.set_nonblocking(true);
    let store = ACTIVE_SOCK.get_or_init(|| Mutex::new(None));
    if let Ok(mut g) = store.lock() { *g = Some(sock_path.clone()); }

    std::thread::Builder::new().name("ultron-unix-ipc".into()).spawn(move || {
        use std::os::unix::io::AsRawFd;
        let lfd = listener.as_raw_fd();
        while RUNNING.load(Ordering::Acquire) {
            let mut pfd = PollFd { fd: lfd, events: 1 /* POLLIN */, revents: 0 };
            let rc = unsafe { poll(&mut pfd, 1, 200) };
            if rc <= 0 { continue; }
            while let Ok((stream, _)) = listener.accept() {
                std::thread::spawn(move || {
                    let _ = stream.set_read_timeout(Some(Duration::from_secs(5)));
                    let _ = stream.set_write_timeout(Some(Duration::from_secs(2)));
                    let Ok(write_clone) = stream.try_clone() else { return };
                    let wlock = Arc::new(Mutex::new(write_clone));
                    let reader = BufReader::new(stream);
                    for line in reader.lines().map_while(Result::ok) {
                        let trimmed = line.trim();
                        if trimmed.is_empty() { continue; }
                        let wc = Arc::clone(&wlock);
                        handle_json_line(trimmed, &|val| {
                            if let Ok(mut s) = wc.lock() {
                                let _ = s.write_all(val.to_json_string().as_bytes());
                                let _ = s.write_all(b"\n");
                                let _ = s.flush();
                            }
                        });
                    }
                });
            }
        }
    }).ok();
}

fn main() {
    let args: Vec<String> = env::args().collect();
    if args.len() >= 2 && args[1] == "--stdio" {
        unsafe {
            signal(15 /* SIGTERM */, on_term_signal);
            signal(2 /* SIGINT */, on_term_signal);
            signal(1 /* SIGHUP */, on_term_signal);
        }
        if env::var("ULTRON_STDIO_EVENTS").as_deref() == Ok("1") {
            STDIO_EVENTS.store(true, Ordering::Release);
        }
        if env::var("ULTRON_DISABLE_TIER1_BG").as_deref() != Ok("1") {
            let _ = inotify_db::ensure_started();
            start_unix_socket_server();
            if let Some(ifd) = inotify_db::inotify_fd() {
                std::thread::Builder::new().name("ultron-inotify-bg".into()).spawn(move || {
                    while RUNNING.load(Ordering::Acquire) {
                        let mut pfd = PollFd { fd: ifd, events: 1, revents: 0 };
                        let rc = unsafe { poll(&mut pfd, 1, 200) };
                        if rc <= 0 { continue; }
                        let evs = inotify_db::drain_background_events();
                        if STDIO_EVENTS.load(Ordering::Acquire) {
                            for ev in evs {
                                if matches!(ev.get_str("kind"), Some("saved" | "moved_in" | "deleted")) {
                                    write_stdout_json(&Val::obj([
                                        ("__ultron_event__", true.into()),
                                        ("event", "OS_FILE_EVENT".into()),
                                        ("detail", ev),
                                        ("at", ultron_fast::dl::now_secs_f64().into()),
                                    ]));
                                }
                            }
                        }
                    }
                }).ok();
            }
        }
        let stdin = io::stdin();
        let serial_lock = Arc::new(Mutex::new(()));
        for line in stdin.lock().lines() {
            if !RUNNING.load(Ordering::Acquire) { break; }
            let Ok(raw) = line else { break };
            let trimmed = raw.trim().to_string();
            if trimmed.is_empty() { continue; }
            let is_fast = Val::parse(&trimmed).ok()
                .and_then(|v| v.get_str("command").or_else(|| v.get_str("cmd")).map(|s| s.trim().to_ascii_lowercase().replace('-', "_")))
                .map(|c| is_fast_parallel(&c))
                .unwrap_or(false);
            if is_fast {
                std::thread::spawn(move || {
                    handle_json_line(&trimmed, &write_stdout_json);
                });
            } else {
                let sl = Arc::clone(&serial_lock);
                let _g = sl.lock();
                handle_json_line(&trimmed, &write_stdout_json);
            }
        }
        RUNNING.store(false, Ordering::SeqCst);
        cleanup_all();
        return;
    }

    if args.len() >= 2 {
        let cmd = args[1].as_str();
        if cmd == "release-inputs" || cmd == "release_inputs" {
            println!("{}", release_inputs().to_json_string());
            return;
        }
        if cmd == "benchmark-input" || cmd == "benchmark_input" {
            println!("{}", execute_request("benchmark_input", &Val::Obj(Default::default())).to_json_string());
            return;
        }
        let clean_cmd = if cmd == "--cmd" && args.len() >= 3 { args[2].as_str() } else { cmd };
        let arg_idx = if cmd == "--cmd" { 3 } else { 2 };
        let payload = args.get(arg_idx).and_then(|s| Val::parse(s).ok()).unwrap_or_else(|| Val::Obj(Default::default()));
        println!("{}", execute_request(clean_cmd, &payload).to_json_string());
        cleanup_all();
        return;
    }

    eprintln!("Usage: ultron_agent [--stdio | release-inputs | benchmark-input | <command> [json_args]]");
    let _ = (&proc_exe, &data_root, std::ptr::null::<c_char>(), std::ptr::null::<c_void>());
    std::process::exit(1);
}

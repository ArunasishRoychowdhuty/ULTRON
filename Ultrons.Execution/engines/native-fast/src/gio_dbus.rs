use crate::dl::{cstr_to_string, data_root, load_lib, sym};
use crate::json::Val;
use std::collections::BTreeMap;
use std::ffi::{c_char, c_int, c_void, CString};
use std::fs;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

#[repr(C)]
pub struct GError {
    domain: u32,
    code: c_int,
    message: *mut c_char,
}

#[derive(Clone, Copy)]
pub struct GioFns {
    pub g_bus_get_sync: extern "C" fn(c_int, *mut c_void, *mut *mut GError) -> *mut c_void,
    pub g_dbus_connection_call_sync: extern "C" fn(*mut c_void, *const c_char, *const c_char, *const c_char, *const c_char, *mut c_void, *const c_char, c_int, c_int, *mut c_void, *mut *mut GError) -> *mut c_void,
    pub g_dbus_connection_get_unique_name: extern "C" fn(*mut c_void) -> *const c_char,
    pub g_dbus_connection_signal_subscribe: extern "C" fn(*mut c_void, *const c_char, *const c_char, *const c_char, *const c_char, *const c_char, c_int, *const c_void, *mut c_void, *const c_void) -> u32,
    pub g_dbus_connection_signal_unsubscribe: extern "C" fn(*mut c_void, u32),
    pub g_variant_builder_new: extern "C" fn(*const c_char) -> *mut c_void,
    pub g_variant_builder_add_value: extern "C" fn(*mut c_void, *mut c_void),
    pub g_variant_builder_end: extern "C" fn(*mut c_void) -> *mut c_void,
    pub g_variant_builder_unref: extern "C" fn(*mut c_void),
    pub g_variant_new_string: extern "C" fn(*const c_char) -> *mut c_void,
    pub g_variant_new_object_path: extern "C" fn(*const c_char) -> *mut c_void,
    pub g_variant_new_boolean: extern "C" fn(c_int) -> *mut c_void,
    pub g_variant_new_int32: extern "C" fn(i32) -> *mut c_void,
    pub g_variant_new_uint32: extern "C" fn(u32) -> *mut c_void,
    pub g_variant_new_int64: extern "C" fn(i64) -> *mut c_void,
    pub g_variant_new_double: extern "C" fn(f64) -> *mut c_void,
    pub g_variant_new_variant: extern "C" fn(*mut c_void) -> *mut c_void,
    pub g_variant_new_tuple: extern "C" fn(*const *mut c_void, usize) -> *mut c_void,
    pub g_variant_new_dict_entry: extern "C" fn(*mut c_void, *mut c_void) -> *mut c_void,
    pub g_variant_classify: extern "C" fn(*mut c_void) -> u32,
    pub g_variant_get_type_string: extern "C" fn(*mut c_void) -> *const c_char,
    pub g_variant_n_children: extern "C" fn(*mut c_void) -> usize,
    pub g_variant_get_child_value: extern "C" fn(*mut c_void, usize) -> *mut c_void,
    pub g_variant_get_string: extern "C" fn(*mut c_void, *mut usize) -> *const c_char,
    pub g_variant_get_boolean: extern "C" fn(*mut c_void) -> c_int,
    pub g_variant_get_int16: extern "C" fn(*mut c_void) -> i16,
    pub g_variant_get_uint16: extern "C" fn(*mut c_void) -> u16,
    pub g_variant_get_int32: extern "C" fn(*mut c_void) -> i32,
    pub g_variant_get_uint32: extern "C" fn(*mut c_void) -> u32,
    pub g_variant_get_int64: extern "C" fn(*mut c_void) -> i64,
    pub g_variant_get_uint64: extern "C" fn(*mut c_void) -> u64,
    pub g_variant_get_double: extern "C" fn(*mut c_void) -> f64,
    pub g_variant_get_byte: extern "C" fn(*mut c_void) -> u8,
    pub g_variant_get_variant: extern "C" fn(*mut c_void) -> *mut c_void,
    pub g_variant_unref: extern "C" fn(*mut c_void),
    pub g_error_free: extern "C" fn(*mut GError),
    pub g_free: extern "C" fn(*mut c_void),
    pub g_main_context_new: extern "C" fn() -> *mut c_void,
    pub g_main_context_unref: extern "C" fn(*mut c_void),
    pub g_main_context_push_thread_default: extern "C" fn(*mut c_void),
    pub g_main_context_pop_thread_default: extern "C" fn(*mut c_void),
    pub g_main_context_iteration: extern "C" fn(*mut c_void, c_int) -> c_int,
    pub g_timeout_source_new: extern "C" fn(u32) -> *mut c_void,
    pub g_source_set_callback: extern "C" fn(*mut c_void, *const c_void, *mut c_void, *const c_void),
    pub g_source_attach: extern "C" fn(*mut c_void, *mut c_void) -> u32,
    pub g_source_destroy: extern "C" fn(*mut c_void),
    pub g_source_unref: extern "C" fn(*mut c_void),
}

static GIO: OnceLock<Option<GioFns>> = OnceLock::new();

pub fn gio() -> Option<&'static GioFns> {
    GIO.get_or_init(|| unsafe {
        let glib = load_lib(&["libglib-2.0.so.0"])?;
        let gio_lib = load_lib(&["libgio-2.0.so.0"])?;
        macro_rules! s {
            ($lib:expr, $name:expr) => {{
                let p = sym($lib, $name);
                if p.is_null() { return None; }
                std::mem::transmute(p)
            }};
        }
        Some(GioFns {
            g_bus_get_sync: s!(gio_lib, "g_bus_get_sync"),
            g_dbus_connection_call_sync: s!(gio_lib, "g_dbus_connection_call_sync"),
            g_dbus_connection_get_unique_name: s!(gio_lib, "g_dbus_connection_get_unique_name"),
            g_dbus_connection_signal_subscribe: s!(gio_lib, "g_dbus_connection_signal_subscribe"),
            g_dbus_connection_signal_unsubscribe: s!(gio_lib, "g_dbus_connection_signal_unsubscribe"),
            g_variant_builder_new: s!(glib, "g_variant_builder_new"),
            g_variant_builder_add_value: s!(glib, "g_variant_builder_add_value"),
            g_variant_builder_end: s!(glib, "g_variant_builder_end"),
            g_variant_builder_unref: s!(glib, "g_variant_builder_unref"),
            g_variant_new_string: s!(glib, "g_variant_new_string"),
            g_variant_new_object_path: s!(glib, "g_variant_new_object_path"),
            g_variant_new_boolean: s!(glib, "g_variant_new_boolean"),
            g_variant_new_int32: s!(glib, "g_variant_new_int32"),
            g_variant_new_uint32: s!(glib, "g_variant_new_uint32"),
            g_variant_new_int64: s!(glib, "g_variant_new_int64"),
            g_variant_new_double: s!(glib, "g_variant_new_double"),
            g_variant_new_variant: s!(glib, "g_variant_new_variant"),
            g_variant_new_tuple: s!(glib, "g_variant_new_tuple"),
            g_variant_new_dict_entry: s!(glib, "g_variant_new_dict_entry"),
            g_variant_classify: s!(glib, "g_variant_classify"),
            g_variant_get_type_string: s!(glib, "g_variant_get_type_string"),
            g_variant_n_children: s!(glib, "g_variant_n_children"),
            g_variant_get_child_value: s!(glib, "g_variant_get_child_value"),
            g_variant_get_string: s!(glib, "g_variant_get_string"),
            g_variant_get_boolean: s!(glib, "g_variant_get_boolean"),
            g_variant_get_int16: s!(glib, "g_variant_get_int16"),
            g_variant_get_uint16: s!(glib, "g_variant_get_uint16"),
            g_variant_get_int32: s!(glib, "g_variant_get_int32"),
            g_variant_get_uint32: s!(glib, "g_variant_get_uint32"),
            g_variant_get_int64: s!(glib, "g_variant_get_int64"),
            g_variant_get_uint64: s!(glib, "g_variant_get_uint64"),
            g_variant_get_double: s!(glib, "g_variant_get_double"),
            g_variant_get_byte: s!(glib, "g_variant_get_byte"),
            g_variant_get_variant: s!(glib, "g_variant_get_variant"),
            g_variant_unref: s!(glib, "g_variant_unref"),
            g_error_free: s!(glib, "g_error_free"),
            g_free: s!(glib, "g_free"),
            g_main_context_new: s!(glib, "g_main_context_new"),
            g_main_context_unref: s!(glib, "g_main_context_unref"),
            g_main_context_push_thread_default: s!(glib, "g_main_context_push_thread_default"),
            g_main_context_pop_thread_default: s!(glib, "g_main_context_pop_thread_default"),
            g_main_context_iteration: s!(glib, "g_main_context_iteration"),
            g_timeout_source_new: s!(glib, "g_timeout_source_new"),
            g_source_set_callback: s!(glib, "g_source_set_callback"),
            g_source_attach: s!(glib, "g_source_attach"),
            g_source_destroy: s!(glib, "g_source_destroy"),
            g_source_unref: s!(glib, "g_source_unref"),
        })
    })
    .as_ref()
}

pub fn gvar_to_val(g: &GioFns, gv: *mut c_void) -> Val {
    if gv.is_null() {
        return Val::Null;
    }
    let cls = (g.g_variant_classify)(gv) as u8 as char;
    match cls {
        'b' => Val::Bool((g.g_variant_get_boolean)(gv) != 0),
        'y' => Val::Num((g.g_variant_get_byte)(gv) as f64),
        'n' => Val::Num((g.g_variant_get_int16)(gv) as f64),
        'q' => Val::Num((g.g_variant_get_uint16)(gv) as f64),
        'i' => Val::Num((g.g_variant_get_int32)(gv) as f64),
        'u' => Val::Num((g.g_variant_get_uint32)(gv) as f64),
        'x' => Val::Num((g.g_variant_get_int64)(gv) as f64),
        't' => Val::Num((g.g_variant_get_uint64)(gv) as f64),
        'd' => Val::Num((g.g_variant_get_double)(gv)),
        's' | 'o' | 'g' => {
            let mut len = 0usize;
            let p = (g.g_variant_get_string)(gv, &mut len);
            Val::Str(unsafe { cstr_to_string(p) })
        }
        'v' => {
            let inner = (g.g_variant_get_variant)(gv);
            let out = gvar_to_val(g, inner);
            if !inner.is_null() {
                (g.g_variant_unref)(inner);
            }
            out
        }
        'a' => {
            let tstr = unsafe { cstr_to_string((g.g_variant_get_type_string)(gv)) };
            let is_dict = tstr.starts_with("a{");
            let n = (g.g_variant_n_children)(gv);
            if is_dict {
                let mut map = BTreeMap::new();
                for i in 0..n {
                    let entry = (g.g_variant_get_child_value)(gv, i);
                    let k = (g.g_variant_get_child_value)(entry, 0);
                    let v = (g.g_variant_get_child_value)(entry, 1);
                    let ks = match gvar_to_val(g, k) {
                        Val::Str(s) => s,
                        other => other.to_json_string(),
                    };
                    let vv = gvar_to_val(g, v);
                    map.insert(ks, vv);
                    (g.g_variant_unref)(k);
                    (g.g_variant_unref)(v);
                    (g.g_variant_unref)(entry);
                }
                Val::Obj(map)
            } else {
                let mut arr = Vec::with_capacity(n);
                for i in 0..n {
                    let ch = (g.g_variant_get_child_value)(gv, i);
                    arr.push(gvar_to_val(g, ch));
                    (g.g_variant_unref)(ch);
                }
                Val::Arr(arr)
            }
        }
        '(' | '{' => {
            let n = (g.g_variant_n_children)(gv);
            let mut arr = Vec::with_capacity(n);
            for i in 0..n {
                let ch = (g.g_variant_get_child_value)(gv, i);
                arr.push(gvar_to_val(g, ch));
                (g.g_variant_unref)(ch);
            }
            Val::Arr(arr)
        }
        _ => Val::Null,
    }
}

pub unsafe fn gv_str(g: &GioFns, s: &str) -> *mut c_void {
    let cs = CString::new(s).unwrap_or_default();
    (g.g_variant_new_string)(cs.as_ptr())
}

pub unsafe fn gv_obj(g: &GioFns, s: &str) -> *mut c_void {
    let cs = CString::new(s).unwrap_or_default();
    (g.g_variant_new_object_path)(cs.as_ptr())
}

pub unsafe fn gv_tuple(g: &GioFns, items: &[*mut c_void]) -> *mut c_void {
    (g.g_variant_new_tuple)(items.as_ptr(), items.len())
}

pub unsafe fn gv_dict_asv(g: &GioFns, pairs: &[(&str, *mut c_void)]) -> *mut c_void {
    let b = (g.g_variant_builder_new)(b"a{sv}\0".as_ptr() as *const c_char);
    for (k, v) in pairs {
        let var = (g.g_variant_new_variant)(*v);
        let de = (g.g_variant_new_dict_entry)(gv_str(g, k), var);
        (g.g_variant_builder_add_value)(b, de);
    }
    let out = (g.g_variant_builder_end)(b);
    (g.g_variant_builder_unref)(b);
    out
}

pub fn bus_sync(bus_type: c_int) -> Option<*mut c_void> {
    let g = gio()?;
    let mut err: *mut GError = std::ptr::null_mut();
    let conn = (g.g_bus_get_sync)(bus_type, std::ptr::null_mut(), &mut err);
    if !err.is_null() {
        (g.g_error_free)(err);
    }
    (!conn.is_null()).then_some(conn)
}

pub fn session_bus() -> Option<*mut c_void> { bus_sync(2) }
pub fn system_bus() -> Option<*mut c_void> { bus_sync(1) }

pub fn dbus_call(
    bus_type: c_int,
    dest: &str,
    path: &str,
    iface: &str,
    method: &str,
    params: *mut c_void,
    timeout_ms: i32,
) -> Result<Val, String> {
    let g = gio().ok_or("GLib/Gio unavailable")?;
    let conn = bus_sync(bus_type).ok_or("D-Bus session/system connection unavailable")?;
    let cd = CString::new(dest).map_err(|_| "bad dest")?;
    let cp = CString::new(path).map_err(|_| "bad path")?;
    let ci = CString::new(iface).map_err(|_| "bad iface")?;
    let cm = CString::new(method).map_err(|_| "bad method")?;
    let mut err: *mut GError = std::ptr::null_mut();
    let res = (g.g_dbus_connection_call_sync)(
        conn, cd.as_ptr(), cp.as_ptr(), ci.as_ptr(), cm.as_ptr(),
        params, std::ptr::null(), 1, timeout_ms, std::ptr::null_mut(), &mut err,
    );
    if !err.is_null() {
        let msg = unsafe { cstr_to_string((*err).message) };
        (g.g_error_free)(err);
        return Err(msg);
    }
    let val = gvar_to_val(g, res);
    if !res.is_null() {
        (g.g_variant_unref)(res);
    }
    Ok(val)
}

pub fn has_name(bus_type: c_int, name: &str) -> bool {
    let Some(g) = gio() else { return false };
    let params = unsafe { gv_tuple(g, &[gv_str(g, name)]) };
    match dbus_call(bus_type, "org.freedesktop.DBus", "/org/freedesktop/DBus", "org.freedesktop.DBus", "NameHasOwner", params, 800) {
        Ok(Val::Arr(v)) => matches!(v.first(), Some(Val::Bool(true))),
        _ => false,
    }
}

pub fn compositor_call(method: &str, params: *mut c_void, timeout_ms: i32) -> Result<Val, String> {
    if !has_name(2, "org.ultron.Compositor") {
        return Err("org.ultron.Compositor extension is not active on session D-Bus.".into());
    }
    dbus_call(2, "org.ultron.Compositor", "/org/ultron/Compositor", "org.ultron.Compositor", method, params, timeout_ms)
}

pub fn compositor_ping() -> Val {
    match compositor_call("Ping", std::ptr::null_mut(), 500) {
        Ok(Val::Arr(v)) if !v.is_empty() => {
            let ok = matches!(v.first(), Some(Val::Bool(true)));
            let ver = v.get(1).and_then(|x| x.as_str()).unwrap_or("").to_string();
            Val::obj([("ok", ok.into()), ("backend", "ultron_gnome_compositor".into()), ("shellVersion", ver.into())])
        }
        Ok(_) => Val::obj([("ok", false.into()), ("backend", "ultron_gnome_compositor".into())]),
        Err(e) => Val::obj([("ok", false.into()), ("backend", "ultron_gnome_compositor".into()), ("error", e.into())]),
    }
}

pub fn compositor_get_windows() -> Val {
    match compositor_call("GetWindows", std::ptr::null_mut(), 800) {
        Ok(Val::Arr(v)) => {
            let raw = v.first().and_then(|x| x.as_str()).unwrap_or("[]");
            match Val::parse(raw) {
                Ok(Val::Arr(rows)) => {
                    let cnt = rows.len() as i64;
                    Val::obj([("ok", true.into()), ("backend", "ultron_gnome_compositor".into()), ("count", cnt.into()), ("windows", Val::Arr(rows))])
                }
                _ => Val::obj([("ok", false.into()), ("windows", Val::Arr(vec![]))]),
            }
        }
        Err(e) => Val::obj([("ok", false.into()), ("error", e.into()), ("windows", Val::Arr(vec![]))]),
        Ok(_) => Val::obj([("ok", false.into()), ("windows", Val::Arr(vec![]))]),
    }
}

pub fn compositor_focused_window() -> Option<Val> {
    let Ok(Val::Arr(v)) = compositor_call("GetFocusedWindow", std::ptr::null_mut(), 800) else { return None };
    let raw = v.first().and_then(|x| x.as_str()).unwrap_or("null");
    match Val::parse(raw) {
        Ok(obj @ Val::Obj(_)) => Some(obj),
        _ => None,
    }
}

pub fn compositor_simple(method: &str, selector: &str, extra: Option<&str>, flag: &str) -> Val {
    let Some(g) = gio() else {
        return Val::obj([("ok", false.into()), ("error", "Gio unavailable".into())]);
    };
    let params = unsafe {
        match method {
            "FocusWindow" | "SetClipboard" => gv_tuple(g, &[gv_str(g, selector)]),
            "TileWindow" | "ManageWindow" => gv_tuple(g, &[gv_str(g, selector), gv_str(g, extra.unwrap_or(""))]),
            "SwitchWorkspace" => gv_tuple(g, &[(g.g_variant_new_int32)(selector.parse().unwrap_or(0))]),
            "MoveWindowToWorkspace" => gv_tuple(g, &[gv_str(g, selector), (g.g_variant_new_int32)(extra.unwrap_or("0").parse().unwrap_or(0))]),
            _ => std::ptr::null_mut(),
        }
    };
    match compositor_call(method, params, 1200) {
        Ok(Val::Arr(v)) => {
            let ok = matches!(v.first(), Some(Val::Bool(true)));
            let mut out = Val::obj([("ok", ok.into()), ("backend", "ultron_gnome_compositor".into())]);
            if !flag.is_empty() && !extra.unwrap_or("").is_empty() {
                out.set(flag, Val::Str(extra.unwrap_or("").to_string()));
            }
            out
        }
        Err(e) => Val::obj([("ok", false.into()), ("backend", "ultron_gnome_compositor".into()), ("error", e.into())]),
        Ok(_) => Val::obj([("ok", false.into()), ("backend", "ultron_gnome_compositor".into())]),
    }
}

pub fn compositor_move_resize(selector: &str, x: i32, y: i32, w: i32, h: i32) -> Val {
    let Some(g) = gio() else {
        return Val::obj([("ok", false.into()), ("error", "Gio unavailable".into())]);
    };
    let params = unsafe {
        gv_tuple(g, &[
            gv_str(g, selector),
            (g.g_variant_new_int32)(x),
            (g.g_variant_new_int32)(y),
            (g.g_variant_new_int32)(w),
            (g.g_variant_new_int32)(h),
        ])
    };
    match compositor_call("MoveResizeWindow", params, 1200) {
        Ok(Val::Arr(v)) => Val::obj([
            ("ok", matches!(v.first(), Some(Val::Bool(true))).into()),
            ("backend", "ultron_gnome_compositor".into()),
            ("bounds", Val::obj([("x", x.into()), ("y", y.into()), ("width", w.into()), ("height", h.into())])),
        ]),
        Err(e) => Val::obj([("ok", false.into()), ("backend", "ultron_gnome_compositor".into()), ("error", e.into())]),
        Ok(_) => Val::obj([("ok", false.into()), ("backend", "ultron_gnome_compositor".into())]),
    }
}

pub fn compositor_workspaces(args: &Val) -> Val {
    let action = args.get_str("action").unwrap_or("list").to_ascii_lowercase();
    if action == "switch" {
        let idx = args.get_i64("index").unwrap_or(0);
        let mut res = compositor_simple("SwitchWorkspace", &idx.to_string(), None, "");
        res.set("index", idx.into());
        return res;
    }
    if action == "move_window" {
        let sel = args.get_string_lossy("selector");
        let sel = if !sel.is_empty() { sel } else {
            let h = args.get_i64("hwnd").unwrap_or(0);
            if h > 0 { h.to_string() } else { args.get_string_lossy("title") }
        };
        let sel = if sel.is_empty() { "focused".to_string() } else { sel };
        let idx = args.get_i64("index").unwrap_or(0);
        let mut res = compositor_simple("MoveWindowToWorkspace", &sel, Some(&idx.to_string()), "");
        res.set("index", idx.into());
        return res;
    }
    match compositor_call("GetWorkspaces", std::ptr::null_mut(), 800) {
        Ok(Val::Arr(v)) => {
            let raw = v.first().and_then(|x| x.as_str()).unwrap_or("{}");
            match Val::parse(raw) {
                Ok(Val::Obj(mut m)) => {
                    m.insert("ok".into(), true.into());
                    m.insert("backend".into(), "ultron_gnome_compositor".into());
                    Val::Obj(m)
                }
                _ => Val::obj([("ok", false.into()), ("error", "invalid workspace JSON".into())]),
            }
        }
        Err(e) => Val::obj([("ok", false.into()), ("error", e.into())]),
        Ok(_) => Val::obj([("ok", false.into()), ("error", "unexpected compositor reply".into())]),
    }
}

pub fn compositor_screenshot(filename: &str, selector: &str) -> Result<(), String> {
    let g = gio().ok_or("Gio unavailable")?;
    let (method, params) = unsafe {
        if !selector.is_empty() && selector != "0" {
            ("ScreenshotWindow", gv_tuple(g, &[gv_str(g, selector), gv_str(g, filename), (g.g_variant_new_boolean)(1), (g.g_variant_new_boolean)(0)]))
        } else {
            ("ScreenshotScreen", gv_tuple(g, &[gv_str(g, filename), (g.g_variant_new_boolean)(0)]))
        }
    };
    match compositor_call(method, params, 4000)? {
        Val::Arr(v) if matches!(v.first(), Some(Val::Bool(true))) => Ok(()),
        Val::Arr(v) => Err(v.get(1).and_then(|x| x.as_str()).unwrap_or("Compositor screenshot failed").to_string()),
        _ => Err("Compositor screenshot failed".into()),
    }
}

// ---------- MPRIS ----------
pub fn cmd_mpris(args: &Val) -> Val {
    let action = args.get_str("action").unwrap_or("status").trim().to_ascii_lowercase().replace('-', "_");
    let selector = args.get_str("player").unwrap_or("").trim().to_string();
    let players = list_mpris_players();
    if action == "players" {
        return Val::obj([("ok", true.into()), ("backend", "mpris_dbus_native".into()), ("count", (players.len() as i64).into()), ("players", Val::Arr(players))]);
    }
    let valid: Vec<Val> = players.into_iter().filter(|p| p.get_str("error").is_none()).collect();
    let target = pick_mpris_player(&valid, &selector);
    let Some(t) = target else {
        return Val::obj([("ok", false.into()), ("backend", "mpris_dbus_native".into()), ("error", "No active MPRIS media player found on D-Bus.".into())]);
    };
    if matches!(action.as_str(), "status" | "song_info" | "info" | "now_playing") {
        let mut out = t.clone();
        out.set("ok", true.into());
        out.set("backend", "mpris_dbus_native".into());
        out.set("action", action.into());
        return out;
    }
    let bus_name = t.get_str("busName").unwrap_or("").to_string();
    let identity = t.get_str("identity").unwrap_or("").to_string();
    let title = t.get_str("title").unwrap_or("").to_string();
    let method = match action.as_str() {
        "play" => Some("Play"),
        "pause" => Some("Pause"),
        "play_pause" | "toggle" => Some("PlayPause"),
        "next" => Some("Next"),
        "previous" | "prev" => Some("Previous"),
        "stop" => Some("Stop"),
        _ => None,
    };
    if let Some(m) = method {
        return match dbus_call(2, &bus_name, "/org/mpris/MediaPlayer2", "org.mpris.MediaPlayer2.Player", m, std::ptr::null_mut(), 1000) {
            Ok(_) => Val::obj([("ok", true.into()), ("backend", "mpris_dbus_native".into()), ("action", action.into()), ("player", identity.into()), ("title", title.into())]),
            Err(e) => Val::obj([("ok", false.into()), ("backend", "mpris_dbus_native".into()), ("action", action.into()), ("error", e.into())]),
        };
    }
    let Some(g) = gio() else {
        return Val::obj([("ok", false.into()), ("error", "Gio unavailable".into())]);
    };
    if action == "seek" {
        let sec = args.get_f64("offsetSeconds").or_else(|| args.get_f64("seconds")).unwrap_or(10.0);
        let us = (sec * 1_000_000.0).round() as i64;
        let params = unsafe { gv_tuple(g, &[(g.g_variant_new_int64)(us)]) };
        return match dbus_call(2, &bus_name, "/org/mpris/MediaPlayer2", "org.mpris.MediaPlayer2.Player", "Seek", params, 1000) {
            Ok(_) => Val::obj([("ok", true.into()), ("backend", "mpris_dbus_native".into()), ("action", "seek".into()), ("offsetSeconds", sec.into()), ("player", identity.into())]),
            Err(e) => Val::obj([("ok", false.into()), ("backend", "mpris_dbus_native".into()), ("error", e.into())]),
        };
    }
    if action == "set_position" {
        let sec = args.get_f64("positionSeconds").unwrap_or(0.0).max(0.0);
        let us = (sec * 1_000_000.0).round() as i64;
        let track = t.get_str("trackId").filter(|s| s.starts_with('/')).unwrap_or("/org/mpris/MediaPlayer2/TrackList/NoTrack");
        let params = unsafe { gv_tuple(g, &[gv_obj(g, track), (g.g_variant_new_int64)(us)]) };
        return match dbus_call(2, &bus_name, "/org/mpris/MediaPlayer2", "org.mpris.MediaPlayer2.Player", "SetPosition", params, 1000) {
            Ok(_) => Val::obj([("ok", true.into()), ("backend", "mpris_dbus_native".into()), ("action", "set_position".into()), ("positionSeconds", sec.into()), ("player", identity.into())]),
            Err(e) => Val::obj([("ok", false.into()), ("backend", "mpris_dbus_native".into()), ("error", e.into())]),
        };
    }
    if action == "volume" {
        let raw = args.get_f64("level").unwrap_or(100.0);
        let vol = (if raw > 1.0 { raw / 100.0 } else { raw }).clamp(0.0, 1.0);
        let params = unsafe { gv_tuple(g, &[gv_str(g, "org.mpris.MediaPlayer2.Player"), gv_str(g, "Volume"), (g.g_variant_new_variant)((g.g_variant_new_double)(vol))]) };
        return match dbus_call(2, &bus_name, "/org/mpris/MediaPlayer2", "org.freedesktop.DBus.Properties", "Set", params, 1000) {
            Ok(_) => Val::obj([("ok", true.into()), ("backend", "mpris_dbus_native".into()), ("action", "volume".into()), ("volume", vol.into()), ("player", identity.into())]),
            Err(e) => Val::obj([("ok", false.into()), ("backend", "mpris_dbus_native".into()), ("error", e.into())]),
        };
    }
    if action == "open_uri" {
        let uri = args.get_str("uri").or_else(|| args.get_str("url")).unwrap_or("").trim();
        if uri.is_empty() {
            return Val::obj([("ok", false.into()), ("error", "URI is required for open_uri.".into())]);
        }
        let params = unsafe { gv_tuple(g, &[gv_str(g, uri)]) };
        return match dbus_call(2, &bus_name, "/org/mpris/MediaPlayer2", "org.mpris.MediaPlayer2.Player", "OpenUri", params, 1500) {
            Ok(_) => Val::obj([("ok", true.into()), ("backend", "mpris_dbus_native".into()), ("action", "open_uri".into()), ("uri", uri.into()), ("player", identity.into())]),
            Err(e) => Val::obj([("ok", false.into()), ("backend", "mpris_dbus_native".into()), ("error", e.into())]),
        };
    }
    Val::obj([("ok", false.into()), ("error", format!("Unsupported MPRIS action: {action}").into())])
}

fn list_dbus_names(bus_type: c_int) -> Vec<String> {
    let Ok(Val::Arr(v)) = dbus_call(bus_type, "org.freedesktop.DBus", "/org/freedesktop/DBus", "org.freedesktop.DBus", "ListNames", std::ptr::null_mut(), 800) else {
        return vec![];
    };
    let Some(Val::Arr(names)) = v.first() else { return vec![]; };
    names.iter().filter_map(|x| x.as_str().map(str::to_string)).collect()
}

fn list_mpris_players() -> Vec<Val> {
    let mut names: Vec<String> = list_dbus_names(2).into_iter().filter(|n| n.starts_with("org.mpris.MediaPlayer2.")).collect();
    names.sort();
    names.into_iter().map(|bus_name| {
        let mut identity = bus_name.trim_start_matches("org.mpris.MediaPlayer2.").split('.').next().unwrap_or("player").to_string();
        let Some(g) = gio() else {
            return Val::obj([("busName", bus_name.into()), ("identity", identity.into()), ("error", "Gio unavailable".into())]);
        };
        let p_props = unsafe { gv_tuple(g, &[gv_str(g, "org.mpris.MediaPlayer2.Player")]) };
        let props = match dbus_call(2, &bus_name, "/org/mpris/MediaPlayer2", "org.freedesktop.DBus.Properties", "GetAll", p_props, 600) {
            Ok(Val::Arr(v)) => v.into_iter().next().unwrap_or(Val::Null),
            Err(e) => return Val::obj([("busName", bus_name.into()), ("identity", identity.into()), ("error", e.into())]),
            _ => Val::Null,
        };
        let p_id = unsafe { gv_tuple(g, &[gv_str(g, "org.mpris.MediaPlayer2"), gv_str(g, "Identity")]) };
        if let Ok(Val::Arr(v)) = dbus_call(2, &bus_name, "/org/mpris/MediaPlayer2", "org.freedesktop.DBus.Properties", "Get", p_id, 400) {
            if let Some(s) = v.first().and_then(|x| x.as_str()) {
                if !s.is_empty() { identity = s.to_string(); }
            }
        }
        let meta = props.get("Metadata");
        let artists = meta.and_then(|m| m.get("xesam:artist")).and_then(|a| match a {
            Val::Arr(items) => Some(items.iter().filter_map(|i| i.as_str()).collect::<Vec<_>>().join(", ")),
            Val::Str(s) => Some(s.clone()),
            _ => None,
        }).unwrap_or_default();
        let len_us = meta.and_then(|m| m.get_f64("mpris:length")).unwrap_or(0.0);
        let pos_us = props.get_f64("Position").unwrap_or(0.0);
        Val::obj([
            ("busName", bus_name.clone().into()),
            ("player", bus_name.trim_start_matches("org.mpris.MediaPlayer2.").into()),
            ("identity", identity.into()),
            ("playbackStatus", props.get_str("PlaybackStatus").unwrap_or("Unknown").into()),
            ("title", meta.and_then(|m| m.get_str("xesam:title")).unwrap_or("").into()),
            ("artist", artists.into()),
            ("album", meta.and_then(|m| m.get_str("xesam:album")).unwrap_or("").into()),
            ("url", meta.and_then(|m| m.get_str("xesam:url")).unwrap_or("").into()),
            ("trackId", meta.and_then(|m| m.get_str("mpris:trackid")).unwrap_or("").into()),
            ("lengthSeconds", ((len_us / 1_000_000.0 * 10.0).round() / 10.0).into()),
            ("positionSeconds", ((pos_us / 1_000_000.0 * 10.0).round() / 10.0).into()),
            ("volume", ((props.get_f64("Volume").unwrap_or(1.0) * 1000.0).round() / 1000.0).into()),
            ("canPlay", props.get_bool("CanPlay").unwrap_or(true).into()),
            ("canPause", props.get_bool("CanPause").unwrap_or(true).into()),
            ("canGoNext", props.get_bool("CanGoNext").unwrap_or(true).into()),
            ("canGoPrevious", props.get_bool("CanGoPrevious").unwrap_or(true).into()),
            ("canSeek", props.get_bool("CanSeek").unwrap_or(true).into()),
        ])
    }).collect()
}

fn pick_mpris_player<'a>(players: &'a [Val], selector: &str) -> Option<&'a Val> {
    if players.is_empty() { return None; }
    let needle = selector.trim().to_ascii_lowercase();
    if !needle.is_empty() {
        for p in players {
            let hay = format!(
                "{} {} {} {}",
                p.get_str("busName").unwrap_or(""),
                p.get_str("identity").unwrap_or(""),
                p.get_str("title").unwrap_or(""),
                p.get_str("url").unwrap_or("")
            ).to_ascii_lowercase();
            if hay.contains(&needle) || (needle == "youtube" && (hay.contains("chromium") || hay.contains("chrome") || hay.contains("firefox") || hay.contains("youtube"))) {
                return Some(p);
            }
        }
    }
    players.iter().find(|p| p.get_str("playbackStatus") == Some("Playing"))
        .or_else(|| players.iter().find(|p| p.get_str("playbackStatus") == Some("Paused")))
        .or_else(|| players.first())
}

// ---------- Portal Sessions + Tokens ----------
struct PortalSessions {
    sessions: BTreeMap<String, Val>,
}

static PORTALS: OnceLock<Mutex<PortalSessions>> = OnceLock::new();

fn portal_store() -> &'static Mutex<PortalSessions> {
    PORTALS.get_or_init(|| Mutex::new(PortalSessions { sessions: BTreeMap::new() }))
}

fn portal_tokens_path() -> PathBuf {
    data_root().join("portal-tokens.json")
}

pub fn load_portal_tokens() -> Val {
    fs::read_to_string(portal_tokens_path())
        .ok()
        .and_then(|s| Val::parse(&s).ok())
        .filter(|v| matches!(v, Val::Obj(_)))
        .unwrap_or_else(|| Val::Obj(BTreeMap::new()))
}

pub fn save_portal_token(iface: &str, token: &str) {
    if token.is_empty() { return; }
    let p = portal_tokens_path();
    if let Some(parent) = p.parent() {
        let _ = fs::create_dir_all(parent);
    }
    let mut all = load_portal_tokens();
    let ts = (crate::dl::now_ms() / 1000) as i64;
    all.set(iface, Val::obj([("restoreToken", token.into()), ("updatedAt", ts.into())]));
    let _ = fs::write(&p, all.to_json_string());
}

fn portal_get_props(iface: &str) -> Val {
    let Some(g) = gio() else { return Val::obj([("available", false.into())]); };
    let params = unsafe { gv_tuple(g, &[gv_str(g, iface)]) };
    match dbus_call(2, "org.freedesktop.portal.Desktop", "/org/freedesktop/portal/desktop", "org.freedesktop.DBus.Properties", "GetAll", params, 1500) {
        Ok(Val::Arr(v)) => {
            if let Some(Val::Obj(mut m)) = v.into_iter().next() {
                m.insert("available".into(), true.into());
                Val::Obj(m)
            } else {
                Val::obj([("available", false.into())])
            }
        }
        Err(e) => Val::obj([("available", false.into()), ("error", e.into())]),
        Ok(_) => Val::obj([("available", false.into())]),
    }
}

pub fn portal_has_permission(table: &str, perm_id: &str) -> bool {
    let Some(g) = gio() else { return false };
    let params = unsafe { gv_tuple(g, &[gv_str(g, table), gv_str(g, perm_id)]) };
    let Ok(Val::Arr(v)) = dbus_call(2, "org.freedesktop.impl.portal.PermissionStore", "/org/freedesktop/impl/portal/PermissionStore", "org.freedesktop.impl.portal.PermissionStore", "Lookup", params, 800) else {
        return false;
    };
    let Some(Val::Obj(apps)) = v.first() else { return false };
    apps.values().any(|vals| match vals {
        Val::Arr(arr) => arr.iter().any(|x| x.as_str().map(|s| s.eq_ignore_ascii_case("yes")).unwrap_or(false)),
        _ => false,
    })
}

struct PortalWaitCtx {
    done: AtomicBool,
    code: Mutex<Option<(i32, Val)>>,
}

extern "C" fn on_portal_resp(
    _conn: *mut c_void, _sender: *const c_char, _path: *const c_char, _iface: *const c_char, _sig: *const c_char,
    params: *mut c_void, ud: *mut c_void,
) {
    let Some(g) = gio() else { return };
    if ud.is_null() { return; }
    let ctx = unsafe { &*(ud as *const PortalWaitCtx) };
    if let Val::Arr(v) = gvar_to_val(g, params) {
        let code = v.first().and_then(|x| match x { Val::Num(n) => Some(*n as i32), _ => None }).unwrap_or(-1);
        let res = v.get(1).cloned().unwrap_or(Val::Obj(BTreeMap::new()));
        if let Ok(mut guard) = ctx.code.lock() {
            *guard = Some((code, res));
        }
        ctx.done.store(true, Ordering::Release);
    }
}

extern "C" fn noop_timer(_ud: *mut c_void) -> c_int { 1 }

pub fn portal_request_call(iface: &str, method: &str, params: *mut c_void, token: &str, timeout_ms: u64) -> Result<(i32, Val), String> {
    let g = gio().ok_or("GLib/Gio unavailable")?;
    let bus = session_bus().ok_or("Session D-Bus unavailable")?;
    let sender = unsafe { cstr_to_string((g.g_dbus_connection_get_unique_name)(bus)) }.trim_start_matches(':').replace('.', "_");
    let expected_path = format!("/org/freedesktop/portal/desktop/request/{sender}/{token}");
    let ctx = (g.g_main_context_new)();
    (g.g_main_context_push_thread_default)(ctx);
    let wait_state = Box::new(PortalWaitCtx { done: AtomicBool::new(false), code: Mutex::new(None) });
    let ud_ptr = Box::into_raw(wait_state);

    let c_dest = CString::new("org.freedesktop.portal.Desktop").unwrap();
    let c_iface = CString::new("org.freedesktop.portal.Request").unwrap();
    let c_sig = CString::new("Response").unwrap();
    let c_path = CString::new(expected_path).unwrap();
    let sub_id = (g.g_dbus_connection_signal_subscribe)(
        bus, c_dest.as_ptr(), c_iface.as_ptr(), c_sig.as_ptr(), c_path.as_ptr(),
        std::ptr::null(), 0, on_portal_resp as *const c_void, ud_ptr as *mut c_void, std::ptr::null(),
    );
    let src = (g.g_timeout_source_new)(80);
    (g.g_source_set_callback)(src, noop_timer as *const c_void, std::ptr::null_mut(), std::ptr::null());
    (g.g_source_attach)(src, ctx);

    let call_res = dbus_call(2, "org.freedesktop.portal.Desktop", "/org/freedesktop/portal/desktop", iface, method, params, 2500);
    let out = if let Err(e) = call_res {
        Err(e)
    } else {
        let deadline = Instant::now() + Duration::from_millis(timeout_ms.max(500));
        unsafe {
            while !(*ud_ptr).done.load(Ordering::Acquire) && Instant::now() < deadline {
                (g.g_main_context_iteration)(ctx, 1);
            }
            let guard = (*ud_ptr).code.lock().ok();
            match guard.and_then(|x| x.clone()) {
                Some((code, res)) => Ok((code, res)),
                None => Err(format!("Portal {iface}.{method} timed out awaiting Response.")),
            }
        }
    };
    (g.g_source_destroy)(src);
    (g.g_source_unref)(src);
    (g.g_dbus_connection_signal_unsubscribe)(bus, sub_id);
    (g.g_main_context_pop_thread_default)(ctx);
    (g.g_main_context_unref)(ctx);
    unsafe { drop(Box::from_raw(ud_ptr)); }
    out
}

fn portal_close(session_handle: &str) {
    if session_handle.is_empty() { return; }
    let _ = dbus_call(2, "org.freedesktop.portal.Desktop", session_handle, "org.freedesktop.portal.Session", "Close", std::ptr::null_mut(), 1500);
    if let Ok(mut st) = portal_store().lock() {
        st.sessions.remove(session_handle);
    }
}

pub fn cmd_portal_status() -> Val {
    let sess = std::env::var("XDG_SESSION_TYPE").unwrap_or_else(|_| "headless".into());
    let way = std::env::var("WAYLAND_DISPLAY").unwrap_or_default();
    let x11 = std::env::var("DISPLAY").unwrap_or_default();
    let de = std::env::var("XDG_CURRENT_DESKTOP").unwrap_or_default();
    let compositor = if sess == "wayland" || !way.is_empty() {
        if has_name(2, "org.gnome.Shell") { "gnome-shell/mutter" }
        else if has_name(2, "org.kde.KWin") { "kwin" }
        else if std::env::var_os("SWAYSOCK").is_some() { "sway" }
        else if std::env::var_os("HYPRLAND_INSTANCE_SIGNATURE").is_some() { "hyprland" }
        else { "wayland" }
    } else if !x11.is_empty() { "x11" } else { "unknown" };

    let portal_up = has_name(2, "org.freedesktop.portal.Desktop");
    let sc = if portal_up { portal_get_props("org.freedesktop.portal.ScreenCast") } else { Val::obj([("available", false.into())]) };
    let rd = if portal_up { portal_get_props("org.freedesktop.portal.RemoteDesktop") } else { Val::obj([("available", false.into())]) };
    let ss = if portal_up { portal_get_props("org.freedesktop.portal.Screenshot") } else { Val::obj([("available", false.into())]) };

    let mut limitations = Vec::new();
    if sess == "wayland" || !way.is_empty() {
        limitations.push("Wayland compositor isolates windows: global X11 synthetic input and silent focus/close depend on the compositor extension, RemoteDesktop portal, or uinput/ydotool backends.".into());
        limitations.push("ScreenCast, RemoteDesktop, and Screenshot portals require explicit user/compositor authorization.".into());
    }
    if crate::dl::which("grim").is_none() && crate::dl::which("gnome-screenshot").is_none() {
        limitations.push("No CLI Wayland screenshot binary (grim/gnome-screenshot) installed; screenshots require portal permission.".into());
    }
    let saved = load_portal_tokens();
    let has_rd_tok = saved.get("org.freedesktop.portal.RemoteDesktop").and_then(|v| v.get_str("restoreToken")).map(|s| !s.is_empty()).unwrap_or(false);
    let bitmask = |mask: i64, items: &[(i64, &str)]| -> Val {
        Val::Arr(items.iter().filter(|(b, _)| mask & b != 0).map(|(_, l)| (*l).into()).collect())
    };
    let sc_src = sc.get_i64("AvailableSourceTypes").unwrap_or(0);
    let sc_cur = sc.get_i64("AvailableCursorModes").unwrap_or(0);
    let rd_dev = rd.get_i64("AvailableDeviceTypes").unwrap_or(0);

    Val::obj([
        ("ok", true.into()),
        ("backend", "linux_xdg_portal".into()),
        ("sessionType", sess.into()),
        ("waylandDisplay", way.clone().into()),
        ("x11Display", x11.clone().into()),
        ("desktop", de.into()),
        ("compositor", compositor.into()),
        ("atspi2", Val::obj([("available", (crate::atspi::atspi_available() && (!x11.is_empty() || !way.is_empty())).into())])),
        ("ultronCompositor", compositor_ping()),
        ("pipewire", Val::obj([
            ("libpulseAvailable", crate::pulse::pulse_available().into()),
            ("wpctlAvailable", crate::dl::which("wpctl").is_some().into()),
            ("gstPipewireSrc", crate::dl::which("gst-launch-1.0").is_some().into()),
        ])),
        ("inputBackends", Val::obj([
            ("ydotoolAvailable", crate::dl::which("ydotool").is_some().into()),
            ("uinputWritable", crate::uinput::uinput_writable().into()),
            ("xdotoolAvailable", crate::dl::which("xdotool").is_some().into()),
            ("savedRemoteDesktopToken", has_rd_tok.into()),
        ])),
        ("portal", Val::obj([
            ("available", portal_up.into()),
            ("screenCast", Val::obj([
                ("available", sc.get_bool("available").unwrap_or(false).into()),
                ("version", sc.get("version").cloned().unwrap_or(Val::Null)),
                ("availableSourceTypes", sc_src.into()),
                ("availableSourceTypeNames", bitmask(sc_src, &[(1, "monitor"), (2, "window"), (4, "virtual")])),
                ("availableCursorModes", sc_cur.into()),
                ("availableCursorModeNames", bitmask(sc_cur, &[(1, "hidden"), (2, "embedded"), (4, "metadata")])),
                ("permissionGranted", portal_has_permission("screencast", "screencast").into()),
            ])),
            ("remoteDesktop", Val::obj([
                ("available", rd.get_bool("available").unwrap_or(false).into()),
                ("version", rd.get("version").cloned().unwrap_or(Val::Null)),
                ("availableDeviceTypes", rd_dev.into()),
                ("availableDeviceTypeNames", bitmask(rd_dev, &[(1, "keyboard"), (2, "pointer"), (4, "touchscreen")])),
                ("permissionGranted", portal_has_permission("remote-desktop", "remote-desktop").into()),
            ])),
            ("screenshot", Val::obj([
                ("available", ss.get_bool("available").unwrap_or(false).into()),
                ("version", ss.get("version").cloned().unwrap_or(Val::Null)),
                ("permissionGranted", portal_has_permission("screenshot", "screenshot").into()),
            ])),
        ])),
        ("limitations", Val::Arr(limitations)),
    ])
}

pub fn cmd_portal_session(iface: &str, args: &Val) -> Val {
    let action = args.get_str("action").unwrap_or("prepare").trim().to_ascii_lowercase();
    let dry_run = args.get_bool("dryRun").unwrap_or(false);
    let keep = args.get_bool("keepSession").unwrap_or(false);
    let parent_win = args.get_str("parentWindow").unwrap_or("").trim().to_string();
    let timeout_ms = args.get_i64("timeoutMs").unwrap_or(5000).clamp(500, 15000) as u64;
    if !matches!(action.as_str(), "prepare" | "start" | "close") {
        return Val::obj([("ok", false.into()), ("error", format!("Unsupported portal session action: {action}").into())]);
    }
    if action == "close" {
        let sh = args.get_str("sessionHandle").unwrap_or("").trim();
        if sh.is_empty() { return Val::obj([("ok", false.into()), ("error", "sessionHandle is required to close a portal session.".into())]); }
        portal_close(sh);
        return Val::obj([("ok", true.into()), ("backend", "linux_xdg_portal".into()), ("interface", iface.into()), ("action", "close".into()), ("closed", true.into()), ("sessionHandle", sh.into())]);
    }
    if dry_run {
        let st = cmd_portal_status();
        let key = if iface.ends_with("ScreenCast") { "screenCast" } else { "remoteDesktop" };
        let cap = st.get("portal").and_then(|p| p.get(key)).cloned().unwrap_or(Val::Obj(BTreeMap::new()));
        let ok = cap.get_bool("available").unwrap_or(false);
        return Val::obj([("ok", ok.into()), ("dryRun", true.into()), ("backend", "linux_xdg_portal".into()), ("interface", iface.into()), ("action", action.into()), ("capability", cap), ("userConsentRequired", true.into())]);
    }
    if !has_name(2, "org.freedesktop.portal.Desktop") {
        return Val::obj([("ok", false.into()), ("error", "org.freedesktop.portal.Desktop service is not running.".into())]);
    }
    let Some(g) = gio() else {
        return Val::obj([("ok", false.into()), ("error", "GLib/Gio unavailable".into())]);
    };
    let nonce = format!("{}_{}", std::process::id(), crate::dl::now_ms() % 1_000_000);
    let req_tok = format!("ultron_req_{nonce}");
    let sess_tok = format!("ultron_sess_{nonce}");
    let p_create = unsafe {
        let opts = gv_dict_asv(g, &[("handle_token", gv_str(g, &req_tok)), ("session_handle_token", gv_str(g, &sess_tok))]);
        gv_tuple(g, &[opts])
    };
    let (code, res) = match portal_request_call(iface, "CreateSession", p_create, &req_tok, 3000) {
        Ok(x) => x,
        Err(e) => return Val::obj([("ok", false.into()), ("backend", "linux_xdg_portal".into()), ("interface", iface.into()), ("stage", "CreateSession".into()), ("inhibited", false.into()), ("responseCode", (-1).into()), ("error", e.into())]),
    };
    let sh = res.get_str("session_handle").unwrap_or("").to_string();
    if code != 0 || sh.is_empty() {
        return Val::obj([("ok", false.into()), ("backend", "linux_xdg_portal".into()), ("interface", iface.into()), ("stage", "CreateSession".into()), ("inhibited", (code == 2).into()), ("responseCode", code.into()), ("error", format!("Portal CreateSession failed (response={code}).").into())]);
    }

    let sel_tok = format!("ultron_sel_{nonce}");
    let sel_stage = if iface.ends_with("ScreenCast") { "SelectSources" } else { "SelectDevices" };
    let p_sel = unsafe {
        let mut items: Vec<(&str, *mut c_void)> = vec![("handle_token", gv_str(g, &sel_tok))];
        if iface.ends_with("ScreenCast") {
            let src_t = args.get_i64("sourceTypes").unwrap_or(3) as u32;
            let cur_m = args.get_i64("cursorMode").unwrap_or(2) as u32;
            items.push(("types", (g.g_variant_new_uint32)(src_t)));
            items.push(("cursor_mode", (g.g_variant_new_uint32)(cur_m)));
            if let Some(rt) = args.get_str("restoreToken").filter(|s| !s.is_empty()) {
                items.push(("restore_token", gv_str(g, rt)));
                items.push(("persist_mode", (g.g_variant_new_uint32)(2)));
            }
        } else {
            let dev_t = args.get_i64("deviceTypes").unwrap_or(3) as u32;
            items.push(("types", (g.g_variant_new_uint32)(dev_t)));
            let saved = load_portal_tokens();
            let saved_tok = args.get_str("restoreToken").map(str::to_string).or_else(|| saved.get(iface).and_then(|v| v.get_str("restoreToken")).map(str::to_string));
            if action == "start" {
                if let Some(rt) = saved_tok.as_deref().filter(|s| !s.is_empty()) {
                    items.push(("restore_token", gv_str(g, rt)));
                }
                items.push(("persist_mode", (g.g_variant_new_uint32)(2)));
            }
        }
        gv_tuple(g, &[gv_obj(g, &sh), gv_dict_asv(g, &items)])
    };
    let sel_res = portal_request_call(iface, sel_stage, p_sel, &sel_tok, 3000);
    if !matches!(sel_res, Ok((0, _))) {
        let rc = sel_res.as_ref().map(|(c, _)| *c).unwrap_or(-1);
        portal_close(&sh);
        return Val::obj([("ok", false.into()), ("backend", "linux_xdg_portal".into()), ("interface", iface.into()), ("stage", sel_stage.into()), ("responseCode", rc.into()), ("error", format!("Portal {sel_stage} failed (response={rc}).").into())]);
    }
    if action == "prepare" {
        if keep {
            if let Ok(mut st) = portal_store().lock() {
                st.sessions.insert(sh.clone(), Val::obj([("interface", iface.into()), ("started", false.into())]));
            }
        } else {
            portal_close(&sh);
        }
        return Val::obj([
            ("ok", true.into()), ("backend", "linux_xdg_portal".into()), ("interface", iface.into()),
            ("action", "prepare".into()), ("sessionCreated", true.into()), ("sessionKeptOpen", keep.into()),
            ("sessionHandle", sh.into()), ("selectionStage", sel_stage.into()), ("started", false.into()),
            ("userConsentRequired", true.into()), ("permissionState", "awaiting_user_consent".into()),
            ("note", "Session prepared via D-Bus. Call with action='start' to request interactive compositor/user consent.".into()),
        ]);
    }
    let start_tok = format!("ultron_start_{nonce}");
    let p_start = unsafe { gv_tuple(g, &[gv_obj(g, &sh), gv_str(g, &parent_win), gv_dict_asv(g, &[("handle_token", gv_str(g, &start_tok))])]) };
    let (sc, sres) = match portal_request_call(iface, "Start", p_start, &start_tok, timeout_ms) {
        Ok(x) => x,
        Err(e) => {
            portal_close(&sh);
            return Val::obj([("ok", false.into()), ("backend", "linux_xdg_portal".into()), ("interface", iface.into()), ("stage", "Start".into()), ("permissionDenied", false.into()), ("responseCode", (-1).into()), ("error", e.into())]);
        }
    };
    if sc != 0 {
        portal_close(&sh);
        return Val::obj([("ok", false.into()), ("backend", "linux_xdg_portal".into()), ("interface", iface.into()), ("stage", "Start".into()), ("permissionDenied", (sc == 1 || sc == 2).into()), ("responseCode", sc.into()), ("error", "User/compositor cancelled or denied portal authorization.".into())]);
    }
    let streams = sres.get("streams").cloned().unwrap_or(Val::Arr(vec![]));
    let rtok = sres.get_str("restore_token").unwrap_or("").to_string();
    if !rtok.is_empty() {
        save_portal_token(iface, &rtok);
    }
    if let Ok(mut st) = portal_store().lock() {
        st.sessions.insert(sh.clone(), Val::obj([("interface", iface.into()), ("started", true.into()), ("streams", streams.clone())]));
    }
    Val::obj([
        ("ok", true.into()), ("backend", "linux_xdg_portal".into()), ("interface", iface.into()), ("action", "start".into()),
        ("started", true.into()), ("permissionState", "granted".into()), ("sessionHandle", sh.into()),
        ("streams", streams), ("devices", sres.get("devices").cloned().unwrap_or(Val::Null)), ("restoreToken", rtok.into()),
    ])
}

pub fn active_screencast_pipewire_node() -> Option<i64> {
    let st = portal_store().lock().ok()?;
    for sess in st.sessions.values() {
        if sess.get_str("interface") == Some("org.freedesktop.portal.ScreenCast") && sess.get_bool("started") == Some(true) {
            if let Some(Val::Arr(arr)) = sess.get("streams") {
                for s in arr {
                    if let Val::Arr(pair) = s {
                        if let Some(n) = pair.first().and_then(|v| match v { Val::Num(x) => Some(*x as i64), _ => None }) {
                            if n > 0 { return Some(n); }
                        }
                    } else if let Some(n) = s.get_i64("nodeId") {
                        if n > 0 { return Some(n); }
                    }
                }
            }
        }
    }
    None
}

pub fn active_remotedesktop_session(args: &Val) -> Option<(String, Val)> {
    let explicit = args.get_str("sessionHandle").unwrap_or("").trim().to_string();
    if let Ok(st) = portal_store().lock() {
        if !explicit.is_empty() {
            if let Some(info) = st.sessions.get(&explicit) {
                if info.get_str("interface") == Some("org.freedesktop.portal.RemoteDesktop") && info.get_bool("started") == Some(true) {
                    return Some((explicit, info.clone()));
                }
            }
        }
        for (h, info) in st.sessions.iter().rev() {
            if info.get_str("interface") == Some("org.freedesktop.portal.RemoteDesktop") && info.get_bool("started") == Some(true) {
                return Some((h.clone(), info.clone()));
            }
        }
    }
    if !args.get_bool("skipRestore").unwrap_or(false) {
        let saved = load_portal_tokens();
        if let Some(rtok) = saved.get("org.freedesktop.portal.RemoteDesktop").and_then(|v| v.get_str("restoreToken")).filter(|s| !s.is_empty()) {
            let res = cmd_portal_session("org.freedesktop.portal.RemoteDesktop", &Val::obj([("action", "start".into()), ("restoreToken", rtok.into()), ("timeoutMs", 3000.into())]));
            if res.get_bool("ok") == Some(true) {
                if let Some(sh) = res.get_str("sessionHandle") {
                    return Some((sh.to_string(), res));
                }
            }
        }
    }
    None
}

fn char_to_keysym(ch: char) -> i32 {
    match ch {
        '\n' | '\r' => 0xFF0D,
        '\t' => 0xFF09,
        '\x08' => 0xFF08,
        ' ' => 0x0020,
        c if (0x20..=0x7E).contains(&(c as u32)) => c as i32,
        c => 0x0100_0000 | (c as i32),
    }
}

pub fn dispatch_remotedesktop_input(session_handle: &str, info: &Val, cmd: &str, args: &Val) -> Result<Option<Val>, String> {
    let g = gio().ok_or("Gio unavailable")?;
    let mut sent = 0i64;
    let empty_opts = || {
        let b = (g.g_variant_builder_new)(b"a{sv}\0".as_ptr() as *const c_char);
        let out = (g.g_variant_builder_end)(b);
        (g.g_variant_builder_unref)(b);
        out
    };
    if cmd == "type_text" {
        for ch in args.get_str("text").unwrap_or("").chars() {
            let ks = char_to_keysym(ch);
            for state in [1u32, 0u32] {
                let p = unsafe { gv_tuple(g, &[gv_obj(g, session_handle), empty_opts(), (g.g_variant_new_int32)(ks), (g.g_variant_new_uint32)(state)]) };
                dbus_call(2, "org.freedesktop.portal.Desktop", "/org/freedesktop/portal/desktop", "org.freedesktop.portal.RemoteDesktop", "NotifyKeyboardKeysym", p, 1500)?;
                sent += 1;
            }
        }
        return Ok(Some(Val::obj([("ok", true.into()), ("backend", "xdg_portal_remotedesktop".into()), ("sessionHandle", session_handle.into()), ("eventsSent", sent.into())])));
    }
    if cmd == "key_combo" {
        let combo = args.get_str("combo").unwrap_or("");
        let syms: Vec<i32> = combo.split('+').map(|s| s.trim()).filter(|s| !s.is_empty()).map(|p| match p.to_ascii_uppercase().as_str() {
            "CTRL" => 0xFFE3, "ALT" => 0xFFE9, "SHIFT" => 0xFFE1, "SUPER" => 0xFFEB,
            "ENTER" | "RETURN" => 0xFF0D, "BACKSPACE" => 0xFF08, "DELETE" => 0xFFFF, "INSERT" => 0xFF63,
            "TAB" => 0xFF09, "ESC" => 0xFF1B, "SPACE" => 0x0020,
            "UP" => 0xFF52, "DOWN" => 0xFF54, "LEFT" => 0xFF51, "RIGHT" => 0xFF53,
            "HOME" => 0xFF50, "END" => 0xFF57, "PAGEUP" => 0xFF55, "PAGEDOWN" => 0xFF56,
            "F1" => 0xFFBE, "F2" => 0xFFBF, "F3" => 0xFFC0, "F4" => 0xFFC1, "F5" => 0xFFC2, "F6" => 0xFFC3,
            "F7" => 0xFFC4, "F8" => 0xFFC5, "F9" => 0xFFC6, "F10" => 0xFFC7, "F11" => 0xFFC8, "F12" => 0xFFC9,
            _ => {
                let c = p.chars().next().unwrap_or(' ');
                char_to_keysym(if p.len() == 1 { c.to_ascii_lowercase() } else { c })
            }
        }).collect();
        for &ks in &syms {
            let p = unsafe { gv_tuple(g, &[gv_obj(g, session_handle), empty_opts(), (g.g_variant_new_int32)(ks), (g.g_variant_new_uint32)(1)]) };
            dbus_call(2, "org.freedesktop.portal.Desktop", "/org/freedesktop/portal/desktop", "org.freedesktop.portal.RemoteDesktop", "NotifyKeyboardKeysym", p, 1500)?;
            sent += 1;
        }
        for &ks in syms.iter().rev() {
            let p = unsafe { gv_tuple(g, &[gv_obj(g, session_handle), empty_opts(), (g.g_variant_new_int32)(ks), (g.g_variant_new_uint32)(0)]) };
            dbus_call(2, "org.freedesktop.portal.Desktop", "/org/freedesktop/portal/desktop", "org.freedesktop.portal.RemoteDesktop", "NotifyKeyboardKeysym", p, 1500)?;
            sent += 1;
        }
        return Ok(Some(Val::obj([("ok", true.into()), ("backend", "xdg_portal_remotedesktop".into()), ("sessionHandle", session_handle.into()), ("eventsSent", sent.into())])));
    }
    if cmd == "mouse" {
        let stream_id = info.get("streams").and_then(|s| match s {
            Val::Arr(arr) => arr.first().and_then(|f| match f {
                Val::Arr(pair) => pair.first().and_then(|n| match n { Val::Num(x) => Some(*x as u32), _ => None }),
                _ => None,
            }),
            _ => None,
        }).unwrap_or(0);
        let x = args.get_f64("x").unwrap_or(0.0);
        let y = args.get_f64("y").unwrap_or(0.0);
        let p = unsafe { gv_tuple(g, &[gv_obj(g, session_handle), empty_opts(), (g.g_variant_new_uint32)(stream_id), (g.g_variant_new_double)(x), (g.g_variant_new_double)(y)]) };
        dbus_call(2, "org.freedesktop.portal.Desktop", "/org/freedesktop/portal/desktop", "org.freedesktop.portal.RemoteDesktop", "NotifyPointerMotionAbsolute", p, 1500)?;
        sent += 1;
        let act = args.get_str("action").unwrap_or("move").to_ascii_lowercase();
        let btn = match act.as_str() { "right_click" => 273i32, "middle_click" => 274, _ => 272 };
        let clicks = if act == "double_click" { 2 } else if matches!(act.as_str(), "click" | "left_click" | "right_click" | "middle_click") { 1 } else { 0 };
        for _ in 0..clicks {
            for state in [1u32, 0u32] {
                let bp = unsafe { gv_tuple(g, &[gv_obj(g, session_handle), empty_opts(), (g.g_variant_new_int32)(btn), (g.g_variant_new_uint32)(state)]) };
                dbus_call(2, "org.freedesktop.portal.Desktop", "/org/freedesktop/portal/desktop", "org.freedesktop.portal.RemoteDesktop", "NotifyPointerButton", bp, 1500)?;
                sent += 1;
            }
        }
        if act == "scroll_up" || act == "scroll_down" {
            let steps = if act == "scroll_up" { -1i32 } else { 1 };
            let ap = unsafe { gv_tuple(g, &[gv_obj(g, session_handle), empty_opts(), (g.g_variant_new_uint32)(0), (g.g_variant_new_int32)(steps)]) };
            dbus_call(2, "org.freedesktop.portal.Desktop", "/org/freedesktop/portal/desktop", "org.freedesktop.portal.RemoteDesktop", "NotifyPointerAxisDiscrete", ap, 1500)?;
            sent += 1;
        }
        return Ok(Some(Val::obj([("ok", true.into()), ("backend", "xdg_portal_remotedesktop".into()), ("sessionHandle", session_handle.into()), ("eventsSent", sent.into())])));
    }
    Ok(None)
}

// ---------- Native D-Bus System Actions & App org.gtk.Actions ----------
pub fn cmd_dbus_native(args: &Val) -> Val {
    let mut action = args.get_str("action").unwrap_or("").trim().to_ascii_lowercase();
    if matches!(action.as_str(), "volume_get" | "volume_set" | "volume_delta" | "mute" | "unmute" | "toggle_mute") {
        let vol_act = match action.as_str() { "volume_get" => "get", "volume_set" => "set", other => other };
        let mut a = args.clone();
        a.set("action", vol_act.into());
        if a.get("app").is_none() { if let Some(p) = args.get_str("player") { a.set("app", p.into()); } }
        return crate::pulse::cmd_audio_volume(&a);
    }
    if matches!(action.as_str(), "play_pause" | "next" | "prev" | "previous" | "mpris_play_pause" | "mpris_next" | "mpris_prev" | "mpris_status") {
        let m_act = action.strip_prefix("mpris_").unwrap_or(&action);
        if args.get_bool("dryRun") == Some(true) {
            return Val::obj([("ok", true.into()), ("dryRun", true.into()), ("backend", "mpris_dbus_native".into()), ("action", m_act.into()), ("player", args.get_str("player").unwrap_or("").into())]);
        }
        return cmd_mpris(&Val::obj([("action", m_act.into()), ("player", args.get_str("player").unwrap_or("").into())]));
    }
    if action == "brightness" {
        action = if args.get("percent").is_some() { "brightness_set" } else { "brightness_get" }.into();
    } else if action == "power_profile" {
        action = if args.get_str("profile").map(|s| !s.is_empty()).unwrap_or(false) { "power_profile_set" } else { "power_profile_get" }.into();
    }
    let Some(g) = gio() else {
        return Val::obj([("ok", false.into()), ("error", "GLib/Gio D-Bus bindings unavailable.".into())]);
    };
    if action == "notify" {
        let title = args.get_str("title").unwrap_or("ULTRON").chars().take(120).collect::<String>();
        let body = args.get_str("body").unwrap_or("").chars().take(500).collect::<String>();
        let p = unsafe {
            let empty_as = (g.g_variant_builder_end)({ let b = (g.g_variant_builder_new)(b"as\0".as_ptr() as *const c_char); b });
            let empty_asv = gv_dict_asv(g, &[]);
            gv_tuple(g, &[gv_str(g, "ULTRON"), (g.g_variant_new_uint32)(0), gv_str(g, ""), gv_str(g, &title), gv_str(g, &body), empty_as, empty_asv, (g.g_variant_new_int32)(5000)])
        };
        return match dbus_call(2, "org.freedesktop.Notifications", "/org/freedesktop/Notifications", "org.freedesktop.Notifications", "Notify", p, 3000) {
            Ok(Val::Arr(v)) => Val::obj([("ok", true.into()), ("backend", "ubuntu_dbus_native".into()), ("action", action.into()), ("notificationId", v.first().and_then(|x| match x { Val::Num(n) => Some(*n as i64), _ => None }).unwrap_or(0).into())]),
            Err(e) => Val::obj([("ok", false.into()), ("backend", "ubuntu_dbus_native".into()), ("action", action.into()), ("error", e.into())]),
            _ => Val::obj([("ok", false.into())]),
        };
    }
    if action == "brightness_get" {
        for (dest, obj, iface, prop) in [
            ("org.gnome.SettingsDaemon.Power", "/org/gnome/SettingsDaemon/Power", "org.gnome.SettingsDaemon.Power.Screen", "Brightness"),
            ("org.gnome.Shell.Brightness", "/org/gnome/Shell/Brightness", "org.gnome.Shell.Brightness", "Brightness"),
        ] {
            let p = unsafe { gv_tuple(g, &[gv_str(g, iface), gv_str(g, prop)]) };
            if let Ok(Val::Arr(v)) = dbus_call(2, dest, obj, "org.freedesktop.DBus.Properties", "Get", p, 1200) {
                if let Some(Val::Num(n)) = v.first() {
                    return Val::obj([("ok", true.into()), ("backend", "ubuntu_dbus_native".into()), ("action", action.into()), ("brightness", (n.round() as i64).into())]);
                }
            }
        }
        if let Ok(entries) = fs::read_dir("/sys/class/backlight") {
            let mut devs: Vec<_> = entries.flatten().collect();
            devs.sort_by_key(|e| e.file_name());
            for entry in devs {
                let p = entry.path();
                if let (Ok(c), Ok(m)) = (fs::read_to_string(p.join("brightness")), fs::read_to_string(p.join("max_brightness"))) {
                    if let (Ok(cv), Ok(mv)) = (c.trim().parse::<f64>(), m.trim().parse::<f64>()) {
                        let pct = ((cv / mv.max(1.0)) * 100.0).round() as i64;
                        return Val::obj([("ok", true.into()), ("backend", "linux_sysfs_backlight".into()), ("action", action.into()), ("device", entry.file_name().to_string_lossy().into_owned().into()), ("brightness", pct.into())]);
                    }
                }
            }
        }
        return Val::obj([("ok", false.into()), ("backend", "ubuntu_dbus_native".into()), ("action", action.into()), ("error", "No screen brightness interface found.".into())]);
    }
    if action == "brightness_set" {
        let pct = args.get_i64("percent").unwrap_or(50).clamp(5, 100);
        for (dest, obj, iface, prop, is_i) in [
            ("org.gnome.SettingsDaemon.Power", "/org/gnome/SettingsDaemon/Power", "org.gnome.SettingsDaemon.Power.Screen", "Brightness", true),
            ("org.gnome.Shell.Brightness", "/org/gnome/Shell/Brightness", "org.gnome.Shell.Brightness", "Brightness", false),
        ] {
            let val = (g.g_variant_new_variant)(if is_i { (g.g_variant_new_int32)(pct as i32) } else { (g.g_variant_new_double)(pct as f64) });
            let p = unsafe { gv_tuple(g, &[gv_str(g, iface), gv_str(g, prop), val]) };
            if dbus_call(2, dest, obj, "org.freedesktop.DBus.Properties", "Set", p, 1200).is_ok() {
                return Val::obj([("ok", true.into()), ("backend", "ubuntu_dbus_native".into()), ("action", action.into()), ("brightness", pct.into())]);
            }
        }
        return Val::obj([("ok", false.into()), ("backend", "ubuntu_dbus_native".into()), ("action", action.into()), ("error", "Screen brightness D-Bus set failed.".into())]);
    }
    if action == "network_state" {
        let p = unsafe { gv_tuple(g, &[gv_str(g, "org.freedesktop.NetworkManager"), gv_str(g, "State")]) };
        return match dbus_call(1, "org.freedesktop.NetworkManager", "/org/freedesktop/NetworkManager", "org.freedesktop.DBus.Properties", "Get", p, 3000) {
            Ok(Val::Arr(v)) => Val::obj([("ok", true.into()), ("backend", "ubuntu_dbus_native".into()), ("action", action.into()), ("nmState", v.first().cloned().unwrap_or(0.into()))]),
            Err(e) => Val::obj([("ok", false.into()), ("backend", "ubuntu_dbus_native".into()), ("action", action.into()), ("error", e.into())]),
            _ => Val::obj([("ok", false.into())]),
        };
    }
    if action == "network_details" { return network_details_dbus(); }
    if action == "wifi_scan" { return wifi_scan_dbus(); }
    if action == "power_profile_get" || action == "power_profile_set" {
        let set_p = if action == "power_profile_set" { args.get_str("profile") } else { None };
        let prof = power_profile_dbus(set_p);
        return Val::obj([("ok", (!prof.is_empty()).into()), ("backend", "ubuntu_dbus_native".into()), ("action", action.into()), ("powerProfile", prof.into())]);
    }
    if matches!(action.as_str(), "acpi_status" | "conservation_mode" | "rapid_charge" | "usb_charging" | "fan_mode" | "fn_lock" | "platform_profile") {
        if action == "acpi_status" {
            let mut st = crate::sys_hw::acpi_status();
            st.set("action", action.into());
            return st;
        }
        let val = args.get("value").or_else(|| args.get("enabled")).or_else(|| args.get("profile")).or_else(|| args.get("mode"));
        if val.is_none() && matches!(action.as_str(), "conservation_mode" | "rapid_charge" | "usb_charging" | "fn_lock") {
            let mut st = crate::sys_hw::acpi_status();
            st.set("action", action.into());
            return st;
        }
        return crate::sys_hw::acpi_set_feature(&action, val, args.get_bool("dryRun").unwrap_or(false));
    }
    if matches!(action.as_str(), "app_dbus_list" | "dbus_app_list" | "app_dbus_actions" | "dbus_app_actions" | "app_dbus_activate" | "dbus_app_activate") {
        return app_dbus_actions(&action, args);
    }
    Val::obj([("ok", false.into()), ("error", format!("Unsupported native D-Bus action: {action}.").into())])
}

pub fn power_profile_dbus(set_profile: Option<&str>) -> String {
    let Some(g) = gio() else { return String::new() };
    for (dest, obj) in [
        ("org.freedesktop.UPower.PowerProfiles", "/org/freedesktop/UPower/PowerProfiles"),
        ("net.hadess.PowerProfiles", "/net/hadess/PowerProfiles"),
    ] {
        if let Some(p_val) = set_profile.filter(|s| !s.is_empty()) {
            let p = unsafe { gv_tuple(g, &[gv_str(g, dest), gv_str(g, "ActiveProfile"), (g.g_variant_new_variant)(gv_str(g, p_val))]) };
            if dbus_call(1, dest, obj, "org.freedesktop.DBus.Properties", "Set", p, 1500).is_err() {
                continue;
            }
        }
        let p = unsafe { gv_tuple(g, &[gv_str(g, dest), gv_str(g, "ActiveProfile")]) };
        if let Ok(Val::Arr(v)) = dbus_call(1, dest, obj, "org.freedesktop.DBus.Properties", "Get", p, 1000) {
            if let Some(s) = v.first().and_then(|x| x.as_str()) {
                return s.to_string();
            }
        }
    }
    String::new()
}

fn network_details_dbus() -> Val {
    let Some(g) = gio() else { return Val::obj([("ok", false.into()), ("error", "Gio unavailable".into())]); };
    let p = unsafe { gv_tuple(g, &[gv_str(g, "org.freedesktop.NetworkManager")]) };
    let props = match dbus_call(1, "org.freedesktop.NetworkManager", "/org/freedesktop/NetworkManager", "org.freedesktop.DBus.Properties", "GetAll", p, 1500) {
        Ok(Val::Arr(v)) => v.into_iter().next().unwrap_or(Val::Null),
        Err(e) => return Val::obj([("ok", false.into()), ("backend", "networkmanager_dbus_native".into()), ("error", e.into())]),
        _ => Val::Null,
    };
    let mut devices = Vec::new();
    if let Some(Val::Arr(paths)) = props.get("Devices") {
        for dev in paths.iter().take(16) {
            let Some(dp) = dev.as_str() else { continue };
            let p2 = unsafe { gv_tuple(g, &[gv_str(g, "org.freedesktop.NetworkManager.Device")]) };
            if let Ok(Val::Arr(v)) = dbus_call(1, "org.freedesktop.NetworkManager", dp, "org.freedesktop.DBus.Properties", "GetAll", p2, 800) {
                if let Some(dprops) = v.first() {
                    devices.push(Val::obj([
                        ("interface", dprops.get_str("Interface").unwrap_or("").into()),
                        ("deviceType", dprops.get_i64("DeviceType").unwrap_or(0).into()),
                        ("state", dprops.get_i64("State").unwrap_or(0).into()),
                        ("managed", dprops.get_bool("Managed").unwrap_or(false).into()),
                    ]));
                }
            }
        }
    }
    Val::obj([
        ("ok", true.into()),
        ("backend", "networkmanager_dbus_native".into()),
        ("nmState", props.get_i64("State").unwrap_or(0).into()),
        ("connectivity", props.get_i64("Connectivity").unwrap_or(0).into()),
        ("networkingEnabled", props.get_bool("NetworkingEnabled").unwrap_or(false).into()),
        ("wirelessEnabled", props.get_bool("WirelessEnabled").unwrap_or(false).into()),
        ("devices", Val::Arr(devices)),
    ])
}

fn wifi_scan_dbus() -> Val {
    let Some(g) = gio() else { return Val::obj([("ok", false.into()), ("error", "Gio unavailable".into())]); };
    let devs = match dbus_call(1, "org.freedesktop.NetworkManager", "/org/freedesktop/NetworkManager", "org.freedesktop.NetworkManager", "GetDevices", std::ptr::null_mut(), 1500) {
        Ok(Val::Arr(v)) => match v.into_iter().next() { Some(Val::Arr(a)) => a, _ => vec![] },
        Err(e) => return Val::obj([("ok", false.into()), ("backend", "networkmanager_dbus_native".into()), ("error", e.into())]),
        _ => vec![],
    };
    let mut aps = Vec::new();
    for dev in devs {
        let Some(dp) = dev.as_str() else { continue };
        let p_d = unsafe { gv_tuple(g, &[gv_str(g, "org.freedesktop.NetworkManager.Device")]) };
        let Ok(Val::Arr(dv)) = dbus_call(1, "org.freedesktop.NetworkManager", dp, "org.freedesktop.DBus.Properties", "GetAll", p_d, 800) else { continue };
        if dv.first().and_then(|d| d.get_i64("DeviceType")).unwrap_or(0) != 2 { continue; }
        let p_w = unsafe { gv_tuple(g, &[gv_str(g, "org.freedesktop.NetworkManager.Device.Wireless")]) };
        let Ok(Val::Arr(wv)) = dbus_call(1, "org.freedesktop.NetworkManager", dp, "org.freedesktop.DBus.Properties", "GetAll", p_w, 800) else { continue };
        let Some(wp) = wv.first() else { continue };
        let active_ap = wp.get_str("ActiveAccessPoint").unwrap_or("");
        if let Some(Val::Arr(ap_paths)) = wp.get("AccessPoints") {
            for ap_p in ap_paths.iter().take(30) {
                let Some(ap_s) = ap_p.as_str() else { continue };
                let p_ap = unsafe { gv_tuple(g, &[gv_str(g, "org.freedesktop.NetworkManager.AccessPoint")]) };
                let Ok(Val::Arr(av)) = dbus_call(1, "org.freedesktop.NetworkManager", ap_s, "org.freedesktop.DBus.Properties", "GetAll", p_ap, 500) else { continue };
                let Some(ap) = av.first() else { continue };
                let ssid = match ap.get("Ssid") {
                    Some(Val::Arr(bs)) => {
                        let bytes: Vec<u8> = bs.iter().filter_map(|b| match b { Val::Num(n) => Some(*n as u8), _ => None }).collect();
                        String::from_utf8_lossy(&bytes).trim().to_string()
                    }
                    Some(Val::Str(s)) => s.trim().to_string(),
                    _ => String::new(),
                };
                if ssid.is_empty() { continue; }
                aps.push(Val::obj([
                    ("connected", (ap_s == active_ap).into()),
                    ("ssid", ssid.into()),
                    ("signal", ap.get_i64("Strength").unwrap_or(0).into()),
                    ("frequency", ap.get_i64("Frequency").unwrap_or(0).into()),
                ]));
            }
        }
    }
    aps.sort_by(|a, b| {
        let ac = a.get_bool("connected").unwrap_or(false);
        let bc = b.get_bool("connected").unwrap_or(false);
        bc.cmp(&ac).then_with(|| b.get_i64("signal").unwrap_or(0).cmp(&a.get_i64("signal").unwrap_or(0)))
    });
    Val::obj([("ok", true.into()), ("backend", "networkmanager_dbus_native".into()), ("count", (aps.len() as i64).into()), ("networks", Val::Arr(aps))])
}

fn is_valid_obj_path(p: &str) -> bool {
    p == "/" || (p.starts_with('/') && !p.ends_with('/') && !p.contains("//")
        && p[1..].split('/').all(|seg| !seg.is_empty() && seg.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_')))
}

fn infer_app_paths(bus_name: &str, explicit: &str) -> Vec<String> {
    if !explicit.is_empty() {
        return if is_valid_obj_path(explicit) { vec![explicit.to_string()] } else { vec![] };
    }
    let slashed = format!("/{}", bus_name.trim_matches('.').replace('.', "/"));
    [slashed, "/org/gtk/Application".into(), "/org/freedesktop/Application".into()]
        .into_iter()
        .filter(|p| is_valid_obj_path(p))
        .collect()
}

fn app_dbus_actions(action: &str, args: &Val) -> Val {
    let Some(g) = gio() else { return Val::obj([("ok", false.into()), ("error", "Gio unavailable".into())]); };
    if action == "app_dbus_list" || action == "dbus_app_list" {
        let needle = args.get_str("app").or_else(|| args.get_str("busName")).unwrap_or("").trim().to_ascii_lowercase();
        let mut apps = Vec::new();
        for name in list_dbus_names(2) {
            if name.starts_with(':') || name == "org.freedesktop.DBus" { continue; }
            if !needle.is_empty() && !name.to_ascii_lowercase().contains(&needle) { continue; }
            for obj_p in infer_app_paths(&name, "") {
                if let Ok(Val::Arr(v)) = dbus_call(2, &name, &obj_p, "org.gtk.Actions", "DescribeAll", std::ptr::null_mut(), 400) {
                    if let Some(Val::Obj(map)) = v.first() {
                        let keys: Vec<Val> = map.keys().take(30).map(|k| k.as_str().into()).collect();
                        apps.push(Val::obj([("busName", name.clone().into()), ("objectPath", obj_p.into()), ("actionCount", (map.len() as i64).into()), ("actions", Val::Arr(keys))]));
                        break;
                    }
                }
            }
        }
        return Val::obj([("ok", true.into()), ("backend", "app_dbus_actions".into()), ("action", action.into()), ("count", (apps.len() as i64).into()), ("apps", Val::Arr(apps))]);
    }
    let mut bus_name = args.get_str("busName").or_else(|| args.get_str("app")).unwrap_or("").trim().to_string();
    if !bus_name.is_empty() && !bus_name.contains('.') {
        let low = bus_name.to_ascii_lowercase();
        if let Some(hit) = list_dbus_names(2).into_iter().find(|n| !n.starts_with(':') && n.to_ascii_lowercase().contains(&low)) {
            bus_name = hit;
        }
    }
    if bus_name.is_empty() || !bus_name.contains('.') {
        return Val::obj([("ok", false.into()), ("backend", "app_dbus_actions".into()), ("error", "Target D-Bus application busName is required.".into())]);
    }
    let explicit_p = args.get_str("objectPath").unwrap_or("").trim();
    if action == "app_dbus_actions" || action == "dbus_app_actions" {
        for obj_p in infer_app_paths(&bus_name, explicit_p) {
            if let Ok(Val::Arr(v)) = dbus_call(2, &bus_name, &obj_p, "org.gtk.Actions", "DescribeAll", std::ptr::null_mut(), 1200) {
                if let Some(Val::Obj(map)) = v.first() {
                    let mut out_map = BTreeMap::new();
                    for (k, val) in map {
                        if let Val::Arr(tup) = val {
                            let enabled = matches!(tup.first(), Some(Val::Bool(true)));
                            let pt = tup.get(1).and_then(|x| x.as_str()).unwrap_or("");
                            let sc = match tup.get(2) { Some(Val::Arr(a)) => a.len() as i64, _ => 0 };
                            out_map.insert(k.clone(), Val::obj([("enabled", enabled.into()), ("paramType", pt.into()), ("stateCount", sc.into())]));
                        }
                    }
                    return Val::obj([("ok", true.into()), ("backend", "app_dbus_actions".into()), ("busName", bus_name.into()), ("objectPath", obj_p.into()), ("actions", Val::Obj(out_map))]);
                }
            }
        }
        return Val::obj([("ok", false.into()), ("backend", "app_dbus_actions".into()), ("busName", bus_name.into()), ("error", "org.gtk.Actions not exposed on target bus name.".into())]);
    }
    let act_name = args.get_str("actionName").or_else(|| args.get_str("target")).unwrap_or("").trim();
    if act_name.is_empty() {
        return Val::obj([("ok", false.into()), ("backend", "app_dbus_actions".into()), ("error", "actionName is required for app_dbus_activate.".into())]);
    }
    let raw_param = args.get("param").or_else(|| args.get("value"));
    let has_param = raw_param.is_some() && raw_param != Some(&Val::Str(String::new())) && raw_param != Some(&Val::Null);
    if args.get_bool("dryRun") == Some(true) {
        return Val::obj([("ok", true.into()), ("dryRun", true.into()), ("backend", "app_dbus_actions".into()), ("busName", bus_name.into()), ("actionName", act_name.into()), ("paramCount", (if has_param { 1i64 } else { 0 }).into())]);
    }
    let mut last_err = String::new();
    for obj_p in infer_app_paths(&bus_name, explicit_p) {
        for (iface, method) in [("org.gtk.Actions", "Activate"), ("org.freedesktop.Application", "ActivateAction")] {
            let p = unsafe {
                let av_b = (g.g_variant_builder_new)(b"av\0".as_ptr() as *const c_char);
                if has_param {
                    let item = match raw_param {
                        Some(Val::Bool(b)) => (g.g_variant_new_boolean)(*b as i32),
                        Some(Val::Num(n)) if (*n - n.round()).abs() == 0.0 => (g.g_variant_new_int32)(*n as i32),
                        Some(Val::Str(s)) => gv_str(g, s),
                        Some(other) => gv_str(g, &other.to_json_string()),
                        None => gv_str(g, ""),
                    };
                    (g.g_variant_builder_add_value)(av_b, (g.g_variant_new_variant)(item));
                }
                let av = (g.g_variant_builder_end)(av_b);
                (g.g_variant_builder_unref)(av_b);
                let asv = gv_dict_asv(g, &[]);
                gv_tuple(g, &[gv_str(g, act_name), av, asv])
            };
            match dbus_call(2, &bus_name, &obj_p, iface, method, p, 1500) {
                Ok(_) => return Val::obj([("ok", true.into()), ("backend", "app_dbus_actions".into()), ("interface", iface.into()), ("busName", bus_name.into()), ("objectPath", obj_p.into()), ("actionName", act_name.into())]),
                Err(e) => last_err = e,
            }
        }
    }
    Val::obj([("ok", false.into()), ("backend", "app_dbus_actions".into()), ("busName", bus_name.into()), ("actionName", act_name.into()), ("error", if last_err.is_empty() { "Activate failed.".into() } else { last_err.into() })])
}

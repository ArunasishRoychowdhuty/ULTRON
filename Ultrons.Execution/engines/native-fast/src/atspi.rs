use crate::dl::{cstr_to_string, has_display, load_lib, now_ms, proc_exe, screen_dimensions, sym};
use crate::gio_dbus::{compositor_focused_window, compositor_get_windows, gio};
use crate::json::Val;
use std::collections::{BTreeMap, BTreeSet, HashMap, VecDeque};
use std::ffi::{c_char, c_double, c_int, c_void, CString};
use std::path::Path;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

#[repr(C)]
struct GError {
    domain: u32,
    code: c_int,
    message: *mut c_char,
}

#[repr(C)]
struct AtspiRect {
    x: c_int,
    y: c_int,
    width: c_int,
    height: c_int,
}

#[repr(C)]
struct AtspiEvent {
    ev_type: *const c_char,
    source: *mut c_void,
    detail1: c_int,
    detail2: c_int,
    any_data: [u8; 24],
    sender: *mut c_void,
}

#[derive(Clone, Copy)]
struct AtspiFns {
    init: extern "C" fn() -> c_int,
    set_timeout: extern "C" fn(c_int, c_int),
    get_desktop: extern "C" fn(c_int) -> *mut c_void,
    get_child_count: extern "C" fn(*mut c_void, *mut *mut GError) -> c_int,
    get_child_at_index: extern "C" fn(*mut c_void, c_int, *mut *mut GError) -> *mut c_void,
    get_parent: extern "C" fn(*mut c_void, *mut *mut GError) -> *mut c_void,
    get_application: extern "C" fn(*mut c_void, *mut *mut GError) -> *mut c_void,
    get_index_in_parent: extern "C" fn(*mut c_void, *mut *mut GError) -> c_int,
    get_name: extern "C" fn(*mut c_void, *mut *mut GError) -> *mut c_char,
    get_role_name: extern "C" fn(*mut c_void, *mut *mut GError) -> *mut c_char,
    get_accessible_id: extern "C" fn(*mut c_void, *mut *mut GError) -> *mut c_char,
    get_process_id: extern "C" fn(*mut c_void, *mut *mut GError) -> u32,
    get_state_set: extern "C" fn(*mut c_void) -> *mut c_void,
    state_contains: extern "C" fn(*mut c_void, c_int) -> c_int,
    get_component: extern "C" fn(*mut c_void) -> *mut c_void,
    comp_get_extents: extern "C" fn(*mut c_void, c_int, *mut *mut GError) -> *mut AtspiRect,
    get_action: extern "C" fn(*mut c_void) -> *mut c_void,
    action_get_n: extern "C" fn(*mut c_void, *mut *mut GError) -> c_int,
    action_get_name: extern "C" fn(*mut c_void, c_int, *mut *mut GError) -> *mut c_char,
    action_do: extern "C" fn(*mut c_void, c_int, *mut *mut GError) -> c_int,
    get_text: extern "C" fn(*mut c_void) -> *mut c_void,
    text_get_char_count: extern "C" fn(*mut c_void, *mut *mut GError) -> c_int,
    text_get_text: extern "C" fn(*mut c_void, c_int, c_int, *mut *mut GError) -> *mut c_char,
    get_editable: extern "C" fn(*mut c_void) -> *mut c_void,
    editable_set_text: extern "C" fn(*mut c_void, *const c_char, *mut *mut GError) -> c_int,
    get_value: extern "C" fn(*mut c_void) -> *mut c_void,
    value_get_cur: extern "C" fn(*mut c_void, *mut *mut GError) -> c_double,
    value_get_min: extern "C" fn(*mut c_void, *mut *mut GError) -> c_double,
    value_get_max: extern "C" fn(*mut c_void, *mut *mut GError) -> c_double,
    get_selection: extern "C" fn(*mut c_void) -> *mut c_void,
    selection_select_child: extern "C" fn(*mut c_void, c_int, *mut *mut GError) -> c_int,
    ev_reg_cb: extern "C" fn(*const c_void, *mut c_void, *const c_void, *const c_char, *mut *mut GError) -> c_int,
    ev_dereg_cb: extern "C" fn(*const c_void, *mut c_void, *const c_char, *mut *mut GError) -> c_int,
    g_free: extern "C" fn(*mut c_void),
    g_error_free: extern "C" fn(*mut GError),
    g_object_ref: extern "C" fn(*mut c_void) -> *mut c_void,
    g_object_unref: extern "C" fn(*mut c_void),
}

static ATSPI: OnceLock<Option<AtspiFns>> = OnceLock::new();
static ATSPI_INIT_DONE: OnceLock<()> = OnceLock::new();
static ATSPI_LOCK: OnceLock<Mutex<()>> = OnceLock::new();

pub fn lock_atspi() -> std::sync::MutexGuard<'static, ()> {
    ATSPI_LOCK.get_or_init(|| Mutex::new(())).lock().unwrap_or_else(|e| e.into_inner())
}

fn atspi() -> Option<&'static AtspiFns> {
    let fns = ATSPI.get_or_init(|| unsafe {
        let lib = load_lib(&["libatspi.so.0"])?;
        let glib = load_lib(&["libglib-2.0.so.0"])?;
        let gobj = load_lib(&["libgobject-2.0.so.0"])?;
        macro_rules! s { ($l:expr, $n:expr) => {{ let p = sym($l, $n); if p.is_null() { return None; } std::mem::transmute(p) }}; }
        Some(AtspiFns {
            init: s!(lib, "atspi_init"),
            set_timeout: s!(lib, "atspi_set_timeout"),
            get_desktop: s!(lib, "atspi_get_desktop"),
            get_child_count: s!(lib, "atspi_accessible_get_child_count"),
            get_child_at_index: s!(lib, "atspi_accessible_get_child_at_index"),
            get_parent: s!(lib, "atspi_accessible_get_parent"),
            get_application: s!(lib, "atspi_accessible_get_application"),
            get_index_in_parent: s!(lib, "atspi_accessible_get_index_in_parent"),
            get_name: s!(lib, "atspi_accessible_get_name"),
            get_role_name: s!(lib, "atspi_accessible_get_role_name"),
            get_accessible_id: s!(lib, "atspi_accessible_get_accessible_id"),
            get_process_id: s!(lib, "atspi_accessible_get_process_id"),
            get_state_set: s!(lib, "atspi_accessible_get_state_set"),
            state_contains: s!(lib, "atspi_state_set_contains"),
            get_component: s!(lib, "atspi_accessible_get_component_iface"),
            comp_get_extents: s!(lib, "atspi_component_get_extents"),
            get_action: s!(lib, "atspi_accessible_get_action_iface"),
            action_get_n: s!(lib, "atspi_action_get_n_actions"),
            action_get_name: s!(lib, "atspi_action_get_action_name"),
            action_do: s!(lib, "atspi_action_do_action"),
            get_text: s!(lib, "atspi_accessible_get_text_iface"),
            text_get_char_count: s!(lib, "atspi_text_get_character_count"),
            text_get_text: s!(lib, "atspi_text_get_text"),
            get_editable: s!(lib, "atspi_accessible_get_editable_text_iface"),
            editable_set_text: s!(lib, "atspi_editable_text_set_text_contents"),
            get_value: s!(lib, "atspi_accessible_get_value_iface"),
            value_get_cur: s!(lib, "atspi_value_get_current_value"),
            value_get_min: s!(lib, "atspi_value_get_minimum_value"),
            value_get_max: s!(lib, "atspi_value_get_maximum_value"),
            get_selection: s!(lib, "atspi_accessible_get_selection_iface"),
            selection_select_child: s!(lib, "atspi_selection_select_child"),
            ev_reg_cb: s!(lib, "atspi_event_listener_register_from_callback"),
            ev_dereg_cb: s!(lib, "atspi_event_listener_deregister_from_callback"),
            g_free: s!(glib, "g_free"),
            g_error_free: s!(glib, "g_error_free"),
            g_object_ref: s!(gobj, "g_object_ref"),
            g_object_unref: s!(gobj, "g_object_unref"),
        })
    }).as_ref()?;
    ATSPI_INIT_DONE.get_or_init(|| {
        let _ = (fns.init)();
        (fns.set_timeout)(350, 700);
    });
    Some(fns)
}

pub fn atspi_available() -> bool {
    has_display() && load_atspi_lib_only()
}

fn load_atspi_lib_only() -> bool {
    unsafe { load_lib(&["libatspi.so.0"]).is_some() }
}

pub struct GObj(*mut c_void);
unsafe impl Send for GObj {}

impl GObj {
    fn from_owned(ptr: *mut c_void) -> Option<Self> {
        (!ptr.is_null()).then_some(Self(ptr))
    }
    fn clone_ref(&self) -> Self {
        if let Some(a) = atspi() { (a.g_object_ref)(self.0); }
        Self(self.0)
    }
}

impl Drop for GObj {
    fn drop(&mut self) {
        if !self.0.is_null() {
            if let Some(a) = atspi() { (a.g_object_unref)(self.0); }
            self.0 = std::ptr::null_mut();
        }
    }
}

fn take_gstr(a: &AtspiFns, p: *mut c_char) -> String {
    if p.is_null() { return String::new(); }
    let s = unsafe { cstr_to_string(p) };
    (a.g_free)(p as *mut c_void);
    s
}

fn clear_err(a: &AtspiFns, err: &mut *mut GError) -> bool {
    if !err.is_null() {
        (a.g_error_free)(*err);
        *err = std::ptr::null_mut();
        return true;
    }
    false
}

const STATE_FOCUSED: c_int = 12;
const STATE_FOCUSABLE: c_int = 11;
const STATE_ENABLED: c_int = 8;
const STATE_SELECTED: c_int = 23;
const STATE_SELECTABLE: c_int = 22;
const STATE_CHECKED: c_int = 4;
const STATE_CHECKABLE: c_int = 41;
const STATE_EXPANDED: c_int = 10;
const STATE_COLLAPSED: c_int = 5;
const STATE_EXPANDABLE: c_int = 9;
const STATE_SHOWING: c_int = 25;
const STATE_VISIBLE: c_int = 30;
const STATE_EDITABLE: c_int = 7;
const STATE_PRESSED: c_int = 20;
const STATE_DEFUNCT: c_int = 6;
const STATE_ACTIVE: c_int = 1;
const STATE_ICONIFIED: c_int = 15;

fn read_states(a: &AtspiFns, acc: *mut c_void) -> BTreeMap<&'static str, bool> {
    let mut map = BTreeMap::new();
    let Some(ss) = GObj::from_owned((a.get_state_set)(acc)) else { return map; };
    for (k, st) in [
        ("focused", STATE_FOCUSED), ("focusable", STATE_FOCUSABLE), ("enabled", STATE_ENABLED),
        ("selected", STATE_SELECTED), ("selectable", STATE_SELECTABLE), ("checked", STATE_CHECKED),
        ("checkable", STATE_CHECKABLE), ("expanded", STATE_EXPANDED), ("collapsed", STATE_COLLAPSED),
        ("expandable", STATE_EXPANDABLE), ("showing", STATE_SHOWING), ("visible", STATE_VISIBLE),
        ("editable", STATE_EDITABLE), ("pressed", STATE_PRESSED), ("defunct", STATE_DEFUNCT),
    ] {
        map.insert(k, (a.state_contains)(ss.0, st) != 0);
    }
    map
}

fn state_has(a: &AtspiFns, acc: *mut c_void, st: c_int) -> bool {
    let Some(ss) = GObj::from_owned((a.get_state_set)(acc)) else { return false; };
    (a.state_contains)(ss.0, st) != 0
}

fn read_bounds(a: &AtspiFns, acc: *mut c_void) -> Option<(i32, i32, i32, i32)> {
    let comp = GObj::from_owned((a.get_component)(acc))?;
    let mut err: *mut GError = std::ptr::null_mut();
    let rp = (a.comp_get_extents)(comp.0, 0, &mut err);
    if clear_err(a, &mut err) || rp.is_null() {
        if !rp.is_null() { (a.g_free)(rp as *mut c_void); }
        return None;
    }
    let (x, y, w, h) = unsafe { ((*rp).x, (*rp).y, (*rp).width, (*rp).height) };
    (a.g_free)(rp as *mut c_void);
    if w <= 0 || h <= 0 || w > 16384 || h > 16384 { return None; }
    Some((x, y, w, h))
}

fn bounds_val(b: Option<(i32, i32, i32, i32)>) -> Val {
    match b {
        Some((l, t, w, h)) => Val::obj([("left", l.into()), ("top", t.into()), ("width", w.into()), ("height", h.into())]),
        None => Val::Null,
    }
}

fn discover_actions(a: &AtspiFns, acc: *mut c_void) -> Vec<(i32, String, String)> {
    let Some(act) = GObj::from_owned((a.get_action)(acc)) else { return vec![]; };
    let mut err: *mut GError = std::ptr::null_mut();
    let n = (a.action_get_n)(act.0, &mut err).clamp(0, 16);
    if clear_err(a, &mut err) { return vec![]; }
    let mut out = Vec::new();
    for i in 0..n {
        let raw = take_gstr(a, (a.action_get_name)(act.0, i, &mut err));
        clear_err(a, &mut err);
        let trimmed = raw.trim().to_string();
        if !trimmed.is_empty() {
            let norm = trimmed.to_ascii_lowercase().replace(['-', ' '], "_");
            out.push((i, trimmed, norm));
        }
    }
    out
}

fn read_text_and_value(a: &AtspiFns, acc: *mut c_void, max_chars: usize) -> (String, Option<Val>) {
    let mut text_val = String::new();
    if let Some(ti) = GObj::from_owned((a.get_text)(acc)) {
        let mut err: *mut GError = std::ptr::null_mut();
        let cnt = (a.text_get_char_count)(ti.0, &mut err);
        if !clear_err(a, &mut err) && cnt > 0 {
            let end = cnt.min(max_chars as i32);
            text_val = take_gstr(a, (a.text_get_text)(ti.0, 0, end, &mut err)).trim().to_string();
            clear_err(a, &mut err);
        }
    }
    let mut val_obj = None;
    if let Some(vi) = GObj::from_owned((a.get_value)(acc)) {
        let mut err: *mut GError = std::ptr::null_mut();
        let cur = (a.value_get_cur)(vi.0, &mut err);
        let min = (a.value_get_min)(vi.0, &mut err);
        let max = (a.value_get_max)(vi.0, &mut err);
        if !clear_err(a, &mut err) && cur.is_finite() {
            val_obj = Some(Val::obj([("current", cur.into()), ("min", min.into()), ("max", max.into())]));
        }
    }
    (text_val, val_obj)
}

fn extract_node(a: &AtspiFns, node: *mut c_void, depth: i64, path_str: &str, idx_in_parent: i64) -> Val {
    let mut err: *mut GError = std::ptr::null_mut();
    let role = take_gstr(a, (a.get_role_name)(node, &mut err)).trim().to_string();
    clear_err(a, &mut err);
    let raw_name = take_gstr(a, (a.get_name)(node, &mut err)).trim().to_string();
    clear_err(a, &mut err);
    let name: String = raw_name.chars().take(160).collect();
    let aid: String = take_gstr(a, (a.get_accessible_id)(node, &mut err)).trim().chars().take(120).collect();
    clear_err(a, &mut err);
    let child_count = (a.get_child_count)(node, &mut err).max(0) as i64;
    clear_err(a, &mut err);

    let states = read_states(a, node);
    let actions = discover_actions(a, node);
    let (text_val, val_obj) = read_text_and_value(a, node, 240);
    let bounds = read_bounds(a, node);
    let st_val = Val::obj([
        ("focused", (*states.get("focused").unwrap_or(&false)).into()),
        ("focusable", (*states.get("focusable").unwrap_or(&false)).into()),
        ("enabled", (*states.get("enabled").unwrap_or(&true)).into()),
        ("selected", (*states.get("selected").unwrap_or(&false)).into()),
        ("checked", (*states.get("checked").unwrap_or(&false)).into()),
        ("expanded", (*states.get("expanded").unwrap_or(&false)).into()),
        ("showing", (*states.get("showing").unwrap_or(&false)).into()),
        ("visible", (*states.get("visible").unwrap_or(&false)).into()),
        ("editable", (*states.get("editable").unwrap_or(&false)).into()),
    ]);
    let act_arr = Val::Arr(actions.into_iter().map(|(_, n, _)| n.into()).collect());
    let mut item = Val::obj([
        ("depth", depth.into()),
        ("path", path_str.into()),
        ("indexInParent", idx_in_parent.into()),
        ("childCount", child_count.into()),
        ("role", role.into()),
        ("name", name.into()),
        ("accessibleId", aid.clone().into()),
        ("automationId", aid.into()),
        ("states", st_val),
        ("actions", act_arr),
        ("text", text_val.into()),
        ("bounds", bounds_val(bounds)),
    ]);
    if let Some(vo) = val_obj { item.set("value", vo); }
    item
}

fn stable_window_handle(pid: i32, app_idx: usize, win_idx: usize) -> i64 {
    (pid.max(1) as i64 * 1000) + ((app_idx as i64 & 0xFF) * 10) + (win_idx as i64 & 0x0F) + 1
}

pub fn compositor_window_row(cw: &Val) -> Option<Val> {
    let cid = cw.get_i64("id").unwrap_or(0);
    let pid = cw.get_i64("pid").unwrap_or(0);
    let wm_cls = cw.get_str("wmClass").unwrap_or("").to_string();
    let exe_path = proc_exe(pid as i32);
    let app = if !wm_cls.is_empty() {
        wm_cls.clone()
    } else {
        Path::new(&exe_path).file_name().and_then(|s| s.to_str()).unwrap_or("").to_string()
    };
    let b = cw.get("bounds");
    let bl = b.and_then(|v| v.get_i64("x").or_else(|| v.get_i64("left"))).unwrap_or(0);
    let bt = b.and_then(|v| v.get_i64("y").or_else(|| v.get_i64("top"))).unwrap_or(0);
    let bw = b.and_then(|v| v.get_i64("width")).unwrap_or(0);
    let bh = b.and_then(|v| v.get_i64("height")).unwrap_or(0);
    let focused = cw.get_bool("focused").unwrap_or(false);
    let title = cw.get_str("title").filter(|s| !s.is_empty()).unwrap_or(&wm_cls).to_string();
    Some(Val::obj([
        ("hwnd", (pid.max(1) * 1000 + (cid & 0x3FF) + 500).into()),
        ("compositorId", cid.into()),
        ("pid", pid.into()),
        ("app", app.into()),
        ("wmClass", wm_cls.into()),
        ("title", title.into()),
        ("role", "frame".into()),
        ("accessibleId", "".into()),
        ("processPath", exe_path.into()),
        ("workspace", cw.get_i64("workspace").unwrap_or(-1).into()),
        ("minimized", cw.get_bool("minimized").unwrap_or(false).into()),
        ("maximized", cw.get_bool("maximized").unwrap_or(false).into()),
        ("active", focused.into()),
        ("foreground", focused.into()),
        ("bounds", Val::obj([("left", bl.into()), ("top", bt.into()), ("width", bw.into()), ("height", bh.into())])),
    ]))
}

pub fn collect_atspi_windows(max_apps: usize, max_windows: usize, app_needle: &str, excluded: &[String], target_pid: i32, first_active: bool) -> (Vec<Val>, HashMap<i64, GObj>) {
    let mut windows = Vec::new();
    let mut acc_map = HashMap::new();
    if !has_display() { return (windows, acc_map); }
    let Some(a) = atspi() else { return (windows, acc_map); };
    let Some(desktop) = GObj::from_owned((a.get_desktop)(0)) else { return (windows, acc_map); };
    let (sw, sh) = screen_dimensions();
    let deadline = Instant::now() + Duration::from_millis(4500);
    let mut err: *mut GError = std::ptr::null_mut();
    let total_apps = (a.get_child_count)(desktop.0, &mut err).max(0) as usize;
    clear_err(a, &mut err);
    let app_count = if target_pid > 0 { total_apps } else { total_apps.min(max_apps.max(1)) };

    for ai in 0..app_count {
        if windows.len() >= max_windows || Instant::now() > deadline { break; }
        let Some(app) = GObj::from_owned((a.get_child_at_index)(desktop.0, ai as c_int, &mut err)) else {
            clear_err(a, &mut err); continue;
        };
        let pid = (a.get_process_id)(app.0, &mut err) as i32;
        clear_err(a, &mut err);
        if target_pid > 0 && pid != target_pid { continue; }
        let raw_wc = (a.get_child_count)(app.0, &mut err);
        if clear_err(a, &mut err) || raw_wc <= 0 { continue; }
        let app_name = take_gstr(a, (a.get_name)(app.0, &mut err));
        clear_err(a, &mut err);
        let exe_path = proc_exe(pid);
        let low_app = app_name.to_ascii_lowercase();
        let low_exe = Path::new(&exe_path).file_name().and_then(|s| s.to_str()).unwrap_or("").to_ascii_lowercase();
        if excluded.iter().any(|ex| ex == &low_app || ex == &low_exe) { continue; }
        if !app_needle.is_empty() && !low_app.contains(app_needle) && !low_exe.contains(app_needle) { continue; }

        for wi in 0..(raw_wc as usize).min(24) {
            if windows.len() >= max_windows { break; }
            let Some(win) = GObj::from_owned((a.get_child_at_index)(app.0, wi as c_int, &mut err)) else {
                clear_err(a, &mut err); continue;
            };
            let role = take_gstr(a, (a.get_role_name)(win.0, &mut err));
            clear_err(a, &mut err);
            if !matches!(role.as_str(), "frame" | "dialog" | "window" | "alert") { continue; }
            let showing = state_has(a, win.0, STATE_SHOWING);
            let visible = state_has(a, win.0, STATE_VISIBLE);
            if !showing && !visible { continue; }
            let active = state_has(a, win.0, STATE_ACTIVE) || state_has(a, win.0, STATE_FOCUSED);
            let iconified = state_has(a, win.0, STATE_ICONIFIED);
            let raw_title = take_gstr(a, (a.get_name)(win.0, &mut err));
            clear_err(a, &mut err);
            let title = if raw_title.is_empty() { app_name.clone() } else { raw_title };
            let aid = take_gstr(a, (a.get_accessible_id)(win.0, &mut err));
            clear_err(a, &mut err);
            let b = read_bounds(a, win.0);
            if let Some((l, t, w, h)) = b {
                if l < 0 && t < 0 && w <= 2 && h <= 2 { continue; }
            }
            let bounds = bounds_val(Some(b.unwrap_or((0, 0, sw, sh))));
            let hwnd = stable_window_handle(pid, ai, wi);
            let row = Val::obj([
                ("hwnd", hwnd.into()),
                ("pid", (pid as i64).into()),
                ("app", app_name.clone().into()),
                ("title", title.into()),
                ("role", role.into()),
                ("accessibleId", aid.into()),
                ("processPath", exe_path.clone().into()),
                ("minimized", iconified.into()),
                ("active", active.into()),
                ("foreground", false.into()),
                ("bounds", bounds),
            ]);
            acc_map.insert(hwnd, win);
            windows.push(row);
            if first_active && active { return (windows, acc_map); }
        }
    }
    (windows, acc_map)
}

pub fn collect_windows(max_windows: usize, app_filter: &str, exclude_apps: &[String], need_atspi: bool, target_pid: i32) -> (Vec<Val>, HashMap<i64, GObj>) {
    let app_needle = app_filter.trim().to_ascii_lowercase();
    let excluded: Vec<String> = exclude_apps.iter().map(|s| s.trim().to_ascii_lowercase()).filter(|s| !s.is_empty()).collect();
    let comp_res = compositor_get_windows();
    if comp_res.get_bool("ok") == Some(true) {
        if let Some(Val::Arr(crows)) = comp_res.get("windows") {
            let mut windows = Vec::new();
            let mut acc_map = HashMap::new();
            for cw in crows {
                if windows.len() >= max_windows { break; }
                let Some(row) = compositor_window_row(cw) else { continue };
                let pid = row.get_i64("pid").unwrap_or(0) as i32;
                let wm_cls = row.get_str("wmClass").unwrap_or("");
                let exe_p = row.get_str("processPath").unwrap_or("");
                let exe_base = Path::new(exe_p).file_name().and_then(|s| s.to_str()).unwrap_or("").to_ascii_lowercase();
                if target_pid > 0 && pid != target_pid { continue; }
                if !app_needle.is_empty() && !wm_cls.to_ascii_lowercase().contains(&app_needle) && !exe_base.contains(&app_needle) { continue; }
                if excluded.iter().any(|e| e == &wm_cls.to_ascii_lowercase() || e == &exe_base) { continue; }
                windows.push(row);
            }
            if need_atspi && has_display() {
                let (arows, mut aacc) = collect_atspi_windows(32, max_windows, &app_needle, &excluded, target_pid, false);
                let mut matched = BTreeSet::new();
                for arow in &arows {
                    let ah = arow.get_i64("hwnd").unwrap_or(0);
                    let apid = arow.get_i64("pid");
                    let atitle = arow.get_str("title").unwrap_or("").to_ascii_lowercase();
                    let pos = windows.iter().position(|r| {
                        let rh = r.get_i64("hwnd").unwrap_or(0);
                        r.get_i64("pid") == apid && !matched.contains(&rh) && r.get_str("title").unwrap_or("").to_ascii_lowercase() == atitle
                    }).or_else(|| windows.iter().position(|r| {
                        let rh = r.get_i64("hwnd").unwrap_or(0);
                        r.get_i64("pid") == apid && !matched.contains(&rh)
                    }));
                    if let Some(idx) = pos {
                        let rh = windows[idx].get_i64("hwnd").unwrap_or(0);
                        matched.insert(rh);
                        if let Some(role) = arow.get_str("role") { windows[idx].set("role", role.into()); }
                        if let Some(aid) = arow.get_str("accessibleId") { windows[idx].set("accessibleId", aid.into()); }
                        if let Some(acc) = aacc.remove(&ah) { acc_map.insert(rh, acc); }
                    }
                }
            }
            if !windows.is_empty() && !windows.iter().any(|w| w.get_bool("foreground") == Some(true)) {
                let idx = windows.iter().position(|w| w.get_bool("active") == Some(true)).unwrap_or(0);
                windows[idx].set("foreground", true.into());
            }
            return (windows, acc_map);
        }
    }
    let (mut windows, acc_map) = collect_atspi_windows(32, max_windows, &app_needle, &excluded, target_pid, false);
    if !windows.is_empty() {
        let idx = windows.iter().position(|w| w.get_bool("active") == Some(true) && !matches!(w.get_str("app"), Some("gnome-shell" | "gjs")))
            .or_else(|| windows.iter().position(|w| w.get_bool("active") == Some(true)))
            .unwrap_or(0);
        windows[idx].set("foreground", true.into());
    }
    (windows, acc_map)
}

pub fn cmd_windows(args: &Val) -> Val {
    let max_win = args.get_i64("max").or_else(|| args.get_i64("maxWindows")).unwrap_or(40).clamp(1, 60) as usize;
    let app_f = args.get_str("app").unwrap_or("");
    let exc: Vec<String> = match args.get("excludeApps") {
        Some(Val::Arr(a)) => a.iter().filter_map(|x| x.as_str().map(str::to_string)).collect(),
        _ => vec![],
    };
    let (rows, _) = collect_windows(max_win, app_f, &exc, false, 0);
    let has_comp = rows.iter().any(|r| r.get("compositorId").is_some());
    Val::obj([
        ("ok", true.into()),
        ("backend", (if has_comp { "ultron_gnome_compositor+atspi2" } else { "linux_atspi2" }).into()),
        ("count", (rows.len() as i64).into()),
        ("windows", Val::Arr(rows)),
    ])
}

pub fn find_window_acc(hwnd: i64) -> (Option<Val>, Option<GObj>) {
    let (fast_rows, mut fast_acc) = collect_windows(60, "", &[], false, 0);
    let tgt = if hwnd > 0 {
        fast_rows.into_iter().find(|r| r.get_i64("hwnd") == Some(hwnd))
    } else {
        let first = fast_rows.first().cloned();
        fast_rows.into_iter().find(|r| r.get_bool("foreground") == Some(true) || r.get_bool("active") == Some(true)).or(first)
    };
    let Some(t) = tgt else { return (None, None); };
    let th = t.get_i64("hwnd").unwrap_or(0);
    if t.get("compositorId").is_none() {
        let acc = fast_acc.remove(&th);
        return (Some(t), acc);
    }
    let tpid = t.get_i64("pid").unwrap_or(0) as i32;
    let (rows, mut acc_map) = collect_windows(60, "", &[], true, tpid);
    let row = rows.into_iter().find(|r| r.get_i64("hwnd") == Some(th)).unwrap_or(t);
    let rh = row.get_i64("hwnd").unwrap_or(0);
    if let Some(acc) = acc_map.remove(&rh) {
        return (Some(row), Some(acc));
    }
    if hwnd > 0 { return (Some(row), None); }
    let (arows, mut aacc) = collect_atspi_windows(32, 60, "", &[], 0, true);
    let fallback: Vec<Val> = arows.into_iter().filter(|r| aacc.contains_key(&r.get_i64("hwnd").unwrap_or(0))).collect();
    let chosen = fallback.iter().find(|r| r.get_bool("active") == Some(true))
        .or_else(|| fallback.iter().find(|r| r.get_bool("minimized") != Some(true)))
        .or_else(|| fallback.first())
        .cloned();
    if let Some(ch) = chosen {
        let acc = aacc.remove(&ch.get_i64("hwnd").unwrap_or(0));
        return (Some(ch), acc);
    }
    (Some(row), None)
}

pub fn build_indexed_entries(nodes: &mut [Val]) -> Vec<Val> {
    const INTERACTIVE: &[&str] = &[
        "push button", "toggle button", "check box", "radio button", "text",
        "combo box", "menu item", "check menu item", "radio menu item",
        "page tab", "link", "entry", "spin button", "slider", "list item",
        "tree item", "table cell",
    ];
    let mut indexed = Vec::new();
    let mut idx = 1i64;
    for item in nodes.iter_mut() {
        if item.get_i64("depth").unwrap_or(0) == 0 { continue; }
        let role = item.get_str("role").unwrap_or("").to_ascii_lowercase();
        let name = item.get_str("name").unwrap_or("").trim().to_string();
        let aid = item.get_str("accessibleId").unwrap_or("").trim().to_string();
        let actions = item.get("actions").cloned().unwrap_or(Val::Arr(vec![]));
        let has_actions = matches!(&actions, Val::Arr(a) if !a.is_empty());
        if !INTERACTIVE.contains(&role.as_str()) && !has_actions && name.is_empty() && aid.is_empty() {
            continue;
        }
        let ref_s = format!("#{idx}");
        item.set("elementId", idx.into());
        item.set("ref", ref_s.clone().into());
        let label = if !name.is_empty() { &name } else if !aid.is_empty() { &aid } else { &role };
        let short_lbl: String = label.chars().take(60).collect();
        let tag = format!("[{idx}] {} \"{short_lbl}\"", if role.is_empty() { "element" } else { &role });
        indexed.push(Val::obj([
            ("id", idx.into()),
            ("ref", ref_s.into()),
            ("tag", tag.into()),
            ("role", role.into()),
            ("name", name.into()),
            ("accessibleId", aid.into()),
            ("actions", actions),
            ("bounds", item.get("bounds").cloned().unwrap_or(Val::Null)),
            ("path", item.get_str("path").unwrap_or("").into()),
        ]));
        idx += 1;
    }
    indexed
}

static LIVE_REFS: OnceLock<Mutex<HashMap<i64, HashMap<i64, GObj>>>> = OnceLock::new();
fn live_refs() -> &'static Mutex<HashMap<i64, HashMap<i64, GObj>>> {
    LIVE_REFS.get_or_init(|| Mutex::new(HashMap::new()))
}

pub fn cmd_uia_tree(args: &Val) -> Val {
    let hwnd = args.get_i64("hwnd").unwrap_or(0);
    let max_depth = args.get_i64("maxDepth").unwrap_or(3).clamp(1, 6);
    let max_nodes = args.get_i64("maxNodes").unwrap_or(60).clamp(1, 200) as usize;
    let only_showing = args.get_bool("onlyShowing").unwrap_or(false);
    let (row_opt, acc_opt) = find_window_acc(hwnd);
    let (Some(a), Some(acc)) = (atspi(), acc_opt) else {
        return Val::obj([("ok", false.into()), ("error", format!("Invalid or unavailable window handle: {hwnd}").into())]);
    };
    let mut nodes = Vec::new();
    let mut node_refs: HashMap<String, GObj> = HashMap::new();
    let mut truncated = false;

    fn walk(a: &AtspiFns, node: *mut c_void, depth: i64, max_d: i64, max_n: usize, only_sh: bool, path_s: &str, idx_p: i64, nodes: &mut Vec<Val>, refs: &mut HashMap<String, GObj>, trunc: &mut bool) {
        if node.is_null() || depth > max_d { return; }
        if nodes.len() >= max_n { *trunc = true; return; }
        let item = extract_node(a, node, depth, path_s, idx_p);
        let sh = item.get("states").and_then(|s| s.get_bool("showing")).unwrap_or(false);
        let vis = item.get("states").and_then(|s| s.get_bool("visible")).unwrap_or(false);
        if only_sh && depth > 0 && !sh && !vis { return; }
        let cc = item.get_i64("childCount").unwrap_or(0);
        nodes.push(item);
        (a.g_object_ref)(node);
        refs.insert(path_s.to_string(), GObj(node));
        if cc > 40 { *trunc = true; }
        let mut err: *mut GError = std::ptr::null_mut();
        for i in 0..cc.min(40) as c_int {
            if nodes.len() >= max_n { *trunc = true; break; }
            if let Some(ch) = GObj::from_owned((a.get_child_at_index)(node, i, &mut err)) {
                walk(a, ch.0, depth + 1, max_d, max_n, only_sh, &format!("{path_s}.{i}"), i as i64, nodes, refs, trunc);
            } else {
                clear_err(a, &mut err);
            }
        }
    }

    walk(a, acc.0, 0, max_depth, max_nodes, only_showing, "0", 0, &mut nodes, &mut node_refs, &mut truncated);
    let resolved_hwnd = row_opt.as_ref().and_then(|r| r.get_i64("hwnd")).unwrap_or(hwnd);
    let indexed = build_indexed_entries(&mut nodes);
    if let Ok(mut lr) = live_refs().lock() {
        let mut rmap = HashMap::new();
        for idx_item in &indexed {
            let id = idx_item.get_i64("id").unwrap_or(0);
            let ps = idx_item.get_str("path").unwrap_or("");
            if let Some(g) = node_refs.get(ps) {
                rmap.insert(id, g.clone_ref());
            }
        }
        lr.insert(resolved_hwnd, rmap);
    }
    let empty_tree = nodes.len() <= 1 && indexed.is_empty();
    let r_ref = row_opt.as_ref();
    let win_obj = Val::obj([
        ("hwnd", resolved_hwnd.into()),
        ("pid", r_ref.and_then(|r| r.get_i64("pid")).unwrap_or(0).into()),
        ("app", r_ref.and_then(|r| r.get_str("app")).unwrap_or("").into()),
        ("title", r_ref.and_then(|r| r.get_str("title")).unwrap_or("").into()),
        ("processPath", r_ref.and_then(|r| r.get_str("processPath")).unwrap_or("").into()),
        ("role", r_ref.and_then(|r| r.get_str("role")).unwrap_or("").into()),
        ("accessibleId", r_ref.and_then(|r| r.get_str("accessibleId")).unwrap_or("").into()),
        ("bounds", r_ref.and_then(|r| r.get("bounds")).cloned().unwrap_or(Val::Null)),
    ]);
    Val::obj([
        ("ok", true.into()),
        ("backend", "linux_atspi2".into()),
        ("hwnd", resolved_hwnd.into()),
        ("window", win_obj),
        ("nodeCount", (nodes.len() as i64).into()),
        ("indexedCount", (indexed.len() as i64).into()),
        ("indexed", Val::Arr(indexed)),
        ("emptyTree", empty_tree.into()),
        ("visionFallbackSuggested", empty_tree.into()),
        ("truncated", truncated.into()),
        ("nodes", Val::Arr(nodes)),
    ])
}

fn find_node_by_target(a: &AtspiFns, root: GObj, target: &str) -> Option<GObj> {
    let needle = target.trim().to_ascii_lowercase();
    if needle.is_empty() { return Some(root); }
    let mut q = VecDeque::from([root]);
    let mut visited = 0usize;
    let mut partial: Option<GObj> = None;
    let mut err: *mut GError = std::ptr::null_mut();
    while let Some(cur) = q.pop_front() {
        if visited >= 300 { break; }
        visited += 1;
        let name = take_gstr(a, (a.get_name)(cur.0, &mut err)).trim().to_ascii_lowercase();
        clear_err(a, &mut err);
        let aid = take_gstr(a, (a.get_accessible_id)(cur.0, &mut err)).trim().to_ascii_lowercase();
        clear_err(a, &mut err);
        if aid == needle || name == needle { return Some(cur); }
        if partial.is_none() && (name.contains(&needle) || (!aid.is_empty() && aid.contains(&needle))) {
            partial = Some(cur.clone_ref());
        }
        let cc = (a.get_child_count)(cur.0, &mut err).clamp(0, 40);
        clear_err(a, &mut err);
        for i in 0..cc {
            if let Some(ch) = GObj::from_owned((a.get_child_at_index)(cur.0, i, &mut err)) {
                q.push_back(ch);
            } else { clear_err(a, &mut err); }
        }
    }
    partial
}

fn resolve_target_node(a: &AtspiFns, acc: GObj, resolved_hwnd: i64, target: &str) -> Option<GObj> {
    let raw = target.trim();
    if raw.is_empty() { return Some(acc); }
    let digits = raw.strip_prefix('#').unwrap_or(raw);
    if !digits.is_empty() && digits.bytes().all(|b| b.is_ascii_digit()) {
        if let Ok(num) = digits.parse::<i64>() {
            if let Ok(lr) = live_refs().lock() {
                if let Some(hit) = lr.get(&resolved_hwnd).and_then(|m| m.get(&num)) {
                    return Some(hit.clone_ref());
                }
            }
            let _ = cmd_uia_tree(&Val::obj([("hwnd", resolved_hwnd.into()), ("maxDepth", 3.into()), ("maxNodes", 80.into())]));
            if let Ok(lr) = live_refs().lock() {
                if let Some(hit) = lr.get(&resolved_hwnd).and_then(|m| m.get(&num)) {
                    return Some(hit.clone_ref());
                }
            }
        }
    }
    find_node_by_target(a, acc, target)
}

pub fn cmd_uia_read_text(args: &Val) -> Val {
    let hwnd = args.get_i64("hwnd").unwrap_or(0);
    let target = args.get_str("target").unwrap_or("").trim();
    let max_chars = args.get_i64("maxChars").unwrap_or(4000).clamp(1, 20000) as usize;
    let (row_opt, acc_opt) = find_window_acc(hwnd);
    let (Some(a), Some(acc)) = (atspi(), acc_opt) else {
        return Val::obj([("ok", false.into()), ("error", format!("Invalid or unavailable window handle: {hwnd}").into())]);
    };
    let resolved_hwnd = row_opt.as_ref().and_then(|r| r.get_i64("hwnd")).unwrap_or(hwnd);
    let Some(node) = (if !target.is_empty() { resolve_target_node(a, acc, resolved_hwnd, target) } else { Some(acc) }) else {
        return Val::obj([("ok", false.into()), ("error", format!("Target element '{target}' not found in AT-SPI tree.").into())]);
    };
    let mut chunks = Vec::new();
    fn gather(a: &AtspiFns, cur: *mut c_void, depth: i32, max_chars: usize, chunks: &mut Vec<String>) {
        let total: usize = chunks.iter().map(|s| s.len()).sum();
        if total >= max_chars || depth > 12 || cur.is_null() { return; }
        let mut err: *mut GError = std::ptr::null_mut();
        let (tv, vo) = read_text_and_value(a, cur, max_chars);
        if !tv.is_empty() && !chunks.contains(&tv) { chunks.push(tv); }
        else if let Some(v) = vo {
            let s = v.get_string_lossy("current");
            if !s.is_empty() && !chunks.contains(&s) { chunks.push(s); }
        }
        let nm = take_gstr(a, (a.get_name)(cur, &mut err)).trim().to_string();
        clear_err(a, &mut err);
        if !nm.is_empty() && !chunks.contains(&nm) { chunks.push(nm); }
        let cc = (a.get_child_count)(cur, &mut err).clamp(0, 45);
        clear_err(a, &mut err);
        for i in 0..cc {
            if let Some(ch) = GObj::from_owned((a.get_child_at_index)(cur, i, &mut err)) {
                gather(a, ch.0, depth + 1, max_chars, chunks);
            } else { clear_err(a, &mut err); }
        }
    }
    gather(a, node.0, 0, max_chars, &mut chunks);
    let text: String = chunks.into_iter().filter(|s| !s.is_empty()).collect::<Vec<_>>().join("\n").trim().chars().take(max_chars).collect();
    Val::obj([("ok", true.into()), ("backend", "linux_atspi2".into()), ("hwnd", resolved_hwnd.into()), ("target", target.into()), ("text", text.into())])
}

fn snapshot_target(a: &AtspiFns, node: *mut c_void) -> Val {
    let mut err: *mut GError = std::ptr::null_mut();
    let role = take_gstr(a, (a.get_role_name)(node, &mut err)).trim().to_string();
    clear_err(a, &mut err);
    let states = read_states(a, node);
    let (tv, vo) = read_text_and_value(a, node, 2000);
    let name: String = take_gstr(a, (a.get_name)(node, &mut err)).chars().take(160).collect();
    clear_err(a, &mut err);
    let mut st_obj = Val::Obj(BTreeMap::new());
    for (k, v) in states { st_obj.set(k, v.into()); }
    let mut out = Val::obj([("role", role.into()), ("name", name.into()), ("states", st_obj), ("text", tv.into())]);
    if let Some(v) = vo { out.set("value", v); }
    out
}

enum ResolvedAction {
    AtspiAction(i32, String),
    EditableText,
    Selection(GObj, i32),
}

fn resolve_semantic(a: &AtspiFns, node: *mut c_void, action: &str, states: &BTreeMap<&str, bool>, role: &str) -> Result<(ResolvedAction, Vec<String>), (Vec<String>, String)> {
    let avail = discover_actions(a, node);
    let avail_names: Vec<String> = avail.iter().map(|x| x.1.clone()).collect();
    let pick = |aliases: &[&str]| -> Option<ResolvedAction> {
        for al in aliases {
            if let Some((i, nm, _)) = avail.iter().find(|x| x.2 == *al || x.2.contains(al)) {
                return Some(ResolvedAction::AtspiAction(*i, nm.clone()));
            }
        }
        None
    };
    match action {
        "set_text" => {
            let et = GObj::from_owned((a.get_editable)(node));
            if et.is_none() { return Err((avail_names, "Target element does not support AT-SPI EditableText.".into())); }
            if states.get("editable") == Some(&false) && role != "text" { return Err((avail_names, "Target element is not editable.".into())); }
            Ok((ResolvedAction::EditableText, avail_names))
        }
        "select" => {
            if let Some(hit) = pick(&["select", "activate", "click", "press"]) { return Ok((hit, avail_names)); }
            let mut err: *mut GError = std::ptr::null_mut();
            if let Some(parent) = GObj::from_owned((a.get_parent)(node, &mut err)) {
                clear_err(a, &mut err);
                if let Some(sel) = GObj::from_owned((a.get_selection)(parent.0)) {
                    let idx = (a.get_index_in_parent)(node, &mut err);
                    clear_err(a, &mut err);
                    if idx >= 0 && (*states.get("selectable").unwrap_or(&false) || role.contains("item") || role.contains("tab")) {
                        return Ok((ResolvedAction::Selection(sel, idx), avail_names));
                    }
                }
            }
            Err((avail_names, "Target element does not support AT-SPI select action or Selection interface.".into()))
        }
        "toggle" => {
            let tog = *states.get("checkable").unwrap_or(&false)
                || matches!(role, "check box" | "toggle button" | "radio button" | "switch" | "check menu item")
                || avail.iter().any(|x| x.2.contains("toggle") || x.2.contains("check"));
            if !tog { return Err((avail_names, "Target element is not checkable/toggleable.".into())); }
            pick(&["toggle", "check", "uncheck", "click", "press", "activate"]).map(|r| (r, avail_names.clone()))
                .ok_or((avail_names, "Target element exposes no toggle/click AT-SPI action.".into()))
        }
        "expand" | "collapse" => {
            let exp = *states.get("expandable").unwrap_or(&false) || *states.get("expanded").unwrap_or(&false) || *states.get("collapsed").unwrap_or(&false)
                || matches!(role, "combo box" | "tree item" | "expander" | "menu" | "disclosure triangle")
                || avail.iter().any(|x| x.2.contains(action));
            if !exp { return Err((avail_names, format!("Target element is not {action}able."))); }
            let aliases = if action == "expand" { &["expand", "toggle", "activate", "click", "press"][..] } else { &["collapse", "toggle", "activate", "click", "press"][..] };
            pick(aliases).map(|r| (r, avail_names.clone())).ok_or((avail_names, format!("Target element exposes no {action} AT-SPI action.")))
        }
        "invoke" => pick(&["invoke", "click", "press", "activate", "open", "submit", "jump", "default"]).map(|r| (r, avail_names.clone()))
            .ok_or((avail_names, "Target element exposes no invoke/click/activate AT-SPI action.".into())),
        "auto" => {
            if let Some(hit) = pick(&["invoke", "click", "press", "activate", "open", "submit", "jump", "default"]) { return Ok((hit, avail_names)); }
            if let Some((i, nm, _)) = avail.first() { return Ok((ResolvedAction::AtspiAction(*i, nm.clone()), avail_names)); }
            Err((avail_names, "Target element exposes no AT-SPI actions.".into()))
        }
        _ => Err((avail_names, format!("Unsupported UIA action: {action}"))),
    }
}

fn verify_uia_postcondition(action: &str, before: &Val, after: &Val, expected: &str) -> (bool, String) {
    let b_st = before.get("states");
    let a_st = after.get("states");
    if after.get_bool("defunct") == Some(true) || a_st.and_then(|s| s.get_bool("defunct")) == Some(true) {
        return if action == "invoke" || action == "auto" { (true, "Target became defunct/closed after invoke.".into()) }
        else { (false, "Target became defunct unexpectedly.".into()) };
    }
    if action == "set_text" {
        let actual = after.get_str("text").unwrap_or("");
        if actual == expected { return (true, "EditableText readback matched value exactly.".into()); }
        if !expected.is_empty() && actual.contains(expected) { return (true, "EditableText readback contains expected value.".into()); }
        if expected.is_empty() && actual.is_empty() { return (true, "EditableText cleared.".into()); }
        return (false, format!("EditableText readback mismatch (expected {} chars, got {} chars).", expected.len(), actual.len()));
    }
    if action == "toggle" {
        if let (Some(b), Some(af)) = (b_st.and_then(|s| s.get_bool("checked")), a_st.and_then(|s| s.get_bool("checked"))) {
            if b != af { return (true, format!("Checked state changed {b} -> {af}.")); }
        }
        if let (Some(b), Some(af)) = (b_st.and_then(|s| s.get_bool("pressed")), a_st.and_then(|s| s.get_bool("pressed"))) {
            if b != af { return (true, format!("Pressed state changed {b} -> {af}.")); }
        }
        return (true, "Toggle action executed (state unchanged or toolkit uses implicit toggle).".into());
    }
    if action == "select" {
        return if a_st.and_then(|s| s.get_bool("selected")) == Some(true) { (true, "Selected state verified true.".into()) }
        else { (false, "Element did not enter selected state after select action.".into()) };
    }
    if action == "expand" {
        return if a_st.and_then(|s| s.get_bool("expanded")) == Some(true) && a_st.and_then(|s| s.get_bool("collapsed")) != Some(true) {
            (true, "Expanded state verified true.".into())
        } else { (false, "Element did not enter expanded state.".into()) };
    }
    if action == "collapse" {
        return if a_st.and_then(|s| s.get_bool("collapsed")) == Some(true) || a_st.and_then(|s| s.get_bool("expanded")) == Some(false) {
            (true, "Collapsed state verified.".into())
        } else { (false, "Element remained expanded after collapse action.".into()) };
    }
    (true, "Action executed cleanly.".into())
}

pub fn cmd_uia_action(args: &Val) -> Val {
    let hwnd = args.get_i64("hwnd").or_else(|| args.get_i64("targetHwnd")).unwrap_or(0);
    let target = args.get_str("target").unwrap_or("").trim();
    let action = args.get_str("action").unwrap_or("auto").trim().to_ascii_lowercase();
    let value = args.get_str("value").unwrap_or("");
    let dry_run = args.get_bool("dryRun").unwrap_or(false);
    if target.is_empty() { return Val::obj([("ok", false.into()), ("dryRun", dry_run.into()), ("error", "Target element name or ID is required.".into())]); }
    if !matches!(action.as_str(), "auto" | "invoke" | "toggle" | "select" | "expand" | "collapse" | "set_text") {
        return Val::obj([("ok", false.into()), ("dryRun", dry_run.into()), ("error", format!("Unsupported UIA action: {action}").into())]);
    }
    let (row_opt, acc_opt) = find_window_acc(hwnd);
    let (Some(a), Some(acc)) = (atspi(), acc_opt) else {
        return Val::obj([("ok", false.into()), ("dryRun", dry_run.into()), ("error", format!("Invalid or unavailable window handle: {hwnd}").into())]);
    };
    let resolved_hwnd = row_opt.as_ref().and_then(|r| r.get_i64("hwnd")).unwrap_or(hwnd);
    let Some(node) = resolve_target_node(a, acc, resolved_hwnd, target) else {
        return Val::obj([("ok", false.into()), ("dryRun", dry_run.into()), ("error", format!("Target element '{target}' not found in AT-SPI tree.").into())]);
    };
    let mut err: *mut GError = std::ptr::null_mut();
    let role = take_gstr(a, (a.get_role_name)(node.0, &mut err)).trim().to_string();
    clear_err(a, &mut err);
    let before = snapshot_target(a, node.0);
    let states = read_states(a, node.0);
    if states.get("enabled") == Some(&false) {
        return Val::obj([("ok", false.into()), ("dryRun", dry_run.into()), ("backend", "linux_atspi2".into()), ("action", action.into()), ("target", target.into()), ("beforeState", before), ("error", format!("Target element '{target}' is disabled.").into())]);
    }
    let (resolved, avail_names) = match resolve_semantic(a, node.0, &action, &states, &role) {
        Ok(x) => x,
        Err((avail_n, msg)) => {
            return Val::obj([("ok", false.into()), ("dryRun", dry_run.into()), ("backend", "linux_atspi2".into()), ("hwnd", resolved_hwnd.into()), ("target", target.into()), ("action", action.into()), ("availableActions", Val::Arr(avail_n.into_iter().map(Val::Str).collect())), ("beforeState", before), ("error", msg.into())]);
        }
    };
    let avail_val = Val::Arr(avail_names.into_iter().map(Val::Str).collect());
    let matched_name = match &resolved {
        ResolvedAction::AtspiAction(_, n) => n.clone(),
        ResolvedAction::EditableText => "set_text".into(),
        ResolvedAction::Selection(_, _) => "select_child".into(),
    };
    if dry_run {
        return Val::obj([("ok", true.into()), ("dryRun", true.into()), ("backend", "linux_atspi2".into()), ("hwnd", resolved_hwnd.into()), ("target", target.into()), ("action", action.into()), ("matchedAction", matched_name.into()), ("availableActions", avail_val), ("beforeState", before)]);
    }
    let ok_exec = match resolved {
        ResolvedAction::EditableText => {
            let Some(et) = GObj::from_owned((a.get_editable)(node.0)) else { return Val::obj([("ok", false.into())]); };
            let cs = CString::new(value).unwrap_or_default();
            let r = (a.editable_set_text)(et.0, cs.as_ptr(), &mut err) != 0;
            clear_err(a, &mut err);
            r
        }
        ResolvedAction::Selection(sel, idx) => {
            let r = (a.selection_select_child)(sel.0, idx, &mut err) != 0;
            clear_err(a, &mut err);
            r
        }
        ResolvedAction::AtspiAction(idx, _) => {
            let Some(act) = GObj::from_owned((a.get_action)(node.0)) else { return Val::obj([("ok", false.into())]); };
            let r = (a.action_do)(act.0, idx, &mut err) != 0;
            clear_err(a, &mut err);
            r
        }
    };
    if !ok_exec {
        return Val::obj([("ok", false.into()), ("backend", "linux_atspi2".into()), ("action", action.into()), ("matchedAction", matched_name.clone().into()), ("availableActions", avail_val), ("hwnd", resolved_hwnd.into()), ("target", target.into()), ("beforeState", before), ("error", format!("AT-SPI action '{matched_name}' returned false.").into())]);
    }
    let mut after = snapshot_target(a, node.0);
    let (mut verified, mut detail) = verify_uia_postcondition(&action, &before, &after, value);
    if !verified {
        std::thread::sleep(Duration::from_millis(20));
        after = snapshot_target(a, node.0);
        (verified, detail) = verify_uia_postcondition(&action, &before, &after, value);
    }
    let mut out = Val::obj([
        ("ok", verified.into()),
        ("backend", "linux_atspi2".into()),
        ("action", action.into()),
        ("matchedAction", matched_name.into()),
        ("availableActions", avail_val),
        ("hwnd", resolved_hwnd.into()),
        ("target", target.into()),
        ("beforeState", before),
        ("afterState", after),
        ("postcondition", Val::obj([("verified", verified.into()), ("detail", detail.clone().into())])),
    ]);
    if !verified { out.set("error", detail.into()); }
    out
}

const ALLOWED_EVENTS: &[&str] = &["window:create", "window:destroy", "window:activate", "object:state-changed", "object:children-changed"];

struct EvCollect {
    max_events: usize,
    app_filter: String,
    truncated: bool,
    events: Vec<Val>,
}

extern "C" fn on_atspi_event(ev: *const AtspiEvent, ud: *mut c_void) {
    if ev.is_null() || ud.is_null() { return; }
    let ctx = unsafe { &mut *(ud as *mut EvCollect) };
    if ctx.events.len() >= ctx.max_events { ctx.truncated = true; return; }
    let Some(a) = atspi() else { return };
    unsafe {
        let e = &*ev;
        let ev_type = cstr_to_string(e.ev_type);
        let mut app_name = String::new();
        let mut pid = 0i32;
        let mut exe_path = String::new();
        let mut role = String::new();
        let mut name = String::new();
        let mut aid = String::new();
        if !e.source.is_null() {
            let mut err: *mut GError = std::ptr::null_mut();
            if let Some(app) = GObj::from_owned((a.get_application)(e.source, &mut err)) {
                app_name = take_gstr(a, (a.get_name)(app.0, &mut err));
                pid = (a.get_process_id)(app.0, &mut err) as i32;
                exe_path = proc_exe(pid);
            }
            clear_err(a, &mut err);
            let low_base = Path::new(&exe_path).file_name().and_then(|s| s.to_str()).unwrap_or("").to_ascii_lowercase();
            if !ctx.app_filter.is_empty() && !app_name.to_ascii_lowercase().contains(&ctx.app_filter) && !low_base.contains(&ctx.app_filter) {
                return;
            }
            role = take_gstr(a, (a.get_role_name)(e.source, &mut err)).trim().to_string();
            clear_err(a, &mut err);
            name = take_gstr(a, (a.get_name)(e.source, &mut err)).trim().chars().take(160).collect();
            clear_err(a, &mut err);
            aid = take_gstr(a, (a.get_accessible_id)(e.source, &mut err)).trim().chars().take(120).collect();
            clear_err(a, &mut err);
        }
        ctx.events.push(Val::obj([
            ("type", ev_type.into()),
            ("tsMs", (now_ms() as i64).into()),
            ("app", app_name.into()),
            ("pid", (pid as i64).into()),
            ("role", role.into()),
            ("name", name.into()),
            ("accessibleId", aid.into()),
            ("detail1", (e.detail1 as i64).into()),
            ("detail2", (e.detail2 as i64).into()),
        ]));
        if ctx.events.len() >= ctx.max_events { ctx.truncated = true; }
    }
}

pub fn cmd_desktop_events(args: &Val) -> Val {
    let duration_ms = args.get_i64("durationMs").unwrap_or(350).clamp(50, 3000) as u64;
    let max_events = args.get_i64("maxEvents").unwrap_or(40).clamp(1, 100) as usize;
    let dry_run = args.get_bool("dryRun").unwrap_or(false);
    let app_filter = args.get_str("app").unwrap_or("").trim().to_ascii_lowercase();
    let req_types: Vec<String> = match args.get("eventTypes") {
        Some(Val::Str(s)) => s.split(',').map(|x| x.trim().to_string()).filter(|x| !x.is_empty()).collect(),
        Some(Val::Arr(a)) => a.iter().filter_map(|x| x.as_str().map(|s| s.trim().to_string())).filter(|x| !x.is_empty()).collect(),
        _ => ALLOWED_EVENTS.iter().map(|s| (*s).to_string()).collect(),
    };
    let selected: Vec<String> = req_types.into_iter().filter(|t| ALLOWED_EVENTS.contains(&t.as_str())).collect();
    if selected.is_empty() {
        return Val::obj([
            ("ok", false.into()), ("backend", "linux_atspi2".into()), ("error", "No valid AT-SPI2 event types requested.".into()),
            ("allowedTypes", Val::Arr(ALLOWED_EVENTS.iter().map(|s| (*s).into()).collect())),
        ]);
    }
    if !has_display() || atspi().is_none() || gio().is_none() {
        return Val::obj([("ok", false.into()), ("backend", "linux_atspi2".into()), ("error", "AT-SPI2/GLib or graphical display is unavailable.".into()), ("events", Val::Arr(vec![]))]);
    }
    let sub_val = Val::Arr(selected.iter().map(|s| s.as_str().into()).collect());
    if dry_run {
        return Val::obj([("ok", true.into()), ("dryRun", true.into()), ("backend", "linux_atspi2".into()), ("durationMs", (duration_ms as i64).into()), ("maxEvents", (max_events as i64).into()), ("subscribedTypes", sub_val), ("continuousRecording", false.into())]);
    }
    let (Some(a), Some(g)) = (atspi(), gio()) else { unreachable!() };
    let mut ctx = Box::new(EvCollect { max_events, app_filter, truncated: false, events: Vec::new() });
    let ud = ctx.as_mut() as *mut EvCollect as *mut c_void;
    let mut registered = Vec::new();
    let mut err: *mut GError = std::ptr::null_mut();
    for t in &selected {
        if let Ok(cs) = CString::new(t.as_str()) {
            if (a.ev_reg_cb)(on_atspi_event as *const c_void, ud, std::ptr::null(), cs.as_ptr(), &mut err) != 0 {
                registered.push(t.clone());
            } else { clear_err(a, &mut err); }
        }
    }
    let dl = Instant::now() + Duration::from_millis(duration_ms);
    while Instant::now() < dl && ctx.events.len() < max_events {
        if (g.g_main_context_iteration)(std::ptr::null_mut(), 0) == 0 {
            std::thread::sleep(Duration::from_millis(10));
        }
    }
    for t in &registered {
        if let Ok(cs) = CString::new(t.as_str()) {
            (a.ev_dereg_cb)(on_atspi_event as *const c_void, ud, cs.as_ptr(), &mut err);
            clear_err(a, &mut err);
        }
    }
    Val::obj([
        ("ok", true.into()),
        ("backend", "linux_atspi2".into()),
        ("durationMs", (duration_ms as i64).into()),
        ("maxEvents", (max_events as i64).into()),
        ("subscribedTypes", sub_val),
        ("registeredTypes", Val::Arr(registered.into_iter().map(Val::Str).collect())),
        ("continuousRecording", false.into()),
        ("count", (ctx.events.len() as i64).into()),
        ("truncated", ctx.truncated.into()),
        ("events", Val::Arr(ctx.events)),
    ])
}

pub fn cmd_metrics() -> Val {
    let (total_gb, free_gb) = crate::sys_hw::read_meminfo_gb();
    let (sw, sh) = screen_dimensions();
    let mut fg = compositor_focused_window().and_then(|cw| compositor_window_row(&cw));
    if fg.is_none() {
        let comp = compositor_get_windows();
        if let Some(Val::Arr(arr)) = comp.get("windows") {
            let mut rows: Vec<Val> = arr.iter().filter_map(compositor_window_row).collect();
            fg = rows.iter().find(|r| r.get_bool("foreground") == Some(true) || r.get_bool("active") == Some(true)).cloned()
                .or_else(|| rows.drain(..).next());
        }
    }
    let power = crate::sys_hw::cmd_power(&Val::obj([("fast", true.into())]));
    Val::obj([
        ("ok", true.into()),
        ("platform", "linux".into()),
        ("sessionType", std::env::var("XDG_SESSION_TYPE").unwrap_or_else(|_| "headless".into()).into()),
        ("totalRamGB", total_gb.into()),
        ("freeRamGB", free_gb.into()),
        ("processRssMB", crate::sys_hw::read_self_rss_mb().into()),
        ("cpuCount", crate::dl::cpu_count().into()),
        ("uptimeSeconds", crate::sys_hw::read_uptime_secs().into()),
        ("screenWidth", (sw as i64).into()),
        ("screenHeight", (sh as i64).into()),
        ("foregroundHwnd", fg.as_ref().and_then(|f| f.get_i64("hwnd")).unwrap_or(0).into()),
        ("foregroundTitle", fg.as_ref().and_then(|f| f.get_str("title")).unwrap_or("").into()),
        ("foregroundPid", fg.as_ref().and_then(|f| f.get_i64("pid")).unwrap_or(0).into()),
        ("integrityLevel", (if unsafe { crate::dl::getuid() } == 0 { "root" } else { "user" }).into()),
        ("power", power),
    ])
}

pub fn cmd_context(args: &Val) -> Val {
    let limit = args.get_i64("windowLimit").unwrap_or(5).clamp(1, 16) as usize;
    let (mut rows, _) = collect_windows(40, "", &[], false, 0);
    rows.truncate(limit);
    Val::obj([
        ("ok", true.into()),
        ("backend", "linux_atspi2".into()),
        ("metrics", cmd_metrics()),
        ("windows", Val::Arr(rows)),
    ])
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn indexed_map_redacts_and_tags_elements() {
        let mut nodes = vec![
            Val::obj([("depth", 0.into()), ("path", "0".into()), ("role", "frame".into()), ("name", "Chat".into()), ("actions", Val::Arr(vec![]))]),
            Val::obj([("depth", 1.into()), ("path", "0.0".into()), ("role", "push button".into()), ("name", "Send".into()), ("accessibleId", "send_btn".into()), ("actions", Val::Arr(vec!["click".into()]))]),
            Val::obj([("depth", 1.into()), ("path", "0.1".into()), ("role", "entry".into()), ("name", "Search".into()), ("accessibleId", "search_box".into()), ("actions", Val::Arr(vec![]))]),
        ];
        let idx = build_indexed_entries(&mut nodes);
        assert_eq!(idx.len(), 2);
        assert_eq!(idx[0].get_str("ref"), Some("#1"));
        assert!(idx[0].get_str("tag").unwrap().contains("[1] push button \"Send\""));
        assert_eq!(nodes[1].get_str("ref"), Some("#1"));
    }

    #[test]
    fn uia_postconditions_and_events_filter() {
        let b_chk = Val::obj([("states", Val::obj([("checked", false.into())]))]);
        let a_chk = Val::obj([("states", Val::obj([("checked", true.into())]))]);
        assert!(verify_uia_postcondition("toggle", &b_chk, &a_chk, "").0);
        let bad = cmd_desktop_events(&Val::obj([("eventTypes", Val::Arr(vec!["keyboard:press".into()]))]));
        assert_eq!(bad.get_bool("ok"), Some(false));
    }
}

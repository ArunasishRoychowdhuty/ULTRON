use crate::audio::{ultron_pa_cvolume_percent, ultron_pa_cvolume_raw};
use crate::dl::{cstr_to_string, data_root, load_lib, now_ms, run_cmd, sym, which};
use crate::json::Val;
use std::collections::{BTreeMap, VecDeque};
use std::ffi::{c_char, c_int, c_void, CString};
use std::fs;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

const PA_CONTEXT_READY: c_int = 4;
const PA_CONTEXT_FAILED: c_int = 5;
const PA_CONTEXT_TERMINATED: c_int = 6;
const PA_OPERATION_RUNNING: c_int = 0;

const SELF_TTS_MARKERS: &[&str] = &[
    "speech-dispatcher", "sd_dummy", "sd_espeak", "espeak-ng",
    "spd-say", "ultron", "piper", "pw-play", "pw-cat", "antigravity",
];

#[repr(C)]
#[derive(Clone, Copy)]
struct PaSampleSpec {
    format: c_int,
    rate: u32,
    channels: u8,
}

#[repr(C)]
#[derive(Clone, Copy)]
struct PaChannelMap {
    channels: u8,
    map: [c_int; 32],
}

#[repr(C)]
#[derive(Clone, Copy)]
struct PaCvolume {
    channels: u8,
    values: [u32; 32],
}

#[repr(C)]
struct PaServerInfo {
    user_name: *const c_char,
    host_name: *const c_char,
    server_version: *const c_char,
    server_name: *const c_char,
    sample_spec: PaSampleSpec,
    default_sink_name: *const c_char,
    default_source_name: *const c_char,
    cookie: u32,
    channel_map: PaChannelMap,
}

#[repr(C)]
struct PaSinkInfo {
    name: *const c_char,
    index: u32,
    description: *const c_char,
    sample_spec: PaSampleSpec,
    channel_map: PaChannelMap,
    owner_module: u32,
    volume: PaCvolume,
    mute: c_int,
    monitor_source: u32,
    monitor_source_name: *const c_char,
    latency: u64,
    driver: *const c_char,
    flags: c_int,
    proplist: *mut c_void,
    configured_latency: u64,
    base_volume: u32,
    state: c_int,
}

#[repr(C)]
struct PaSourceInfo {
    name: *const c_char,
    index: u32,
    description: *const c_char,
    sample_spec: PaSampleSpec,
    channel_map: PaChannelMap,
    owner_module: u32,
    volume: PaCvolume,
    mute: c_int,
    monitor_of_sink: u32,
    monitor_of_sink_name: *const c_char,
    driver: *const c_char,
    flags: c_int,
    proplist: *mut c_void,
    configured_latency: u64,
    base_volume: u32,
    state: c_int,
}

#[repr(C)]
struct PaSinkInputInfo {
    index: u32,
    name: *const c_char,
    owner_module: u32,
    client: u32,
    sink: u32,
    sample_spec: PaSampleSpec,
    channel_map: PaChannelMap,
    volume: PaCvolume,
    buffer_usec: u64,
    sink_usec: u64,
    resample_method: *const c_char,
    driver: *const c_char,
    mute: c_int,
    proplist: *mut c_void,
    corked: c_int,
    has_volume: c_int,
    volume_writable: c_int,
}

#[derive(Clone, Copy)]
struct PulseFns {
    mainloop_new: extern "C" fn() -> *mut c_void,
    mainloop_get_api: extern "C" fn(*mut c_void) -> *mut c_void,
    mainloop_start: extern "C" fn(*mut c_void) -> c_int,
    mainloop_stop: extern "C" fn(*mut c_void),
    mainloop_free: extern "C" fn(*mut c_void),
    mainloop_lock: extern "C" fn(*mut c_void),
    mainloop_unlock: extern "C" fn(*mut c_void),
    mainloop_wait: extern "C" fn(*mut c_void),
    mainloop_signal: extern "C" fn(*mut c_void, c_int),
    context_new: extern "C" fn(*mut c_void, *const c_char) -> *mut c_void,
    context_connect: extern "C" fn(*mut c_void, *const c_char, c_int, *const c_void) -> c_int,
    context_disconnect: extern "C" fn(*mut c_void),
    context_unref: extern "C" fn(*mut c_void),
    context_get_state: extern "C" fn(*mut c_void) -> c_int,
    context_set_state_callback: extern "C" fn(*mut c_void, *const c_void, *mut c_void),
    operation_get_state: extern "C" fn(*mut c_void) -> c_int,
    operation_unref: extern "C" fn(*mut c_void),
    proplist_gets: extern "C" fn(*mut c_void, *const c_char) -> *const c_char,
    get_server_info: extern "C" fn(*mut c_void, *const c_void, *mut c_void) -> *mut c_void,
    get_sink_info_list: extern "C" fn(*mut c_void, *const c_void, *mut c_void) -> *mut c_void,
    get_source_info_list: extern "C" fn(*mut c_void, *const c_void, *mut c_void) -> *mut c_void,
    get_sink_input_info_list: extern "C" fn(*mut c_void, *const c_void, *mut c_void) -> *mut c_void,
    set_sink_volume_by_name: extern "C" fn(*mut c_void, *const c_char, *const PaCvolume, *const c_void, *mut c_void) -> *mut c_void,
    set_sink_mute_by_name: extern "C" fn(*mut c_void, *const c_char, c_int, *const c_void, *mut c_void) -> *mut c_void,
    set_sink_input_volume: extern "C" fn(*mut c_void, u32, *const PaCvolume, *const c_void, *mut c_void) -> *mut c_void,
    set_sink_input_mute: extern "C" fn(*mut c_void, u32, c_int, *const c_void, *mut c_void) -> *mut c_void,
}

static LIBPULSE: OnceLock<Option<PulseFns>> = OnceLock::new();

fn lp() -> Option<&'static PulseFns> {
    LIBPULSE.get_or_init(|| unsafe {
        let lib = load_lib(&["libpulse.so.0"])?;
        macro_rules! s { ($n:expr) => {{ let p = sym(lib, $n); if p.is_null() { return None; } std::mem::transmute(p) }}; }
        Some(PulseFns {
            mainloop_new: s!("pa_threaded_mainloop_new"),
            mainloop_get_api: s!("pa_threaded_mainloop_get_api"),
            mainloop_start: s!("pa_threaded_mainloop_start"),
            mainloop_stop: s!("pa_threaded_mainloop_stop"),
            mainloop_free: s!("pa_threaded_mainloop_free"),
            mainloop_lock: s!("pa_threaded_mainloop_lock"),
            mainloop_unlock: s!("pa_threaded_mainloop_unlock"),
            mainloop_wait: s!("pa_threaded_mainloop_wait"),
            mainloop_signal: s!("pa_threaded_mainloop_signal"),
            context_new: s!("pa_context_new"),
            context_connect: s!("pa_context_connect"),
            context_disconnect: s!("pa_context_disconnect"),
            context_unref: s!("pa_context_unref"),
            context_get_state: s!("pa_context_get_state"),
            context_set_state_callback: s!("pa_context_set_state_callback"),
            operation_get_state: s!("pa_operation_get_state"),
            operation_unref: s!("pa_operation_unref"),
            proplist_gets: s!("pa_proplist_gets"),
            get_server_info: s!("pa_context_get_server_info"),
            get_sink_info_list: s!("pa_context_get_sink_info_list"),
            get_source_info_list: s!("pa_context_get_source_info_list"),
            get_sink_input_info_list: s!("pa_context_get_sink_input_info_list"),
            set_sink_volume_by_name: s!("pa_context_set_sink_volume_by_name"),
            set_sink_mute_by_name: s!("pa_context_set_sink_mute_by_name"),
            set_sink_input_volume: s!("pa_context_set_sink_input_volume"),
            set_sink_input_mute: s!("pa_context_set_sink_input_mute"),
        })
    }).as_ref()
}

struct DuckOrig {
    vol_pct: i64,
    channels: u8,
    app_name: String,
}

struct PulseState {
    ml: *mut c_void,
    ctx: *mut c_void,
    ready: bool,
    ducked: BTreeMap<u32, DuckOrig>,
    last_err: String,
}

unsafe impl Send for PulseState {}
static PULSE: OnceLock<Mutex<PulseState>> = OnceLock::new();

fn pulse_lock() -> &'static Mutex<PulseState> {
    PULSE.get_or_init(|| Mutex::new(PulseState {
        ml: std::ptr::null_mut(),
        ctx: std::ptr::null_mut(),
        ready: false,
        ducked: BTreeMap::new(),
        last_err: String::new(),
    }))
}

fn cvol_pct(cv: &PaCvolume) -> i64 {
    ultron_pa_cvolume_percent(cv.channels.max(1), cv.values.as_ptr()) as i64
}

fn make_cvol(ch: u8, pct: f64) -> PaCvolume {
    let ch = ch.clamp(1, 32);
    let raw = ultron_pa_cvolume_raw(pct);
    let mut values = [0u32; 32];
    for v in &mut values[..ch as usize] { *v = raw; }
    PaCvolume { channels: ch, values }
}

unsafe fn prop_str(f: &PulseFns, pl: *mut c_void, key: &[u8]) -> String {
    if pl.is_null() { return String::new(); }
    cstr_to_string((f.proplist_gets)(pl, key.as_ptr() as *const c_char)).trim().to_string()
}

extern "C" fn on_pa_state(_ctx: *mut c_void, ud: *mut c_void) {
    if let Some(f) = lp() {
        (f.mainloop_signal)(ud, 0);
    }
}

fn reset_state(f: &PulseFns, st: &mut PulseState) {
    st.ready = false;
    if !st.ml.is_null() { (f.mainloop_stop)(st.ml); }
    if !st.ctx.is_null() {
        (f.context_disconnect)(st.ctx);
        (f.context_unref)(st.ctx);
        st.ctx = std::ptr::null_mut();
    }
    if !st.ml.is_null() {
        (f.mainloop_free)(st.ml);
        st.ml = std::ptr::null_mut();
    }
}

fn ensure_connected(st: &mut PulseState) -> Option<(&'static PulseFns, *mut c_void, *mut c_void)> {
    let f = lp()?;
    if st.ready && !st.ctx.is_null() {
        if (f.context_get_state)(st.ctx) == PA_CONTEXT_READY {
            return Some((f, st.ml, st.ctx));
        }
        reset_state(f, st);
    }
    let ml = (f.mainloop_new)();
    if ml.is_null() { st.last_err = "mainloop_new failed".into(); return None; }
    let api = (f.mainloop_get_api)(ml);
    let ctx = (f.context_new)(api, b"ultron-tier1-audio\0".as_ptr() as *const c_char);
    if ctx.is_null() {
        (f.mainloop_free)(ml);
        st.last_err = "context_new failed".into();
        return None;
    }
    (f.context_set_state_callback)(ctx, on_pa_state as *const c_void, ml);
    (f.mainloop_lock)(ml);
    if (f.mainloop_start)(ml) < 0 || (f.context_connect)(ctx, std::ptr::null(), 0, std::ptr::null()) < 0 {
        (f.mainloop_unlock)(ml);
        st.ml = ml; st.ctx = ctx;
        reset_state(f, st);
        st.last_err = "Failed to connect to PipeWire-Pulse daemon.".into();
        return None;
    }
    let dl = Instant::now() + Duration::from_secs(2);
    while Instant::now() < dl {
        let s = (f.context_get_state)(ctx);
        if s == PA_CONTEXT_READY { st.ready = true; break; }
        if s == PA_CONTEXT_FAILED || s == PA_CONTEXT_TERMINATED {
            st.last_err = format!("PulseAudio context failed (state={s}).");
            break;
        }
        (f.mainloop_wait)(ml);
    }
    (f.mainloop_unlock)(ml);
    st.ml = ml; st.ctx = ctx;
    if !st.ready {
        reset_state(f, st);
        return None;
    }
    Some((f, st.ml, st.ctx))
}

pub fn close_pulse() {
    if let (Some(f), Ok(mut st)) = (lp(), pulse_lock().lock()) {
        reset_state(f, &mut st);
    }
}

pub fn pulse_available() -> bool {
    let Ok(mut st) = pulse_lock().lock() else { return false; };
    ensure_connected(&mut st).is_some()
}

fn run_op<F>(f: &PulseFns, ml: *mut c_void, starter: F) -> bool
where
    F: FnOnce() -> *mut c_void,
{
    (f.mainloop_lock)(ml);
    let op = starter();
    if op.is_null() {
        (f.mainloop_unlock)(ml);
        return false;
    }
    let dl = Instant::now() + Duration::from_secs(2);
    let mut ok = true;
    while (f.operation_get_state)(op) == PA_OPERATION_RUNNING {
        if Instant::now() >= dl { ok = false; break; }
        (f.mainloop_wait)(ml);
    }
    (f.operation_unref)(op);
    (f.mainloop_unlock)(ml);
    ok
}

struct OkCtx { ml: *mut c_void, ok: bool }
extern "C" fn on_ok(_c: *mut c_void, success: c_int, ud: *mut c_void) {
    let c = unsafe { &mut *(ud as *mut OkCtx) };
    c.ok = success != 0;
    if let Some(f) = lp() { (f.mainloop_signal)(c.ml, 0); }
}

struct SrvCtx { ml: *mut c_void, server: String, def_sink: String, def_src: String }
extern "C" fn on_srv(_c: *mut c_void, info: *const PaServerInfo, ud: *mut c_void) {
    let ctx = unsafe { &mut *(ud as *mut SrvCtx) };
    if !info.is_null() {
        unsafe {
            ctx.server = cstr_to_string((*info).server_name);
            ctx.def_sink = cstr_to_string((*info).default_sink_name);
            ctx.def_src = cstr_to_string((*info).default_source_name);
        }
    }
    if let Some(f) = lp() { (f.mainloop_signal)(ctx.ml, 0); }
}

struct DevCtx { ml: *mut c_void, def_sink: String, def_src: String, out: Vec<Val> }
extern "C" fn on_sink(_c: *mut c_void, info: *const PaSinkInfo, eol: c_int, ud: *mut c_void) {
    let ctx = unsafe { &mut *(ud as *mut DevCtx) };
    if eol != 0 { if let Some(f) = lp() { (f.mainloop_signal)(ctx.ml, 0); } return; }
    if info.is_null() { return; }
    unsafe {
        let s = &*info;
        let name = cstr_to_string(s.name);
        let mut desc = cstr_to_string(s.description);
        if desc.is_empty() { desc = name.clone(); }
        let pct = cvol_pct(&s.volume);
        ctx.out.push(Val::obj([
            ("id", (s.index as i64).into()),
            ("nodeName", name.clone().into()),
            ("name", desc.into()),
            ("flow", "render".into()),
            ("default", (name == ctx.def_sink).into()),
            ("volume", (((pct as f64) / 100.0 * 100.0).round() / 100.0).into()),
            ("volumePercent", pct.into()),
            ("muted", (s.mute != 0).into()),
            ("channels", (s.volume.channels.max(2) as i64).into()),
            ("state", "Active".into()),
        ]));
    }
}

extern "C" fn on_src(_c: *mut c_void, info: *const PaSourceInfo, eol: c_int, ud: *mut c_void) {
    let ctx = unsafe { &mut *(ud as *mut DevCtx) };
    if eol != 0 { if let Some(f) = lp() { (f.mainloop_signal)(ctx.ml, 0); } return; }
    if info.is_null() { return; }
    unsafe {
        let s = &*info;
        if s.monitor_of_sink != 0xFFFF_FFFF { return; }
        let name = cstr_to_string(s.name);
        let mut desc = cstr_to_string(s.description);
        if desc.is_empty() { desc = name.clone(); }
        let pct = cvol_pct(&s.volume);
        ctx.out.push(Val::obj([
            ("id", (s.index as i64).into()),
            ("nodeName", name.clone().into()),
            ("name", desc.into()),
            ("flow", "capture".into()),
            ("default", (name == ctx.def_src).into()),
            ("volume", (((pct as f64) / 100.0 * 100.0).round() / 100.0).into()),
            ("volumePercent", pct.into()),
            ("muted", (s.mute != 0).into()),
            ("channels", (s.volume.channels.max(1) as i64).into()),
            ("state", "Active".into()),
        ]));
    }
}

struct SiCtx { ml: *mut c_void, out: Vec<Val>, ducked_ids: Vec<u32> }
extern "C" fn on_si(_c: *mut c_void, info: *const PaSinkInputInfo, eol: c_int, ud: *mut c_void) {
    let ctx = unsafe { &mut *(ud as *mut SiCtx) };
    if eol != 0 { if let Some(f) = lp() { (f.mainloop_signal)(ctx.ml, 0); } return; }
    let Some(f) = lp() else { return; };
    if info.is_null() { return; }
    unsafe {
        let s = &*info;
        let mut app = prop_str(f, s.proplist, b"application.name\0");
        if app.is_empty() { app = cstr_to_string(s.name); }
        let bin = prop_str(f, s.proplist, b"application.process.binary\0");
        let pid_s = prop_str(f, s.proplist, b"application.process.id\0");
        let media = prop_str(f, s.proplist, b"media.name\0");
        let hay = format!("{app} {bin} {media}").to_ascii_lowercase();
        let is_tts = SELF_TTS_MARKERS.iter().any(|m| hay.contains(m));
        ctx.out.push(Val::obj([
            ("index", (s.index as i64).into()),
            ("pid", pid_s.parse::<i64>().unwrap_or(0).into()),
            ("appName", app.into()),
            ("binary", bin.into()),
            ("mediaName", media.into()),
            ("volumePercent", cvol_pct(&s.volume).into()),
            ("muted", (s.mute != 0).into()),
            ("corked", (s.corked != 0).into()),
            ("channels", (s.volume.channels.max(2) as i64).into()),
            ("writable", (s.volume_writable != 0).into()),
            ("ducked", ctx.ducked_ids.contains(&s.index).into()),
            ("isSelfTts", is_tts.into()),
        ]));
    }
}

fn list_devices_locked(st: &mut PulseState, flow: &str) -> Val {
    let Some((f, ml, ctx)) = ensure_connected(st) else {
        return Val::obj([("ok", false.into()), ("error", st.last_err.clone().into())]);
    };
    let mut srv = SrvCtx { ml, server: String::new(), def_sink: String::new(), def_src: String::new() };
    run_op(f, ml, || (f.get_server_info)(ctx, on_srv as *const c_void, &mut srv as *mut SrvCtx as *mut c_void));
    let mut dev = DevCtx { ml, def_sink: srv.def_sink, def_src: srv.def_src, out: Vec::new() };
    if flow == "all" || flow == "render" {
        run_op(f, ml, || (f.get_sink_info_list)(ctx, on_sink as *const c_void, &mut dev as *mut DevCtx as *mut c_void));
    }
    if flow == "all" || flow == "capture" {
        run_op(f, ml, || (f.get_source_info_list)(ctx, on_src as *const c_void, &mut dev as *mut DevCtx as *mut c_void));
    }
    Val::obj([
        ("ok", true.into()),
        ("backend", "pipewire_libpulse_native".into()),
        ("server", srv.server.into()),
        ("count", (dev.out.len() as i64).into()),
        ("endpoints", Val::Arr(dev.out)),
    ])
}

fn list_streams_locked(st: &mut PulseState) -> Val {
    let ducked_ids: Vec<u32> = st.ducked.keys().copied().collect();
    let Some((f, ml, ctx)) = ensure_connected(st) else {
        return Val::obj([("ok", false.into()), ("error", st.last_err.clone().into())]);
    };
    let mut si = SiCtx { ml, out: Vec::new(), ducked_ids };
    run_op(f, ml, || (f.get_sink_input_info_list)(ctx, on_si as *const c_void, &mut si as *mut SiCtx as *mut c_void));
    Val::obj([("ok", true.into()), ("backend", "pipewire_libpulse_native".into()), ("count", (si.out.len() as i64).into()), ("streams", Val::Arr(si.out))])
}

pub fn cmd_audio_devices(args: &Val) -> Val {
    let flow = args.get_str("flow").unwrap_or("all").trim().to_ascii_lowercase();
    if let Ok(mut st) = pulse_lock().lock() {
        let native = list_devices_locked(&mut st, &flow);
        if native.get_bool("ok") == Some(true) {
            return native;
        }
    }
    let mut endpoints = Vec::new();
    if which("wpctl").is_some() {
        let (rc, out, _) = run_cmd("wpctl", &["status"], None, 3000);
        if rc == 0 {
            let mut sec = "";
            for line in out.lines() {
                let s = line.trim_start_matches(|c: char| "│├└─ ".contains(c)).trim();
                if s.starts_with("Sinks:") { sec = "render"; continue; }
                if s.starts_with("Sources:") { sec = "capture"; continue; }
                if s.starts_with("Devices:") || s.starts_with("Filters:") || s.starts_with("Streams:") || s.starts_with("Video") || s.starts_with("Settings") { sec = ""; continue; }
                if (sec == "render" || sec == "capture") && (flow == "all" || flow == sec) {
                    let is_def = s.starts_with('*');
                    let rest = s.trim_start_matches('*').trim();
                    if let Some((id_part, tail)) = rest.split_once('.') {
                        if let Ok(id) = id_part.trim().parse::<i64>() {
                            let muted = tail.contains("MUTED");
                            let name = tail.split('[').next().unwrap_or(tail).trim();
                            endpoints.push(Val::obj([("id", id.into()), ("name", name.into()), ("flow", sec.into()), ("default", is_def.into()), ("muted", muted.into()), ("state", "Active".into())]));
                        }
                    }
                }
            }
        }
    }
    Val::obj([("ok", true.into()), ("backend", "pipewire_wpctl".into()), ("count", (endpoints.len() as i64).into()), ("endpoints", Val::Arr(endpoints))])
}

pub fn cmd_audio_app_list() -> Val {
    let Ok(mut st) = pulse_lock().lock() else { return Val::obj([("ok", false.into())]); };
    list_streams_locked(&mut st)
}

fn match_streams(streams: &[Val], target: &str) -> Vec<Val> {
    let raw = target.trim();
    if raw.is_empty() { return vec![]; }
    if let Ok(num) = raw.parse::<i64>() {
        let by_idx: Vec<Val> = streams.iter().filter(|s| s.get_i64("index") == Some(num)).cloned().collect();
        if !by_idx.is_empty() { return by_idx; }
        return streams.iter().filter(|s| s.get_i64("pid") == Some(num)).cloned().collect();
    }
    let needle = raw.to_ascii_lowercase();
    streams.iter().filter(|s| {
        s.get_str("appName").unwrap_or("").to_ascii_lowercase().contains(&needle)
            || s.get_str("binary").unwrap_or("").to_ascii_lowercase().contains(&needle)
            || s.get_str("mediaName").unwrap_or("").to_ascii_lowercase().contains(&needle)
    }).cloned().collect()
}

pub fn cmd_audio_app_volume(args: &Val) -> Val {
    let target = {
        let mut s = args.get_string_lossy("app");
        if s.is_empty() { s = args.get_string_lossy("target"); }
        if s.is_empty() { s = args.get_string_lossy("index"); }
        if s.is_empty() { s = args.get_string_lossy("pid"); }
        s
    };
    let action = args.get_str("action").unwrap_or("set").trim().to_ascii_lowercase();
    let level = args.get_f64("level");
    if args.get_bool("dryRun") == Some(true) {
        return Val::obj([("ok", true.into()), ("dryRun", true.into()), ("backend", "pipewire_libpulse_native".into()), ("target", target.into()), ("action", action.into()), ("level", level.map(Val::Num).unwrap_or(Val::Null))]);
    }
    let Ok(mut st) = pulse_lock().lock() else { return Val::obj([("ok", false.into())]); };
    if (action == "list" || action == "get") && target.is_empty() {
        return list_streams_locked(&mut st);
    }
    let listed = list_streams_locked(&mut st);
    if listed.get_bool("ok") != Some(true) { return listed; }
    let streams = match listed.get("streams") { Some(Val::Arr(a)) => a.as_slice(), _ => &[] };
    let matched = match_streams(streams, &target);
    if matched.is_empty() {
        return Val::obj([("ok", false.into()), ("backend", "pipewire_libpulse_native".into()), ("error", format!("No active audio stream matched '{target}'.").into())]);
    }
    let mute_arg = args.get_bool("mute");
    let mut updated = Vec::new();
    for s in matched {
        let idx = s.get_i64("index").unwrap_or(0) as u32;
        let ch = s.get_i64("channels").unwrap_or(2) as u8;
        let app_name = s.get_str("appName").unwrap_or("").to_string();
        if matches!(action.as_str(), "mute" | "unmute" | "toggle_mute") || mute_arg.is_some() {
            let new_mute = match mute_arg {
                Some(b) => b as i32,
                None if action == "mute" => 1,
                None if action == "unmute" => 0,
                None => (!s.get_bool("muted").unwrap_or(false)) as i32,
            };
            let ok = if let Some((f, ml, ctx)) = ensure_connected(&mut st) {
                let mut okc = OkCtx { ml, ok: false };
                run_op(f, ml, || (f.set_sink_input_mute)(ctx, idx, new_mute, on_ok as *const c_void, &mut okc as *mut OkCtx as *mut c_void)) && okc.ok
            } else { false };
            updated.push(Val::obj([("index", (idx as i64).into()), ("appName", app_name.clone().into()), ("muted", (new_mute != 0).into()), ("ok", ok.into())]));
            if matches!(action.as_str(), "mute" | "unmute" | "toggle_mute") && level.is_none() { continue; }
        }
        if level.is_some() || action == "volume_up" || action == "volume_down" {
            let cur = s.get_i64("volumePercent").unwrap_or(100);
            let pct = match action.as_str() {
                "volume_up" => (cur + level.map(|v| v as i64).unwrap_or(10)).min(150),
                "volume_down" => (cur - level.map(|v| v as i64).unwrap_or(10)).max(0),
                _ => level.unwrap_or(cur as f64).round().clamp(0.0, 150.0) as i64,
            };
            let cv = make_cvol(ch, pct as f64);
            let ok = if let Some((f, ml, ctx)) = ensure_connected(&mut st) {
                let mut okc = OkCtx { ml, ok: false };
                run_op(f, ml, || (f.set_sink_input_volume)(ctx, idx, &cv, on_ok as *const c_void, &mut okc as *mut OkCtx as *mut c_void)) && okc.ok
            } else { false };
            st.ducked.remove(&idx);
            updated.push(Val::obj([("index", (idx as i64).into()), ("appName", app_name.into()), ("volumePercent", pct.into()), ("ok", ok.into())]));
        }
    }
    let all_ok = !updated.is_empty() && updated.iter().all(|u| u.get_bool("ok") == Some(true));
    Val::obj([("ok", all_ok.into()), ("backend", "pipewire_libpulse_native".into()), ("target", target.into()), ("updatedCount", (updated.len() as i64).into()), ("updated", Val::Arr(updated))])
}

pub fn cmd_audio_volume(args: &Val) -> Val {
    let mut action = args.get_str("action").unwrap_or("get").trim().to_ascii_lowercase();
    if action == "volume_set" { action = "set".into(); }
    let level = args.get_f64("level").or_else(|| args.get_f64("percent"));
    let delta = args.get_f64("delta");
    let app = args.get_str("app").or_else(|| args.get_str("target")).unwrap_or("").trim();
    if !app.is_empty() {
        let mut a = args.clone();
        a.set("app", app.into());
        a.set("action", action.into());
        if let Some(l) = level { a.set("level", l.into()); }
        return cmd_audio_app_volume(&a);
    }
    if args.get_bool("dryRun") == Some(true) {
        return Val::obj([("ok", true.into()), ("dryRun", true.into()), ("backend", (if lp().is_some() { "pipewire_libpulse_native" } else { "pipewire_wpctl" }).into()), ("action", action.into()), ("level", level.map(Val::Num).unwrap_or(Val::Null)), ("delta", delta.map(Val::Num).unwrap_or(Val::Null))]);
    }
    if let Ok(mut st) = pulse_lock().lock() {
        let devs = list_devices_locked(&mut st, "render");
        if devs.get_bool("ok") == Some(true) {
            if let Some(Val::Arr(eps)) = devs.get("endpoints") {
                if let Some(sink) = eps.iter().find(|s| s.get_bool("default") == Some(true)).or_else(|| eps.first()) {
                    let sname = sink.get_str("nodeName").unwrap_or("");
                    let cname = CString::new(sname).unwrap_or_default();
                    let cur_pct = sink.get_i64("volumePercent").unwrap_or(0);
                    let cur_muted = sink.get_bool("muted").unwrap_or(false);
                    let ch = sink.get_i64("channels").unwrap_or(2) as u8;
                    if action == "get" {
                        return Val::obj([("ok", true.into()), ("backend", "pipewire_libpulse_native".into()), ("sink", sink.get_str("name").unwrap_or("").into()), ("volumePercent", cur_pct.into()), ("muted", cur_muted.into())]);
                    }
                    if matches!(action.as_str(), "mute" | "unmute" | "toggle_mute") {
                        let nm = if action == "mute" { 1 } else if action == "unmute" { 0 } else { (!cur_muted) as i32 };
                        let ok = if let Some((f, ml, ctx)) = ensure_connected(&mut st) {
                            let mut okc = OkCtx { ml, ok: false };
                            run_op(f, ml, || (f.set_sink_mute_by_name)(ctx, cname.as_ptr(), nm, on_ok as *const c_void, &mut okc as *mut OkCtx as *mut c_void)) && okc.ok
                        } else { false };
                        return Val::obj([("ok", ok.into()), ("backend", "pipewire_libpulse_native".into()), ("action", action.into()), ("muted", (nm != 0).into())]);
                    }
                    let tgt = if action == "set" { level }
                    else if action == "volume_delta" { delta.or(level).map(|d| (cur_pct as f64 + d).clamp(0.0, 100.0)) }
                    else if action == "volume_up" { Some((cur_pct as f64 + delta.map(f64::abs).unwrap_or(5.0)).min(100.0)) }
                    else if action == "volume_down" { Some((cur_pct as f64 - delta.map(f64::abs).unwrap_or(5.0)).max(0.0)) }
                    else { None };
                    if let Some(pct_f) = tgt {
                        let pct = pct_f.round().clamp(0.0, 100.0) as i64;
                        let cv = make_cvol(ch, pct as f64);
                        let ok = if let Some((f, ml, ctx)) = ensure_connected(&mut st) {
                            let mut okc = OkCtx { ml, ok: false };
                            run_op(f, ml, || (f.set_sink_volume_by_name)(ctx, cname.as_ptr(), &cv, on_ok as *const c_void, &mut okc as *mut OkCtx as *mut c_void)) && okc.ok
                        } else { false };
                        return Val::obj([("ok", ok.into()), ("backend", "pipewire_libpulse_native".into()), ("action", action.into()), ("volumePercent", pct.into())]);
                    }
                    return Val::obj([("ok", false.into()), ("error", format!("Unsupported audio_volume action: {action}").into())]);
                }
            }
        }
    }
    if which("wpctl").is_none() {
        return Val::obj([("ok", false.into()), ("error", "PipeWire-Pulse library and wpctl are unavailable.".into())]);
    }
    let sink = "@DEFAULT_AUDIO_SINK@";
    match action.as_str() {
        "get" => {
            let (rc, out, err) = run_cmd("wpctl", &["get-volume", sink], None, 3000);
            if rc != 0 { return Val::obj([("ok", false.into()), ("error", err.into())]); }
            let pct = out.split("Volume:").nth(1).and_then(|s| s.split_whitespace().next()).and_then(|n| n.parse::<f64>().ok()).map(|v| (v * 100.0).round() as i64);
            Val::obj([("ok", true.into()), ("backend", "pipewire_wpctl".into()), ("volumePercent", pct.map(Val::from).unwrap_or(Val::Null)), ("muted", out.contains("MUTED").into()), ("raw", out.into())])
        }
        "set" if level.is_some() => {
            let pct = level.unwrap().round().clamp(0.0, 100.0) as i64;
            let arg = format!("{pct}%");
            let (rc, _, err) = run_cmd("wpctl", &["set-volume", sink, &arg], None, 3000);
            Val::obj([("ok", (rc == 0).into()), ("backend", "pipewire_wpctl".into()), ("volumePercent", pct.into()), ("error", err.into())])
        }
        "volume_up" => {
            let (rc, _, _) = run_cmd("wpctl", &["set-volume", "-l", "1.0", sink, "5%+"], None, 3000);
            Val::obj([("ok", (rc == 0).into()), ("backend", "pipewire_wpctl".into()), ("action", action.into())])
        }
        "volume_down" => {
            let (rc, _, _) = run_cmd("wpctl", &["set-volume", sink, "5%-"], None, 3000);
            Val::obj([("ok", (rc == 0).into()), ("backend", "pipewire_wpctl".into()), ("action", action.into())])
        }
        "mute" | "unmute" | "toggle_mute" => {
            let v = if action == "mute" { "1" } else if action == "unmute" { "0" } else { "toggle" };
            let (rc, _, _) = run_cmd("wpctl", &["set-mute", sink, v], None, 3000);
            Val::obj([("ok", (rc == 0).into()), ("backend", "pipewire_wpctl".into()), ("action", action.into())])
        }
        _ => Val::obj([("ok", false.into()), ("error", format!("Unsupported audio_volume action: {action}").into())]),
    }
}

pub fn duck_stream_selection(streams: &[Val], duck_pct: i64, target: &str) -> Vec<(u32, i64, i64, u8, String)> {
    let candidates = if target.is_empty() { streams.to_vec() } else { match_streams(streams, target) };
    let mut picked = Vec::new();
    for s in candidates {
        let is_tts = s.get_bool("isSelfTts").unwrap_or(false);
        let muted = s.get_bool("muted").unwrap_or(false);
        let writable = s.get_bool("writable").unwrap_or(false);
        let corked = s.get_bool("corked").unwrap_or(false);
        if (target.is_empty() && (is_tts || corked)) || muted || !writable {
            continue;
        }
        let cur_pct = s.get_i64("volumePercent").unwrap_or(0);
        if cur_pct <= duck_pct { continue; }
        picked.push((
            s.get_i64("index").unwrap_or(0) as u32,
            cur_pct,
            duck_pct,
            s.get_i64("channels").unwrap_or(2) as u8,
            s.get_str("appName").unwrap_or("").to_string(),
        ));
    }
    picked
}

pub fn cmd_audio_duck(args: &Val) -> Val {
    let mode = args.get_str("action").or_else(|| args.get_str("mode")).unwrap_or("duck").trim().to_ascii_lowercase();
    let target = args.get_str("app").or_else(|| args.get_str("target")).unwrap_or("").trim().to_string();
    let Ok(mut st) = pulse_lock().lock() else { return Val::obj([("ok", false.into())]); };
    if matches!(mode.as_str(), "unduck" | "restore" | "release") {
        if st.ducked.is_empty() {
            return Val::obj([("ok", true.into()), ("backend", "pipewire_libpulse_native".into()), ("restoredCount", 0.into()), ("restored", Val::Arr(vec![]))]);
        }
        let listed = list_streams_locked(&mut st);
        let live_ids: Vec<i64> = match listed.get("streams") {
            Some(Val::Arr(a)) => a.iter().filter_map(|s| s.get_i64("index")).collect(),
            _ => vec![],
        };
        let needle = target.to_ascii_lowercase();
        let keys: Vec<u32> = st.ducked.keys().copied().collect();
        let mut restored = Vec::new();
        for idx in keys {
            let match_app = st.ducked.get(&idx).map(|d| needle.is_empty() || d.app_name.to_ascii_lowercase().contains(&needle)).unwrap_or(false);
            if !match_app { continue; }
            let Some(orig) = st.ducked.remove(&idx) else { continue };
            if !live_ids.contains(&(idx as i64)) { continue; }
            let cv = make_cvol(orig.channels, orig.vol_pct as f64);
            let ok = if let Some((f, ml, ctx)) = ensure_connected(&mut st) {
                let mut okc = OkCtx { ml, ok: false };
                run_op(f, ml, || (f.set_sink_input_volume)(ctx, idx, &cv, on_ok as *const c_void, &mut okc as *mut OkCtx as *mut c_void)) && okc.ok
            } else { false };
            restored.push(Val::obj([("index", (idx as i64).into()), ("appName", orig.app_name.into()), ("restoredPercent", orig.vol_pct.into()), ("ok", ok.into())]));
        }
        return Val::obj([("ok", true.into()), ("backend", "pipewire_libpulse_native".into()), ("restoredCount", (restored.len() as i64).into()), ("restored", Val::Arr(restored))]);
    }
    let duck_pct = args.get_i64("percent").unwrap_or(20).clamp(5, 60);
    let listed = list_streams_locked(&mut st);
    if listed.get_bool("ok") != Some(true) { return listed; }
    let streams = match listed.get("streams") { Some(Val::Arr(a)) => a.as_slice(), _ => &[] };
    let picked = duck_stream_selection(streams, duck_pct, &target);
    let mut ducked = Vec::new();
    for (idx, cur_pct, to_pct, ch, app_name) in picked {
        st.ducked.entry(idx).or_insert_with(|| DuckOrig { vol_pct: cur_pct, channels: ch, app_name: app_name.clone() });
        let cv = make_cvol(ch, to_pct as f64);
        let ok = if let Some((f, ml, ctx)) = ensure_connected(&mut st) {
            let mut okc = OkCtx { ml, ok: false };
            run_op(f, ml, || (f.set_sink_input_volume)(ctx, idx, &cv, on_ok as *const c_void, &mut okc as *mut OkCtx as *mut c_void)) && okc.ok
        } else { false };
        if ok {
            ducked.push(Val::obj([("index", (idx as i64).into()), ("appName", app_name.into()), ("fromPercent", cur_pct.into()), ("toPercent", to_pct.into())]));
        }
    }
    Val::obj([("ok", true.into()), ("backend", "pipewire_libpulse_native".into()), ("duckedCount", (ducked.len() as i64).into()), ("ducked", Val::Arr(ducked))])
}

pub fn cmd_volume_key(args: &Val) -> Val {
    let key = args.get_str("key").unwrap_or("").trim().to_ascii_lowercase();
    if args.get_bool("dryRun") == Some(true) {
        return Val::obj([("ok", true.into()), ("dryRun", true.into()), ("backend", "pipewire_libpulse_native".into()), ("key", key.into())]);
    }
    if matches!(key.as_str(), "volume_up" | "volume_down" | "mute") {
        return cmd_audio_volume(&Val::obj([("action", key.into()), ("dryRun", false.into())]));
    }
    let map_cmd = match key.as_str() {
        "media_play" => Some("play_pause"),
        "media_next" => Some("next"),
        "media_prev" => Some("previous"),
        "media_stop" => Some("stop"),
        _ => None,
    };
    if let Some(mc) = map_cmd {
        let mut mr = crate::gio_dbus::cmd_mpris(&Val::obj([("action", mc.into()), ("player", args.get_str("player").unwrap_or("").into())]));
        if mr.get_bool("ok") == Some(true) {
            mr.set("key", key.into());
            return mr;
        }
        if which("playerctl").is_some() {
            let p_cmd = if mc == "play_pause" { "play-pause" } else { mc };
            let (rc, _, err) = run_cmd("playerctl", &[p_cmd], None, 3000);
            let mut out = Val::obj([("ok", (rc == 0).into()), ("backend", "mpris_playerctl".into()), ("key", key.into())]);
            if rc != 0 { out.set("error", err.into()); }
            return out;
        }
    }
    Val::obj([("ok", false.into()), ("error", format!("Unsupported or unavailable media/volume key '{key}'.").into())])
}

pub fn cmd_mic_capture(args: &Val) -> Val {
    let dur_ms = args.get_i64("durationMs").unwrap_or(400).clamp(50, 5000);
    let save_wav = args.get_bool("saveWav").unwrap_or(false);
    if args.get_bool("dryRun") == Some(true) {
        return Val::obj([("ok", true.into()), ("dryRun", true.into()), ("backend", "pipewire_pw_record".into()), ("durationMs", dur_ms.into())]);
    }
    let rec = if which("pw-record").is_some() { "pw-record" } else if which("arecord").is_some() { "arecord" } else {
        return Val::obj([("ok", false.into()), ("error", "Neither pw-record nor arecord is available.".into())]);
    };
    let cap_dir = data_root().join("captures");
    let _ = fs::create_dir_all(&cap_dir);
    let wav_path = cap_dir.join(format!("ultron-mic-{}-{}.wav", std::process::id(), now_ms()));
    let wav_s = wav_path.to_string_lossy().into_owned();
    let dur_s = (dur_ms as f64 / 1000.0).max(0.1);
    if rec == "pw-record" {
        let ts = format!("{dur_s:.2}s");
        let _ = run_cmd("timeout", &[&ts, rec, "--rate=16000", "--channels=1", &wav_s], None, dur_ms as u64 + 3000);
    } else {
        let secs = dur_s.round().max(1.0).to_string();
        let _ = run_cmd(rec, &["-q", "-f", "S16_LE", "-r", "16000", "-c", "1", "-d", &secs, &wav_s], None, dur_ms as u64 + 3000);
    }
    let bytes = fs::read(&wav_path).ok();
    if !save_wav { let _ = fs::remove_file(&wav_path); }
    let Some(data) = bytes.filter(|b| b.len() >= 64) else {
        return Val::obj([("ok", false.into()), ("error", "Microphone capture produced no audio data.".into())]);
    };
    let rate = u32::from_le_bytes(data[24..28].try_into().unwrap_or([0; 4])).max(8000);
    let mut pcm_start = 44usize;
    let mut pos = 12usize;
    while pos + 8 <= data.len() {
        let sz = u32::from_le_bytes(data[pos + 4..pos + 8].try_into().unwrap_or([0; 4])) as usize;
        if &data[pos..pos + 4] == b"data" { pcm_start = pos + 8; break; }
        pos = pos.saturating_add(8 + sz + (sz & 1));
    }
    let pcm = &data[pcm_start.min(data.len())..];
    let count = pcm.len() / 2;
    if count == 0 {
        return Val::obj([("ok", false.into()), ("error", "Captured 0 audio samples.".into())]);
    }
    let mut peak = 0.0f64;
    let mut sq = 0.0f64;
    for chunk in pcm[..count * 2].chunks_exact(2) {
        let s = i16::from_le_bytes([chunk[0], chunk[1]]) as f64 / 32768.0;
        peak = peak.max(s.abs());
        sq += s * s;
    }
    let rms = (sq / count as f64).sqrt();
    let dbfs = (20.0 * rms.max(1e-6).log10() * 100.0).round() / 100.0;
    let mut out = Val::obj([
        ("ok", true.into()),
        ("backend", rec.into()),
        ("sampleRate", (rate as i64).into()),
        ("samples", (count as i64).into()),
        ("rms", ((rms * 100000.0).round() / 100000.0).into()),
        ("peak", ((peak * 100000.0).round() / 100000.0).into()),
        ("dbfs", dbfs.into()),
        ("rawAudioStored", save_wav.into()),
    ]);
    if save_wav { out.set("wavPath", wav_s.into()); }
    out
}

pub fn recent_audio_events_stub() -> VecDeque<Val> { VecDeque::new() }

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn duck_skips_self_tts_and_picks_chrome() {
        let streams = vec![
            Val::obj([("index", 10.into()), ("appName", "speech-dispatcher-espeak-ng".into()), ("volumePercent", 100.into()), ("muted", false.into()), ("corked", false.into()), ("channels", 2.into()), ("writable", true.into()), ("isSelfTts", true.into())]),
            Val::obj([("index", 20.into()), ("appName", "Google Chrome".into()), ("volumePercent", 80.into()), ("muted", false.into()), ("corked", false.into()), ("channels", 2.into()), ("writable", true.into()), ("isSelfTts", false.into())]),
        ];
        let res = duck_stream_selection(&streams, 20, "");
        assert_eq!(res.len(), 1);
        assert_eq!(res[0].0, 20);
        assert_eq!(res[0].1, 80);
        assert_eq!(res[0].2, 20);
    }
}

"""Direct PipeWire / pipewire-pulse C-library (libpulse.so.0) audio controller.

Provides <2ms zero-spawn access to sinks, sources, per-app playback streams,
per-app volume/mute control, and smart voice ducking/unducking with stream
subscription callbacks. Falls back gracefully if libpulse is unavailable.
"""
from __future__ import annotations

import ctypes
import os
import threading
import time
from typing import Any, Callable

_RUST_AUDIO_LIB: Any = None
_RUST_AUDIO_LOADED = False


def _load_rust_pulse_math() -> Any:
    global _RUST_AUDIO_LIB, _RUST_AUDIO_LOADED
    if _RUST_AUDIO_LOADED:
        return _RUST_AUDIO_LIB
    _RUST_AUDIO_LOADED = True
    so_path = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "native-fast", "libultron_fast.so")
    if os.path.isfile(so_path):
        try:
            lib = ctypes.CDLL(so_path)
            lib.ultron_pa_cvolume_percent.argtypes = [ctypes.c_uint8, ctypes.POINTER(ctypes.c_uint32)]
            lib.ultron_pa_cvolume_percent.restype = ctypes.c_int
            lib.ultron_pa_cvolume_raw.argtypes = [ctypes.c_double]
            lib.ultron_pa_cvolume_raw.restype = ctypes.c_uint32
            _RUST_AUDIO_LIB = lib
        except Exception:
            _RUST_AUDIO_LIB = None
    return _RUST_AUDIO_LIB

PA_CONTEXT_READY = 4
PA_CONTEXT_FAILED = 5
PA_CONTEXT_TERMINATED = 6
PA_OPERATION_RUNNING = 0
PA_SUBSCRIPTION_MASK_SINK = 0x0001
PA_SUBSCRIPTION_MASK_SOURCE = 0x0002
PA_SUBSCRIPTION_MASK_SINK_INPUT = 0x0004
PA_SUBSCRIPTION_EVENT_FACILITY_MASK = 0x000F
PA_SUBSCRIPTION_EVENT_TYPE_MASK = 0x0030
PA_SUBSCRIPTION_EVENT_NEW = 0x0000
PA_SUBSCRIPTION_EVENT_CHANGE = 0x0010
PA_SUBSCRIPTION_EVENT_REMOVE = 0x0020

SELF_TTS_MARKERS = (
    "speech-dispatcher",
    "sd_dummy",
    "sd_espeak",
    "espeak-ng",
    "spd-say",
    "ultron",
    "piper",
    "pw-play",
    "pw-cat",
    "antigravity",
)


class _PaSampleSpec(ctypes.Structure):
    _fields_ = [("format", ctypes.c_int), ("rate", ctypes.c_uint32), ("channels", ctypes.c_uint8)]


class _PaChannelMap(ctypes.Structure):
    _fields_ = [("channels", ctypes.c_uint8), ("map", ctypes.c_int * 32)]


class _PaCvolume(ctypes.Structure):
    _fields_ = [("channels", ctypes.c_uint8), ("values", ctypes.c_uint32 * 32)]


class _PaServerInfo(ctypes.Structure):
    _fields_ = [
        ("user_name", ctypes.c_char_p),
        ("host_name", ctypes.c_char_p),
        ("server_version", ctypes.c_char_p),
        ("server_name", ctypes.c_char_p),
        ("sample_spec", _PaSampleSpec),
        ("default_sink_name", ctypes.c_char_p),
        ("default_source_name", ctypes.c_char_p),
        ("cookie", ctypes.c_uint32),
        ("channel_map", _PaChannelMap),
    ]


class _PaSinkInfo(ctypes.Structure):
    _fields_ = [
        ("name", ctypes.c_char_p),
        ("index", ctypes.c_uint32),
        ("description", ctypes.c_char_p),
        ("sample_spec", _PaSampleSpec),
        ("channel_map", _PaChannelMap),
        ("owner_module", ctypes.c_uint32),
        ("volume", _PaCvolume),
        ("mute", ctypes.c_int),
        ("monitor_source", ctypes.c_uint32),
        ("monitor_source_name", ctypes.c_char_p),
        ("latency", ctypes.c_uint64),
        ("driver", ctypes.c_char_p),
        ("flags", ctypes.c_int),
        ("proplist", ctypes.c_void_p),
        ("configured_latency", ctypes.c_uint64),
        ("base_volume", ctypes.c_uint32),
        ("state", ctypes.c_int),
    ]


class _PaSourceInfo(ctypes.Structure):
    _fields_ = [
        ("name", ctypes.c_char_p),
        ("index", ctypes.c_uint32),
        ("description", ctypes.c_char_p),
        ("sample_spec", _PaSampleSpec),
        ("channel_map", _PaChannelMap),
        ("owner_module", ctypes.c_uint32),
        ("volume", _PaCvolume),
        ("mute", ctypes.c_int),
        ("monitor_of_sink", ctypes.c_uint32),
        ("monitor_of_sink_name", ctypes.c_char_p),
        ("driver", ctypes.c_char_p),
        ("flags", ctypes.c_int),
        ("proplist", ctypes.c_void_p),
        ("configured_latency", ctypes.c_uint64),
        ("base_volume", ctypes.c_uint32),
        ("state", ctypes.c_int),
    ]


class _PaSinkInputInfo(ctypes.Structure):
    _fields_ = [
        ("index", ctypes.c_uint32),
        ("name", ctypes.c_char_p),
        ("owner_module", ctypes.c_uint32),
        ("client", ctypes.c_uint32),
        ("sink", ctypes.c_uint32),
        ("sample_spec", _PaSampleSpec),
        ("channel_map", _PaChannelMap),
        ("volume", _PaCvolume),
        ("buffer_usec", ctypes.c_uint64),
        ("sink_usec", ctypes.c_uint64),
        ("resample_method", ctypes.c_char_p),
        ("driver", ctypes.c_char_p),
        ("mute", ctypes.c_int),
        ("proplist", ctypes.c_void_p),
        ("corked", ctypes.c_int),
        ("has_volume", ctypes.c_int),
        ("volume_writable", ctypes.c_int),
    ]


def _cvolume_percent(vol: _PaCvolume) -> int:
    rust = _load_rust_pulse_math()
    return int(rust.ultron_pa_cvolume_percent(int(vol.channels or 1), vol.values))


def _make_cvolume(channels: int, percent: float) -> _PaCvolume:
    ch = max(1, min(32, int(channels or 2)))
    rust = _load_rust_pulse_math()
    raw = int(rust.ultron_pa_cvolume_raw(float(percent)))
    cv = _PaCvolume()
    cv.channels = ch
    for i in range(ch):
        cv.values[i] = raw
    return cv


def _decode_prop(lp: Any, proplist: Any, key: bytes) -> str:
    if not proplist:
        return ""
    val = lp.pa_proplist_gets(proplist, key)
    if not val:
        return ""
    return val.decode("utf-8", errors="replace").strip()


class PipeWirePulseClient:
    """Thread-safe persistent libpulse client connected to PipeWire-Pulse."""

    def __init__(self, on_event: Callable[[str, dict[str, Any]], None] | None = None) -> None:
        self._on_event = on_event
        self._lock = threading.RLock()
        self._lp: Any = None
        self._ml: Any = None
        self._ctx: Any = None
        self._ready = False
        self._callbacks: list[Any] = []
        self._ducked_originals: dict[int, dict[str, Any]] = {}
        self._last_error = ""

    @property
    def available(self) -> bool:
        return self._ensure_connected()

    def _load_lib(self) -> Any:
        if self._lp is not None:
            return self._lp
        lp = ctypes.CDLL("libpulse.so.0")
        lp.pa_threaded_mainloop_new.restype = ctypes.c_void_p
        lp.pa_threaded_mainloop_get_api.restype = ctypes.c_void_p
        lp.pa_threaded_mainloop_get_api.argtypes = [ctypes.c_void_p]
        lp.pa_threaded_mainloop_start.argtypes = [ctypes.c_void_p]
        lp.pa_threaded_mainloop_stop.argtypes = [ctypes.c_void_p]
        lp.pa_threaded_mainloop_free.argtypes = [ctypes.c_void_p]
        lp.pa_threaded_mainloop_lock.argtypes = [ctypes.c_void_p]
        lp.pa_threaded_mainloop_unlock.argtypes = [ctypes.c_void_p]
        lp.pa_threaded_mainloop_wait.argtypes = [ctypes.c_void_p]
        lp.pa_threaded_mainloop_signal.argtypes = [ctypes.c_void_p, ctypes.c_int]

        lp.pa_context_new.restype = ctypes.c_void_p
        lp.pa_context_new.argtypes = [ctypes.c_void_p, ctypes.c_char_p]
        lp.pa_context_connect.argtypes = [ctypes.c_void_p, ctypes.c_char_p, ctypes.c_int, ctypes.c_void_p]
        lp.pa_context_disconnect.argtypes = [ctypes.c_void_p]
        lp.pa_context_unref.argtypes = [ctypes.c_void_p]
        lp.pa_context_get_state.argtypes = [ctypes.c_void_p]
        lp.pa_operation_get_state.argtypes = [ctypes.c_void_p]
        lp.pa_operation_unref.argtypes = [ctypes.c_void_p]
        lp.pa_proplist_gets.restype = ctypes.c_char_p
        lp.pa_proplist_gets.argtypes = [ctypes.c_void_p, ctypes.c_char_p]

        self._STATE_CB = ctypes.CFUNCTYPE(None, ctypes.c_void_p, ctypes.c_void_p)
        self._SUB_CB = ctypes.CFUNCTYPE(None, ctypes.c_void_p, ctypes.c_int, ctypes.c_uint32, ctypes.c_void_p)
        self._SRV_CB = ctypes.CFUNCTYPE(None, ctypes.c_void_p, ctypes.POINTER(_PaServerInfo), ctypes.c_void_p)
        self._SINK_CB = ctypes.CFUNCTYPE(None, ctypes.c_void_p, ctypes.POINTER(_PaSinkInfo), ctypes.c_int, ctypes.c_void_p)
        self._SRC_CB = ctypes.CFUNCTYPE(None, ctypes.c_void_p, ctypes.POINTER(_PaSourceInfo), ctypes.c_int, ctypes.c_void_p)
        self._SI_CB = ctypes.CFUNCTYPE(None, ctypes.c_void_p, ctypes.POINTER(_PaSinkInputInfo), ctypes.c_int, ctypes.c_void_p)
        self._OK_CB = ctypes.CFUNCTYPE(None, ctypes.c_void_p, ctypes.c_int, ctypes.c_void_p)

        lp.pa_context_set_state_callback.argtypes = [ctypes.c_void_p, self._STATE_CB, ctypes.c_void_p]
        lp.pa_context_set_subscribe_callback.argtypes = [ctypes.c_void_p, self._SUB_CB, ctypes.c_void_p]
        lp.pa_context_subscribe.restype = ctypes.c_void_p
        lp.pa_context_subscribe.argtypes = [ctypes.c_void_p, ctypes.c_int, self._OK_CB, ctypes.c_void_p]
        lp.pa_context_get_server_info.restype = ctypes.c_void_p
        lp.pa_context_get_server_info.argtypes = [ctypes.c_void_p, self._SRV_CB, ctypes.c_void_p]
        lp.pa_context_get_sink_info_list.restype = ctypes.c_void_p
        lp.pa_context_get_sink_info_list.argtypes = [ctypes.c_void_p, self._SINK_CB, ctypes.c_void_p]
        lp.pa_context_get_source_info_list.restype = ctypes.c_void_p
        lp.pa_context_get_source_info_list.argtypes = [ctypes.c_void_p, self._SRC_CB, ctypes.c_void_p]
        lp.pa_context_get_sink_input_info_list.restype = ctypes.c_void_p
        lp.pa_context_get_sink_input_info_list.argtypes = [ctypes.c_void_p, self._SI_CB, ctypes.c_void_p]
        lp.pa_context_set_sink_volume_by_name.restype = ctypes.c_void_p
        lp.pa_context_set_sink_volume_by_name.argtypes = [ctypes.c_void_p, ctypes.c_char_p, ctypes.POINTER(_PaCvolume), self._OK_CB, ctypes.c_void_p]
        lp.pa_context_set_sink_mute_by_name.restype = ctypes.c_void_p
        lp.pa_context_set_sink_mute_by_name.argtypes = [ctypes.c_void_p, ctypes.c_char_p, ctypes.c_int, self._OK_CB, ctypes.c_void_p]
        lp.pa_context_set_sink_input_volume.restype = ctypes.c_void_p
        lp.pa_context_set_sink_input_volume.argtypes = [ctypes.c_void_p, ctypes.c_uint32, ctypes.POINTER(_PaCvolume), self._OK_CB, ctypes.c_void_p]
        lp.pa_context_set_sink_input_mute.restype = ctypes.c_void_p
        lp.pa_context_set_sink_input_mute.argtypes = [ctypes.c_void_p, ctypes.c_uint32, ctypes.c_int, self._OK_CB, ctypes.c_void_p]
        self._lp = lp
        return lp

    def _reset_locked(self) -> None:
        lp = self._lp
        self._ready = False
        if lp is None:
            return
        if self._ml:
            try:
                lp.pa_threaded_mainloop_stop(self._ml)
            except Exception:
                pass
        if self._ctx:
            try:
                lp.pa_context_disconnect(self._ctx)
                lp.pa_context_unref(self._ctx)
            except Exception:
                pass
            self._ctx = None
        if self._ml:
            try:
                lp.pa_threaded_mainloop_free(self._ml)
            except Exception:
                pass
            self._ml = None
        self._callbacks.clear()

    def close(self) -> None:
        with self._lock:
            self._reset_locked()

    def _ensure_connected(self) -> bool:
        with self._lock:
            if self._ready and self._ctx and self._lp:
                if self._lp.pa_context_get_state(self._ctx) == PA_CONTEXT_READY:
                    return True
                self._reset_locked()
            try:
                lp = self._load_lib()
                ml = lp.pa_threaded_mainloop_new()
                api = lp.pa_threaded_mainloop_get_api(ml)
                ctx = lp.pa_context_new(api, b"ultron-tier1-audio")
                if not ml or not ctx:
                    self._last_error = "Failed to allocate PulseAudio context."
                    return False

                def on_state(_c: Any, _u: Any) -> None:
                    st = lp.pa_context_get_state(ctx)
                    if st in (PA_CONTEXT_FAILED, PA_CONTEXT_TERMINATED):
                        self._ready = False
                    lp.pa_threaded_mainloop_signal(ml, 0)

                def on_sub(_c: Any, ev: int, idx: int, _u: Any) -> None:
                    if not self._on_event:
                        return
                    fac = ev & PA_SUBSCRIPTION_EVENT_FACILITY_MASK
                    typ = ev & PA_SUBSCRIPTION_EVENT_TYPE_MASK
                    kind = "new" if typ == PA_SUBSCRIPTION_EVENT_NEW else ("remove" if typ == PA_SUBSCRIPTION_EVENT_REMOVE else "change")
                    facility = "sink_input" if fac == 2 else ("sink" if fac == 0 else "source")
                    try:
                        self._on_event("OS_AUDIO_EVENT", {"facility": facility, "change": kind, "index": int(idx)})
                    except Exception:
                        pass

                state_cb = self._STATE_CB(on_state)
                sub_cb = self._SUB_CB(on_sub)
                self._callbacks = [state_cb, sub_cb]
                lp.pa_context_set_state_callback(ctx, state_cb, None)
                lp.pa_context_set_subscribe_callback(ctx, sub_cb, None)

                lp.pa_threaded_mainloop_lock(ml)
                try:
                    if lp.pa_threaded_mainloop_start(ml) < 0:
                        self._last_error = "Failed to start PulseAudio mainloop."
                        return False
                    if lp.pa_context_connect(ctx, None, 0, None) < 0:
                        self._last_error = "Failed to connect to PipeWire-Pulse daemon."
                        return False
                    deadline = time.monotonic() + 2.0
                    while time.monotonic() < deadline:
                        st = lp.pa_context_get_state(ctx)
                        if st == PA_CONTEXT_READY:
                            self._ready = True
                            break
                        if st in (PA_CONTEXT_FAILED, PA_CONTEXT_TERMINATED):
                            self._last_error = f"PulseAudio context failed (state={st})."
                            break
                        lp.pa_threaded_mainloop_wait(ml)
                finally:
                    lp.pa_threaded_mainloop_unlock(ml)

                self._ml = ml
                self._ctx = ctx
                if not self._ready:
                    self._reset_locked()
                    return False

                if self._on_event is not None:
                    self._wait_op(lambda ok_cb: lp.pa_context_subscribe(
                        ctx,
                        PA_SUBSCRIPTION_MASK_SINK | PA_SUBSCRIPTION_MASK_SOURCE | PA_SUBSCRIPTION_MASK_SINK_INPUT,
                        ok_cb,
                        None,
                    ))
                return True
            except Exception as exc:
                self._last_error = str(exc)
                self._reset_locked()
                return False

    def _run_operation(self, starter: Callable[[], Any], timeout_s: float = 2.0) -> bool:
        lp, ml = self._lp, self._ml
        op = None
        lp.pa_threaded_mainloop_lock(ml)
        try:
            op = starter()
            if not op:
                return False
            deadline = time.monotonic() + timeout_s
            while lp.pa_operation_get_state(op) == PA_OPERATION_RUNNING:
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    return False
                lp.pa_threaded_mainloop_wait(ml)
            return True
        finally:
            if op:
                lp.pa_operation_unref(op)
            lp.pa_threaded_mainloop_unlock(ml)

    def _wait_op(self, starter: Callable[[Any], Any], timeout_s: float = 2.0) -> bool:
        lp, ml = self._lp, self._ml
        ok_flag = [False]

        def on_ok(_c: Any, success: int, _u: Any) -> None:
            ok_flag[0] = bool(success)
            lp.pa_threaded_mainloop_signal(ml, 0)

        cb = self._OK_CB(on_ok)
        return self._run_operation(lambda: starter(cb), timeout_s) and ok_flag[0]

    def _server_info(self) -> dict[str, str]:
        if not self._ensure_connected():
            return {}
        lp, ml, ctx = self._lp, self._ml, self._ctx
        res: dict[str, str] = {}

        def on_srv(_c: Any, info: Any, _u: Any) -> None:
            if info:
                s = info.contents
                res["serverName"] = (s.server_name or b"").decode("utf-8", errors="replace")
                res["defaultSink"] = (s.default_sink_name or b"").decode("utf-8", errors="replace")
                res["defaultSource"] = (s.default_source_name or b"").decode("utf-8", errors="replace")
            lp.pa_threaded_mainloop_signal(ml, 0)

        cb = self._SRV_CB(on_srv)
        self._run_operation(lambda: lp.pa_context_get_server_info(ctx, cb, None))
        return res

    def list_devices(self, flow: str = "all") -> dict[str, Any]:
        with self._lock:
            if not self._ensure_connected():
                return {"ok": False, "error": self._last_error or "PipeWire-Pulse unavailable."}
            srv = self._server_info()
            lp, ml, ctx = self._lp, self._ml, self._ctx
            endpoints: list[dict[str, Any]] = []

            if flow in ("all", "render"):
                def on_sink(_c: Any, info: Any, eol: int, _u: Any) -> None:
                    if eol:
                        lp.pa_threaded_mainloop_signal(ml, 0)
                        return
                    s = info.contents
                    name = (s.name or b"").decode("utf-8", errors="replace")
                    desc = (s.description or b"").decode("utf-8", errors="replace") or name
                    endpoints.append({
                        "id": int(s.index),
                        "nodeName": name,
                        "name": desc,
                        "flow": "render",
                        "default": name == srv.get("defaultSink"),
                        "volume": round(_cvolume_percent(s.volume) / 100.0, 2),
                        "volumePercent": _cvolume_percent(s.volume),
                        "muted": bool(s.mute),
                        "channels": int(s.volume.channels or 2),
                        "state": "Active",
                    })
                cb1 = self._SINK_CB(on_sink)
                self._run_operation(lambda: lp.pa_context_get_sink_info_list(ctx, cb1, None))

            if flow in ("all", "capture"):
                def on_src(_c: Any, info: Any, eol: int, _u: Any) -> None:
                    if eol:
                        lp.pa_threaded_mainloop_signal(ml, 0)
                        return
                    s = info.contents
                    if s.monitor_of_sink != 0xFFFFFFFF:
                        return
                    name = (s.name or b"").decode("utf-8", errors="replace")
                    desc = (s.description or b"").decode("utf-8", errors="replace") or name
                    endpoints.append({
                        "id": int(s.index),
                        "nodeName": name,
                        "name": desc,
                        "flow": "capture",
                        "default": name == srv.get("defaultSource"),
                        "volume": round(_cvolume_percent(s.volume) / 100.0, 2),
                        "volumePercent": _cvolume_percent(s.volume),
                        "muted": bool(s.mute),
                        "channels": int(s.volume.channels or 1),
                        "state": "Active",
                    })
                cb2 = self._SRC_CB(on_src)
                self._run_operation(lambda: lp.pa_context_get_source_info_list(ctx, cb2, None))

            return {
                "ok": True,
                "backend": "pipewire_libpulse_native",
                "server": srv.get("serverName", ""),
                "count": len(endpoints),
                "endpoints": endpoints,
            }

    def default_sink_volume(self, action: str, level: float | None = None, delta: float | None = None) -> dict[str, Any]:
        with self._lock:
            devs = self.list_devices("render")
            if not devs.get("ok"):
                return devs
            sinks = devs.get("endpoints") or []
            sink = next((s for s in sinks if s.get("default")), sinks[0] if sinks else None)
            if not sink:
                return {"ok": False, "error": "No active audio output sink found."}
            sink_name = str(sink["nodeName"]).encode("utf-8")
            cur_pct = int(sink["volumePercent"])
            cur_muted = bool(sink["muted"])
            ch = int(sink.get("channels") or 2)

            if action == "get":
                return {
                    "ok": True,
                    "backend": "pipewire_libpulse_native",
                    "sink": sink["name"],
                    "volumePercent": cur_pct,
                    "muted": cur_muted,
                }
            if action in ("mute", "unmute", "toggle_mute"):
                new_mute = 1 if action == "mute" else (0 if action == "unmute" else (0 if cur_muted else 1))
                ok = self._wait_op(lambda cb: self._lp.pa_context_set_sink_mute_by_name(self._ctx, sink_name, new_mute, cb, None))
                return {"ok": ok, "backend": "pipewire_libpulse_native", "action": action, "muted": bool(new_mute)}
            if action in ("set", "volume_set") and level is not None:
                target_pct = max(0, min(100, int(round(float(level)))))
            elif action == "volume_delta" and (delta is not None or level is not None):
                step = float(delta if delta is not None else level)
                target_pct = max(0, min(100, int(round(cur_pct + step))))
            elif action == "volume_up":
                step = abs(float(delta)) if delta is not None else 5.0
                target_pct = min(100, int(round(cur_pct + step)))
            elif action == "volume_down":
                step = abs(float(delta)) if delta is not None else 5.0
                target_pct = max(0, int(round(cur_pct - step)))
            else:
                return {"ok": False, "error": f"Unsupported audio_volume action: {action}"}

            cv = _make_cvolume(ch, target_pct)
            ok = self._wait_op(lambda cb: self._lp.pa_context_set_sink_volume_by_name(self._ctx, sink_name, ctypes.byref(cv), cb, None))
            return {"ok": ok, "backend": "pipewire_libpulse_native", "action": action, "volumePercent": target_pct}

    def list_app_streams(self) -> dict[str, Any]:
        with self._lock:
            if not self._ensure_connected():
                return {"ok": False, "error": self._last_error or "PipeWire-Pulse unavailable."}
            lp, ml, ctx = self._lp, self._ml, self._ctx
            streams: list[dict[str, Any]] = []

            def on_si(_c: Any, info: Any, eol: int, _u: Any) -> None:
                if eol:
                    lp.pa_threaded_mainloop_signal(ml, 0)
                    return
                s = info.contents
                app_name = _decode_prop(lp, s.proplist, b"application.name") or (s.name or b"").decode("utf-8", errors="replace")
                binary = _decode_prop(lp, s.proplist, b"application.process.binary")
                pid_raw = _decode_prop(lp, s.proplist, b"application.process.id")
                media_name = _decode_prop(lp, s.proplist, b"media.name")
                hay = f"{app_name} {binary} {media_name}".lower()
                is_self_tts = any(m in hay for m in SELF_TTS_MARKERS)
                idx = int(s.index)
                streams.append({
                    "index": idx,
                    "pid": int(pid_raw) if pid_raw.isdigit() else 0,
                    "appName": app_name,
                    "binary": binary,
                    "mediaName": media_name,
                    "volumePercent": _cvolume_percent(s.volume),
                    "muted": bool(s.mute),
                    "corked": bool(s.corked),
                    "channels": int(s.volume.channels or 2),
                    "writable": bool(s.volume_writable),
                    "ducked": idx in self._ducked_originals,
                    "isSelfTts": is_self_tts,
                })

            cb = self._SI_CB(on_si)
            self._run_operation(lambda: lp.pa_context_get_sink_input_info_list(ctx, cb, None))

            return {"ok": True, "backend": "pipewire_libpulse_native", "count": len(streams), "streams": streams}

    def _match_streams(self, streams: list[dict[str, Any]], app_or_id: str | int) -> list[dict[str, Any]]:
        raw = str(app_or_id or "").strip()
        if not raw:
            return []
        if raw.isdigit():
            num = int(raw)
            by_idx = [s for s in streams if s["index"] == num]
            if by_idx:
                return by_idx
            return [s for s in streams if s["pid"] == num]
        needle = raw.lower()
        return [
            s for s in streams
            if needle in s["appName"].lower() or needle in s["binary"].lower() or needle in s["mediaName"].lower()
        ]

    def set_app_volume(
        self,
        target: str | int,
        *,
        action: str = "set",
        level: float | None = None,
        mute: bool | None = None,
    ) -> dict[str, Any]:
        with self._lock:
            listed = self.list_app_streams()
            if not listed.get("ok"):
                return listed
            matched = self._match_streams(listed["streams"], target)
            if not matched:
                return {"ok": False, "backend": "pipewire_libpulse_native", "error": f"No active audio stream matched '{target}'."}

            act = str(action or "set").lower()
            updated: list[dict[str, Any]] = []
            for st in matched:
                idx = int(st["index"])
                ch = int(st["channels"] or 2)
                if act in ("mute", "unmute", "toggle_mute") or mute is not None:
                    new_mute = (
                        (1 if mute else 0) if mute is not None
                        else (1 if act == "mute" else (0 if act == "unmute" else (0 if st["muted"] else 1)))
                    )
                    ok = self._wait_op(lambda cb, i=idx, m=new_mute: self._lp.pa_context_set_sink_input_mute(self._ctx, i, m, cb, None))
                    updated.append({"index": idx, "appName": st["appName"], "muted": bool(new_mute), "ok": ok})
                    if act in ("mute", "unmute", "toggle_mute") and level is None:
                        continue

                if level is not None or act in ("volume_up", "volume_down"):
                    if act == "volume_up":
                        pct = min(150, int(st["volumePercent"]) + (int(level) if level is not None else 10))
                    elif act == "volume_down":
                        pct = max(0, int(st["volumePercent"]) - (int(level) if level is not None else 10))
                    else:
                        pct = max(0, min(150, int(round(float(level if level is not None else st["volumePercent"])))))
                    cv = _make_cvolume(ch, pct)
                    ok = self._wait_op(lambda cb, i=idx, c=cv: self._lp.pa_context_set_sink_input_volume(self._ctx, i, ctypes.byref(c), cb, None))
                    self._ducked_originals.pop(idx, None)
                    updated.append({"index": idx, "appName": st["appName"], "volumePercent": pct, "ok": ok})

            return {
                "ok": bool(updated) and all(u.get("ok") for u in updated),
                "backend": "pipewire_libpulse_native",
                "target": str(target),
                "updatedCount": len(updated),
                "updated": updated,
            }

    def duck_streams(self, duck_percent: int = 20, target: str = "") -> dict[str, Any]:
        with self._lock:
            listed = self.list_app_streams()
            if not listed.get("ok"):
                return listed
            duck_pct = max(5, min(60, int(duck_percent)))
            candidates = self._match_streams(listed["streams"], target) if target else listed["streams"]
            ducked: list[dict[str, Any]] = []
            for st in candidates:
                if (not target and st["isSelfTts"]) or st["muted"] or not st["writable"]:
                    continue
                if not target and st["corked"]:
                    continue
                idx = int(st["index"])
                cur_pct = int(st["volumePercent"])
                if idx not in self._ducked_originals:
                    if cur_pct <= duck_pct:
                        continue
                    self._ducked_originals[idx] = {
                        "volumePercent": cur_pct,
                        "channels": int(st["channels"] or 2),
                        "appName": st["appName"],
                    }
                cv = _make_cvolume(int(st["channels"] or 2), duck_pct)
                ok = self._wait_op(lambda cb, i=idx, c=cv: self._lp.pa_context_set_sink_input_volume(self._ctx, i, ctypes.byref(c), cb, None))
                if ok:
                    ducked.append({"index": idx, "appName": st["appName"], "fromPercent": cur_pct, "toPercent": duck_pct})
            return {"ok": True, "backend": "pipewire_libpulse_native", "duckedCount": len(ducked), "ducked": ducked}

    def unduck_streams(self, target: str = "") -> dict[str, Any]:
        with self._lock:
            if not self._ducked_originals:
                return {"ok": True, "backend": "pipewire_libpulse_native", "restoredCount": 0, "restored": []}
            listed = self.list_app_streams()
            live_by_idx = {int(s["index"]): s for s in listed.get("streams", [])} if listed.get("ok") else {}
            needle = str(target or "").strip().lower()
            restored: list[dict[str, Any]] = []
            for idx, orig in list(self._ducked_originals.items()):
                if needle and needle not in str(orig.get("appName", "")).lower():
                    continue
                if idx not in live_by_idx:
                    self._ducked_originals.pop(idx, None)
                    continue
                cv = _make_cvolume(int(orig["channels"]), int(orig["volumePercent"]))
                ok = self._wait_op(lambda cb, i=idx, c=cv: self._lp.pa_context_set_sink_input_volume(self._ctx, i, ctypes.byref(c), cb, None))
                self._ducked_originals.pop(idx, None)
                restored.append({"index": idx, "appName": orig["appName"], "restoredPercent": orig["volumePercent"], "ok": ok})
            return {"ok": True, "backend": "pipewire_libpulse_native", "restoredCount": len(restored), "restored": restored}

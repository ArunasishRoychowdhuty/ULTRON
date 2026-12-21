#!/usr/bin/env python3
"""ULTRON Linux Native Desktop, Hardware, Audio, Camera, and AT-SPI2 Engine.

Provides persistent JSON-line (--stdio) and CLI subcommand access to:
- System metrics, /proc memory/CPU, /sys/class/power_supply & powerprofilesctl
- AT-SPI2 desktop window & accessibility tree inspection and semantic actions
- PipeWire / WirePlumber (wpctl) audio endpoints, volume control & pw-record/arecord mic capture
- V4L2 (/sys/class/video4linux) camera inventory & GStreamer frame capture
- PCI/USB/DRM/Net/Input hardware drivers & TTY/USB serial port inventory
- X11/XWayland synthetic input (when applicable) and dry-run dispatch validation
"""
from __future__ import annotations

import json
import math
import os
import re
import shutil
import struct
import subprocess
import sys
import tempfile
import threading
import time
import wave
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Any

_HERE = str(Path(__file__).resolve().parent)
if _HERE not in sys.path:
    sys.path.insert(0, _HERE)

try:
    from pipewire_pulse import PipeWirePulseClient  # type: ignore
except Exception:
    PipeWirePulseClient = None  # type: ignore

try:
    from tier1_nervous import Tier1NervousSystem  # type: ignore
except Exception:
    Tier1NervousSystem = None  # type: ignore

# Ensure system GI bindings are accessible even if invoked from a venv
if "/usr/lib/python3/dist-packages" not in sys.path and os.path.isdir("/usr/lib/python3/dist-packages"):
    sys.path.append("/usr/lib/python3/dist-packages")

try:
    import gi  # type: ignore
except Exception:
    gi = None

Atspi = None
Gdk = None
Gio = None
GLib = None
Gst = None
if gi is not None:
    for _ns, _ver in (("Atspi", "2.0"), ("Gdk", "3.0"), ("Gio", "2.0"), ("GLib", "2.0"), ("Gst", "1.0")):
        try:
            gi.require_version(_ns, _ver)
        except Exception:
            pass
    try:
        from gi.repository import Atspi as _Atspi  # type: ignore
        if hasattr(_Atspi, "set_timeout"):
            # Bound stalled D-Bus peers so dead Wayland/XWayland AT-SPI apps never hang enumeration
            _Atspi.set_timeout(350, 700)
        Atspi = _Atspi
    except Exception:
        Atspi = None
    try:
        from gi.repository import Gdk as _Gdk  # type: ignore
        Gdk = _Gdk
    except Exception:
        Gdk = None
    try:
        from gi.repository import Gio as _Gio  # type: ignore
        Gio = _Gio
    except Exception:
        Gio = None
    try:
        from gi.repository import GLib as _GLib  # type: ignore
        GLib = _GLib
    except Exception:
        GLib = None
    try:
        from gi.repository import Gst as _Gst  # type: ignore
        _Gst.init(None)
        Gst = _Gst
    except Exception:
        Gst = None

try:
    from PIL import Image as _PILImage  # type: ignore
except Exception:
    _PILImage = None


_STDOUT_LOCK = threading.Lock()
_TIER1_NERVOUS: Any = None
_PW_PULSE: Any = None
_STDIO_EVENTS_ENABLED = os.environ.get("ULTRON_STDIO_EVENTS") == "1"


def _emit_stdio_event(event_type: str, detail: dict[str, Any]) -> None:
    if not _STDIO_EVENTS_ENABLED:
        return
    try:
        line = json.dumps({"__ultron_event__": True, "event": event_type, "detail": detail, "at": time.time()}) + "\n"
        with _STDOUT_LOCK:
            sys.stdout.write(line)
            sys.stdout.flush()
    except Exception:
        pass


def _get_pw_pulse() -> Any:
    global _PW_PULSE
    if _PW_PULSE is None and PipeWirePulseClient is not None:
        _PW_PULSE = PipeWirePulseClient(on_event=_emit_stdio_event)
    return _PW_PULSE


def _get_tier1(start_bg: bool = False) -> Any:
    global _TIER1_NERVOUS
    if _TIER1_NERVOUS is None and Tier1NervousSystem is not None:
        _TIER1_NERVOUS = Tier1NervousSystem(on_event=_emit_stdio_event)
    if start_bg and _TIER1_NERVOUS is not None:
        _TIER1_NERVOUS.start_background()
    return _TIER1_NERVOUS


def _data_root() -> Path:
    env = os.environ.get("ULTRON_DATA_DIR")
    if env:
        return Path(env).resolve()
    xdg = os.environ.get("XDG_DATA_HOME") or str(Path.home() / ".local" / "share")
    return Path(xdg) / "ultron"


def _run_cmd(args: list[str], timeout: float = 5.0) -> tuple[int, str, str]:
    try:
        proc = subprocess.run(
            args,
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=timeout,
        )
        return proc.returncode, proc.stdout.strip(), proc.stderr.strip()
    except Exception as exc:
        return 1, "", str(exc)


def _read_proc_meminfo() -> tuple[float, float]:
    total_kb = 0
    avail_kb = 0
    try:
        with open("/proc/meminfo", "r", encoding="utf-8") as fh:
            for line in fh:
                if line.startswith("MemTotal:"):
                    total_kb = int(line.split()[1])
                elif line.startswith("MemAvailable:"):
                    avail_kb = int(line.split()[1])
    except Exception:
        pass
    return round(total_kb / (1024 * 1024), 2), round(avail_kb / (1024 * 1024), 2)


def _read_self_rss_mb() -> float:
    try:
        with open("/proc/self/status", "r", encoding="utf-8") as fh:
            for line in fh:
                if line.startswith("VmRSS:"):
                    return round(int(line.split()[1]) / 1024.0, 2)
    except Exception:
        pass
    return 0.0


def _read_uptime_seconds() -> int:
    try:
        with open("/proc/uptime", "r", encoding="utf-8") as fh:
            return int(float(fh.read().split()[0]))
    except Exception:
        return 0


def _screen_dimensions() -> tuple[int, int]:
    if Gdk is not None and (os.environ.get("DISPLAY") or os.environ.get("WAYLAND_DISPLAY")):
        try:
            disp = Gdk.Display.get_default()
            if disp is not None:
                mon = disp.get_primary_monitor() or (disp.get_monitor(0) if disp.get_n_monitors() > 0 else None)
                if mon is not None:
                    geo = mon.get_geometry()
                    return int(geo.width), int(geo.height)
        except Exception:
            pass
    return 1920, 1080


def cmd_power(_args: dict[str, Any]) -> dict[str, Any]:
    ps_dir = Path("/sys/class/power_supply")
    supplies: list[dict[str, Any]] = []
    has_battery = False
    ac_online: bool | None = None
    charging = False
    battery_percent: int | None = None

    if ps_dir.is_dir():
        for entry in sorted(ps_dir.iterdir()):
            try:
                ptype = (entry / "type").read_text(encoding="utf-8").strip()
            except Exception:
                continue
            item: dict[str, Any] = {"name": entry.name, "type": ptype}
            if ptype == "Mains":
                try:
                    online = (entry / "online").read_text(encoding="utf-8").strip() == "1"
                    item["online"] = online
                    if ac_online is None or online:
                        ac_online = online
                except Exception:
                    pass
            elif ptype == "Battery":
                has_battery = True
                try:
                    cap = int((entry / "capacity").read_text(encoding="utf-8").strip())
                    item["capacity"] = cap
                    battery_percent = cap
                except Exception:
                    pass
                try:
                    status = (entry / "status").read_text(encoding="utf-8").strip()
                    item["status"] = status
                    if status.lower() == "charging":
                        charging = True
                except Exception:
                    pass
            supplies.append(item)

    profile = ""
    t1 = _get_tier1()
    if t1 is not None:
        profile = t1.os_api.power_profile_dbus()
    if not profile and shutil.which("powerprofilesctl"):
        rc, out, _ = _run_cmd(["powerprofilesctl", "get"], timeout=2.0)
        if rc == 0:
            profile = out.strip()

    acpi_info = t1.acpi.status() if t1 is not None else None
    return {
        "ok": True,
        "backend": "linux_sysfs_dbus_power" if profile else "linux_sysfs_power_supply",
        "hasBattery": has_battery,
        "acOnline": bool(ac_online) if ac_online is not None else not has_battery,
        "charging": charging,
        "batteryPercent": battery_percent,
        "powerProfile": profile or "unknown",
        "acpi": acpi_info,
        "supplies": supplies,
    }


_PRIVATE_APP_TOKENS = (
    "keepass",
    "1password",
    "bitwarden",
    "lastpass",
    "dashlane",
    "enpass",
    "seahorse",
    "gnome-keyring",
    "gcr-prompter",
    "pinentry",
    "polkit",
    "ssh-askpass",
    "gnome-screensaver",
    "screensaver",
    "passwordagent",
)

_ALLOWED_EVENT_TYPES = (
    "window:create",
    "window:destroy",
    "window:activate",
    "object:state-changed",
    "object:children-changed",
)

_ACTION_NAME_ALIASES: dict[str, tuple[str, ...]] = {
    "invoke": ("invoke", "click", "press", "activate", "open", "submit", "jump", "default"),
    "toggle": ("toggle", "check", "uncheck", "click", "press", "activate"),
    "select": ("select", "activate", "click", "press"),
    "expand": ("expand", "toggle", "activate", "click", "press"),
    "collapse": ("collapse", "toggle", "activate", "click", "press"),
}

_PORTAL_SESSIONS: dict[str, dict[str, Any]] = {}


def _is_private_app(app_name: str, exe_path: str = "") -> bool:
    hay = f"{app_name} {os.path.basename(exe_path)}".lower()
    return any(tok in hay for tok in _PRIVATE_APP_TOKENS)


def _proc_exe(pid: int) -> str:
    if pid <= 0:
        return ""
    try:
        return os.readlink(f"/proc/{pid}/exe")
    except Exception:
        try:
            cmd = Path(f"/proc/{pid}/cmdline").read_bytes().split(b"\0")[0].decode("utf-8", errors="replace")
            return cmd
        except Exception:
            return ""


def _atspi_state_has(acc: Any, state_enum: Any) -> bool:
    try:
        ss = acc.get_state_set()
        return bool(ss and ss.contains(state_enum))
    except Exception:
        return False


def _read_atspi_states(acc: Any) -> dict[str, bool]:
    if Atspi is None or acc is None:
        return {}
    mapping = (
        ("focused", getattr(Atspi.StateType, "FOCUSED", None)),
        ("focusable", getattr(Atspi.StateType, "FOCUSABLE", None)),
        ("enabled", getattr(Atspi.StateType, "ENABLED", None)),
        ("sensitive", getattr(Atspi.StateType, "SENSITIVE", None)),
        ("selected", getattr(Atspi.StateType, "SELECTED", None)),
        ("selectable", getattr(Atspi.StateType, "SELECTABLE", None)),
        ("checked", getattr(Atspi.StateType, "CHECKED", None)),
        ("checkable", getattr(Atspi.StateType, "CHECKABLE", None)),
        ("expanded", getattr(Atspi.StateType, "EXPANDED", None)),
        ("collapsed", getattr(Atspi.StateType, "COLLAPSED", None)),
        ("expandable", getattr(Atspi.StateType, "EXPANDABLE", None)),
        ("showing", getattr(Atspi.StateType, "SHOWING", None)),
        ("visible", getattr(Atspi.StateType, "VISIBLE", None)),
        ("editable", getattr(Atspi.StateType, "EDITABLE", None)),
        ("pressed", getattr(Atspi.StateType, "PRESSED", None)),
        ("defunct", getattr(Atspi.StateType, "DEFUNCT", None)),
    )
    out: dict[str, bool] = {}
    try:
        ss = acc.get_state_set()
        if ss is None:
            return out
        for key, enum_val in mapping:
            if enum_val is not None:
                out[key] = bool(ss.contains(enum_val))
    except Exception:
        return {}
    return out


def _read_component_bounds(acc: Any) -> dict[str, int] | None:
    if Atspi is None or acc is None:
        return None
    try:
        comp = acc.get_component_iface()
        if comp is None:
            return None
        ext = comp.get_extents(Atspi.CoordType.SCREEN)
        w, h = int(ext.width), int(ext.height)
        if w <= 0 or h <= 0 or w > 16384 or h > 16384:
            return None
        return {"left": int(ext.x), "top": int(ext.y), "width": w, "height": h}
    except Exception:
        return None


def _discover_node_actions(acc: Any) -> list[dict[str, Any]]:
    actions: list[dict[str, Any]] = []
    try:
        act_iface = acc.get_action_iface()
        if act_iface is None:
            return actions
        n_actions = max(0, min(16, int(act_iface.get_n_actions() or 0)))
        for idx in range(n_actions):
            raw_name = (act_iface.get_action_name(idx) or "").strip()
            norm = raw_name.lower().replace("-", "_").replace(" ", "_")
            if raw_name:
                actions.append({"index": idx, "name": raw_name, "normalized": norm})
    except Exception:
        pass
    return actions


def _read_node_text_and_value(acc: Any, role: str, max_chars: int = 240) -> tuple[str, dict[str, float] | None, bool]:
    is_password = role == "password text"
    if is_password:
        return "", None, True
    text_val = ""
    try:
        ti = acc.get_text_iface()
        if ti is not None:
            cnt = int(ti.get_character_count() or 0)
            if cnt > 0:
                text_val = (ti.get_text(0, min(cnt, max_chars)) or "").strip()
    except Exception:
        pass
    val_obj: dict[str, float] | None = None
    try:
        vi = acc.get_value_iface()
        if vi is not None:
            val_obj = {
                "current": float(vi.get_current_value()),
                "min": float(vi.get_minimum_value()),
                "max": float(vi.get_maximum_value()),
            }
    except Exception:
        pass
    return text_val, val_obj, False


def _extract_atspi_node(node: Any, depth: int, path_str: str, index_in_parent: int) -> dict[str, Any]:
    role = (node.get_role_name() or "").strip()
    is_password = role == "password text"
    raw_name = (node.get_name() or "").strip()
    name = "" if is_password else raw_name[:160]
    aid = ""
    try:
        aid = (node.get_accessible_id() or "").strip()[:120]
    except Exception:
        pass
    child_count = 0
    try:
        child_count = max(0, int(node.get_child_count() or 0))
    except Exception:
        pass
    states = _read_atspi_states(node)
    actions = _discover_node_actions(node)
    text_val, val_obj, _ = _read_node_text_and_value(node, role)
    bounds = _read_component_bounds(node)
    item: dict[str, Any] = {
        "depth": depth,
        "path": path_str,
        "indexInParent": index_in_parent,
        "childCount": child_count,
        "role": role,
        "name": name,
        "accessibleId": aid,
        "automationId": aid,
        "states": {
            "focused": bool(states.get("focused", False)),
            "focusable": bool(states.get("focusable", False)),
            "enabled": bool(states.get("enabled", True)),
            "selected": bool(states.get("selected", False)),
            "checked": bool(states.get("checked", False)),
            "expanded": bool(states.get("expanded", False)),
            "showing": bool(states.get("showing", False)),
            "visible": bool(states.get("visible", False)),
            "editable": bool(states.get("editable", False)),
        },
        "actions": [a["name"] for a in actions],
        "text": text_val,
        "bounds": bounds,
    }
    if val_obj is not None:
        item["value"] = val_obj
    if is_password:
        item["isPassword"] = True
    return item


def _stable_window_handle(pid: int, app_idx: int, win_idx: int) -> int:
    # Deterministic positive handle for AT-SPI windows (unique per app/window index + PID)
    return (max(1, pid) * 1000) + ((app_idx & 0xFF) * 10) + (win_idx & 0x0F) + 1


def _collect_windows(
    *,
    max_apps: int = 32,
    max_windows: int = 40,
    app_filter: str = "",
    exclude_apps: list[str] | None = None,
    include_private: bool = False,
) -> tuple[list[dict[str, Any]], dict[int, Any]]:
    windows: list[dict[str, Any]] = []
    acc_map: dict[int, Any] = {}
    if Atspi is None or not (os.environ.get("DISPLAY") or os.environ.get("WAYLAND_DISPLAY")):
        return windows, acc_map
    app_needle = app_filter.strip().lower()
    excluded = {str(x).strip().lower() for x in (exclude_apps or []) if str(x).strip()}
    try:
        desktop = Atspi.get_desktop(0)
        if desktop is None:
            return windows, acc_map
        sw, sh = _screen_dimensions()
        deadline = time.monotonic() + 4.5
        app_count = min(max(1, max_apps), int(desktop.get_child_count() or 0))
        for ai in range(app_count):
            if len(windows) >= max_windows or time.monotonic() > deadline:
                break
            try:
                app = desktop.get_child_at_index(ai)
                if app is None:
                    continue
                raw_wcount = int(app.get_child_count() or 0)
                if raw_wcount <= 0:
                    continue
                app_name = app.get_name() or ""
                pid = int(app.get_process_id() or 0)
                exe_path = _proc_exe(pid)
                if not include_private and _is_private_app(app_name, exe_path):
                    continue
                low_app = app_name.lower()
                low_exe = os.path.basename(exe_path).lower()
                if excluded and (low_app in excluded or low_exe in excluded):
                    continue
                if app_needle and app_needle not in low_app and app_needle not in low_exe:
                    continue
                wcount = min(24, raw_wcount)
                for wi in range(wcount):
                    if len(windows) >= max_windows:
                        break
                    try:
                        win = app.get_child_at_index(wi)
                        if win is None:
                            continue
                        role = win.get_role_name() or ""
                        if role not in ("frame", "dialog", "window", "alert"):
                            continue
                        showing = _atspi_state_has(win, Atspi.StateType.SHOWING)
                        visible = _atspi_state_has(win, Atspi.StateType.VISIBLE)
                        if not (showing or visible):
                            continue
                        active = _atspi_state_has(win, Atspi.StateType.ACTIVE) or _atspi_state_has(win, Atspi.StateType.FOCUSED)
                        iconified = _atspi_state_has(win, Atspi.StateType.ICONIFIED)
                        title = win.get_name() or app_name
                        aid = ""
                        try:
                            aid = win.get_accessible_id() or ""
                        except Exception:
                            pass
                        bounds = _read_component_bounds(win)
                        if bounds is not None and bounds["left"] < 0 and bounds["top"] < 0 and bounds["width"] <= 2 and bounds["height"] <= 2:
                            continue
                        if bounds is None:
                            bounds = {"left": 0, "top": 0, "width": sw, "height": sh}
                        hwnd = _stable_window_handle(pid, ai, wi)
                        acc_map[hwnd] = win
                        windows.append({
                            "hwnd": hwnd,
                            "pid": pid,
                            "app": app_name,
                            "title": title,
                            "role": role,
                            "accessibleId": aid,
                            "processPath": exe_path,
                            "minimized": iconified,
                            "active": active,
                            "foreground": False,
                            "bounds": bounds,
                        })
                    except Exception:
                        continue
            except Exception:
                continue
    except Exception:
        pass
    fg = (
        next((w for w in windows if w.get("active") and w.get("app") not in ("gnome-shell", "gjs")), None)
        or next((w for w in windows if w.get("active")), None)
        or (windows[0] if windows else None)
    )

    t1 = _get_tier1()
    comp_res = t1.compositor.get_windows() if t1 is not None else {"ok": False, "windows": []}
    if comp_res.get("ok") and isinstance(comp_res.get("windows"), list):
        comp_rows = [
            cw for cw in comp_res["windows"]
            if include_private or not _is_private_app(str(cw.get("wmClass") or ""), str(cw.get("title") or ""))
        ]
        matched_cw_ids: set[int] = set()
        for row in windows:
            row["foreground"] = False
            match = next(
                (
                    cw for cw in comp_rows
                    if int(cw.get("id") or 0) not in matched_cw_ids
                    and int(cw.get("pid") or 0) == int(row.get("pid") or 0)
                    and (not row.get("title") or str(cw.get("title") or "").lower() == str(row.get("title") or "").lower())
                ),
                None,
            ) or next(
                (
                    cw for cw in comp_rows
                    if int(cw.get("id") or 0) not in matched_cw_ids
                    and int(cw.get("pid") or 0) == int(row.get("pid") or 0)
                ),
                None,
            )
            if match:
                matched_cw_ids.add(int(match.get("id") or 0))
                b = match.get("bounds") or {}
                row["bounds"] = {
                    "left": int(b.get("x", b.get("left", 0))),
                    "top": int(b.get("y", b.get("top", 0))),
                    "width": int(b.get("width", 0)),
                    "height": int(b.get("height", 0)),
                }
                row["compositorId"] = int(match.get("id") or 0)
                row["workspace"] = int(match.get("workspace", -1))
                row["wmClass"] = str(match.get("wmClass") or "")
                row["minimized"] = bool(match.get("minimized", row["minimized"]))
                row["maximized"] = bool(match.get("maximized", False))
                row["active"] = bool(match.get("focused", False))
                row["foreground"] = bool(match.get("focused", False))
        for cw in comp_rows:
            cid = int(cw.get("id") or 0)
            if cid in matched_cw_ids or len(windows) >= max_windows:
                continue
            pid = int(cw.get("pid") or 0)
            exe_path = _proc_exe(pid)
            wm_cls = str(cw.get("wmClass") or "")
            if app_needle and app_needle not in wm_cls.lower() and app_needle not in os.path.basename(exe_path).lower():
                continue
            if excluded and (wm_cls.lower() in excluded or os.path.basename(exe_path).lower() in excluded):
                continue
            b = cw.get("bounds") or {}
            windows.append({
                "hwnd": (max(1, pid) * 1000) + (cid & 0x3FF) + 500,
                "compositorId": cid,
                "pid": pid,
                "app": wm_cls or os.path.basename(exe_path),
                "wmClass": wm_cls,
                "title": str(cw.get("title") or wm_cls),
                "role": "frame",
                "accessibleId": "",
                "processPath": exe_path,
                "workspace": int(cw.get("workspace", -1)),
                "minimized": bool(cw.get("minimized", False)),
                "maximized": bool(cw.get("maximized", False)),
                "active": bool(cw.get("focused", False)),
                "foreground": bool(cw.get("focused", False)),
                "bounds": {
                    "left": int(b.get("x", 0)),
                    "top": int(b.get("y", 0)),
                    "width": int(b.get("width", 0)),
                    "height": int(b.get("height", 0)),
                },
            })
        if not any(w.get("foreground") for w in windows):
            fg = next((w for w in windows if w.get("active")), windows[0] if windows else None)
            if fg is not None:
                fg["foreground"] = True
        return windows, acc_map

    if fg is not None:
        fg["foreground"] = True
    return windows, acc_map


def cmd_windows(args: dict[str, Any]) -> dict[str, Any]:
    max_win = max(1, min(60, int(args.get("max") or args.get("maxWindows") or 40)))
    app_filter = str(args.get("app") or "").strip()
    exclude_apps = args.get("excludeApps") if isinstance(args.get("excludeApps"), list) else None
    rows, _ = _collect_windows(max_windows=max_win, app_filter=app_filter, exclude_apps=exclude_apps)
    has_comp = any("compositorId" in r for r in rows)
    return {
        "ok": True,
        "backend": "ultron_gnome_compositor+atspi2" if has_comp else "linux_atspi2",
        "count": len(rows),
        "windows": rows,
    }


def cmd_metrics(_args: dict[str, Any]) -> dict[str, Any]:
    total_gb, free_gb = _read_proc_meminfo()
    sw, sh = _screen_dimensions()
    rows, _ = _collect_windows()
    fg = (
        next((w for w in rows if w.get("active") and w.get("app") not in ("gnome-shell", "gjs")), None)
        or next((w for w in rows if w.get("active")), None)
        or (rows[0] if rows else None)
    )
    power = cmd_power({})
    return {
        "ok": True,
        "platform": "linux",
        "sessionType": os.environ.get("XDG_SESSION_TYPE", "headless"),
        "totalRamGB": total_gb,
        "freeRamGB": free_gb,
        "processRssMB": _read_self_rss_mb(),
        "cpuCount": os.cpu_count() or 1,
        "uptimeSeconds": _read_uptime_seconds(),
        "screenWidth": sw,
        "screenHeight": sh,
        "foregroundHwnd": int(fg["hwnd"]) if fg else 0,
        "foregroundTitle": str(fg["title"]) if fg else "",
        "foregroundPid": int(fg["pid"]) if fg else 0,
        "integrityLevel": "root" if (hasattr(os, "geteuid") and os.geteuid() == 0) else "user",
        "power": power,
    }


def _find_window_acc(hwnd: int) -> tuple[dict[str, Any] | None, Any | None]:
    rows, acc_map = _collect_windows()
    if hwnd > 0:
        row = next((r for r in rows if int(r["hwnd"]) == int(hwnd)), None)
        return row, acc_map.get(int(hwnd))
    fg = next((r for r in rows if r.get("active")), rows[0] if rows else None)
    if fg:
        return fg, acc_map.get(int(fg["hwnd"]))
    return None, None


def cmd_uia_tree(args: dict[str, Any]) -> dict[str, Any]:
    hwnd = int(args.get("hwnd") or 0)
    max_depth = max(1, min(6, int(args.get("maxDepth") or 3)))
    max_nodes = max(1, min(200, int(args.get("maxNodes") or 60)))
    only_showing = bool(args.get("onlyShowing"))
    row, acc = _find_window_acc(hwnd)
    if acc is None:
        return {"ok": False, "error": f"Invalid or unavailable window handle: {hwnd}"}

    nodes: list[dict[str, Any]] = []
    node_refs: dict[str, Any] = {}
    truncated = False

    def walk(node: Any, depth: int, path_str: str, idx_in_parent: int) -> None:
        nonlocal truncated
        if node is None or depth > max_depth:
            return
        if len(nodes) >= max_nodes:
            truncated = True
            return
        try:
            item = _extract_atspi_node(node, depth, path_str, idx_in_parent)
            if only_showing and depth > 0 and not item["states"]["showing"] and not item["states"]["visible"]:
                return
            nodes.append(item)
            node_refs[path_str] = node
            ccount = min(40, int(item.get("childCount") or 0))
            if int(item.get("childCount") or 0) > 40:
                truncated = True
            for i in range(ccount):
                if len(nodes) >= max_nodes:
                    truncated = True
                    break
                walk(node.get_child_at_index(i), depth + 1, f"{path_str}.{i}", i)
        except Exception:
            return

    walk(acc, 0, "0", 0)
    resolved_hwnd = int(row["hwnd"]) if row else hwnd
    t1 = _get_tier1()
    indexed = t1.atspi_live.build_indexed_map(resolved_hwnd, nodes, node_refs) if t1 is not None else []
    empty_tree = len(nodes) <= 1 and len(indexed) == 0
    return {
        "ok": True,
        "backend": "linux_atspi2",
        "hwnd": resolved_hwnd,
        "window": {
            "hwnd": resolved_hwnd,
            "pid": int(row.get("pid") or 0) if row else 0,
            "app": str(row.get("app") or "") if row else "",
            "title": str(row.get("title") or "") if row else "",
            "processPath": str(row.get("processPath") or "") if row else "",
            "role": str(row.get("role") or "") if row else "",
            "accessibleId": str(row.get("accessibleId") or "") if row else "",
            "bounds": row.get("bounds") if row else None,
        },
        "nodeCount": len(nodes),
        "indexedCount": len(indexed),
        "indexed": indexed,
        "emptyTree": empty_tree,
        "visionFallbackSuggested": empty_tree,
        "truncated": truncated,
        "nodes": nodes,
    }


def _find_node_by_target(root: Any, target: str, max_visit: int = 300) -> Any | None:
    needle = target.strip().lower()
    if not needle:
        return root
    queue = [root]
    visited = 0
    partial_match = None
    while queue and visited < max_visit:
        cur = queue.pop(0)
        visited += 1
        try:
            name = (cur.get_name() or "").strip().lower()
            aid = ""
            try:
                aid = (cur.get_accessible_id() or "").strip().lower()
            except Exception:
                pass
            if aid == needle or name == needle:
                return cur
            if partial_match is None and (needle in name or (aid and needle in aid)):
                partial_match = cur
            for i in range(min(40, int(cur.get_child_count() or 0))):
                queue.append(cur.get_child_at_index(i))
        except Exception:
            continue
    return partial_match


def _resolve_target_node(acc: Any, resolved_hwnd: int, target: str) -> Any | None:
    if not target:
        return acc
    t1 = _get_tier1()
    if t1 is not None and re.fullmatch(r"#?\d+", target.strip()):
        hit = t1.atspi_live.resolve_index(resolved_hwnd, target)
        if hit is not None:
            return hit
        cmd_uia_tree({"hwnd": resolved_hwnd, "maxDepth": 3, "maxNodes": 80})
        hit = t1.atspi_live.resolve_index(resolved_hwnd, target)
        if hit is not None:
            return hit
    return _find_node_by_target(acc, target)


def cmd_uia_read_text(args: dict[str, Any]) -> dict[str, Any]:
    hwnd = int(args.get("hwnd") or 0)
    target = str(args.get("target") or "").strip()
    max_chars = max(1, min(20000, int(args.get("maxChars") or 4000)))
    row, acc = _find_window_acc(hwnd)
    if acc is None:
        return {"ok": False, "error": f"Invalid or unavailable window handle: {hwnd}"}

    resolved_hwnd = int(row["hwnd"]) if row else hwnd
    node = _resolve_target_node(acc, resolved_hwnd, target) if target else acc
    if node is None:
        return {"ok": False, "error": f"Target element '{target}' not found in AT-SPI tree."}
    if (node.get_role_name() or "").strip() == "password text":
        return {"ok": False, "error": "Refusing to read password text field via AT-SPI2."}

    chunks: list[str] = []

    def gather(cur: Any, depth: int = 0) -> None:
        if sum(len(c) for c in chunks) >= max_chars or depth > 6 or cur is None:
            return
        try:
            role = (cur.get_role_name() or "").strip()
            if role == "password text":
                return
            text_val, val_obj, _ = _read_node_text_and_value(cur, role, max_chars=max_chars)
            if text_val and text_val not in chunks:
                chunks.append(text_val)
            elif val_obj is not None:
                val_str = str(val_obj["current"])
                if val_str not in chunks:
                    chunks.append(val_str)
            nm = (cur.get_name() or "").strip()
            if nm and nm not in chunks:
                chunks.append(nm)
            for i in range(min(30, int(cur.get_child_count() or 0))):
                gather(cur.get_child_at_index(i), depth + 1)
        except Exception:
            return

    gather(node)
    text = "\n".join(c for c in chunks if c).strip()[:max_chars]
    return {"ok": True, "backend": "linux_atspi2", "hwnd": int(row["hwnd"]) if row else hwnd, "target": target, "text": text}


def _snapshot_uia_target(node: Any) -> dict[str, Any]:
    try:
        role = (node.get_role_name() or "").strip()
        states = _read_atspi_states(node)
        text_val, val_obj, is_pw = _read_node_text_and_value(node, role, max_chars=2000)
        return {
            "role": role,
            "name": "" if is_pw else (node.get_name() or "")[:160],
            "states": states,
            "text": text_val,
            **({"value": val_obj} if val_obj is not None else {}),
        }
    except Exception:
        return {"defunct": True, "states": {"defunct": True}}


def _resolve_semantic_action(node: Any, action: str, states: dict[str, bool], role: str) -> tuple[dict[str, Any] | None, list[dict[str, Any]], str]:
    available = _discover_node_actions(node)
    if action == "set_text":
        et = None
        try:
            et = node.get_editable_text_iface()
        except Exception:
            et = None
        if et is None:
            return None, available, "Target element does not support AT-SPI EditableText."
        if states.get("editable") is False and role != "text":
            return None, available, "Target element is not editable."
        return {"kind": "editable_text", "name": "set_text", "iface": et}, available, ""

    if action == "select":
        for alias in _ACTION_NAME_ALIASES["select"]:
            hit = next((a for a in available if a["normalized"] == alias or alias in a["normalized"]), None)
            if hit:
                return {"kind": "atspi_action", "name": hit["name"], "index": hit["index"]}, available, ""
        try:
            parent = node.get_parent()
            sel = parent.get_selection_iface() if parent is not None else None
            idx_in_parent = int(node.get_index_in_parent()) if parent is not None else -1
            if sel is not None and idx_in_parent >= 0 and (states.get("selectable", False) or "item" in role or "tab" in role):
                return {"kind": "selection", "name": "select_child", "iface": sel, "index": idx_in_parent}, available, ""
        except Exception:
            pass
        return None, available, "Target element does not support AT-SPI select action or Selection interface."

    if action == "toggle":
        is_toggleable = (
            bool(states.get("checkable"))
            or role in ("check box", "toggle button", "radio button", "switch", "check menu item")
            or any("toggle" in a["normalized"] or "check" in a["normalized"] for a in available)
        )
        if not is_toggleable:
            return None, available, "Target element is not checkable/toggleable."
        for alias in _ACTION_NAME_ALIASES["toggle"]:
            hit = next((a for a in available if a["normalized"] == alias or alias in a["normalized"]), None)
            if hit:
                return {"kind": "atspi_action", "name": hit["name"], "index": hit["index"]}, available, ""
        return None, available, "Target element exposes no toggle/click AT-SPI action."

    if action in ("expand", "collapse"):
        is_expandable = (
            bool(states.get("expandable") or states.get("expanded") or states.get("collapsed"))
            or role in ("combo box", "tree item", "expander", "menu", "disclosure triangle")
            or any(action in a["normalized"] for a in available)
        )
        if not is_expandable:
            return None, available, f"Target element is not {action}able."
        for alias in _ACTION_NAME_ALIASES[action]:
            hit = next((a for a in available if a["normalized"] == alias or alias in a["normalized"]), None)
            if hit:
                return {"kind": "atspi_action", "name": hit["name"], "index": hit["index"]}, available, ""
        return None, available, f"Target element exposes no {action} AT-SPI action."

    if action == "invoke":
        for alias in _ACTION_NAME_ALIASES["invoke"]:
            hit = next((a for a in available if a["normalized"] == alias or alias in a["normalized"]), None)
            if hit:
                return {"kind": "atspi_action", "name": hit["name"], "index": hit["index"]}, available, ""
        return None, available, "Target element exposes no invoke/click/activate AT-SPI action."

    if action == "auto":
        for alias in _ACTION_NAME_ALIASES["invoke"]:
            hit = next((a for a in available if a["normalized"] == alias or alias in a["normalized"]), None)
            if hit:
                return {"kind": "atspi_action", "name": hit["name"], "index": hit["index"]}, available, ""
        if available:
            return {"kind": "atspi_action", "name": available[0]["name"], "index": available[0]["index"]}, available, ""
        return None, available, "Target element exposes no AT-SPI actions."

    return None, available, f"Unsupported UIA action: {action}"


def _verify_uia_postcondition(action: str, before: dict[str, Any], after: dict[str, Any], expected_value: str = "") -> tuple[bool, str]:
    if after.get("defunct") or after.get("states", {}).get("defunct"):
        if action in ("invoke", "auto"):
            return True, "Target became defunct/closed after invoke."
        return False, "Target became defunct unexpectedly."
    b_states = before.get("states") or {}
    a_states = after.get("states") or {}
    if action == "set_text":
        actual = str(after.get("text") or "")
        if actual == expected_value:
            return True, "EditableText readback matched value exactly."
        if expected_value and expected_value in actual:
            return True, "EditableText readback contains expected value."
        if not expected_value and actual == "":
            return True, "EditableText cleared."
        return False, f"EditableText readback mismatch (expected {len(expected_value)} chars, got {len(actual)} chars)."
    if action == "toggle":
        if "checked" in b_states and "checked" in a_states and b_states["checked"] != a_states["checked"]:
            return True, f"Checked state changed {b_states['checked']} -> {a_states['checked']}."
        if "pressed" in b_states and "pressed" in a_states and b_states["pressed"] != a_states["pressed"]:
            return True, f"Pressed state changed {b_states['pressed']} -> {a_states['pressed']}."
        return True, "Toggle action executed (state unchanged or toolkit uses implicit toggle)."
    if action == "select":
        if a_states.get("selected") is True:
            return True, "Selected state verified true."
        return False, "Element did not enter selected state after select action."
    if action == "expand":
        if a_states.get("expanded") is True and not a_states.get("collapsed"):
            return True, "Expanded state verified true."
        return False, "Element did not enter expanded state."
    if action == "collapse":
        if a_states.get("collapsed") is True or a_states.get("expanded") is False:
            return True, "Collapsed state verified."
        return False, "Element remained expanded after collapse action."
    return True, "Action executed cleanly."


def _uia_action_response(
    ok: bool,
    action: str,
    matched_action: str,
    available_actions: list[str],
    hwnd: int,
    target: dict[str, Any],
    **details: Any,
) -> dict[str, Any]:
    return {
        "ok": bool(ok),
        "backend": "linux_atspi2",
        "action": action,
        "matchedAction": matched_action,
        "availableActions": available_actions,
        "hwnd": hwnd,
        "target": target,
        **details,
    }


def cmd_uia_action(args: dict[str, Any]) -> dict[str, Any]:
    hwnd = int(args.get("hwnd") or args.get("targetHwnd") or 0)
    target = str(args.get("target") or "").strip()
    action = str(args.get("action") or "auto").strip().lower()
    value = str(args.get("value") or "")
    dry_run = bool(args.get("dryRun"))
    if not target:
        return {"ok": False, "dryRun": dry_run, "error": "Target element name or ID is required."}
    if action not in {"auto", "invoke", "toggle", "select", "expand", "collapse", "set_text"}:
        return {"ok": False, "dryRun": dry_run, "error": f"Unsupported UIA action: {action}"}

    row, acc = _find_window_acc(hwnd)
    if acc is None:
        return {"ok": False, "dryRun": dry_run, "error": f"Invalid or unavailable window handle: {hwnd}"}
    resolved_hwnd = int(row["hwnd"]) if row else hwnd
    node = _resolve_target_node(acc, resolved_hwnd, target)
    if node is None:
        return {"ok": False, "dryRun": dry_run, "error": f"Target element '{target}' not found in AT-SPI tree."}

    role = (node.get_role_name() or "").strip()
    if role == "password text":
        return {"ok": False, "dryRun": dry_run, "error": "Refusing automated UIA action on password text control."}

    before_state = _snapshot_uia_target(node)
    states = before_state.get("states") or {}
    if states and states.get("enabled") is False:
        return {
            "ok": False,
            "dryRun": dry_run,
            "backend": "linux_atspi2",
            "action": action,
            "target": target,
            "beforeState": before_state,
            "error": f"Target element '{target}' is disabled.",
        }

    resolved, available, err_msg = _resolve_semantic_action(node, action, states, role)
    avail_names = [a["name"] for a in available]
    resolved_hwnd = int(row["hwnd"]) if row else hwnd
    if resolved is None:
        return {
            "ok": False,
            "dryRun": dry_run,
            "backend": "linux_atspi2",
            "hwnd": resolved_hwnd,
            "target": target,
            "action": action,
            "availableActions": avail_names,
            "beforeState": before_state,
            "error": err_msg,
        }

    if dry_run:
        return {
            "ok": True,
            "dryRun": True,
            "backend": "linux_atspi2",
            "hwnd": resolved_hwnd,
            "target": target,
            "action": action,
            "matchedAction": resolved["name"],
            "availableActions": avail_names,
            "beforeState": before_state,
        }

    if action == "expand" and states.get("expanded") is True and not states.get("collapsed"):
        return _uia_action_response(
            True, action, "already_expanded", avail_names, resolved_hwnd, target,
            beforeState=before_state,
            afterState=before_state,
            postcondition={"verified": True, "detail": "Already in expanded state."},
        )
    if action == "collapse" and (states.get("collapsed") is True or (states.get("expandable") and states.get("expanded") is False)):
        return _uia_action_response(
            True, action, "already_collapsed", avail_names, resolved_hwnd, target,
            beforeState=before_state,
            afterState=before_state,
            postcondition={"verified": True, "detail": "Already in collapsed state."},
        )

    try:
        kind = resolved["kind"]
        if kind == "editable_text":
            ok_exec = bool(resolved["iface"].set_text_contents(value))
        elif kind == "selection":
            ok_exec = bool(resolved["iface"].select_child(int(resolved["index"])))
        else:
            act_iface = node.get_action_iface()
            ok_exec = bool(act_iface is not None and act_iface.do_action(int(resolved["index"])))
    except Exception as exc:
        return _uia_action_response(
            False, action, resolved["name"], avail_names, resolved_hwnd, target,
            error=str(exc),
        )

    if not ok_exec:
        return _uia_action_response(
            False, action, resolved["name"], avail_names, resolved_hwnd, target,
            beforeState=before_state,
            error=f"AT-SPI action '{resolved['name']}' returned false.",
        )

    after_state = _snapshot_uia_target(node)
    verified, detail = _verify_uia_postcondition(action, before_state, after_state, expected_value=value)
    if not verified:
        time.sleep(0.02)
        after_state = _snapshot_uia_target(node)
        verified, detail = _verify_uia_postcondition(action, before_state, after_state, expected_value=value)

    return _uia_action_response(
        verified, action, resolved["name"], avail_names, resolved_hwnd, target,
        beforeState=before_state,
        afterState=after_state,
        postcondition={"verified": verified, "detail": detail},
        **({} if verified else {"error": detail}),
    )


def _event_source_app(source: Any) -> tuple[str, int, str]:
    try:
        app = source.get_application()
        if app is None:
            return "", 0, ""
        app_name = app.get_name() or ""
        pid = int(app.get_process_id() or 0)
        return app_name, pid, _proc_exe(pid)
    except Exception:
        return "", 0, ""


def cmd_desktop_events(args: dict[str, Any]) -> dict[str, Any]:
    duration_ms = max(50, min(3000, int(args.get("durationMs") or 350)))
    max_events = max(1, min(100, int(args.get("maxEvents") or 40)))
    dry_run = bool(args.get("dryRun"))
    app_filter = str(args.get("app") or "").strip().lower()
    raw_types = args.get("eventTypes")
    if isinstance(raw_types, str):
        requested_types = [t.strip() for t in raw_types.split(",") if t.strip()]
    elif isinstance(raw_types, list):
        requested_types = [str(t).strip() for t in raw_types if str(t).strip()]
    else:
        requested_types = list(_ALLOWED_EVENT_TYPES)
    selected_types = [t for t in requested_types if t in _ALLOWED_EVENT_TYPES]
    if not selected_types:
        return {"ok": False, "backend": "linux_atspi2", "error": "No valid AT-SPI2 event types requested.", "allowedTypes": list(_ALLOWED_EVENT_TYPES)}

    if Atspi is None or GLib is None or not (os.environ.get("DISPLAY") or os.environ.get("WAYLAND_DISPLAY")):
        return {"ok": False, "backend": "linux_atspi2", "error": "AT-SPI2/GLib or graphical display is unavailable.", "events": []}

    if dry_run:
        return {
            "ok": True,
            "dryRun": True,
            "backend": "linux_atspi2",
            "durationMs": duration_ms,
            "maxEvents": max_events,
            "subscribedTypes": selected_types,
            "continuousRecording": False,
        }

    events: list[dict[str, Any]] = []
    truncated = False
    loop = GLib.MainLoop()

    def on_event(ev: Any) -> None:
        nonlocal truncated
        if len(events) >= max_events:
            truncated = True
            if loop.is_running():
                loop.quit()
            return
        try:
            src = ev.source
            app_name, pid, exe_path = _event_source_app(src) if src is not None else ("", 0, "")
            if _is_private_app(app_name, exe_path):
                return
            if app_filter and app_filter not in app_name.lower() and app_filter not in os.path.basename(exe_path).lower():
                return
            role = (src.get_role_name() or "").strip() if src is not None else ""
            is_pw = role == "password text"
            name = "" if is_pw else ((src.get_name() or "").strip()[:160] if src is not None else "")
            aid = ""
            if src is not None:
                try:
                    aid = (src.get_accessible_id() or "").strip()[:120]
                except Exception:
                    pass
            events.append({
                "type": str(ev.type),
                "tsMs": int(time.time() * 1000),
                "app": app_name,
                "pid": pid,
                "role": role,
                "name": name,
                "accessibleId": aid,
                "detail1": int(getattr(ev, "detail1", 0) or 0),
                "detail2": int(getattr(ev, "detail2", 0) or 0),
            })
            if len(events) >= max_events:
                truncated = True
                if loop.is_running():
                    loop.quit()
        except Exception:
            return

    listener = Atspi.EventListener.new(on_event)
    registered: list[str] = []
    timeout_id = 0

    def on_timeout() -> bool:
        nonlocal timeout_id
        timeout_id = 0
        if loop.is_running():
            loop.quit()
        return False

    try:
        for ev_type in selected_types:
            try:
                if listener.register(ev_type):
                    registered.append(ev_type)
            except Exception:
                continue
        timeout_id = GLib.timeout_add(duration_ms, on_timeout)
        loop.run()
    finally:
        if timeout_id:
            try:
                GLib.source_remove(timeout_id)
            except Exception:
                pass
        for ev_type in registered:
            try:
                listener.deregister(ev_type)
            except Exception:
                pass

    return {
        "ok": True,
        "backend": "linux_atspi2",
        "durationMs": duration_ms,
        "maxEvents": max_events,
        "subscribedTypes": selected_types,
        "registeredTypes": registered,
        "continuousRecording": False,
        "count": len(events),
        "truncated": truncated,
        "events": events,
    }


def _dbus_session_bus() -> Any | None:
    if Gio is None:
        return None
    try:
        return Gio.bus_get_sync(Gio.BusType.SESSION, None)
    except Exception:
        return None


def _dbus_has_name(bus: Any, name: str) -> bool:
    try:
        proxy = Gio.DBusProxy.new_sync(bus, Gio.DBusProxyFlags.NONE, None, "org.freedesktop.DBus", "/org/freedesktop/DBus", "org.freedesktop.DBus", None)
        res = proxy.call_sync("NameHasOwner", GLib.Variant("(s)", (name,)), Gio.DBusCallFlags.NONE, 1000, None)
        return bool(res.unpack()[0])
    except Exception:
        return False


def _portal_get_props(bus: Any, iface: str) -> dict[str, Any]:
    try:
        proxy = Gio.DBusProxy.new_sync(
            bus,
            Gio.DBusProxyFlags.NONE,
            None,
            "org.freedesktop.portal.Desktop",
            "/org/freedesktop/portal/desktop",
            "org.freedesktop.DBus.Properties",
            None,
        )
        res = proxy.call_sync("GetAll", GLib.Variant("(s)", (iface,)), Gio.DBusCallFlags.NONE, 1500, None)
        props = res.unpack()[0]
        return {"available": True, **props}
    except Exception as exc:
        return {"available": False, "error": str(exc)}


def _portal_has_permission(bus: Any, table: str, perm_id: str) -> bool:
    try:
        proxy = Gio.DBusProxy.new_sync(
            bus,
            Gio.DBusProxyFlags.NONE,
            None,
            "org.freedesktop.impl.portal.PermissionStore",
            "/org/freedesktop/impl/portal/PermissionStore",
            "org.freedesktop.impl.portal.PermissionStore",
            None,
        )
        res = proxy.call_sync("Lookup", GLib.Variant("(ss)", (table, perm_id)), Gio.DBusCallFlags.NONE, 800, None)
        perms, _data = res.unpack()
        for app_perms in (perms or {}).values():
            if "yes" in [str(x).lower() for x in app_perms]:
                return True
        return False
    except Exception:
        return False


def _bitmask_names(mask: int, table: tuple[tuple[int, str], ...]) -> list[str]:
    return [label for bit, label in table if mask & bit]


def _portal_tokens_path() -> Path:
    return _data_root() / "portal-tokens.json"


def _load_portal_tokens() -> dict[str, Any]:
    p = _portal_tokens_path()
    try:
        if p.is_file():
            data = json.loads(p.read_text(encoding="utf-8"))
            if isinstance(data, dict):
                return data
    except Exception:
        pass
    return {}


def _save_portal_token(iface: str, token: str) -> None:
    if not token:
        return
    p = _portal_tokens_path()
    try:
        p.parent.mkdir(parents=True, exist_ok=True)
        tokens = _load_portal_tokens()
        tokens[iface] = {"restoreToken": str(token), "updatedAt": int(time.time())}
        p.write_text(json.dumps(tokens, indent=2), encoding="utf-8")
    except Exception:
        pass


def cmd_portal_status(_args: dict[str, Any]) -> dict[str, Any]:
    session_type = os.environ.get("XDG_SESSION_TYPE", "headless")
    wayland_disp = os.environ.get("WAYLAND_DISPLAY", "")
    x11_disp = os.environ.get("DISPLAY", "")
    desktop_env = os.environ.get("XDG_CURRENT_DESKTOP", "")
    bus = _dbus_session_bus()

    compositor = "unknown"
    if session_type == "wayland" or wayland_disp:
        if bus and _dbus_has_name(bus, "org.gnome.Shell"):
            compositor = "gnome-shell/mutter"
        elif bus and _dbus_has_name(bus, "org.kde.KWin"):
            compositor = "kwin"
        elif os.environ.get("SWAYSOCK"):
            compositor = "sway"
        elif os.environ.get("HYPRLAND_INSTANCE_SIGNATURE"):
            compositor = "hyprland"
        else:
            compositor = "wayland"
    elif x11_disp:
        compositor = "x11"

    portal_up = bool(bus and _dbus_has_name(bus, "org.freedesktop.portal.Desktop"))
    sc_props = _portal_get_props(bus, "org.freedesktop.portal.ScreenCast") if portal_up else {"available": False}
    rd_props = _portal_get_props(bus, "org.freedesktop.portal.RemoteDesktop") if portal_up else {"available": False}
    ss_props = _portal_get_props(bus, "org.freedesktop.portal.Screenshot") if portal_up else {"available": False}

    sc_sources = int(sc_props.get("AvailableSourceTypes") or 0)
    sc_cursors = int(sc_props.get("AvailableCursorModes") or 0)
    rd_devices = int(rd_props.get("AvailableDeviceTypes") or 0)

    limitations: list[str] = []
    if session_type == "wayland" or wayland_disp:
        limitations.append("Wayland compositor isolates windows: global X11 synthetic input and silent focus/close are restricted.")
        limitations.append("ScreenCast, RemoteDesktop, and Screenshot portals require explicit user/compositor authorization.")
    if not (shutil.which("grim") or shutil.which("gnome-screenshot")):
        limitations.append("No CLI Wayland screenshot binary (grim/gnome-screenshot) installed; screenshots require portal permission.")

    saved_tokens = _load_portal_tokens()
    return {
        "ok": True,
        "backend": "linux_xdg_portal",
        "sessionType": session_type,
        "waylandDisplay": wayland_disp,
        "x11Display": x11_disp,
        "desktop": desktop_env,
        "compositor": compositor,
        "atspi2": {
            "available": bool(Atspi is not None and (x11_disp or wayland_disp)),
        },
        "ultronCompositor": (_get_tier1().compositor.ping() if _get_tier1() is not None else {"ok": False}),
        "pipewire": {
            "libpulseAvailable": bool(_get_pw_pulse() and _get_pw_pulse().available),
            "wpctlAvailable": bool(shutil.which("wpctl")),
            "gstPipewireSrc": bool(Gst is not None and Gst.ElementFactory.find("pipewiresrc") is not None),
        },
        "inputBackends": {
            "ydotoolAvailable": bool(shutil.which("ydotool")),
            "uinputWritable": os.path.exists("/dev/uinput") and os.access("/dev/uinput", os.W_OK),
            "xdotoolAvailable": bool(shutil.which("xdotool")),
            "savedRemoteDesktopToken": bool(saved_tokens.get("org.freedesktop.portal.RemoteDesktop", {}).get("restoreToken")),
        },
        "portal": {
            "available": portal_up,
            "screenCast": {
                "available": bool(sc_props.get("available")),
                "version": sc_props.get("version"),
                "availableSourceTypes": sc_sources,
                "availableSourceTypeNames": _bitmask_names(sc_sources, ((1, "monitor"), (2, "window"), (4, "virtual"))),
                "availableCursorModes": sc_cursors,
                "availableCursorModeNames": _bitmask_names(sc_cursors, ((1, "hidden"), (2, "embedded"), (4, "metadata"))),
                "permissionGranted": bool(bus and _portal_has_permission(bus, "screencast", "screencast")),
            },
            "remoteDesktop": {
                "available": bool(rd_props.get("available")),
                "version": rd_props.get("version"),
                "availableDeviceTypes": rd_devices,
                "availableDeviceTypeNames": _bitmask_names(rd_devices, ((1, "keyboard"), (2, "pointer"), (4, "touchscreen"))),
                "permissionGranted": bool(bus and _portal_has_permission(bus, "remote-desktop", "remote-desktop")),
            },
            "screenshot": {
                "available": bool(ss_props.get("available")),
                "version": ss_props.get("version"),
                "permissionGranted": bool(bus and _portal_has_permission(bus, "screenshot", "screenshot")),
            },
        },
        "limitations": limitations,
    }


def _portal_request_call(bus: Any, iface: str, method: str, variant_args: Any, token: str, timeout_ms: int = 4000) -> tuple[bool, int, dict[str, Any], str]:
    if GLib is None or Gio is None:
        return False, -1, {}, "GLib/Gio is unavailable."
    sender = (bus.get_unique_name() or "").lstrip(":").replace(".", "_")
    expected_path = f"/org/freedesktop/portal/desktop/request/{sender}/{token}"
    got: dict[str, Any] = {}
    loop = GLib.MainLoop()

    def on_resp(_conn: Any, _sender: Any, _obj: Any, _iface: Any, _sig: Any, params: Any, _ud: Any = None) -> None:
        code, results = params.unpack()
        got["code"] = int(code)
        got["results"] = results or {}
        if loop.is_running():
            loop.quit()

    sub_id = bus.signal_subscribe(
        "org.freedesktop.portal.Desktop",
        "org.freedesktop.portal.Request",
        "Response",
        expected_path,
        None,
        Gio.DBusSignalFlags.NONE,
        on_resp,
        None,
    )
    timeout_id = 0

    def on_timeout() -> bool:
        nonlocal timeout_id
        timeout_id = 0
        if loop.is_running():
            loop.quit()
        return False

    try:
        proxy = Gio.DBusProxy.new_sync(
            bus,
            Gio.DBusProxyFlags.NONE,
            None,
            "org.freedesktop.portal.Desktop",
            "/org/freedesktop/portal/desktop",
            iface,
            None,
        )
        proxy.call_sync(method, variant_args, Gio.DBusCallFlags.NONE, 2500, None)
        timeout_id = GLib.timeout_add(timeout_ms, on_timeout)
        loop.run()
    except Exception as exc:
        return False, -1, {}, str(exc)
    finally:
        if timeout_id:
            try:
                GLib.source_remove(timeout_id)
            except Exception:
                pass
        try:
            bus.signal_unsubscribe(sub_id)
        except Exception:
            pass

    if "code" not in got:
        return False, -1, {}, f"Portal {iface}.{method} timed out awaiting Response."
    return True, got["code"], got.get("results", {}), ""


def _close_portal_session(bus: Any, session_handle: str) -> None:
    if not session_handle or bus is None or Gio is None:
        return
    try:
        proxy = Gio.DBusProxy.new_sync(
            bus,
            Gio.DBusProxyFlags.NONE,
            None,
            "org.freedesktop.portal.Desktop",
            session_handle,
            "org.freedesktop.portal.Session",
            None,
        )
        proxy.call_sync("Close", None, Gio.DBusCallFlags.NONE, 1500, None)
    except Exception:
        pass
    _PORTAL_SESSIONS.pop(session_handle, None)


def _portal_session_flow(iface: str, args: dict[str, Any]) -> dict[str, Any]:
    action = str(args.get("action") or "prepare").strip().lower()
    dry_run = bool(args.get("dryRun"))
    keep_session = bool(args.get("keepSession"))
    parent_window = str(args.get("parentWindow") or "").strip()
    timeout_ms = max(500, min(15000, int(args.get("timeoutMs") or 5000)))

    if action not in {"prepare", "start", "close"}:
        return {"ok": False, "error": f"Unsupported portal session action: {action}"}

    bus = _dbus_session_bus()
    if bus is None:
        return {"ok": False, "error": "Session D-Bus is unavailable for xdg-desktop-portal."}

    if action == "close":
        sess_handle = str(args.get("sessionHandle") or "").strip()
        if not sess_handle:
            return {"ok": False, "error": "sessionHandle is required to close a portal session."}
        _close_portal_session(bus, sess_handle)
        return {"ok": True, "backend": "linux_xdg_portal", "interface": iface, "action": "close", "closed": True, "sessionHandle": sess_handle}

    if dry_run:
        status = cmd_portal_status({})
        key = "screenCast" if iface.endswith("ScreenCast") else "remoteDesktop"
        cap = status.get("portal", {}).get(key, {})
        return {
            "ok": bool(cap.get("available")),
            "dryRun": True,
            "backend": "linux_xdg_portal",
            "interface": iface,
            "action": action,
            "capability": cap,
            "userConsentRequired": True,
        }

    if not _dbus_has_name(bus, "org.freedesktop.portal.Desktop"):
        return {"ok": False, "error": "org.freedesktop.portal.Desktop service is not running."}

    import uuid
    req_tok = "ultron_req_" + uuid.uuid4().hex[:10]
    sess_tok = "ultron_sess_" + uuid.uuid4().hex[:10]
    ok_call, code, res, err = _portal_request_call(
        bus,
        iface,
        "CreateSession",
        GLib.Variant("(a{sv})", ({"handle_token": GLib.Variant("s", req_tok), "session_handle_token": GLib.Variant("s", sess_tok)},)),
        req_tok,
        timeout_ms=3000,
    )
    if not ok_call or code != 0 or not res.get("session_handle"):
        return {
            "ok": False,
            "backend": "linux_xdg_portal",
            "interface": iface,
            "stage": "CreateSession",
            "inhibited": code == 2,
            "responseCode": code,
            "error": err or (
                f"Portal CreateSession inhibited or denied by compositor (response={code}; screen may be locked or inactive)."
                if code == 2
                else f"Portal CreateSession failed (response={code})."
            ),
        }
    session_handle = str(res["session_handle"])

    sel_tok = "ultron_sel_" + uuid.uuid4().hex[:10]
    if iface.endswith("ScreenCast"):
        source_types = int(args.get("sourceTypes") or 3)  # MONITOR | WINDOW
        cursor_mode = int(args.get("cursorMode") or 2)    # EMBEDDED
        sel_opts: dict[str, Any] = {
            "handle_token": GLib.Variant("s", sel_tok),
            "types": GLib.Variant("u", source_types),
            "cursor_mode": GLib.Variant("u", cursor_mode),
        }
        if args.get("restoreToken"):
            sel_opts["restore_token"] = GLib.Variant("s", str(args["restoreToken"]))
            sel_opts["persist_mode"] = GLib.Variant("u", 2)
        ok_sel, sel_code, _, sel_err = _portal_request_call(
            bus, iface, "SelectSources", GLib.Variant("(oa{sv})", (session_handle, sel_opts)), sel_tok, timeout_ms=3000
        )
        sel_stage = "SelectSources"
    else:
        device_types = int(args.get("deviceTypes") or 3)  # KEYBOARD | POINTER
        sel_opts = {
            "handle_token": GLib.Variant("s", sel_tok),
            "types": GLib.Variant("u", device_types),
        }
        saved_tok = args.get("restoreToken") or _load_portal_tokens().get(iface, {}).get("restoreToken")
        if action == "start" and saved_tok:
            sel_opts["restore_token"] = GLib.Variant("s", str(saved_tok))
            sel_opts["persist_mode"] = GLib.Variant("u", 2)
        elif action == "start":
            sel_opts["persist_mode"] = GLib.Variant("u", 2)
        ok_sel, sel_code, _, sel_err = _portal_request_call(
            bus, iface, "SelectDevices", GLib.Variant("(oa{sv})", (session_handle, sel_opts)), sel_tok, timeout_ms=3000
        )
        sel_stage = "SelectDevices"

    if not ok_sel or sel_code != 0:
        _close_portal_session(bus, session_handle)
        return {
            "ok": False,
            "backend": "linux_xdg_portal",
            "interface": iface,
            "stage": sel_stage,
            "responseCode": sel_code,
            "error": sel_err or f"Portal {sel_stage} failed (response={sel_code}).",
        }

    if action == "prepare":
        if keep_session:
            _PORTAL_SESSIONS[session_handle] = {"interface": iface, "createdAt": int(time.time())}
        else:
            _close_portal_session(bus, session_handle)
        return {
            "ok": True,
            "backend": "linux_xdg_portal",
            "interface": iface,
            "action": "prepare",
            "sessionCreated": True,
            "sessionKeptOpen": keep_session,
            "sessionHandle": session_handle,
            "selectionStage": sel_stage,
            "started": False,
            "userConsentRequired": True,
            "permissionState": "awaiting_user_consent",
            "note": "Session prepared via D-Bus. Call with action='start' to request interactive compositor/user consent.",
        }

    start_tok = "ultron_start_" + uuid.uuid4().hex[:10]
    ok_start, start_code, start_res, start_err = _portal_request_call(
        bus,
        iface,
        "Start",
        GLib.Variant("(osa{sv})", (session_handle, parent_window, {"handle_token": GLib.Variant("s", start_tok)})),
        start_tok,
        timeout_ms=timeout_ms,
    )
    if not ok_start or start_code != 0:
        _close_portal_session(bus, session_handle)
        return {
            "ok": False,
            "backend": "linux_xdg_portal",
            "interface": iface,
            "stage": "Start",
            "permissionDenied": start_code in (1, 2),
            "responseCode": start_code,
            "error": start_err or ("User/compositor cancelled or denied portal authorization." if start_code in (1, 2) else f"Portal Start failed (response={start_code})."),
        }

    streams = start_res.get("streams") or []
    restore_tok = start_res.get("restore_token")
    if restore_tok:
        _save_portal_token(iface, str(restore_tok))
    _PORTAL_SESSIONS[session_handle] = {"interface": iface, "started": True, "streams": streams}
    return {
        "ok": True,
        "backend": "linux_xdg_portal",
        "interface": iface,
        "action": "start",
        "started": True,
        "permissionState": "granted",
        "sessionHandle": session_handle,
        "streams": streams,
        "devices": start_res.get("devices"),
        "restoreToken": restore_tok,
    }


def cmd_portal_screencast_session(args: dict[str, Any]) -> dict[str, Any]:
    return _portal_session_flow("org.freedesktop.portal.ScreenCast", args)


def cmd_portal_remotedesktop_session(args: dict[str, Any]) -> dict[str, Any]:
    return _portal_session_flow("org.freedesktop.portal.RemoteDesktop", args)


def _verify_and_save_image(src_path: Path, dst_path: Path, crop_bounds: dict[str, int] | None = None) -> tuple[bool, bool, dict[str, Any]]:
    meta: dict[str, Any] = {}
    if not src_path.is_file() or src_path.stat().st_size < 128:
        return False, False, meta
    if _PILImage is None:
        if src_path != dst_path:
            shutil.copyfile(src_path, dst_path)
        return True, True, {"bytes": dst_path.stat().st_size}

    try:
        with _PILImage.open(src_path) as raw_img:
            img = raw_img.convert("RGB")
            if crop_bounds and crop_bounds["width"] > 8 and crop_bounds["height"] > 8:
                iw, ih = img.size
                x0 = max(0, min(iw - 1, int(crop_bounds["left"])))
                y0 = max(0, min(ih - 1, int(crop_bounds["top"])))
                x1 = max(x0 + 1, min(iw, int(crop_bounds["left"]) + int(crop_bounds["width"])))
                y1 = max(y0 + 1, min(ih, int(crop_bounds["top"]) + int(crop_bounds["height"])))
                if x1 - x0 >= 16 and y1 - y0 >= 16:
                    img = img.crop((x0, y0, x1, y1))
            w, h = img.size
            if w < 16 or h < 16:
                return False, False, meta
            samples = [
                img.getpixel((int(w * (i + 0.5) / 24), int(h * (j + 0.5) / 24)))
                for i in range(24)
                for j in range(24)
            ]
            non_black = sum(1 for r, g, b in samples if (r + g + b) > 12)
            distinct = len(set(samples))
            content_verified = non_black >= 4 and (distinct >= 2 or non_black >= 288)
            ext = dst_path.suffix.lower()
            fmt = "BMP" if ext == ".bmp" else "PNG"
            img.save(dst_path, format=fmt)
            meta = {"width": w, "height": h, "nonBlackSamples": non_black, "distinctSamples": distinct, "format": fmt}
            return True, content_verified, meta
    except Exception:
        return False, False, meta


def cmd_screen_grab(args: dict[str, Any]) -> dict[str, Any]:
    out_raw = str(args.get("output") or args.get("outputPath") or "").strip()
    if out_raw:
        out_path = Path(out_raw)
    else:
        captures = _data_root() / "captures"
        captures.mkdir(parents=True, exist_ok=True)
        out_path = captures / f"linux-screen-{int(time.time() * 1000)}.png"
    out_path.parent.mkdir(parents=True, exist_ok=True)

    vision_policy = {"objectDetectionOnly": False, "ocrForbidden": False, "multimodalEnabled": True, "textSource": "multimodal_and_atspi2"}
    if not (os.environ.get("DISPLAY") or os.environ.get("WAYLAND_DISPLAY")):
        return {"ok": False, "error": "No graphical display (DISPLAY/WAYLAND_DISPLAY) available for screen capture.", "visionPolicy": vision_policy}

    hwnd = int(args.get("hwnd") or 0)
    crop_bounds: dict[str, int] | None = None
    target_row: dict[str, Any] | None = None
    if hwnd > 0:
        row, _ = _find_window_acc(hwnd)
        if not row:
            return {"ok": False, "error": f"Invalid or unavailable window handle: {hwnd}", "visionPolicy": vision_policy}
        target_row = row
        crop_bounds = row.get("bounds")

    is_wayland = bool(os.environ.get("WAYLAND_DISPLAY") or os.environ.get("XDG_SESSION_TYPE") == "wayland")
    tmp_png = out_path.with_suffix(".tmp.png")
    try:
        t1 = _get_tier1()
        if t1 is not None:
            selector = ""
            if target_row:
                selector = str(target_row.get("compositorId") or target_row.get("pid") or target_row.get("title") or "")
            comp_ok, comp_res_or_err = t1.compositor.screenshot(str(tmp_png), selector=selector)
            if comp_ok:
                saved, verified, meta = _verify_and_save_image(tmp_png, out_path, None if selector else crop_bounds)
                if saved:
                    return {
                        "ok": verified,
                        "backend": "ultron_gnome_compositor",
                        "outputPath": str(out_path),
                        "bytes": out_path.stat().st_size,
                        "contentVerified": verified,
                        "visionPolicy": vision_policy,
                        **meta,
                        **({} if verified else {"error": "Compositor screenshot produced a blank frame."}),
                    }

        pipewire_node = int(args.get("pipewireNodeId") or 0)
        if pipewire_node <= 0:
            for sess in _PORTAL_SESSIONS.values():
                if sess.get("interface") == "org.freedesktop.portal.ScreenCast" and sess.get("started"):
                    for st in sess.get("streams") or []:
                        if isinstance(st, (list, tuple)) and st and str(st[0]).isdigit():
                            pipewire_node = int(st[0])
                            break
                        if isinstance(st, dict) and str(st.get("nodeId") or "").isdigit():
                            pipewire_node = int(st["nodeId"])
                            break
                if pipewire_node > 0:
                    break
        if pipewire_node > 0 and Gst is not None and Gst.ElementFactory.find("pipewiresrc") is not None:
            for pw_pipe in (
                f"pipewiresrc path={pipewire_node} num-buffers=1 ! videoconvert ! pngenc ! filesink location={tmp_png}",
                f"pipewiresrc path={pipewire_node} num-buffers=1 ! glupload ! gldownload ! videoconvert ! pngenc ! filesink location={tmp_png}",
            ):
                try:
                    pipe = Gst.parse_launch(pw_pipe)
                    pipe.set_state(Gst.State.PLAYING)
                    msg = pipe.get_bus().timed_pop_filtered(4 * Gst.SECOND, Gst.MessageType.EOS | Gst.MessageType.ERROR)
                    pipe.set_state(Gst.State.NULL)
                    if not (msg and msg.type == Gst.MessageType.ERROR):
                        saved, verified, meta = _verify_and_save_image(tmp_png, out_path, crop_bounds)
                        if saved:
                            return {
                                "ok": verified,
                                "backend": "pipewire_screencast",
                                "outputPath": str(out_path),
                                "bytes": out_path.stat().st_size,
                                "contentVerified": verified,
                                "visionPolicy": vision_policy,
                                **meta,
                                **({} if verified else {"error": "PipeWire ScreenCast frame had blank/uniform pixels."}),
                            }
                except Exception:
                    continue

        tool_cmds: list[list[str]] = []
        if is_wayland and shutil.which("grim"):
            if crop_bounds and crop_bounds["width"] > 8 and crop_bounds["height"] > 8:
                geom = f"{crop_bounds['left']},{crop_bounds['top']} {crop_bounds['width']}x{crop_bounds['height']}"
                tool_cmds.append(["grim", "-g", geom, str(tmp_png)])
            else:
                tool_cmds.append(["grim", str(tmp_png)])
        if shutil.which("gnome-screenshot"):
            tool_cmds.append(["gnome-screenshot", "-f", str(tmp_png)])
        if not is_wayland:
            if shutil.which("scrot"):
                tool_cmds.append(["scrot", str(tmp_png)])
            if shutil.which("import"):
                tool_cmds.append(["import", "-window", "root", str(tmp_png)])

        for tool_cmd in tool_cmds:
            rc, _, _ = _run_cmd(tool_cmd, timeout=8.0)
            if rc == 0:
                saved, verified, meta = _verify_and_save_image(tmp_png, out_path, None if tool_cmd[0] == "grim" and crop_bounds else crop_bounds)
                if saved:
                    return {
                        "ok": verified,
                        "backend": tool_cmd[0],
                        "outputPath": str(out_path),
                        "bytes": out_path.stat().st_size,
                        "contentVerified": verified,
                        "visionPolicy": vision_policy,
                        **meta,
                        **({} if verified else {"error": "Captured frame failed non-blank pixel verification."}),
                    }

        bus = _dbus_session_bus()
        portal_permitted = bool(bus and _portal_has_permission(bus, "screenshot", "screenshot"))
        if bool(args.get("usePortal")) or portal_permitted:
            import uuid
            from urllib.parse import unquote, urlparse
            tok = "ultron_ss_" + uuid.uuid4().hex[:10]
            ok_call, code, res, _err = _portal_request_call(
                bus,
                "org.freedesktop.portal.Screenshot",
                "Screenshot",
                GLib.Variant("(sa{sv})", ("", {"handle_token": GLib.Variant("s", tok), "interactive": GLib.Variant("b", bool(args.get("interactive")))})),
                tok,
                timeout_ms=8000,
            )
            uri = str((res or {}).get("uri") or "")
            if ok_call and code == 0 and uri.startswith("file://"):
                portal_file = Path(unquote(urlparse(uri).path))
                saved, verified, meta = _verify_and_save_image(portal_file, out_path, crop_bounds)
                if saved:
                    return {
                        "ok": verified,
                        "backend": "xdg_desktop_portal_screenshot",
                        "outputPath": str(out_path),
                        "bytes": out_path.stat().st_size,
                        "contentVerified": verified,
                        "visionPolicy": vision_policy,
                        **meta,
                        **({} if verified else {"error": "Portal screenshot produced a blank frame."}),
                    }

        if (not is_wayland or bool(args.get("allowXwaylandFallback"))) and os.environ.get("DISPLAY") and Gst is not None and Gst.ElementFactory.find("ximagesrc") is not None:
            pipe = Gst.parse_launch(f"ximagesrc num-buffers=1 use-damage=0 ! videoconvert ! pngenc ! filesink location={tmp_png}")
            pipe.set_state(Gst.State.PLAYING)
            msg = pipe.get_bus().timed_pop_filtered(2 * Gst.SECOND, Gst.MessageType.EOS | Gst.MessageType.ERROR)
            pipe.set_state(Gst.State.NULL)
            if not (msg and msg.type == Gst.MessageType.ERROR):
                saved, verified, meta = _verify_and_save_image(tmp_png, out_path, crop_bounds)
                if saved and verified:
                    return {
                        "ok": True,
                        "backend": "gstreamer_ximagesrc",
                        "outputPath": str(out_path),
                        "bytes": out_path.stat().st_size,
                        "contentVerified": True,
                        "visionPolicy": vision_policy,
                        **meta,
                    }
                if saved and not verified:
                    out_path.unlink(missing_ok=True)
                    return {
                        "ok": False,
                        "backend": "gstreamer_ximagesrc",
                        "contentVerified": False,
                        "error": "X11/XWayland capture produced a blank/black frame (compositor Wayland isolation active).",
                        "permissionRequired": True,
                        "visionPolicy": vision_policy,
                    }

        return {
            "ok": False,
            "contentVerified": False,
            "permissionRequired": is_wayland,
            "sessionType": os.environ.get("XDG_SESSION_TYPE", "headless"),
            "error": "Screen capture requires an authorized xdg-desktop-portal ScreenCast/Screenshot grant or grim/gnome-screenshot on Wayland.",
            "visionPolicy": vision_policy,
        }
    finally:
        try:
            tmp_png.unlink(missing_ok=True)
        except Exception:
            pass


def cmd_hardware_drivers(args: dict[str, Any]) -> dict[str, Any]:
    flt = str(args.get("filter") or "all").strip().lower()
    max_devs = max(1, min(250, int(args.get("maxDevices") or 120)))
    devices: list[dict[str, Any]] = []

    if shutil.which("lspci"):
        rc, out, _ = _run_cmd(["lspci", "-k"], timeout=4.0)
        if rc == 0:
            cur: dict[str, Any] | None = None
            for line in out.splitlines():
                if not line.startswith((" ", "\t")):
                    if cur:
                        devices.append(cur)
                    parts = line.split(" ", 1)
                    cls_desc = parts[1] if len(parts) > 1 else line
                    cls_name, _, dev_name = cls_desc.partition(":")
                    cur = {"bus": "pci", "slot": parts[0], "class": cls_name.strip(), "name": dev_name.strip(), "driver": "", "status": "OK"}
                elif cur and "Kernel driver in use:" in line:
                    cur["driver"] = line.split(":", 1)[1].strip()
            if cur:
                devices.append(cur)

    if shutil.which("lsusb"):
        rc, out, _ = _run_cmd(["lsusb"], timeout=4.0)
        if rc == 0:
            for line in out.splitlines():
                m = re.match(r"^Bus\s+\d+\s+Device\s+\d+:\s+ID\s+([0-9a-fA-F:]+)\s+(.*)$", line.strip())
                if m:
                    devices.append({"bus": "usb", "id": m.group(1), "class": "USB", "name": m.group(2).strip(), "driver": "usb", "status": "OK"})

    if flt and flt != "all":
        devices = [d for d in devices if flt in d.get("class", "").lower() or flt in d.get("name", "").lower() or flt in d.get("driver", "").lower()]

    devices = devices[:max_devs]
    return {"ok": True, "backend": "linux_sysfs_lspci_lsusb", "count": len(devices), "devices": devices}


def cmd_serial_ports(args: dict[str, Any]) -> dict[str, Any]:
    max_ports = max(1, min(128, int(args.get("maxPorts") or 64)))
    ports: list[dict[str, Any]] = []
    tty_dir = Path("/sys/class/tty")
    if tty_dir.is_dir():
        for entry in sorted(tty_dir.iterdir()):
            if not (entry / "device").exists():
                continue
            dev_node = f"/dev/{entry.name}"
            driver = ""
            try:
                drv_link = entry / "device" / "driver"
                if drv_link.exists():
                    driver = os.path.basename(os.readlink(drv_link))
            except Exception:
                pass
            ports.append({"port": entry.name, "device": dev_node, "driver": driver or "serial", "status": "present"})
            if len(ports) >= max_ports:
                break
    return {"ok": True, "backend": "linux_sysfs_tty", "count": len(ports), "ports": ports}


def cmd_audio_devices(args: dict[str, Any]) -> dict[str, Any]:
    flow = str(args.get("flow") or "all").strip().lower()
    pw = _get_pw_pulse()
    if pw is not None:
        native = pw.list_devices(flow)
        if native.get("ok"):
            return native
    endpoints: list[dict[str, Any]] = []
    if shutil.which("wpctl"):
        rc, out, _ = _run_cmd(["wpctl", "status"], timeout=3.0)
        if rc == 0:
            section = ""
            for line in out.splitlines():
                stripped = re.sub(r"^[│├└─\s]+", "", line).strip()
                if stripped == "Audio":
                    continue
                if stripped.startswith("Sinks:"):
                    section = "render"
                    continue
                if stripped.startswith("Sources:"):
                    section = "capture"
                    continue
                if stripped.startswith(("Devices:", "Filters:", "Streams:", "Video", "Settings", "Endpoints:")):
                    section = ""
                    continue
                if section in ("render", "capture"):
                    m = re.search(r"(\*)?\s*(\d+)\.\s+(.+?)(?:\s+\[vol:\s*([0-9.]+)(?:\s+MUTED)?\])?$", stripped)
                    if m:
                        if flow != "all" and flow != section:
                            continue
                        endpoints.append({
                            "id": int(m.group(2)),
                            "name": m.group(3).strip(),
                            "flow": section,
                            "default": bool(m.group(1)),
                            "volume": float(m.group(4)) if m.group(4) else None,
                            "muted": "MUTED" in stripped,
                            "state": "Active",
                        })
    return {"ok": True, "backend": "pipewire_wpctl", "count": len(endpoints), "endpoints": endpoints}


def cmd_audio_volume(args: dict[str, Any]) -> dict[str, Any]:
    action = str(args.get("action") or "get").strip().lower()
    if action == "volume_set":
        action = "set"
    dry_run = bool(args.get("dryRun"))
    level = args.get("level") if args.get("level") is not None else args.get("percent")
    delta = args.get("delta")
    target_app = str(args.get("app") or args.get("target") or "").strip()
    if target_app:
        return cmd_audio_app_volume({**args, "app": target_app, "action": action, "level": level})
    pw = _get_pw_pulse()
    if dry_run:
        return {"ok": True, "dryRun": True, "backend": "pipewire_libpulse_native" if (pw and pw.available) else "pipewire_wpctl", "action": action, "level": level, "delta": delta}
    if pw is not None:
        native = pw.default_sink_volume(action, level, delta=delta)
        if native.get("ok"):
            return native
    if not shutil.which("wpctl"):
        return {"ok": False, "error": "PipeWire-Pulse library and wpctl are unavailable."}

    sink = "@DEFAULT_AUDIO_SINK@"
    if action == "get":
        rc, out, err = _run_cmd(["wpctl", "get-volume", sink], timeout=3.0)
        if rc != 0:
            return {"ok": False, "error": err or "wpctl get-volume failed"}
        m = re.search(r"Volume:\s*([0-9.]+)", out)
        vol = round(float(m.group(1)) * 100) if m else None
        return {"ok": True, "backend": "pipewire_wpctl", "volumePercent": vol, "muted": "MUTED" in out, "raw": out}
    if action == "set" and level is not None:
        pct = max(0, min(100, int(round(float(level)))))
        rc, _, err = _run_cmd(["wpctl", "set-volume", sink, f"{pct}%"], timeout=3.0)
        return {"ok": rc == 0, "backend": "pipewire_wpctl", "volumePercent": pct, **({"error": err} if rc != 0 else {})}
    if action == "volume_up":
        rc, _, err = _run_cmd(["wpctl", "set-volume", "-l", "1.0", sink, "5%+"], timeout=3.0)
        return {"ok": rc == 0, "backend": "pipewire_wpctl", "action": action, **({"error": err} if rc != 0 else {})}
    if action == "volume_down":
        rc, _, err = _run_cmd(["wpctl", "set-volume", sink, "5%-"], timeout=3.0)
        return {"ok": rc == 0, "backend": "pipewire_wpctl", "action": action, **({"error": err} if rc != 0 else {})}
    if action in ("mute", "unmute", "toggle_mute"):
        val = "1" if action == "mute" else "0" if action == "unmute" else "toggle"
        rc, _, err = _run_cmd(["wpctl", "set-mute", sink, val], timeout=3.0)
        return {"ok": rc == 0, "backend": "pipewire_wpctl", "action": action, **({"error": err} if rc != 0 else {})}
    return {"ok": False, "error": f"Unsupported audio_volume action: {action}"}


def cmd_audio_app_list(_args: dict[str, Any]) -> dict[str, Any]:
    pw = _get_pw_pulse()
    if pw is None:
        return {"ok": False, "error": "PipeWire-Pulse client unavailable."}
    return pw.list_app_streams()


def cmd_audio_app_volume(args: dict[str, Any]) -> dict[str, Any]:
    pw = _get_pw_pulse()
    if pw is None:
        return {"ok": False, "error": "PipeWire-Pulse client unavailable."}
    target = args.get("app") or args.get("target") or args.get("index") or args.get("pid") or ""
    action = str(args.get("action") or "set").strip().lower()
    if bool(args.get("dryRun")):
        return {"ok": True, "dryRun": True, "backend": "pipewire_libpulse_native", "target": str(target), "action": action, "level": args.get("level")}
    if action in ("list", "get") and not target:
        return pw.list_app_streams()
    return pw.set_app_volume(
        target,
        action=action,
        level=args.get("level"),
        mute=args.get("mute") if "mute" in args else None,
    )


def cmd_audio_duck(args: dict[str, Any]) -> dict[str, Any]:
    pw = _get_pw_pulse()
    if pw is None:
        return {"ok": False, "error": "PipeWire-Pulse client unavailable."}
    mode = str(args.get("action") or args.get("mode") or "duck").strip().lower()
    target = str(args.get("app") or args.get("target") or "").strip()
    if mode in ("unduck", "restore", "release"):
        return pw.unduck_streams(target=target)
    return pw.duck_streams(duck_percent=int(args.get("percent") or 20), target=target)


def cmd_volume_key(args: dict[str, Any]) -> dict[str, Any]:
    key = str(args.get("key") or "").strip().lower()
    dry_run = bool(args.get("dryRun"))
    if dry_run:
        return {"ok": True, "dryRun": True, "backend": "pipewire_libpulse_native", "key": key}
    if key in ("volume_up", "volume_down", "mute"):
        return cmd_audio_volume({"action": key, "dryRun": False})
    if key.startswith("media_"):
        map_cmd = {"media_play": "play_pause", "media_next": "next", "media_prev": "previous", "media_stop": "stop"}.get(key)
        t1 = _get_tier1()
        if map_cmd and t1 is not None:
            mpris_res = t1.mpris.execute({"action": map_cmd, "player": args.get("player") or ""})
            if mpris_res.get("ok"):
                return {**mpris_res, "key": key}
        if map_cmd and shutil.which("playerctl"):
            p_cmd = "play-pause" if map_cmd == "play_pause" else map_cmd
            rc, _, err = _run_cmd(["playerctl", p_cmd], timeout=3.0)
            return {"ok": rc == 0, "backend": "mpris_playerctl", "key": key, **({"error": err} if rc != 0 else {})}
    return {"ok": False, "error": f"Unsupported or unavailable media/volume key '{key}'."}


def cmd_mic_capture(args: dict[str, Any]) -> dict[str, Any]:
    duration_ms = max(50, min(5000, int(args.get("durationMs") or 400)))
    save_wav = bool(args.get("saveWav"))
    dry_run = bool(args.get("dryRun"))
    if dry_run:
        return {"ok": True, "dryRun": True, "backend": "pipewire_pw_record", "durationMs": duration_ms}

    rec_bin = shutil.which("pw-record") or shutil.which("arecord")
    if not rec_bin:
        return {"ok": False, "error": "Neither pw-record nor arecord is available."}

    captures = _data_root() / "captures"
    captures.mkdir(parents=True, exist_ok=True)
    tmp_wav = Path(tempfile.mktemp(prefix="ultron-mic-", suffix=".wav", dir=str(captures)))
    dur_sec = max(0.1, duration_ms / 1000.0)
    try:
        if os.path.basename(rec_bin) == "pw-record":
            subprocess.run(["timeout", f"{dur_sec:.2f}s", rec_bin, "--rate=16000", "--channels=1", str(tmp_wav)], capture_output=True, timeout=dur_sec + 3.0)
        else:
            subprocess.run([rec_bin, "-q", "-f", "S16_LE", "-r", "16000", "-c", "1", "-d", str(max(1, int(round(dur_sec)))), str(tmp_wav)], capture_output=True, timeout=dur_sec + 3.0)
        if not tmp_wav.is_file() or tmp_wav.stat().st_size < 64:
            return {"ok": False, "error": "Microphone capture produced no audio data."}
        with wave.open(str(tmp_wav), "rb") as wf:
            frames = wf.readframes(wf.getnframes())
            rate = wf.getframerate()
        count = len(frames) // 2
        if count == 0:
            return {"ok": False, "error": "Captured 0 audio samples."}
        samples = struct.unpack(f"<{count}h", frames[: count * 2])
        peak = max(abs(s) for s in samples) / 32768.0
        rms = math.sqrt(sum(s * s for s in samples) / count) / 32768.0
        dbfs = round(20.0 * math.log10(max(rms, 1e-6)), 2)
        res: dict[str, Any] = {
            "ok": True,
            "backend": os.path.basename(rec_bin),
            "sampleRate": rate,
            "samples": count,
            "rms": round(rms, 5),
            "peak": round(peak, 5),
            "dbfs": dbfs,
            "rawAudioStored": save_wav,
        }
        if save_wav:
            res["wavPath"] = str(tmp_wav)
        return res
    finally:
        if not save_wav:
            try:
                tmp_wav.unlink(missing_ok=True)
            except Exception:
                pass


def cmd_camera_devices(_args: dict[str, Any]) -> dict[str, Any]:
    cameras: list[dict[str, Any]] = []
    v4l_dir = Path("/sys/class/video4linux")
    if v4l_dir.is_dir():
        for idx, entry in enumerate(sorted(v4l_dir.iterdir())):
            name = entry.name
            try:
                label = (entry / "name").read_text(encoding="utf-8").strip()
            except Exception:
                label = name
            cameras.append({"index": idx, "node": f"/dev/{name}", "name": label})
    return {"ok": True, "backend": "linux_v4l2_sysfs", "count": len(cameras), "cameras": cameras}


def cmd_camera_capture(args: dict[str, Any]) -> dict[str, Any]:
    idx = max(0, int(args.get("deviceIndex") or 0))
    dry_run = bool(args.get("dryRun"))
    cams = cmd_camera_devices({})["cameras"]
    if not cams:
        return {"ok": False, "error": "No V4L2 camera devices detected under /sys/class/video4linux."}
    if idx >= len(cams):
        return {"ok": False, "error": f"Camera index {idx} out of range (found {len(cams)})."}
    if dry_run:
        return {"ok": True, "dryRun": True, "backend": "linux_gstreamer_v4l2", "camera": cams[idx]}
    if Gst is None:
        return {"ok": False, "error": "GStreamer (gi.repository.Gst) is not available for camera capture."}

    captures = _data_root() / "captures"
    captures.mkdir(parents=True, exist_ok=True)
    out_raw = str(args.get("output") or args.get("outputPath") or "").strip()
    out_path = Path(out_raw) if out_raw else (captures / f"camera-{idx}-{int(time.time() * 1000)}.png")
    out_path.parent.mkdir(parents=True, exist_ok=True)
    dev = cams[idx]["node"]
    pipeline = Gst.parse_launch(f"v4l2src device={dev} num-buffers=1 ! videoconvert ! pngenc ! filesink location={out_path}")
    pipeline.set_state(Gst.State.PLAYING)
    bus = pipeline.get_bus()
    msg = bus.timed_pop_filtered(5 * Gst.SECOND, Gst.MessageType.EOS | Gst.MessageType.ERROR)
    pipeline.set_state(Gst.State.NULL)
    if msg and msg.type == Gst.MessageType.ERROR:
        err, _ = msg.parse_error()
        return {"ok": False, "error": str(err)}
    if not out_path.is_file() or out_path.stat().st_size < 128:
        return {"ok": False, "error": "Camera frame capture did not produce a valid PNG."}
    return {"ok": True, "backend": "linux_gstreamer_v4l2", "outputPath": str(out_path), "bytes": out_path.stat().st_size}


def cmd_processes(args: dict[str, Any]) -> dict[str, Any]:
    query = str(args.get("query") or "").strip().lower()
    limit = max(1, min(200, int(args.get("limit") or 30)))
    sort_by = str(args.get("sortBy") or "memory").strip().lower()
    t1 = _get_tier1()
    if t1 is not None:
        native = t1.os_api.list_processes_proc(query=query, limit=limit, sort_by=sort_by)
        if native.get("ok"):
            return native
    my_uid = os.getuid() if hasattr(os, "getuid") else -1
    rows: list[dict[str, Any]] = []
    rc, out, _ = _run_cmd(["ps", "-eo", "pid=,uid=,rss=,cputime=,comm="], timeout=4.0)
    if rc == 0:
        for line in out.splitlines():
            m = line.strip().match(r"^(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(\S+)$") if hasattr(line.strip(), "match") else re.match(r"^(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(\S+)$", line.strip())
            if not m:
                continue
            pid_num = int(m.group(1))
            uid_num = int(m.group(2))
            rss_kb = int(m.group(3))
            comm = m.group(5)
            if query and query not in comm.lower():
                continue
            rows.append({
                "pid": pid_num,
                "name": comm,
                "ramMB": round(rss_kb / 1024.0, 1),
                "cpuSeconds": 0,
                "sessionId": uid_num,
                "sameSession": (my_uid >= 0 and uid_num == my_uid),
            })
    rows.sort(key=lambda r: r["ramMB"], reverse=True)
    rows = rows[:limit]
    return {"ok": True, "backend": "linux_proc_ps", "count": len(rows), "processes": rows}


def cmd_release_inputs(_args: dict[str, Any]) -> dict[str, Any]:
    return {"ok": True, "backend": "linux_atspi2", "released": True}


def cmd_benchmark_input(_args: dict[str, Any]) -> dict[str, Any]:
    t0 = time.perf_counter()
    _collect_windows()
    ms = round((time.perf_counter() - t0) * 1000.0, 2)
    return {"ok": True, "backend": "linux_atspi2", "dispatchLatencyMs": ms}


def _active_remotedesktop_session(args: dict[str, Any]) -> tuple[str, dict[str, Any]] | tuple[None, None]:
    explicit = str(args.get("sessionHandle") or "").strip()
    if explicit and explicit in _PORTAL_SESSIONS:
        info = _PORTAL_SESSIONS[explicit]
        if info.get("interface") == "org.freedesktop.portal.RemoteDesktop" and info.get("started"):
            return explicit, info
    for handle, info in reversed(list(_PORTAL_SESSIONS.items())):
        if info.get("interface") == "org.freedesktop.portal.RemoteDesktop" and info.get("started"):
            return handle, info
    saved_tok = _load_portal_tokens().get("org.freedesktop.portal.RemoteDesktop", {}).get("restoreToken")
    if saved_tok and not args.get("skipRestore"):
        restored = _portal_session_flow(
            "org.freedesktop.portal.RemoteDesktop",
            {"action": "start", "restoreToken": saved_tok, "timeoutMs": 3000},
        )
        if restored.get("ok") and restored.get("sessionHandle"):
            sh = str(restored["sessionHandle"])
            return sh, _PORTAL_SESSIONS.get(sh, {"interface": "org.freedesktop.portal.RemoteDesktop", "started": True, "streams": restored.get("streams") or []})
    return None, None


_EVDEV_KEY_CODES: dict[str, int] = {
    "ESC": 1, "1": 2, "2": 3, "3": 4, "4": 5, "5": 6, "6": 7, "7": 8, "8": 9, "9": 10, "0": 11,
    "-": 12, "=": 13, "BACKSPACE": 14, "TAB": 15,
    "Q": 16, "W": 17, "E": 18, "R": 19, "T": 20, "Y": 21, "U": 22, "I": 23, "O": 24, "P": 25, "[": 26, "]": 27,
    "ENTER": 28, "RETURN": 28, "CTRL": 29,
    "A": 30, "S": 31, "D": 32, "F": 33, "G": 34, "H": 35, "J": 36, "K": 37, "L": 38, ";": 39, "'": 40, "`": 41,
    "SHIFT": 42, "\\": 43,
    "Z": 44, "X": 45, "C": 46, "V": 47, "B": 48, "N": 49, "M": 50, ",": 51, ".": 52, "/": 53,
    "ALT": 56, "SPACE": 57,
    "F1": 59, "F2": 60, "F3": 61, "F4": 62, "F5": 63, "F6": 64, "F7": 65, "F8": 66, "F9": 67, "F10": 68,
    "F11": 87, "F12": 88,
    "HOME": 102, "UP": 103, "PAGEUP": 104, "LEFT": 105, "RIGHT": 106, "END": 107, "DOWN": 108, "PAGEDOWN": 109,
    "INSERT": 110, "DELETE": 111, "SUPER": 125,
}


_PERSISTENT_UINPUT_FD: int | None = None


def _get_persistent_uinput_fd() -> int | None:
    """Upgrade 6: Persistent direct Linux kernel /dev/uinput virtual device (sub-ms latency, zero external tools)."""
    global _PERSISTENT_UINPUT_FD
    if _PERSISTENT_UINPUT_FD is not None:
        return _PERSISTENT_UINPUT_FD
    if not (os.path.exists("/dev/uinput") and os.access("/dev/uinput", os.W_OK)):
        return None
    try:
        import atexit
        import fcntl
        import struct

        UI_SET_EVBIT = 0x40045564
        UI_SET_KEYBIT = 0x40045565
        UI_SET_RELBIT = 0x40045566
        UI_SET_ABSBIT = 0x40045567
        UI_DEV_CREATE = 0x5501
        UI_DEV_DESTROY = 0x5502
        UI_DEV_SETUP = 0x405C5503
        UI_ABS_SETUP = 0x401C5504
        EV_SYN, EV_KEY, EV_REL, EV_ABS = 0x00, 0x01, 0x02, 0x03
        REL_WHEEL = 0x08
        ABS_X, ABS_Y = 0x00, 0x01
        BTN_LEFT, BTN_RIGHT = 0x110, 0x111

        sw, sh = _screen_dimensions()
        fd = os.open("/dev/uinput", os.O_WRONLY | os.O_NONBLOCK)
        fcntl.ioctl(fd, UI_SET_EVBIT, EV_SYN)
        fcntl.ioctl(fd, UI_SET_EVBIT, EV_KEY)
        for code in set(_EVDEV_KEY_CODES.values()) | {BTN_LEFT, BTN_RIGHT}:
            fcntl.ioctl(fd, UI_SET_KEYBIT, code)
        fcntl.ioctl(fd, UI_SET_EVBIT, EV_REL)
        fcntl.ioctl(fd, UI_SET_RELBIT, REL_WHEEL)
        fcntl.ioctl(fd, UI_SET_EVBIT, EV_ABS)
        fcntl.ioctl(fd, UI_SET_ABSBIT, ABS_X)
        fcntl.ioctl(fd, UI_SET_ABSBIT, ABS_Y)
        fcntl.ioctl(fd, UI_ABS_SETUP, struct.pack("Hiiiiii", ABS_X, 0, 0, max(1920, sw), 0, 0, 0))
        fcntl.ioctl(fd, UI_ABS_SETUP, struct.pack("Hiiiiii", ABS_Y, 0, 0, max(1080, sh), 0, 0, 0))
        dev_setup = struct.pack("HHHH80sI", 0x03, 0x1234, 0x5678, 1, b"ULTRON Kernel Virtual Input", 0)
        fcntl.ioctl(fd, UI_DEV_SETUP, dev_setup)
        fcntl.ioctl(fd, UI_DEV_CREATE)
        time.sleep(0.05)
        _PERSISTENT_UINPUT_FD = fd

        def _cleanup_uinput() -> None:
            global _PERSISTENT_UINPUT_FD
            if _PERSISTENT_UINPUT_FD is not None:
                try:
                    fcntl.ioctl(_PERSISTENT_UINPUT_FD, UI_DEV_DESTROY)
                except Exception:
                    pass
                try:
                    os.close(_PERSISTENT_UINPUT_FD)
                except Exception:
                    pass
                _PERSISTENT_UINPUT_FD = None

        atexit.register(_cleanup_uinput)
        return _PERSISTENT_UINPUT_FD
    except Exception:
        return None


def _dispatch_uinput_or_ydotool(cmd: str, args: dict[str, Any]) -> dict[str, Any] | None:
    """Upgrade 6: Direct Linux Kernel /dev/uinput FIRST (zero third-party tools), ydotool only as last fallback."""
    fd = _get_persistent_uinput_fd()
    if fd is not None:
        try:
            import struct
            EV_SYN, EV_KEY, EV_REL, EV_ABS = 0x00, 0x01, 0x02, 0x03
            REL_WHEEL = 0x08
            ABS_X, ABS_Y = 0x00, 0x01
            BTN_LEFT, BTN_RIGHT = 0x110, 0x111

            def emit(ev_type: int, code: int, val: int) -> None:
                os.write(fd, struct.pack("llHHi", 0, 0, ev_type, code, val))

            def syn() -> None:
                emit(EV_SYN, 0, 0)

            sent = 0
            if cmd == "key_combo":
                parts = [p.strip().upper() for p in str(args.get("combo") or "").split("+") if p.strip()]
                codes = [_EVDEV_KEY_CODES.get(p) for p in parts]
                if codes and all(c is not None for c in codes):
                    for c in codes:
                        emit(EV_KEY, c, 1); syn(); sent += 1
                    for c in reversed(codes):
                        emit(EV_KEY, c, 0); syn(); sent += 1
                    return {"ok": True, "backend": "linux_kernel_uinput", "eventsSent": sent}

            elif cmd == "type_text":
                shift_chars = '~!@#$%^&*()_+{}|:"<>?'
                shift_map = {
                    '!': '1', '@': '2', '#': '3', '$': '4', '%': '5', '^': '6', '&': '7', '*': '8', '(': '9', ')': '0',
                    '_': '-', '+': '=', '{': '[', '}': ']', '|': '\\', ':': ';', '"': "'", '<': ',', '>': '.', '?': '/', '~': '`'
                }
                for ch in str(args.get("text") or ""):
                    if ch == "\n":
                        code, need_shift = _EVDEV_KEY_CODES["ENTER"], False
                    elif ch == "\t":
                        code, need_shift = _EVDEV_KEY_CODES["TAB"], False
                    elif ch == " ":
                        code, need_shift = _EVDEV_KEY_CODES["SPACE"], False
                    elif ch in shift_map:
                        code, need_shift = _EVDEV_KEY_CODES.get(shift_map[ch]), True
                    elif ch.isupper():
                        code, need_shift = _EVDEV_KEY_CODES.get(ch), True
                    else:
                        code, need_shift = _EVDEV_KEY_CODES.get(ch.upper()), ch in shift_chars
                    if code is None:
                        continue
                    if need_shift:
                        emit(EV_KEY, _EVDEV_KEY_CODES["SHIFT"], 1); syn()
                    emit(EV_KEY, code, 1); syn()
                    emit(EV_KEY, code, 0); syn()
                    if need_shift:
                        emit(EV_KEY, _EVDEV_KEY_CODES["SHIFT"], 0); syn()
                    sent += 2
                return {"ok": True, "backend": "linux_kernel_uinput", "eventsSent": sent}

            elif cmd == "mouse":
                x, y = int(args.get("x") or 0), int(args.get("y") or 0)
                act = str(args.get("action") or "move").lower()
                emit(EV_ABS, ABS_X, x); emit(EV_ABS, ABS_Y, y); syn(); sent += 1
                btn = BTN_RIGHT if act == "right_click" else BTN_LEFT
                if act == "drag":
                    ex, ey = int(args.get("endX") or x), int(args.get("endY") or y)
                    steps = max(2, min(int(args.get("steps") or 10), 30))
                    emit(EV_KEY, BTN_LEFT, 1); syn(); sent += 1
                    for i in range(1, steps + 1):
                        ix = int(x + (ex - x) * (i / steps))
                        iy = int(y + (ey - y) * (i / steps))
                        emit(EV_ABS, ABS_X, ix); emit(EV_ABS, ABS_Y, iy); syn(); sent += 1
                        time.sleep(0.01)
                    emit(EV_KEY, BTN_LEFT, 0); syn(); sent += 1
                    return {"ok": True, "backend": "linux_kernel_uinput", "eventsSent": sent}
                if act == "hold":
                    dur = max(0.05, min(float(args.get("durationMs") or 300) / 1000.0, 4.0))
                    emit(EV_KEY, BTN_LEFT, 1); syn(); sent += 1
                    time.sleep(dur)
                    emit(EV_KEY, BTN_LEFT, 0); syn(); sent += 1
                    return {"ok": True, "backend": "linux_kernel_uinput", "eventsSent": sent}
                clicks = 2 if act == "double_click" else (1 if act in {"click", "left_click", "right_click"} else 0)
                for _ in range(clicks):
                    emit(EV_KEY, btn, 1); syn()
                    emit(EV_KEY, btn, 0); syn()
                    sent += 2
                if act in {"scroll_up", "scroll_down"}:
                    emit(EV_REL, REL_WHEEL, 1 if act == "scroll_up" else -1); syn(); sent += 1
                return {"ok": True, "backend": "linux_kernel_uinput", "eventsSent": sent}
        except Exception:
            pass

    # Fallback only if /dev/uinput is not writable
    if shutil.which("ydotool"):
        if cmd == "type_text":
            text = str(args.get("text") or "")
            rc, _, _ = _run_cmd(["ydotool", "type", "--key-delay", "4", text], timeout=10.0)
            if rc == 0:
                return {"ok": True, "backend": "linux_ydotool_fallback", "eventsSent": len(text)}
        elif cmd == "key_combo":
            parts = [p.strip().upper() for p in str(args.get("combo") or "").split("+") if p.strip()]
            codes = [_EVDEV_KEY_CODES.get(p) for p in parts]
            if codes and all(c is not None for c in codes):
                seq = [f"{c}:1" for c in codes] + [f"{c}:0" for c in reversed(codes)]
                rc, _, _ = _run_cmd(["ydotool", "key", *seq], timeout=6.0)
                if rc == 0:
                    return {"ok": True, "backend": "linux_ydotool_fallback", "eventsSent": len(seq)}
        elif cmd == "mouse":
            x, y = int(args.get("x") or 0), int(args.get("y") or 0)
            act = str(args.get("action") or "move").lower()
            _run_cmd(["ydotool", "mousemove", "--absolute", "-x", str(x), "-y", str(y)], timeout=5.0)
            btn_map = {"click": "0xC0", "left_click": "0xC0", "right_click": "0xC1", "double_click": "0xC0"}
            if act in btn_map:
                repeats = 2 if act == "double_click" else 1
                rc = 0
                for _ in range(repeats):
                    rc, _, _ = _run_cmd(["ydotool", "click", btn_map[act]], timeout=5.0)
                if rc == 0:
                    return {"ok": True, "backend": "linux_ydotool_fallback", "eventsSent": repeats + 1}
            elif act in {"scroll_up", "scroll_down"}:
                delta = "2" if act == "scroll_up" else "-2"
                rc, _, _ = _run_cmd(["ydotool", "mousemove", "-w", "--", "0", delta], timeout=5.0)
                if rc == 0:
                    return {"ok": True, "backend": "linux_ydotool_fallback", "eventsSent": 2}
            else:
                return {"ok": True, "backend": "linux_ydotool_fallback", "eventsSent": 1}
    return None


def _char_to_keysym(ch: str) -> int:
    special = {"\n": 0xFF0D, "\r": 0xFF0D, "\t": 0xFF09, "\b": 0xFF08, " ": 0x0020}
    if ch in special:
        return special[ch]
    if Gdk is not None:
        try:
            ks = int(Gdk.unicode_to_keyval(ord(ch)))
            if ks > 0:
                return ks
        except Exception:
            pass
    o = ord(ch)
    return o if 0x20 <= o <= 0xFF else (0x01000000 | o)


def _dispatch_remotedesktop_input(session_handle: str, info: dict[str, Any], cmd: str, args: dict[str, Any]) -> dict[str, Any] | None:
    bus = _dbus_session_bus()
    if bus is None or Gio is None or GLib is None:
        return None
    try:
        proxy = Gio.DBusProxy.new_sync(
            bus, Gio.DBusProxyFlags.NONE, None,
            "org.freedesktop.portal.Desktop", "/org/freedesktop/portal/desktop",
            "org.freedesktop.portal.RemoteDesktop", None,
        )
    except Exception:
        return None

    events_sent = 0
    if cmd == "type_text":
        text = str(args.get("text") or "")
        for ch in text:
            ks = _char_to_keysym(ch)
            proxy.call_sync("NotifyKeyboardKeysym", GLib.Variant("(oa{sv}iu)", (session_handle, {}, ks, 1)), Gio.DBusCallFlags.NONE, 1500, None)
            proxy.call_sync("NotifyKeyboardKeysym", GLib.Variant("(oa{sv}iu)", (session_handle, {}, ks, 0)), Gio.DBusCallFlags.NONE, 1500, None)
            events_sent += 2
        return {"ok": True, "backend": "xdg_portal_remotedesktop", "sessionHandle": session_handle, "eventsSent": events_sent}

    if cmd == "key_combo":
        key_map = {
            "CTRL": 0xFFE3, "ALT": 0xFFE9, "SHIFT": 0xFFE1, "SUPER": 0xFFEB,
            "ENTER": 0xFF0D, "RETURN": 0xFF0D, "BACKSPACE": 0xFF08, "DELETE": 0xFFFF, "INSERT": 0xFF63,
            "TAB": 0xFF09, "ESC": 0xFF1B, "SPACE": 0x0020,
            "UP": 0xFF52, "DOWN": 0xFF54, "LEFT": 0xFF51, "RIGHT": 0xFF53,
            "HOME": 0xFF50, "END": 0xFF57, "PAGEUP": 0xFF55, "PAGEDOWN": 0xFF56,
            "F1": 0xFFBE, "F2": 0xFFBF, "F3": 0xFFC0, "F4": 0xFFC1, "F5": 0xFFC2, "F6": 0xFFC3,
            "F7": 0xFFC4, "F8": 0xFFC5, "F9": 0xFFC6, "F10": 0xFFC7, "F11": 0xFFC8, "F12": 0xFFC9,
        }
        parts = [p.strip().upper() for p in str(args.get("combo") or "").split("+") if p.strip()]
        syms = [key_map.get(p) or _char_to_keysym(p.lower() if len(p) == 1 else p[0]) for p in parts]
        for ks in syms:
            proxy.call_sync("NotifyKeyboardKeysym", GLib.Variant("(oa{sv}iu)", (session_handle, {}, ks, 1)), Gio.DBusCallFlags.NONE, 1500, None)
            events_sent += 1
        for ks in reversed(syms):
            proxy.call_sync("NotifyKeyboardKeysym", GLib.Variant("(oa{sv}iu)", (session_handle, {}, ks, 0)), Gio.DBusCallFlags.NONE, 1500, None)
            events_sent += 1
        return {"ok": True, "backend": "xdg_portal_remotedesktop", "sessionHandle": session_handle, "eventsSent": events_sent}

    if cmd == "mouse":
        streams = info.get("streams") or []
        stream_id = int(streams[0][0]) if streams and isinstance(streams[0], (list, tuple)) and len(streams[0]) > 0 else 0
        x = float(args.get("x") or 0)
        y = float(args.get("y") or 0)
        proxy.call_sync("NotifyPointerMotionAbsolute", GLib.Variant("(oa{sv}udd)", (session_handle, {}, stream_id, x, y)), Gio.DBusCallFlags.NONE, 1500, None)
        events_sent += 1
        action = str(args.get("action") or "move").lower()
        btn_code = 273 if action == "right_click" else 272
        clicks = 2 if action == "double_click" else (1 if action in {"click", "left_click", "right_click"} else 0)
        for _ in range(clicks):
            proxy.call_sync("NotifyPointerButton", GLib.Variant("(oa{sv}iu)", (session_handle, {}, btn_code, 1)), Gio.DBusCallFlags.NONE, 1500, None)
            proxy.call_sync("NotifyPointerButton", GLib.Variant("(oa{sv}iu)", (session_handle, {}, btn_code, 0)), Gio.DBusCallFlags.NONE, 1500, None)
            events_sent += 2
        if action in {"scroll_up", "scroll_down"}:
            steps = -1 if action == "scroll_up" else 1
            proxy.call_sync("NotifyPointerAxisDiscrete", GLib.Variant("(oa{sv}ui)", (session_handle, {}, 0, steps)), Gio.DBusCallFlags.NONE, 1500, None)
            events_sent += 1
        return {"ok": True, "backend": "xdg_portal_remotedesktop", "sessionHandle": session_handle, "eventsSent": events_sent}
    return None


_ATSPI_LOCK = threading.RLock()


def _compositor_selector(row: dict[str, Any] | None, args: dict[str, Any]) -> str:
    if row:
        if row.get("compositorId"):
            return str(row["compositorId"])
        if row.get("pid"):
            return str(row["pid"])
        if row.get("title"):
            return str(row["title"])
    if args.get("hwnd"):
        return str(args["hwnd"])
    return str(args.get("title") or args.get("app") or "").strip()


def _attach_screenshot_fallback(res: dict[str, Any], hwnd: int = 0) -> dict[str, Any]:
    try:
        grab = cmd_screen_grab({"hwnd": hwnd})
        res["fallbackScreenshot"] = {
            "captured": bool(grab.get("ok")),
            "backend": grab.get("backend", ""),
            "outputPath": grab.get("outputPath", ""),
            "width": grab.get("width", 0),
            "height": grab.get("height", 0),
            **({"error": grab["error"]} if not grab.get("ok") and grab.get("error") else {}),
        }
    except Exception as exc:
        res["fallbackScreenshot"] = {"captured": False, "error": str(exc)}
    return res


def _clipboard_set_text(text: str, t1: Any) -> str:
    """Write UTF-8 text to Wayland/X11 clipboard without shell injection."""
    if t1 is not None and hasattr(t1, "compositor"):
        res = t1.compositor.set_clipboard(text)
        if res.get("ok"):
            return "ultron_gnome_compositor"
    for cmd_args, label in (
        (["wl-copy"], "wl_copy"),
        (["xclip", "-selection", "clipboard"], "xclip"),
        (["xsel", "--clipboard", "--input"], "xsel"),
    ):
        if shutil.which(cmd_args[0]):
            try:
                proc = subprocess.run(
                    cmd_args,
                    input=text,
                    text=True,
                    stdout=subprocess.DEVNULL,
                    stderr=subprocess.DEVNULL,
                    start_new_session=True,
                    timeout=1.5,
                )
                if proc.returncode == 0:
                    return label
            except Exception:
                pass
    return ""


def cmd_window_or_input_action(cmd: str, args: dict[str, Any]) -> dict[str, Any]:
    dry_run = bool(args.get("dryRun"))
    t0 = time.perf_counter()
    want_ss_fallback = bool(args.get("screenshotFallback"))
    t1 = _get_tier1()

    if dry_run:
        if cmd in {"window_minimize", "window_maximize", "window_restore", "window_close_safe", "window_move_resize", "window_tile"}:
            hwnd = int(args.get("hwnd") or 0)
            row, _ = _find_window_acc(hwnd) if hwnd > 0 else (None, None)
            if not row and not str(args.get("title") or args.get("app") or "").strip():
                return {"ok": False, "dryRun": True, "command": cmd, "error": "Target window HWND not found."}
        if cmd == "focus":
            hwnd = int(args.get("hwnd") or 0)
            title = str(args.get("title") or args.get("app") or "").strip().lower()
            rows, _ = _collect_windows()
            matched = (next((r for r in rows if int(r["hwnd"]) == hwnd), None) if hwnd > 0 else None) or (
                next((r for r in rows if title and (title in str(r.get("title") or "").lower() or title in str(r.get("wmClass") or "").lower())), None)
            )
            if not matched:
                return {"ok": False, "dryRun": True, "command": cmd, "error": "Target window not found."}
        return {
            "ok": True,
            "dryRun": True,
            "command": cmd,
            "backend": "ultron_gnome_compositor",
            "dispatchLatencyMs": round((time.perf_counter() - t0) * 1000.0, 3),
        }

    if cmd == "focus":
        hwnd = int(args.get("hwnd") or 0)
        title = str(args.get("title") or args.get("app") or "").strip().lower()
        rows, acc_map = _collect_windows()
        target = None
        if hwnd > 0:
            target = next((r for r in rows if int(r["hwnd"]) == hwnd), None)
        elif title:
            target = next((r for r in rows if title in str(r.get("title") or "").lower() or title in str(r.get("wmClass") or "").lower() or title in str(r.get("app") or "").lower()), None)
        if not target:
            res = {"ok": False, "error": "Target window not found."}
            return _attach_screenshot_fallback(res) if want_ss_fallback else res
        if t1 is not None:
            comp_res = t1.compositor.focus_window(_compositor_selector(target, args))
            if comp_res.get("ok"):
                return {
                    "ok": True,
                    "backend": "ultron_gnome_compositor",
                    "focusedHwnd": int(target["hwnd"]),
                    "foregroundHwnd": int(target["hwnd"]),
                    "title": target["title"],
                    "dispatchLatencyMs": round((time.perf_counter() - t0) * 1000.0, 3),
                }
        acc = acc_map.get(int(target["hwnd"]))
        focused = False
        try:
            comp = acc.get_component_iface() if acc else None
            if comp is not None:
                focused = bool(comp.grab_focus())
        except Exception:
            focused = False
        if not focused and shutil.which("wmctrl") and str(target.get("title") or ""):
            rc_w, _, _ = _run_cmd(["wmctrl", "-a", str(target.get("title") or "")], timeout=3.0)
            if rc_w == 0:
                focused = True
        res = {
            "ok": focused,
            "backend": "linux_atspi2" if focused else "wayland_restricted",
            "focusedHwnd": int(target["hwnd"]) if focused else 0,
            "foregroundHwnd": int(target["hwnd"]) if focused else 0,
            "title": target["title"],
            **({} if focused else {"error": "Wayland compositor declined programmatic grab_focus and org.ultron.Compositor extension is not loaded."}),
        }
        return _attach_screenshot_fallback(res) if (not focused and want_ss_fallback) else res

    if cmd in {"window_minimize", "window_maximize", "window_restore", "window_move_resize", "window_close_safe", "window_tile"}:
        hwnd = int(args.get("hwnd") or 0)
        row, acc = _find_window_acc(hwnd)
        if not row and not str(args.get("title") or args.get("app") or "").strip():
            res = {"ok": False, "error": "Target window not found."}
            return _attach_screenshot_fallback(res) if want_ss_fallback else res
        selector = _compositor_selector(row, args)
        if t1 is not None:
            if cmd == "window_tile":
                mode = str(args.get("mode") or "left").strip().lower()
                cres = t1.compositor.tile_window(selector, mode)
                if cres.get("ok"):
                    return {**cres, "command": cmd, "hwnd": int((row or {}).get("hwnd") or hwnd), "dispatchLatencyMs": round((time.perf_counter() - t0) * 1000.0, 3)}
            elif cmd == "window_move_resize":
                x, y = int(args.get("x") or 0), int(args.get("y") or 0)
                w, h = int(args.get("width") or 1000), int(args.get("height") or 700)
                cres = t1.compositor.move_resize(selector, x, y, w, h)
                if cres.get("ok"):
                    return {**cres, "command": cmd, "hwnd": int((row or {}).get("hwnd") or hwnd), "dispatchLatencyMs": round((time.perf_counter() - t0) * 1000.0, 3)}
            else:
                act_map = {
                    "window_minimize": "minimize",
                    "window_maximize": "maximize",
                    "window_restore": "restore",
                    "window_close_safe": "close_safe",
                }
                cres = t1.compositor.manage_window(selector, act_map[cmd])
                if cres.get("ok"):
                    return {**cres, "command": cmd, "hwnd": int((row or {}).get("hwnd") or hwnd), "dispatchLatencyMs": round((time.perf_counter() - t0) * 1000.0, 3)}
        if not row:
            res = {"ok": False, "error": "Target window not found."}
            return _attach_screenshot_fallback(res) if want_ss_fallback else res
        if acc is not None:
            try:
                comp = acc.get_component_iface()
                if comp is not None:
                    comp.grab_focus()
            except Exception:
                pass
        combo_by_cmd = {
            "window_close_safe": "ALT+F4",
            "window_maximize": "ALT+F10",
            "window_minimize": "SUPER+H",
            "window_restore": "ALT+F10",
        }
        if cmd == "window_move_resize":
            x, y = int(args.get("x") or 0), int(args.get("y") or 0)
            w, h = int(args.get("width") or 1000), int(args.get("height") or 700)
            if shutil.which("wmctrl"):
                rc_w, _, _ = _run_cmd(["wmctrl", "-r", str(row.get("title") or ""), "-e", f"0,{x},{y},{w},{h}"], timeout=4.0)
                if rc_w == 0:
                    return {"ok": True, "backend": "linux_wmctrl", "command": cmd, "hwnd": hwnd, "bounds": {"x": x, "y": y, "width": w, "height": h}}
            res = {"ok": False, "command": cmd, "hwnd": hwnd, "error": "window_move_resize requires org.ultron.Compositor extension or wmctrl."}
            return _attach_screenshot_fallback(res, hwnd) if want_ss_fallback else res
        if cmd == "window_tile":
            res = {"ok": False, "command": cmd, "hwnd": hwnd, "error": "window_tile requires active org.ultron.Compositor GNOME Shell extension."}
            return _attach_screenshot_fallback(res, hwnd) if want_ss_fallback else res
        combo = combo_by_cmd.get(cmd)
        if combo:
            sess_handle, sess_info = _active_remotedesktop_session(args)
            if sess_handle and sess_info:
                rd_res = _dispatch_remotedesktop_input(sess_handle, sess_info, "key_combo", {"combo": combo})
                if rd_res and rd_res.get("ok"):
                    return {**rd_res, "command": cmd, "hwnd": hwnd}
            u_res = _dispatch_uinput_or_ydotool("key_combo", {"combo": combo})
            if u_res and u_res.get("ok"):
                return {**u_res, "command": cmd, "hwnd": hwnd}
        if not (os.environ.get("WAYLAND_DISPLAY") or os.environ.get("XDG_SESSION_TYPE") == "wayland") and shutil.which("wmctrl"):
            flag = {"window_close_safe": "-c", "window_maximize": "-b,add,maximized_vert,maximized_horz"}.get(cmd)
            if flag:
                rc, _, err = _run_cmd(["wmctrl", "-r", str(row.get("title") or ""), *(flag.split(","))], timeout=4.0)
                if rc == 0:
                    return {"ok": True, "backend": "x11_wmctrl", "command": cmd, "hwnd": hwnd}
        res = {"ok": False, "error": f"{cmd} requires org.ultron.Compositor extension, an active RemoteDesktop portal session, ydotool/uinput, or X11 wmctrl."}
        return _attach_screenshot_fallback(res, hwnd) if want_ss_fallback else res

    if cmd in {"type_text", "key_combo", "mouse"}:
        expected_hwnd = int(args.get("expectedHwnd") or 0)
        if expected_hwnd > 0:
            row, _ = _find_window_acc(expected_hwnd)
            if not row:
                res = {"ok": False, "eventsSent": 0, "error": f"Expected target window HWND {expected_hwnd} not found."}
                return _attach_screenshot_fallback(res, expected_hwnd) if want_ss_fallback else res
            if row.get("minimized"):
                res = {"ok": False, "eventsSent": 0, "error": f"Expected target window HWND {expected_hwnd} is minimized."}
                return _attach_screenshot_fallback(res, expected_hwnd) if want_ss_fallback else res
        sess_handle, sess_info = _active_remotedesktop_session(args)
        if sess_handle and sess_info:
            try:
                rd_res = _dispatch_remotedesktop_input(sess_handle, sess_info, cmd, args)
                if rd_res is not None:
                    return rd_res
            except Exception as exc:
                return {"ok": False, "eventsSent": 0, "backend": "xdg_portal_remotedesktop", "permissionRequired": True, "error": str(exc)}

        if cmd == "type_text":
            text = str(args.get("text") or "")
            use_paste = args.get("paste")
            wants_clipboard = (use_paste is True) or (use_paste is not False and (len(text) > 16 or any(ord(c) > 127 for c in text)))
            if wants_clipboard and text:
                clip_backend = _clipboard_set_text(text, t1)
                if clip_backend:
                    paste_res = _dispatch_uinput_or_ydotool("key_combo", {"combo": "CTRL+V"})
                    if paste_res and paste_res.get("ok"):
                        return {
                            "ok": True,
                            "backend": f"{clip_backend}+uinput_paste",
                            "clipboardBackend": clip_backend,
                            "eventsSent": int(paste_res.get("eventsSent") or 4),
                            "pastedChars": len(text),
                            "dispatchLatencyMs": round((time.perf_counter() - t0) * 1000.0, 3),
                        }

        u_res = _dispatch_uinput_or_ydotool(cmd, args)
        if u_res is not None:
            return u_res

        is_wayland = bool(os.environ.get("WAYLAND_DISPLAY") or os.environ.get("XDG_SESSION_TYPE") == "wayland")
        if not is_wayland and os.environ.get("DISPLAY") and shutil.which("xdotool"):
            if cmd == "type_text":
                rc, _, err = _run_cmd(["xdotool", "type", "--clearmodifiers", "--delay", "8", str(args.get("text") or "")], timeout=5.0)
                return {"ok": rc == 0, "backend": "x11_xdotool", "eventsSent": len(str(args.get("text") or "")) if rc == 0 else 0, **({"error": err} if rc != 0 else {})}
            if cmd == "mouse":
                x, y = int(args.get("x") or 0), int(args.get("y") or 0)
                act = str(args.get("action") or "move").lower()
                _run_cmd(["xdotool", "mousemove", "--sync", str(x), str(y)], timeout=4.0)
                btn = "3" if act == "right_click" else "1"
                if act in {"click", "left_click", "right_click", "double_click"}:
                    rc, _, err = _run_cmd(["xdotool", "click", "--repeat", "2" if act == "double_click" else "1", btn], timeout=4.0)
                    return {"ok": rc == 0, "backend": "x11_xdotool", "eventsSent": 2 if rc == 0 else 0, **({"error": err} if rc != 0 else {})}
                return {"ok": True, "backend": "x11_xdotool", "eventsSent": 1}

    return {
        "ok": False,
        "eventsSent": 0,
        "permissionRequired": bool(os.environ.get("WAYLAND_DISPLAY") or os.environ.get("XDG_SESSION_TYPE") == "wayland"),
        "error": f"Live '{cmd}' synthetic cross-window input is restricted by Wayland session security unless using AT-SPI uia_action, a granted RemoteDesktop portal session, or X11.",
    }


def cmd_context(args: dict[str, Any]) -> dict[str, Any]:
    limit = max(1, min(16, int(args.get("windowLimit") or 5)))
    rows, _ = _collect_windows()
    return {
        "ok": True,
        "backend": "linux_atspi2",
        "metrics": cmd_metrics({}),
        "windows": rows[:limit],
    }


def cmd_screen_ocr(args: dict[str, Any]) -> dict[str, Any]:
    """Upgrade 1b: Optional fast native screen OCR fallback for Electron/Canvas/custom UIs."""
    img_path = str(args.get("imagePath") or args.get("outputPath") or "").strip()
    if not img_path or not os.path.isfile(img_path):
        grab = cmd_screen_grab({"hwnd": int(args.get("hwnd") or 0)})
        if not grab.get("ok"):
            return grab
        img_path = str(grab.get("outputPath") or "")
    if shutil.which("tesseract"):
        lang = str(args.get("lang") or "eng+ben").strip()
        rc, out, err = _run_cmd(["tesseract", img_path, "stdout", "-l", lang], timeout=12.0)
        if rc != 0:
            rc, out, err = _run_cmd(["tesseract", img_path, "stdout"], timeout=12.0)
        if rc == 0:
            return {"ok": True, "backend": "native_tesseract_ocr", "imagePath": img_path, "text": out.strip()[:16000]}
        return {"ok": False, "backend": "native_tesseract_ocr", "imagePath": img_path, "error": err.strip()[:300]}
    return {"ok": False, "imagePath": img_path, "error": "tesseract binary not installed; use multimodal screenshot vision directly."}


def _infer_app_dbus_paths(bus_name: str, explicit_path: str = "") -> list[str]:
    if explicit_path:
        return [explicit_path]
    slashed = "/" + bus_name.strip(".").replace(".", "/")
    return [slashed, "/org/gtk/Application", "/org/freedesktop/Application"]


def _app_dbus_actions(bus: Any, action: str, args: dict[str, Any]) -> dict[str, Any]:
    app_filter = str(args.get("app") or args.get("busName") or "").strip()
    needle = app_filter.lower()
    if action in ("app_dbus_list", "dbus_app_list"):
        names_var = bus.call_sync(
            "org.freedesktop.DBus", "/org/freedesktop/DBus", "org.freedesktop.DBus", "ListNames",
            None, GLib.VariantType("(as)"), Gio.DBusCallFlags.NONE, 1500, None,
        )
        apps: list[dict[str, Any]] = []
        for name in names_var.unpack()[0]:
            if name.startswith(":") or name in ("org.freedesktop.DBus",):
                continue
            if needle and needle not in name.lower():
                continue
            for obj_path in _infer_app_dbus_paths(name):
                try:
                    desc = bus.call_sync(
                        name, obj_path, "org.gtk.Actions", "DescribeAll",
                        None, GLib.VariantType("(a{s(bgav)})"), Gio.DBusCallFlags.NONE, 400, None,
                    ).unpack()[0]
                    apps.append({
                        "busName": name,
                        "objectPath": obj_path,
                        "actionCount": len(desc),
                        "actions": sorted(desc.keys())[:30],
                    })
                    break
                except Exception:
                    continue
        return {"ok": True, "backend": "app_dbus_actions", "action": action, "count": len(apps), "apps": apps}

    bus_name = str(args.get("busName") or args.get("app") or "").strip()
    if not bus_name or "." not in bus_name:
        if bus_name:
            names_var = bus.call_sync(
                "org.freedesktop.DBus", "/org/freedesktop/DBus", "org.freedesktop.DBus", "ListNames",
                None, GLib.VariantType("(as)"), Gio.DBusCallFlags.NONE, 1200, None,
            )
            low = bus_name.lower()
            bus_name = next((n for n in names_var.unpack()[0] if not n.startswith(":") and low in n.lower()), bus_name)
    if not bus_name or "." not in bus_name:
        return {"ok": False, "backend": "app_dbus_actions", "error": "Target D-Bus application busName is required."}

    explicit_path = str(args.get("objectPath") or "").strip()
    if action in ("app_dbus_actions", "dbus_app_actions"):
        for obj_path in _infer_app_dbus_paths(bus_name, explicit_path):
            try:
                desc = bus.call_sync(
                    bus_name, obj_path, "org.gtk.Actions", "DescribeAll",
                    None, GLib.VariantType("(a{s(bgav)})"), Gio.DBusCallFlags.NONE, 1200, None,
                ).unpack()[0]
                parsed = {
                    k: {"enabled": bool(v[0]), "paramType": str(v[1]), "stateCount": len(v[2])}
                    for k, v in desc.items()
                }
                return {"ok": True, "backend": "app_dbus_actions", "busName": bus_name, "objectPath": obj_path, "actions": parsed}
            except Exception:
                continue
        return {"ok": False, "backend": "app_dbus_actions", "busName": bus_name, "error": "org.gtk.Actions not exposed on target bus name."}

    act_name = str(args.get("actionName") or args.get("target") or "").strip()
    if not act_name:
        return {"ok": False, "backend": "app_dbus_actions", "error": "actionName is required for app_dbus_activate."}
    raw_param = args.get("param") if args.get("param") is not None else args.get("value")
    params_list = []
    if raw_param is not None and raw_param != "":
        if isinstance(raw_param, bool):
            params_list.append(GLib.Variant("b", raw_param))
        elif isinstance(raw_param, int):
            params_list.append(GLib.Variant("i", raw_param))
        else:
            params_list.append(GLib.Variant("s", str(raw_param)))
    if bool(args.get("dryRun")):
        return {
            "ok": True, "dryRun": True, "backend": "app_dbus_actions",
            "busName": bus_name, "actionName": act_name, "paramCount": len(params_list),
        }
    last_err = ""
    for obj_path in _infer_app_dbus_paths(bus_name, explicit_path):
        for iface in ("org.gtk.Actions", "org.freedesktop.Application"):
            method = "Activate" if iface == "org.gtk.Actions" else "ActivateAction"
            try:
                bus.call_sync(
                    bus_name, obj_path, iface, method,
                    GLib.Variant("(sava{sv})", (act_name, params_list, {})),
                    None, Gio.DBusCallFlags.NONE, 1500, None,
                )
                return {
                    "ok": True, "backend": "app_dbus_actions", "interface": iface,
                    "busName": bus_name, "objectPath": obj_path, "actionName": act_name,
                }
            except Exception as exc:
                last_err = str(exc)[:200]
                continue
    return {"ok": False, "backend": "app_dbus_actions", "busName": bus_name, "actionName": act_name, "error": last_err or "Activate failed."}


def cmd_dbus_native(args: dict[str, Any]) -> dict[str, Any]:
    """Direct Ubuntu built-in D-Bus / PipeWire API access (<20ms, zero external CLI wrappers)."""
    action = str(args.get("action") or "").strip().lower()
    if action in ("volume_get", "volume_set", "volume_delta", "mute", "unmute", "toggle_mute"):
        vol_action = "get" if action == "volume_get" else ("set" if action == "volume_set" else action)
        return cmd_audio_volume({
            "action": vol_action,
            "level": args.get("level") if args.get("level") is not None else args.get("percent"),
            "delta": args.get("delta"),
            "app": args.get("app") or args.get("player") or "",
            "dryRun": bool(args.get("dryRun")),
        })
    if action in ("play_pause", "next", "prev", "previous", "mpris_play_pause", "mpris_next", "mpris_prev", "mpris_status"):
        m_act = action[6:] if action.startswith("mpris_") else action
        if bool(args.get("dryRun")):
            return {"ok": True, "dryRun": True, "backend": "mpris_dbus_native", "action": m_act, "player": args.get("player") or ""}
        return cmd_mpris({"action": m_act, "player": args.get("player") or ""})
    if action == "brightness":
        action = "brightness_set" if args.get("percent") is not None else "brightness_get"
    elif action == "power_profile":
        action = "power_profile_set" if args.get("profile") else "power_profile_get"

    if Gio is None or GLib is None:
        return {"ok": False, "error": "PyGObject Gio/GLib D-Bus bindings not available."}
    t1 = _get_tier1()
    try:
        if action == "notify":
            bus = Gio.bus_get_sync(Gio.BusType.SESSION, None)
            title = str(args.get("title") or "ULTRON")[:120]
            body = str(args.get("body") or "")[:500]
            res = bus.call_sync(
                "org.freedesktop.Notifications", "/org/freedesktop/Notifications",
                "org.freedesktop.Notifications", "Notify",
                GLib.Variant("(susssasa{sv}i)", ("ULTRON", 0, "", title, body, [], {}, 5000)),
                None, Gio.DBusCallFlags.NONE, 3000, None
            )
            return {"ok": True, "backend": "ubuntu_dbus_native", "action": action, "notificationId": int(res.unpack()[0])}
        if action == "brightness_get":
            bus = Gio.bus_get_sync(Gio.BusType.SESSION, None)
            for dest, obj, iface, prop in (
                ("org.gnome.SettingsDaemon.Power", "/org/gnome/SettingsDaemon/Power", "org.gnome.SettingsDaemon.Power.Screen", "Brightness"),
                ("org.gnome.Shell.Brightness", "/org/gnome/Shell/Brightness", "org.gnome.Shell.Brightness", "Brightness"),
            ):
                try:
                    res = bus.call_sync(
                        dest, obj, "org.freedesktop.DBus.Properties", "Get",
                        GLib.Variant("(ss)", (iface, prop)), None, Gio.DBusCallFlags.NONE, 1500, None,
                    )
                    return {"ok": True, "backend": "ubuntu_dbus_native", "action": action, "brightness": int(round(float(res.unpack()[0])))}
                except Exception:
                    continue
            bl_root = Path("/sys/class/backlight")
            if bl_root.is_dir():
                for entry in sorted(bl_root.iterdir()):
                    cur = int((entry / "brightness").read_text(encoding="utf-8").strip())
                    mx = max(1, int((entry / "max_brightness").read_text(encoding="utf-8").strip()))
                    return {"ok": True, "backend": "linux_sysfs_backlight", "action": action, "device": entry.name, "brightness": round((cur / mx) * 100)}
            return {"ok": False, "backend": "ubuntu_dbus_native", "action": action, "error": "No screen brightness interface found."}
        if action == "brightness_set":
            pct = max(5, min(100, int(args.get("percent") or 50)))
            bus = Gio.bus_get_sync(Gio.BusType.SESSION, None)
            for dest, obj, iface, prop, val in (
                ("org.gnome.SettingsDaemon.Power", "/org/gnome/SettingsDaemon/Power", "org.gnome.SettingsDaemon.Power.Screen", "Brightness", GLib.Variant("i", pct)),
                ("org.gnome.Shell.Brightness", "/org/gnome/Shell/Brightness", "org.gnome.Shell.Brightness", "Brightness", GLib.Variant("d", float(pct))),
            ):
                try:
                    bus.call_sync(
                        dest, obj, "org.freedesktop.DBus.Properties", "Set",
                        GLib.Variant("(ssv)", (iface, prop, val)), None, Gio.DBusCallFlags.NONE, 1500, None,
                    )
                    return {"ok": True, "backend": "ubuntu_dbus_native", "action": action, "brightness": pct}
                except Exception:
                    continue
            return {"ok": False, "backend": "ubuntu_dbus_native", "action": action, "error": "Screen brightness D-Bus set failed."}
        if action == "network_state":
            bus = Gio.bus_get_sync(Gio.BusType.SYSTEM, None)
            res = bus.call_sync(
                "org.freedesktop.NetworkManager", "/org/freedesktop/NetworkManager",
                "org.freedesktop.DBus.Properties", "Get",
                GLib.Variant("(ss)", ("org.freedesktop.NetworkManager", "State")),
                None, Gio.DBusCallFlags.NONE, 3000, None
            )
            return {"ok": True, "backend": "ubuntu_dbus_native", "action": action, "nmState": int(res.unpack()[0])}
        if action == "network_details" and t1 is not None:
            return {**t1.os_api.network_details_dbus(), "action": action}
        if action == "wifi_scan" and t1 is not None:
            return {**t1.os_api.wifi_scan_dbus(), "action": action}
        if action in ("power_profile_get", "power_profile_set") and t1 is not None:
            prof = t1.os_api.power_profile_dbus(str(args.get("profile") or "") if action == "power_profile_set" else None)
            return {"ok": bool(prof), "backend": "ubuntu_dbus_native", "action": action, "powerProfile": prof}
        if action in ("acpi_status", "conservation_mode", "rapid_charge", "usb_charging", "fan_mode", "fn_lock", "platform_profile") and t1 is not None:
            if action == "acpi_status":
                return {**t1.acpi.status(), "action": action}
            val = args.get("value")
            if val is None:
                val = args.get("enabled") if args.get("enabled") is not None else (args.get("profile") if args.get("profile") is not None else args.get("mode"))
            if val is None and action in ("conservation_mode", "rapid_charge", "usb_charging", "fn_lock"):
                return {**t1.acpi.status(), "action": action}
            return t1.acpi.set_feature(action, val, dry_run=bool(args.get("dryRun")))
        if action in ("app_dbus_list", "dbus_app_list", "app_dbus_actions", "dbus_app_actions", "app_dbus_activate", "dbus_app_activate"):
            bus = Gio.bus_get_sync(Gio.BusType.SESSION, None)
            return _app_dbus_actions(bus, action, args)
        return {"ok": False, "error": f"Unsupported native D-Bus action: {action}."}
    except Exception as exc:
        return {"ok": False, "backend": "ubuntu_dbus_native", "action": action, "error": str(exc)[:300]}


def cmd_compositor_status(_args: dict[str, Any]) -> dict[str, Any]:
    t1 = _get_tier1()
    if t1 is None:
        return {"ok": False, "error": "Tier1NervousSystem unavailable."}
    return t1.compositor.ping()


def cmd_workspaces(args: dict[str, Any]) -> dict[str, Any]:
    t1 = _get_tier1()
    if t1 is None:
        return {"ok": False, "error": "Tier1NervousSystem unavailable."}
    action = str(args.get("action") or "list").strip().lower()
    if action == "switch":
        return t1.compositor.switch_workspace(int(args.get("index") or 0))
    if action == "move_window":
        sel = str(args.get("selector") or args.get("hwnd") or args.get("title") or "focused")
        return t1.compositor.move_to_workspace(sel, int(args.get("index") or 0))
    return t1.compositor.get_workspaces()


def cmd_mpris(args: dict[str, Any]) -> dict[str, Any]:
    t1 = _get_tier1()
    if t1 is None:
        return {"ok": False, "error": "Tier1NervousSystem unavailable."}
    return t1.mpris.execute(args)


def cmd_inotify_status(_args: dict[str, Any]) -> dict[str, Any]:
    t1 = _get_tier1(start_bg=True)
    if t1 is None:
        return {"ok": False, "error": "Tier1NervousSystem unavailable."}
    return t1.inotify.status()


def cmd_inotify_events(args: dict[str, Any]) -> dict[str, Any]:
    t1 = _get_tier1(start_bg=True)
    if t1 is None:
        return {"ok": False, "error": "Tier1NervousSystem unavailable."}
    evs = t1.inotify.recent_events(limit=int(args.get("limit") or 25), scope=str(args.get("scope") or ""))
    return {"ok": True, "backend": "linux_kernel_inotify", "count": len(evs), "events": evs}


def cmd_file_index_search(args: dict[str, Any]) -> dict[str, Any]:
    t1 = _get_tier1(start_bg=True)
    if t1 is None:
        return {"ok": False, "error": "Tier1NervousSystem unavailable."}
    rows = t1.inotify.search_index(
        query=str(args.get("query") or ""),
        scope=str(args.get("scope") or "profile"),
        limit=int(args.get("limit") or 20),
    )
    return {"ok": True, "backend": "linux_kernel_inotify_index", "count": len(rows), "files": rows}


def cmd_nervous_status(_args: dict[str, Any]) -> dict[str, Any]:
    t1 = _get_tier1(start_bg=True)
    pw = _get_pw_pulse()
    return {
        "ok": True,
        "tier1": t1.status() if t1 is not None else {"ok": False},
        "audio": {"libpulseAvailable": bool(pw and pw.available)},
    }


def cmd_enable_events(args: dict[str, Any]) -> dict[str, Any]:
    global _STDIO_EVENTS_ENABLED
    _STDIO_EVENTS_ENABLED = bool(args.get("enabled", True))
    t1 = _get_tier1(start_bg=True)
    return {"ok": True, "stdioEventsEnabled": _STDIO_EVENTS_ENABLED, "tier1Running": bool(t1 is not None)}


DISPATCH: dict[str, Any] = {
    "enable_events": cmd_enable_events,
    "metrics": cmd_metrics,
    "power": cmd_power,
    "windows": cmd_windows,
    "context": cmd_context,
    "uia_tree": cmd_uia_tree,
    "uia_read_text": cmd_uia_read_text,
    "uia_action": cmd_uia_action,
    "uia_invoke": lambda a: cmd_uia_action({**a, "action": "invoke"}),
    "uia_toggle": lambda a: cmd_uia_action({**a, "action": "toggle"}),
    "uia_select": lambda a: cmd_uia_action({**a, "action": "select"}),
    "uia_expand": lambda a: cmd_uia_action({**a, "action": "expand"}),
    "uia_collapse": lambda a: cmd_uia_action({**a, "action": "collapse"}),
    "uia_set_text": lambda a: cmd_uia_action({**a, "action": "set_text"}),
    "desktop_events": cmd_desktop_events,
    "portal_status": cmd_portal_status,
    "portal_screencast_session": cmd_portal_screencast_session,
    "portal_remotedesktop_session": cmd_portal_remotedesktop_session,
    "screen_grab": cmd_screen_grab,
    "screen_ocr": cmd_screen_ocr,
    "dbus_native": cmd_dbus_native,
    "compositor_status": cmd_compositor_status,
    "workspaces": cmd_workspaces,
    "workspace_switch": lambda a: cmd_workspaces({**a, "action": "switch"}),
    "workspace_move_window": lambda a: cmd_workspaces({**a, "action": "move_window"}),
    "mpris": cmd_mpris,
    "inotify_status": cmd_inotify_status,
    "inotify_events": cmd_inotify_events,
    "file_index_search": cmd_file_index_search,
    "nervous_status": cmd_nervous_status,
    "hardware_drivers": cmd_hardware_drivers,
    "serial_ports": cmd_serial_ports,
    "audio_devices": cmd_audio_devices,
    "audio_volume": cmd_audio_volume,
    "audio_app_list": cmd_audio_app_list,
    "audio_app_volume": cmd_audio_app_volume,
    "audio_duck": cmd_audio_duck,
    "audio_unduck": lambda a: cmd_audio_duck({**a, "action": "unduck"}),
    "audio_capture": cmd_mic_capture,
    "volume_key": cmd_volume_key,
    "mic_capture": cmd_mic_capture,
    "camera_devices": cmd_camera_devices,
    "camera_capture": cmd_camera_capture,
    "processes": cmd_processes,
    "release_inputs": cmd_release_inputs,
    "release_all": cmd_release_inputs,
    "benchmark_input": cmd_benchmark_input,
}


_FAST_PARALLEL_CMDS = frozenset({
    "enable_events", "power", "dbus_native", "compositor_status", "workspaces", "workspace_switch",
    "workspace_move_window", "mpris", "inotify_status", "inotify_events",
    "file_index_search", "nervous_status", "audio_devices", "audio_volume",
    "audio_app_list", "audio_app_volume", "audio_duck", "audio_unduck",
    "volume_key", "processes", "window_tile",
})


def execute_request(command: str, args: dict[str, Any] | None = None) -> dict[str, Any]:
    cmd = str(command or "").strip().lower().replace("-", "_")
    payload = args if isinstance(args, dict) else {}
    handler = DISPATCH.get(cmd)
    if handler is not None:
        if cmd in _FAST_PARALLEL_CMDS:
            return handler(payload)
        with _ATSPI_LOCK:
            return handler(payload)
    if cmd in {"focus", "window_minimize", "window_maximize", "window_restore", "window_move_resize", "window_close_safe", "window_tile", "type_text", "key_combo", "mouse"}:
        if cmd in _FAST_PARALLEL_CMDS:
            return cmd_window_or_input_action(cmd, payload)
        with _ATSPI_LOCK:
            return cmd_window_or_input_action(cmd, payload)
    return {"ok": False, "error": f"Unsupported Linux native command: {command}"}


def _write_stdio_json(payload: dict[str, Any]) -> None:
    line = json.dumps(payload) + "\n"
    with _STDOUT_LOCK:
        sys.stdout.write(line)
        sys.stdout.flush()


def main(argv: list[str]) -> int:
    if len(argv) >= 1 and argv[0] == "--stdio":
        if os.environ.get("ULTRON_DISABLE_TIER1_BG") != "1":
            t1_bg = _get_tier1(start_bg=True)
            if t1_bg is not None:
                t1_bg.start_unix_socket(execute_request)
        pool = ThreadPoolExecutor(max_workers=4, thread_name_prefix="ultron-stdio")
        serial_lock = threading.Lock()

        def handle_line(raw_line: str) -> None:
            req_id: Any = None
            try:
                req = json.loads(raw_line)
                req_id = req.get("id")
                cmd = req.get("command") or req.get("cmd") or ""
                args = req.get("args") if isinstance(req.get("args"), dict) else req
                norm_cmd = str(cmd or "").strip().lower().replace("-", "_")
                if norm_cmd in _FAST_PARALLEL_CMDS and req_id is not None:
                    res = execute_request(cmd, args)
                else:
                    with serial_lock:
                        res = execute_request(cmd, args)
                if req_id is not None:
                    res = {"id": req_id, **res}
                _write_stdio_json(res)
            except Exception as exc:
                err_payload: dict[str, Any] = {"ok": False, "error": str(exc)}
                if req_id is not None:
                    err_payload["id"] = req_id
                _write_stdio_json(err_payload)

        try:
            for line in sys.stdin:
                raw = line.strip()
                if not raw:
                    continue
                try:
                    preview = json.loads(raw)
                    has_id = preview.get("id") is not None
                except Exception:
                    has_id = False
                if has_id:
                    pool.submit(handle_line, raw)
                else:
                    handle_line(raw)
        finally:
            pool.shutdown(wait=True)
            if _TIER1_NERVOUS is not None:
                _TIER1_NERVOUS.stop()
            if _PW_PULSE is not None:
                _PW_PULSE.close()
        return 0

    if not argv:
        print(json.dumps(cmd_metrics({})))
        return 0

    cmd = argv[0]
    args: dict[str, Any] = {}
    if cmd in ("uia-tree", "uia_tree") and len(argv) >= 2:
        args["hwnd"] = int(argv[1])
    elif cmd in ("screen-grab", "screen_grab") and len(argv) >= 2:
        if argv[1]:
            args["outputPath"] = argv[1]
        if len(argv) >= 3 and str(argv[2]).strip():
            args["hwnd"] = int(argv[2])
    elif cmd in ("hardware-drivers", "hardware_drivers") and len(argv) >= 2:
        args["filter"] = argv[1]
    elif cmd in ("audio-devices", "audio_devices") and len(argv) >= 2:
        args["flow"] = argv[1]
    elif cmd in ("release-inputs", "release_inputs") and len(argv) >= 2:
        args["target"] = argv[1]
    print(json.dumps(execute_request(cmd, args)))
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))

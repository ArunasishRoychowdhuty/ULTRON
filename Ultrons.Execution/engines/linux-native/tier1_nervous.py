"""ULTRON Tier 1 Direct OS / App Nervous System (0-15ms).

Provides persistent zero-spawn Linux kernel, D-Bus, MPRIS, GNOME Compositor,
and /proc interfaces inside linux_agent.py:
- Kernel inotify (libc.inotify_init1) zero-polling watcher + live file index
- org.ultron.Compositor D-Bus client & live WindowFocused/Changed signals
- org.mpris.MediaPlayer2.* raw Gio.DBus media discovery, control, and events
- Direct D-Bus NetworkManager, PowerProfiles, Brightness, Notifications, UPower
- Zero-spawn /proc process reader with CPU delta and UID session checks
"""
from __future__ import annotations

import ctypes
import hashlib
import json
import os
import re
import selectors
import shutil
import socket
import sqlite3
import subprocess
import tempfile
import threading
import time
from collections import deque
from pathlib import Path
from typing import Any, Callable

try:
    import gi  # type: ignore
    for _ns, _ver in (("Gio", "2.0"), ("GLib", "2.0"), ("Atspi", "2.0")):
        try:
            gi.require_version(_ns, _ver)
        except Exception:
            pass
    from gi.repository import Gio as _Gio, GLib as _GLib  # type: ignore
    Gio = _Gio
    GLib = _GLib
    try:
        from gi.repository import Atspi as _Atspi  # type: ignore
        Atspi = _Atspi
    except Exception:
        Atspi = None
except Exception:
    Gio = None
    GLib = None
    Atspi = None

# Linux x86_64 inotify constants
_IN_CLOSE_WRITE = 0x00000008
_IN_MOVED_FROM = 0x00000040
_IN_MOVED_TO = 0x00000080
_IN_CREATE = 0x00000100
_IN_DELETE = 0x00000200
_IN_DELETE_SELF = 0x00000400
_IN_ONLYDIR = 0x01000000
_IN_DONT_FOLLOW = 0x02000000
_IN_ISDIR = 0x40000000
_INOTIFY_WATCH_MASK = (
    _IN_CLOSE_WRITE
    | _IN_MOVED_FROM
    | _IN_MOVED_TO
    | _IN_CREATE
    | _IN_DELETE
    | _IN_DELETE_SELF
    | _IN_ONLYDIR
    | _IN_DONT_FOLLOW
)
_IGNORE_DIRS = frozenset({
    ".git", "node_modules", ".venv", "__pycache__", "graphify-out",
    ".cache", "captures", ".pytest_cache", "dist", "build",
})
_TRANSIENT_EXTS = (".crdownload", ".part", ".tmp", ".swp", ".swx", ".lock")
_SENSITIVE_NAMES = (".env", "id_rsa", "id_ed25519")
_MAX_INOTIFY_WATCHES = 1800
_MAX_INDEX_FILES = 15000


def _is_ignored_dir(name: str) -> bool:
    return name in _IGNORE_DIRS or (name.startswith(".") and name not in (".config",))


def _is_transient_or_sensitive_file(name: str) -> bool:
    low = name.lower()
    if not low or low.startswith("~$") or low.startswith(".goutputstream"):
        return True
    if any(low.endswith(ext) for ext in _TRANSIENT_EXTS):
        return True
    if low in _SENSITIVE_NAMES or low.startswith(".env.") or low.endswith((".pem", ".key", ".pfx", ".p12")):
        return True
    return False


def _default_fts_db_path() -> Path:
    data_dir = os.environ.get("ULTRON_DATA_DIR")
    if data_dir:
        return Path(data_dir).resolve() / "inotify-fts5.sqlite"
    xdg = os.environ.get("XDG_DATA_HOME") or str(Path.home() / ".local" / "share")
    return Path(xdg) / "ultron" / "inotify-fts5.sqlite"


_RUST_FAST_LIB: Any = None
_RUST_FAST_LOADED = False


def _load_rust_fast() -> Any:
    global _RUST_FAST_LIB, _RUST_FAST_LOADED
    if _RUST_FAST_LOADED:
        return _RUST_FAST_LIB
    _RUST_FAST_LOADED = True
    so_path = Path(__file__).resolve().parents[1] / "native-fast" / "libultron_fast.so"
    if so_path.is_file():
        try:
            lib = ctypes.CDLL(str(so_path))
            lib.ultron_inotify_drain.argtypes = [ctypes.c_int, ctypes.c_void_p, ctypes.c_int]
            lib.ultron_inotify_drain.restype = ctypes.c_int
            lib.ultron_scan_proc_full.argtypes = [ctypes.c_void_p, ctypes.c_int]
            lib.ultron_scan_proc_full.restype = ctypes.c_int
            _RUST_FAST_LIB = lib
        except Exception:
            _RUST_FAST_LIB = None
    return _RUST_FAST_LIB


class InotifyWatcher:
    """Kernel inotify recursive watcher + SQLite FTS5 & live in-memory file index (zero polling)."""

    def __init__(
        self,
        roots: list[tuple[str, Path]] | None = None,
        on_event: Callable[[str, dict[str, Any]], None] | None = None,
        db_path: Path | None = None,
    ) -> None:
        self._on_event = on_event
        self._lock = threading.RLock()
        self._libc: Any = None
        self._fd: int = -1
        self._io_source_id: int = 0
        self._wd_to_path: dict[int, tuple[str, Path]] = {}
        self._path_to_wd: dict[Path, int] = {}
        self._index: dict[str, dict[str, Any]] = {}
        self._recent_events: deque[dict[str, Any]] = deque(maxlen=120)
        self._roots: list[tuple[str, Path]] = roots if roots is not None else self._default_roots()
        self._db_path = db_path or _default_fts_db_path()
        self._db: sqlite3.Connection | None = None
        self._started = False
        self._last_error = ""

    def _init_fts5(self) -> None:
        if os.environ.get("ULTRON_DISABLE_INOTIFY_FTS5") == "1":
            return
        try:
            self._db_path.parent.mkdir(parents=True, exist_ok=True)
            conn = sqlite3.connect(str(self._db_path), check_same_thread=False)
            conn.execute("PRAGMA journal_mode=WAL")
            conn.execute("PRAGMA synchronous=NORMAL")
            conn.execute("CREATE VIRTUAL TABLE IF NOT EXISTS file_index USING fts5(path UNINDEXED, scope UNINDEXED, name, directory UNINDEXED, size UNINDEXED, modified UNINDEXED, tokenize='unicode61')")
            conn.execute("DELETE FROM file_index")
            conn.commit()
            self._db = conn
        except Exception:
            self._db = None

    @staticmethod
    def _default_roots() -> list[tuple[str, Path]]:
        home = Path.home()
        app_root = Path(__file__).resolve().parents[3]
        candidates = [
            ("downloads", home / "Downloads"),
            ("desktop", home / "Desktop"),
            ("documents", home / "Documents"),
            ("ultron", app_root),
        ]
        extra = os.environ.get("ULTRON_INOTIFY_DIRS", "").strip()
        if extra:
            for i, p in enumerate(extra.split(os.pathsep)):
                if p.strip():
                    candidates.append((f"custom_{i}", Path(p.strip()).expanduser()))
        seen: set[Path] = set()
        out: list[tuple[str, Path]] = []
        for scope, path in candidates:
            try:
                resolved = path.resolve()
            except Exception:
                continue
            if resolved in seen or not resolved.is_dir():
                continue
            seen.add(resolved)
            out.append((scope, resolved))
        return out

    def _load_libc(self) -> Any:
        if self._libc is not None:
            return self._libc
        libc = ctypes.CDLL("libc.so.6", use_errno=True)
        libc.inotify_init1.argtypes = [ctypes.c_int]
        libc.inotify_init1.restype = ctypes.c_int
        libc.inotify_add_watch.argtypes = [ctypes.c_int, ctypes.c_char_p, ctypes.c_uint32]
        libc.inotify_add_watch.restype = ctypes.c_int
        libc.inotify_rm_watch.argtypes = [ctypes.c_int, ctypes.c_int]
        libc.inotify_rm_watch.restype = ctypes.c_int
        self._libc = libc
        return libc

    def start(self, attach_glib: bool = True) -> dict[str, Any]:
        with self._lock:
            if self._started and self._fd >= 0:
                return self.status()
            try:
                libc = self._load_libc()
                flags = os.O_NONBLOCK | getattr(os, "O_CLOEXEC", 0o2000000)
                fd = int(libc.inotify_init1(flags))
                if fd < 0:
                    err = ctypes.get_errno()
                    self._last_error = f"inotify_init1 failed (errno={err})"
                    return self.status()
                self._fd = fd
                self._started = True
                self._init_fts5()
                for scope, root in self._roots:
                    self._add_tree(scope, root, max_depth=4)
                if self._db is not None:
                    try:
                        self._db.commit()
                    except Exception:
                        pass
                if attach_glib and GLib is not None:
                    self._io_source_id = GLib.io_add_watch(
                        self._fd,
                        GLib.PRIORITY_DEFAULT,
                        GLib.IOCondition.IN | GLib.IOCondition.ERR | GLib.IOCondition.HUP,
                        self._on_glib_io,
                    )
                self._last_error = ""
            except Exception as exc:
                self._last_error = str(exc)
            return self.status()

    def stop(self) -> None:
        with self._lock:
            if self._io_source_id and GLib is not None:
                try:
                    GLib.source_remove(self._io_source_id)
                except Exception:
                    pass
                self._io_source_id = 0
            if self._fd >= 0:
                try:
                    os.close(self._fd)
                except Exception:
                    pass
                self._fd = -1
            self._wd_to_path.clear()
            self._path_to_wd.clear()
            if self._db is not None:
                try:
                    self._db.close()
                except Exception:
                    pass
                self._db = None
            self._started = False

    def _add_watch_dir(self, scope: str, dir_path: Path) -> int:
        if self._fd < 0 or len(self._wd_to_path) >= _MAX_INOTIFY_WATCHES:
            return -1
        if dir_path in self._path_to_wd or dir_path.is_symlink():
            return self._path_to_wd.get(dir_path, -1)
        wd = int(self._libc.inotify_add_watch(self._fd, os.fsencode(dir_path), _INOTIFY_WATCH_MASK))
        if wd >= 0:
            self._wd_to_path[wd] = (scope, dir_path)
            self._path_to_wd[dir_path] = wd
        return wd

    def _add_tree(self, scope: str, root: Path, max_depth: int = 4) -> None:
        stack: list[tuple[Path, int]] = [(root, 0)]
        while stack:
            cur, depth = stack.pop()
            if cur.is_symlink() or not cur.is_dir():
                continue
            self._add_watch_dir(scope, cur)
            try:
                with os.scandir(cur) as it:
                    for ent in it:
                        if ent.is_symlink():
                            continue
                        if ent.is_dir(follow_symlinks=False):
                            if depth < max_depth and not _is_ignored_dir(ent.name):
                                stack.append((Path(ent.path), depth + 1))
                        elif ent.is_file(follow_symlinks=False) and not _is_transient_or_sensitive_file(ent.name):
                            self._index_add(scope, ent.path, ent.name, ent.stat(follow_symlinks=False))
            except Exception:
                continue

    def _index_add(self, scope: str, full_path: str, name: str, st: os.stat_result | None = None) -> None:
        if len(self._index) >= _MAX_INDEX_FILES and full_path not in self._index:
            return
        if st is None:
            try:
                st = os.lstat(full_path)
            except Exception:
                return
        self._index[full_path] = {
            "scope": scope,
            "name": name,
            "lowerName": name.lower(),
            "path": full_path,
            "size": int(st.st_size),
            "modified": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(st.st_mtime)),
            "mtime": float(st.st_mtime),
        }
        if self._db is not None:
            try:
                self._db.execute("DELETE FROM file_index WHERE path = ?", (full_path,))
                self._db.execute(
                    "INSERT INTO file_index(path, scope, name, directory, size, modified) VALUES (?, ?, ?, ?, ?, ?)",
                    (full_path, scope, name, str(Path(full_path).parent), int(st.st_size), self._index[full_path]["modified"]),
                )
            except Exception:
                pass

    def _index_remove(self, full_path: str, is_dir: bool = False) -> None:
        self._index.pop(full_path, None)
        if self._db is not None:
            try:
                if is_dir:
                    self._db.execute("DELETE FROM file_index WHERE path = ? OR path LIKE ?", (full_path, full_path.rstrip(os.sep) + os.sep + "%"))
                else:
                    self._db.execute("DELETE FROM file_index WHERE path = ?", (full_path,))
            except Exception:
                pass
        if is_dir:
            prefix = full_path.rstrip(os.sep) + os.sep
            for k in [p for p in self._index if p.startswith(prefix)]:
                self._index.pop(k, None)

    def _on_glib_io(self, _fd: int, _cond: Any) -> bool:
        self.drain_events()
        return self._started

    def drain_events(self) -> list[dict[str, Any]]:
        if self._fd < 0:
            return []
        emitted: list[dict[str, Any]] = []
        rust = _load_rust_fast()
        with self._lock:
            parsed_rows: list[tuple[int, int, bool, str, str]] = []
            if rust is None:
                return []
            out_buf = ctypes.create_string_buffer(65536)
            n_bytes = int(rust.ultron_inotify_drain(self._fd, out_buf, 65536))
            if n_bytes > 0:
                for line in out_buf.raw[:n_bytes].decode("utf-8", errors="replace").splitlines():
                    parts = line.split("\t", 4)
                    if len(parts) == 5:
                        try:
                            parsed_rows.append((int(parts[0]), int(parts[1]), parts[2] == "1", parts[3], parts[4]))
                        except Exception:
                            continue

            for wd, _mask, is_dir, kind, name in parsed_rows:
                entry = self._wd_to_path.get(wd)
                if not entry:
                    continue
                scope, dir_path = entry
                if kind == "self_del":
                    self._wd_to_path.pop(wd, None)
                    self._path_to_wd.pop(dir_path, None)
                    continue
                if not name:
                    continue
                full_path = str(dir_path / name)
                if is_dir:
                    if kind == "dir_add" and not _is_ignored_dir(name):
                        self._add_tree(scope, Path(full_path), max_depth=2)
                    elif kind == "dir_del":
                        self._index_remove(full_path, is_dir=True)
                    continue
                if kind == "deleted":
                    self._index_remove(full_path, is_dir=False)
                    size = 0
                else:
                    try:
                        st = os.lstat(full_path)
                        self._index_add(scope, full_path, name, st)
                        size = int(st.st_size)
                    except Exception:
                        size = 0
                ev = {
                    "kind": kind,
                    "scope": scope,
                    "name": name,
                    "path": full_path,
                    "directory": str(dir_path),
                    "size": size,
                    "at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
                }
                self._recent_events.append(ev)
                emitted.append(ev)
        if emitted and self._db is not None:
            try:
                self._db.commit()
            except Exception:
                pass
        if emitted and self._on_event is not None:
            for ev in emitted:
                if ev["kind"] in ("saved", "moved_in", "deleted"):
                    try:
                        self._on_event("OS_FILE_EVENT", ev)
                    except Exception:
                        pass
        return emitted

    def search_index(self, query: str, scope: str = "profile", limit: int = 20) -> list[dict[str, Any]]:
        self.drain_events()
        needle = str(query or "").strip().lower()
        clean_scope = str(scope or "profile").strip().lower()
        max_items = max(1, min(100, int(limit or 20)))
        tokens = [t for t in re.findall(r"[\w]+", needle, flags=re.UNICODE) if len(t) >= 2]
        with self._lock:
            if self._db is not None and tokens:
                try:
                    fts_query = " AND ".join(f'"{t}"*' for t in tokens[:6])
                    if clean_scope == "profile":
                        cur = self._db.execute(
                            "SELECT path, scope, name, size, modified FROM file_index WHERE name MATCH ? ORDER BY modified DESC LIMIT ?",
                            (fts_query, max_items),
                        )
                    else:
                        cur = self._db.execute(
                            "SELECT path, scope, name, size, modified FROM file_index WHERE name MATCH ? AND scope = ? ORDER BY modified DESC LIMIT ?",
                            (fts_query, clean_scope, max_items),
                        )
                    fts_rows = [
                        {"scope": r[1], "name": r[2], "path": r[0], "size": int(r[3]), "modified": r[4]}
                        for r in cur.fetchall()
                        if (all(t in r[2].lower() for t in tokens) if tokens else (not needle or needle in r[2].lower()))
                    ]
                    if fts_rows:
                        return fts_rows[:max_items]
                except Exception:
                    pass
            rows = [
                {k: v for k, v in row.items() if k != "lowerName" and k != "mtime"}
                for row in self._index.values()
                if (clean_scope == "profile" or row["scope"] == clean_scope)
                and (all(t in row["lowerName"] for t in tokens) if tokens else (not needle or needle in row["lowerName"]))
            ]
        rows.sort(key=lambda r: r.get("modified", ""), reverse=True)
        return rows[:max_items]

    def recent_events(self, limit: int = 25, scope: str = "") -> list[dict[str, Any]]:
        self.drain_events()
        max_items = max(1, min(100, int(limit or 25)))
        with self._lock:
            items = list(self._recent_events)
        if scope:
            items = [x for x in items if x.get("scope") == scope]
        return list(reversed(items))[:max_items]

    def status(self) -> dict[str, Any]:
        with self._lock:
            return {
                "ok": self._started and self._fd >= 0,
                "backend": "linux_kernel_inotify",
                "fts5Enabled": self._db is not None,
                "fd": self._fd,
                "watchCount": len(self._wd_to_path),
                "indexedFiles": len(self._index),
                "recentEventCount": len(self._recent_events),
                "roots": [{"scope": s, "path": str(p)} for s, p in self._roots],
                **({"error": self._last_error} if self._last_error else {}),
            }


class CompositorClient:
    """Direct D-Bus bridge to ULTRON GNOME Shell 50 Mutter Extension (org.ultron.Compositor)."""

    BUS_NAME = "org.ultron.Compositor"
    OBJ_PATH = "/org/ultron/Compositor"
    IFACE = "org.ultron.Compositor"

    def __init__(self, on_event: Callable[[str, dict[str, Any]], None] | None = None) -> None:
        self._on_event = on_event
        self._bus: Any = None
        self._proxy: Any = None
        self._sub_ids: list[int] = []
        self._negative_until = 0.0
        self._lock = threading.RLock()

    def _get_bus(self) -> Any:
        if Gio is None:
            return None
        if self._bus is None:
            try:
                self._bus = Gio.bus_get_sync(Gio.BusType.SESSION, None)
            except Exception:
                return None
        return self._bus

    def _get_proxy(self, force: bool = False) -> Any:
        with self._lock:
            now = time.monotonic()
            if not force and now < self._negative_until:
                return None
            bus = self._get_bus()
            if bus is None:
                return None
            if self._proxy is None:
                try:
                    owner = bus.call_sync(
                        "org.freedesktop.DBus",
                        "/org/freedesktop/DBus",
                        "org.freedesktop.DBus",
                        "NameHasOwner",
                        GLib.Variant("(s)", (self.BUS_NAME,)),
                        None,
                        Gio.DBusCallFlags.NONE,
                        250,
                        None,
                    )
                    if not bool(owner.unpack()[0]):
                        self._negative_until = now + 4.0
                        return None
                    self._proxy = Gio.DBusProxy.new_sync(
                        bus,
                        Gio.DBusProxyFlags.DO_NOT_LOAD_PROPERTIES | Gio.DBusProxyFlags.DO_NOT_AUTO_START,
                        None,
                        self.BUS_NAME,
                        self.OBJ_PATH,
                        self.IFACE,
                        None,
                    )
                except Exception:
                    self._proxy = None
                    self._negative_until = now + 4.0
            return self._proxy

    def subscribe_signals(self) -> bool:
        bus = self._get_bus()
        if bus is None or self._sub_ids:
            return bool(self._sub_ids)
        try:
            def on_sig(_conn: Any, _sender: str, _path: str, _iface: str, sig_name: str, params: Any) -> None:
                if not self._on_event:
                    return
                vals = params.unpack()
                if sig_name == "WindowFocused" and len(vals) >= 5:
                    self._on_event("OS_WINDOW_CHANGED", {
                        "kind": "focused",
                        "id": int(vals[0]),
                        "pid": int(vals[1]),
                        "wmClass": str(vals[2]),
                        "title": str(vals[3]),
                        "workspace": int(vals[4]),
                    })
                elif sig_name == "WindowChanged" and len(vals) >= 5:
                    self._on_event("OS_WINDOW_CHANGED", {
                        "kind": str(vals[0]),
                        "id": int(vals[1]),
                        "pid": int(vals[2]),
                        "wmClass": str(vals[3]),
                        "title": str(vals[4]),
                    })
                elif sig_name == "WorkspaceChanged" and len(vals) >= 2:
                    self._on_event("OS_WINDOW_CHANGED", {
                        "kind": "workspace_changed",
                        "activeIndex": int(vals[0]),
                        "count": int(vals[1]),
                    })

            self._sub_ids.append(bus.signal_subscribe(
                self.BUS_NAME, self.IFACE, None, self.OBJ_PATH, None,
                Gio.DBusSignalFlags.NONE, on_sig,
            ))
            return True
        except Exception:
            return False

    def _call(self, method: str, variant: Any = None, timeout_ms: int = 1200, force: bool = False) -> tuple[bool, Any, str]:
        proxy = self._get_proxy(force=force)
        if proxy is None:
            return False, None, "org.ultron.Compositor extension is not active on session D-Bus (re-login Wayland session if newly installed)."
        try:
            res = proxy.call_sync(method, variant, Gio.DBusCallFlags.NO_AUTO_START, timeout_ms, None)
            return True, res.unpack() if res is not None else (), ""
        except Exception as exc:
            self._proxy = None
            return False, None, str(exc)[:240]

    def ping(self) -> dict[str, Any]:
        ok, vals, err = self._call("Ping", None, timeout_ms=500, force=True)
        if ok and vals:
            return {"ok": bool(vals[0]), "backend": "ultron_gnome_compositor", "shellVersion": str(vals[1])}
        return {"ok": False, "backend": "ultron_gnome_compositor", "error": err}

    def get_windows(self) -> dict[str, Any]:
        ok, vals, err = self._call("GetWindows", None, timeout_ms=800)
        if not ok:
            return {"ok": False, "error": err, "windows": []}
        import json
        try:
            rows = json.loads(vals[0] or "[]")
            return {"ok": True, "backend": "ultron_gnome_compositor", "count": len(rows), "windows": rows}
        except Exception as exc:
            return {"ok": False, "error": str(exc), "windows": []}

    def focus_window(self, selector: str | int) -> dict[str, Any]:
        ok, vals, err = self._call("FocusWindow", GLib.Variant("(s)", (str(selector),)))
        return {"ok": bool(ok and vals and vals[0]), "backend": "ultron_gnome_compositor", **({} if ok else {"error": err})}

    def move_resize(self, selector: str | int, x: int, y: int, width: int, height: int) -> dict[str, Any]:
        ok, vals, err = self._call("MoveResizeWindow", GLib.Variant("(siiii)", (str(selector), int(x), int(y), int(width), int(height))))
        return {"ok": bool(ok and vals and vals[0]), "backend": "ultron_gnome_compositor", "bounds": {"x": x, "y": y, "width": width, "height": height}, **({} if ok else {"error": err})}

    def tile_window(self, selector: str | int, mode: str) -> dict[str, Any]:
        ok, vals, err = self._call("TileWindow", GLib.Variant("(ss)", (str(selector), str(mode))))
        return {"ok": bool(ok and vals and vals[0]), "backend": "ultron_gnome_compositor", "mode": mode, **({} if ok else {"error": err})}

    def manage_window(self, selector: str | int, action: str) -> dict[str, Any]:
        ok, vals, err = self._call("ManageWindow", GLib.Variant("(ss)", (str(selector), str(action))))
        return {"ok": bool(ok and vals and vals[0]), "backend": "ultron_gnome_compositor", "action": action, **({} if ok else {"error": err})}

    def get_workspaces(self) -> dict[str, Any]:
        ok, vals, err = self._call("GetWorkspaces", None)
        if not ok:
            return {"ok": False, "error": err}
        import json
        try:
            data = json.loads(vals[0] or "{}")
            return {"ok": True, "backend": "ultron_gnome_compositor", **data}
        except Exception as exc:
            return {"ok": False, "error": str(exc)}

    def switch_workspace(self, index: int) -> dict[str, Any]:
        ok, vals, err = self._call("SwitchWorkspace", GLib.Variant("(i)", (int(index),)))
        return {"ok": bool(ok and vals and vals[0]), "backend": "ultron_gnome_compositor", "index": int(index), **({} if ok else {"error": err})}

    def move_to_workspace(self, selector: str | int, index: int) -> dict[str, Any]:
        ok, vals, err = self._call("MoveWindowToWorkspace", GLib.Variant("(si)", (str(selector), int(index))))
        return {"ok": bool(ok and vals and vals[0]), "backend": "ultron_gnome_compositor", "index": int(index), **({} if ok else {"error": err})}

    def set_clipboard(self, text: str) -> dict[str, Any]:
        ok, vals, err = self._call("SetClipboard", GLib.Variant("(s)", (str(text or ""),)), timeout_ms=800)
        return {"ok": bool(ok and vals and vals[0]), "backend": "ultron_gnome_compositor_clipboard", **({} if ok else {"error": err})}

    def screenshot(self, filename: str, selector: str | int = "", include_frame: bool = True, include_cursor: bool = False) -> tuple[bool, str]:
        if selector and str(selector) != "0":
            ok, vals, err = self._call(
                "ScreenshotWindow",
                GLib.Variant("(ssbb)", (str(selector), str(filename), bool(include_frame), bool(include_cursor))),
                timeout_ms=4000,
            )
        else:
            ok, vals, err = self._call(
                "ScreenshotScreen",
                GLib.Variant("(sb)", (str(filename), bool(include_cursor))),
                timeout_ms=4000,
            )
        if ok and vals and bool(vals[0]):
            return True, str(vals[1])
        return False, err or (str(vals[1]) if vals and len(vals) > 1 else "Compositor screenshot failed.")


class MprisController:
    """Zero-CLI MPRIS2 D-Bus controller and live playback/track signal listener."""

    PREFIX = "org.mpris.MediaPlayer2."
    OBJ_PATH = "/org/mpris/MediaPlayer2"
    ROOT_IFACE = "org.mpris.MediaPlayer2"
    PLAYER_IFACE = "org.mpris.MediaPlayer2.Player"

    def __init__(self, on_event: Callable[[str, dict[str, Any]], None] | None = None) -> None:
        self._on_event = on_event
        self._bus: Any = None
        self._sub_ids: list[int] = []

    def _get_bus(self) -> Any:
        if Gio is None:
            return None
        if self._bus is None:
            try:
                self._bus = Gio.bus_get_sync(Gio.BusType.SESSION, None)
            except Exception:
                return None
        return self._bus

    def subscribe_signals(self) -> bool:
        bus = self._get_bus()
        if bus is None or self._sub_ids:
            return bool(self._sub_ids)
        try:
            def on_props(_c: Any, sender: str, _path: str, _iface: str, _sig: str, params: Any) -> None:
                if not self._on_event:
                    return
                iface_name, changed, _invalid = params.unpack()
                if iface_name != self.PLAYER_IFACE:
                    return
                payload: dict[str, Any] = {"sender": sender}
                if "PlaybackStatus" in changed:
                    payload["playbackStatus"] = str(changed["PlaybackStatus"])
                meta = changed.get("Metadata")
                if isinstance(meta, dict):
                    payload["title"] = str(meta.get("xesam:title") or "")
                    artists = meta.get("xesam:artist") or []
                    payload["artist"] = ", ".join(str(a) for a in artists) if isinstance(artists, (list, tuple)) else str(artists)
                    payload["album"] = str(meta.get("xesam:album") or "")
                self._on_event("OS_MPRIS_EVENT", payload)

            self._sub_ids.append(bus.signal_subscribe(
                None, "org.freedesktop.DBus.Properties", "PropertiesChanged",
                self.OBJ_PATH, None, Gio.DBusSignalFlags.NONE, on_props,
            ))
            return True
        except Exception:
            return False

    def _list_bus_names(self) -> list[str]:
        bus = self._get_bus()
        if bus is None:
            return []
        try:
            res = bus.call_sync(
                "org.freedesktop.DBus", "/org/freedesktop/DBus", "org.freedesktop.DBus",
                "ListNames", None, None, Gio.DBusCallFlags.NONE, 800, None,
            )
            names = res.unpack()[0]
            return sorted(n for n in names if str(n).startswith(self.PREFIX))
        except Exception:
            return []

    def _read_player(self, bus_name: str) -> dict[str, Any]:
        bus = self._get_bus()
        identity = bus_name[len(self.PREFIX):].split(".")[0]
        props: dict[str, Any] = {}
        try:
            res = bus.call_sync(
                bus_name, self.OBJ_PATH, "org.freedesktop.DBus.Properties", "GetAll",
                GLib.Variant("(s)", (self.PLAYER_IFACE,)), None, Gio.DBusCallFlags.NONE, 600, None,
            )
            props = res.unpack()[0] or {}
        except Exception as exc:
            return {"busName": bus_name, "identity": identity, "error": str(exc)[:160]}
        try:
            root_res = bus.call_sync(
                bus_name, self.OBJ_PATH, "org.freedesktop.DBus.Properties", "Get",
                GLib.Variant("(ss)", (self.ROOT_IFACE, "Identity")), None, Gio.DBusCallFlags.NONE, 400, None,
            )
            identity = str(root_res.unpack()[0] or identity)
        except Exception:
            pass
        meta = props.get("Metadata") or {}
        artists = meta.get("xesam:artist") or []
        artist_str = ", ".join(str(a) for a in artists) if isinstance(artists, (list, tuple)) else str(artists)
        length_us = int(meta.get("mpris:length") or 0)
        pos_us = int(props.get("Position") or 0)
        return {
            "busName": bus_name,
            "player": bus_name[len(self.PREFIX):],
            "identity": identity,
            "playbackStatus": str(props.get("PlaybackStatus") or "Unknown"),
            "title": str(meta.get("xesam:title") or ""),
            "artist": artist_str,
            "album": str(meta.get("xesam:album") or ""),
            "url": str(meta.get("xesam:url") or ""),
            "trackId": str(meta.get("mpris:trackid") or ""),
            "lengthSeconds": round(length_us / 1_000_000.0, 1) if length_us > 0 else 0.0,
            "positionSeconds": round(pos_us / 1_000_000.0, 1) if pos_us > 0 else 0.0,
            "volume": round(float(props.get("Volume") or 1.0), 3),
            "canPlay": bool(props.get("CanPlay", True)),
            "canPause": bool(props.get("CanPause", True)),
            "canGoNext": bool(props.get("CanGoNext", True)),
            "canGoPrevious": bool(props.get("CanGoPrevious", True)),
            "canSeek": bool(props.get("CanSeek", True)),
        }

    def list_players(self) -> dict[str, Any]:
        players = [self._read_player(n) for n in self._list_bus_names()]
        return {"ok": True, "backend": "mpris_dbus_native", "count": len(players), "players": players}

    def _pick_player(self, selector: str = "") -> dict[str, Any] | None:
        players = [p for p in self.list_players()["players"] if not p.get("error")]
        if not players:
            return None
        needle = str(selector or "").strip().lower()
        if needle:
            for p in players:
                hay = f"{p['busName']} {p['identity']} {p['title']} {p['url']}".lower()
                if needle in hay or (needle == "youtube" and ("chromium" in hay or "chrome" in hay or "firefox" in hay or "youtube" in hay)):
                    return p
        return (
            next((p for p in players if p["playbackStatus"] == "Playing"), None)
            or next((p for p in players if p["playbackStatus"] == "Paused"), None)
            or players[0]
        )

    def execute(self, args: dict[str, Any]) -> dict[str, Any]:
        action = str(args.get("action") or "status").strip().lower().replace("-", "_")
        player_sel = str(args.get("player") or "").strip()
        if action == "players":
            return self.list_players()
        target = self._pick_player(player_sel)
        if not target:
            return {"ok": False, "backend": "mpris_dbus_native", "error": "No active MPRIS media player found on D-Bus."}
        bus_name = target["busName"]
        if action in ("status", "song_info", "info", "now_playing"):
            return {"ok": True, "backend": "mpris_dbus_native", "action": action, **target}

        bus = self._get_bus()
        method_map = {
            "play": "Play",
            "pause": "Pause",
            "play_pause": "PlayPause",
            "toggle": "PlayPause",
            "next": "Next",
            "previous": "Previous",
            "prev": "Previous",
            "stop": "Stop",
        }
        try:
            if action in method_map:
                bus.call_sync(
                    bus_name, self.OBJ_PATH, self.PLAYER_IFACE, method_map[action],
                    None, None, Gio.DBusCallFlags.NONE, 1000, None,
                )
                return {"ok": True, "backend": "mpris_dbus_native", "action": action, "player": target["identity"], "title": target["title"]}
            if action == "seek":
                offset_sec = float(args.get("offsetSeconds") if args.get("offsetSeconds") is not None else args.get("seconds") or 10)
                offset_us = int(round(offset_sec * 1_000_000))
                bus.call_sync(
                    bus_name, self.OBJ_PATH, self.PLAYER_IFACE, "Seek",
                    GLib.Variant("(x)", (offset_us,)), None, Gio.DBusCallFlags.NONE, 1000, None,
                )
                return {"ok": True, "backend": "mpris_dbus_native", "action": action, "offsetSeconds": offset_sec, "player": target["identity"]}
            if action == "set_position":
                pos_sec = max(0.0, float(args.get("positionSeconds") or 0.0))
                pos_us = int(round(pos_sec * 1_000_000))
                track_id = target.get("trackId") or "/org/mpris/MediaPlayer2/TrackList/NoTrack"
                bus.call_sync(
                    bus_name, self.OBJ_PATH, self.PLAYER_IFACE, "SetPosition",
                    GLib.Variant("(ox)", (track_id, pos_us)), None, Gio.DBusCallFlags.NONE, 1000, None,
                )
                return {"ok": True, "backend": "mpris_dbus_native", "action": action, "positionSeconds": pos_sec, "player": target["identity"]}
            if action == "volume":
                vol = max(0.0, min(1.0, float(args.get("level") if args.get("level") is not None else 100) / (100.0 if float(args.get("level") or 0) > 1.0 else 1.0)))
                bus.call_sync(
                    bus_name, self.OBJ_PATH, "org.freedesktop.DBus.Properties", "Set",
                    GLib.Variant("(ssv)", (self.PLAYER_IFACE, "Volume", GLib.Variant("d", vol))),
                    None, Gio.DBusCallFlags.NONE, 1000, None,
                )
                return {"ok": True, "backend": "mpris_dbus_native", "action": action, "volume": vol, "player": target["identity"]}
            if action == "open_uri":
                uri = str(args.get("uri") or args.get("url") or "").strip()
                if not uri:
                    return {"ok": False, "error": "URI is required for open_uri."}
                bus.call_sync(
                    bus_name, self.OBJ_PATH, self.PLAYER_IFACE, "OpenUri",
                    GLib.Variant("(s)", (uri,)), None, Gio.DBusCallFlags.NONE, 1500, None,
                )
                return {"ok": True, "backend": "mpris_dbus_native", "action": action, "uri": uri, "player": target["identity"]}
            return {"ok": False, "error": f"Unsupported MPRIS action: {action}"}
        except Exception as exc:
            return {"ok": False, "backend": "mpris_dbus_native", "action": action, "error": str(exc)[:240]}


class DirectOsApi:
    """Zero-spawn /proc and system/session D-Bus queries and signal listeners."""

    def __init__(self, on_event: Callable[[str, dict[str, Any]], None] | None = None) -> None:
        self._on_event = on_event
        self._prev_cpu_proc: dict[int, tuple[int, float]] = {}
        self._clk_tck = os.sysconf("SC_CLK_TCK") if hasattr(os, "sysconf") else 100
        self._page_kb = (os.sysconf("SC_PAGESIZE") // 1024) if hasattr(os, "sysconf") else 4
        self._sub_ids: list[int] = []
        self._notif_conn: Any = None

    def subscribe_signals(self) -> dict[str, bool]:
        status = {"upower": False, "network": False, "notifications": False}
        if Gio is None or GLib is None:
            return status
        try:
            sys_bus = Gio.bus_get_sync(Gio.BusType.SYSTEM, None)

            def on_upower(_c: Any, _s: str, _p: str, _i: str, _sig: str, params: Any) -> None:
                if not self._on_event:
                    return
                iface, changed, _inv = params.unpack()
                if "UPower" not in iface and not any(k in changed for k in ("Percentage", "OnBattery")):
                    return
                out: dict[str, Any] = {}
                if "Percentage" in changed:
                    out["percent"] = round(float(changed["Percentage"]))
                if "OnBattery" in changed:
                    out["onBattery"] = bool(changed["OnBattery"])
                if out:
                    self._on_event("OS_BATTERY_EVENT", out)

            self._sub_ids.append(sys_bus.signal_subscribe(
                "org.freedesktop.UPower", "org.freedesktop.DBus.Properties", "PropertiesChanged",
                None, None, Gio.DBusSignalFlags.NONE, on_upower,
            ))
            status["upower"] = True

            def on_nm(_c: Any, _s: str, _p: str, _i: str, sig: str, params: Any) -> None:
                if not self._on_event:
                    return
                vals = params.unpack()
                if sig == "StateChanged" and vals:
                    self._on_event("OS_NETWORK_EVENT", {"state": int(vals[0])})

            self._sub_ids.append(sys_bus.signal_subscribe(
                "org.freedesktop.NetworkManager", "org.freedesktop.NetworkManager", "StateChanged",
                "/org/freedesktop/NetworkManager", None, Gio.DBusSignalFlags.NONE, on_nm,
            ))
            status["network"] = True
        except Exception:
            pass

        try:
            addr = Gio.dbus_address_get_for_bus_sync(Gio.BusType.SESSION, None)
            conn = Gio.DBusConnection.new_for_address_sync(
                addr,
                Gio.DBusConnectionFlags.AUTHENTICATION_CLIENT | Gio.DBusConnectionFlags.MESSAGE_BUS_CONNECTION,
                None,
                None,
            )
            conn.call_sync(
                "org.freedesktop.DBus", "/org/freedesktop/DBus", "org.freedesktop.DBus.Monitoring",
                "BecomeMonitor",
                GLib.Variant("(asu)", (["type='method_call',interface='org.freedesktop.Notifications',member='Notify'"], 0)),
                None, Gio.DBusCallFlags.NONE, 1500, None,
            )

            def on_msg(_conn: Any, msg: Any, incoming: bool) -> Any:
                if incoming and msg.get_member() == "Notify" and self._on_event:
                    body = msg.get_body()
                    if body is not None:
                        vals = body.unpack()
                        if len(vals) >= 5:
                            app_name = str(vals[0] or "unknown")[:80]
                            summary = str(vals[3] or "")[:180]
                            txt = str(vals[4] or "")[:320]
                            if summary or txt:
                                self._on_event("OS_NOTIFICATION", {
                                    "appName": app_name,
                                    "summary": summary,
                                    "body": txt,
                                })
                return None

            conn.add_filter(on_msg)
            self._notif_conn = conn
            status["notifications"] = True
        except Exception:
            self._notif_conn = None
        return status

    def close(self) -> None:
        if self._notif_conn is not None:
            try:
                self._notif_conn.close_sync(None)
            except Exception:
                pass
            self._notif_conn = None

    def list_processes_proc(self, query: str = "", limit: int = 30, sort_by: str = "memory") -> dict[str, Any]:
        needle = str(query or "").strip().lower()
        max_rows = max(1, min(200, int(limit or 30)))
        my_uid = os.getuid() if hasattr(os, "getuid") else -1
        now = time.monotonic()
        rows: list[dict[str, Any]] = []
        rust = _load_rust_fast()
        if rust is None:
            return {"ok": False, "error": "Rust libultron_fast.so unavailable"}
        buf = getattr(self, "_proc_buf", None) or ctypes.create_string_buffer(131072)
        n = rust.ultron_scan_proc_full(buf, len(buf))
        if n < 0:
            buf = ctypes.create_string_buffer(min(4 * 1024 * 1024, -n + 4096))
            n = rust.ultron_scan_proc_full(buf, len(buf))
        self._proc_buf = buf
        if n > 0:
            for line in buf.raw[:n].decode("utf-8", errors="replace").splitlines():
                parts = line.split("\t", 4)
                if len(parts) < 5:
                    continue
                try:
                    pid_num = int(parts[0])
                    rss_pages = int(parts[1])
                    total_ticks = int(parts[2])
                    uid_num = int(parts[3])
                    comm = parts[4]
                except Exception:
                    continue
                if needle and needle not in comm.lower():
                    continue
                cpu_seconds = round(total_ticks / max(1, self._clk_tck), 2)
                cpu_pct = 0.0
                prev = self._prev_cpu_proc.get(pid_num)
                if prev is not None and (now - prev[1]) > 0.05:
                    cpu_pct = round(((total_ticks - prev[0]) / max(1, self._clk_tck)) / (now - prev[1]) * 100.0, 1)
                self._prev_cpu_proc[pid_num] = (total_ticks, now)
                rows.append({
                    "pid": pid_num,
                    "name": comm,
                    "ramMB": round((rss_pages * self._page_kb) / 1024.0, 1),
                    "cpuSeconds": cpu_seconds,
                    "cpuPercent": max(0.0, cpu_pct),
                    "sessionId": uid_num,
                    "sameSession": (my_uid >= 0 and uid_num == my_uid),
                })
        key_fn = (lambda r: r["cpuPercent"]) if sort_by == "cpu" else (lambda r: r["ramMB"])
        rows.sort(key=key_fn, reverse=True)
        return {"ok": True, "backend": "linux_proc_native", "rustScan": True, "count": min(len(rows), max_rows), "processes": rows[:max_rows]}

    def power_profile_dbus(self, set_profile: str | None = None) -> str:
        if Gio is None or GLib is None:
            return ""
        try:
            bus = Gio.bus_get_sync(Gio.BusType.SYSTEM, None)
            for dest, obj in (
                ("org.freedesktop.UPower.PowerProfiles", "/org/freedesktop/UPower/PowerProfiles"),
                ("net.hadess.PowerProfiles", "/net/hadess/PowerProfiles"),
            ):
                try:
                    if set_profile:
                        bus.call_sync(
                            dest, obj, "org.freedesktop.DBus.Properties", "Set",
                            GLib.Variant("(ssv)", (dest, "ActiveProfile", GLib.Variant("s", set_profile))),
                            None, Gio.DBusCallFlags.NONE, 1500, None,
                        )
                    res = bus.call_sync(
                        dest, obj, "org.freedesktop.DBus.Properties", "Get",
                        GLib.Variant("(ss)", (dest, "ActiveProfile")),
                        None, Gio.DBusCallFlags.NONE, 1000, None,
                    )
                    return str(res.unpack()[0] or "")
                except Exception:
                    continue
        except Exception:
            pass
        return ""

    def network_details_dbus(self) -> dict[str, Any]:
        if Gio is None or GLib is None:
            return {"ok": False, "error": "Gio D-Bus unavailable"}
        try:
            bus = Gio.bus_get_sync(Gio.BusType.SYSTEM, None)
            props = bus.call_sync(
                "org.freedesktop.NetworkManager", "/org/freedesktop/NetworkManager",
                "org.freedesktop.DBus.Properties", "GetAll",
                GLib.Variant("(s)", ("org.freedesktop.NetworkManager",)),
                None, Gio.DBusCallFlags.NONE, 1500, None,
            ).unpack()[0]
            devices: list[dict[str, Any]] = []
            for dev_path in props.get("Devices", [])[:16]:
                try:
                    dprops = bus.call_sync(
                        "org.freedesktop.NetworkManager", str(dev_path),
                        "org.freedesktop.DBus.Properties", "GetAll",
                        GLib.Variant("(s)", ("org.freedesktop.NetworkManager.Device",)),
                        None, Gio.DBusCallFlags.NONE, 800, None,
                    ).unpack()[0]
                    devices.append({
                        "interface": str(dprops.get("Interface") or ""),
                        "deviceType": int(dprops.get("DeviceType") or 0),
                        "state": int(dprops.get("State") or 0),
                        "managed": bool(dprops.get("Managed", False)),
                    })
                except Exception:
                    continue
            return {
                "ok": True,
                "backend": "networkmanager_dbus_native",
                "nmState": int(props.get("State") or 0),
                "connectivity": int(props.get("Connectivity") or 0),
                "networkingEnabled": bool(props.get("NetworkingEnabled", False)),
                "wirelessEnabled": bool(props.get("WirelessEnabled", False)),
                "devices": devices,
            }
        except Exception as exc:
            return {"ok": False, "backend": "networkmanager_dbus_native", "error": str(exc)[:240]}

    def wifi_scan_dbus(self) -> dict[str, Any]:
        if Gio is None or GLib is None:
            return {"ok": False, "error": "Gio D-Bus unavailable"}
        try:
            bus = Gio.bus_get_sync(Gio.BusType.SYSTEM, None)
            devs = bus.call_sync(
                "org.freedesktop.NetworkManager", "/org/freedesktop/NetworkManager",
                "org.freedesktop.NetworkManager", "GetDevices",
                None, None, Gio.DBusCallFlags.NONE, 1500, None,
            ).unpack()[0]
            aps_out: list[dict[str, Any]] = []
            for dev_path in devs:
                dprops = bus.call_sync(
                    "org.freedesktop.NetworkManager", str(dev_path),
                    "org.freedesktop.DBus.Properties", "GetAll",
                    GLib.Variant("(s)", ("org.freedesktop.NetworkManager.Device",)),
                    None, Gio.DBusCallFlags.NONE, 800, None,
                ).unpack()[0]
                if int(dprops.get("DeviceType") or 0) != 2:  # NM_DEVICE_TYPE_WIFI
                    continue
                wprops = bus.call_sync(
                    "org.freedesktop.NetworkManager", str(dev_path),
                    "org.freedesktop.DBus.Properties", "GetAll",
                    GLib.Variant("(s)", ("org.freedesktop.NetworkManager.Device.Wireless",)),
                    None, Gio.DBusCallFlags.NONE, 800, None,
                ).unpack()[0]
                active_ap = str(wprops.get("ActiveAccessPoint") or "")
                for ap_path in (wprops.get("AccessPoints") or [])[:30]:
                    try:
                        ap = bus.call_sync(
                            "org.freedesktop.NetworkManager", str(ap_path),
                            "org.freedesktop.DBus.Properties", "GetAll",
                            GLib.Variant("(s)", ("org.freedesktop.NetworkManager.AccessPoint",)),
                            None, Gio.DBusCallFlags.NONE, 500, None,
                        ).unpack()[0]
                        ssid_raw = bytes(ap.get("Ssid") or b"")
                        ssid = ssid_raw.decode("utf-8", errors="replace").strip()
                        if not ssid:
                            continue
                        aps_out.append({
                            "connected": str(ap_path) == active_ap,
                            "ssid": ssid,
                            "signal": int(ap.get("Strength") or 0),
                            "frequency": int(ap.get("Frequency") or 0),
                        })
                    except Exception:
                        continue
            aps_out.sort(key=lambda a: (a["connected"], a["signal"]), reverse=True)
            return {"ok": True, "backend": "networkmanager_dbus_native", "count": len(aps_out), "networks": aps_out}
        except Exception as exc:
            return {"ok": False, "backend": "networkmanager_dbus_native", "error": str(exc)[:240]}


class AtspiLiveTreeTracker:
    """Phase 2 event-driven AT-SPI2 indexed element map (#1, #2, #3) with zero-overhead invalidation."""

    _INTERACTIVE_ROLES = frozenset({
        "push button", "toggle button", "check box", "radio button", "text",
        "combo box", "menu item", "check menu item", "radio menu item",
        "page tab", "link", "entry", "spin button", "slider", "list item",
        "tree item", "table cell",
    })

    def __init__(self, on_event: Callable[[str, dict[str, Any]], None] | None = None) -> None:
        self._on_event = on_event
        self._lock = threading.RLock()
        self._by_hwnd: dict[int, dict[str, Any]] = {}
        self._listener: Any = None
        self._subscribed = False

    def subscribe(self) -> bool:
        if Atspi is None or self._subscribed:
            return self._subscribed
        try:
            def on_ev(event: Any) -> None:
                try:
                    ev_type = str(getattr(event, "type", "") or "")
                    with self._lock:
                        self._by_hwnd.clear()
                    if self._on_event and ev_type.startswith("window:activate"):
                        src = getattr(event, "source", None)
                        title = ""
                        try:
                            title = (src.get_name() or "").strip() if src else ""
                        except Exception:
                            pass
                        if title:
                            self._on_event("OS_WINDOW_CHANGED", {"kind": "atspi_activate", "title": title})
                except Exception:
                    pass

            self._listener = Atspi.EventListener.new(on_ev)
            for ev in ("window:activate", "object:children-changed", "focus:"):
                try:
                    self._listener.register(ev)
                except Exception:
                    pass
            self._subscribed = True
        except Exception:
            self._subscribed = False
        return self._subscribed

    def stop(self) -> None:
        if self._listener is not None:
            for ev in ("window:activate", "object:children-changed", "focus:"):
                try:
                    self._listener.deregister(ev)
                except Exception:
                    pass
            self._listener = None
        self._subscribed = False
        with self._lock:
            self._by_hwnd.clear()

    def build_indexed_map(self, hwnd: int, nodes: list[dict[str, Any]], node_refs: dict[str, Any]) -> list[dict[str, Any]]:
        indexed: list[dict[str, Any]] = []
        ref_map: dict[int, Any] = {}
        idx = 1
        for item in nodes:
            if item.get("depth", 0) == 0:
                continue
            role = str(item.get("role") or "").lower()
            name = str(item.get("name") or "").strip()
            aid = str(item.get("accessibleId") or "").strip()
            actions = item.get("actions") or []
            is_interactive = role in self._INTERACTIVE_ROLES or bool(actions)
            if not is_interactive and not name and not aid:
                continue
            item["elementId"] = idx
            item["ref"] = f"#{idx}"
            label = name or aid or role
            indexed.append({
                "id": idx,
                "ref": f"#{idx}",
                "tag": f"[{idx}] {role or 'element'} \"{label[:60]}\"",
                "role": role,
                "name": name,
                "accessibleId": aid,
                "actions": actions,
                "bounds": item.get("bounds"),
                "path": item.get("path", ""),
            })
            acc = node_refs.get(str(item.get("path") or ""))
            if acc is not None:
                ref_map[idx] = acc
            idx += 1
        with self._lock:
            self._by_hwnd[int(hwnd)] = {
                "updatedAt": time.monotonic(),
                "indexed": indexed,
                "refs": ref_map,
            }
        return indexed

    def resolve_index(self, hwnd: int, target: str) -> Any | None:
        raw = str(target or "").strip()
        if not re.fullmatch(r"#?\d+", raw):
            return None
        num = int(raw.lstrip("#"))
        with self._lock:
            entry = self._by_hwnd.get(int(hwnd))
            if not entry:
                return None
            return entry["refs"].get(num)

    def status(self) -> dict[str, Any]:
        with self._lock:
            return {
                "ok": True,
                "subscribed": self._subscribed,
                "cachedWindows": len(self._by_hwnd),
            }


class LenovoAcpiController:
    """Phase 4 direct IdeaPad ACPI & kernel platform_profile sysfs control."""

    IDEAPAD_SYSFS = Path("/sys/bus/platform/drivers/ideapad_acpi/VPC2004:00")
    PLATFORM_PROFILE = Path("/sys/firmware/acpi/platform_profile")
    PLATFORM_CHOICES = Path("/sys/firmware/acpi/platform_profile_choices")

    _FEATURE_MAP = {
        "conservation_mode": ("conservation_mode", {"0", "1", "on", "off", "true", "false"}),
        "rapid_charge": ("usb_charging", {"0", "1", "on", "off", "true", "false"}),
        "usb_charging": ("usb_charging", {"0", "1", "on", "off", "true", "false"}),
        "fn_lock": ("fn_lock", {"0", "1", "on", "off", "true", "false"}),
        "fan_mode": ("fan_mode", {"0", "1", "2"}),
    }

    @staticmethod
    def _read_int_or_str(p: Path) -> Any:
        try:
            raw = p.read_text(encoding="utf-8").strip()
            return int(raw) if raw.lstrip("-").isdigit() else raw
        except Exception:
            return None

    def status(self) -> dict[str, Any]:
        present = self.IDEAPAD_SYSFS.is_dir()
        choices = []
        if self.PLATFORM_CHOICES.is_file():
            try:
                choices = [c for c in self.PLATFORM_CHOICES.read_text(encoding="utf-8").strip().split() if c]
            except Exception:
                choices = []
        return {
            "ok": present or self.PLATFORM_PROFILE.is_file(),
            "backend": "lenovo_ideapad_acpi_sysfs",
            "ideapadAcpiPresent": present,
            "conservationMode": bool(self._read_int_or_str(self.IDEAPAD_SYSFS / "conservation_mode") == 1) if present else None,
            "rapidCharge": bool(self._read_int_or_str(self.IDEAPAD_SYSFS / "usb_charging") == 1) if present else None,
            "fanMode": self._read_int_or_str(self.IDEAPAD_SYSFS / "fan_mode") if present else None,
            "fnLock": bool(self._read_int_or_str(self.IDEAPAD_SYSFS / "fn_lock") == 1) if present else None,
            "cameraPower": bool(self._read_int_or_str(self.IDEAPAD_SYSFS / "camera_power") == 1) if present else None,
            "platformProfile": self._read_int_or_str(self.PLATFORM_PROFILE),
            "platformProfileChoices": choices,
        }

    def set_feature(self, feature: str, value: Any, dry_run: bool = False) -> dict[str, Any]:
        key = str(feature or "").strip().lower()
        val_raw = str(value if value is not None else "").strip().lower()
        if key == "platform_profile":
            choices = self.status().get("platformProfileChoices") or ["low-power", "balanced", "performance"]
            if val_raw not in choices:
                return {"ok": False, "error": f"Invalid platform_profile '{val_raw}'. Choices: {', '.join(choices)}"}
            target_path = self.PLATFORM_PROFILE
            write_val = val_raw
        elif key in self._FEATURE_MAP:
            fname, allowed = self._FEATURE_MAP[key]
            if val_raw not in allowed:
                return {"ok": False, "error": f"Invalid value '{val_raw}' for {key}."}
            write_val = "1" if val_raw in ("1", "on", "true") else ("0" if val_raw in ("0", "off", "false") else val_raw)
            target_path = self.IDEAPAD_SYSFS / fname
        else:
            return {"ok": False, "error": f"Unsupported Lenovo ACPI feature: {key}"}

        if not target_path.exists():
            return {"ok": False, "error": f"Sysfs control not present: {target_path}"}
        if dry_run:
            return {"ok": True, "dryRun": True, "backend": "lenovo_ideapad_acpi_sysfs", "feature": key, "value": write_val, "path": str(target_path)}

        if os.access(target_path, os.W_OK):
            try:
                target_path.write_text(write_val + "\n", encoding="utf-8")
                return {"ok": True, "backend": "lenovo_ideapad_acpi_sysfs", "feature": key, "value": write_val, "state": self.status()}
            except Exception as exc:
                return {"ok": False, "error": str(exc)[:200]}

        # Try non-interactive authorized helper (never prompts/bypasses credentials)
        for cmd in (["sudo", "-n", "tee", str(target_path)],):
            if shutil.which(cmd[0]):
                try:
                    proc = subprocess.run(cmd, input=write_val + "\n", capture_output=True, text=True, timeout=2.5)
                    if proc.returncode == 0:
                        return {"ok": True, "backend": "lenovo_ideapad_acpi_sysfs", "feature": key, "value": write_val, "state": self.status()}
                except Exception:
                    pass
        return {
            "ok": False,
            "permissionRequired": True,
            "backend": "lenovo_ideapad_acpi_sysfs",
            "feature": key,
            "path": str(target_path),
            "error": f"Writing '{target_path}' requires root/udev/sudoers sysfs permission (read-only for non-root user).",
        }


class UnixSocketIpcServer:
    """Phase 2 <0.5ms AF_UNIX socket transport (/run/user/<uid>/ultron.sock) alongside --stdio."""

    def __init__(self, handler: Callable[[str, dict[str, Any]], dict[str, Any]], sock_path: Path | None = None) -> None:
        self._handler = handler
        rt_dir = Path(os.environ.get("XDG_RUNTIME_DIR") or tempfile.gettempdir())
        data_dir_env = os.environ.get("ULTRON_DATA_DIR", "").strip()
        default_data = str(Path.home() / ".local" / "share" / "ultron")
        if os.environ.get("ULTRON_UNIX_SOCKET"):
            self.sock_path = Path(os.environ["ULTRON_UNIX_SOCKET"])
        elif sock_path is not None:
            self.sock_path = sock_path
        elif data_dir_env and os.path.abspath(data_dir_env) != os.path.abspath(default_data):
            tag = hashlib.sha1(os.path.abspath(data_dir_env).encode("utf-8")).hexdigest()[:8]
            self.sock_path = rt_dir / f"ultron-{tag}.sock"
        else:
            self.sock_path = rt_dir / "ultron.sock"
        self._srv: socket.socket | None = None
        self._thread: threading.Thread | None = None
        self._running = False
        self._owned = False

    def start(self) -> dict[str, Any]:
        if os.environ.get("ULTRON_DISABLE_UNIX_SOCKET") == "1" or self._running:
            return {"ok": self._running, "path": str(self.sock_path)}
        try:
            self.sock_path.parent.mkdir(parents=True, exist_ok=True)
            if self.sock_path.exists():
                probe = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
                probe.settimeout(0.15)
                try:
                    probe.connect(str(self.sock_path))
                    probe.close()
                    # Another active ULTRON daemon already owns this socket; keep it untouched
                    return {"ok": False, "skipped": "already_bound", "path": str(self.sock_path)}
                except OSError:
                    probe.close()
                    try:
                        self.sock_path.unlink(missing_ok=True)
                    except OSError:
                        return {"ok": False, "path": str(self.sock_path), "error": "Unable to clean stale socket"}

            srv = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
            srv.bind(str(self.sock_path))
            os.chmod(self.sock_path, 0o600)
            srv.listen(16)
            srv.setblocking(False)
            self._srv = srv
            self._sel = selectors.DefaultSelector()
            self._sel.register(srv, selectors.EVENT_READ, data=None)
            self._client_bufs: dict[socket.socket, bytes] = {}
            self._running = True
            self._owned = True
            self._thread = threading.Thread(target=self._accept_loop, name="ultron-unix-ipc", daemon=True)
            self._thread.start()
            return {"ok": True, "path": str(self.sock_path)}
        except Exception as exc:
            self._running = False
            return {"ok": False, "path": str(self.sock_path), "error": str(exc)[:180]}

    def _drop_conn(self, conn: socket.socket) -> None:
        sel = getattr(self, "_sel", None)
        if sel is not None:
            try:
                sel.unregister(conn)
            except Exception:
                pass
        getattr(self, "_client_bufs", {}).pop(conn, None)
        try:
            conn.close()
        except OSError:
            pass

    def _accept_loop(self) -> None:
        sel = self._sel
        while self._running and self._srv is not None:
            try:
                events = sel.select(timeout=0.5)
            except OSError:
                break
            for key, _ in events:
                if key.fileobj is self._srv:
                    try:
                        conn, _ = self._srv.accept()
                        conn.setblocking(False)
                        self._client_bufs[conn] = b""
                        sel.register(conn, selectors.EVENT_READ, data=conn)
                    except OSError:
                        pass
                else:
                    self._handle_readable(key.fileobj)

    def _handle_readable(self, conn: socket.socket) -> None:
        try:
            data = conn.recv(65536)
        except BlockingIOError:
            return
        except OSError:
            self._drop_conn(conn)
            return
        if not data:
            self._drop_conn(conn)
            return
        buf = self._client_bufs.get(conn, b"") + data
        while b"\n" in buf:
            line_b, buf = buf.split(b"\n", 1)
            raw = line_b.decode("utf-8", errors="replace").strip()
            if not raw:
                continue
            req_id: Any = None
            try:
                req = json.loads(raw)
                req_id = req.get("id")
                cmd = str(req.get("command") or req.get("cmd") or "")
                args = req.get("args") if isinstance(req.get("args"), dict) else req
                res = self._handler(cmd, args)
                if req_id is not None:
                    res = {"id": req_id, **res}
            except Exception as exc:
                res = {"ok": False, "error": str(exc), **({"id": req_id} if req_id is not None else {})}
            try:
                conn.settimeout(2.0)
                conn.sendall((json.dumps(res) + "\n").encode("utf-8"))
                conn.setblocking(False)
            except OSError:
                self._drop_conn(conn)
                return
        self._client_bufs[conn] = buf

    def stop(self) -> None:
        self._running = False
        for conn in list(getattr(self, "_client_bufs", {}).keys()):
            self._drop_conn(conn)
        sel = getattr(self, "_sel", None)
        if sel is not None:
            try:
                sel.close()
            except Exception:
                pass
            self._sel = None
        if self._srv is not None:
            try:
                self._srv.close()
            except OSError:
                pass
            self._srv = None
        if self._owned:
            try:
                self.sock_path.unlink(missing_ok=True)
            except OSError:
                pass
            self._owned = False


class Tier1NervousSystem:
    """Unified background coordinator for inotify+FTS5, AT-SPI2 live tree, Compositor, MPRIS, ACPI, and D-Bus."""

    def __init__(self, on_event: Callable[[str, dict[str, Any]], None] | None = None) -> None:
        self._on_event = on_event
        self.inotify = InotifyWatcher(on_event=on_event)
        self.compositor = CompositorClient(on_event=on_event)
        self.mpris = MprisController(on_event=on_event)
        self.os_api = DirectOsApi(on_event=on_event)
        self.atspi_live = AtspiLiveTreeTracker(on_event=on_event)
        self.acpi = LenovoAcpiController()
        self.ipc_server: UnixSocketIpcServer | None = None
        self._loop: Any = None
        self._thread: threading.Thread | None = None
        self._started = False

    def start_background(self) -> dict[str, Any]:
        if self._started:
            return self.status()
        self._started = True
        self.inotify.start(attach_glib=True)
        self.compositor.subscribe_signals()
        self.mpris.subscribe_signals()
        self.os_api.subscribe_signals()
        self.atspi_live.subscribe()
        if GLib is not None:
            self._loop = GLib.MainLoop()
            self._thread = threading.Thread(target=self._loop.run, name="ultron-tier1-glib", daemon=True)
            self._thread.start()
        return self.status()

    def start_unix_socket(self, handler: Callable[[str, dict[str, Any]], dict[str, Any]]) -> dict[str, Any]:
        if self.ipc_server is None:
            self.ipc_server = UnixSocketIpcServer(handler)
        return self.ipc_server.start()

    def stop(self) -> None:
        self._started = False
        if self.ipc_server is not None:
            self.ipc_server.stop()
            self.ipc_server = None
        self.atspi_live.stop()
        self.inotify.stop()
        self.os_api.close()
        if self._loop is not None:
            try:
                self._loop.quit()
            except Exception:
                pass
            self._loop = None

    def status(self) -> dict[str, Any]:
        return {
            "ok": True,
            "running": self._started,
            "inotify": self.inotify.status(),
            "atspiLive": self.atspi_live.status(),
            "compositor": self.compositor.ping(),
            "acpi": self.acpi.status(),
            "unixSocket": str(self.ipc_server.sock_path) if self.ipc_server else "",
            "mpris": {"ok": True, "playerCount": len(self.mpris.list_players().get("players", []))},
        }

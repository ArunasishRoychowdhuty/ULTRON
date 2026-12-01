from __future__ import annotations

import json
import os
import threading
import time
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path
from typing import Iterator

from .paths import get_locks_dir

try:
    import msvcrt  # type: ignore
except ImportError:  # pragma: no cover
    msvcrt = None  # type: ignore

_THREAD_LOCK = threading.Lock()


def _is_pid_alive(pid: int) -> bool:
    if pid <= 0:
        return False
    try:
        os.kill(pid, 0)
        return True
    except PermissionError:
        return True
    except OSError:
        return False


class DesktopLockTimeout(RuntimeError):
    """Raised when the single desktop hardware lock cannot be acquired in time."""


@contextmanager
def _acquire_named_lock(
    lock_stem: str,
    owner: str = "ultron",
    timeout_seconds: float = 5.0,
    *,
    use_msvcrt: bool = True,
) -> Iterator[None]:
    """Acquire a cross-process lock under %LOCALAPPDATA%/ULTRON/locks."""
    locks_dir = get_locks_dir()
    locks_dir.mkdir(parents=True, exist_ok=True)
    lock_file = locks_dir / f"{lock_stem}.lock"
    sentinel_file = locks_dir / f"{lock_stem}.active.json"

    acquired_thread = _THREAD_LOCK.acquire(timeout=timeout_seconds) if use_msvcrt else True
    if not acquired_thread:
        raise DesktopLockTimeout(f"Timed out waiting for in-process lock ({owner})")

    fh = None
    locked_os = False
    sentinel_fd: int | None = None
    deadline = time.monotonic() + timeout_seconds
    try:
        if use_msvcrt:
            fh = open(lock_file, "a+b")
            if fh.tell() == 0:
                fh.write(b"ULTRON-HW-LOCK\n")
                fh.flush()
            fh.seek(0)
            if msvcrt is not None:
                while True:
                    try:
                        msvcrt.locking(fh.fileno(), msvcrt.LK_NBLCK, 1)
                        locked_os = True
                        break
                    except OSError:
                        if time.monotonic() >= deadline:
                            raise DesktopLockTimeout(f"Timed out waiting for OS lock ({owner})")
                        time.sleep(0.025)

        while True:
            try:
                sentinel_fd = os.open(str(sentinel_file), os.O_CREAT | os.O_EXCL | os.O_WRONLY)
                payload = json.dumps(
                    {
                        "owner": owner,
                        "pid": os.getpid(),
                        "acquiredAt": datetime.now(timezone.utc).isoformat().replace("+00:00", "Z"),
                    }
                ).encode("utf-8")
                os.write(sentinel_fd, payload)
                os.close(sentinel_fd)
                sentinel_fd = None
                break
            except FileExistsError:
                try:
                    meta = json.loads(Path(sentinel_file).read_text(encoding="utf-8"))
                    pid = int(meta.get("pid") or 0)
                    if pid and not _is_pid_alive(pid):
                        sentinel_file.unlink(missing_ok=True)
                        continue
                except Exception:
                    pass
                if time.monotonic() >= deadline:
                    raise DesktopLockTimeout(f"Timed out waiting for shared lock ({owner})")
                time.sleep(0.025)
        yield
    finally:
        if sentinel_fd is not None:
            try:
                os.close(sentinel_fd)
            except OSError:
                pass
        try:
            sentinel_file.unlink(missing_ok=True)
        except OSError:
            pass
        if fh is not None:
            if locked_os and msvcrt is not None:
                try:
                    fh.seek(0)
                    msvcrt.locking(fh.fileno(), msvcrt.LK_UNLCK, 1)
                except OSError:
                    pass
            fh.close()
        if use_msvcrt:
            _THREAD_LOCK.release()


@contextmanager
def acquire_desktop_hardware_lock(owner: str = "ultron", timeout_seconds: float = 5.0) -> Iterator[None]:
    """Acquires the single global desktop hardware lock (Goal 06).

    Prevents concurrent subagents, Python tools, or Node desktop clients from colliding on
    Win32 mouse/keyboard injection.
    """
    with _acquire_named_lock("desktop-input", owner=owner, timeout_seconds=timeout_seconds, use_msvcrt=True):
        yield


@contextmanager
def acquire_json_file_lock(filename: str, owner: str = "ultron-agy", timeout_seconds: float = 5.0) -> Iterator[None]:
    """Cross-process lock matching Node store.mjs for shared JSON registries (changes.json, skills.json)."""
    stem = Path(filename).name
    with _acquire_named_lock(f"json-{stem}", owner=owner, timeout_seconds=timeout_seconds, use_msvcrt=False):
        yield

from __future__ import annotations

import hashlib
import json
import subprocess
import uuid
from pathlib import Path
from typing import Any

from google.antigravity import ToolContext

from .desktop_lock import acquire_desktop_hardware_lock, acquire_json_file_lock
from .memory_store import append_audit, save_memory, search_memory_fts, utc_now
from .paths import get_data_root, get_win_agent_exe, get_workspaces_root
from .safety import is_kill_switch_active
from .supervisor import SelfDiagnosticsMonitor


def search_ultron_memory(query: str, tier: str = "", limit: int = 8) -> str:
    """Search ULTRON's 5-tier SQLite FTS5 memory (personal, episodic, semantic, procedural, failure).

    Args:
        query: Search query terms.
        tier: Optional tier filter ('personal', 'episodic', 'semantic', 'procedural', 'failure').
        limit: Maximum number of records to return.
    """
    res = search_memory_fts(query, tier=tier or None, limit=limit)
    return json.dumps(res)


def save_ultron_memory(text: str, tier: str = "semantic", root_cause: str = "", verified_fix: str = "") -> str:
    """Save a memory entry into ULTRON's persistent 5-tier SQLite FTS5 store.

    Args:
        text: Concise memory content.
        tier: One of personal, episodic, semantic, procedural, failure.
        root_cause: Optional root cause if saving a failure lesson.
        verified_fix: Optional verified fix if saving a failure or procedural lesson.
    """
    res = save_memory(text=text, tier=tier, root_cause=root_cause, verified_fix=verified_fix, source="antigravity-agent")
    return json.dumps(res)


def windows_perceive(mode: str = "metrics", target_path: str = "", hwnd: int = 0) -> str:
    """Inspect Windows desktop & laptop state via the native C++20 engine (L0 Observe).

    Clipboard contents are intentionally not exposed to automatic agent use. If a
    specific owner-approved workflow needs clipboard access, it must use a separate
    explicit consent path and must not persist clipboard contents.

    Args:
        mode: One of 'metrics', 'power', 'windows', 'hardware-drivers', 'audio-devices', 'camera-devices', 'uia-tree', 'screen-grab', 'watch-fs'.
        target_path: Optional output path (for screen-grab) or directory path (for watch-fs) or filter (for hardware-drivers/audio-devices).
        hwnd: Optional window handle (used by uia-tree and PrintWindow screen-grab).
    """
    exe = get_win_agent_exe()
    if not exe.exists():
        return json.dumps({"ok": False, "error": f"Native C++20 agent not built at {exe}"})
    allowed = {"metrics", "power", "windows", "hardware-drivers", "audio-devices", "camera-devices", "uia-tree", "screen-grab", "watch-fs"}
    if mode not in allowed:
        return json.dumps({"ok": False, "error": f"Unsupported perceive mode: {mode}"})
    args = [str(exe), mode]
    if mode == "uia-tree" and hwnd:
        args.append(str(int(hwnd)))
    elif mode == "screen-grab":
        if target_path or hwnd:
            args.append(target_path or "")
        if hwnd:
            args.append(str(int(hwnd)))
    elif target_path:
        args.append(target_path)
    try:
        proc = subprocess.run(
            args,
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=15,
        )
    except subprocess.TimeoutExpired:
        return json.dumps({"ok": False, "error": f"Native perceive '{mode}' timed out after 15s"})
    return proc.stdout.strip() or json.dumps({"ok": False, "error": proc.stderr.strip()})


def _read_native_json(exe: Path, command: str) -> Any:
    """Read a bounded JSON snapshot from the native agent without performing an action."""
    proc = subprocess.run(
        [str(exe), command],
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        timeout=5,
    )
    if proc.returncode != 0 or not proc.stdout.strip():
        raise RuntimeError(proc.stderr.strip() or f"Native {command} inspection failed.")
    try:
        return json.loads(proc.stdout)
    except json.JSONDecodeError as exc:
        raise RuntimeError(f"Native {command} inspection returned invalid JSON.") from exc


def _verify_target_window(exe: Path, hwnd: int, *, require_foreground: bool) -> dict[str, Any]:
    """Require a visible, identified target; keyboard actions must target the foreground HWND."""
    target_hwnd = int(hwnd or 0)
    if target_hwnd <= 0:
        raise ValueError("A valid target HWND from windows_perceive('windows') is required.")

    if require_foreground:
        metrics = _read_native_json(exe, "metrics")
        if int(metrics.get("foregroundHwnd") or 0) != target_hwnd:
            raise ValueError("Foreground window changed or is unavailable; refusing input to the wrong window.")

    rows = _read_native_json(exe, "windows")
    if isinstance(rows, dict):
        rows = rows.get("windows", [])
    if not isinstance(rows, list):
        raise RuntimeError("Native window inventory is unavailable; refusing desktop input.")

    target = next(
        (row for row in rows if isinstance(row, dict) and int(row.get("hwnd") or 0) == target_hwnd),
        None,
    )
    if target is None:
        raise ValueError("Target HWND is not a currently visible window.")
    if target.get("minimized"):
        raise ValueError("Target HWND is minimized (iconic); restore it before interaction.")
    image = str(target.get("processPath") or "").lower()
    blocked_processes = (
        "\\powershell.exe", "\\pwsh.exe", "\\cmd.exe",
        "\\windowsterminal.exe", "\\wt.exe", "\\regedit.exe",
        "\\taskmgr.exe", "\\msiexec.exe",
    )
    if any(image.endswith(name) for name in blocked_processes):
        raise ValueError("Autonomous input is blocked in shells, registry editors, Task Manager, and installers.")
    return target


def _build_native_action_payload(
    action: str,
    payload: str,
    dry_run: bool,
    hwnd: int,
    target: str,
    value: str,
    x: int,
    y: int,
    width: int,
    height: int,
) -> dict[str, Any] | None:
    extra: dict[str, Any] = {}
    is_json = False
    stripped = payload.strip()
    if stripped.startswith("{") and stripped.endswith("}"):
        try:
            parsed = json.loads(stripped)
            if isinstance(parsed, dict):
                extra = parsed
                is_json = True
        except json.JSONDecodeError:
            pass

    fallback_str = "" if is_json else payload
    eff_hwnd = int(extra.get("hwnd", hwnd) or 0)
    eff_target = str(extra.get("target") or target or fallback_str)
    eff_title = str(extra.get("title") if "title" in extra else (fallback_str if not eff_hwnd else ""))
    eff_value = str(extra.get("value", value))
    eff_x = int(extra.get("x", x))
    eff_y = int(extra.get("y", y))
    eff_w = int(extra.get("width", width))
    eff_h = int(extra.get("height", height))

    if action == "type_text":
        payload_obj: dict[str, Any] = {"cmd": "type_text", "text": str(extra.get("text", fallback_str)), "dryRun": bool(dry_run)}
        if eff_hwnd > 0 and not dry_run:
            payload_obj["expectedHwnd"] = eff_hwnd
        return payload_obj
    if action == "key_combo":
        payload_obj = {"cmd": "key_combo", "combo": str(extra.get("combo", fallback_str)), "dryRun": bool(dry_run)}
        if eff_hwnd > 0 and not dry_run:
            payload_obj["expectedHwnd"] = eff_hwnd
        return payload_obj
    if action in ("volume_key", "media_key"):
        return {"cmd": "volume_key", "key": str(extra.get("key", fallback_str)), "dryRun": bool(dry_run)}
    if action == "mouse":
        payload_obj = {
            "cmd": "mouse",
            "x": eff_x,
            "y": eff_y,
            "action": str(extra.get("action") or fallback_str or "move"),
            "dryRun": bool(dry_run),
        }
        if eff_hwnd > 0 and not dry_run:
            payload_obj["expectedHwnd"] = eff_hwnd
        return payload_obj
    if action == "focus":
        return {"cmd": "focus", "hwnd": eff_hwnd, "title": eff_title, "dryRun": bool(dry_run)}
    if action in ("window_minimize", "window_maximize", "window_restore"):
        return {"cmd": action, "hwnd": eff_hwnd, "title": eff_title, "dryRun": bool(dry_run)}
    if action == "window_move_resize":
        return {
            "cmd": "window_move_resize",
            "hwnd": eff_hwnd,
            "title": eff_title,
            "x": eff_x,
            "y": eff_y,
            "width": eff_w,
            "height": eff_h,
            "dryRun": bool(dry_run),
        }
    if action == "window_close_safe":
        return {
            "cmd": "window_close_safe",
            "hwnd": eff_hwnd,
            "title": eff_title,
            "force": bool(extra.get("force", False)),
            "dryRun": bool(dry_run),
        }
    if action in ("uia_invoke", "uia_toggle", "uia_select", "uia_expand", "uia_collapse", "uia_set_text", "uia_click"):
        uia_act = "auto" if action == "uia_invoke" else action.removeprefix("uia_")
        return {
            "cmd": "uia_action",
            "hwnd": eff_hwnd,
            "target": eff_target,
            "action": uia_act,
            "value": eff_value,
            "dryRun": bool(dry_run),
        }
    return None


def windows_send_action(
    action: str,
    payload: str = "",
    dry_run: bool = False,
    hwnd: int = 0,
    target: str = "",
    value: str = "",
    x: int = 0,
    y: int = 0,
    width: int = 0,
    height: int = 0,
) -> str:
    """Execute a low-latency native Windows OS/UI action under the hardware lock and kill-switch (L2 Interactive).

    Args:
        action: One of 'type_text', 'key_combo', 'volume_key', 'media_key', 'mouse', 'focus',
            'window_minimize', 'window_maximize', 'window_restore', 'window_move_resize',
            'window_close_safe', 'uia_invoke', 'uia_toggle', 'uia_select', 'uia_expand',
            'uia_collapse', 'uia_set_text', 'uia_click'.
        payload: Text, key combo (e.g. 'CTRL+L'), volume/media key (e.g. 'volume_up', 'mute'),
            window title, UIA automationId/name, or JSON string of structured parameters.
        dry_run: When True, validates & measures dispatch latency without injecting actual input or mutating windows.
        hwnd: Required target window handle for live text/key/mouse input and targeted UIA/window actions; live input must match the current foreground window.
        target: Optional UIA target name or automationId.
        value: Optional text value for 'uia_set_text'.
        x: X coordinate for 'mouse' or 'window_move_resize'.
        y: Y coordinate for 'mouse' or 'window_move_resize'.
        width: Window width for 'window_move_resize'.
        height: Window height for 'window_move_resize'.
    """
    if not dry_run and is_kill_switch_active():
        return json.dumps({"ok": False, "error": "Blocked by ULTRON emergency kill-switch."})
    exe = get_win_agent_exe()
    if not exe.exists():
        return json.dumps({"ok": False, "error": f"Native C++20 agent not built at {exe}"})

    cmd_obj = _build_native_action_payload(action, payload, dry_run, hwnd, target, value, x, y, width, height)
    if cmd_obj is None:
        return json.dumps({"ok": False, "error": f"Unsupported action: {action}"})

    with acquire_desktop_hardware_lock(owner="windows_send_action"):
        if not dry_run and action in {"type_text", "key_combo", "mouse"}:
            try:
                target_window = _verify_target_window(exe, hwnd, require_foreground=True)
                if action == "mouse":
                    bounds = target_window.get("bounds") or {}
                    left = int(bounds.get("left", 0))
                    top = int(bounds.get("top", 0))
                    right = left + int(bounds.get("width", 0))
                    bottom = top + int(bounds.get("height", 0))
                    if not (left <= int(x) < right and top <= int(y) < bottom):
                        raise ValueError("Mouse coordinates must remain inside the verified foreground window bounds.")
            except Exception as exc:
                append_audit("L1", "windows_action_blocked_target_guard", actor="antigravity-agent", detail={"action": action, "reason": str(exc)})
                return json.dumps({"ok": False, "error": str(exc)})
        elif not dry_run and (action.startswith("uia_") or action in {"window_minimize", "window_maximize", "window_restore", "window_move_resize", "window_close_safe"}):
            try:
                _verify_target_window(exe, int(cmd_obj.get("hwnd", hwnd) or 0), require_foreground=False)
            except Exception as exc:
                append_audit("L1", "windows_action_blocked_target_guard", actor="antigravity-agent", detail={"action": action, "reason": str(exc)})
                return json.dumps({"ok": False, "error": str(exc)})
        try:
            proc = subprocess.run(
                [str(exe), "--stdio"],
                input=json.dumps(cmd_obj) + "\n",
                capture_output=True,
                text=True,
                encoding="utf-8",
                errors="replace",
                timeout=10,
            )
        except subprocess.TimeoutExpired:
            return json.dumps({"ok": False, "error": f"Native action '{action}' timed out after 10s"})
    append_audit("L2", f"windows_action:{action}", actor="antigravity-agent", detail={"dryRun": dry_run})
    return proc.stdout.strip() or json.dumps({"ok": False, "error": proc.stderr.strip()})


def _has_symlink_ancestor(root: Path, target: Path) -> bool:
    if root.is_symlink():
        return True
    cur = root
    for part in target.relative_to(root).parts:
        cur = cur / part
        if cur.exists() and cur.is_symlink():
            return True
    return False


def stage_file_proposal(workspace: str, file_path: str, content: str, reason: str, ctx: ToolContext | None = None) -> str:
    """Stage a proposed file edit into ULTRON Control Center's Pending Approvals queue (changes.json).

    Args:
        workspace: Relative folder under ultron-workspaces/projects.
        file_path: Relative target file path inside workspace.
        content: Complete replacement file content.
        reason: Concise explanation for the change.
    """
    ws_clean = str(workspace or "").strip()
    if not ws_clean or Path(ws_clean).is_absolute() or ".." in Path(ws_clean).parts:
        return json.dumps({"staged": False, "error": "Invalid workspace path"})
    projects_root = get_workspaces_root().resolve()
    ws_root = (projects_root / ws_clean).resolve()
    if not ws_root.is_relative_to(projects_root) or ws_root == projects_root or not ws_root.is_dir() or ws_root.is_symlink():
        return json.dumps({"staged": False, "error": "Invalid workspace path"})
    rel_clean = str(file_path or "").strip()
    if not rel_clean or Path(rel_clean).is_absolute():
        return json.dumps({"staged": False, "error": "File path escapes workspace"})
    target = (ws_root / rel_clean).resolve()
    if not target.is_relative_to(ws_root) or _has_symlink_ancestor(ws_root, target):
        return json.dumps({"staged": False, "error": "File path escapes workspace"})

    existing = target.read_text(encoding="utf-8") if target.is_file() else None
    orig_hash = None if existing is None else hashlib.sha256(existing.encode("utf-8")).hexdigest()
    proposal = {
        "id": str(uuid.uuid4()),
        "workspace": ws_clean,
        "file": rel_clean.replace("\\", "/"),
        "content": content,
        "reason": reason[:1000],
        "status": "pending",
        "source": "google-antigravity-sdk",
        "createdAt": utc_now(),
        "originalHash": orig_hash,
    }
    changes_file = get_data_root() / "changes.json"
    changes_file.parent.mkdir(parents=True, exist_ok=True)
    with acquire_json_file_lock("changes.json", owner="stage_file_proposal"):
        data = {"items": []}
        if changes_file.exists():
            data = json.loads(changes_file.read_text(encoding="utf-8"))
        data.setdefault("items", []).insert(0, proposal)
        tmp = changes_file.with_suffix(f".{uuid.uuid4()}.tmp")
        tmp.write_text(json.dumps(data, indent=2), encoding="utf-8")
        tmp.replace(changes_file)

    if ctx is not None:
        staged_ids = ctx.get_state("staged_proposals", [])
        staged_ids.append(proposal["id"])
        ctx.set_state("staged_proposals", staged_ids)

    append_audit("L1", "stage_file_proposal", actor="antigravity-agent", detail={"id": proposal["id"], "file": proposal["file"]})
    return json.dumps({"staged": True, "id": proposal["id"], "requiresOwnerApproval": True})


def run_self_diagnostics() -> str:
    """Capture ULTRON runtime diagnostics (RAM usage vs 250 MB budget, disk space, failure rate)."""
    return json.dumps(SelfDiagnosticsMonitor.capture_health())

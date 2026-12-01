from __future__ import annotations

import json
import sys
from pathlib import Path

import pytest

ENGINE_ROOT = Path(__file__).resolve().parents[1]
if str(ENGINE_ROOT) not in sys.path:
    sys.path.insert(0, str(ENGINE_ROOT))

from ultron_agy.tools import windows_perceive, windows_send_action  # noqa: E402


@pytest.fixture(autouse=True)
def isolated_data_dir(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    data_dir = tmp_path / "ultron_data"
    data_dir.mkdir(parents=True, exist_ok=True)
    monkeypatch.setenv("ULTRON_DATA_DIR", str(data_dir))
    return data_dir


def test_windows_perceive_power_metrics_uia_and_screen_grab() -> None:
    power = json.loads(windows_perceive("power"))
    assert power["ok"] is True
    assert "hasBattery" in power
    assert "acOnline" in power
    assert "batteryPercent" in power

    metrics = json.loads(windows_perceive("metrics"))
    assert metrics["totalRamGB"] > 0
    assert "power" in metrics
    assert metrics["power"]["ok"] is True

    bad_uia = json.loads(windows_perceive("uia-tree", hwnd=999999))
    assert bad_uia["ok"] is False
    assert "invalid" in bad_uia["error"].lower()

    bad_grab = json.loads(windows_perceive("screen-grab", hwnd=999999))
    assert bad_grab["ok"] is False
    assert bad_grab["hwnd"] == 999999
    assert "invalid" in bad_grab["error"].lower()


def test_windows_send_action_volume_media_mouse_dry_run() -> None:
    for key in ("volume_up", "volume_down", "mute", "media_play", "media_next", "media_prev", "media_stop"):
        res = json.loads(windows_send_action("volume_key", key, dry_run=True))
        assert res["ok"] is True
        assert res["dryRun"] is True
        assert res["eventsSent"] == 2

    mouse_res = json.loads(windows_send_action("mouse", "middle_click", dry_run=True, x=120, y=240))
    assert mouse_res["ok"] is True
    assert mouse_res["dryRun"] is True

    # JSON-string payload without "action" must default to "move", not raw JSON string
    mouse_json_res = json.loads(windows_send_action("mouse", ' {"x": 10, "y": 20} ', dry_run=True))
    assert mouse_json_res["ok"] is True
    assert mouse_json_res["dryRun"] is True

    text_res = json.loads(windows_send_action("type_text", "café ✓", dry_run=True))
    assert text_res["ok"] is True
    assert text_res["dryRun"] is True


def test_windows_send_action_window_lifecycle_focus_and_uia_routing() -> None:
    for act in ("window_minimize", "window_maximize", "window_restore", "window_close_safe"):
        res = json.loads(windows_send_action(act, "", dry_run=True, hwnd=0))
        assert res["dryRun"] is True
        assert res["ok"] is False
        assert "HWND not found" in res["error"]

    mr = json.loads(windows_send_action("window_move_resize", "", dry_run=True, hwnd=0, x=10, y=10, width=300, height=200))
    assert mr["dryRun"] is True
    assert mr["ok"] is False

    # focus dry_run=True must honor dryRun and not fall back to title when hwnd is invalid
    focus_res = json.loads(windows_send_action("focus", "NonExistentUltronTitle", dry_run=True, hwnd=999999))
    assert focus_res["ok"] is False
    assert focus_res["dryRun"] is True

    # Invalid nonzero hwnd in UIA must NOT fall back to desktop root!
    stale_uia = json.loads(windows_send_action("uia_invoke", "Desktop", dry_run=True, hwnd=999999))
    assert stale_uia["ok"] is False
    assert "invalid" in stale_uia["error"].lower()

    # JSON-string payload without "target" must NOT leak raw JSON as target string
    missing_target = json.loads(windows_send_action("uia_invoke", '{"hwnd": 999999}', dry_run=True))
    assert missing_target["ok"] is False
    assert "required" in missing_target["error"].lower() or "invalid" in missing_target["error"].lower()

    for uia_act in ("uia_invoke", "uia_toggle", "uia_select", "uia_expand", "uia_collapse", "uia_set_text", "uia_click"):
        res = json.loads(windows_send_action(uia_act, "NonExistentUltronTestTarget", dry_run=True, value="hello"))
        assert res["ok"] is False
        assert "not found" in res["error"].lower() or "root" in res["error"].lower()


def test_automatic_agent_cannot_read_clipboard() -> None:
    res = json.loads(windows_perceive("clipboard"))
    assert res["ok"] is False
    assert res["error"] == "Unsupported perceive mode: clipboard"


def test_live_keyboard_input_requires_explicit_target_hwnd() -> None:
    res = json.loads(windows_send_action("type_text", "must not be sent", dry_run=False, hwnd=0))
    assert res["ok"] is False
    assert "target HWND" in res["error"]


def test_minimized_target_blocked_and_expected_hwnd_forwarded(monkeypatch: pytest.MonkeyPatch) -> None:
    from ultron_agy import tools as agy_tools

    monkeypatch.setattr(
        agy_tools,
        "_read_native_json",
        lambda _exe, cmd: {"foregroundHwnd": 4242}
        if cmd == "metrics"
        else {"windows": [{"hwnd": 4242, "minimized": True, "processPath": "C:\\Games\\HillClimbRacing.exe"}]},
    )
    with pytest.raises(ValueError, match="minimized"):
        agy_tools._verify_target_window(Path("ultron_win_agent.exe"), 4242, require_foreground=True)

    payload = agy_tools._build_native_action_payload("key_combo", "RIGHT", False, 4242, "", "", 0, 0, 0, 0)
    assert payload is not None and payload.get("expectedHwnd") == 4242


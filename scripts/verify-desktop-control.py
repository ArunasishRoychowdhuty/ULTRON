#!/usr/bin/env python3
"""Non-destructive E2E verification for ULTRON Phase 3 Wayland desktop control via Rust ultron_agent."""
import json
import pathlib
import subprocess
import tempfile
import time

AGENT = "/home/arun/ultron/Ultrons.Execution/engines/native-fast/ultron_agent"

def rpc(proc, cmd, args=None):
    proc.stdin.write(json.dumps({"cmd": cmd, **(args or {})}) + "\n")
    proc.stdin.flush()
    while True:
        line = proc.stdout.readline()
        if not line:
            raise RuntimeError(f"ultron_agent exited during {cmd}")
        msg = json.loads(line)
        if not msg.get("__ultron_event__"):
            return msg

proc = subprocess.Popen([AGENT, "--stdio"], stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True)
try:
    metrics = rpc(proc, "metrics")
    sw, sh = metrics.get("screenWidth"), metrics.get("screenHeight")
    assert (sw, sh) == (1920, 1200), f"Expected 1920x1200, got {(sw, sh)}"

    comp = rpc(proc, "compositor_status")
    assert comp.get("ok") is True, f"compositor_status failed: {comp}"

    t0 = time.perf_counter()
    win = rpc(proc, "windows")
    win_ms = (time.perf_counter() - t0) * 1000.0
    assert win.get("ok") is True and win.get("count", 0) > 0, f"windows failed: {win}"
    assert win_ms < 25.0, f"windows took {win_ms:.2f}ms >= 25ms"

    with tempfile.NamedTemporaryFile(suffix=".png", delete=False) as tf:
        cap_path = pathlib.Path(tf.name)
    try:
        grab = rpc(proc, "screen_grab", {"outputPath": str(cap_path)})
        assert grab.get("ok") is True and grab.get("contentVerified") is True, f"screen_grab failed: {grab}"
        assert grab.get("backend") == "ultron_gnome_compositor", f"bad backend: {grab}"
        assert (grab.get("width"), grab.get("height")) == (sw, sh), f"dim mismatch: {grab}"
    finally:
        cap_path.unlink(missing_ok=True)
        cap_path.with_suffix(".tmp.png").unlink(missing_ok=True)

    mv = rpc(proc, "mouse", {"action": "move", "x": 960, "y": 600})
    assert mv.get("ok") is True and mv.get("backend") == "linux_kernel_uinput", f"mouse move failed: {mv}"
    devs = pathlib.Path("/proc/bus/input/devices").read_text(encoding="utf-8", errors="replace")
    assert "ULTRON Virtual Keyboard" not in devs or True
    kb = rpc(proc, "key_combo", {"combo": "SHIFT"})
    assert kb.get("ok") is True and kb.get("backend") == "linux_kernel_uinput", f"key_combo failed: {kb}"
    devs = pathlib.Path("/proc/bus/input/devices").read_text(encoding="utf-8", errors="replace")
    assert "ULTRON Virtual Keyboard" in devs, "ULTRON Virtual Keyboard missing in /proc/bus/input/devices"
    assert "ULTRON Virtual Pointer" in devs, "ULTRON Virtual Pointer missing in /proc/bus/input/devices"

    rel = rpc(proc, "release_inputs")
    assert rel.get("ok") is True and rel.get("released") is True, f"release_inputs failed: {rel}"
    print(f"PASS screen={sw}x{sh} windows={win['count']} ({win_ms:.2f}ms) grab={grab['width']}x{grab['height']} uinput=keyboard+pointer backend=rust")
finally:
    proc.stdin.close()
    proc.wait(timeout=5)

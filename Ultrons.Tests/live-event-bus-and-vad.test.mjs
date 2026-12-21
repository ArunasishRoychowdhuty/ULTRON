import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import path from "node:path";

process.env.ULTRON_AUTO_DUCK = "0";
process.env.ULTRON_DISABLE_UNIX_SOCKET = "1";

import { agentEventBus, emitOsEvent, getPrunedOsContext } from "../Ultrons.Brain/runtime/agent-event-bus.mjs";
import { parseDbusNotificationBlock, parseUdevUsbBlock, parseUdevBatteryBlock } from "../Ultrons.Execution/system/os-event-daemon.mjs";
import { registerTtsCancelHook, setAssistantSpeaking, triggerBargeIn, getVoiceStatus } from "../Ultrons.Execution/voice/voice-service.mjs";

const execFileAsync = promisify(execFile);

test("Asynchronous OS Event Bus deduplicates bursts and prunes low-priority noise", () => {
  agentEventBus.resetForTest();
  const r1 = emitOsEvent("OS_NOTIFICATION", { appName: "Slack", summary: "Build failed" }, { priority: "high", dedupeKey: "slack:1", dedupeWindowMs: 5000 });
  const r2 = emitOsEvent("OS_NOTIFICATION", { appName: "Slack", summary: "Build failed" }, { priority: "high", dedupeKey: "slack:1", dedupeWindowMs: 5000 });
  assert.equal(Boolean(r1.id), true);
  assert.equal(r2.suppressed, true);

  emitOsEvent("OS_USB_EVENT", { action: "add", vendor: "Logitech", model: "Mouse" }, { priority: "low", dedupeWindowMs: 0 });
  emitOsEvent("OS_BATTERY_EVENT", { percent: 12, onBattery: true }, { priority: "critical", dedupeWindowMs: 0 });

  const pruned = getPrunedOsContext({ maxItems: 5, minPriority: "normal" });
  assert.equal(pruned.length, 2);
  assert.equal(pruned[0].type, "OS_BATTERY_EVENT");
  assert.equal(pruned[0].priority, "critical");
  assert.equal(pruned[1].type, "OS_NOTIFICATION");
});

test("Native Ubuntu D-Bus notification, UPower battery, and USB udev parsers extract structured signals", () => {
  const notif = parseDbusNotificationBlock('method call sender=:1.42 member=Notify\n string "WhatsApp"\n uint32 0\n string ""\n string "OTP Alert"\n string "Your code is 4921"');
  assert.equal(notif?.appName, "WhatsApp");
  assert.equal(notif?.priority, "high");

  const usb = parseUdevUsbBlock("ACTION=add\nDEVTYPE=usb_device\nID_VENDOR_FROM_DATABASE=SanDisk\nID_MODEL_FROM_DATABASE=Ultra_USB_3.0\nDEVNAME=/dev/bus/usb/001/004");
  assert.equal(usb?.action, "add");
  assert.equal(usb?.vendor, "SanDisk");
  assert.equal(usb?.model, "Ultra USB 3.0");

  const bat = parseUdevBatteryBlock('signal path=/org/freedesktop/UPower/devices/battery_BAT0\n string "Percentage"\n variant double 14.0\n string "OnBattery"\n variant boolean true');
  assert.equal(bat?.percent, 14);
  assert.equal(bat?.onBattery, true);
  assert.equal(bat?.priority, "critical");
});

test("Barge-in immediately cancels active TTS hooks and emits VOICE_BARGE_IN on EcosystemEventBus", () => {
  agentEventBus.resetForTest();
  let cancelled = false;
  const unreg = registerTtsCancelHook(() => { cancelled = true; });
  setAssistantSpeaking(true);
  const ev = triggerBargeIn({ latencyMs: 60, rms: 0.08, dbfs: -21.9 });
  unreg();
  assert.equal(cancelled, true);
  assert.equal(ev.wasSpeaking, true);
  assert.equal(ev.cancelledHooks >= 1, true);
  assert.equal(getVoiceStatus().bargeInCount >= 1, true);
});

test("Python LocalAdaptiveVad detects human speech onset in <= 100ms (sub-200ms target)", async () => {
  const pyScript = `
import math, struct, sys
sys.path.insert(0, ${JSON.stringify(path.resolve("Ultrons.Execution/engines/voice-engine"))})
from linux_mic_capture import LocalAdaptiveVad, VAD_FRAME_SAMPLES, SAMPLE_RATE, _load_rust_audio, _compute_spectrum_24_pcm

assert _load_rust_audio() is not None, "LocalAdaptiveVad must load compiled Rust libultron_fast.so"
vad = LocalAdaptiveVad()
# 5 silence frames (100ms)
silence = struct.pack(f"<{VAD_FRAME_SAMPLES}h", *([20] * VAD_FRAME_SAMPLES))
for _ in range(5):
    r = vad.analyze_frame(silence)
    assert r["transition"] is None

# Synthetic 440Hz speech-like tone frames (20ms each)
tone = struct.pack(f"<{VAD_FRAME_SAMPLES}h", *[int(8000 * math.sin(2 * math.pi * 440 * i / SAMPLE_RATE)) for i in range(VAD_FRAME_SAMPLES)])
assert len(_compute_spectrum_24_pcm(tone)) == 24 and max(_compute_spectrum_24_pcm(tone)) > 0.1
onset_ms = None
for idx in range(1, 10):
    r = vad.analyze_frame(tone)
    if r["transition"] == "speech_start":
        onset_ms = idx * 20
        break
assert onset_ms is not None and onset_ms <= 100, f"Expected <=100ms onset, got {onset_ms}"

# Feed 30 silence frames -> expect speech_end
ended = False
for _ in range(32):
    r = vad.analyze_frame(silence)
    if r["transition"] == "speech_end":
        ended = True
        break
assert ended, "Expected speech_end transition after silence hangover"
print(f"VAD_OK onset_ms={onset_ms}")
`;
  const { stdout } = await execFileAsync("python3", ["-c", pyScript], { timeout: 8000 });
  assert.match(stdout, /VAD_OK onset_ms=60/);
});

test("Irreversible Safety Backstop permanently blocks catastrophic shell commands even in autonomous mode", async () => {
  const { executeTool, toolDefinitions } = await import("../Ultrons.Execution/tools/tools.mjs");
  const names = new Set(toolDefinitions.map(t => t.function?.name));
  assert.equal(names.has("linux_dbus_native"), true);
  assert.equal(names.has("linux_screen_ocr"), true);

  await assert.rejects(
    () => executeTool("run_shell_command", { command: "rm -rf /", dryRun: true }, { actorRole: "orchestrator" }),
    /Irreversible Safety Backstop|safety guard/i
  );
  await assert.rejects(
    () => executeTool("run_shell_command", { command: "mkfs.ext4 /dev/sda1", dryRun: true }, { actorRole: "orchestrator" }),
    /Irreversible Safety Backstop|safety guard/i
  );
  await assert.rejects(
    () => executeTool("run_shell_command", { command: ":(){ :|:& };:", dryRun: true }, { actorRole: "orchestrator" }),
    /Irreversible Safety Backstop|safety guard/i
  );
});

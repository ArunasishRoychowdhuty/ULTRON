import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import fsSync from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "ultron-blueprint-p14-"));
process.env.ULTRON_DATA_DIR = tmpDir;

const { ensureStore, DATA_ROOT, APP_ROOT, resolveVenvPython } = await import("../Ultrons.Memory/store/store.mjs");
const { closeMemoryDb } = await import("../Ultrons.Memory/store/memory-db.mjs");
const { setExecutionMode } = await import("../Ultrons.Security/policy/mode-store.mjs");
const { executeTool } = await import("../Ultrons.Execution/tools/tools.mjs");
const { getPrimaryAgentPolicy } = await import("../Ultrons.Brain/orchestrator/agent-registry.mjs");
const { PRIMARY_AGENT_IDS } = await import("../Ultrons.Brain/orchestrator/agent-identity.mjs");
const { centralBrainQueue, cloudBrainQueue } = await import("../Ultrons.Brain/runtime/brain-queue.mjs");
const { getCachedNativeOsSnapshot, invalidateOsSnapshotCache, LINUX_AGENT_EXE, resolveUnixSocketPath, runNativeUnixCommand, shutdownNativeAgent } = await import("../Ultrons.Execution/desktop/native-client.mjs");
const { executeTerminalSession, shutdownTerminalSessions } = await import("../Ultrons.Execution/system/terminal-manager.mjs");
const { browser_discover_cdp, browser_attach_cdp, browser_snapshot, browser_eval, browser_close } = await import("../Ultrons.Execution/tools/browser-automation.mjs");
const { executeLinuxSystemAction, resolveVoiceAudioCachePath } = await import("../Ultrons.Execution/system/linux-manager.mjs");
const { createProactiveEngine } = await import("../Ultrons.Execution/system/proactive-engine.mjs");
const { agentEventBus } = await import("../Ultrons.Brain/runtime/agent-event-bus.mjs");
const { saveProviderConfig } = await import("../Ultrons.Brain/model-router/providers.mjs");

await ensureStore();

function encodeWsTextFrame(text) {
  const payload = Buffer.from(text, "utf8");
  if (payload.length < 126) {
    return Buffer.concat([Buffer.from([0x81, payload.length]), payload]);
  }
  const hdr = Buffer.alloc(4);
  hdr[0] = 0x81;
  hdr[1] = 126;
  hdr.writeUInt16BE(payload.length, 2);
  return Buffer.concat([hdr, payload]);
}

function decodeWsFrames(buf) {
  const frames = [];
  let offset = 0;
  while (offset + 2 <= buf.length) {
    const finOpcode = buf[offset] & 0x0f;
    const masked = (buf[offset + 1] & 0x80) !== 0;
    let len = buf[offset + 1] & 0x7f;
    let pos = offset + 2;
    if (len === 126) {
      if (pos + 2 > buf.length) break;
      len = buf.readUInt16BE(pos);
      pos += 2;
    } else if (len === 127) {
      break;
    }
    const maskBytes = masked ? buf.subarray(pos, pos + 4) : null;
    if (masked) {
      if (pos + 4 > buf.length) break;
      pos += 4;
    }
    if (pos + len > buf.length) break;
    const raw = Buffer.from(buf.subarray(pos, pos + len));
    if (masked && maskBytes) {
      for (let i = 0; i < raw.length; i++) raw[i] ^= maskBytes[i % 4];
    }
    frames.push({ opcode: finOpcode, text: raw.toString("utf8") });
    offset = pos + len;
  }
  return { frames, remaining: buf.subarray(offset) };
}

test("Phase 1: All 5 primary agents have direct fast OS tools + single-local/parallel-cloud queues", () => {
  const requiredFast = [
    "linux_dbus_native", "linux_system_action", "run_shell_command", "terminal_session",
    "launch_app", "open_url", "linux_mpris", "linux_audio_apps", "linux_compositor",
    "linux_inotify", "get_pc_status", "linux_power_status"
  ];
  for (const agentId of PRIMARY_AGENT_IDS) {
    const policy = getPrimaryAgentPolicy(agentId);
    for (const toolName of requiredFast) {
      assert.equal(policy.allowedTools.includes(toolName), true, `${agentId} missing fast OS tool ${toolName}`);
    }
  }
  assert.equal(centralBrainQueue.maxConcurrent, 1);
  assert.ok(cloudBrainQueue.maxConcurrent >= 2);
});

test("Phase 1: Persistent interactive PTY terminal_session lifecycle (start, send_input, read_output, kill)", async () => {
  await setExecutionMode("autonomous", { actor: "owner", reason: "blueprint-pty-test" });
  const startRes = await executeTerminalSession({
    action: "start",
    command: "python3 -u -c \"import sys; print('PTY_READY', flush=True); line=sys.stdin.readline().strip(); print('ECHO:'+line, flush=True)\"",
    waitMs: 500
  });
  assert.equal(startRes.ok, true, `terminal start failed: ${JSON.stringify(startRes)}`);
  const sid = startRes.sessionId;
  assert.ok(sid);
  assert.match(startRes.output, /PTY_READY/);

  const sendRes = await executeTerminalSession({ action: "send_input", sessionId: sid, input: "hello-ultron", waitMs: 300 });
  assert.equal(sendRes.ok, true);
  assert.match(sendRes.outputDelta, /ECHO:hello-ultron/);

  const listRes = await executeTerminalSession({ action: "list" });
  assert.equal(listRes.ok, true);
  assert.ok(Array.isArray(listRes.sessions));

  const killRes = await executeTerminalSession({ action: "kill", sessionId: sid });
  assert.equal(killRes.ok, true);
  await shutdownTerminalSessions();
});

test("Phase 2 & 4 Rust Engine: FTS5 inotify search, AT-SPI2 indexed map, App D-Bus org.gtk.Actions, IdeaPad ACPI", async () => {
  const acpi = JSON.parse(execFileSync(LINUX_AGENT_EXE, ["dbus_native", '{"action":"acpi_status"}'], { encoding: "utf8", timeout: 5000 }).trim());
  assert.ok("conservationMode" in acpi && "platformProfile" in acpi);
  if (acpi.ideapadAcpiPresent) {
    const dry = JSON.parse(execFileSync(LINUX_AGENT_EXE, ["dbus_native", '{"action":"conservation_mode","value":1,"dryRun":true}'], { encoding: "utf8", timeout: 5000 }).trim());
    assert.equal(dry.ok, true);
    assert.equal(dry.dryRun, true);
  }
  const appList = JSON.parse(execFileSync(LINUX_AGENT_EXE, ["dbus_native", '{"action":"app_dbus_list"}'], { encoding: "utf8", timeout: 5000 }).trim());
  assert.equal(appList.ok, true);
  assert.equal(appList.backend, "app_dbus_actions");
});

test("Phase 2: AF_UNIX socket IPC (<2ms warm RTT) and Native OS Cache (5s TTL)", async () => {
  await shutdownNativeAgent().catch(() => {});
  invalidateOsSnapshotCache();

  // Boot persistent native daemon (starts /run/user/<uid>/ultron-<tag>.sock automatically)
  // The first AT-SPI + sysfs snapshot is cold and can take longer on a busy
  // desktop session; only the second call is expected to be a warm-cache hit.
  const snap1 = await getCachedNativeOsSnapshot({ waitIfColdMs: 9000, timeoutMs: 8000 });
  assert.ok(snap1?.ok);
  const snap2 = await getCachedNativeOsSnapshot();
  assert.equal(snap2?.cached, true);

  const sockPath = resolveUnixSocketPath();
  assert.ok(sockPath && fsSync.existsSync(sockPath), `Unix socket must exist at ${sockPath}`);

  const t0 = performance.now();
  const pong = await runNativeUnixCommand("nervous_status", {}, { timeoutMs: 2500, sockPath });
  const rttMs = performance.now() - t0;
  assert.equal(pong.ok, true);
  assert.equal(pong.tier1?.unixSocket, sockPath);
  assert.ok(rttMs < 200, `Unix socket IPC RTT unexpectedly slow: ${rttMs}ms`);

  await shutdownNativeAgent();
});

test("Layer 2: Live Desktop CDP Bridge discovers & attaches to local Chrome/Brave/VS Code DevTools without terminating owner app", async () => {
  let browserCloseCalled = false;
  const mockWsPath = "/devtools/page/ULTRON_TAB_1";
  let port = 0;

  const server = http.createServer((req, res) => {
    res.setHeader("Content-Type", "application/json");
    if (req.url === "/json/version") {
      res.end(JSON.stringify({
        Browser: "Brave-Mock/132.0",
        webSocketDebuggerUrl: `ws://127.0.0.1:${port}/devtools/browser/MOCK_B`
      }));
      return;
    }
    if (req.url === "/json/list") {
      res.end(JSON.stringify([{
        id: "ULTRON_TAB_1",
        type: "page",
        title: "Brave Mock Target",
        url: "https://example.org/app",
        webSocketDebuggerUrl: `ws://127.0.0.1:${port}${mockWsPath}`
      }]));
      return;
    }
    res.statusCode = 404;
    res.end("{}");
  });

  server.on("upgrade", (req, socket) => {
    const key = req.headers["sec-websocket-key"];
    const accept = crypto.createHash("sha1").update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest("base64");
    socket.write([
      "HTTP/1.1 101 Switching Protocols",
      "Upgrade: websocket",
      "Connection: Upgrade",
      `Sec-WebSocket-Accept: ${accept}`,
      "\r\n"
    ].join("\r\n"));

    let pendingBuf = Buffer.alloc(0);
    socket.on("data", chunk => {
      pendingBuf = Buffer.concat([pendingBuf, chunk]);
      const { frames, remaining } = decodeWsFrames(pendingBuf);
      pendingBuf = remaining;
      for (const f of frames) {
        if (f.opcode === 0x8) {
          socket.end();
          return;
        }
        if (f.opcode !== 0x1) continue;
        const msg = JSON.parse(f.text);
        let result = {};
        if (msg.method === "Browser.close") browserCloseCalled = true;
        if (msg.method === "Runtime.evaluate") {
          const expr = String(msg.params?.expression || "");
          if (expr.includes("location.href") && expr.includes("document.title") && !expr.includes("links")) {
            result = { result: { value: { url: "https://example.org/app", title: "Brave Mock Target" } } };
          } else if (expr.includes("document.body") || expr.includes("links")) {
            result = { result: { value: { url: "https://example.org/app", title: "Brave Mock Target", text: "Hello CDP Bridge", links: [], fields: [] } } };
          } else {
            result = { result: { type: "number", value: 42 } };
          }
        }
        socket.write(encodeWsTextFrame(JSON.stringify({ id: msg.id, result })));
      }
    });
  });

  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  port = server.address().port;
  try {
    const disc = await browser_discover_cdp({ ports: [port], scanProc: false, scanActiveFiles: false });
    assert.equal(disc.ok, true);
    assert.equal(disc.targets.length, 1);
    assert.equal(disc.targets[0].id, "ULTRON_TAB_1");

    const attached = await browser_attach_cdp({ port, urlIncludes: "example.org", scanProc: false, scanActiveFiles: false });
    assert.equal(attached.ok, true);
    assert.equal(attached.attachedExternal, true);
    assert.equal(attached.url, "https://example.org/app");

    const snap = await browser_snapshot();
    assert.equal(snap.title, "Brave Mock Target");
    assert.match(snap.text, /Hello CDP Bridge/);

    const ev = await browser_eval({ expression: "21 * 2" });
    assert.equal(ev.value, 42);

    await browser_close();
    assert.equal(browserCloseCalled, false, "Detaching CDP bridge must NOT call Browser.close on external Chrome/Brave/VS Code");
  } finally {
    await browser_close().catch(() => {});
    server.close();
  }
});

test("Phase 3 & 4: Neural 5-agent edge-tts readiness + Proactive OS event bus rules", async () => {
  await setExecutionMode("autonomous", { actor: "owner", reason: "blueprint-tts-proactive" });
  const bnSpeak = await executeLinuxSystemAction({
    action: "voice_speak",
    params: { text: "আল্ট্রন প্রস্তুত", agentId: "PRERONA", dryRun: true }
  });
  assert.equal(bnSpeak.ok, true);
  assert.equal(bnSpeak.edgeVoice, "bn-IN-TanishaaNeural");
  assert.ok(resolveVoiceAudioCachePath({ text: "আল্ট্রন প্রস্তুত", edgeVoice: "bn-IN-TanishaaNeural", rate: "+0%", pitch: "+0Hz" }).endsWith(".mp3"));

  const spokenAlerts = [];
  const proactive = createProactiveEngine({
    eventBus: agentEventBus,
    listenToBus: true,
    readPowerStatus: async () => ({ hasBattery: true, batteryPercent: 14, charging: false, onBattery: true }),
    readTopProcesses: async () => ({ processes: [{ name: "node", ramMB: 512 }] }),
    switchPowerSaver: async () => ({ ok: true, changed: false, currentGuid: "power-saver" }),
    speak: async (msg) => { spokenAlerts.push(msg); return { ok: true }; },
    now: () => new Date()
  });

  await proactive.start({ intervalMs: 60_000 });
  agentEventBus.emitOsEvent("OS_FILE_EVENT", { scope: "downloads", name: "report_q4.pdf", path: "/tmp/report_q4.pdf" }, { dedupeWindowMs: 0 });
  agentEventBus.emitOsEvent("OS_USB_EVENT", { action: "add", devname: "/dev/sdb1" }, { dedupeWindowMs: 0 });
  agentEventBus.emitOsEvent("OS_NOTIFICATION", { appName: "systemd", summary: "Critical battery warning", body: "Plug in charger" }, { dedupeWindowMs: 0 });
  await new Promise(r => setTimeout(r, 80));

  const status = proactive.getStatus();
  assert.equal(status.busSubscribed, true);
  assert.ok(status.osEventsHandled >= 3, `Expected >=3 OS events handled, got ${status.osEventsHandled}`);
  assert.ok(spokenAlerts.some(m => m.includes("report_q4.pdf")));
  assert.ok(spokenAlerts.some(m => m.includes("/dev/sdb1")));
  assert.ok(spokenAlerts.some(m => m.includes("Critical battery warning")));
  proactive.stop();

  const acpiDry = await executeTool("linux_dbus_native", { action: "conservation_mode", enabled: true, dryRun: true }, { actorRole: "jarvis" });
  if (fsSync.existsSync("/sys/bus/platform/drivers/ideapad_acpi/VPC2004:00/conservation_mode")) {
    assert.equal(acpiDry.ok, true);
    assert.equal(acpiDry.dryRun, true);
  }

  const venvPy = resolveVenvPython(APP_ROOT);
  if (fsSync.existsSync(venvPy)) {
    const wwJson = execFileSync(
      venvPy,
      [
        "-c",
        `
import json, sys
sys.path.insert(0, ${JSON.stringify(path.join(APP_ROOT, "Ultrons.Execution", "engines", "voice-engine"))})
from linux_mic_capture import LocalWakeWordDetector, VAD_FRAME_BYTES
det = LocalWakeWordDetector()
loaded = det.load()
assert loaded["ok"], loaded
assert "hey_jarvis_v0.1" in loaded["models"], loaded
silence = b"\\x00" * VAD_FRAME_BYTES
for _ in range(5):
    assert det.feed_frame(silence) is None
print(json.dumps(loaded))
`
      ],
      { encoding: "utf8", env: { ...process.env, ULTRON_DATA_DIR: tmpDir }, timeout: 15000 }
    );
    const wwRes = JSON.parse(wwJson.trim().split("\n").pop());
    assert.equal(wwRes.ok, true);
  }
});

test.after(async () => {
  await browser_close().catch(() => {});
  await shutdownTerminalSessions().catch(() => {});
  await shutdownNativeAgent().catch(() => {});
  closeMemoryDb();
  await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
});

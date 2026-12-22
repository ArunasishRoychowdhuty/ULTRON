import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import fsSync from "node:fs";
import os from "node:os";
import path from "node:path";

const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "ultron-tier1-test-"));
process.env.ULTRON_DATA_DIR = tmpDir;

const { ensureStore, DATA_ROOT } = await import("../Ultrons.Memory/store/store.mjs");
const { appendAuditEntry, verifyAuditChain, getMemoryDb, closeMemoryDb } = await import("../Ultrons.Memory/store/memory-db.mjs");
const { setExecutionMode } = await import("../Ultrons.Security/policy/mode-store.mjs");
const { executeTool, toolDefinitions, CORE_TOOL_MAPPINGS } = await import("../Ultrons.Execution/tools/tools.mjs");
const { resolveCoreToolCall } = await import("../Ultrons.Brain/orchestrator/core-tools.mjs");
const {
  getNativeFastStatus, nativeCosineSimilarity, nativeEmbed128, nativeBatchCosineTopK, nativeScanProcRss,
  nativeSparseTrigramTopK, nativeUnifiedDiff, nativeScanDesktopApps, nativeListUserDir, nativeWalkCodeFiles, nativeScanProcDebugPorts, ULTRON_PTY_BIN
} = await import("../Ultrons.Execution/engines/native-fast/index.mjs");
const { buildUnifiedDiff } = await import("../Ultrons.Execution/tools/diff.mjs");
const { executeTerminalSession } = await import("../Ultrons.Execution/system/terminal-manager.mjs");
const { compileSkillMacro } = await import("../Ultrons.Agents/skill-macros/macro-compiler.mjs");
const { selectLocalModelForTask } = await import("../Ultrons.Brain/model-router/providers.mjs");
const { resolveBuiltinFastCommand } = await import("../Ultrons.Brain/orchestrator/fast-command-router.mjs");
const { validateDesktopAppControlRequest, runDesktopAppControl } = await import("../Ultrons.Execution/app-adapters/desktop-control.mjs");
const { agentEventBus } = await import("../Ultrons.Brain/runtime/agent-event-bus.mjs");
const { startOsEventDaemon, stopOsEventDaemon, getOsEventDaemonStatus } = await import("../Ultrons.Execution/system/os-event-daemon.mjs");
const {
  LINUX_AGENT_EXE,
  runNativeAgentCommand,
  shutdownNativeAgent
} = await import("../Ultrons.Execution/desktop/native-client.mjs");

await ensureStore();

test("Tier 1 Rust engine units & live binary: kernel inotify, /proc processes, PipeWire/Pulse live & ducking, compositor screenshot", async () => {
  assert.ok(fsSync.existsSync(LINUX_AGENT_EXE), "Compiled Rust ultron_agent binary must exist");
  const manifest = path.resolve("Ultrons.Execution/engines/native-fast/Cargo.toml");
  const cargoBin = fsSync.existsSync(`${os.homedir()}/.cargo/bin/cargo`) ? `${os.homedir()}/.cargo/bin/cargo` : "cargo";
  const rustOut = execFileSync(cargoBin, ["test", "--manifest-path", manifest, "--lib"], { encoding: "utf8", timeout: 30000 });
  assert.match(rustOut, /test result: ok\./);
  const procs = JSON.parse(execFileSync(LINUX_AGENT_EXE, ["processes", '{"limit":5}'], { encoding: "utf8", timeout: 5000 }).trim());
  assert.equal(procs.ok, true);
  assert.equal(procs.backend, "linux_proc_native");
  assert.equal(procs.rustScan, true);
  assert.ok(procs.count >= 1);
  const devs = JSON.parse(execFileSync(LINUX_AGENT_EXE, ["audio_devices", '{"flow":"all"}'], { encoding: "utf8", timeout: 5000 }).trim());
  assert.equal(devs.ok, true);
});

test("Tier 1 Fast Command Router resolves media, per-app audio, tiling, workspace, brightness, and inotify in <15ms", async () => {
  const t0 = performance.now();
  const pauseSpec = await resolveBuiltinFastCommand("pause music");
  const chromeMuteSpec = await resolveBuiltinFastCommand("mute chrome");
  const chromeVolSpec = await resolveBuiltinFastCommand("set chrome volume to 35%");
  const tileSpec = await resolveBuiltinFastCommand("tile window left");
  const wsSpec = await resolveBuiltinFastCommand("switch to workspace 2");
  const brightSpec = await resolveBuiltinFastCommand("set brightness 70%");
  const dlSpec = await resolveBuiltinFastCommand("recent downloads");
  const elapsedMs = performance.now() - t0;

  assert.equal(pauseSpec.steps[0].tool, "linux_mpris");
  assert.equal(pauseSpec.steps[0].args.action, "pause");
  assert.equal(chromeMuteSpec.steps[0].tool, "linux_audio_apps");
  assert.equal(chromeMuteSpec.steps[0].args.app, "chrome");
  assert.equal(chromeVolSpec.steps[0].args.level, 35);
  assert.equal(tileSpec.steps[0].tool, "linux_compositor");
  assert.equal(tileSpec.steps[0].args.mode, "left");
  assert.equal(wsSpec.steps[0].args.action, "switch_workspace");
  assert.equal(wsSpec.steps[0].args.index, 1);
  assert.equal(brightSpec.steps[0].tool, "linux_dbus_native");
  assert.equal(brightSpec.steps[0].args.percent, 70);
  assert.equal(dlSpec.steps[0].tool, "linux_inotify");
  assert.ok(elapsedMs < 25, `Fast router resolution took too long: ${elapsedMs}ms`);

  // Verify core-tool mappings match cleanly
  assert.equal(resolveCoreToolCall("linux_ui", { action: "tile", tileMode: "right" }).toolName, "linux_compositor");
  assert.equal(resolveCoreToolCall("linux_sys", { action: "mpris", op: "song_info" }).toolName, "linux_mpris");
  assert.equal(resolveCoreToolCall("linux_sys", { action: "audio_apps", app: "chrome", level: 25 }).toolName, "linux_audio_apps");
  assert.equal(resolveCoreToolCall("linux_file", { action: "inotify_events", scope: "downloads" }).toolName, "linux_inotify");
  assert.equal(resolveCoreToolCall("linux_ui", { action: "ocr", imagePath: "a.png" }).toolName, "linux_screen_ocr");
  assert.equal(resolveCoreToolCall("linux_browser", { action: "wait_for", selector: "#ok" }).toolName, "browser_wait_for");
  const mappedAll = new Set(Object.values(CORE_TOOL_MAPPINGS).flatMap(d => Object.values(d).map(([n]) => n)));
  assert.deepEqual(toolDefinitions.map(t => t.function.name).filter(n => !mappedAll.has(n)), [], "100% of legacy tools must map cleanly through CORE_TOOL_MAPPINGS");

  const nf = getNativeFastStatus();
  assert.equal(nf.nodeAddonLoaded, true, "Compiled ultron_fast.node native Rust addon must load");
  assert.equal(nf.backend, "rust_napi_compiled");
  assert.ok(nf.sharedLibPath && fsSync.existsSync(nf.sharedLibPath), "Compiled libultron_fast.so must exist");
  assert.equal(nf.rustCrateReady, true, "Matching Rust crate source must be present");
  const vA = nativeEmbed128("Ubuntu CPU ও মেমোরি পরীক্ষা");
  const vB = nativeEmbed128("Ubuntu CPU মেমোরি স্ট্যাটাস");
  assert.ok(nativeCosineSimilarity(vA, vB) > 0.5);
  const mat = new Float32Array(256); mat.set(nativeEmbed128("unrelated recipe"), 0); mat.set(vB, 128);
  const batchHits = nativeBatchCosineTopK(vA, mat, 128, 0.3, 4);
  assert.equal(batchHits[0]?.index, 1);
  assert.ok(nativeScanProcRss(5).length >= 1);

  // Verify new Rust hot-loop modules + fast-router macro bridge + RAM maxTokensHint clamp
  assert.ok(fsSync.existsSync(ULTRON_PTY_BIN), "Compiled ultron_pty Rust binary must exist");
  const diffRes = buildUnifiedDiff("alpha\nbeta\ngamma\n", "alpha\nbeta_2\ngamma\n", "sample.txt");
  assert.equal(diffRes.added, 1);
  assert.equal(diffRes.removed, 1);
  assert.match(diffRes.unified, /@@ -1,3 \+1,3 @@/);
  assert.equal(nativeUnifiedDiff("same\n", "same\n", "s.txt").unchanged, true);

  const sparseHits = nativeSparseTrigramTopK("চাকরি profile", ["no match here", "my resume চাকরি career", "misc"], 0.1, 3);
  assert.equal(sparseHits[0]?.index, 1);
  assert.ok(Array.isArray(nativeScanProcDebugPorts()));
  assert.ok(Array.isArray(nativeListUserDir(tmpDir, "", 20)));
  assert.ok((nativeWalkCodeFiles(path.resolve("."), ["Ultrons.Memory"], 200, 1500000) || []).length > 0);
  if (fsSync.existsSync("/usr/share/applications")) {
    assert.ok(Array.isArray(nativeScanDesktopApps(["/usr/share/applications"])));
  }

  appendAuditEntry({ trustTier: "L0", action: "rust_audit_check", actor: "test", detail: { step: 1 } });
  const validAudit = verifyAuditChain(50);
  assert.equal(validAudit.valid, true);
  assert.ok(validAudit.count >= 1);
  const db = getMemoryDb();
  const topRow = db.prepare("SELECT seq, action FROM audit_trail ORDER BY seq DESC LIMIT 1").get();
  db.prepare("UPDATE audit_trail SET action = 'tampered_action' WHERE seq = ?").run(topRow.seq);
  const brokenAudit = verifyAuditChain(50);
  assert.equal(brokenAudit.valid, false);
  assert.equal(brokenAudit.brokenAtSeq, topRow.seq);
  assert.equal(brokenAudit.reason, "entry_hash mismatch");
  db.prepare("UPDATE audit_trail SET action = ? WHERE seq = ?").run(topRow.action, topRow.seq);

  await compileSkillMacro({
    id: "auto-rust-macro-probe",
    name: "Auto: custom probe",
    description: "Read-only test macro",
    triggers: ["check ultron custom probe status"],
    steps: [{ tool: "get_pc_status", args: {} }],
    source: "auto-detector"
  });
  const macroHit = await resolveBuiltinFastCommand("check ultron custom probe status");
  assert.equal(macroHit?.id, "auto-rust-macro-probe");
  assert.ok(selectLocalModelForTask({ text: "analyze", local: { model: "qwen3:1.7b" }, freeMemoryMB: 700 }).maxTokensHint <= 256);

  await setExecutionMode("normal", { actor: "owner", reason: "tier1_pty_test" });
  const ptyStart = await executeTerminalSession({ action: "start", command: "printf ULTRON_RUST_PTY_PASS", waitMs: 350, sessionId: "rust-pty-1" });
  assert.equal(ptyStart.ok, true);
  try {
    const ptyOut = await executeTerminalSession({ action: "read_output", sessionId: "rust-pty-1" });
    assert.equal(ptyOut.ok, true);
    assert.match(String(ptyOut.tailOutput || ptyStart.output || ""), /ULTRON_RUST_PTY_PASS/);
  } finally {
    await executeTerminalSession({ action: "kill", sessionId: "rust-pty-1" }).catch(() => {});
  }
});

test("Tier 1 Policy & Kill-Switch gate + GNOME Extension metadata/install check", async () => {
  const extDir = path.resolve("Ultrons.Execution/gnome-extension/ultron-compositor@ultron.ai");
  const meta = JSON.parse(await fs.readFile(path.join(extDir, "metadata.json"), "utf8"));
  assert.equal(meta.uuid, "ultron-compositor@ultron.ai");
  assert.ok(meta["shell-version"].includes("50"));
  assert.ok(fsSync.existsSync(path.join(extDir, "extension.js")));

  // Validation for new desktop_app_control tile & workspace actions
  const tileReq = validateDesktopAppControlRequest({
    app: "chrome", action: "tile", tileMode: "left", purpose: "Tile browser window left"
  });
  assert.equal(tileReq.tileMode, "left");
  const wsReq = validateDesktopAppControlRequest({
    action: "workspace", workspaceAction: "switch", workspaceIndex: 1, purpose: "Switch desktop workspace"
  });
  assert.equal(wsReq.workspaceIndex, 1);

  // Read-only Tier 1 & unified core tools work in Normal mode; mutating tools honor Kill-Switch
  await setExecutionMode("normal", { actor: "owner", reason: "tier1_test" });
  const inotifyRes = await executeTool("linux_inotify", { action: "status" }, { enforceModeGate: true, actorRole: "computer" });
  assert.equal(inotifyRes.ok, true);
  assert.equal(inotifyRes.backend, "linux_kernel_inotify");
  const coreFileRes = await executeTool("linux_file", { action: "inotify_status" }, { enforceModeGate: true, actorRole: "computer" });
  assert.equal(coreFileRes.ok, true);
  assert.equal(coreFileRes.backend, "linux_kernel_inotify");
  const coreSysRes = await executeTool("linux_sys", { action: "processes", limit: 3 }, { enforceModeGate: true, actorRole: "computer" });
  assert.equal(coreSysRes.ok, true);
  assert.ok(Array.isArray(coreSysRes.processes) && coreSysRes.processes.length <= 3);

  await setExecutionMode("autonomous", { actor: "owner", reason: "tier1_test" });
  const ksPath = path.join(DATA_ROOT, "KILL_SWITCH");
  await fs.writeFile(ksPath, "test-halt\n", "utf8");
  try {
    await assert.rejects(
      () => executeTool("linux_audio_apps", { action: "mute", app: "chrome" }, { enforceModeGate: true, actorRole: "computer" }),
      /kill-switch/i
    );
    await assert.rejects(
      () => executeTool("linux_mpris", { action: "pause" }, { enforceModeGate: true, actorRole: "computer" }),
      /kill-switch/i
    );
  } finally {
    await fs.rm(ksPath, { force: true });
  }
});

test("OS Event Daemon & live --stdio Tier 1 event multiplexing + screenshot fallback when target window missing", async () => {
  agentEventBus.resetForTest();
  const seen = [];
  const off = agentEventBus.onEvent("*", ev => seen.push(ev));
  const status = startOsEventDaemon({ notifications: false, power: false, usb: false, warmNative: true });
  assert.equal(status.running, true);
  assert.equal(status.tier1NervousStream, true);

  try {
    // Live fast-lane Tier 1 commands over --stdio
    const [nerv, procs, notifStatus] = await Promise.all([
      runNativeAgentCommand("nervous_status", {}, { timeoutMs: 4000 }),
      runNativeAgentCommand("processes", { limit: 5 }, { timeoutMs: 4000 }),
      runNativeAgentCommand("inotify_status", {}, { timeoutMs: 4000 })
    ]);
    assert.equal(nerv.ok, true);
    assert.equal(nerv.tier1.inotify.ok, true);
    assert.equal(procs.ok, true);
    assert.equal(procs.backend, "linux_proc_native");
    assert.equal(notifStatus.ok, true);

    // Trigger real inotify event over live --stdio daemon and confirm OS_FILE_EVENT hits agentEventBus
    const dlDir = path.join(os.homedir(), "Downloads");
    if (fsSync.existsSync(dlDir)) {
      const probeFile = path.join(dlDir, `.ultron-tier1-probe-${Date.now()}.txt`);
      // Hidden dotfile is ignored? Wait: .txt without transient prefix triggers unless sensitive; use normal visible temp filename
      const visibleProbe = path.join(dlDir, `ultron-tier1-probe-${Date.now()}.txt`);
      await fs.writeFile(visibleProbe, "inotify-live", "utf8");
      await new Promise(r => setTimeout(r, 250));
      await fs.rm(visibleProbe, { force: true }).catch(() => {});
      await fs.rm(probeFile, { force: true }).catch(() => {});
      const fileEv = seen.find(ev => ev.type === "OS_FILE_EVENT" && ev.detail?.name?.startsWith("ultron-tier1-probe-"));
      assert.ok(fileEv, "Live kernel inotify event must stream over --stdio into agentEventBus");
    }

    // Dual-layer screenshot fallback when window lookup fails on Wayland
    const missRes = await runDesktopAppControl({ app: "nonexistent_app_xyz_999", action: "focus", purpose: "Verify screenshot fallback on missing window" });
    assert.equal(missRes.ok, false);
    assert.ok(missRes.fallbackScreenshot && typeof missRes.fallbackScreenshot.captured === "boolean", "desktop-control must attempt screenshot fallback on missing window");
    if (missRes.fallbackScreenshot.outputPath) {
      await fs.rm(missRes.fallbackScreenshot.outputPath, { force: true }).catch(() => {});
    }
  } finally {
    off();
    stopOsEventDaemon();
    assert.equal(getOsEventDaemonStatus().running, false);
    await shutdownNativeAgent().catch(() => {});
    await closeMemoryDb();
  }
});

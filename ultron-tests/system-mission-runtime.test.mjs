import assert from "node:assert/strict";
import fs from "node:fs/promises";
import fsSync from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";

const tmpDataDir = await fs.mkdtemp(path.join(os.tmpdir(), "ultron-sys-mission-test-"));
process.env.ULTRON_DATA_DIR = tmpDataDir;

const { ensureStore, WORKSPACE_ROOT } = await import("../ultron-core/ultron-memory/store.mjs");
const { closeMemoryDb } = await import("../ultron-core/ultron-memory/memory-db.mjs");
const { withDesktopInputLock, shutdownNativeAgent } = await import("../ultron-core/ultron-desktop/native-client.mjs");
const { executeTool } = await import("../ultron-core/ultron-tools/tools.mjs");
const {
  createMission,
  getMission,
  runMissionDag,
  cancelMission,
  reconcileInterruptedMissionsOnStartup,
  reconcileMissionNode
} = await import("../ultron-core/ultron-missions/mission-supervisor.mjs");
const { inspectWindowsSystem, executeWindowsSystemAction } = await import("../ultron-core/ultron-system/windows-manager.mjs");
const { listAppAdapters, runAppAdapterWorkflow } = await import("../ultron-core/ultron-app-adapters/adapters.mjs");
const { rotateLogsIfNeeded, getAssistantRuntimeStatus, captureRuntimeHealthSnapshot } = await import("../ultron-core/ultron-runtime/gateway.mjs");

await ensureStore();

function startEphemeralServer() {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(process.cwd(), "ultron-apps", "ultron-control-center", "server", "server.mjs")], {
      cwd: process.cwd(),
      env: { ...process.env, ULTRON_PORT: "0", ULTRON_DATA_DIR: tmpDataDir },
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"]
    });
    let out = "", err = "";
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error("Timed out starting ephemeral ULTRON server: " + err));
    }, 15000);
    child.stdout.on("data", d => {
      out += d.toString();
      const m = out.match(/http:\/\/127\.0\.0\.1:(\d+)/);
      if (m) {
        clearTimeout(timer);
        resolve({ child, baseUrl: "http://127.0.0.1:" + m[1] });
      }
    });
    child.stderr.on("data", d => { err += d.toString(); });
    child.on("exit", code => {
      clearTimeout(timer);
      reject(new Error("Ephemeral server exited early (" + code + "): " + err));
    });
  });
}

function startWinFormsGuiFixture(title) {
  const pyExe = path.join(process.cwd(), ".venv", "Scripts", "python.exe");
  const scriptPath = path.join(tmpDataDir, "ultron_uia_fixture.py");
  const pySource = `
import ctypes, os, sys
from ctypes import wintypes

user32 = ctypes.WinDLL("user32", use_last_error=True)
gdi32 = ctypes.WinDLL("gdi32", use_last_error=True)
kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)

LRESULT = ctypes.c_ssize_t
WNDPROC = ctypes.WINFUNCTYPE(LRESULT, wintypes.HWND, wintypes.UINT, wintypes.WPARAM, wintypes.LPARAM)

user32.DefWindowProcW.argtypes = [wintypes.HWND, wintypes.UINT, wintypes.WPARAM, wintypes.LPARAM]
user32.DefWindowProcW.restype = LRESULT
user32.CreateWindowExW.argtypes = [
    wintypes.DWORD, wintypes.LPCWSTR, wintypes.LPCWSTR, wintypes.DWORD,
    ctypes.c_int, ctypes.c_int, ctypes.c_int, ctypes.c_int,
    wintypes.HWND, wintypes.HMENU, wintypes.HINSTANCE, wintypes.LPVOID
]
user32.CreateWindowExW.restype = wintypes.HWND
user32.SetWindowTextW.argtypes = [wintypes.HWND, wintypes.LPCWSTR]
kernel32.GetModuleHandleW.argtypes = [wintypes.LPCWSTR]
kernel32.GetModuleHandleW.restype = wintypes.HMODULE
gdi32.CreateSolidBrush.argtypes = [wintypes.DWORD]
gdi32.CreateSolidBrush.restype = wintypes.HBRUSH

class WNDCLASSEXW(ctypes.Structure):
    _fields_ = [
        ("cbSize", wintypes.UINT),
        ("style", wintypes.UINT),
        ("lpfnWndProc", WNDPROC),
        ("cbClsExtra", ctypes.c_int),
        ("cbWndExtra", ctypes.c_int),
        ("hInstance", wintypes.HINSTANCE),
        ("hIcon", wintypes.HANDLE),
        ("hCursor", wintypes.HANDLE),
        ("hbrBackground", wintypes.HBRUSH),
        ("lpszMenuName", wintypes.LPCWSTR),
        ("lpszClassName", wintypes.LPCWSTR),
        ("hIconSm", wintypes.HANDLE),
    ]

edit_hwnd = None

def py_wnd_proc(hwnd, msg, wparam, lparam):
    if msg == 0x0111 and (wparam & 0xFFFF) == 103 and edit_hwnd:
        user32.SetWindowTextW(edit_hwnd, "Clicked Via UIA")
        return 0
    if msg == 0x0002:
        user32.PostQuitMessage(0)
        return 0
    return user32.DefWindowProcW(hwnd, msg, wparam, lparam)

wnd_proc = WNDPROC(py_wnd_proc)
hinst = kernel32.GetModuleHandleW(None)
class_name = f"UltronPyFixture_{os.getpid()}"
wc = WNDCLASSEXW()
wc.cbSize = ctypes.sizeof(WNDCLASSEXW)
wc.lpfnWndProc = wnd_proc
wc.hInstance = hinst
wc.hbrBackground = gdi32.CreateSolidBrush(0x00503020)
wc.lpszClassName = class_name
user32.RegisterClassExW(ctypes.byref(wc))

hwnd = user32.CreateWindowExW(
    0, class_name, os.environ.get("ULTRON_GUI_TITLE", "ULTRON UIA Fixture"),
    0x00CF0000 | 0x10000000, 80, 80, 420, 220, None, None, hinst, None
)
edit_hwnd = user32.CreateWindowExW(
    0, "EDIT", "Initial WinForms Text",
    0x40000000 | 0x10000000 | 0x00800000,
    20, 20, 340, 28, hwnd, ctypes.c_void_p(101), hinst, None
)
btn_hwnd = user32.CreateWindowExW(
    0, "BUTTON", "UltronTestButton",
    0x40000000 | 0x10000000,
    20, 60, 180, 32, hwnd, ctypes.c_void_p(103), hinst, None
)
user32.ShowWindow(hwnd, 5)
user32.UpdateWindow(hwnd)
print(f"READY:{int(hwnd)}", flush=True)

msg = wintypes.MSG()
while user32.GetMessageW(ctypes.byref(msg), None, 0, 0) > 0:
    user32.TranslateMessage(ctypes.byref(msg))
    user32.DispatchMessageW(ctypes.byref(msg))
`;
  fsSync.writeFileSync(scriptPath, pySource, "utf8");

  return new Promise((resolve, reject) => {
    const child = spawn(pyExe, [scriptPath], {
      env: { ...process.env, ULTRON_GUI_TITLE: title },
      windowsHide: false,
      stdio: ["ignore", "pipe", "pipe"]
    });
    let out = "", err = "";
    const timer = setTimeout(() => {
      try { child.kill(); } catch {}
      reject(new Error("Win32 GUI fixture timed out: " + err));
    }, 10000);
    child.stdout.on("data", d => {
      out += d.toString();
      const m = out.match(/READY:(\d+)/);
      if (m) {
        clearTimeout(timer);
        resolve({ child, hwnd: Number(m[1]) });
      }
    });
    child.stderr.on("data", d => { err += d.toString(); });
  });
}

const sampleTmpDir = path.join(WORKSPACE_ROOT, "sample-project", "ultron-tmp-" + randomUUID().slice(0, 8));
const notepadTmpFile = "ULTRON-NOTEPAD-VERIFY-" + randomUUID().slice(0, 6) + ".txt";
const notepadTmpPath = path.join(WORKSPACE_ROOT, "sample-project", notepadTmpFile);
let srv = null;
let guiFixture = null;
let notepadPid = null;

try {
  // 1. Desktop hardware lock serialization & contention timeout
  let inFlight = false;
  await withDesktopInputLock("test-owner-a", async () => {
    inFlight = true;
    await assert.rejects(
      () => withDesktopInputLock("test-owner-b", async () => {}, 150),
      /Timed out waiting for ULTRON desktop input lock/i
    );
    inFlight = false;
  }, 2000);
  assert.equal(inFlight, false);

  // 2. Real WinForms desktop window: UIA tree, set_text, read_text, invoke button, PrintWindow pixel verification
  const fixtureTitle = "ULTRON UIA Fixture " + randomUUID().slice(0, 6);
  guiFixture = await startWinFormsGuiFixture(fixtureTitle);
  const hwnd = guiFixture.hwnd;
  assert.ok(hwnd > 0, "WinForms fixture must expose valid HWND");

  const winList = await executeTool("windows_list");
  assert.ok(winList.windows.some(w => Number(w.hwnd) === hwnd), "Fixture HWND must appear in windows_list");

  const uiaTree = await executeTool("windows_uia_tree", { hwnd, maxDepth: 3, maxNodes: 30 });
  assert.equal(uiaTree.ok, true);
  assert.ok(uiaTree.nodeCount >= 3);

  const readBefore = await executeTool("windows_uia_read_text", { hwnd, target: "101", maxChars: 200 });
  assert.equal(readBefore.ok, true);
  assert.match(readBefore.text, /Initial WinForms Text/);

  const setText = await executeTool("windows_uia_action", {
    targetHwnd: hwnd,
    target: "101",
    action: "set_text",
    value: "Verified Direct UIA Edit",
    purpose: "Test UIA set_text without mouse clicks"
  });
  assert.equal(setText.ok, true);

  const readAfterSet = await executeTool("windows_uia_read_text", { hwnd, target: "101", maxChars: 200 });
  assert.equal(readAfterSet.ok, true);
  assert.equal(readAfterSet.text, "Verified Direct UIA Edit");

  const invokeBtn = await executeTool("windows_uia_action", {
    targetHwnd: hwnd,
    target: "UltronTestButton",
    action: "invoke",
    purpose: "Test UIA button invoke without mouse"
  });
  assert.equal(invokeBtn.ok, true);
  await new Promise(r => setTimeout(r, 120));
  const readAfterClick = await executeTool("windows_uia_read_text", { hwnd, target: "101", maxChars: 200 });
  assert.equal(readAfterClick.text, "Clicked Via UIA");

  // Dangerous UIA label & out-of-bounds mouse guards
  await assert.rejects(
    () => executeTool("windows_uia_action", { targetHwnd: hwnd, target: "Delete Account", action: "invoke", purpose: "Check destructive label block" }),
    /destructive|security-sensitive/i
  );
  await assert.rejects(
    () => executeTool("windows_mouse", { targetHwnd: hwnd, x: -99999, y: -99999, action: "click", purpose: "Check missing foreground / bounds guard" }),
    /Foreground window|outside/i
  );

  const winCap = await executeTool("windows_screen_capture", { hwnd });
  assert.equal(winCap.ok, true, "PrintWindow capture on GUI fixture must succeed");
  assert.equal(winCap.contentVerified, true, "Captured window pixels must be contentVerified");
  assert.ok(fsSync.existsSync(winCap.outputPath));
  await fs.rm(winCap.outputPath, { force: true });

  guiFixture.child.kill();
  guiFixture = null;

  // 3. Application adapters: Notepad, Explorer, Edge (CDP), Settings
  const adapters = listAppAdapters();
  assert.ok(adapters.some(a => a.id === "notepad") && adapters.some(a => a.id === "explorer") && adapters.some(a => a.id === "edge") && adapters.some(a => a.id === "settings"));

  const expFolder = await runAppAdapterWorkflow({
    app: "explorer",
    action: "create_folder_and_verify",
    params: { workspace: "sample-project", folder: path.basename(sampleTmpDir) }
  });
  assert.equal(expFolder.ok, true);
  assert.equal(expFolder.verified, true);
  const expList = await runAppAdapterWorkflow({ app: "explorer", action: "list_workspace_dir", params: { workspace: "sample-project" } });
  assert.equal(expList.ok, true);
  assert.ok(expList.items.some(i => i.name === path.basename(sampleTmpDir)));

  const notepadRes = await runAppAdapterWorkflow({
    app: "notepad",
    action: "open_file_and_verify",
    params: { workspace: "sample-project", file: notepadTmpFile, content: "ULTRON Real Notepad Verification\nLine 2\n" }
  });
  notepadPid = notepadRes.pid;
  assert.equal(notepadRes.ok, true);
  assert.equal(notepadRes.windowDetected, true, "Real Notepad window must be detected");
  assert.equal(notepadRes.capture?.ok, true, "Real Notepad PrintWindow capture must succeed");
  assert.equal(notepadRes.capture?.contentVerified, true, "Real Notepad pixels must be contentVerified");
  if (notepadRes.capture?.outputPath) await fs.rm(notepadRes.capture.outputPath, { force: true });

  // Edge adapter against local ephemeral HTTP server
  const edgeSrv = http.createServer((req, res) => {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end("<html><head><title>ULTRON Edge Adapter</title></head><body><h1>Edge Verified</h1><a href='/ok'>Link</a></body></html>");
  });
  await new Promise(r => edgeSrv.listen(0, "127.0.0.1", r));
  try {
    const edgePort = edgeSrv.address().port;
    const edgeRes = await runAppAdapterWorkflow({
      app: "edge",
      action: "research_url",
      params: { url: `http://127.0.0.1:${edgePort}/`, screenshot: true }
    });
    assert.equal(edgeRes.ok, true);
    assert.equal(edgeRes.title, "ULTRON Edge Adapter");
    assert.match(edgeRes.textPreview, /Edge Verified/);
    assert.ok(edgeRes.screenshotBytes > 500);
  } finally {
    await new Promise(r => edgeSrv.close(r));
  }

  const settingsPages = await runAppAdapterWorkflow({ app: "settings", action: "list_pages" });
  assert.ok(settingsPages.pages.includes("display") && settingsPages.pages.includes("sound"));
  const calcDry = await runAppAdapterWorkflow({ app: "calculator", action: "calculate", params: { expression: "1000 - 500", dryRun: true } });
  assert.equal(calcDry.ok, true);
  assert.equal(calcDry.keySequence, "1000-500=");
  await assert.rejects(() => runAppAdapterWorkflow({ app: "calculator", action: "calculate", params: { expression: "calc && whoami" } }), /arithmetic/i);

  // 4. Windows System Manager (hardware/peripherals, inventory & L5 guards)
  const periph = await inspectWindowsSystem("peripherals", { fresh: true });
  assert.equal(periph.ok, true);
  assert.ok(Array.isArray(periph.cameras) && Array.isArray(periph.audioEndpoints) && Array.isArray(periph.keyboards) && Array.isArray(periph.pointingDevices));
  assert.ok(Array.isArray(periph.installedVoices) && periph.installedVoices.length >= 2);
  assert.equal(periph.activeUltronVoice, "Microsoft David Desktop");
  const summary = await inspectWindowsSystem("summary");
  assert.equal(summary.ok, true);
  assert.ok(summary.summary.display && summary.summary.power && summary.summary.storage && summary.summary.security && summary.summary.peripherals);

  await assert.rejects(() => executeWindowsSystemAction({ action: "disable_defender" }), /privileged L5/i);
  await assert.rejects(() => executeWindowsSystemAction({ action: "disable_firewall" }), /privileged L5/i);
  const dnsRes = await executeWindowsSystemAction({ action: "network_dns_probe", params: { hostname: "localhost" } });
  assert.equal(dnsRes.ok, true);
  const tempPrev = await executeWindowsSystemAction({ action: "storage_temp_preview" });
  assert.equal(tempPrev.ok, true);
  assert.equal(tempPrev.readOnlyPreview, true);
  const voiceDry = await executeWindowsSystemAction({ action: "voice_listen_once", params: { dryRun: true } });
  assert.equal(voiceDry.ok, true);
  assert.equal(voiceDry.dryRun, true);
  const speakDry = await executeWindowsSystemAction({ action: "voice_speak", params: { text: "ULTRON deep voice test", dryRun: true } });
  assert.equal(speakDry.ok, true);
  assert.equal(speakDry.voice, "Microsoft David Desktop");
  assert.equal(speakDry.pitch, "-22%");
  assert.equal(speakDry.rate, -1);

  // 5. Persistent Mission DAG + crash recovery + owner reconciliation
  const mId = "mission-crash-" + randomUUID().slice(0, 8);
  createMission({
    missionId: mId,
    objective: "Verify crash recovery and reconciliation",
    taskType: "coding",
    workspace: "sample-project",
    mode: "supervised",
    riskTier: "L1",
    nodes: [
      { nodeId: "plan", title: "Plan", role: "planner", dependsOn: [], idempotent: true },
      { nodeId: "execute", title: "Execute", role: "engineer", dependsOn: ["plan"], idempotent: false },
      { nodeId: "verify", title: "Verify", role: "verifier", dependsOn: ["execute"], idempotent: true }
    ]
  });
  let planRuns = 0;
  const firstRun = await runMissionDag(mId, {
    plan: async () => { planRuns++; return { output: "planned" }; },
    execute: async () => { throw new Error("Simulated process crash"); },
    verify: async () => ({ output: "verified" })
  }, { enforceMemoryBudget: false });
  assert.equal(firstRun.status, "reconciliation_required");
  assert.equal(planRuns, 1);

  // Also verify startup reconciler catches an abruptly killed mission left in 'interrupted' state
  const mCrashId = "mission-hard-crash-" + randomUUID().slice(0, 8);
  createMission({
    missionId: mCrashId,
    objective: "Verify startup reconciler catches interrupted mission",
    taskType: "coding",
    workspace: "sample-project",
    mode: "supervised",
    riskTier: "L1",
    nodes: [
      { nodeId: "plan", title: "Plan", role: "planner", dependsOn: [], idempotent: true },
      { nodeId: "execute", title: "Execute", role: "engineer", dependsOn: ["plan"], idempotent: false }
    ]
  });
  await runMissionDag(mCrashId, {
    plan: async () => ({ output: "ok" }),
    execute: async () => ({ output: "done" })
  }, { enforceMemoryBudget: false });
  const { getMemoryDb } = await import("../ultron-core/ultron-memory/memory-db.mjs");
  const mdb = getMemoryDb();
  mdb.prepare("UPDATE missions SET status = 'running' WHERE id = ?").run(mCrashId);
  mdb.prepare("UPDATE task_dag SET status = 'running' WHERE task_id = ? AND node_id = 'execute'").run(mCrashId);
  const reconciledStartup = await reconcileInterruptedMissionsOnStartup();
  assert.ok(reconciledStartup.some(r => r.missionId === mCrashId && r.status === "reconciliation_required"));

  // Attempting to resume before reconciliation must refuse replay of non-idempotent node
  const blockedResume = await runMissionDag(mId, {
    plan: async () => { planRuns++; return { output: "should-not-rerun" }; },
    execute: async () => ({ output: "should-not-rerun" }),
    verify: async () => ({ output: "verified" })
  }, { enforceMemoryBudget: false });
  assert.equal(blockedResume.status, "reconciliation_required");
  assert.equal(planRuns, 1, "Completed plan node must never re-run");

  // Reconcile via retry_node and resume cleanly
  await reconcileMissionNode(mId, { decision: "retry_node", nodeId: "execute", note: "Safe to retry after verification" });
  const resumed = await runMissionDag(mId, {
    plan: async () => { planRuns++; return { output: "bad" }; },
    execute: async () => ({ output: "executed_ok" }),
    verify: async () => ({ output: "verified_ok" })
  }, { enforceMemoryBudget: false });
  assert.equal(resumed.status, "completed");
  assert.equal(planRuns, 1, "Completed plan node remained skipped after resume");
  assert.deepEqual(resumed.skipped, ["plan"]);
  assert.equal(getMission(mId).status, "completed");

  // 6. Runtime gateway, log rotation & Control Center HTTP routes (Skill verify/rollback, Mission resume, System, Runtime)
  const logDir = path.join(tmpDataDir, "rot-logs");
  await fs.mkdir(logDir, { recursive: true });
  await fs.writeFile(path.join(logDir, "test.log"), "X".repeat(2048), "utf8");
  const rotated = await rotateLogsIfNeeded(logDir, 1024);
  assert.equal(rotated.length, 1);
  assert.equal(fsSync.existsSync(path.join(logDir, "test.log.1")), true);

  const assistantStatus = await getAssistantRuntimeStatus({ checkProcess: false });
  assert.equal(assistantStatus.controlCenterGateway.listening, true);
  const rtSnap = await captureRuntimeHealthSnapshot({ probeNative: false });
  assert.ok(["healthy", "degraded", "halted_by_kill_switch"].includes(rtSnap.status));
  assert.ok(rtSnap.resourceHealth && rtSnap.operationalReadiness, "Runtime health must expose separated resourceHealth and operationalReadiness");
  assert.equal(rtSnap.operationalReadiness.nativeAgentBuilt, true, "operationalReadiness must detect executableExists on ultron_win_agent.exe");
  assert.ok(Array.isArray(rtSnap.operationalReadiness.issues), "operationalReadiness must include explicit issues list");
  assert.equal(rtSnap.status, "degraded", "With no model configured in isolated tmpDataDir, overall status should reflect degraded readiness cleanly");

  srv = await startEphemeralServer();
  const baseUrl = srv.baseUrl;
  const localToken = (await fs.readFile(path.join(tmpDataDir, "local-api.token"), "utf8")).trim();

  const rtHttp = await fetch(baseUrl + "/api/runtime/health").then(r => r.json());
  assert.equal(rtHttp.ok, true);
  assert.ok(rtHttp.health && rtHttp.assistantRuntime);

  const sysHttp = await fetch(baseUrl + "/api/system/inventory?category=peripherals").then(r => r.json());
  assert.equal(sysHttp.ok, true);

  const verifySkillResp = await fetch(baseUrl + "/api/skills/verify", {
    method: "POST",
    headers: { "content-type": "application/json", "x-ultron-token": localToken },
    body: JSON.stringify({
      name: "Control Center Verified Skill",
      description: "Verifies workspace state safely.",
      instructions: "1. List workspace files\n2. Check audit chain\n3. Report status",
      category: "system"
    })
  }).then(r => r.json());
  assert.equal(verifySkillResp.ok, true);
  assert.equal(verifySkillResp.isolatedSandbox, true);
  assert.equal(verifySkillResp.pendingActivation, true);

  // Candidate must remain disabled until owner approves
  const stateAfterVerify = await fetch(baseUrl + "/api/state").then(r => r.json());
  const cand = stateAfterVerify.skills.find(s => s.id === verifySkillResp.skillId);
  assert.ok(cand);
  assert.equal(cand.enabled, false);
  assert.equal(cand.pendingActivation, true);

  // Owner enables after review
  const enableResp = await fetch(baseUrl + "/api/skills/" + cand.id, {
    method: "POST",
    headers: { "content-type": "application/json", "x-ultron-token": localToken },
    body: JSON.stringify({ enabled: true })
  }).then(r => r.json());
  assert.equal(enableResp.enabled, true);
  assert.ok(enableResp.ownerActivatedAt);

  // Verify v2 -> rollback to v1
  const v2Resp = await fetch(baseUrl + "/api/skills/verify", {
    method: "POST",
    headers: { "content-type": "application/json", "x-ultron-token": localToken },
    body: JSON.stringify({
      id: cand.id,
      name: "Control Center Verified Skill",
      description: "v2 update",
      instructions: "1. List files\n2. Verify memory\n3. Verify audit\n4. Report",
      category: "system"
    })
  }).then(r => r.json());
  assert.equal(v2Resp.ok, true);
  const rbResp = await fetch(baseUrl + "/api/skills/" + cand.id + "/rollback", {
    method: "POST",
    headers: { "content-type": "application/json", "x-ultron-token": localToken },
    body: "{}"
  }).then(r => r.json());
  assert.equal(rbResp.ok, true);
  assert.equal(rbResp.skill.version, 1);

  // 7. P1 Audit Fixes: Mid-flight cooperative cancellation + Persistent atomic mission lease
  const cancelMissionId = "mission-cancel-test-" + randomUUID().slice(0, 6);
  createMission({
    missionId: cancelMissionId,
    objective: "Verify mid-flight cooperative cancellation halts subsequent nodes cleanly",
    taskType: "general",
    workspace: "sample-project",
    mode: "supervised",
    riskTier: "L0",
    nodes: [
      { nodeId: "n1", title: "Step 1", role: "planner", dependsOn: [], idempotent: true },
      { nodeId: "n2", title: "Step 2", role: "researcher", dependsOn: ["n1"], idempotent: true },
      { nodeId: "n3", title: "Step 3", role: "verifier", dependsOn: ["n2"], idempotent: true }
    ]
  });
  let gateN2Resolve = null;
  let n2EnteredResolve = null;
  const n2Entered = new Promise(r => { n2EnteredResolve = r; });
  let n3Ran = false;
  let observedAbortSignal = false;
  const cancelRunPromise = runMissionDag(cancelMissionId, {
    n1: async () => ({ output: "step 1 done" }),
    n2: async (_p, _m, ctx) => {
      n2EnteredResolve();
      await new Promise(resolve => {
        gateN2Resolve = resolve;
        ctx.abortSignal?.addEventListener("abort", () => {
          observedAbortSignal = true;
          resolve();
        }, { once: true });
      });
      return { output: "step 2 exited" };
    },
    n3: async () => {
      n3Ran = true;
      return { output: "must not execute" };
    }
  }, { enforceMemoryBudget: false });
  await n2Entered;
  await cancelMission(cancelMissionId, "Owner aborted test mission.");
  if (gateN2Resolve) gateN2Resolve();
  const cancelledRes = await cancelRunPromise;
  assert.equal(cancelledRes.status, "cancelled", "Runner must return cancelled status");
  assert.equal(observedAbortSignal, true, "Executor abortSignal must fire on cancelMission");
  assert.equal(n3Ran, false, "Subsequent DAG node must NOT execute after cancellation");
  assert.equal(getMission(cancelMissionId).status, "cancelled", "Cancelled terminal status must remain persisted");

  const leaseMissionId = "mission-lease-test-" + randomUUID().slice(0, 6);
  createMission({
    missionId: leaseMissionId,
    objective: "Verify concurrent runners cannot execute the same mission node twice",
    taskType: "general",
    workspace: "sample-project",
    mode: "supervised",
    riskTier: "L0",
    nodes: [{ nodeId: "only", title: "Single leased step", role: "planner", dependsOn: [], idempotent: true }]
  });
  let leaseEnteredResolve = null;
  let releaseLeaseGate = null;
  const leaseEntered = new Promise(r => { leaseEnteredResolve = r; });
  let executorRuns = 0;
  const execLease = {
    only: async () => {
      executorRuns += 1;
      leaseEnteredResolve();
      await new Promise(r => { releaseLeaseGate = r; });
      return { output: "single leased execution" };
    }
  };
  const leaseFirstPromise = runMissionDag(leaseMissionId, execLease, { enforceMemoryBudget: false });
  await leaseEntered;
  const leaseSecondRun = await runMissionDag(leaseMissionId, execLease, { enforceMemoryBudget: false });
  assert.equal(leaseSecondRun.status, "already_running", "Second concurrent runner must receive already_running");
  assert.equal(executorRuns, 1, "Concurrent runner must not enter executor twice");
  if (releaseLeaseGate) releaseLeaseGate();
  const leaseFirstRun = await leaseFirstPromise;
  assert.equal(leaseFirstRun.status, "completed");
  assert.equal(executorRuns, 1);

  console.log("PASS: Desktop UIA/PrintWindow, Notepad/Explorer/Edge/Settings adapters, Windows System Manager, Persistent Mission DAG crash recovery, Skill Factory isolated verification/rollback, and Runtime Watchdog.");
} finally {
  if (guiFixture?.child) try { guiFixture.child.kill(); } catch {}
  if (notepadPid) {
    try { process.kill(notepadPid); } catch {}
  }
  await new Promise(resolve => {
    const psCleanup = [
      "Get-Process Notepad -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowTitle -like '*ULTRON-NOTEPAD-VERIFY*' } | Stop-Process -Force -ErrorAction SilentlyContinue;",
      "Get-CimInstance Win32_Process -Filter \"Name='Notepad.exe'\" -ErrorAction SilentlyContinue | ForEach-Object {",
      "  $cmd = [string]$_.CommandLine;",
      "  if ($cmd -match '/SESSION:([A-Za-z0-9+/=]+)') {",
      "    try { if (([System.Text.Encoding]::Unicode.GetString([Convert]::FromBase64String($matches[1]))) -match 'ULTRON-NOTEPAD-VERIFY') { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue } } catch {}",
      "  }",
      "}"
    ].join(" ");
    const killer = spawn("powershell.exe", ["-NoProfile", "-Command", psCleanup], { windowsHide: true, stdio: "ignore" });
    killer.on("close", resolve);
    killer.on("error", resolve);
  });
  if (srv?.child) srv.child.kill();
  await shutdownNativeAgent().catch(() => {});
  closeMemoryDb();
  await fs.rm(sampleTmpDir, { recursive: true, force: true }).catch(() => {});
  await fs.rm(notepadTmpPath, { force: true }).catch(() => {});
  await fs.rm(tmpDataDir, { recursive: true, force: true }).catch(() => {});
}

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

const { ensureStore, WORKSPACE_ROOT } = await import("../Ultrons.Memory/store/store.mjs");
const { closeMemoryDb } = await import("../Ultrons.Memory/store/memory-db.mjs");
const { withDesktopInputLock, shutdownNativeAgent } = await import("../Ultrons.Execution/desktop/native-client.mjs");
const { executeTool } = await import("../Ultrons.Execution/tools/tools.mjs");
const {
  createMission,
  getMission,
  runMissionDag,
  cancelMission,
  reconcileInterruptedMissionsOnStartup,
  reconcileMissionNode
} = await import("../Ultrons.Execution/missions/mission-supervisor.mjs");
const { inspectLinuxSystem, executeLinuxSystemAction } = await import("../Ultrons.Execution/system/linux-manager.mjs");
const { listAppAdapters, runAppAdapterWorkflow } = await import("../Ultrons.Execution/app-adapters/adapters.mjs");
const { rotateLogsIfNeeded, getAssistantRuntimeStatus, captureRuntimeHealthSnapshot } = await import("../Ultrons.Brain/runtime/gateway.mjs");

await ensureStore();

function startEphemeralServer() {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(process.cwd(), "Ultrons.Interface", "control-center", "server", "server.mjs")], {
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

const sampleTmpDir = path.join(WORKSPACE_ROOT, "sample-project", "ultron-tmp-" + randomUUID().slice(0, 8));
const notepadTmpFile = "ULTRON-NOTEPAD-VERIFY-" + randomUUID().slice(0, 6) + ".txt";
const notepadTmpPath = path.join(WORKSPACE_ROOT, "sample-project", notepadTmpFile);
let srv = null;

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

  // 2. Ubuntu Linux AT-SPI2 / Wayland desktop perception (v3: no Normal Mode approval walls)
  const winList = await executeTool("linux_windows");
  assert.equal(winList.ok, true);
  assert.ok(Array.isArray(winList.windows), "linux_windows must return windows array on Linux");

  const uiaArgs = { targetHwnd: 999999, target: "Save", action: "invoke", purpose: "Verify visible target validation for desktop UIA action" };
  await assert.rejects(
    () => executeTool("linux_uia_action", uiaArgs),
    /Target window is not currently visible/i
  );

  const deleteUiaArgs = { targetHwnd: 999999, target: "Delete Account", action: "invoke", purpose: "Check missing target window validation still applies" };
  await assert.rejects(
    () => executeTool("linux_uia_action", deleteUiaArgs),
    /Target window is not currently visible/i
  );

  const badMouseArgs = { targetHwnd: 999999, x: -99999, y: -99999, action: "click", purpose: "Check missing foreground / bounds guard" };
  await assert.rejects(
    () => executeTool("linux_mouse", badMouseArgs),
    /Target window is not currently visible/i
  );

  // 3. Application adapters: Editor, Files, Browser (Firefox/Chrome/Edge), Settings
  const adapters = listAppAdapters();
  assert.ok(adapters.some(a => a.id === "editor") && adapters.some(a => a.id === "files") && adapters.some(a => a.id === "firefox") && adapters.some(a => a.id === "settings"));

  const expFolder = await runAppAdapterWorkflow({
    app: "files",
    action: "create_folder_and_verify",
    params: { workspace: "sample-project", folder: path.basename(sampleTmpDir) }
  });
  assert.equal(expFolder.ok, true);
  assert.equal(expFolder.verified, true);
  const expList = await runAppAdapterWorkflow({ app: "files", action: "list_workspace_dir", params: { workspace: "sample-project" } });
  assert.equal(expList.ok, true);
  assert.ok(expList.items.some(i => i.name === path.basename(sampleTmpDir)));

  const settingsPages = await runAppAdapterWorkflow({ app: "settings", action: "list_pages" });
  assert.ok(settingsPages.pages.includes("display") && settingsPages.pages.includes("sound"));
  const calcDry = await runAppAdapterWorkflow({ app: "calculator", action: "calculate", params: { expression: "1000 - 500", dryRun: true } });
  assert.equal(calcDry.ok, true);
  assert.equal(calcDry.keySequence, "1000-500=");
  await assert.rejects(() => runAppAdapterWorkflow({ app: "calculator", action: "calculate", params: { expression: "calc && whoami" } }), /arithmetic/i);

  // 4. Linux System Manager (hardware/peripherals, Ubuntu tools & L5 guards)
  const periph = await inspectLinuxSystem("peripherals", { fresh: true });
  assert.equal(periph.ok, true);
  assert.ok(Array.isArray(periph.cameras) && Array.isArray(periph.audioEndpoints) && Array.isArray(periph.usbDevices));
  const summary = await inspectLinuxSystem("summary");
  assert.equal(summary.ok, true);
  assert.ok(summary.categoriesSupported.includes("user_services"));
  assert.ok(summary.summary.display && summary.summary.power && summary.summary.storage && summary.summary.security && summary.summary.peripherals);

  const storageInfo = await inspectLinuxSystem("storage", { fresh: true });
  assert.equal(storageInfo.ok, true);
  assert.ok(Array.isArray(storageInfo.volumes) && storageInfo.volumes.length >= 1);
  const sessInfo = await inspectLinuxSystem("session_health", { fresh: true });
  assert.equal(sessInfo.ok, true);
  assert.ok(sessInfo.totalGB > 0);

  await assert.rejects(() => executeLinuxSystemAction({ action: "disable_apparmor" }), /Unsupported Linux System Manager action/i);
  await assert.rejects(() => executeLinuxSystemAction({ action: "disable_firewall" }), /Unsupported Linux System Manager action/i);
  const notifyDry = await executeLinuxSystemAction({ action: "notify_send", params: { title: "ULTRON", body: "Ubuntu ready", dryRun: true } });
  assert.equal(notifyDry.ok, true);
  assert.equal(notifyDry.backend, "linux_libnotify");
  const gsettingsDry = await executeLinuxSystemAction({ action: "gsettings_set", params: { schema: "org.gnome.desktop.interface", key: "color-scheme", value: "prefer-dark", dryRun: true } });
  assert.equal(gsettingsDry.ok, true);
  await assert.rejects(
    () => executeLinuxSystemAction({ action: "gsettings_set", params: { schema: "org.gnome.shell;bad", key: "arbitrary", value: "1" } }),
    /Invalid gsettings target/i
  );
  const gsettingsArbitrary = await executeLinuxSystemAction({
    action: "gsettings_set",
    params: { schema: "org.gnome.desktop.interface", key: "color-scheme", value: "rainbow", dryRun: true }
  });
  assert.equal(gsettingsArbitrary.ok, true, "gsettings_set accepts arbitrary values; desktop gsettings enforces value validity.");
  assert.equal(gsettingsArbitrary.value, "rainbow");
  const userSvcDry = await executeLinuxSystemAction({ action: "user_service", params: { unit: "pipewire", op: "status", dryRun: true } });
  assert.equal(userSvcDry.ok, true);
  await assert.rejects(
    () => executeLinuxSystemAction({ action: "user_service", params: { unit: "ssh;rm", op: "restart" } }),
    /Invalid user service unit/i
  );
  const wifiDry = await executeLinuxSystemAction({ action: "wifi_scan", params: { dryRun: true } });
  assert.equal(wifiDry.ok, true);
  const dnsRes = await executeLinuxSystemAction({ action: "network_dns_probe", params: { hostname: "localhost" } });
  assert.equal(dnsRes.ok, true);
  const tempPrev = await executeLinuxSystemAction({ action: "storage_temp_preview" });
  assert.equal(tempPrev.ok, true);
  assert.equal(tempPrev.readOnlyPreview, true);
  const voiceDry = await executeLinuxSystemAction({ action: "voice_listen_once", params: { dryRun: true } });
  assert.equal(voiceDry.ok, true);
  assert.equal(voiceDry.dryRun, true);
  const speakDry = await executeLinuxSystemAction({ action: "voice_speak", params: { text: "ULTRON Linux voice test", dryRun: true } });
  assert.equal(speakDry.ok, true);
  assert.equal(speakDry.dryRun, true);

  // 5. Persistent Mission DAG + crash recovery + autonomous resume
  const mId = "mission-crash-" + randomUUID().slice(0, 8);
  createMission({
    missionId: mId,
    objective: "Verify crash recovery and autonomous resume",
    taskType: "coding",
    workspace: "sample-project",
    mode: "autonomous",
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
  assert.equal(firstRun.status, "interrupted");
  assert.equal(planRuns, 1);

  // Also verify startup reconciler catches an abruptly killed mission left in 'interrupted' state
  const mCrashId = "mission-hard-crash-" + randomUUID().slice(0, 8);
  createMission({
    missionId: mCrashId,
    objective: "Verify startup reconciler catches interrupted mission",
    taskType: "coding",
    workspace: "sample-project",
    mode: "autonomous",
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
  const { getMemoryDb } = await import("../Ultrons.Memory/store/memory-db.mjs");
  const mdb = getMemoryDb();
  mdb.prepare("UPDATE missions SET status = 'running' WHERE id = ?").run(mCrashId);
  mdb.prepare("UPDATE task_dag SET status = 'running' WHERE task_id = ? AND node_id = 'execute'").run(mCrashId);
  const reconciledStartup = await reconcileInterruptedMissionsOnStartup();
  assert.ok(reconciledStartup.some(r => r.missionId === mCrashId && r.status === "interrupted"));

  // Autonomous mode resumes interrupted missions directly from the last verified checkpoint.
  const resumed = await runMissionDag(mId, {
    plan: async () => { planRuns++; return { output: "should-not-rerun" }; },
    execute: async () => ({ output: "executed_ok" }),
    verify: async () => ({ output: "verified_ok" })
  }, { enforceMemoryBudget: false });
  assert.equal(resumed.status, "completed");
  assert.equal(planRuns, 1, "Completed plan node must never re-run");
  assert.deepEqual(resumed.skipped, ["plan"]);
  assert.equal(getMission(mId).status, "completed");

  // Reconcile via retry_node and resume the crashed mission cleanly
  await reconcileMissionNode(mCrashId, { decision: "retry_node", nodeId: "execute", note: "Autonomous retry after restart" });
  const resumedCrash = await runMissionDag(mCrashId, {
    plan: async () => ({ output: "should-not-rerun" }),
    execute: async () => ({ output: "executed_after_restart" })
  }, { enforceMemoryBudget: false });
  assert.equal(resumedCrash.status, "completed");
  assert.deepEqual(resumedCrash.skipped, ["plan"]);
  assert.equal(getMission(mCrashId).status, "completed");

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
  assert.equal(rtSnap.operationalReadiness.nativeAgentBuilt, true, "operationalReadiness must detect executableExists on ultron_agent");
  assert.ok(Array.isArray(rtSnap.operationalReadiness.issues), "operationalReadiness must include explicit issues list");
  assert.equal(rtSnap.status, "degraded", "With no model configured in isolated tmpDataDir, overall status should reflect degraded readiness cleanly");

  srv = await startEphemeralServer();
  const baseUrl = srv.baseUrl;
  const localToken = (await fs.readFile(path.join(tmpDataDir, "local-api.token"), "utf8")).trim();

  const rtHttp = await fetch(baseUrl + "/api/runtime/health").then(r => r.json());
  assert.equal(rtHttp.ok, true);
  assert.ok(rtHttp.health && rtHttp.assistantRuntime);

  const sysCategory = process.platform === "win32" ? "peripherals" : "storage";
  const sysHttp = await fetch(baseUrl + "/api/system/inventory?category=" + sysCategory).then(r => r.json());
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
  assert.equal(verifySkillResp.activated, true);
  assert.equal(verifySkillResp.skill?.enabled, true);
  assert.equal("pendingActivation" in verifySkillResp, false);

  // Verified autonomous skill auto-enables after sandbox + benchmark gates
  const stateAfterVerify = await fetch(baseUrl + "/api/state").then(r => r.json());
  const cand = stateAfterVerify.skills.find(s => s.id === verifySkillResp.skillId);
  assert.ok(cand);
  assert.equal(cand.enabled, true);
  assert.equal("pendingActivation" in cand, false);

  // Enable route remains available as a simple toggle without ownerActivatedAt
  const enableResp = await fetch(baseUrl + "/api/skills/" + cand.id, {
    method: "POST",
    headers: { "content-type": "application/json", "x-ultron-token": localToken },
    body: JSON.stringify({ enabled: true })
  }).then(r => r.json());
  assert.equal(enableResp.enabled, true);
  assert.equal("ownerActivatedAt" in enableResp, false);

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

  // 7. P1 Audit Fixes: Mid-flight cooperative cancellation + in-process concurrent runner guard
  const cancelMissionId = "mission-cancel-test-" + randomUUID().slice(0, 6);
  createMission({
    missionId: cancelMissionId,
    objective: "Verify mid-flight cooperative cancellation halts subsequent nodes cleanly",
    taskType: "general",
    workspace: "sample-project",
    mode: "autonomous",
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
  await cancelMission(cancelMissionId, "Test aborted mission.");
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
    mode: "autonomous",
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

  console.log("PASS: Desktop AT-SPI2/Editor/Files/Settings adapters, Linux System Manager, Persistent Mission DAG crash recovery, Skill Factory isolated verification/rollback, and Runtime Watchdog.");
} finally {
  if (srv?.child) srv.child.kill();
  await shutdownNativeAgent().catch(() => {});
  closeMemoryDb();
  await fs.rm(sampleTmpDir, { recursive: true, force: true }).catch(() => {});
  await fs.rm(notepadTmpPath, { force: true }).catch(() => {});
  await fs.rm(tmpDataDir, { recursive: true, force: true }).catch(() => {});
}

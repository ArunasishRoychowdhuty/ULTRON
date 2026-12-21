import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import fsSync from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const tmpData = await fs.mkdtemp(path.join(os.tmpdir(), "ultron-30-e2e-"));
process.env.ULTRON_DATA_DIR = tmpData;

const { ensureStore, WORKSPACE_ROOT, readJson } = await import("../Ultrons.Memory/store/store.mjs");
const { closeMemoryDb } = await import("../Ultrons.Memory/store/memory-db.mjs");
const { setExecutionMode } = await import("../Ultrons.Security/policy/mode-store.mjs");
const { issueApprovalToken } = await import("../Ultrons.Security/policy/approval-tokens.mjs");
const { TaskDispatcher, getMissionArtifacts } = await import("../Ultrons.Brain/runtime/task-dispatcher.mjs");
const { matchSkillsForTurn } = await import("../Ultrons.Agents/skill-macros/agent-skills.mjs");
const { selectLocalModelForTask, resolveProvider } = await import("../Ultrons.Brain/model-router/providers.mjs");
const { resolveCognitiveProfile } = await import("../Ultrons.Brain/model-router/specialist-roles.mjs");
const { selectAgentsForObjective, planDynamicEcosystemDag, runEcosystemMission, handlePreronaConversation } = await import("../Ultrons.Brain/orchestrator/ecosystem-mission.mjs");
const { createMission, saveNodeCheckpoint, updateMissionStatus, getMission } = await import("../Ultrons.Execution/missions/mission-supervisor.mjs");
const { resumePersistedMission } = await import("../Ultrons.Brain/orchestrator/agents.mjs");
const { inspectLinuxSystem, autonomousSystemRecover } = await import("../Ultrons.Execution/system/linux-manager.mjs");
const { executePrivilegedOperation } = await import("../Ultrons.Security/privileged/privileged-operations.mjs");
const { findBrowserExecutable } = await import("../Ultrons.Execution/tools/browser-automation.mjs");
const { getWebEngineStatus, webResearch, runWebWorkflow, webDownloadToFile } = await import("../Ultrons.Execution/tools/maya-web-intel.mjs");
const { patchWorkspaceFile, gitIntelligence, runBuildTestLoop, analyzeCodeAndDeps, distillAutonomousSkill } = await import("../Ultrons.Execution/tools/friday-engineering.mjs");
const { routeVoiceCommandToAgent } = await import("../Ultrons.Execution/voice/voice-service.mjs");
const { tickAutopilotMissions, listAutopilotMissions } = await import("../Ultrons.Execution/system/autopilot-scheduler.mjs");
const { executeTool } = await import("../Ultrons.Execution/tools/tools.mjs");
const { agentRuntimeManager } = await import("../Ultrons.Brain/runtime/agent-runtime-manager.mjs");

await ensureStore();

const e2eWorkspace = `tmp-e2e-${Date.now()}`;
const e2eWorkspaceDir = path.join(WORKSPACE_ROOT, e2eWorkspace);

test("Infrastructure: TaskDispatcher priority loop, adaptive Single-Brain router, and actionable skill matching", async () => {
  const dispatcher = new TaskDispatcher({ maxConcurrentWorkers: 2, defaultTimeoutMs: 5000 });
  const order = [];
  await Promise.all([
    dispatcher.enqueue({ id: "t_low", agentId: "MAYA", missionId: "m-disp", priority: 5, manageRuntime: false }, async ({ saveArtifact }) => {
      await new Promise(r => setTimeout(r, 20));
      order.push("low");
      saveArtifact("low_art", { val: 42 }, "low done");
      return { output: "low" };
    }),
    dispatcher.enqueue({ id: "t_high", agentId: "FRIDAY", missionId: "m-disp", priority: 1, manageRuntime: false }, async ({ getArtifacts }) => {
      order.push("high");
      return { output: "high", count: getArtifacts().length };
    })
  ]);
  assert.ok(order.includes("high") && order.includes("low"));
  assert.equal(dispatcher.getStatus().stats.succeeded, 2);
  assert.equal(getMissionArtifacts("m-disp", "low_art")?.data?.val, 42);

  const cogFriday = resolveCognitiveProfile({ agentId: "FRIDAY", text: "Fix bug and run tests", taskType: "coding", config: { model: "qwen2.5:7b" } });
  assert.equal(cogFriday.role, "engineer");
  assert.equal(cogFriday.model, "qwen2.5:7b");
  assert.equal(cogFriday.singleBrainEnforced, true);

  const sel = selectLocalModelForTask({ text: "Analyze root cause architecture", agentId: "ULTRON", local: { model: "qwen2.5:7b" } });
  assert.equal(sel.model, "qwen2.5:7b");
  assert.equal(sel.role, "analysis");
  assert.equal(typeof sel.recommendedTemperature, "number");

  const mayaSkills = await matchSkillsForTurn("MAYA", "Run stealth browser workflow and download documentation markdown", { limit: 3 });
  assert.ok(mayaSkills.length >= 2);
  assert.ok(Array.isArray(mayaSkills[0].preferredTools) && mayaSkills[0].preferredTools.length > 0);
});

test("ULTRON Commander: Intelligent selection, Dynamic DAG planning, and interrupted eco-* mission resume", async () => {
  const selection = selectAgentsForObjective("ULTRON fix the repo bug with FRIDAY, check systemd with JARVIS, and research docs via MAYA");
  assert.equal(selection.primaryAgent, "ULTRON");
  assert.ok(selection.isMultiAgent);
  assert.ok(selection.confidence >= 0.8);

  const mission = await runEcosystemMission({
    instruction: "Research docs via MAYA and check repo with FRIDAY",
    workspace: "sample-project",
    probes: {
      dynamicDag: true,
      checkJarvis: async () => ({ ok: true, checks: { adapterCount: 3 } }),
      checkBrowser: async () => ({ ok: true, checks: { cdpSupported: true, browserExecutable: "obscura" } }),
      inspectCode: async () => ({ ok: true, fileCount: 3, checkedCount: 2, issues: [] }),
      runMayaResearch: async () => ({ ok: true, summary: "MAYA verified Obscura+Scrapling docs" })
    }
  });
  assert.equal(mission.ok, true);
  assert.ok(mission.artifacts.length >= 2);

  // Interrupted eco-* mission resume from checkpoint without re-running completed nodes
  const resumeId = `eco-resume-${Date.now()}`;
  createMission({
    missionId: resumeId,
    objective: "Resume interrupted ecosystem check",
    taskType: "general",
    workspace: "sample-project",
    mode: "autonomous",
    nodes: [
      { nodeId: "ultron_analyze", title: "Analyze", role: "planner", dependsOn: [], idempotent: true },
      { nodeId: "jarvis_env", title: "JARVIS Env", role: "system", dependsOn: ["ultron_analyze"], idempotent: true },
      { nodeId: "verify_outcomes", title: "Verify", role: "verifier", dependsOn: ["jarvis_env"], idempotent: true },
      { nodeId: "ultron_synthesize", title: "Synthesize", role: "orchestrator", dependsOn: ["verify_outcomes"], idempotent: true }
    ]
  });
  saveNodeCheckpoint(resumeId, "ultron_analyze", "completed", { output: "Already planned" });
  updateMissionStatus(resumeId, "interrupted", { error: "Simulated reboot" });

  const resumed = await resumePersistedMission(resumeId);
  assert.equal(resumed.ok, true);
  assert.equal(resumed.resumed, true);
  assert.ok(!resumed.executed.includes("ultron_analyze"), "Completed node must not re-run");
  assert.ok(resumed.executed.includes("jarvis_env"));
  assert.equal(getMission(resumeId).status, "completed");
});

test("JARVIS System Intelligence: expanded diagnostics, PolicyKit service logs/control, and autonomous recovery", async () => {
  const thermals = await inspectLinuxSystem("thermals", { fresh: true });
  assert.equal(thermals.ok, true);
  const netDiag = await inspectLinuxSystem("network_diagnostics", { fresh: true });
  assert.equal(netDiag.ok, true);
  const storage = await inspectLinuxSystem("storage_health", { fresh: true });
  assert.equal(storage.ok, true);

  const mockBroker = {
    getStatus: async () => ({ connected: true, clientAuthorized: true, serviceAccount: "polkit" }),
    queryService: async ({ service }) => ({ ok: true, verified: true, service, state: "ACTIVE" }),
    queryServiceLogs: async ({ service, lines }) => ({ ok: true, verified: true, service, lineCount: 2, lines: [`log1 ${service}`, `log2 lines=${lines}`] }),
    controlService: async ({ action, service }) => ({ ok: true, verified: true, action, service, initialState: "INACTIVE", finalState: action === "stop_service" ? "INACTIVE" : "ACTIVE" }),
    restartService: async ({ service }) => ({ ok: true, verified: true, action: "restart_service", service, initialState: "ACTIVE", finalState: "ACTIVE" })
  };

  const logRes = await executePrivilegedOperation({ action: "service_logs", service: "NetworkManager", lines: 10, actorRole: "system", brokerClient: mockBroker });
  assert.equal(logRes.ok, true);
  assert.equal(logRes.verification.postcondition, true);

  // Security guard: firewall 'ufw' remains blocked from start/stop/restart control even in autonomous mode
  await setExecutionMode("autonomous");
  await assert.rejects(
    () => executePrivilegedOperation({ action: "stop_service", service: "ufw", actorRole: "system", brokerClient: mockBroker }),
    /allowlist/i
  );

  // Normal mode requires approval token for start_service; Autonomous runs without token
  await setExecutionMode("normal");
  await assert.rejects(
    () => executePrivilegedOperation({ action: "start_service", service: "cups", actorRole: "system", brokerClient: mockBroker }),
    /approval|blocked/i
  );
  const tok = issueApprovalToken({ tool: "privileged_service_control", args: { service: "cups" }, actorRole: "system" });
  const startNormal = await executePrivilegedOperation({ action: "start_service", service: "cups", actorRole: "system", approvalToken: tok, brokerClient: mockBroker });
  assert.equal(startNormal.ok, true);

  const rec = await autonomousSystemRecover({ target: "auto", dryRun: true });
  assert.equal(rec.ok, true);
  assert.equal(rec.dryRun, true);
  assert.ok(rec.planned.length >= 2);
});

test("MAYA Web Intelligence: Obscura + Scrapling pipeline, multi-step workflow, research, and safe downloads", async () => {
  const engines = getWebEngineStatus();
  assert.equal(engines.obscuraAvailable, true, "Obscura binary should be installed via Antigravity plugin");
  assert.equal(engines.scraplingAvailable, true, "Scrapling binary should be installed via Antigravity plugin");
  assert.match(findBrowserExecutable() || "", /obscura$/);

  const server = http.createServer((req, res) => {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(`<!doctype html>
      <html><head><title>MAYA Antigravity E2E</title></head><body>
        <h1>Obscura Scrapling Verified</h1>
        <input id="q" type="text" />
        <select id="mode"><option value="fast">Fast</option><option value="deep">Deep Mode</option></select>
        <button id="go" onclick="document.getElementById('out').textContent='DONE:' + document.getElementById('q').value + ':' + document.getElementById('mode').value">Run</button>
        <button id="pay">Pay Now Checkout</button>
        <div id="out">IDLE</div>
      </body></html>`);
  });
  await new Promise(r => server.listen(0, "127.0.0.1", r));
  const baseUrl = `http://127.0.0.1:${server.address().port}/`;

  try {
    await setExecutionMode("autonomous");
    const wf = await runWebWorkflow({
      startUrl: baseUrl,
      steps: [
        { action: "wait_for", selector: "#q", timeoutMs: 6000 },
        { action: "type", selector: "#q", text: "ultron-v2" },
        { action: "select", selector: "#mode", value: "deep" },
        { action: "click", selector: "#go" },
        { action: "wait_for", text: "DONE:ultron-v2:deep", timeoutMs: 4000 },
        { action: "scroll", y: 120 },
        { action: "verify", expectedText: "DONE:ultron-v2:deep", titleIncludes: "MAYA Antigravity E2E" }
      ]
    });
    assert.equal(wf.ok, true);
    assert.equal(wf.browser, "obscura");
    assert.equal(wf.stepCount, 7);

    // Payment / sensitive checkout actions remain blocked even in Autonomous mode
    await assert.rejects(
      () => runWebWorkflow({ startUrl: baseUrl, steps: [{ action: "click", text: "Pay Now Checkout" }] }),
      /sensitive financial\/account mutation/i
    );

    const res = await webResearch({ urls: [baseUrl], allowPrivateNetwork: true });
    assert.equal(res.ok, true);
    assert.match(res.sources[0].content, /Obscura Scrapling Verified/);
    assert.equal(res.untrustedEvidence, true);

    const dl = await webDownloadToFile({ url: baseUrl, filename: "e2e-doc", format: "markdown", allowPrivateNetwork: true });
    assert.equal(dl.ok, true);
    assert.equal(fsSync.existsSync(dl.filePath), true);
    const savedMd = await fs.readFile(dl.filePath, "utf8");
    assert.match(savedMd, /Obscura Scrapling Verified/);

    await assert.rejects(
      () => webDownloadToFile({ url: `${baseUrl}payload.exe`, filename: "malware.exe", format: "original", allowPrivateNetwork: true }),
      /blocked/i
    );
  } finally {
    server.close();
  }
});

test("FRIDAY Technical Intelligence: patch_workspace_file, git_intelligence, build/test debug loop, analysis, and skill distillation", async () => {
  await fs.mkdir(e2eWorkspaceDir, { recursive: true });
  try {
    await fs.writeFile(path.join(e2eWorkspaceDir, "package.json"), JSON.stringify({
      name: "e2e-ws",
      type: "module",
      scripts: { test: "node app.test.mjs" }
    }, null, 2));
    await fs.writeFile(path.join(e2eWorkspaceDir, "math.mjs"), "export function add(a, b) {\n  return a - b;\n}\n");
    await fs.writeFile(path.join(e2eWorkspaceDir, "app.test.mjs"), "import assert from 'node:assert/strict';\nimport { add } from './math.mjs';\nassert.equal(add(2, 3), 5);\n");

    await execFileAsync("git", ["init"], { cwd: e2eWorkspaceDir });
    await execFileAsync("git", ["config", "user.email", "ultron@local"], { cwd: e2eWorkspaceDir });
    await execFileAsync("git", ["config", "user.name", "ULTRON Test"], { cwd: e2eWorkspaceDir });
    await execFileAsync("git", ["add", "."], { cwd: e2eWorkspaceDir });
    await execFileAsync("git", ["commit", "-m", "initial buggy repo"], { cwd: e2eWorkspaceDir });

    const failingLoop = await runBuildTestLoop({ workspace: e2eWorkspace });
    assert.equal(failingLoop.ok, false);
    assert.ok(failingLoop.diagnostics.length > 0);

    // Normal mode stages patch into Pending Approvals without altering disk
    await setExecutionMode("normal");
    const staged = await patchWorkspaceFile({
      workspace: e2eWorkspace,
      file: "math.mjs",
      target: "return a - b;",
      replacement: "return a + b;",
      reason: "Stage bug fix"
    });
    assert.equal(staged.staged, true);
    assert.equal(staged.applied, false);
    assert.match(await fs.readFile(path.join(e2eWorkspaceDir, "math.mjs"), "utf8"), /a - b/);

    // Autonomous mode applies targeted patch atomically + creates backup
    await setExecutionMode("autonomous");
    const applied = await patchWorkspaceFile({
      workspace: e2eWorkspace,
      file: "math.mjs",
      target: "return a - b;",
      replacement: "return a + b;",
      reason: "Fix addition bug"
    });
    assert.equal(applied.applied, true);
    assert.equal(applied.autoApplied, true);

    const passingLoop = await runBuildTestLoop({ workspace: e2eWorkspace });
    assert.equal(passingLoop.ok, true);

    const branchRes = await gitIntelligence({ workspace: e2eWorkspace, action: "create_branch", branch: "fix/add-bug" });
    assert.equal(branchRes.ok, true);
    await assert.rejects(
      () => gitIntelligence({ workspace: e2eWorkspace, action: "stage", files: [".env"] }),
      /sensitive/i
    );
    await gitIntelligence({ workspace: e2eWorkspace, action: "stage", files: ["math.mjs"] });
    const commitRes = await gitIntelligence({ workspace: e2eWorkspace, action: "commit", message: "Fix add implementation" });
    assert.equal(commitRes.ok, true);

    const analysis = await analyzeCodeAndDeps({ workspace: e2eWorkspace });
    assert.equal(analysis.ok, true);
    assert.equal(analysis.missingImports.length, 0);

    const distilled = await distillAutonomousSkill({
      name: "Run Targeted Patch & Test Verification",
      description: "Patch workspace files and run run_build_test_loop immediately",
      instructions: "Always run run_build_test_loop after patch_workspace_file",
      category: "coding",
      agentId: "FRIDAY",
      preferredTools: ["patch_workspace_file", "run_build_test_loop"],
      triggers: ["patch", "fix", "test"]
    });
    assert.equal(distilled.ok, true);
    assert.equal(distilled.enabled, true);
  } finally {
    await fs.rm(e2eWorkspaceDir, { recursive: true, force: true }).catch(() => {});
  }
});

test("PRERONA Conversational Intelligence: bilingual mood/memory extraction, voice-to-mission handoff, and personal scheduler", async () => {
  agentRuntimeManager.resetForTest();
  await setExecutionMode("autonomous");

  const moodChat = await handlePreronaConversation({
    text: "আজ মনটা খুব খারাপ লাগছে, আমার পছন্দ চা আর শান্ত গান",
    probes: {
      useLiveLlm: false,
      checkJarvis: async () => ({ ok: true, checks: {} }),
      checkBrowser: async () => ({ ok: true, checks: { cdpSupported: true } })
    }
  });
  assert.equal(moodChat.ok, true);
  assert.equal(moodChat.mood, "supportive");
  assert.equal(moodChat.detectedLanguage, "bn");
  assert.ok(moodChat.extractedMemory >= 1);

  const voiceHandoff = await routeVoiceCommandToAgent({
    text: "হ্যালো আলট্রন, আমার প্রজেক্টের বাগ চেক করো",
    autoSpeak: true,
    dryRun: true,
    probes: {
      useLiveLlm: false,
      checkJarvis: async () => ({ ok: true, checks: { adapterCount: 1 } }),
      checkBrowser: async () => ({ ok: true, checks: { cdpSupported: true } }),
      inspectCode: async () => ({ ok: true, fileCount: 2, checkedCount: 1, issues: [] })
    }
  });
  assert.equal(voiceHandoff.ok, true);
  assert.equal(voiceHandoff.routedAgent, "ULTRON");
  assert.ok(voiceHandoff.missionId);
  assert.equal(voiceHandoff.spoken?.dryRun, true);

  const sched = await executeTool("schedule_personal_routine", {
    name: "Evening Stretch",
    goal: "Remind owner to hydrate and stretch",
    scheduleKind: "interval",
    intervalMinutes: 1,
    targetAgent: "PRERONA"
  }, { actorRole: "daily", isOwner: true });
  assert.equal(sched.ok, true);
  const routines = await listAutopilotMissions();
  assert.ok(routines.some(r => r.name === "Evening Stretch"));

  let executedGoal = "";
  const ticked = await tickAutopilotMissions({
    now: new Date(Date.now() + 120000),
    runner: async ({ goal }) => {
      executedGoal = goal;
      return { ok: true, status: "completed", missionId: "auto-1", steps: [{ output: "reminded" }] };
    }
  });
  assert.equal(ticked.triggered.length, 1);
  assert.match(executedGoal, /hydrate and stretch/);

  const delRes = await executeTool("delete_scheduled_routine", { id: sched.routine.id }, { actorRole: "daily", isOwner: true });
  assert.equal(delRes.ok, true);
});

test.after(async () => {
  closeMemoryDb();
  agentRuntimeManager.resetForTest();
  await fs.rm(tmpData, { recursive: true, force: true }).catch(() => {});
});

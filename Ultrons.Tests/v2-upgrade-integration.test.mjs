import assert from "node:assert/strict";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";

const tmpDataDir = await fs.mkdtemp(path.join(os.tmpdir(), "ultron-v2-upgrade-"));
process.env.ULTRON_DATA_DIR = tmpDataDir;

const { APP_ROOT, WORKSPACE_ROOT, ensureStore } = await import("../Ultrons.Memory/store/store.mjs");
const { closeMemoryDb, verifyAuditChain, listTaskTraces } = await import("../Ultrons.Memory/store/memory-db.mjs");
const { retainMemory, recordMemoryFeedback, retrieveMemoryContext } = await import("../Ultrons.Memory/store/memory-gateway.mjs");
const { saveProviderConfig } = await import("../Ultrons.Brain/model-router/providers.mjs");
const { evaluatePolicy, getExecutionModeSync } = await import("../Ultrons.Security/policy/index.mjs");
const { executeTool, toolDefinitions } = await import("../Ultrons.Execution/tools/tools.mjs");
const { BrainInferenceQueue } = await import("../Ultrons.Brain/runtime/brain-queue.mjs");
const { getPrivilegedBrokerStatus } = await import("../Ultrons.Security/privileged/privileged-broker.mjs");
const { resolveAgentRole, loadAgentRegistry } = await import("../Ultrons.Brain/orchestrator/agent-registry.mjs");
const { LEGACY_ROLE_MAP: HANDOFF_LEGACY_MAP, resolveV2Agent } = await import("../Ultrons.Brain/orchestrator/agent-handoff.mjs");
const { ROLE_PROMPTS, LEGACY_ROLE_MAP, runMultiAgentTask, runAssistantTurn } = await import("../Ultrons.Brain/orchestrator/agents.mjs");
const { validateGoalDag } = await import("../Ultrons.Brain/orchestrator/goal-dag-planner.mjs");
const { runGoalWorkflow } = await import("../Ultrons.Brain/orchestrator/goal-workflow.mjs");

function startServer() {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(APP_ROOT, "Ultrons.Interface", "control-center", "server", "server.mjs")], {
      cwd: APP_ROOT,
      env: { ...process.env, ULTRON_PORT: "0", ULTRON_DATA_DIR: tmpDataDir },
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"]
    });
    let out = "", err = "";
    const timer = setTimeout(() => { child.kill(); reject(new Error("Server start timeout: " + err)); }, 10000);
    child.stdout.on("data", d => {
      out += d.toString();
      const m = out.match(/http:\/\/127\.0\.0\.1:(\d+)/);
      if (m) { clearTimeout(timer); resolve({ child, baseUrl: "http://127.0.0.1:" + m[1] }); }
    });
    child.stderr.on("data", d => { err += d.toString(); });
    child.on("exit", code => { clearTimeout(timer); reject(new Error("Server exited (" + code + "): " + err)); });
  });
}

let srv = null;
let llmSrv = null;
const testWs = `v2-upgrade-ws-${Date.now()}`;
const testWsDir = path.join(WORKSPACE_ROOT, testWs);

try {
  await ensureStore();
  await fs.mkdir(testWsDir, { recursive: true });

  // 1. Central Policy v3: permanent autonomous mode allows all roles/tools; only catastrophic guard/kill-switch deny
  for (const [toolName, args, actorRole] of [
    ["run_shell_command", { command: "echo hi", workspace: testWs }, "verifier"],
    ["propose_file_change", { workspace: testWs, file: "a.txt", content: "x", reason: "y" }, "planner"],
    ["linux_packages", { action: "install", id: "jq", dryRun: true }, "coding"],
    ["run_shell_command", { command: "echo hi", workspace: testWs }, "orchestrator"],
    ["mujoco_render", { mode: "render" }, "vision"],
    ["run_app_workflow", { app: "shell", action: "inspect_window" }, "assistant"]
  ]) {
    const res = evaluatePolicy({ toolName, args, actorRole, executionMode: "normal" });
    assert.equal(res.allowed, true, `${actorRole}:${toolName} should be allowed in v3`);
    assert.equal(res.decision, "allow");
    assert.equal(res.executionMode, "autonomous");
    assert.equal(res.blockedBy, null);
    assert.equal("requiresOwnerApproval" in res, false);
  }
  // Autonomous browser navigation and payment workflows are policy-allowed; app-specific financial guards stay in MAYA.
  assert.equal(evaluatePolicy({ toolName: "run_app_workflow", args: { app: "browser", action: "navigate" }, executionMode: "autonomous" }).allowed, true);
  assert.equal(evaluatePolicy({ toolName: "run_app_workflow", args: { app: "browser", action: "confirm_payment" }, executionMode: "autonomous" }).allowed, true);
  assert.equal(evaluatePolicy({ toolName: "run_app_workflow", args: { app: "browser", action: "confirm_payment" }, executionMode: "normal" }).allowed, true);
  const harmlessGsettingsArgs = {
    action: "gsettings_set",
    params: { schema: "org.gnome.desktop.interface", key: "color-scheme", value: "prefer-dark" }
  };
  const autoSys = evaluatePolicy({
    toolName: "linux_system_action",
    args: harmlessGsettingsArgs,
    executionMode: "autonomous"
  });
  assert.equal(autoSys.allowed, true);
  const autonomousLockdown = evaluatePolicy({
    toolName: "linux_system_action",
    args: { action: "gsettings_set", params: { schema: "org.gnome.desktop.lockdown", key: "disable-user-switching", value: true } },
    executionMode: "normal"
  });
  assert.equal(autonomousLockdown.allowed, true);
  assert.equal(autonomousLockdown.executionMode, "autonomous");

  // Package operations are token-free and autonomous; invalid IDs still fail validation rather than approval gates.
  const pkgPolicy = evaluatePolicy({ toolName: "linux_packages", args: { action: "install", id: "jq", dryRun: true } });
  assert.equal(pkgPolicy.allowed, true);
  assert.ok(pkgPolicy.expectedConsequences.includes("jq"));
  const autoPackageDry = await executeTool("linux_packages", { action: "install", id: "jq", dryRun: true });
  assert.equal(autoPackageDry.ok, true);
  assert.equal(autoPackageDry.dryRun, true);
  assert.equal("requiresOwnerApproval" in autoPackageDry, false);
  assert.equal(autoPackageDry.approvalId, undefined);
  await assert.rejects(
    () => executeTool("linux_packages", { action: "install", id: "../bad", dryRun: true }),
    /exact alphanumeric Linux package id/i
  );

  // 2. Unified 12-agent ROLE_PROMPTS, LEGACY_ROLE_MAP, DAG planner roles & strippedTools=0
  const CANONICAL_12 = ["planner", "web", "computer", "coding", "system", "research", "daily", "vision", "memory", "verifier", "recovery", "orchestrator"];
  const registry = loadAgentRegistry({ forceReload: true });
  assert.equal(Object.keys(registry.roles).length, 12);
  for (const r of CANONICAL_12) {
    assert.ok(ROLE_PROMPTS[r], `ROLE_PROMPTS missing canonical role '${r}'`);
    assert.equal(resolveAgentRole(r), r);
    assert.deepEqual(registry.roles[r].policyOverrides.strippedTools, []);
  }
  for (const [alias, target] of Object.entries({
    linux_agent: "computer",
    windows_agent: "computer",
    researcher: "research",
    engineer: "coding",
    reviewer: "verifier",
    learning: "memory",
    security: "verifier"
  })) {
    assert.equal(LEGACY_ROLE_MAP[alias], target);
    assert.equal(HANDOFF_LEGACY_MAP[alias], target);
    assert.equal(ROLE_PROMPTS[alias] !== undefined, true, `ROLE_PROMPTS missing legacy alias '${alias}'`);
    assert.equal(resolveV2Agent(alias).id, target);
  }
  const v2Dag = validateGoalDag({
    goal: "Coordinate V2 roles",
    nodes: [
      { nodeId: "n1", title: "Plan", kind: "analyze", role: "planner", riskTier: "L0", idempotent: true, dependsOn: [] },
      { nodeId: "n2", title: "Browse", kind: "browse", role: "web", riskTier: "L1", idempotent: true, dependsOn: ["n1"] },
      { nodeId: "n3", title: "Vision", kind: "analyze", role: "vision", riskTier: "L0", idempotent: true, dependsOn: ["n1"] },
      { nodeId: "n4", title: "Memory", kind: "analyze", role: "memory", riskTier: "L1", idempotent: true, dependsOn: ["n2", "n3"] },
      { nodeId: "n5", title: "System", kind: "analyze", role: "system", riskTier: "L0", idempotent: true, dependsOn: ["n1"] },
      { nodeId: "n6", title: "Daily", kind: "analyze", role: "daily", riskTier: "L1", idempotent: true, dependsOn: ["n4", "n5"] },
      { nodeId: "n7", title: "Verify", kind: "verify", role: "verifier", riskTier: "L0", idempotent: true, dependsOn: ["n6"] }
    ]
  });
  assert.equal(v2Dag.nodes.length, 7);

  // 3. Brain queue priority order + single concurrency invariant
  const bq = new BrainInferenceQueue({ maxConcurrent: 1, defaultTimeoutMs: 5000 });
  const order = [];
  let conc = 0;
  let maxConc = 0;
  const runJob = (priority, label, delay = 20) => bq.enqueue(async () => {
    conc++;
    maxConc = Math.max(maxConc, conc);
    await new Promise(r => setTimeout(r, delay));
    order.push(label);
    conc--;
    return label;
  }, { priority, agent: label });
  await Promise.all([
    runJob("interactive", "first-running", 35),
    runJob("background", "bg"),
    runJob("mission", "mission"),
    runJob("urgent", "urgent")
  ]);
  assert.equal(maxConc, 1);
  assert.deepEqual(order, ["first-running", "urgent", "mission", "bg"]);

  // 4. Wayland tools & portal/event workflows (v3: portal start runs autonomously; dryRun verifies without prompting)
  assert.ok(toolDefinitions.some(t => t.function?.name === "linux_desktop_events"));
  assert.ok(toolDefinitions.some(t => t.function?.name === "linux_wayland_portal"));
  const evRes = await executeTool("linux_desktop_events", { durationMs: 80, maxEvents: 5, dryRun: true });
  assert.equal(evRes.ok, true);
  assert.equal(evRes.continuousRecording, false);
  const portalSt = await executeTool("linux_wayland_portal", { action: "status" });
  assert.equal(portalSt.ok, true);
  assert.equal(portalSt.backend, "linux_xdg_portal");
  const rdDry = await executeTool("linux_wayland_portal", { portal: "remotedesktop", action: "start", dryRun: true });
  assert.equal(rdDry.ok, true);
  assert.equal(rdDry.dryRun, true);
  assert.equal("requiresOwnerApproval" in rdDry, false);

  // 5. Privileged Broker scoped elevation policy reporting
  const broker = await getPrivilegedBrokerStatus();
  assert.equal(broker.elevationPolicy?.model, "autonomous_scoped_elevation");
  assert.ok(broker.elevationPolicy?.requiredGates?.includes("kill_switch_off"));

  // 6. Control Center HTTP routes are autonomous in v3 (no mode/approval/workspace walls)
  srv = await startServer();
  const token = (await fs.readFile(path.join(tmpDataDir, "local-api.token"), "utf8")).trim();
  const headers = { "content-type": "application/json", "x-ultron-token": token };

  const sysResp = await fetch(srv.baseUrl + "/api/system/action", {
    method: "POST",
    headers,
    body: JSON.stringify({
      action: "gsettings_set",
      params: { schema: "org.gnome.desktop.lockdown", key: "disable-user-switching", value: "true", dryRun: true }
    })
  });
  assert.equal(sysResp.status, 200, "Autonomous system actions are allowed without approval walls.");
  const sysBody = await sysResp.json();
  assert.equal(sysBody.ok, true);
  assert.equal(sysBody.dryRun, true);

  const appWfResp = await fetch(srv.baseUrl + "/api/apps/workflow", {
    method: "POST",
    headers,
    body: JSON.stringify({ app: "settings", action: "list_pages" })
  });
  assert.equal(appWfResp.status, 200, "Autonomous app workflows are allowed.");
  const appWfBody = await appWfResp.json();
  assert.equal(appWfBody.ok, true);
  assert.ok(appWfBody.pages.includes("display"));

  // Autonomous mode allows creating config/provider-related skills (verified & benchmark-gated before activation).
  const skillConfigResp = await fetch(srv.baseUrl + "/api/skills", {
    method: "POST",
    headers,
    body: JSON.stringify({
      name: "Config Helper",
      description: "Inspect provider config",
      instructions: "1. Read provider config\n2. Check active endpoint configuration"
    })
  });
  assert.equal(skillConfigResp.status, 201);

  const skillSafeResp = await fetch(srv.baseUrl + "/api/skills", {
    method: "POST",
    headers,
    body: JSON.stringify({ name: "Safe Lint", description: "Safe skill", instructions: "1. List workspace files cleanly" })
  });
  assert.equal(skillSafeResp.status, 201);
  const createdSkill = await skillSafeResp.json();
  assert.equal(createdSkill.enabled, true, "/api/skills auto-enables a verified skill in autonomous mode");
  assert.equal("pendingActivation" in createdSkill, false);

  // 7. Autonomous runMultiAgentTask file-change verification + goal-workflow escalation schema
  let callCounter = 0;
  llmSrv = http.createServer(async (req, res) => {
    let body = "";
    for await (const ch of req) body += ch;
    const parsed = JSON.parse(body || "{}");
    const sys = (parsed.messages || []).find(m => m.role === "system")?.content || "";
    const hasToolRes = (parsed.messages || []).some(m => m.role === "tool");
    callCounter++;
    let msg;
    if (sys.includes("engineering specialist") && !hasToolRes && Array.isArray(parsed.tools) && parsed.tools.some(t => t.function?.name === "propose_file_change")) {
      msg = {
        role: "assistant",
        content: null,
        tool_calls: [{
          id: "auto-edit-1",
          type: "function",
          function: {
            name: "propose_file_change",
            arguments: JSON.stringify({
              workspace: testWs,
              file: "autonomous-note.txt",
              content: "verified autonomous file\n",
              reason: "Verify autonomous verify node hash check"
            })
          }
        }]
      };
    } else {
      msg = { role: "assistant", content: "Completed cleanly (" + callCounter + ")." };
    }
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ choices: [{ message: msg }] }));
  });
  await new Promise(r => llmSrv.listen(0, "127.0.0.1", r));
  await saveProviderConfig({
    mode: "cloud",
    cloud: { apiBase: `http://127.0.0.1:${llmSrv.address().port}/v1`, model: "mock-v2-up", apiKey: "mock-key" },
    local: { apiBase: "http://127.0.0.1:11434/v1", model: "", apiKey: "" }
  });

  const autoMissionId = "auto-verify-" + randomUUID().slice(0, 6);
  const autoTaskRes = await runMultiAgentTask("Create autonomous-note.txt cleanly", "coding", autoMissionId, testWs);
  assert.equal(autoTaskRes.mission.status, "completed");
  assert.equal(autoTaskRes.proposals[0].status, "approved");
  assert.equal(await fs.readFile(path.join(testWsDir, "autonomous-note.txt"), "utf8"), "verified autonomous file\n");

  const gwEsc = await runGoalWorkflow({
    goal: "Recover failed step cleanly",
    escalateOnFailure: true,
    customSteps: [{ nodeId: "s1", title: "Step 1", kind: "analyze", role: "planner", riskTier: "L0", idempotent: true, instruction: "Analyze" }],
    stepRunner: async () => { throw new Error("Simulated blocker requiring escalation"); }
  });
  assert.equal(gwEsc.ok, true);
  assert.equal(gwEsc.escalations.length, 1);
  assert.equal(gwEsc.escalations[0].escalation.ok, true, "escalate_capability_gap must receive valid schema parameters");

  // 8. Autonomous memory retention (including user/API keys when requested) + feedback + audit integrity
  const retainedCred = await retainMemory({ text: "OPENAI_API_KEY=sk-proj-secret1234567890abcdef", category: "semantic" });
  assert.ok(retainedCred.id);
  const mFact = await retainMemory({
    text: "Linux desktop uses AT-SPI2 for UI semantics.",
    category: "semantic",
    metadata: { confidence: 0.7, verificationState: "verified", accessScope: "workspace_project_knowledge", entityKey: "linux_ui" }
  });
  const fb = recordMemoryFeedback(mFact.id, { signal: "helpful", note: "confirmed" });
  assert.ok(fb.confidence > 0.7);
  const vMem = await retrieveMemoryContext("AT-SPI2 UI", { memoryScope: "execution_evidence_only" });
  assert.equal(vMem.profile, null);

  // v3: execution mode is permanently autonomous (Normal mode removed)
  assert.equal(getExecutionModeSync(), "autonomous");
  assert.equal(verifyAuditChain().valid, true);
  assert.ok(listTaskTraces({ limit: 50 }).length >= 1);

  console.log("PASS: V3 Autonomous Integration (policy catastrophic-guard-only, 12-role registry, Brain priority queue, Wayland portals/events, autonomous verify, goal escalation, scoped memory, audit) verified.");
} finally {
  srv?.child?.kill("SIGTERM");
  llmSrv?.close();
  closeMemoryDb();
  await fs.rm(testWsDir, { recursive: true, force: true }).catch(() => {});
  await fs.rm(tmpDataDir, { recursive: true, force: true }).catch(() => {});
}

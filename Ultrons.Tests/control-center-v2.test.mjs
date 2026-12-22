import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";

const tmpDataDir = await fs.mkdtemp(path.join(os.tmpdir(), "ultron-cc-v2-"));
process.env.ULTRON_DATA_DIR = tmpDataDir;

const { APP_ROOT, ensureStore } = await import("../Ultrons.Memory/store/store.mjs");
const { closeMemoryDb, recordTaskTrace } = await import("../Ultrons.Memory/store/memory-db.mjs");
const { retainMemory } = await import("../Ultrons.Memory/store/memory-gateway.mjs");
const { executeTool } = await import("../Ultrons.Execution/tools/tools.mjs");
const { proposeSkillVersion, testSkillInSandbox, promoteSkillVersion } = await import("../Ultrons.Agents/skill-macros/skill-lifecycle.mjs");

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
try {
  await ensureStore();
  srv = await startServer();
  const { baseUrl } = srv;
  const token = (await fs.readFile(path.join(tmpDataDir, "local-api.token"), "utf8")).trim();
  const authHeaders = { "content-type": "application/json", "x-ultron-token": token };

  // 1. Failed auth probe is blocked (401) and tracked in security dashboard
  const unauthMode = await fetch(baseUrl + "/api/mode", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ mode: "autonomous" })
  });
  assert.equal(unauthMode.status, 401);

  // 2. Permanent autonomous execution mode
  const modeGet = await fetch(baseUrl + "/api/mode").then(r => r.json());
  assert.equal(modeGet.ok, true);
  assert.equal(modeGet.mode, "autonomous");
  assert.equal(modeGet.approvalsRequired, false);
  assert.deepEqual(modeGet.modeHistory, []);

  const modeAuto = await fetch(baseUrl + "/api/mode", {
    method: "POST",
    headers: authHeaders,
    body: JSON.stringify({ mode: "autonomous", reason: "v3-test-switch" })
  }).then(r => r.json());
  assert.equal(modeAuto.ok, true);
  assert.equal(modeAuto.mode, "autonomous");
  assert.deepEqual(modeAuto.modeHistory, []);

  const modeBack = await fetch(baseUrl + "/api/mode", {
    method: "POST",
    headers: authHeaders,
    body: JSON.stringify({ mode: "normal", reason: "normal-mode-removed" })
  }).then(r => r.json());
  assert.equal(modeBack.mode, "autonomous");

  // 3. Safe shell commands execute autonomously without an approval dialog.
  const safeShell = await executeTool("run_shell_command", { command: "echo CC_V2_OK", workspace: "sample-project" });
  assert.equal(safeShell.ok, true);
  assert.match(safeShell.stdout, /CC_V2_OK/);

  // 4. Memory reflection + feedback endpoints
  const m1 = await retainMemory({
    text: "Ultron ControlCenter uses port 8765",
    category: "semantic",
    metadata: { confidence: 0.9, verificationState: "verified", entityKey: "controlcenter" }
  });
  const reflectRes = await fetch(baseUrl + "/api/memory/reflect", {
    method: "POST",
    headers: authHeaders,
    body: JSON.stringify({ entity: "controlcenter" })
  }).then(r => r.json());
  assert.equal(reflectRes.ok, true);
  assert.ok(reflectRes.summariesUpdated.some(s => s.entityKey === "controlcenter"));

  const fbRes = await fetch(baseUrl + "/api/memory/feedback", {
    method: "POST",
    headers: authHeaders,
    body: JSON.stringify({ memoryId: m1.id, signal: "helpful", note: "verified in CC v2" })
  }).then(r => r.json());
  assert.equal(fbRes.ok, true);
  assert.ok(fbRes.confidence > 0.9);

  // 5. Skill lifecycle endpoints (/activate and /rollback)
  const p1 = await proposeSkillVersion({
    name: "CC V2 Lint Check",
    description: "Check syntax cleanly",
    steps: ["Inspect workspace files", "Report status"],
    category: "coding"
  });
  const t1 = await testSkillInSandbox(p1, { benchmarkCases: [() => true] });
  assert.equal(t1.passed, true);
  const staged = await promoteSkillVersion(t1.proposal);
  assert.equal(staged.activated, true);
  assert.equal(staged.skill.enabled, true);

  const actRes = await fetch(baseUrl + `/api/skills/${p1.id}/activate`, {
    method: "POST",
    headers: authHeaders,
    body: JSON.stringify({})
  }).then(r => r.json());
  assert.equal(actRes.ok, true);
  assert.equal(actRes.activated, true);
  assert.equal(actRes.skill.enabled, true);

  const p2 = await proposeSkillVersion({
    id: p1.id,
    name: "CC V2 Lint Check",
    description: "Check syntax cleanly v2",
    steps: ["Inspect workspace files", "Check JSON", "Report status"],
    category: "coding"
  });
  const t2 = await testSkillInSandbox(p2, { benchmarkCases: [() => true] });
  await promoteSkillVersion(t2.proposal);

  const rbRes = await fetch(baseUrl + `/api/skills/${p1.id}/rollback`, {
    method: "POST",
    headers: authHeaders,
    body: JSON.stringify({ version: 1 })
  }).then(r => r.json());
  assert.equal(rbRes.ok, true);
  assert.equal(rbRes.version, 1);

  // 6. Task traces + /api/v2/status unified telemetry
  recordTaskTrace({
    missionId: "m-cc-1",
    agentId: "coding",
    taskId: "t-cc-1",
    toolCallId: "tc-1",
    riskLevel: "L1",
    approvalRef: null,
    inputSummary: "token=sk-1234567890abcdefghijklmnop",
    outputSummary: "Done",
    verification: { verified: true }
  });

  const tracesRes = await fetch(baseUrl + "/api/traces?missionId=m-cc-1").then(r => r.json());
  assert.equal(tracesRes.ok, true);
  assert.equal(tracesRes.items.length, 1);
  assert.ok(!tracesRes.items[0].inputSummary.includes("sk-1234567890"));

  const v2 = await fetch(baseUrl + "/api/v2/status").then(r => r.json());
  assert.equal(v2.ok, true);
  assert.equal(v2.architectureVersion, "2.0");
  assert.equal(v2.agents.length, 12);
  assert.ok(v2.traces.count >= 1);
  assert.ok(v2.brainRuntime && v2.brainRuntime.ramProfile);
  assert.ok(v2.memory && v2.memory.networks);
  assert.equal(v2.security.auditChain.valid, true);
  assert.ok(v2.security.failedAuth.unauthorized401 >= 1);

  // 7. Static UI assets include Section 11 unified V2 panels
  const html = await fetch(baseUrl + "/").then(r => r.text());
  for (const id of [
    "execution-mode-pill", "execution-mode-state", "autonomous-status",
    "v2-brain-runtime", "v2-security-dashboard", "v2-agents-grid", "v2-traces-list",
    "v2-memory-networks", "reflect-memory-btn", "recent-changes-list"
  ]) {
    assert.ok(html.includes(id), `Control Center HTML missing Section 11 element #${id}`);
  }
  const appJsRes = await fetch(baseUrl + "/app.js");
  assert.equal(appJsRes.status, 200);
  const cssRes = await fetch(baseUrl + "/style.css");
  assert.equal(cssRes.status, 200);

  console.log("PASS: Phase 8 Control Center autonomous mode API, 12-agent/trace status, memory feedback/reflect, skill lifecycle, and UI verified.");
} finally {
  if (srv?.child) srv.child.kill("SIGTERM");
  closeMemoryDb();
  await fs.rm(tmpDataDir, { recursive: true, force: true }).catch(() => {});
}

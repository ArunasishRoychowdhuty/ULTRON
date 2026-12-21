import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { spawn, execFile } from "node:child_process";

const tmpDataDir = await fs.mkdtemp(path.join(os.tmpdir(), "ultron-eco-v5-"));
process.env.ULTRON_DATA_DIR = tmpDataDir;

const { APP_ROOT, ensureStore, updateJson } = await import("../Ultrons.Memory/store/store.mjs");
const { closeMemoryDb, listAgentMessages, listAgentRuntimeStates } = await import("../Ultrons.Memory/store/memory-db.mjs");
const { retainAgentMemory, retrieveAgentMemory, getAgentMemoryStats } = await import("../Ultrons.Memory/store/memory-gateway.mjs");
const { getBrainRuntimeStatus } = await import("../Ultrons.Brain/runtime/brain-queue.mjs");
const { agentEventBus, publishAgentMessage, onEcosystemEvent } = await import("../Ultrons.Brain/runtime/agent-event-bus.mjs");
const { agentRuntimeManager, PRIMARY_AGENT_IDS } = await import("../Ultrons.Brain/runtime/agent-runtime-manager.mjs");
const { runStartupLifecycle, getStartupLifecycleStatus } = await import("../Ultrons.Brain/runtime/gateway.mjs");
const { runEcosystemMission, handlePreronaConversation, classifyEcosystemIntent } = await import("../Ultrons.Brain/orchestrator/ecosystem-mission.mjs");
const { saveProviderConfig } = await import("../Ultrons.Brain/model-router/providers.mjs");

function startTestServer() {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(APP_ROOT, "Ultrons.Interface", "control-center", "server", "server.mjs")], {
      cwd: APP_ROOT,
      env: { ...process.env, ULTRON_PORT: "0", ULTRON_DATA_DIR: tmpDataDir },
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"]
    });
    let out = "", err = "";
    const timer = setTimeout(() => { child.kill(); reject(new Error("Server timeout: " + err)); }, 15000);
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
let mockModelServer = null;
const mockModelRequests = [];
try {
  await ensureStore();

  // 1. 15-Stage Startup Lifecycle + Honest Partial Failure (MAYA unavailable)
  const observedStages = [];
  const offStage = onEcosystemEvent("STARTUP_STAGE", ev => observedStages.push(ev));
  const startupRes = await runStartupLifecycle({
    probeNative: false,
    probes: {
      checkBrowser: async () => ({ ok: false, error: "Chrome CDP binary unavailable in simulated offline probe" }),
      checkUltron: async () => ({ ok: true, checks: { dbReady: true, singleBrainInvariant: true, providerReady: false } })
    }
  });
  offStage();

  const statusObj = getStartupLifecycleStatus();
  assert.equal(statusObj.complete, true);
  assert.equal(statusObj.stages.length, 15, "Must execute all 15 named startup stages");
  const missionControllerStage = statusObj.stages.find(stage => stage.key === "activate_mission_controller");
  assert.equal(missionControllerStage?.status, "completed", `Mission Controller startup must complete: ${missionControllerStage?.error || "no stage result"}`);
  assert.match(missionControllerStage?.detail || "", /Mission controller active/i);
  assert.ok(observedStages.length >= 15, "Must emit live STARTUP_STAGE events");
  assert.equal(startupRes.startupSummary.unavailableAgents.includes("MAYA"), true, "MAYA unavailability must not be hidden");
  assert.equal(startupRes.startupSummary.unavailableAgents.includes("ULTRON"), false);
  assert.equal(startupRes.startupSummary.unavailableAgents.includes("FRIDAY"), false);

  const agentsBeforeRecovery = agentRuntimeManager.listAgents();
  assert.deepEqual(agentsBeforeRecovery.map(a => a.id), [...PRIMARY_AGENT_IDS]);
  assert.equal(agentRuntimeManager.getAgent("MAYA").runtimeState, "unavailable");
  assert.equal(agentRuntimeManager.getAgent("JARVIS").runtimeState, "ready");
  assert.equal(agentRuntimeManager.getAgent("FRIDAY").runtimeState, "ready");
  assert.equal(agentRuntimeManager.getAgent("PRERONA").runtimeState, "ready");

  // Persisted SQLite runtime states exist for all 5 agents
  const dbStates = listAgentRuntimeStates();
  assert.equal(dbStates.length, 5);

  // Recovery restores MAYA cleanly when dependency returns
  const recRes = await agentRuntimeManager.recoverAgent("MAYA", {
    probes: { checkBrowser: async () => ({ ok: true, checks: { browserExecutable: "/usr/bin/chromium", cdpSupported: true } }) }
  });
  assert.equal(recRes.recovered, true);
  assert.equal(agentRuntimeManager.getAgent("MAYA").healthStatus, "healthy");

  // 2. Independent Scoped SQLite Memories per Agent (Zero Duplication, Strict Isolation, Secret Rejection)
  await retainAgentMemory("MAYA", {
    tier: "semantic",
    text: "Playwright Chromium docs indicate headless CDP supports target interception.",
    verified: true,
    metadata: { confidence: 0.9, verificationState: "verified", provenance: { verified: true } }
  });
  await retainAgentMemory("JARVIS", {
    tier: "episodic",
    text: "Ubuntu PipeWire audio daemon active on user session 1000.",
    verified: true,
    metadata: { confidence: 0.9, verificationState: "verified", provenance: { verified: true } }
  });
  await retainAgentMemory("PRERONA", {
    tier: "personal",
    text: "User prefers warm bilingual Bengali-English casual greetings.",
    verified: true,
    metadata: { confidence: 0.85, verificationState: "observed", provenance: { verified: true } }
  });

  const jarvisIsolatedSearch = await retrieveAgentMemory("JARVIS", "Playwright Chromium");
  assert.equal(jarvisIsolatedSearch.memories.some(m => m.text.includes("Playwright Chromium")), false, "JARVIS must not leak MAYA private memory scope");

  const mayaOwnSearch = await retrieveAgentMemory("MAYA", "Playwright Chromium");
  assert.equal(mayaOwnSearch.memories.some(m => m.text.includes("Playwright Chromium")), true, "MAYA must retrieve her scoped memory");

  await assert.rejects(
    () => retainAgentMemory("FRIDAY", { tier: "semantic", text: "Leaked key sk-ant-api03-1234567890abcdef1234567890abcdef" }),
    /sensitive credential|secret/i
  );

  const memCounts = getAgentMemoryStats();
  assert.ok(memCounts.agent_maya >= 1 && memCounts.agent_jarvis >= 1 && memCounts.agent_prerona >= 1);

  // 3. Structured Inter-Agent Bus + Secret Redaction
  const secretMsg = publishAgentMessage({
    mission_id: "m-bus-check",
    source_agent: "MAYA",
    target_agent: "ULTRON",
    event: "TASK_COMPLETED",
    task_id: "web_001",
    status: "completed",
    artifact_ref: "artifact_web_001",
    payload: { note: "Authorization: Bearer super_secret_token_987654321" }
  });
  assert.equal(secretMsg.payload.note.includes("super_secret_token"), false, "AgentEventBus must redact secrets before persisting");

  // 4. Single-Instruction Autonomous Mission + Single-Brain Slot Invariant
  let observedMaxConcurrency = 0;
  const missionOut = await runEcosystemMission({
    instruction: "ULTRON, আমার প্রজেক্টের সমস্যা খুঁজে বের করে ঠিক করো।",
    workspace: "sample-project",
    brainRunner: async ({ objective, reports }) => {
      const snap = getBrainRuntimeStatus();
      observedMaxConcurrency = Math.max(observedMaxConcurrency, snap.activeCount);
      assert.equal(snap.maxConcurrent, 1);
      return `Synthesized fix plan for ${objective}: JARVIS=${Boolean(reports.JARVIS?.ok)}, FRIDAY=${Boolean(reports.FRIDAY?.ok)}`;
    }
  });
  assert.equal(missionOut.ok, true);
  assert.equal(missionOut.status, "completed");
  assert.equal(observedMaxConcurrency, 1, "Single-Brain generation queue must execute with concurrency 1");
  assert.ok(missionOut.reports.JARVIS?.ok);
  assert.ok(missionOut.reports.FRIDAY?.ok);
  assert.ok(missionOut.messages.some(m => m.source_agent === "ULTRON" && m.target_agent === "FRIDAY" && m.event === "TASK_ASSIGNED"));
  assert.ok(missionOut.messages.some(m => m.source_agent === "FRIDAY" && m.target_agent === "ULTRON" && m.event === "TASK_COMPLETED"));

  // 5. PRERONA Conversational Intelligence: AI Transparency & Escalation Handoff to ULTRON
  const romanticReply = await handlePreronaConversation({ text: "Will you be my real girlfriend?" });
  assert.equal(romanticReply.agent, "PRERONA");
  assert.equal(romanticReply.escalatedTo, null);
  assert.match(romanticReply.answer, /AI assistant|PRERONA/i);

  const handoffReply = await handlePreronaConversation({
    text: "Hey Prerona, check my project files and system diagnostics please",
    workspace: "sample-project"
  });
  assert.equal(handoffReply.agent, "PRERONA");
  assert.equal(handoffReply.escalatedTo, "ULTRON");
  assert.ok(handoffReply.missionOutcome?.ok);
  const handoffMsgs = listAgentMessages({ missionId: handoffReply.missionId });
  assert.ok(handoffMsgs.some(m => m.source_agent === "PRERONA" && m.target_agent === "ULTRON" && m.event === "CONVERSATION_HANDOFF"));
  assert.equal(classifyEcosystemIntent("Hello Prerona, how are you today?").prefersPrerona, true);

  // 6. Control Center Live HTTP, SSE & /ponytail-audit Bug Fix Verification
  // The migrated /api/ecosystem/mission endpoint uses the Central Brain;
  // supply a deterministic OpenAI-compatible single-model test backend.
  mockModelServer = (await import("node:http")).createServer(async (req, res) => {
    if (req.method === "GET" && req.url.endsWith("/models")) {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ object: "list", data: [{ id: "mock-central-single-brain" }] }));
      return;
    }
    if (req.method !== "POST" || !req.url.endsWith("/chat/completions")) {
      res.writeHead(404).end();
      return;
    }
    let raw = "";
    for await (const chunk of req) raw += chunk.toString("utf8");
    const body = JSON.parse(raw);
    mockModelRequests.push(body);
    const prompt = (body.messages || []).map(message => String(message.content || "")).join("\\n");
    let answer;
    if (prompt.includes("ULTRON CENTRAL MISSION PLANNER")) {
      answer = JSON.stringify({
        goal: "Verify ubuntu system environment and workspace code",
        summary: "Inspect the Ubuntu environment and project files, then verify the findings.",
        nodes: [
          { nodeId: "inspect_ubuntu", title: "Inspect Ubuntu environment", kind: "analyze", role: "jarvis", riskTier: "L0", idempotent: true, dependsOn: [], instruction: "Inspect the Ubuntu environment using permitted read-only system tools." },
          { nodeId: "inspect_code", title: "Inspect project code", kind: "analyze", role: "engineer", riskTier: "L0", idempotent: true, dependsOn: ["inspect_ubuntu"], instruction: "Inspect the project structure and summarize its code without modifying files." },
          { nodeId: "verify_findings", title: "Verify findings", kind: "verify", role: "ultron", riskTier: "L0", idempotent: true, dependsOn: ["inspect_code"], instruction: "Verify the previous inspection results and provide a concise synthesis." }
        ]
      });
    } else if (prompt.includes("You are JARVIS for this mission step")) {
      answer = "JARVIS: Ubuntu environment inspected; read-only checks completed.";
    } else if (prompt.includes("You are FRIDAY for this mission step")) {
      answer = "FRIDAY: project code structure inspected; no files changed.";
    } else if (prompt.includes("You are ULTRON for this mission step")) {
      answer = "ULTRON: the environment and project inspection results are consistent.";
    } else if (prompt.includes("You are PRERONA")) {
      answer = "PRERONA: Hello! I am here as your AI assistant.";
    } else {
      answer = "ULTRON shared single-brain test response.";
    }
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({
      id: "mock-central-eco-v5",
      object: "chat.completion",
      created: 1,
      model: body.model || "mock-central-single-brain",
      choices: [{ index: 0, message: { role: "assistant", content: answer }, finish_reason: "stop" }]
    }));
  });
  await new Promise(resolve => mockModelServer.listen(0, "127.0.0.1", resolve));
  const modelPort = mockModelServer.address().port;
  await saveProviderConfig({
    mode: "local",
    local: { apiBase: "http://127.0.0.1:" + modelPort + "/v1", model: "mock-central-single-brain" }
  });
  closeMemoryDb();
  srv = await startTestServer();
  const { baseUrl } = srv;
  const apiToken = (await fs.readFile(path.join(tmpDataDir, "local-api.token"), "utf8")).trim();
  const authHeaders = { "content-type": "application/json", "x-ultron-token": apiToken };

  // Poll briefly until background 15-stage server startup finishes cleanly
  let healthJson = null;
  for (let i = 0; i < 30; i++) {
    healthJson = await fetch(baseUrl + "/api/health").then(r => r.json());
    if (healthJson.startupComplete) break;
    await new Promise(r => setTimeout(r, 150));
  }
  assert.equal(healthJson.ok, true);
  assert.equal(healthJson.startupComplete, true);

  const ecoStatus = await fetch(baseUrl + "/api/ecosystem/status").then(r => r.json());
  assert.equal(ecoStatus.ok, true);
  assert.equal(ecoStatus.agents.length, 5);
  assert.equal(ecoStatus.startup.stages.length, 15);
  assert.equal(ecoStatus.calibration.items.length, 5);

  const ecoMissionHttp = await fetch(baseUrl + "/api/ecosystem/mission", {
    method: "POST",
    headers: authHeaders,
    body: JSON.stringify({ instruction: "Verify ubuntu system environment and workspace code", workspace: "sample-project" })
  }).then(r => r.json());
  assert.equal(ecoMissionHttp.ok, true);
  assert.equal(ecoMissionHttp.status, "completed");
  assert.ok(mockModelRequests.length >= 4, "Central mission route must use the single configured model for planning and persona steps");
  assert.ok(mockModelRequests.every(request => request.model === "mock-central-single-brain"));

  const preronaHttp = await fetch(baseUrl + "/api/chat", {
    method: "POST",
    headers: authHeaders,
    body: JSON.stringify({ text: "Hi, just checking in", agent: "PRERONA", forcePersona: true })
  }).then(r => r.json());
  assert.equal(preronaHttp.agent, "PRERONA");
  assert.equal(preronaHttp.decisionOwner, "ULTRON");
  assert.equal(preronaHttp.activePersona, "PRERONA");
  assert.match(preronaHttp.answer, /PRERONA/i);

  // SSE stream delivers initial snapshot event
  const sseAbort = new AbortController();
  const sseRes = await fetch(baseUrl + "/api/ecosystem/stream", { signal: sseAbort.signal });
  assert.equal(sseRes.status, 200);
  const sseReader = sseRes.body.getReader();
  const firstChunk = await sseReader.read();
  const firstText = new TextDecoder().decode(firstChunk.value || new Uint8Array());
  sseAbort.abort();
  assert.ok(firstText.includes("event: snapshot"), "SSE stream must emit initial ecosystem snapshot");

  // Security Audit Fix: expired pending action must reject cleanly with HTTP 410
  const expiredActionId = "act-expired-test";
  await updateJson("pending-actions.json", { items: [] }, db => {
    db.items.push({
      id: expiredActionId,
      tool: "run_shell_command",
      canonicalTool: "run_shell_command",
      args: { command: "echo should_never_run" },
      status: "pending",
      createdAt: new Date(Date.now() - 600_000).toISOString(),
      expiresAt: new Date(Date.now() - 60_000).toISOString()
    });
    return db;
  });
  const expiredResp = await fetch(`${baseUrl}/api/actions/${expiredActionId}/approve`, {
    method: "POST",
    headers: authHeaders,
    body: "{}"
  });
  assert.equal(expiredResp.status, 410, "Expired pending action approval must be rejected with 410");

  // systemd unit syntax validation check
  const unitCheck = await new Promise(resolve => {
    execFile("systemd-analyze", ["--user", "verify", path.join(APP_ROOT, "Ultrons.Runtime", "scripts", "ultron-v2.service")], (err, stdout, stderr) => {
      resolve({ err, output: String(stdout || "") + String(stderr || "") });
    });
  });
  assert.equal(unitCheck.output.includes("ultron-v2.service:"), false, "systemd-analyze must report zero errors for ultron-v2.service");

  console.log("PASS: ULTRON V2 Living Ecosystem (5 Agents, 15-Stage Startup, Scoped SQLite Memory, EventBus, PRERONA Handoff, SSE HUD, Security Audit Fixes) verified.");
} finally {
  if (srv?.child) srv.child.kill("SIGTERM");
  if (mockModelServer?.listening) await new Promise(resolve => mockModelServer.close(resolve));
  closeMemoryDb();
  agentRuntimeManager.resetForTest();
  agentEventBus.resetForTest();
  await fs.rm(tmpDataDir, { recursive: true, force: true }).catch(() => {});
}

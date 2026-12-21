import assert from "node:assert/strict";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";

const tmpDataDir = await fs.mkdtemp(path.join(os.tmpdir(), "ultron-orch-v2-"));
process.env.ULTRON_DATA_DIR = tmpDataDir;
process.env.ULTRON_CLOUD_API_KEY = "MOCK-ONLY";

const { ensureStore } = await import("../Ultrons.Memory/store/store.mjs");
const { closeMemoryDb, listTaskTraces, getMemoryDb } = await import("../Ultrons.Memory/store/memory-db.mjs");
const { retainMemory, retrieveMemoryContext } = await import("../Ultrons.Memory/store/memory-gateway.mjs");
const { saveProviderConfig } = await import("../Ultrons.Brain/model-router/providers.mjs");
const {
  createMission,
  getMission,
  runMissionDag
} = await import("../Ultrons.Execution/missions/mission-supervisor.mjs");
const { runAssistantTurn, runMultiAgentTask } = await import("../Ultrons.Brain/orchestrator/agents.mjs");
const { runGoalWorkflow } = await import("../Ultrons.Brain/orchestrator/goal-workflow.mjs");
const { getV2ArchitectureStatus, captureRuntimeHealthSnapshot } = await import("../Ultrons.Brain/runtime/gateway.mjs");

await ensureStore();

let server = null;
try {
  // 1. Scoped memory retrieval per agent role + AbortSignal cancellation
  await retainMemory({
    text: "Owner preference: concise Bengali technical summaries.",
    category: "personal",
    confidence: 0.9,
    verificationState: "verified",
    metadata: { accessScope: "approved_personal_memory", verificationState: "verified", confidence: 0.9 }
  });
  await retainMemory({
    text: "Workspace architecture note: agent-registry loads 12 AGENT.md roles.",
    category: "project",
    confidence: 0.9,
    verificationState: "verified",
    metadata: { accessScope: "workspace_project_knowledge", verificationState: "verified", confidence: 0.9 }
  });

  const verifierMem = await retrieveMemoryContext("AGENT.md roles", { memoryScope: "execution_evidence_only" });
  assert.equal(verifierMem.profile, null, "execution_evidence_only must isolate owner profile");
  assert.equal(verifierMem.retrieval.memoryScope, "execution_evidence_only");

  const acTurn = new AbortController();
  acTurn.abort(new Error("aborted_before_turn"));
  await assert.rejects(
    () => runAssistantTurn({ text: "Check status", role: "verifier", signal: acTurn.signal }),
    /aborted_before_turn/
  );

  // 2. Bounded parallel execution ONLY for independent deterministic non-LLM DAG nodes + independent verification
  const detMissionId = "det-parallel-" + randomUUID().slice(0, 6);
  createMission({
    missionId: detMissionId,
    objective: "Run two deterministic non-LLM checks in parallel then verify",
    taskType: "read_only_inspection",
    workspace: "sample-project",
    mode: "read_only",
    riskTier: "L0",
    nodes: [
      { nodeId: "chk_a", title: "Deterministic Check A", role: "verifier", dependsOn: [], idempotent: true, deterministic: true, nonLlm: true },
      { nodeId: "chk_b", title: "Deterministic Check B", role: "verifier", dependsOn: [], idempotent: true, deterministic: true, nonLlm: true },
      { nodeId: "agg", title: "Aggregate Checks", role: "planner", dependsOn: ["chk_a", "chk_b"], idempotent: true }
    ]
  });

  let activeDet = 0;
  let maxConcurrentDet = 0;
  const detRes = await runMissionDag(detMissionId, {
    chk_a: async () => {
      activeDet++;
      maxConcurrentDet = Math.max(maxConcurrentDet, activeDet);
      await new Promise(r => setTimeout(r, 40));
      activeDet--;
      return { output: "check A ok", verification: { verified: true } };
    },
    chk_b: async () => {
      activeDet++;
      maxConcurrentDet = Math.max(maxConcurrentDet, activeDet);
      await new Promise(r => setTimeout(r, 40));
      activeDet--;
      return { output: "check B ok", verification: { verified: true } };
    },
    agg: async prior => ({ output: `${prior.chk_a.output} + ${prior.chk_b.output}` })
  }, { enforceMemoryBudget: false, maxParallelDeterministic: 2 });

  assert.equal(detRes.status, "completed");
  assert.equal(maxConcurrentDet, 2, "Independent deterministic non-LLM nodes must run with bounded concurrency");
  const detMission = getMission(detMissionId);
  assert.ok(detMission.dagNodes.find(n => n.nodeId === "agg").checkpoint.closedLoopPhases.includes("verify"));

  // Independent postcondition check rejects deceptive exit/output
  const badVerifyId = "bad-verify-" + randomUUID().slice(0, 6);
  createMission({
    missionId: badVerifyId,
    objective: "Reject node whose postcondition fails despite returning object",
    taskType: "read_only_inspection",
    workspace: "sample-project",
    mode: "read_only",
    riskTier: "L0",
    nodes: [{ nodeId: "step", title: "Step", role: "verifier", dependsOn: [], idempotent: false }]
  });
  const badVerifyRes = await runMissionDag(badVerifyId, {
    step: async () => ({ exitCode: 0, output: "looks fine", postconditionChecks: [{ name: "file_exists", ok: false, reason: "target missing" }] })
  }, { enforceMemoryBudget: false });
  assert.equal(badVerifyRes.status, "reconciliation_required");

  // 3. Task traces + reflection + evidence-gated memory after verified multi-agent mission + sequential Brain queue
  let inFlightLlm = 0;
  let maxLlmConcurrent = 0;
  server = http.createServer(async (req, res) => {
    inFlightLlm++;
    maxLlmConcurrent = Math.max(maxLlmConcurrent, inFlightLlm);
    let body = "";
    for await (const chunk of req) body += chunk;
    const data = JSON.parse(body || "{}");
    const sys = (data.messages || []).find(m => m.role === "system")?.content || "";
    const alreadyTool = (data.messages || []).some(m => m.role === "tool");
    let message;
    if (sys.includes("engineering specialist") && !alreadyTool && Array.isArray(data.tools) && data.tools.some(t => t.function?.name === "list_workspace_files")) {
      message = {
        role: "assistant",
        content: null,
        tool_calls: [{ id: "trace-call-1", type: "function", function: { name: "list_workspace_files", arguments: JSON.stringify({ workspace: "sample-project" }) } }]
      };
    } else {
      message = { role: "assistant", content: "Verified concise specialist output." };
    }
    await new Promise(r => setTimeout(r, 10));
    inFlightLlm--;
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ choices: [{ message }] }));
  });
  await new Promise(r => server.listen(0, "127.0.0.1", r));
  const port = server.address().port;
  await saveProviderConfig({
    mode: "cloud",
    cloud: { apiBase: `http://127.0.0.1:${port}/v1`, model: "mock-v2", apiKey: "" },
    local: { apiBase: "http://127.0.0.1:11434/v1", model: "", apiKey: "" }
  });

  const missionTaskId = "orch-v2-" + randomUUID().slice(0, 6);
  const taskRes = await runMultiAgentTask("Inspect sample-project files cleanly", "coding", missionTaskId, "sample-project");
  assert.equal(taskRes.id, missionTaskId);
  assert.equal(maxLlmConcurrent, 1, "All LLM turns must run sequentially through single-slot centralBrainQueue");

  const traces = listTaskTraces({ missionId: missionTaskId });
  assert.ok(traces.length >= 6, "Mission DAG nodes and tool calls must record task_traces");
  assert.ok(traces.some(t => t.toolCallId === "trace-call-1" && t.agentId === "coding"));

  // Goal workflow with independent verifier & traces
  const gwRes = await runGoalWorkflow({
    goal: "Check workspace status cleanly",
    customSteps: [
      { nodeId: "s1", title: "Step 1", kind: "analyze", role: "planner", riskTier: "L0", idempotent: true, instruction: "Analyze" }
    ],
    stepRunner: async () => ({ output: "Goal step 1 verified" })
  });
  assert.equal(gwRes.ok, true);
  assert.ok(listTaskTraces({ missionId: gwRes.missionId }).length >= 1);

  // 4. Gateway telemetry: live policy, 12-agent registry, task_traces, centralBrainQueue, broker & audit
  const v2 = getV2ArchitectureStatus();
  assert.equal(v2.layers.multiAgentOrchestration.specialistCount, 12);
  assert.equal(v2.layers.multiAgentOrchestration.registryReady, true);
  assert.ok(v2.layers.unifiedMemory.taskTracesCount >= traces.length);
  assert.equal(v2.layers.securityControl.policyMode, "normal");
  assert.equal(v2.layers.centralBrainRuntime.singleSlotInvariant, true);

  const snap = await captureRuntimeHealthSnapshot({ probeNative: false });
  assert.equal(snap.operationalReadiness.agentRegistry.ready, true);
  assert.equal(snap.operationalReadiness.agentRegistry.specialistCount, 12);
  assert.ok(snap.operationalReadiness.taskTracesCount >= traces.length);
  assert.ok(snap.operationalReadiness.privilegedBroker);
  assert.ok(getMemoryDb().prepare("SELECT COUNT(*) AS c FROM task_traces").get().c >= traces.length);

  console.log("PASS: Phases 3, 6 & Gateway Telemetry (dynamic 12-role registry, scoped memory, sequential brain queue, bounded deterministic parallelism, closed-loop traces/reflection, live telemetry) verified.");
} finally {
  closeMemoryDb();
  server?.close();
  await fs.rm(tmpDataDir, { recursive: true, force: true }).catch(() => {});
}

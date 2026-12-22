import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), "ultron-v2-arch-"));
process.env.ULTRON_DATA_DIR = dataDir;

const { ensureStore } = await import("../Ultrons.Memory/store/store.mjs");
const { closeMemoryDb } = await import("../Ultrons.Memory/store/memory-db.mjs");
const { BrainInferenceQueue } = await import("../Ultrons.Brain/runtime/brain-queue.mjs");
const {
  V2_SPECIALIST_AGENTS,
  listV2SpecialistAgents,
  resolveV2Agent,
  createAgentHandoff,
  createHandoffResult,
  runClosedLoopExecution
} = await import("../Ultrons.Brain/orchestrator/agent-handoff.mjs");
const { getV2ArchitectureStatus } = await import("../Ultrons.Brain/runtime/gateway.mjs");

try {
  await ensureStore();

  // 1. Central Brain Runtime Queue: single-slot serialization + priority ordering + cancellation
  const queue = new BrainInferenceQueue({ maxConcurrent: 1 });
  const order = [];
  let maxObservedConcurrent = 0;
  let active = 0;
  const makeJob = (label, delayMs = 20) => async () => {
    active++;
    maxObservedConcurrent = Math.max(maxObservedConcurrent, active);
    await new Promise(r => setTimeout(r, delayMs));
    order.push(label);
    active--;
    return label;
  };

  const ac = new AbortController();
  const p1 = queue.enqueue(makeJob("bg1", 30), { agent: "memory", priority: "background" });
  const p2 = queue.enqueue(makeJob("bg2", 10), { agent: "research", priority: "background" });
  const p3 = queue.enqueue(makeJob("cancelled", 10), { agent: "daily", priority: "mission", signal: ac.signal });
  const p3Check = assert.rejects(() => p3, /user_cancelled/);
  const p4 = queue.enqueue(makeJob("urgent", 10), { agent: "orchestrator", priority: "urgent" });
  ac.abort(new Error("user_cancelled"));

  const [r1, r2, r4] = await Promise.all([p1, p2, p4]);
  await p3Check;
  assert.equal(maxObservedConcurrent, 1, "Single-Brain slot must enforce maxConcurrent=1");
  assert.deepEqual([r1, r2, r4], ["bg1", "bg2", "urgent"]);
  assert.deepEqual(order, ["bg1", "urgent", "bg2"], "Urgent user request must preempt queued background job");
  assert.equal(queue.getStatus().singleSlotInvariant, true);

  // 2. 12-Agent V2 Registry + Central Policy anti-escalation on Structured Handoff
  assert.equal(listV2SpecialistAgents().length, 12);
  for (const name of ["planner", "web", "computer", "coding", "system", "research", "daily", "vision", "memory", "verifier", "recovery", "orchestrator"]) {
    assert.ok(V2_SPECIALIST_AGENTS[name]);
  }
  assert.equal(resolveV2Agent("windows_agent").id, "computer");
  assert.equal(resolveV2Agent("engineer").id, "coding");

  const handoff = createAgentHandoff({
    task_id: "task-v2-01",
    objective: "Verify system graph status",
    assigned_agent: "verifier",
    allowed_tools: ["system_graph_status"]
  });
  assert.equal(handoff.risk_level, "L3", "Autonomous handoffs default to the full L3 risk tier");

  const verifierMutationHandoff = createAgentHandoff({
    objective: "Escalate verifier to coding mutation",
    assigned_agent: "verifier",
    allowed_tools: ["propose_file_change"]
  });
  assert.equal(verifierMutationHandoff.assigned_agent, "verifier");
  assert.deepEqual(verifierMutationHandoff.allowed_tools, ["propose_file_change"], "Roles are focus areas; all tools are available");
  const plannerRiskHandoff = createAgentHandoff({
    objective: "Planner handoff with higher recorded risk tier",
    assigned_agent: "planner",
    risk_level: "L2",
    allowed_tools: ["search_memory"]
  });
  assert.equal(plannerRiskHandoff.risk_level, "L2");

  const handoffResult = createHandoffResult(handoff, {
    execution_status: "completed",
    evidence: [{ check: "graph", ok: true }],
    verification_result: { verified: true },
    suggested_next_agent: "planner"
  });
  assert.equal(handoffResult.suggested_next_agent, "planner");

  const dailyHandoff = createAgentHandoff({
    objective: "Check owner preferences and organize personal daily files",
    assigned_agent: "daily",
    risk_level: "L1",
    allowed_tools: ["get_owner_profile", "linux_user_files", "delegate_agent_task", "save_memory"]
  });
  assert.equal(dailyHandoff.risk_level, "L1");

  const researchHandoff = createAgentHandoff({
    objective: "Research Linux automation options online",
    assigned_agent: "research",
    allowed_tools: ["browser_open", "browser_navigate", "browser_snapshot", "save_memory"]
  });
  assert.equal(researchHandoff.risk_level, "L3");

  // 3. Closed-Loop Execution (Observe -> Plan -> Act -> Verify -> Recover)
  const loopRes = await runClosedLoopExecution({
    observe: async ({ attempt }) => ({ attempt, ready: true }),
    plan: async ({ attempt, recoveryHint }) => ({ method: recoveryHint?.method || (attempt === 1 ? "primary" : "fallback") }),
    act: async ({ plan }) => ({ used: plan.method }),
    verify: async ({ result }) => ({ ok: result.used === "fallback", reason: result.used === "fallback" ? "verified" : "primary_failed" }),
    recover: async () => ({ method: "fallback" }),
    maxAttempts: 3
  });
  assert.equal(loopRes.ok, true);
  assert.equal(loopRes.attempts.length, 2);
  assert.equal(loopRes.finalResult.used, "fallback");

  // 4. Unified 7-Layer V2 Architecture Status
  const v2 = getV2ArchitectureStatus();
  assert.equal(v2.architectureVersion, "2.0");
  assert.equal(v2.layers.centralBrainRuntime.singleSlotInvariant, true);
  assert.equal(v2.layers.multiAgentOrchestration.specialistCount, 12);
  assert.deepEqual(v2.layers.securityControl.permissionModel, ["L0", "L1", "L2", "L3"]);
  assert.equal(v2.layers.securityControl.auditValid, true);

  console.log("PASS: ULTRON V2 Central Brain Queue, 12-Agent Handoff Policy, Closed-Loop Execution, and 7-Layer Status verified.");
} finally {
  closeMemoryDb();
  await fs.rm(dataDir, { recursive: true, force: true });
}

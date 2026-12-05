import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), "ultron-live-replan-"));
process.env.ULTRON_DATA_DIR = dataDir;

const { ensureStore } = await import("../ultron-core/ultron-memory/store.mjs");
const { closeMemoryDb } = await import("../ultron-core/ultron-memory/memory-db.mjs");
const { createMission, getMission, runMissionDag } = await import("../ultron-core/ultron-missions/mission-supervisor.mjs");

await ensureStore();
const missionId = "live-replan-" + Date.now();

createMission({
  missionId,
  objective: "Collect safe read-only evidence after one research source fails",
  taskType: "read_only_inspection",
  workspace: "sample-project",
  mode: "read_only",
  riskTier: "L0",
  budgets: { maxRuntimeSeconds: 60, maxRetries: 2, minFreeRamMB: 1100, maxSubagents: 1 },
  nodes: [{
    nodeId: "research",
    title: "Initial research",
    role: "researcher",
    dependsOn: [],
    idempotent: true,
    riskTier: "L0"
  }]
});

let failedAttempts = 0;
const result = await runMissionDag(missionId, {
  research: async () => {
    failedAttempts++;
    throw new Error("simulated read-only source timeout");
  },
  "research-alternative": async () => ({
    output: "Alternative source inspection completed.",
    evidence: { source: "synthetic-test", independentCheck: true }
  })
}, {
  enforceMemoryBudget: false,
  replan: async context => {
    assert.equal(context.failedNode.nodeId, "research");
    assert.match(context.error, /source timeout/);
    return [{
      nodeId: "research-alternative",
      title: "Use an alternative read-only source",
      role: "researcher",
      riskTier: "L0",
      idempotent: true,
      dependsOn: [],
      preconditions: ["alternative source reachable"],
      postconditions: ["alternative evidence captured"]
    }];
  },
  verifier: async mission => {
    const alternative = mission.dagNodes.find(node => node.nodeId === "research-alternative");
    return { ok: alternative?.status === "completed", checks: ["alternative_replanned_node_completed"] };
  }
});

assert.equal(failedAttempts, 1, "the failed source must not be blindly retried");
assert.equal(result.status, "completed");
assert.deepEqual(result.executed, ["research-alternative"]);
const completed = getMission(missionId);
assert.equal(completed.dagNodes.some(node => node.nodeId === "research"), false);
assert.equal(completed.dagNodes.find(node => node.nodeId === "research-alternative")?.status, "completed");
assert.equal(completed.evidence.latestReplan.failedNodeId, "research");
assert.equal(completed.evidence.latestReplan.inserted, 1);

console.log("PASS: failed idempotent read-only work re-plans the remaining DAG and preserves auditable evidence");

closeMemoryDb();
await fs.rm(dataDir, { recursive: true, force: true }).catch(() => {});

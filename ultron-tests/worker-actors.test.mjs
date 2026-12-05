import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), "ultron-worker-actors-"));
process.env.ULTRON_DATA_DIR = dataDir;

const { ensureStore } = await import("../ultron-core/ultron-memory/store.mjs");
const { createMission, getMission, runMissionDag } = await import("../ultron-core/ultron-missions/mission-supervisor.mjs");
await ensureStore();

const missionId = "worker-actors-" + Date.now();
createMission({
  missionId,
  objective: "Run two independent safe analysis tasks concurrently",
  taskType: "read_only_inspection",
  workspace: "sample-project",
  mode: "read_only",
  riskTier: "L0",
  budgets: { maxRuntimeSeconds: 60, maxRetries: 1, minFreeRamMB: 1100, maxSubagents: 2 },
  nodes: [
    { nodeId: "research-a", title: "Research A", role: "researcher", dependsOn: [], idempotent: true, riskTier: "L0" },
    { nodeId: "research-b", title: "Research B", role: "planner", dependsOn: [], idempotent: true, riskTier: "L0" }
  ]
});

let inFlight = 0;
let maxInFlight = 0;
const run = async () => {
  inFlight++;
  maxInFlight = Math.max(maxInFlight, inFlight);
  await new Promise(resolve => setTimeout(resolve, 80));
  inFlight--;
  return { ok: true, output: "read-only result" };
};
const result = await runMissionDag(missionId, {
  "research-a": run,
  "research-b": run
}, {
  enforceMemoryBudget: false,
  parallelWorkers: true,
  budgets: { maxSubagents: 2 },
  verifier: async () => ({ ok: true, checks: ["worker-results-collected"] })
});

assert.equal(result.status, "completed");
assert.equal(maxInFlight, 2, "independent idempotent analysis nodes should execute concurrently");
assert.deepEqual(new Set(result.executed), new Set(["research-a", "research-b"]));
assert.ok(getMission(missionId).dagNodes.every(node => node.status === "completed"));
console.log("PASS: bounded async worker actors execute independent safe DAG nodes concurrently");

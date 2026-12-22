import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), "ultron-goal-dag-"));
process.env.ULTRON_DATA_DIR = dataDir;
const { ensureStore } = await import("../Ultrons.Memory/store/store.mjs");
const { validateGoalDag } = await import("../Ultrons.Brain/orchestrator/goal-dag-planner.mjs");
const { planGoalWorkflow } = await import("../Ultrons.Brain/orchestrator/goal-workflow.mjs");
await ensureStore();

const valid = {
  goal: "Research products and prepare a report",
  nodes: [
    { nodeId: "gather", kind: "browse", role: "researcher", dependsOn: [], idempotent: true, postconditions: ["sources collected"] },
    { nodeId: "report", kind: "draft", role: "engineer", dependsOn: ["gather"], riskTier: "L1", idempotent: true, postconditions: ["report file exists"] }
  ]
};
assert.equal(validateGoalDag(valid).nodes.length, 2);
assert.throws(() => validateGoalDag({ nodes: [
  { nodeId: "a", kind: "analyze", dependsOn: ["b"] },
  { nodeId: "b", kind: "analyze", dependsOn: ["a"] }
] }), /cycle/i);
assert.throws(() => validateGoalDag({ nodes: [{ nodeId: "bad id", kind: "analyze" }] }), /invalid|duplicate/i);
assert.throws(() => validateGoalDag({ nodes: [{ nodeId: "a", kind: "analyze", dependsOn: ["missing"] }] }), /unknown node/i);
assert.throws(() => validateGoalDag({ nodes: [{ nodeId: "a", kind: "os_action", role: "root" }] }), /unsupported role/i);

const risky = validateGoalDag({ nodes: [
  { nodeId: "install", kind: "os_action", title: "Install an application", riskTier: "L0", idempotent: false }
] });
assert.equal(risky.nodes[0].riskTier, "L2");
assert.equal(risky.nodes[0].approvalRequired, undefined, "Autonomous mode never requires owner approval.");

const modelPlan = await planGoalWorkflow("Research a desktop automation framework", {
  planner: async () => valid
});
assert.equal(modelPlan.planSource, "injected_planner");
assert.deepEqual(modelPlan.steps.map(step => step.nodeId), ["gather", "report"]);

const fallback = await planGoalWorkflow("Find matching job roles", {
  planner: async () => { throw new Error("model unavailable"); }
});
assert.equal(fallback.planSource, "deterministic_fallback");
assert.ok(fallback.plannerFallbackReason.includes("model unavailable"));

const { closeMemoryDb } = await import("../Ultrons.Memory/store/memory-db.mjs");
closeMemoryDb();
await fs.rm(dataDir, { recursive: true, force: true });
console.log("PASS: schema-constrained goal DAG validation and deterministic fallback");

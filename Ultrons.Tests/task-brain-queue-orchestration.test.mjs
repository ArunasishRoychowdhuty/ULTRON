import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "ultron-task-dag-"));
process.env.ULTRON_DATA_DIR = tmpDir;

const { ensureStore } = await import("../Ultrons.Memory/store/store.mjs");
const { closeMemoryDb } = await import("../Ultrons.Memory/store/memory-db.mjs");
const { enqueueBrainGeneration, getBrainRuntimeStatus } = await import("../Ultrons.Brain/runtime/brain-queue.mjs");
const { createMission, runMissionDag, cancelMission } = await import("../Ultrons.Execution/missions/mission-supervisor.mjs");

await ensureStore();

test("Single-Brain queue enforces concurrency=1 and interactive priority preemption", async () => {
  const order = [];
  let maxActive = 0;

  let releaseFirst;
  const firstBlocked = new Promise(r => { releaseFirst = r; });

  const p1 = enqueueBrainGeneration(async () => {
    const snap = getBrainRuntimeStatus();
    maxActive = Math.max(maxActive, snap.activeCount);
    order.push("first");
    await firstBlocked;
  }, { agent: "ULTRON", priority: "normal" });

  await new Promise(r => setTimeout(r, 20));
  const pBg = enqueueBrainGeneration(async () => {
    const snap = getBrainRuntimeStatus();
    maxActive = Math.max(maxActive, snap.activeCount);
    order.push("background");
  }, { agent: "MAYA", priority: "background" });

  const pHigh = enqueueBrainGeneration(async () => {
    const snap = getBrainRuntimeStatus();
    maxActive = Math.max(maxActive, snap.activeCount);
    order.push("interactive");
  }, { agent: "FRIDAY", priority: "interactive" });

  releaseFirst();
  await Promise.all([p1, pBg, pHigh]);
  assert.equal(maxActive, 1);
  assert.deepEqual(order, ["first", "interactive", "background"]);
});

test("Task DAG runs independent deterministic non-LLM nodes concurrently while obeying parent dependencies", async () => {
  const events = [];
  let overlapCount = 0;
  let active = 0;

  createMission({
    missionId: "m-dag-par-1",
    objective: "Parallel fan-out and converge",
    nodes: [
      { nodeId: "root", title: "Root", role: "planner", dependsOn: [], deterministic: true, nonLlm: true, idempotent: true },
      { nodeId: "branch_a", title: "Branch A", role: "system", dependsOn: ["root"], deterministic: true, nonLlm: true, idempotent: true },
      { nodeId: "branch_b", title: "Branch B", role: "coding", dependsOn: ["root"], deterministic: true, nonLlm: true, idempotent: true },
      { nodeId: "join", title: "Join", role: "verifier", dependsOn: ["branch_a", "branch_b"], deterministic: true, nonLlm: true, idempotent: true }
    ]
  });

  const res = await runMissionDag("m-dag-par-1", {
    root: async () => { events.push("root"); return { output: "planned" }; },
    branch_a: async () => {
      active += 1;
      overlapCount = Math.max(overlapCount, active);
      await new Promise(r => setTimeout(r, 40));
      active -= 1;
      events.push("a");
      return { output: "a_ok" };
    },
    branch_b: async () => {
      active += 1;
      overlapCount = Math.max(overlapCount, active);
      await new Promise(r => setTimeout(r, 40));
      active -= 1;
      events.push("b");
      return { output: "b_ok" };
    },
    join: async (prior) => {
      assert.ok(prior.branch_a && prior.branch_b);
      events.push("join");
      return { output: "joined" };
    }
  }, { maxParallelDeterministic: 2, enforceMemoryBudget: false });

  assert.equal(res.status, "completed");
  assert.equal(events[0], "root");
  assert.equal(events[events.length - 1], "join");
  assert.equal(overlapCount, 2);
});

test("Active mission cancellation aborts downstream nodes cleanly", async () => {
  createMission({
    missionId: "m-dag-cancel-1",
    objective: "Cancellable workflow",
    nodes: [
      { nodeId: "step1", title: "Step 1", role: "planner", dependsOn: [], idempotent: true },
      { nodeId: "step2", title: "Step 2", role: "coding", dependsOn: ["step1"], idempotent: true }
    ]
  });

  let step2Ran = false;
  const res = await runMissionDag("m-dag-cancel-1", {
    step1: async () => {
      await cancelMission("m-dag-cancel-1", "Test cancellation");
      return { output: "done step1" };
    },
    step2: async () => {
      step2Ran = true;
      return { output: "should not run" };
    }
  }, { enforceMemoryBudget: false });

  assert.equal(res.status, "cancelled");
  assert.equal(step2Ran, false);
});

test.after(async () => {
  closeMemoryDb();
  await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
});

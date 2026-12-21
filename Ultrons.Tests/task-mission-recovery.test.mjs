import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "ultron-task-recover-"));
process.env.ULTRON_DATA_DIR = tmpDir;

const { ensureStore } = await import("../Ultrons.Memory/store/store.mjs");
const { closeMemoryDb, getMemoryDb } = await import("../Ultrons.Memory/store/memory-db.mjs");
const {
  createMission,
  getMission,
  saveNodeCheckpoint,
  reconcileInterruptedMissionsOnStartup,
  reconcileMissionNode,
  runMissionDag
} = await import("../Ultrons.Execution/missions/mission-supervisor.mjs");

await ensureStore();

test("Interrupted mission reconciliation detects partial runs and resumes from saved checkpoint without re-running completed nodes", async () => {
  createMission({
    missionId: "m-rec-1",
    objective: "Recover interrupted multi-stage build",
    nodes: [
      { nodeId: "prep", title: "Prep", role: "planner", dependsOn: [], idempotent: true },
      { nodeId: "mutate", title: "Mutate", role: "coding", dependsOn: ["prep"], idempotent: false },
      { nodeId: "verify", title: "Verify", role: "verifier", dependsOn: ["mutate"], idempotent: true }
    ]
  });

  saveNodeCheckpoint("m-rec-1", "prep", "completed", { output: "prepared" });
  saveNodeCheckpoint("m-rec-1", "mutate", "running", { startedAt: new Date().toISOString() });
  getMemoryDb().prepare("UPDATE missions SET status = 'running' WHERE id = 'm-rec-1'").run();

  const reconciled = await reconcileInterruptedMissionsOnStartup();
  assert.ok(reconciled.some(r => r.missionId === "m-rec-1"));

  const beforeDecision = getMission("m-rec-1");
  assert.equal(beforeDecision.status, "reconciliation_required");

  // Reconcile with retry_node so mutate runs cleanly once resumed
  await reconcileMissionNode("m-rec-1", { nodeId: "mutate", decision: "retry_node", note: "Safe retry in sandbox" });

  const executedOrder = [];
  const resumed = await runMissionDag("m-rec-1", {
    prep: async () => { executedOrder.push("prep"); return { output: "should_skip" }; },
    mutate: async () => { executedOrder.push("mutate"); return { output: "applied" }; },
    verify: async () => { executedOrder.push("verify"); return { output: "verified" }; }
  }, { enforceMemoryBudget: false });

  assert.equal(resumed.status, "completed");
  assert.deepEqual(executedOrder, ["mutate", "verify"]);
  assert.ok(resumed.skipped.includes("prep"));
});

test("Failed idempotent mission node resumes cleanly on subsequent recovery pass", async () => {
  createMission({
    missionId: "m-rec-retry",
    objective: "Transient network/tool glitch recovery",
    nodes: [
      { nodeId: "step", title: "Step", role: "system", dependsOn: [], idempotent: true }
    ]
  });

  let attempts = 0;
  const firstPass = await runMissionDag("m-rec-retry", {
    step: async () => {
      attempts += 1;
      if (attempts === 1) throw new Error("Transient EAGAIN glitch");
      return { output: "recovered_ok" };
    }
  }, { enforceMemoryBudget: false });

  assert.equal(firstPass.status, "interrupted");

  const secondPass = await runMissionDag("m-rec-retry", {
    step: async () => {
      attempts += 1;
      return { output: "recovered_ok" };
    }
  }, { enforceMemoryBudget: false });

  assert.equal(secondPass.status, "completed");
  assert.equal(attempts, 2);
});

test.after(async () => {
  closeMemoryDb();
  await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
});

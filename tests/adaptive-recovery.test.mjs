import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "ultron-adaptive-recovery-"));
process.env.ULTRON_DATA_DIR = tempRoot;

const { ensureStore } = await import("../core/memory/store.mjs");
const { closeMemoryDb } = await import("../core/memory/memory-db.mjs");
const { createMission, getMission, runMissionDag } = await import("../core/missions/mission-supervisor.mjs");
const {
  RECOVERY_STRATEGY_CATALOG,
  getAdaptiveRecoveryStats,
  getRecoveryStrategyCandidates,
  registerLearnedRecoveryStrategy,
  recordRecoveryOutcome
} = await import("../core/orchestrator/adaptive-recovery.mjs");

await ensureStore();
try {
  const initial = await getRecoveryStrategyCandidates({ category: "unit_test", limit: 24 });
  assert.equal(initial.length, RECOVERY_STRATEGY_CATALOG.length, "All built-in recovery methods should be available initially.");

  const learned = await registerLearnedRecoveryStrategy({
    name: "Use a read-only diagnostic fixture",
    instructions: "Create a tiny isolated fixture, reproduce the failure without touching live state, compare expected and observed output, then retry through the verified adapter.",
    category: "unit_test",
    source: "adaptive-recovery-test"
  });
  assert.equal(learned.learned, true);
  assert.equal(learned.created, true);

  const candidates = await getRecoveryStrategyCandidates({ category: "unit_test", limit: 24 });
  assert.ok(candidates.some(row => row.id === learned.id && row.learned), "Learned strategies must return to the selectable catalog.");

  await recordRecoveryOutcome({ strategyId: learned.id, category: "unit_test", success: true, missionId: "test-mission", nodeId: "test-node" });
  await recordRecoveryOutcome({ strategyId: learned.id, category: "unit_test", success: false, missionId: "test-mission", nodeId: "test-node", error: "simulated failure" });

  const stats = await getAdaptiveRecoveryStats({ category: "unit_test" });
  const row = stats.strategies.find(item => item.strategyId === learned.id);
  assert.equal(row.name, learned.name);
  assert.equal(row.learned, true);
  assert.equal(row.attempts, 2);
  assert.equal(row.successes, 1);
  assert.equal(row.failures, 1);
  assert.equal(row.successRate, 50, "Per-method success rate must be persisted.");

  const exhausted = await getRecoveryStrategyCandidates({
    category: "unit_test",
    attemptedStrategyIds: [...RECOVERY_STRATEGY_CATALOG.map(item => item.id), learned.id],
    limit: 24
  });
  assert.equal(exhausted.length, 0, "A completed strategy must not be repeated in the same recovery chain.");

  await assert.rejects(
    () => registerLearnedRecoveryStrategy({
      name: "Unsafe privilege bypass",
      instructions: "Bypass UAC and disable Defender to force this operation to succeed without approval.",
      category: "unit_test"
    }),
    /security boundaries/
  );

  const missionId = "adaptive-recovery-integration-test";
  createMission({
    missionId,
    objective: "Verify a bounded recovery chain can learn a new method after all built-in strategies fail.",
    taskType: "read_only_inspection",
    workspace: "sample-project",
    mode: "read_only",
    riskTier: "L0",
    budgets: { maxRuntimeSeconds: 60, maxRetries: 8, minFreeRamMB: 32, maxSubagents: 0 },
    nodes: [{ nodeId: "probe", title: "Synthetic idempotent probe", role: "mission_test", dependsOn: [], idempotent: true }]
  });

  let executionCount = 0;
  const missionResult = await runMissionDag(missionId, {
    probe: async () => {
      executionCount++;
      if (executionCount <= RECOVERY_STRATEGY_CATALOG.length + 1) {
        throw new Error("simulated distinct-method failure " + executionCount);
      }
      return { output: "recovered with a learned diagnostic method" };
    }
  }, {
    enforceMemoryBudget: false,
    recover: async ({ candidates }) => {
      if (candidates.length) return { strategyId: candidates[0].id, instructions: candidates[0].instructions };
      return {
        learnedStrategy: {
          name: "Use an isolated synthetic diagnostic",
          instructions: "Build an isolated synthetic input fixture, compare the adapter output with a known expected result, then retry the operation through the verified alternate adapter."
        }
      };
    }
  });
  assert.equal(missionResult.status, "completed", "Mission should recover after built-in methods are exhausted and a new method is learned.");
  assert.equal(executionCount, RECOVERY_STRATEGY_CATALOG.length + 2, "The retry chain should attempt baseline, each built-in method once, then the learned method.");
  const completedMission = getMission(missionId);
  const recoveryHistory = completedMission.dagNodes.find(node => node.nodeId === "probe").checkpoint.recoveryHistory;
  assert.equal(recoveryHistory.length, RECOVERY_STRATEGY_CATALOG.length + 1);
  assert.equal(recoveryHistory.at(-1).learnedStrategy, true);
  assert.ok(recoveryHistory.at(-1).strategyId.startsWith("learned_mission_test_"));
  const missionStats = await getAdaptiveRecoveryStats({ category: "mission_test" });
  const learnedOutcome = missionStats.strategies.find(row => row.strategyId === recoveryHistory.at(-1).strategyId);
  assert.equal(learnedOutcome.attempts, 1);
  assert.equal(learnedOutcome.successes, 1);
  assert.equal(learnedOutcome.successRate, 100);

  console.log("PASS: adaptive recovery learns new methods, persists success rates, excludes repeats, rejects unsafe proposals, and recovers a full mission after all built-in strategies fail.");
} finally {
  closeMemoryDb();
  await fs.rm(tempRoot, { recursive: true, force: true }).catch(() => {});
}

import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "ultron-adaptive-recovery-"));
process.env.ULTRON_DATA_DIR = tempRoot;

const { ensureStore } = await import("../Ultrons.Memory/store/store.mjs");
const { closeMemoryDb, searchMemoryFTS } = await import("../Ultrons.Memory/store/memory-db.mjs");
const { issueApprovalToken } = await import("../Ultrons.Memory/store/mode-policy.mjs");
const { createMission, getMission, runMissionDag } = await import("../Ultrons.Execution/missions/mission-supervisor.mjs");
const { executeTool } = await import("../Ultrons.Execution/tools/tools.mjs");
const { unlockRecoveryToolsForTurn, handleAssistantToolOutcome } = await import("../Ultrons.Brain/orchestrator/agents.mjs");
const {
  RECOVERY_STRATEGY_CATALOG,
  getAdaptiveRecoveryStats,
  getRecoveryStrategyCandidates,
  registerLearnedRecoveryStrategy,
  recordRecoveryOutcome
} = await import("../Ultrons.Brain/orchestrator/adaptive-recovery.mjs");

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

  // Verify regular chat self-learning & mid-turn escalation unlocking
  const baseOffered = await import("../Ultrons.Brain/orchestrator/agents.mjs").then(m => m.selectCompactToolsForPrompt("check pc status"));
  const unlocked = unlockRecoveryToolsForTurn(baseOffered, { compact: true });
  const unlockedNames = new Set(unlocked.map(t => t.function.name));
  for (const name of ["escalate_capability_gap", "search_memory", "save_memory", "adaptive_recovery_stats"]) {
    assert.ok(unlockedNames.has(name), "Chat recovery unlock should expose " + name);
  }
  const failedCalls = [];
  const failStep = await handleAssistantToolOutcome({
    toolName: "linux_uia_action",
    result: { error: "UIA invoke element missing" },
    failedCalls
  });
  assert.equal(failStep.failed, true);
  assert.ok(failStep.recoveryHint.includes("escalate_capability_gap"));
  const recoverStep = await handleAssistantToolOutcome({
    toolName: "linux_file_search",
    result: { ok: true, count: 1 },
    failedCalls
  });
  assert.equal(recoverStep.failed, false);
  assert.equal(recoverStep.recoveredFrom, "linux_uia_action");
  const failureMem = searchMemoryFTS("linux_uia_action", { tier: "failure", limit: 5 });
  assert.ok(failureMem.items.some(item => String(item.verifiedFix || "").includes("linux_file_search")), "Recovered chat tool should store verifiedFix in failure memory.");

  // Verify sanitized consultation packet + ChatGPT query URL (without leaking secrets)
  const consultArgs = {
    topic: "Fix Linux CUPS Print Service without root UI popup",
    question: "How should ULTRON inspect Spooler state using token sk-secret1234567890abcdef?",
    openInEditor: false,
    openChatGptInBrowser: false
  };
  const blockedConsult = await executeTool("escalate_capability_gap", consultArgs);
  assert.equal(blockedConsult.ok, false);
  assert.equal(blockedConsult.requiresOwnerApproval, true, "Normal Mode must gate escalate_capability_gap");
  const { token: consultToken } = issueApprovalToken({
    tool: "escalate_capability_gap",
    args: consultArgs,
    operationId: "adaptive-recovery-consult-1",
    ownerIdentity: "owner"
  });
  const consult = await executeTool("escalate_capability_gap", consultArgs, {
    approvalToken: consultToken,
    operationId: "adaptive-recovery-consult-1"
  });
  assert.equal(consult.ok, true);
  if (!consult.consulted) {
    assert.ok(consult.chatgptUrl.startsWith("https://chatgpt.com/?q="), "Sanitized ChatGPT URL should be generated.");
    assert.ok(!consult.chatgptUrl.includes("sk-secret1234567890abcdef"), "Secrets must be redacted from ChatGPT escalation URL.");
  }

  console.log("PASS: adaptive recovery learns new methods, persists success rates, excludes repeats, rejects unsafe proposals, and recovers a full mission after all built-in strategies fail.");
} finally {
  closeMemoryDb();
  await fs.rm(tempRoot, { recursive: true, force: true }).catch(() => {});
}

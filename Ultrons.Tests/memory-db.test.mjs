import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), "ultron-memdb-test-"));
process.env.ULTRON_DATA_DIR = tmpRoot;

const { ensureStore } = await import("../Ultrons.Memory/store/store.mjs");
const {
  addMemoryRecord,
  searchMemoryFTS,
  recordFailureMemory,
  recordEpisodicMemory,
  getMemoryStats,
  appendAuditEntry,
  verifyAuditChain,
  recordStrategyOutcome,
  getRankedStrategies,
  closeMemoryDb
} = await import("../Ultrons.Memory/store/memory-db.mjs");

try {
  await ensureStore();

  await addMemoryRecord({ text: "Owner prefers terse technical summaries.", category: "personal" });
  await addMemoryRecord({ text: "Windows native C++20 agent lives at Ultrons.Execution/engines/ultron-windows-native.", category: "semantic" });
  await addMemoryRecord({ text: "Stage all file patches to changes.json before disk apply.", category: "procedural", verifiedFix: "Use propose_file_change" });
  await recordEpisodicMemory({ summary: "Verified sample-project E2E inspection flow.", workspace: "sample-project" });
  await recordFailureMemory({
    action: "writeJson",
    error: "EPERM rename conflict on shared tmp file",
    rootCause: "Shared .tmp filename across concurrent writers",
    verifiedFix: "Use randomUUID tmp + per-file write queue"
  });

  const stats = getMemoryStats();
  assert.equal(stats.total, 5, "All 5 memory tiers should be stored");
  assert.equal(stats.byTier.personal, 1);
  assert.equal(stats.byTier.episodic, 1);
  assert.equal(stats.byTier.semantic, 1);
  assert.equal(stats.byTier.procedural, 1);
  assert.equal(stats.byTier.failure, 1);

  const searchRes = searchMemoryFTS("EPERM rename conflict", { tier: "failure" });
  assert.ok(searchRes.durationMs < 15, `FTS5 lookup should be sub-15ms (got ${searchRes.durationMs}ms)`);
  assert.equal(searchRes.items.length, 1);
  assert.equal(searchRes.items[0].outcome, "failure_trap");

  recordStrategyOutcome({ errorClass: "missing_element", strategyId: "uia_control", success: false, latencyMs: 120, lastError: "missing" });
  recordStrategyOutcome({ errorClass: "missing_element", strategyId: "keyboard_shortcut", success: true, latencyMs: 8 });
  const ranked = getRankedStrategies("missing_element");
  assert.equal(ranked[0].strategy_id, "keyboard_shortcut");

  appendAuditEntry({ trustTier: "L0", action: "observe_test", actor: "test" });
  appendAuditEntry({ trustTier: "L1", action: "stage_test", actor: "test" });
  for (let i = 0; i < 510; i++) {
    appendAuditEntry({ trustTier: "L0", action: "bulk_" + i, actor: "test" });
  }
  const chain = verifyAuditChain();
  assert.equal(chain.valid, true);
  assert.equal(chain.count, 512);
  assert.equal(chain.truncated, false);

  console.log(`PASS: 5-tier SQLite+FTS5 memory (${searchRes.durationMs}ms), failure taxonomy, strategy ranking, and audit chain.`);
} finally {
  closeMemoryDb();
  await fs.rm(tmpRoot, { recursive: true, force: true });
}

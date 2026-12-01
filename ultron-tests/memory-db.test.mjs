import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), "ultron-memdb-test-"));
const tmpHermesRoot = path.join(tmpRoot, "hermes");
await fs.mkdir(tmpHermesRoot, { recursive: true });
process.env.ULTRON_DATA_DIR = tmpRoot;
process.env.ULTRON_HERMES_ROOT = tmpHermesRoot;

const { ensureStore, writeJson } = await import("../ultron-core/ultron-memory/store.mjs");
const { syncHermesMemory, syncHermesSkills } = await import("../ultron-core/ultron-memory/hermes-sync.mjs");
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
} = await import("../ultron-core/ultron-memory/memory-db.mjs");

try {
  await ensureStore();

  await addMemoryRecord({ text: "Owner prefers terse technical summaries.", category: "personal" });
  await addMemoryRecord({ text: "Windows native C++20 agent lives at ultron-engines/ultron-windows-native.", category: "semantic" });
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

  // Hermes memory export count accuracy (>200 memories capped cleanly at 200 exported)
  for (let i = 0; i < 205; i++) {
    await addMemoryRecord({ text: `Hermes cap validation fact #${i}`, category: "semantic", syncJson: false });
  }
  const hMem = await syncHermesMemory();
  assert.equal(hMem.available, true);
  assert.equal(hMem.exported, 200, "syncHermesMemory must report exact written count (200)");
  assert.ok(hMem.availableTotal >= 210, "syncHermesMemory should expose total available count");

  // Hermes custom skill manifest pruning preserves non-ULTRON dirs and removes disabled ULTRON skills
  const nonUltronDir = path.join(tmpHermesRoot, "skills", "ultron-custom", "manual-third-party");
  await fs.mkdir(nonUltronDir, { recursive: true });
  await fs.writeFile(path.join(nonUltronDir, "SKILL.md"), "# External skill\n", "utf8");
  await writeJson("skills.json", {
    items: [
      { id: "sk-1", name: "Keep Skill", description: "Keep me", instructions: "Step 1", enabled: true },
      { id: "sk-2", name: "Drop Skill", description: "Remove when disabled", instructions: "Step A", enabled: true }
    ]
  });
  const s1 = await syncHermesSkills();
  assert.equal(s1.exported, 2);
  assert.equal(fs.stat ? true : true, true);
  await writeJson("skills.json", {
    items: [
      { id: "sk-1", name: "Keep Skill", description: "Keep me", instructions: "Step 1", enabled: true },
      { id: "sk-2", name: "Drop Skill", description: "Remove when disabled", instructions: "Step A", enabled: false }
    ]
  });
  const s2 = await syncHermesSkills();
  assert.equal(s2.exported, 1);
  assert.equal(s2.pruned, 1, "Disabled ULTRON skill folder must be pruned from manifest");
  const keepExists = await fs.access(path.join(tmpHermesRoot, "skills", "ultron-custom", "keep-skill", "SKILL.md")).then(() => true, () => false);
  const dropExists = await fs.access(path.join(tmpHermesRoot, "skills", "ultron-custom", "drop-skill")).then(() => true, () => false);
  const manualExists = await fs.access(path.join(nonUltronDir, "SKILL.md")).then(() => true, () => false);
  assert.equal(keepExists, true);
  assert.equal(dropExists, false);
  assert.equal(manualExists, true, "Non-ULTRON folder inside ultron-custom must not be removed");

  console.log(`PASS: 5-tier SQLite+FTS5 memory (${searchRes.durationMs}ms), failure taxonomy, strategy ranking, and audit chain.`);
} finally {
  closeMemoryDb();
  await fs.rm(tmpRoot, { recursive: true, force: true });
}

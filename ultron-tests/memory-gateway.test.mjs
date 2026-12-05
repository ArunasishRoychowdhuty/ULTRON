import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), "ultron-memory-gateway-"));
process.env.ULTRON_DATA_DIR = dataDir;
const { ensureStore } = await import("../ultron-core/ultron-memory/store.mjs");
const {
  writeMemory, readMemoryMetadata, recordFailureExperience, recordEpisodicExperience,
  searchMemory, upsertMemoryTriple, searchMemoryGraph, getMemoryGatewayStatus, removeMemory
} = await import("../ultron-core/ultron-memory/memory-gateway.mjs");

await ensureStore();
const record = await writeMemory({
  text: "Verified workflow: use the ULTRON test workspace for disposable mission fixtures.",
  category: "procedural",
  source: "memory-gateway-test",
  metadata: {
    confidence: 0.96,
    verificationState: "verified",
    sourceRef: "ultron-tests/memory-gateway.test.mjs",
    provenance: { testRun: true }
  }
});
try {
  assert.equal(readMemoryMetadata(record.id).verificationState, "verified");
  assert.equal(readMemoryMetadata(record.id).confidence, 0.96);
  const triple = upsertMemoryTriple({ subject: "ULTRON", predicate: "uses_memory", object: "SQLite FTS5", confidence: 0.98, verificationState: "verified", sourceMemoryId: record.id, sourceRef: "test-evidence" });
  assert.equal(triple.subject, "ULTRON");
  assert.equal(searchMemoryGraph({ entity: "ULTRON" }).length, 1);
  const found = searchMemory("disposable mission fixtures", { limit: 5 });
  assert.ok(found.items.some(item => item.id === record.id));
  assert.ok(found.relationships.some(item => item.source_memory_id === record.id));
  assert.equal(getMemoryGatewayStatus().graph, 1);
  const failed = await recordFailureExperience({ action: "test_action", error: "fixture failure", source: "test" });
  assert.equal(readMemoryMetadata(failed.id).verificationState, "observed");
  const recovered = await recordFailureExperience({ action: "test_action", error: "fixture failure", verifiedFix: "recovered with alternate path", source: "test" });
  assert.equal(readMemoryMetadata(recovered.id).verificationState, "verified");
  const episodic = await recordEpisodicExperience({ summary: "Verified test mission completed.", source: "test", outcome: "success_pattern" });
  assert.equal(readMemoryMetadata(episodic.id).verificationState, "verified");
} finally {
  await removeMemory(record.id);
  const { closeMemoryDb } = await import("../ultron-core/ultron-memory/memory-db.mjs");
  closeMemoryDb();
  await fs.rm(dataDir, { recursive: true, force: true });
}
console.log("PASS: unified memory gateway metadata and relationship graph");

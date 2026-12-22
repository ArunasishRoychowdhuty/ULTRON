import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), "ultron-memory-gateway-"));
process.env.ULTRON_DATA_DIR = dataDir;
const { ensureStore } = await import("../Ultrons.Memory/store/store.mjs");
const {
  writeMemory, readMemoryMetadata, recordFailureExperience, recordEpisodicExperience,
  searchMemory, retrieveMemoryContext, upsertMemoryTriple, searchMemoryGraph, getMemoryGatewayStatus, removeMemory,
  retainAgentMemory, retrieveAgentMemory
} = await import("../Ultrons.Memory/store/memory-gateway.mjs");
const { upsertMemoryEmbedding } = await import("../Ultrons.Memory/store/vector-memory.mjs");
const { addMemoryRecord, deleteMemoryRecord, getMemoryDb } = await import("../Ultrons.Memory/store/memory-db.mjs");

await ensureStore();
const record = await writeMemory({
  text: "Verified workflow: use the ULTRON test workspace for disposable mission fixtures.",
  category: "procedural",
  source: "memory-gateway-test",
  metadata: {
    confidence: 0.96,
    verificationState: "verified",
    sourceRef: "Ultrons.Tests/memory-gateway.test.mjs",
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

  // A relevant old memory must remain searchable even when it falls outside
  // the latest-recent candidate window.
  let archival = null;
  for (let i = 0; i < 430; i++) {
    const row = await addMemoryRecord({
      text: i === 0
        ? "Archival glacierblue workflow note: owner uses a local SQLite memory database."
        : `Recent unrelated memory record number ${i} about routine development notes.`,
      category: "semantic",
      source: "memory-recall-window-test"
    });
    if (i === 0) archival = row;
  }
  const oldRecall = searchMemory("glacierblue SQLite local database", { limit: 5 });
  assert.ok(oldRecall.items.some(item => item.id === archival.id), "FTS recall must find relevant old memories outside the recent window");
  const oldDenseRecall = await retrieveMemoryContext("glacierblue SQLite local database", { limit: 5, useDenseEmbeddings: true });
  assert.ok(oldDenseRecall.memories.some(item => item.id === archival.id), "TEMPR recall must union older FTS matches beyond the recent window");

  // Owner memory authored by one persona is available to all the others.
  await retainAgentMemory("MAYA", {
    tier: "personal",
    text: "Owner prefers local-first memory with data stored on the laptop.",
    metadata: { confidence: 0.95, verificationState: "observed" }
  });
  const fridayRecall = await retrieveAgentMemory("FRIDAY", "local-first memory laptop", { limit: 5 });
  assert.ok(fridayRecall.memories.some(item => item.text.includes("local-first memory")));
  assert.equal(fridayRecall.retrieval.memoryScope, "global");

  // A single memory can keep multiple named embedding models without overwriting.
  const vectorRecord = await addMemoryRecord({
    text: "Multi-model embedding lifecycle fixture",
    category: "semantic",
    source: "memory-vector-test"
  });
  const vectorA = Array.from({ length: 128 }, (_, index) => index === 2 ? 1 : 0);
  const vectorB = Array.from({ length: 64 }, (_, index) => index === 4 ? 1 : 0);
  await upsertMemoryEmbedding(vectorRecord.id, vectorRecord.text, { model: "test-embed-a", vector: vectorA });
  await upsertMemoryEmbedding(vectorRecord.id, vectorRecord.text, { model: "test-embed-b", vector: vectorB });
  const vectorRows = getMemoryDb().prepare("SELECT model FROM memory_embeddings WHERE memory_id = ? ORDER BY model").all(vectorRecord.id);
  assert.deepEqual(vectorRows.map(row => row.model), ["test-embed-a", "test-embed-b"]);
  await deleteMemoryRecord(vectorRecord.id);
  assert.equal(getMemoryDb().prepare("SELECT COUNT(*) AS c FROM memory_embeddings WHERE memory_id = ?").get(vectorRecord.id).c, 0, "Deleting a memory must delete its vectors");

} finally {
  await removeMemory(record.id);
  const { closeMemoryDb } = await import("../Ultrons.Memory/store/memory-db.mjs");
  closeMemoryDb();
  await fs.rm(dataDir, { recursive: true, force: true });
}
console.log("PASS: unified memory gateway metadata and relationship graph");

import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), "ultron-vector-migration-"));
process.env.ULTRON_DATA_DIR = dataDir;

const { ensureStore } = await import("../Ultrons.Memory/store/store.mjs");
const { addMemoryRecord, deleteMemoryRecord, getMemoryDb, closeMemoryDb } = await import("../Ultrons.Memory/store/memory-db.mjs");
const { upsertMemoryEmbedding } = await import("../Ultrons.Memory/store/vector-memory.mjs");

try {
  await ensureStore();
  const memory = await addMemoryRecord({
    text: "Legacy vector migration fixture",
    category: "semantic",
    source: "vector-migration-test"
  });
  const db = getMemoryDb();

  // Simulate the old one-vector-per-memory schema with an existing embedding.
  db.exec(`
    CREATE TABLE memory_embeddings (
      memory_id TEXT PRIMARY KEY,
      model TEXT NOT NULL,
      dims INTEGER NOT NULL,
      vector_json TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
  `);
  const legacyVector = [0.125, 0.25, 0.5];
  db.prepare(`
    INSERT INTO memory_embeddings (memory_id, model, dims, vector_json, updated_at)
    VALUES (?, ?, ?, ?, ?)
  `).run(memory.id, "legacy-embed-v1", legacyVector.length, JSON.stringify(legacyVector), new Date().toISOString());

  // First write must transparently migrate the old table and preserve its row.
  const added = await upsertMemoryEmbedding(memory.id, memory.text, {
    model: "new-embed-v2",
    vector: [0.75, 0.5, 0.25]
  });
  assert.equal(added.ok, true);

  const primaryKey = db.prepare("PRAGMA table_info(memory_embeddings)").all()
    .filter(column => Number(column.pk) > 0)
    .sort((a, b) => Number(a.pk) - Number(b.pk))
    .map(column => column.name);
  assert.deepEqual(primaryKey, ["memory_id", "model"]);

  const vectors = db.prepare(
    "SELECT model, vector_json FROM memory_embeddings WHERE memory_id = ? ORDER BY model"
  ).all(memory.id);
  assert.deepEqual(vectors.map(row => row.model), ["legacy-embed-v1", "new-embed-v2"]);
  assert.deepEqual(JSON.parse(vectors[0].vector_json), legacyVector);

  // Updating the memory content invalidates stale vectors for every model.
  db.prepare("UPDATE memories SET text = ? WHERE id = ?").run("Updated migration fixture content", memory.id);
  assert.equal(db.prepare("SELECT COUNT(*) AS c FROM memory_embeddings WHERE memory_id = ?").get(memory.id).c, 0);

  await upsertMemoryEmbedding(memory.id, "Updated migration fixture content", {
    model: "new-embed-v2",
    vector: [0.1, 0.2, 0.3]
  });
  await deleteMemoryRecord(memory.id);
  assert.equal(db.prepare("SELECT COUNT(*) AS c FROM memory_embeddings WHERE memory_id = ?").get(memory.id).c, 0);

  console.log("PASS: legacy vector schema migrates transactionally; multiple models coexist; content updates and deletes remove stale vectors.");
} finally {
  closeMemoryDb();
  await fs.rm(dataDir, { recursive: true, force: true });
}

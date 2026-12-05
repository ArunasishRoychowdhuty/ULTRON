import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), "ultron-memory-migration-"));
process.env.ULTRON_DATA_DIR = dataDir;

const { ensureStore, writeJson } = await import("../ultron-core/ultron-memory/store.mjs");
const {
  bootstrapMemoryDbFromJson,
  getMemoryStats,
  listMemories,
  syncMemoryJsonSnapshot,
  closeMemoryDb
} = await import("../ultron-core/ultron-memory/memory-db.mjs");

try {
  await ensureStore();
  const legacy = {
    items: [
      {
        id: "legacy-stable-id-1",
        text: "Legacy memory with a stable identifier.",
        category: "personal",
        createdAt: "2026-11-30T10:00:00.000Z"
      },
      {
        text: "Legacy memory without an identifier should not duplicate on each boot.",
        category: "project",
        rootCause: "",
        verifiedFix: "Use deterministic import identity",
        tags: ["migration", "legacy"],
        source: "legacy-json",
        createdAt: "2026-11-30T11:00:00.000Z"
      }
    ]
  };
  await writeJson("memory.json", legacy);
  const originalBytes = await fs.readFile(path.join(dataDir, "memory.json"), "utf8");

  const firstImport = await bootstrapMemoryDbFromJson();
  assert.equal(firstImport.length, 2);
  const noIdRecord = firstImport.find(item => item.text.includes("without an identifier"));
  assert.ok(noIdRecord?.id.startsWith("legacy-"));
  const backupPath = path.join(dataDir, "memory.json.pre-sqlite-backup");
  const backupBytes = await fs.readFile(backupPath, "utf8");
  assert.equal(backupBytes, originalBytes);

  const secondImport = await bootstrapMemoryDbFromJson();
  assert.equal(secondImport.length, 2, "repeated startup must not duplicate id-less legacy rows");
  assert.equal(
    secondImport.find(item => item.text.includes("without an identifier")).id,
    noIdRecord.id,
    "deterministic legacy identity must remain stable"
  );

  await syncMemoryJsonSnapshot();
  const currentSnapshot = await fs.readFile(path.join(dataDir, "memory.json"), "utf8");
  const retainedBackup = await fs.readFile(backupPath, "utf8");
  assert.equal(retainedBackup, originalBytes, "the first backup must remain immutable");
  assert.notEqual(currentSnapshot, originalBytes, "SQLite snapshot may be refreshed after backup");
  const snapshotJson = JSON.parse(currentSnapshot);
  assert.equal(snapshotJson.items.length, 2);
  assert.ok(snapshotJson.items.every(item => item.id));

  const stats = getMemoryStats();
  assert.equal(stats.total, 2);
  console.log("PASS: legacy memory migration is idempotent and preserves a verified immutable JSON backup.");
} finally {
  closeMemoryDb();
  await fs.rm(dataDir, { recursive: true, force: true });
}

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "ultron-task-mem-"));
process.env.ULTRON_DATA_DIR = tmpDir;

const { ensureStore } = await import("../Ultrons.Memory/store/store.mjs");
const { closeMemoryDb } = await import("../Ultrons.Memory/store/memory-db.mjs");
const {
  retainMemory,
  retainAgentMemory,
  retrieveAgentMemory,
  reflectMemories,
  recordMemoryFeedback,
  searchMemoryGraph
} = await import("../Ultrons.Memory/store/memory-gateway.mjs");

await ensureStore();

test("Autonomous memory allows saving credentials/tokens when requested while retaining provenance across scopes", async () => {
  const samples = [
    "my api key is sk-proj-1234567890abcdefghijklmnop",
    "-----BEGIN OPENSSH PRIVATE KEY-----\nabcdef\n-----END OPENSSH PRIVATE KEY-----",
    "Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjMifQ.signaturevalue123"
  ];
  for (const s of samples) {
    const rec = await retainAgentMemory("ULTRON", { tier: "semantic", text: s });
    assert.ok(rec.id);
    assert.equal(rec.text, s);
  }
});

test("Unverified model output cannot promote directly to verified memory without evidence", async () => {
  const rec = await retainMemory({
    tier: "semantic",
    category: "semantic",
    text: "Unchecked claim about host dependency version 99.0",
    source: "assistant_guess",
    verified: false,
    metadata: { confidence: 0.9, verificationState: "verified" }
  });
  assert.notEqual(rec.metadata.verificationState, "verified");
});

test("Contradiction resolution, entity reflection, feedback updates, and shared persona recall all work together", async () => {
  const mOld = await retainAgentMemory("FRIDAY", {
    tier: "semantic",
    text: "sample-project prefers jest for tests",
    verified: true,
    triples: [{ subject: "sample-project", predicate: "test_runner", object: "jest", confidence: 0.7 }],
    metadata: { confidence: 0.7, verificationState: "verified", entityKey: "sample-project", provenance: { verified: true } }
  });
  const mNew = await retainAgentMemory("FRIDAY", {
    tier: "semantic",
    text: "sample-project uses node:test for fast isolated tests",
    verified: true,
    triples: [{ subject: "sample-project", predicate: "test_runner", object: "node:test", confidence: 0.95 }],
    metadata: { confidence: 0.95, verificationState: "verified", entityKey: "sample-project", provenance: { verified: true } }
  });

  const graph = searchMemoryGraph({ entity: "sample-project", predicate: "test_runner" });
  assert.equal(graph.length, 1);
  assert.equal(graph[0].object, "node:test");

  const ref = await reflectMemories({ entity: "sample-project" });
  assert.ok(ref.ok && Array.isArray(ref.summariesUpdated) && ref.summariesUpdated.length >= 1);

  const mBad = await retainAgentMemory("FRIDAY", {
    tier: "semantic",
    text: "Outdated build flag --legacy-peer",
    verified: true,
    metadata: { confidence: 0.7, verificationState: "observed", entityKey: "build flags", provenance: { verified: true } }
  });
  const fb1 = await recordMemoryFeedback(mBad.id, { signal: "wrong", note: "Lower confidence first" });
  assert.equal(fb1.ok, true);
  assert.ok(fb1.confidence < 0.7);
  const fb2 = await recordMemoryFeedback(mBad.id, { signal: "wrong", reject: true, note: "Confirm rejection" });
  assert.equal(fb2.verificationState, "rejected");

  const fridayRes = await retrieveAgentMemory("FRIDAY", "node:test");
  assert.ok(fridayRes.memories.some(x => x.id === mNew.id));

  const mayaRes = await retrieveAgentMemory("MAYA", "node:test");
  assert.equal(mayaRes.memories.some(x => x.id === mNew.id), true, "MAYA must recall the owner-shared FRIDAY memory");
});

test.after(async () => {
  closeMemoryDb();
  await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
});

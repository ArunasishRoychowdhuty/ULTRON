import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "ultron-task-actor-mem-"));
process.env.ULTRON_DATA_DIR = tmpDir;

const { ensureStore } = await import("../Ultrons.Memory/store/store.mjs");
const { closeMemoryDb, verifyAuditChain, listAuditEntries } = await import("../Ultrons.Memory/store/memory-db.mjs");
const {
  retainAgentMemory,
  retrieveAgentMemory,
  authorizeMemoryHandoff
} = await import("../Ultrons.Memory/store/memory-gateway.mjs");
const {
  withDesktopInputLock,
  getDesktopActorStatus
} = await import("../Ultrons.Execution/desktop/native-client.mjs");
const {
  TARGET_RAM_GB,
  get12GBRamProfile,
  get8GBRamProfile
} = await import("../Ultrons.Brain/local-llm/index.mjs");
const { DEFAULT_EMBED_MODEL } = await import("../Ultrons.Memory/store/vector-memory.mjs");

await ensureStore();

test("12 GB RAM target profile calibrates headroom cleanly and keeps auxiliary embed model disabled by default", () => {
  const p12 = get12GBRamProfile();
  const p8Compat = get8GBRamProfile();
  assert.equal(TARGET_RAM_GB, 12);
  assert.equal(p12.targetRamGB, 12);
  assert.equal(p12.minFreeRamMB, 1100);
  assert.equal(p12.loadMode, "mmap");
  assert.equal(p12.maxModelSizeMB, p8Compat.maxModelSizeMB);
  assert.ok(p12.maxModelSizeMB >= 1200 && p12.maxModelSizeMB <= 4800);
  if (!process.env.ULTRON_EMBED_MODEL) {
    assert.equal(DEFAULT_EMBED_MODEL, "");
  }
});

test("Cross-scope private agent memory denies unauthorized reads and allows only verified SQLite handoffs", async () => {
  await retainAgentMemory("PRERONA", {
    tier: "personal",
    text: "Private owner reminder for calendar sync at 18:00.",
    verified: true,
    metadata: { confidence: 0.9, verificationState: "observed", provenance: { verified: true } }
  });

  // Unauthorized cross-scope attempt without handoff must fail closed
  await assert.rejects(
    () => retrieveAgentMemory("FRIDAY", "calendar sync", { targetAgent: "PRERONA" }),
    /explicit authorized handoff/i
  );

  // Forged / non-existent handoffId must be rejected cleanly
  await assert.rejects(
    () => retrieveAgentMemory("FRIDAY", "calendar sync", {
      targetAgent: "PRERONA",
      authorizedHandoff: { handoffId: "forged-handoff-999" }
    }),
    /no verified handoff authorization/i
  );

  // Explicit authorized handoff created through Memory Gateway unlocks scoped recall and audits it
  const grant = authorizeMemoryHandoff({
    fromAgent: "PRERONA",
    toAgent: "FRIDAY",
    missionId: "m-handoff-verify-1",
    reason: "FRIDAY needs PRERONA reminder context to run script"
  });
  assert.equal(grant.authorized, true);
  assert.ok(grant.handoffId);

  const authorizedRead = await retrieveAgentMemory("FRIDAY", "calendar sync", {
    targetAgent: "PRERONA",
    authorizedHandoff: grant
  });
  assert.ok(authorizedRead.memories.some(m => m.text.includes("calendar sync")));

  const auditLogs = listAuditEntries({ actionPrefix: "memory_handoff_", limit: 10 });
  assert.ok(auditLogs.some(e => e.action === "memory_handoff_denied"));
  assert.ok(auditLogs.some(e => e.action === "memory_handoff_authorized"));
  assert.equal(verifyAuditChain().valid, true);
});

test("Single foreground Desktop Actor lock serializes input access and exposes live lock owner status", async () => {
  const initial = getDesktopActorStatus();
  assert.equal(initial.serializedSingleActor, true);
  assert.equal(initial.busy, false);
  assert.equal(initial.actor, "idle");

  let releaseFirst;
  const gate = new Promise(r => { releaseFirst = r; });

  const first = withDesktopInputLock("JARVIS:linux_uia_action", async () => {
    const active = getDesktopActorStatus();
    assert.equal(active.busy, true);
    assert.equal(active.actor, "JARVIS:linux_uia_action");
    assert.equal(active.pid, process.pid);

    await assert.rejects(
      () => withDesktopInputLock("FRIDAY:linux_type_text", async () => {}, 220),
      /Timed out waiting for ULTRON desktop input lock/i
    );
    await gate;
    return "first_done";
  }, 3000);

  releaseFirst();
  const out = await first;
  assert.equal(out, "first_done");
  assert.equal(getDesktopActorStatus().busy, false);
  assert.equal(getDesktopActorStatus().actor, "idle");
});

test.after(async () => {
  closeMemoryDb();
  await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
});

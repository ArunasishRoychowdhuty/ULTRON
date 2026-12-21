import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "ultron-task-sec-"));
process.env.ULTRON_DATA_DIR = tmpDir;

const { ensureStore } = await import("../Ultrons.Memory/store/store.mjs");
const { closeMemoryDb, getMemoryDb, appendAuditEntry, verifyAuditChain, recordTaskTrace, listTaskTraces } = await import("../Ultrons.Memory/store/memory-db.mjs");

await ensureStore();

test("Audit hash chain detects tampering accurately after SQLite row alteration", () => {
  appendAuditEntry({ trustTier: "L0", action: "boot_init", actor: "ultron", detail: { step: 1 } });
  appendAuditEntry({ trustTier: "L1", action: "task_exec", actor: "friday", detail: { step: 2 } });

  const clean = verifyAuditChain();
  assert.equal(clean.valid, true);
  assert.ok(clean.count >= 2);

  // Simulate post-hoc database row tampering
  const db = getMemoryDb();
  db.prepare("UPDATE audit_trail SET detail_json = '{\"step\":999,\"tampered\":true}' WHERE action = 'task_exec'").run();

  const tampered = verifyAuditChain();
  assert.equal(tampered.valid, false);
});

test("Task trace telemetry redacts tokens, API keys, and credentials automatically", () => {
  const saved = recordTaskTrace({
    missionId: "m-sec-1",
    agentId: "MAYA",
    taskId: "t-sec-1",
    riskLevel: "L1",
    inputSummary: "Fetch with sk-ant-api03-abcdef1234567890abcdef1234567890",
    outputSummary: "Authorization: Bearer my_private_secret_token_abc123",
    verification: { ok: true, token: "sk-proj-secret1234567890abcdef123456" }
  });
  assert.equal(saved.inputSummary.includes("sk-ant-api03"), false);
  assert.equal(saved.outputSummary.includes("my_private_secret_token"), false);
  assert.equal(JSON.stringify(saved.verification).includes("sk-proj-secret"), false);

  const fetched = listTaskTraces({ missionId: "m-sec-1" });
  assert.equal(fetched.length, 1);
});

test.after(async () => {
  closeMemoryDb();
  await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
});

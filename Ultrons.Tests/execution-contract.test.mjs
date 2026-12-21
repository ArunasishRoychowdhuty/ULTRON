import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
const tempDataDir = await fs.mkdtemp(path.join(os.tmpdir(), "ultron-contract-test-"));
process.env.ULTRON_DATA_DIR = tempDataDir;
const { executeWithContract, classifyToolIdempotency } = await import("../Ultrons.Execution/tools/execution-contract.mjs");
const { listPersonaActivity, closeMemoryDb } = await import("../Ultrons.Memory/store/memory-db.mjs");

assert.equal(classifyToolIdempotency("linux_windows"), "idempotent");
assert.equal(classifyToolIdempotency("linux_mouse"), "unknown");

const result = await executeWithContract({
  toolName: "test_write_file",
  args: { path: "fixture.txt" },
  idempotency: "non_idempotent",
  precondition: async () => ({ ok: true, detail: "workspace validated" }),
  execute: async () => ({ ok: true, path: "fixture.txt" }),
  postcondition: async () => ({ ok: true, detail: "file hash verified" }),
  evidence: async () => ({ type: "sha256", value: "test-hash" })
});
assert.equal(result.execution.idempotency, "non_idempotent");
assert.equal(result.execution.postconditionVerified, true);
assert.equal(result.execution.evidenceStatus, "captured");

const unverified = await executeWithContract({
  toolName: "test_unverified_action",
  args: {},
  idempotency: "non_idempotent",
  execute: async () => ({ ok: true, message: "adapter returned success" })
});
assert.equal(unverified.execution.verificationStatus, "unverified");
assert.equal(unverified.execution.claimableSuccess, false);
assert.equal(unverified.execution.postconditionVerified, false);
assert.ok(unverified.execution.warnings.length > 0);
assert.ok(result.execution.traceId);

const arrayResult = await executeWithContract({ toolName: "list_workspace_files", execute: async () => [{ path: "README.md" }] });
assert.ok(Array.isArray(arrayResult), "execution metadata must preserve legacy array result shape");
assert.equal(arrayResult.execution.toolName, "list_workspace_files");

await assert.rejects(() => executeWithContract({
  toolName: "blocked_tool",
  precondition: async () => ({ ok: false, reason: "target window changed" }),
  execute: async () => ({ ok: true })
}), /precondition failed/i);

const controller = new AbortController();
await assert.rejects(() => executeWithContract({
  toolName: "potentially_destructive_action",
  signal: controller.signal,
  execute: async () => { controller.abort(new Error("cancelled by test")); return { ok: true }; }
}), /cancelled after dispatch/i);
const personaMissionId = "persona-tool-activity-test";
await executeWithContract({
  toolName: "friday_code_review",
  args: { files: ["src/index.mjs"] },
  personaId: "FRIDAY",
  missionId: personaMissionId,
  idempotency: "idempotent",
  execute: async () => ({ ok: true, summary: "Reviewed one source file" }),
  postcondition: async () => ({ ok: true, verified: "review result exists" })
});
const personaEvents = listPersonaActivity({ personaId: "FRIDAY", missionId: personaMissionId, limit: 10 });
assert.ok(personaEvents.some(item => item.activityType === "tool_started" && item.toolName === "friday_code_review"));
assert.ok(personaEvents.some(item => item.activityType === "tool_finished" && item.status === "verified" && item.outputSummary.includes("Reviewed one source file")));
await closeMemoryDb();
await fs.rm(tempDataDir, { recursive: true, force: true });
console.log("PASS: tool pre/postcondition, evidence, persona-attributed activity ledger and cancellation contract");

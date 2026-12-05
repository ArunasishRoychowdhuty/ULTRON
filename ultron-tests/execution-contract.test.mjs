import assert from "node:assert/strict";
import { executeWithContract, classifyToolIdempotency } from "../ultron-core/ultron-tools/execution-contract.mjs";

assert.equal(classifyToolIdempotency("windows_list"), "idempotent");
assert.equal(classifyToolIdempotency("windows_mouse"), "unknown");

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
console.log("PASS: tool pre/postcondition, evidence, idempotency and cancellation contract");

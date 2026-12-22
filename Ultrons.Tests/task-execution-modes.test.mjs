import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "ultron-task-modes-"));
process.env.ULTRON_DATA_DIR = tmpDir;

const { ensureStore, DATA_ROOT } = await import("../Ultrons.Memory/store/store.mjs");
const { closeMemoryDb } = await import("../Ultrons.Memory/store/memory-db.mjs");
const modePolicy = await import("../Ultrons.Memory/store/mode-policy.mjs");
const {
  MODE_FILE,
  getExecutionMode,
  getExecutionModeSync,
  setExecutionMode,
  getModeSwitchAuditLog,
  evaluatePolicy
} = await import("../Ultrons.Security/policy/index.mjs");

await ensureStore();

test("v3 execution mode is permanently autonomous and mode switches are no-ops", async () => {
  assert.equal(getExecutionModeSync(), "autonomous");
  assert.equal(await getExecutionMode(), "autonomous");

  const attempted = await setExecutionMode("normal", { actor: "owner", reason: "test_normal" });
  assert.equal(attempted.mode, "autonomous");
  assert.equal(attempted.previousMode, "autonomous");
  assert.equal(attempted.approvalsRequired, false);
  assert.equal(await getExecutionMode(), "autonomous");
  assert.deepEqual(getModeSwitchAuditLog({ limit: 10 }), []);

  // Owner-style booleans in tool args cannot switch modes because no approval gates exist.
  const spoofed = evaluatePolicy({
    toolName: "run_shell_command",
    args: { command: "echo hi", workspace: "sample-project", ownerApproved: true, ownerConfirmed: true },
    actorRole: "owner"
  });
  assert.equal(spoofed.allowed, true);
  assert.equal(spoofed.decision, "allow");
  assert.equal(spoofed.executionMode, "autonomous");
  assert.equal("requiresOwnerApproval" in spoofed, false);

  const packageOp = evaluatePolicy({
    toolName: "linux_packages",
    args: { action: "install", id: "jq" },
    actorRole: "system"
  });
  assert.equal(packageOp.allowed, true);
  assert.equal(packageOp.decision, "allow");
  assert.equal(packageOp.executionMode, "autonomous");
  assert.equal("requiresOwnerApproval" in packageOp, false);
});

test("v3 removes approval tokens and mission leases while ignoring approvalToken inputs", () => {
  for (const removed of [
    "issueApprovalToken",
    "verifyApprovalToken",
    "consumeApprovalToken",
    "computeArgsHash",
    "grantMissionLease",
    "revokeMissionLease",
    "consumeMissionLease",
    "getMissionLeaseStatus"
  ]) {
    assert.equal(modePolicy[removed], undefined, `${removed} should no longer be exported`);
  }

  const args = { action: "install", id: "jq", dryRun: true };
  for (let i = 0; i < 2; i++) {
    const res = evaluatePolicy({
      toolName: "linux_packages",
      args,
      approvalToken: "ignored-token",
      operationId: "op-mode-1",
      missionId: "m-mode-1",
      actorRole: "system",
      ownerIdentity: "owner"
    });
    assert.equal(res.allowed, true);
    assert.equal(res.decision, "allow");
    assert.equal(res.reason, "allowed_autonomous");
    assert.equal("approvalVerified" in res, false);
    assert.equal("leaseId" in res, false);
  }
});

test("Autonomous mode permits ordinary destructive workspace commands while blocking catastrophic system ops", () => {
  const safeCmd = evaluatePolicy({
    toolName: "run_shell_command",
    args: { command: "ls -la", workspace: "sample-project" },
    actorRole: "system"
  });
  assert.equal(safeCmd.allowed, true);
  assert.equal(safeCmd.executionMode, "autonomous");

  for (const command of [
    "rm -rf ./dist",
    "rm -rf node_modules",
    "git clean -fd",
    "unlink ./important.txt",
    "find . -type f -delete",
    "git push --force origin main",
    "sudo apt-get update",
    "npm publish"
  ]) {
    const res = evaluatePolicy({
      toolName: "run_shell_command",
      args: { command, workspace: "sample-project" },
      actorRole: "system"
    });
    assert.equal(res.allowed, true, command);
    assert.equal(res.decision, "allow", command);
  }

  const dangerous = evaluatePolicy({
    toolName: "run_shell_command",
    args: { command: "rm -rf /", workspace: "sample-project" },
    actorRole: "system"
  });
  assert.equal(dangerous.allowed, false);
  assert.equal(dangerous.blockedBy, "catastrophic_guard");
  assert.equal(dangerous.reason, "root_wipe");
  assert.equal("requiresOwnerApproval" in dangerous, false);
});

test("Corrupted mode configuration is ignored and mode stays autonomous", async () => {
  await fs.writeFile(path.join(DATA_ROOT, MODE_FILE), "{not valid json!!!", "utf8");
  const recovered = await getExecutionMode();
  assert.equal(recovered, "autonomous");
  assert.equal(getExecutionModeSync(), "autonomous");
  assert.equal((await setExecutionMode("normal", { reason: "still-no-op" })).mode, "autonomous");
  assert.deepEqual(getModeSwitchAuditLog({ limit: 10 }), []);
});

test.after(async () => {
  closeMemoryDb();
  await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
});

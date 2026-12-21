import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "ultron-task-modes-"));
process.env.ULTRON_DATA_DIR = tmpDir;

const { ensureStore, DATA_ROOT } = await import("../Ultrons.Memory/store/store.mjs");
const { closeMemoryDb } = await import("../Ultrons.Memory/store/memory-db.mjs");
const {
  MODE_FILE,
  getExecutionMode,
  setExecutionMode,
  getModeSwitchAuditLog,
  issueApprovalToken,
  evaluatePolicy
} = await import("../Ultrons.Security/policy/index.mjs");

await ensureStore();

test("Normal mode rejects unapproved mutating operations and ignores model spoofed ownerApproved booleans", async () => {
  await setExecutionMode("normal", { actor: "owner", reason: "test_normal" });
  const mode = await getExecutionMode();
  assert.equal(mode, "normal");

  const spoofed = evaluatePolicy({
    toolName: "run_shell_command",
    args: { command: "echo hi", workspace: "sample-project", ownerApproved: true, ownerConfirmed: true },
    actorRole: "owner"
  });
  assert.equal(spoofed.allowed, false);
  assert.equal(spoofed.blockedBy, "forged_approval_boolean");

  const unapproved = evaluatePolicy({
    toolName: "linux_packages",
    args: { action: "install", id: "jq" },
    actorRole: "system"
  });
  assert.equal(unapproved.allowed, false);
  assert.equal(unapproved.requiresOwnerApproval, true);
  assert.equal(unapproved.blockedBy, "mode_gate");
});

test("Normal mode authorizes signed one-time owner approval token and blocks reuse or expiry", () => {
  const args = { action: "install", id: "jq" };
  const issued = issueApprovalToken({
    toolName: "linux_packages",
    canonicalTool: "linux_packages",
    args,
    operationId: "op-mode-1",
    missionId: "m-mode-1",
    ownerIdentity: "owner"
  });

  const ok = evaluatePolicy({
    toolName: "linux_packages",
    args,
    approvalToken: issued.token,
    operationId: "op-mode-1",
    missionId: "m-mode-1",
    actorRole: "system",
    ownerIdentity: "owner"
  });
  assert.equal(ok.allowed, true);

  const reuse = evaluatePolicy({
    toolName: "linux_packages",
    args,
    approvalToken: issued.token,
    operationId: "op-mode-1",
    missionId: "m-mode-1",
    actorRole: "system",
    ownerIdentity: "owner"
  });
  assert.equal(reuse.allowed, false);

  const expired = issueApprovalToken({
    toolName: "linux_packages",
    canonicalTool: "linux_packages",
    args,
    operationId: "op-mode-exp",
    missionId: "m-mode-1",
    ownerIdentity: "owner",
    ttlMs: -500
  });
  const expCheck = evaluatePolicy({
    toolName: "linux_packages",
    args,
    approvalToken: expired.token,
    operationId: "op-mode-exp",
    missionId: "m-mode-1",
    actorRole: "system",
    ownerIdentity: "owner"
  });
  assert.equal(expCheck.allowed, false);
});

test("Autonomous mode permits safe workspace operations while blocking protected destructive system ops", async () => {
  await setExecutionMode("autonomous", { actor: "owner", reason: "test_auto" });

  const safeCmd = evaluatePolicy({
    toolName: "run_shell_command",
    args: { command: "ls -la", workspace: "sample-project" },
    actorRole: "system"
  });
  assert.equal(safeCmd.allowed, true);

  const dangerous = evaluatePolicy({
    toolName: "run_shell_command",
    args: { command: "rm -rf /", workspace: "sample-project" },
    actorRole: "system"
  });
  assert.equal(dangerous.allowed, false);
  assert.equal(dangerous.blockedBy, "protected_ops");
});

test("Corrupted mode configuration recovers safely to Normal Mode and switches are audited", async () => {
  await fs.writeFile(path.join(DATA_ROOT, MODE_FILE), "{not valid json!!!", "utf8");
  const recovered = await getExecutionMode();
  assert.equal(recovered, "normal");
  const history = getModeSwitchAuditLog({ limit: 10 });
  assert.ok(history.length >= 2);
});

test.after(async () => {
  closeMemoryDb();
  await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
});

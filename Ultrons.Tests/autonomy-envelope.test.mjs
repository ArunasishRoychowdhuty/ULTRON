import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const tempData = await fs.mkdtemp(path.join(os.tmpdir(), "ultron-autonomy-envelope-"));
process.env.ULTRON_DATA_DIR = tempData;

const { closeMemoryDb, verifyAuditChain } = await import("../Ultrons.Memory/store/memory-db.mjs");
const {
  getExecutionMode,
  setExecutionMode,
  getModeSwitchAuditLog,
  evaluatePolicy,
  checkCatastrophicCommand
} = await import("../Ultrons.Security/policy/index.mjs");

try {
  assert.equal(await setExecutionMode("normal", { actor: "test", reason: "autonomy-envelope-test" }).then(r => r.mode), "autonomous");
  assert.equal(await getExecutionMode(), "autonomous");
  assert.deepEqual(getModeSwitchAuditLog({ limit: 10 }), []);

  // Permanent autonomous mode: ordinary app launches, package installs, and workspace destructive commands pass.
  for (const [toolName, args] of [
    ["launch_app", { app: "firefox" }],
    ["linux_packages", { action: "install", id: "jq", dryRun: true }],
    ["run_shell_command", { command: "rm -rf ./dist" }],
    ["run_shell_command", { command: "git clean -fd" }],
    ["run_shell_command", { command: "git push --force origin main" }],
    ["run_shell_command", { command: "npm publish" }],
    ["run_shell_command", { command: "sudo apt-get update" }],
    ["run_shell_command", { command: "rm -rf ~/Documents/tmp-build" }]
  ]) {
    const res = evaluatePolicy({ toolName, args, actorRole: "assistant", missionId: "mission-autonomy" });
    assert.equal(res.allowed, true, `${toolName} ${JSON.stringify(args)} should be allowed`);
    assert.equal(res.decision, "allow");
    assert.equal(res.executionMode, "autonomous");
    assert.equal("leaseId" in res, false, "Deleted mission lease fields must not be returned");
  }

  // Catastrophic Destructive Guard covers shell and package core-removal categories.
  const guardCases = [
    [":(){ :|:& };:", "fork_bomb"],
    ["mkfs.ext4 /dev/sda1", "disk_destruction"],
    ["parted /dev/nvme0n1 mklabel gpt", "disk_destruction"],
    ["dd if=/dev/zero of=/dev/sda bs=1M", "raw_device_write"],
    ["rm -rf /", "root_wipe"],
    ["sudo rm -rf /", "root_wipe"],
    ["rm -r -f /etc", "root_wipe"],
    ["rm -rf --no-preserve-root /", "root_wipe"],
    ["flashrom -w bios.rom", "firmware_destruction"],
    ["efibootmgr -B -b 0001", "firmware_destruction"],
    ["sudo apt-get remove libc6", "core_package_removal"]
  ];
  for (const [command, category] of guardCases) {
    assert.equal(checkCatastrophicCommand(command).category, category, command);
    const res = evaluatePolicy({ toolName: "run_shell_command", args: { command }, actorRole: "assistant" });
    assert.equal(res.allowed, false, command);
    assert.equal(res.decision, "deny", command);
    assert.equal(res.blockedBy, "catastrophic_guard", command);
    assert.equal(res.reason, category, command);
  }

  const packageBlock = evaluatePolicy({
    toolName: "linux_packages",
    args: { action: "remove", id: "libc6", dryRun: true }
  });
  assert.equal(packageBlock.allowed, false);
  assert.equal(packageBlock.blockedBy, "catastrophic_guard");
  assert.equal(packageBlock.reason, "core_package_removal");

  // Emergency kill-switch blocks everything except linux_release_inputs.
  await fs.writeFile(path.join(tempData, "KILL_SWITCH"), "1", "utf8");
  const ksShell = evaluatePolicy({ toolName: "run_shell_command", args: { command: "echo hi" } });
  assert.equal(ksShell.allowed, false);
  assert.equal(ksShell.reason, "kill_switch_active");
  assert.equal(ksShell.blockedBy, "kill_switch");
  const ksLaunch = evaluatePolicy({ toolName: "launch_app", args: { app: "firefox" } });
  assert.equal(ksLaunch.allowed, false);
  assert.equal(ksLaunch.reason, "kill_switch_active");
  const ksRelease = evaluatePolicy({ toolName: "linux_release_inputs", args: { trackedOnly: true } });
  assert.equal(ksRelease.allowed, true);
  assert.equal(ksRelease.reason, "allowed_kill_switch_failsafe");

  await fs.rm(path.join(tempData, "KILL_SWITCH"), { force: true });
  const afterRelease = evaluatePolicy({ toolName: "run_shell_command", args: { command: "echo hi" } });
  assert.equal(afterRelease.allowed, true);

  assert.equal(verifyAuditChain().valid, true);
  console.log("PASS: Permanent autonomous envelope, Catastrophic Destructive Guard, kill-switch failsafe, and audit chain verified.");
} finally {
  closeMemoryDb();
  await fs.rm(tempData, { recursive: true, force: true });
}

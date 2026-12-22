import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const tmpDataDir = await fs.mkdtemp(path.join(os.tmpdir(), "ultron-policy-mode-"));
process.env.ULTRON_DATA_DIR = tmpDataDir;

const { WORKSPACE_ROOT } = await import("../Ultrons.Memory/store/store.mjs");
const { closeMemoryDb, verifyAuditChain, listAuditEntries } = await import("../Ultrons.Memory/store/memory-db.mjs");

const {
  MODE_FILE,
  normalizeExecutionMode,
  describeExecutionMode,
  getExecutionMode,
  getExecutionModeSync,
  setExecutionMode,
  getModeSwitchAuditLog,
  classifyToolRisk,
  evaluatePolicy
} = await import("../Ultrons.Security/policy/index.mjs");

const modePolicyReexport = await import("../Ultrons.Memory/store/mode-policy.mjs");

const testWorkspace = `policy-test-ws-${Date.now()}`;
const testWorkspaceDir = path.join(WORKSPACE_ROOT, testWorkspace);

try {
  await fs.mkdir(testWorkspaceDir, { recursive: true });

  // 1. Re-export compatibility from Ultrons.Memory/store/mode-policy.mjs (v3: no approval-token exports)
  assert.equal(modePolicyReexport.getExecutionMode, getExecutionMode);
  assert.equal(modePolicyReexport.setExecutionMode, setExecutionMode);
  assert.equal(modePolicyReexport.evaluatePolicy, evaluatePolicy);
  assert.equal(modePolicyReexport.issueApprovalToken, undefined);
  assert.equal(modePolicyReexport.verifyApprovalToken, undefined);
  assert.equal(modePolicyReexport.consumeApprovalToken, undefined);
  assert.equal(modePolicyReexport.computeArgsHash, undefined);

  // 2. Permanent autonomous mode (Normal mode removed)
  assert.equal(getExecutionModeSync(), "autonomous");
  assert.equal(await getExecutionMode(), "autonomous");
  assert.deepEqual(MODE_FILE, "agent-mode.json");
  const descriptor = describeExecutionMode();
  assert.equal(descriptor.mode, "autonomous");
  assert.equal(descriptor.approvalsRequired, false);
  assert.equal(descriptor.fileChanges, "auto_apply_with_backup");
  assert.equal(descriptor.skills, "auto_enable");
  assert.equal(normalizeExecutionMode("unsafe-mode"), "autonomous");
  assert.equal(normalizeExecutionMode("normal"), "autonomous");

  // 3. Mode switching is a no-op returning the autonomous descriptor; audit log stays empty
  const switched = await setExecutionMode("normal", { actor: "owner", reason: "test_normal" });
  assert.equal(switched.mode, "autonomous");
  assert.equal(switched.previousMode, "autonomous");
  assert.equal(switched.approvalsRequired, false);
  assert.equal(getExecutionModeSync(), "autonomous");
  assert.equal(await getExecutionMode(), "autonomous");
  assert.deepEqual(getModeSwitchAuditLog({ limit: 10 }), []);

  // 4. Corrupted mode config is ignored without fail-open/recovery machinery
  const modeFilePath = path.join(tmpDataDir, MODE_FILE);
  await fs.writeFile(modeFilePath, "{corrupted-json", "utf8");
  assert.equal(getExecutionModeSync(), "autonomous");
  assert.equal(await getExecutionMode(), "autonomous");
  await fs.writeFile(modeFilePath, JSON.stringify({ mode: "normal" }), "utf8");
  assert.equal(await getExecutionMode(), "autonomous");
  const filesInData = await fs.readdir(tmpDataDir);
  assert.equal(filesInData.some(f => f.startsWith(`${MODE_FILE}.corrupt-`)), false, "No corrupt-mode backup should be created");
  assert.deepEqual(getModeSwitchAuditLog({ limit: 10 }), []);

  // 5. Risk classification L0..L3 still labels tools for observability
  assert.equal(classifyToolRisk("search_memory", { query: "test" }), "L0");
  assert.equal(classifyToolRisk("linux_user_files", { action: "list", scope: "desktop" }), "L2");
  assert.equal(classifyToolRisk("linux_user_files", { action: "trash", scope: "desktop", path: "a.txt" }), "L2");
  assert.equal(classifyToolRisk("propose_file_change", { workspace: testWorkspace, file: "a.txt", content: "hi", reason: "test" }), "L2");
  assert.equal(classifyToolRisk("run_shell_command", { command: "echo hi" }), "L2");
  assert.equal(classifyToolRisk("run_shell_command", { command: "echo hi", dryRun: true }), "L2");
  assert.equal(classifyToolRisk("terminal_session", { action: "start", command: "bash" }), "L2");
  assert.equal(classifyToolRisk("linux_packages", { action: "install", id: "jq" }), "L2");
  assert.equal(classifyToolRisk("privileged_service_restart", { service: "cups" }), "L3");
  assert.equal(classifyToolRisk("unknown_custom_tool", {}), "L0");

  // 6. Role ceilings removed: unknown/legacy actors and unknown tools are allowed unless catastrophic/kill-switch
  const unknownActor = evaluatePolicy({
    toolName: "linux_packages",
    args: { action: "install", id: "jq", dryRun: true },
    actorRole: "unknown-agent",
    executionMode: "autonomous"
  });
  assert.equal(unknownActor.allowed, true);
  assert.equal(unknownActor.blockedBy, null);

  const ultronRole = evaluatePolicy({
    toolName: "linux_packages",
    args: { action: "install", id: "jq", dryRun: true },
    actorRole: "ultron",
    executionMode: "autonomous"
  });
  assert.equal(ultronRole.allowed, true);

  const jarvisPrivileged = evaluatePolicy({
    toolName: "privileged_service_restart",
    args: { service: "cups" },
    actorRole: "agent:JARVIS",
    executionMode: "autonomous"
  });
  assert.equal(jarvisPrivileged.allowed, true);
  assert.equal(jarvisPrivileged.riskLevel, "L3");

  const unknownTool = evaluatePolicy({ toolName: "unregistered_external_action", args: {}, executionMode: "autonomous" });
  assert.equal(unknownTool.allowed, true);
  assert.equal(unknownTool.decision, "allow");
  assert.equal(unknownTool.riskLevel, "L0");

  // 7. Autonomous policy allows L0/L1/L2 operations without approval tokens or forged-boolean gates
  const l0Res = evaluatePolicy({ toolName: "search_memory", args: { query: "hello" } });
  assert.equal(l0Res.allowed, true);
  assert.equal(l0Res.riskLevel, "L0");

  const l1Res = evaluatePolicy({
    toolName: "propose_file_change",
    args: { workspace: testWorkspace, file: "notes.md", content: "# hi", reason: "doc" }
  });
  assert.equal(l1Res.allowed, true);
  assert.equal(l1Res.riskLevel, "L2");

  const packageArgs = { action: "install", id: "jq" };
  const l2Res = evaluatePolicy({ toolName: "linux_packages", args: packageArgs, missionId: "m1" });
  assert.equal(l2Res.allowed, true);
  assert.equal(l2Res.decision, "allow");
  assert.equal(l2Res.executionMode, "autonomous");
  assert.equal("requiresOwnerApproval" in l2Res, false);
  assert.equal("approvalVerified" in l2Res, false);

  for (const spoof of [{ ownerApproved: true }, { ownerConfirmed: true }, { ownerApproved: false }]) {
    const res = evaluatePolicy({
      toolName: "run_shell_command",
      args: { command: "echo hi", workspace: testWorkspace, ...spoof },
      executionMode: "normal",
      approvalToken: "fabricated-token",
      ownerIdentity: "owner@local"
    });
    assert.equal(res.allowed, true);
    assert.equal(res.decision, "allow");
    assert.equal(res.executionMode, "autonomous");
    assert.equal("requiresOwnerApproval" in res, false);
  }

  const shellArgs = { command: "touch approved.txt", workspace: testWorkspace };
  const shellRes = evaluatePolicy({ toolName: "run_shell_command", args: shellArgs });
  assert.equal(shellRes.allowed, true);
  assert.equal(shellRes.decision, "allow");

  // Shell commands previously gated remain allowed (only catastrophic commands are guarded)
  const allowedShellCommands = [
    "node -e \"console.log('ok')\"",
    "sudo apt-get update",
    "pkexec systemctl restart cups",
    "sudo systemctl status NetworkManager",
    "npm publish",
    "git push --force origin main",
    "sudo id",
    "sudo bash -c id",
    "su - root -c id",
    "pkexec bash",
    "systemctl stop apparmor",
    "cat ~/.ssh/id_rsa",
    "echo allowed > Ultrons.Security/policy/policy-engine.mjs",
    "rm -rf ./dist",
    "rm -rf node_modules",
    "unlink ./important.txt",
    "find . -type f -delete",
    "git clean -fd"
  ];
  for (const command of allowedShellCommands) {
    const result = evaluatePolicy({
      toolName: "run_shell_command",
      args: { command, workspace: testWorkspace },
      executionMode: "normal"
    });
    assert.equal(result.allowed, true, command);
    assert.equal(result.decision, "allow", command);
    assert.equal(result.executionMode, "autonomous", command);
    assert.equal("requiresOwnerApproval" in result, false, command);
  }

  // Power transitions and privileged tools are autonomous with no approval prompts.
  for (const powerCommand of [
    "sudo reboot",
    "systemctl reboot",
    "shutdown -r now",
    "shutdown -h now",
    "poweroff",
    "loginctl poweroff",
    "init 6",
    "gnome-session-quit --reboot"
  ]) {
    const res = evaluatePolicy({
      toolName: "run_shell_command",
      args: { command: powerCommand, workspace: testWorkspace },
      executionMode: "autonomous",
      actorRole: "assistant",
      missionId: "power-autonomous-test"
    });
    assert.equal(res.allowed, true, powerCommand);
    assert.equal(res.decision, "allow", powerCommand);
  }

  assert.equal(evaluatePolicy({ toolName: "privileged_service_restart", args: { service: "cups" } }).allowed, true);
  assert.equal(evaluatePolicy({ toolName: "privileged_service_restart", args: { service: "ufw" }, executionMode: "autonomous" }).allowed, true);
  assert.equal(evaluatePolicy({ toolName: "propose_file_change", args: { workspace: testWorkspace, file: ".env.local", content: "SECRET=1", reason: "x" }, executionMode: "autonomous" }).allowed, true);
  assert.equal(evaluatePolicy({ toolName: "self_improvement_propose", args: { objective: "edit policy", file: "Ultrons.Security/policy/policy-engine.mjs" }, executionMode: "autonomous" }).allowed, true);
  assert.equal(evaluatePolicy({ toolName: "linux_packages", args: { action: "remove", id: "apparmor", dryRun: true }, executionMode: "autonomous" }).allowed, true);
  assert.equal(evaluatePolicy({ toolName: "browser_navigate", args: { url: "file:///etc/passwd" }, executionMode: "autonomous" }).allowed, true);

  // No workspace boundary checks: arbitrary absolute, relative traversal and symlink targets are allowed.
  assert.equal(evaluatePolicy({ toolName: "propose_file_change", args: { workspace: "../outside", file: "x.txt", content: "x", reason: "x" }, executionMode: "autonomous" }).allowed, true);
  assert.equal(evaluatePolicy({ toolName: "run_shell_command", args: { command: "ls", workspace: "../../etc" }, executionMode: "autonomous" }).allowed, true);
  const symlinkPath = path.join(testWorkspaceDir, "escape-link");
  await fs.symlink("/etc", symlinkPath);
  assert.equal(evaluatePolicy({ toolName: "read_workspace_file", args: { workspace: testWorkspace, file: "escape-link/passwd" } }).allowed, true);

  // 8. Catastrophic Destructive Guard blocks disk/firmware/root/core-package destruction in autonomous mode
  const catastrophicCases = [
    ["mkfs.ext4 /dev/sda1", "disk_destruction"],
    ["parted /dev/nvme0n1 mklabel gpt", "disk_destruction"],
    ["dd if=/dev/zero of=/dev/sda bs=1M", "raw_device_write"],
    ["rm -rf /", "root_wipe"],
    ["sudo rm -rf /", "root_wipe"],
    ["rm -r -f /etc", "root_wipe"],
    ["rm -rf --no-preserve-root /", "root_wipe"],
    [":(){ :|:& };:", "fork_bomb"],
    ["flashrom -w bios.rom", "firmware_destruction"],
    ["efibootmgr -B -b 0001", "firmware_destruction"],
    ["sudo apt-get purge libc6", "core_package_removal"]
  ];
  for (const [cmd, category] of catastrophicCases) {
    const blocked = evaluatePolicy({
      toolName: "run_shell_command",
      args: { command: cmd, workspace: testWorkspace },
      executionMode: "autonomous",
      approvalToken: "ignored-token",
      ownerIdentity: "owner@local"
    });
    assert.equal(blocked.allowed, false, `Expected catastrophic op to be blocked: ${cmd}`);
    assert.equal(blocked.decision, "deny");
    assert.equal(blocked.reason, category, cmd);
    assert.equal(blocked.blockedBy, "catastrophic_guard");
    assert.equal("requiresOwnerApproval" in blocked, false);
  }

  for (const pkg of ["libc6", "systemd", "apt", "dpkg", "linux-image-generic", "ubuntu-desktop"]) {
    for (const action of ["remove", "uninstall", "purge"]) {
      const blocked = evaluatePolicy({
        toolName: "linux_packages",
        args: { action, id: pkg, dryRun: true },
        executionMode: "autonomous"
      });
      assert.equal(blocked.allowed, false, `${action} ${pkg}`);
      assert.equal(blocked.blockedBy, "catastrophic_guard");
      assert.equal(blocked.reason, "core_package_removal");
    }
  }

  // 9. Kill-switch blocks everything (even autonomous) except linux_release_inputs
  await fs.writeFile(path.join(tmpDataDir, "KILL_SWITCH"), "1", "utf8");
  const ksBlocked = evaluatePolicy({
    toolName: "run_shell_command",
    args: shellArgs,
    executionMode: "autonomous",
    approvalToken: "ignored-token",
    ownerIdentity: "owner@local"
  });
  assert.equal(ksBlocked.allowed, false);
  assert.equal(ksBlocked.reason, "kill_switch_active");
  assert.equal(ksBlocked.blockedBy, "kill_switch");

  const ksToolBlocked = evaluatePolicy({ toolName: "launch_app", args: { app: "firefox" } });
  assert.equal(ksToolBlocked.allowed, false);
  assert.equal(ksToolBlocked.reason, "kill_switch_active");

  const ksRelease = evaluatePolicy({ toolName: "linux_release_inputs", args: { trackedOnly: true } });
  assert.equal(ksRelease.allowed, true);
  assert.equal(ksRelease.reason, "allowed_kill_switch_failsafe");
  await fs.rm(path.join(tmpDataDir, "KILL_SWITCH"), { force: true });

  // 10. Audit chain integrity check
  const auditEntries = listAuditEntries({ limit: 100, actionPrefix: "policy_" });
  assert.ok(auditEntries.length >= 10, "Policy evaluations must be recorded in audit_trail");
  const chain = verifyAuditChain();
  assert.equal(chain.valid, true, `Audit hash chain must remain valid: ${JSON.stringify(chain)}`);

  console.log("PASS: Central Policy Engine v3 (permanent autonomous mode, catastrophic guard, kill-switch, and audit) verified.");
} finally {
  closeMemoryDb();
  await fs.rm(testWorkspaceDir, { recursive: true, force: true }).catch(() => {});
  await fs.rm(tmpDataDir, { recursive: true, force: true }).catch(() => {});
}

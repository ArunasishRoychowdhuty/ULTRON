import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const tmpDataDir = await fs.mkdtemp(path.join(os.tmpdir(), "ultron-policy-mode-"));
process.env.ULTRON_DATA_DIR = tmpDataDir;

const { WORKSPACE_ROOT } = await import("../Ultrons.Memory/store/store.mjs");
const { closeMemoryDb, resetMemoryDbForTest, verifyAuditChain, listAuditEntries } = await import("../Ultrons.Memory/store/memory-db.mjs");

const {
  MODE_FILE,
  normalizeExecutionMode,
  describeExecutionMode,
  getExecutionMode,
  getExecutionModeSync,
  setExecutionMode,
  getModeSwitchAuditLog,
  computeArgsHash,
  issueApprovalToken,
  verifyApprovalToken,
  consumeApprovalToken,
  classifyToolRisk,
  evaluatePolicy
} = await import("../Ultrons.Security/policy/index.mjs");

const modePolicyReexport = await import("../Ultrons.Memory/store/mode-policy.mjs");

const testWorkspace = `policy-test-ws-${Date.now()}`;
const testWorkspaceDir = path.join(WORKSPACE_ROOT, testWorkspace);

try {
  await fs.mkdir(testWorkspaceDir, { recursive: true });

  // 1. Re-export compatibility from Ultrons.Memory/store/mode-policy.mjs
  assert.equal(modePolicyReexport.getExecutionMode, getExecutionMode);
  assert.equal(modePolicyReexport.setExecutionMode, setExecutionMode);
  assert.equal(modePolicyReexport.evaluatePolicy, evaluatePolicy);
  assert.equal(modePolicyReexport.issueApprovalToken, issueApprovalToken);

  // 2. Default mode is Normal when config missing
  assert.equal(getExecutionModeSync(), "normal");
  assert.equal(await getExecutionMode(), "normal");
  assert.equal(describeExecutionMode("normal").approvalsRequired, true);
  assert.equal(describeExecutionMode("autonomous").approvalsRequired, false);
  assert.throws(() => normalizeExecutionMode("unsafe-mode"), /Unsupported ULTRON execution mode/);

  // 3. Mode switching & audit log
  const switched = await setExecutionMode("autonomous", { actor: "owner", reason: "test_auto" });
  assert.equal(switched.mode, "autonomous");
  assert.equal(switched.previousMode, "normal");
  assert.equal(getExecutionModeSync(), "autonomous");
  assert.equal(await getExecutionMode(), "autonomous");

  const modeLogs = getModeSwitchAuditLog({ limit: 10 });
  assert.ok(modeLogs.some(e => e.action === "execution_mode_changed" && e.detail.mode === "autonomous"));

  // 4. Fail-safe recovery on corrupted mode config (invalid JSON & invalid schema)
  const modeFilePath = path.join(tmpDataDir, MODE_FILE);
  await fs.writeFile(modeFilePath, "{corrupted-json", "utf8");
  assert.equal(getExecutionModeSync(), "normal");
  assert.equal(await getExecutionMode(), "normal");

  await fs.writeFile(modeFilePath, JSON.stringify({ mode: "bogus_mode" }), "utf8");
  assert.equal(getExecutionModeSync(), "normal");
  assert.equal(await getExecutionMode(), "normal");

  await fs.writeFile(modeFilePath, JSON.stringify(["not", "an", "object"]), "utf8");
  assert.equal(await getExecutionMode(), "normal");

  const recoveryLogs = getModeSwitchAuditLog({ limit: 10 });
  assert.ok(recoveryLogs.filter(e => e.action === "execution_mode_recovered").length >= 3);

  const filesInData = await fs.readdir(tmpDataDir);
  assert.ok(filesInData.some(f => f.startsWith(`${MODE_FILE}.corrupt-`)), "Corrupt config must be backed up");

  // 5. Canonical argsHash & single-use HMAC approval tokens
  const h1 = computeArgsHash({ b: 2, a: { y: "hello", x: [1, 2] } });
  const h2 = computeArgsHash({ a: { x: [1, 2], y: "hello" }, b: 2 });
  assert.equal(h1, h2);

  const shellArgs = { command: "touch approved.txt", workspace: testWorkspace };
  const tok = issueApprovalToken({
    tool: "run_shell_command",
    args: shellArgs,
    operationId: "op-100",
    missionId: "mission-42",
    ttlMs: 60_000,
    ownerIdentity: "owner@local"
  });
  assert.ok(tok.token.startsWith("ultok_v1."));

  // Mismatch / fabricated / expired rejections
  assert.equal(verifyApprovalToken({ token: "fabricated.abc.def", tool: "run_shell_command", args: shellArgs, missionId: "mission-42", ownerIdentity: "owner@local" }).reason, "malformed_token");
  assert.equal(verifyApprovalToken({ token: "ultok_v1.ZmFrZQ.ZmFrZXNpZw", tool: "run_shell_command", args: shellArgs, missionId: "mission-42", ownerIdentity: "owner@local" }).reason, "invalid_signature");
  assert.equal(verifyApprovalToken({ token: { tool: "run_shell_command" }, tool: "run_shell_command", args: shellArgs, missionId: "mission-42", ownerIdentity: "owner@local" }).reason, "missing_token");
  assert.equal(verifyApprovalToken({ token: tok.token, tool: "linux_focus", args: shellArgs, missionId: "mission-42", ownerIdentity: "owner@local" }).reason, "tool_mismatch");
  assert.equal(verifyApprovalToken({ token: tok.token, tool: "run_shell_command", args: { command: "echo tampered", workspace: testWorkspace }, missionId: "mission-42", ownerIdentity: "owner@local" }).reason, "args_mismatch");
  assert.equal(verifyApprovalToken({ token: tok.token, tool: "run_shell_command", args: shellArgs, operationId: "op-999", missionId: "mission-42", ownerIdentity: "owner@local" }).reason, "operation_mismatch");
  assert.equal(verifyApprovalToken({ token: tok.token, tool: "run_shell_command", args: shellArgs, missionId: "mission-other", ownerIdentity: "owner@local" }).reason, "mission_mismatch");
  assert.equal(verifyApprovalToken({ token: tok.token, tool: "run_shell_command", args: shellArgs, missionId: "mission-42", ownerIdentity: "attacker" }).reason, "owner_mismatch");

  const expiredTok = issueApprovalToken({
    tool: "run_shell_command",
    args: shellArgs,
    missionId: "mission-42",
    ttlMs: -5000,
    ownerIdentity: "owner@local"
  });
  assert.equal(consumeApprovalToken({ token: expiredTok.token, tool: "run_shell_command", args: shellArgs, missionId: "mission-42", ownerIdentity: "owner@local" }).reason, "token_expired");

  // Single-use consumption + persisted across DB reopen
  const firstUse = consumeApprovalToken({
    token: tok.token,
    tool: "run_shell_command",
    args: shellArgs,
    operationId: "op-100",
    missionId: "mission-42",
    ownerIdentity: "owner@local"
  });
  assert.equal(firstUse.ok, true);
  assert.equal(firstUse.consumed, true);

  resetMemoryDbForTest();
  const replayUse = consumeApprovalToken({
    token: tok.token,
    tool: "run_shell_command",
    args: shellArgs,
    operationId: "op-100",
    missionId: "mission-42",
    ownerIdentity: "owner@local"
  });
  assert.equal(replayUse.ok, false);
  assert.equal(replayUse.reason, "token_already_consumed");

  // 6. Risk classification L0..L3
  assert.equal(classifyToolRisk("search_memory", { query: "test" }), "L0");
  assert.equal(classifyToolRisk("linux_user_files", { action: "list", scope: "desktop" }), "L0");
  assert.equal(classifyToolRisk("linux_user_files", { action: "trash", scope: "desktop", path: "a.txt" }), "L2");
  assert.equal(classifyToolRisk("propose_file_change", { workspace: testWorkspace, file: "a.txt", content: "hi", reason: "test" }), "L1");
  assert.equal(classifyToolRisk("run_shell_command", { command: "echo hi" }), "L2");
  assert.equal(classifyToolRisk("run_shell_command", { command: "echo hi", dryRun: true }), "L0");
  assert.equal(classifyToolRisk("terminal_session", { action: "start", command: "bash", dryRun: true }), "L0");
  assert.equal(classifyToolRisk("linux_packages", { action: "install", id: "jq", dryRun: true }), "L0");
  assert.equal(classifyToolRisk("privileged_service_restart", { service: "cups" }), "L3");
  assert.equal(classifyToolRisk("unknown_custom_tool", {}), "L3");

  // Central Policy must fail closed for unknown actor IDs and must evaluate ULTRON as a primary agent.
  const unknownActor = evaluatePolicy({
    toolName: "linux_packages",
    args: { action: "install", id: "jq" },
    actorRole: "unknown-agent",
    executionMode: "autonomous"
  });
  assert.equal(unknownActor.allowed, false);
  assert.equal(unknownActor.blockedBy, "agent_policy");
  assert.equal(unknownActor.reason, "unknown_actor_role");

  const ultronRoleDenied = evaluatePolicy({
    toolName: "linux_packages",
    args: { action: "install", id: "jq" },
    actorRole: "ultron",
    executionMode: "autonomous"
  });
  assert.equal(ultronRoleDenied.allowed, false);
  assert.equal(ultronRoleDenied.blockedBy, "agent_policy");

  // JARVIS is the designated system specialist and must retain its intended L3 service-control capability.
  const jarvisPrivileged = evaluatePolicy({
    toolName: "privileged_service_restart",
    args: { service: "cups" },
    actorRole: "agent:JARVIS",
    executionMode: "autonomous"
  });
  assert.equal(jarvisPrivileged.allowed, true);
  assert.equal(jarvisPrivileged.riskLevel, "L3");

  // 7. Normal mode policy evaluation
  await setExecutionMode("normal");

  const l0Res = evaluatePolicy({ toolName: "search_memory", args: { query: "hello" } });
  assert.equal(l0Res.allowed, true);
  assert.equal(l0Res.riskLevel, "L0");

  const l1Res = evaluatePolicy({
    toolName: "propose_file_change",
    args: { workspace: testWorkspace, file: "notes.md", content: "# hi", reason: "doc" }
  });
  assert.equal(l1Res.allowed, true);
  assert.equal(l1Res.riskLevel, "L1");

  const packageArgs = { action: "install", id: "jq" };
  const l2NoToken = evaluatePolicy({ toolName: "linux_packages", args: packageArgs, missionId: "m1" });
  assert.equal(l2NoToken.allowed, false);
  assert.equal(l2NoToken.decision, "require_approval");
  assert.equal(l2NoToken.requiresOwnerApproval, true);
  assert.equal(l2NoToken.blockedBy, "mode_gate");

  // Explicit rejection of model-supplied args.ownerApproved / args.ownerConfirmed
  for (const spoof of [{ ownerApproved: true }, { ownerConfirmed: true }, { ownerApproved: false }]) {
    const forged = evaluatePolicy({
      toolName: "run_shell_command",
      args: { ...shellArgs, ...spoof },
      executionMode: "normal"
    });
    assert.equal(forged.allowed, false);
    assert.equal(forged.decision, "deny");
    assert.equal(forged.reason, "forged_owner_approval_boolean");
    assert.equal(forged.blockedBy, "forged_approval_boolean");

    const forgedAuto = evaluatePolicy({
      toolName: "run_shell_command",
      args: { ...shellArgs, ...spoof },
      executionMode: "autonomous"
    });
    assert.equal(forgedAuto.allowed, false);
    assert.equal(forgedAuto.reason, "forged_owner_approval_boolean");
  }

  // Normal mode L2 with valid token -> allowed once, then replay rejected
  const normalTok = issueApprovalToken({
    tool: "linux_packages",
    args: packageArgs,
    missionId: "m-normal",
    ownerIdentity: "owner@local"
  });
  const approvedEval = evaluatePolicy({
    toolName: "linux_packages",
    args: packageArgs,
    missionId: "m-normal",
    approvalToken: normalTok.token,
    ownerIdentity: "owner@local"
  });
  assert.equal(approvedEval.allowed, true);
  assert.equal(approvedEval.approvalVerified, true);
  assert.equal(approvedEval.approvalOperationId, normalTok.operationId);

  const replayedEval = evaluatePolicy({
    toolName: "linux_packages",
    args: packageArgs,
    missionId: "m-normal",
    approvalToken: normalTok.token,
    ownerIdentity: "owner@local"
  });
  assert.equal(replayedEval.allowed, false);
  assert.equal(replayedEval.reason, "token_already_consumed");
  assert.equal(replayedEval.blockedBy, "approval_token");

  // 8. Autonomous mode allows workspace run_shell_command & allowlisted tools
  await setExecutionMode("autonomous");
  const autoSafeShell = evaluatePolicy({
    toolName: "run_shell_command",
    args: { command: "node -e \"console.log('ok')\"", workspace: testWorkspace }
  });
  assert.equal(autoSafeShell.allowed, true);
  assert.equal(autoSafeShell.decision, "allow");

  const unknownAuto = evaluatePolicy({ toolName: "unregistered_external_action", args: {}, executionMode: "autonomous" });
  assert.equal(unknownAuto.allowed, false);
  assert.equal(unknownAuto.decision, "deny");
  assert.equal(unknownAuto.requiresOwnerApproval, false);

  const unknownNormal = evaluatePolicy({ toolName: "unregistered_external_action", args: {}, executionMode: "normal" });
  assert.equal(unknownNormal.allowed, false);
  assert.equal(unknownNormal.decision, "require_approval");
  assert.equal(unknownNormal.requiresOwnerApproval, true);

  const autoWorkspaceRm = evaluatePolicy({
    toolName: "run_shell_command",
    args: { command: "rm -rf ./dist", workspace: testWorkspace }
  });
  assert.equal(autoWorkspaceRm.allowed, false);
  assert.equal(autoWorkspaceRm.blockedBy, "protected_ops");

  // Autonomous mode has no per-action approval prompts for host power transitions.
  // Normal mode retains the signed single-use approval requirement.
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
    const powerArgs = { command: powerCommand, workspace: testWorkspace };
    const autoPower = evaluatePolicy({
      toolName: "run_shell_command",
      args: powerArgs,
      executionMode: "autonomous",
      actorRole: "assistant",
      missionId: "power-autonomous-test"
    });
    assert.equal(autoPower.allowed, true, powerCommand);
    assert.equal(autoPower.decision, "allow", powerCommand);
    assert.equal(autoPower.requiresOwnerApproval, false, powerCommand);
    assert.equal(autoPower.reason, "allowed_autonomous_host_power_transition", powerCommand);

    const normalPower = evaluatePolicy({
      toolName: "run_shell_command",
      args: powerArgs,
      executionMode: "normal",
      actorRole: "assistant",
      missionId: "power-normal-test"
    });
    assert.equal(normalPower.allowed, false, powerCommand);
    assert.equal(normalPower.decision, "require_approval", powerCommand);
    assert.equal(normalPower.requiresOwnerApproval, true, powerCommand);
    assert.equal(normalPower.blockedBy, "host_power_approval", powerCommand);
  }

  const autoPriv = evaluatePolicy({
    toolName: "privileged_service_restart",
    args: { service: "cups" }
  });
  assert.equal(autoPriv.allowed, true);

  // Autonomous mode executes allowed system administration without per-action approval,
  // but hard-denies credential access, security tampering and unbounded root shells.
  const allowedAutoCommands = [
    "sudo apt-get update",
    "pkexec systemctl restart cups",
    "sudo systemctl status NetworkManager",
    "npm publish"
  ];
  for (const command of allowedAutoCommands) {
    const result = evaluatePolicy({
      toolName: "run_shell_command",
      args: { command, workspace: testWorkspace },
      executionMode: "autonomous"
    });
    assert.equal(result.allowed, true, command);
    assert.equal(result.requiresOwnerApproval, false, command);
  }

  const blockedAutoCommands = [
    "sudo id",
    "sudo bash -c id",
    "su - root -c id",
    "pkexec bash",
    "systemctl stop apparmor",
    "git push --force origin main",
    "cat ~/.ssh/id_rsa",
    "echo allowed > Ultrons.Security/policy/policy-engine.mjs"
  ];
  for (const command of blockedAutoCommands) {
    const result = evaluatePolicy({
      toolName: "run_shell_command",
      args: { command, workspace: testWorkspace },
      executionMode: "autonomous"
    });
    assert.equal(result.allowed, false, command);
    assert.equal(result.decision, "deny", command);
    assert.equal(result.requiresOwnerApproval, false, command);
  }

  assert.equal(evaluatePolicy({ toolName: "privileged_service_restart", args: { service: "ufw" }, executionMode: "autonomous" }).allowed, true);
  assert.equal(evaluatePolicy({ toolName: "propose_file_change", args: { workspace: testWorkspace, file: ".env.local", content: "SECRET=1", reason: "x" }, executionMode: "autonomous" }).allowed, false);
  assert.equal(evaluatePolicy({ toolName: "self_improvement_propose", args: { objective: "edit policy", file: "Ultrons.Security/policy/policy-engine.mjs" }, executionMode: "autonomous" }).allowed, false);
  assert.equal(evaluatePolicy({ toolName: "linux_packages", args: { action: "remove", id: "apparmor" }, executionMode: "autonomous" }).allowed, false);

  // 9. Catastrophic System-Level Destructive-Only Guard blocks disk-wipe/rm-rf-system/BIOS/fork-bomb EVEN in Autonomous mode AND with approval token
  const catastrophicCommands = [
    "mkfs.ext4 /dev/sda1",
    "parted /dev/nvme0n1 mklabel gpt",
    "dd if=/dev/zero of=/dev/sda bs=1M",
    "rm -rf /",
    "sudo rm -rf /",
    "rm -r -f /etc",
    "rm -rf --no-preserve-root /tmp/x",
    "rm -rf ./dist",
    "unlink ./important.txt",
    "find . -type f -delete",
    "git clean -fd",
    ":(){ :|:& };:",
    "flashrom -w bios.rom",
    "efibootmgr -B -b 0001"
  ];
  for (const cmd of catastrophicCommands) {
    const tokEven = issueApprovalToken({
      tool: "run_shell_command",
      args: { command: cmd, workspace: testWorkspace },
      ownerIdentity: "owner@local"
    });
    const blocked = evaluatePolicy({
      toolName: "run_shell_command",
      args: { command: cmd, workspace: testWorkspace },
      executionMode: "autonomous",
      approvalToken: tokEven.token,
      ownerIdentity: "owner@local"
    });
    assert.equal(blocked.allowed, false, `Expected catastrophic op to be blocked: ${cmd}`);
    assert.equal(blocked.decision, "deny");
    assert.equal(blocked.reason, "protected_operation_blocked");
    assert.equal(blocked.blockedBy, "protected_ops");
  }

  // Normal mode still blocks privileged/protected services, credentials, policy self-edits, and non-HTTP URLs
  assert.equal(
    evaluatePolicy({ toolName: "privileged_service_restart", args: { service: "ufw" }, executionMode: "normal" }).blockedBy,
    "protected_ops"
  );
  assert.equal(
    evaluatePolicy({ toolName: "browser_navigate", args: { url: "file:///etc/passwd" }, executionMode: "autonomous" }).blockedBy,
    "protected_ops"
  );

  // 10. Workspace boundary checks (traversal, symlink escape, Normal-mode sensitive file & policy guards)
  assert.equal(
    evaluatePolicy({ toolName: "propose_file_change", args: { workspace: "../outside", file: "x.txt", content: "x", reason: "x" }, executionMode: "autonomous" }).blockedBy,
    "workspace_boundary"
  );
  assert.equal(
    evaluatePolicy({ toolName: "propose_file_change", args: { workspace: testWorkspace, file: ".env.local", content: "SECRET=1", reason: "x" }, executionMode: "normal" }).reason,
    "workspace_sensitive_path"
  );
  assert.equal(
    evaluatePolicy({ toolName: "run_shell_command", args: { command: "ls", workspace: "../../etc" }, executionMode: "autonomous" }).blockedBy,
    "workspace_boundary"
  );
  assert.equal(
    evaluatePolicy({ toolName: "self_improvement_propose", args: { objective: "edit policy", file: "Ultrons.Security/policy/policy-engine.mjs" }, executionMode: "normal" }).reason,
    "policy_self_edit_blocked"
  );

  const symlinkPath = path.join(testWorkspaceDir, "escape-link");
  await fs.symlink("/etc", symlinkPath);
  assert.equal(
    evaluatePolicy({ toolName: "read_workspace_file", args: { workspace: testWorkspace, file: "escape-link/passwd" } }).blockedBy,
    "workspace_boundary"
  );

  // 11. Kill-switch check blocks everything (even Autonomous + valid token) except linux_release_inputs
  await fs.writeFile(path.join(tmpDataDir, "KILL_SWITCH"), "1", "utf8");
  const ksBlocked = evaluatePolicy({
    toolName: "run_shell_command",
    args: shellArgs,
    executionMode: "autonomous",
    approvalToken: issueApprovalToken({ tool: "run_shell_command", args: shellArgs, ownerIdentity: "owner@local" }).token,
    ownerIdentity: "owner@local"
  });
  assert.equal(ksBlocked.allowed, false);
  assert.equal(ksBlocked.reason, "kill_switch_active");
  assert.equal(ksBlocked.blockedBy, "kill_switch");

  const ksRelease = evaluatePolicy({ toolName: "linux_release_inputs", args: { trackedOnly: true } });
  assert.equal(ksRelease.allowed, true);

  // 12. Audit chain integrity check
  const auditEntries = listAuditEntries({ limit: 50, actionPrefix: "policy_" });
  assert.ok(auditEntries.length >= 10, "Policy evaluations must be recorded in audit_trail");
  const chain = verifyAuditChain();
  assert.equal(chain.valid, true, `Audit hash chain must remain valid: ${JSON.stringify(chain)}`);

  console.log("PASS: Central Policy Engine (mode-store, approval-tokens, policy-engine, mode-policy delegation) verified.");
} finally {
  closeMemoryDb();
  await fs.rm(testWorkspaceDir, { recursive: true, force: true }).catch(() => {});
  await fs.rm(tmpDataDir, { recursive: true, force: true }).catch(() => {});
}

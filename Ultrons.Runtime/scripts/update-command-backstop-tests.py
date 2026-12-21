from pathlib import Path
ROOT = Path("/home/arun/ultron")
p = ROOT / "Ultrons.Execution/tools/tools.mjs"
s = p.read_text()
marker = '    const CATASTROPHIC_PATTERNS = ['
start = s.index(marker)
end = s.index('    ];', start) + len('    ];')
replacement = r'''    const CATASTROPHIC_PATTERNS = [
      /(?:^|[;&|()\n\x60\x22\x27 ])\s*(?:(?:sudo|pkexec|doas|command|env)\s+(?:-[^\s]+\s+)*)*(?:\/[^\s/]+\/)*(?:rm|unlink|rmdir|shred)\b/i,
      /\bxargs\b[^;&|\n]*\s(?:rm|unlink|rmdir|shred)\b/i,
      /\bfind\b[^;&|\n]*\s-delete\b/i,
      /\bfind\b[^;&|\n]*\s-exec(?:dir)?\s+[^;&|\n]*(?:rm|unlink|rmdir|shred)\b/i,
      /\bgit\s+clean\b[^;&|\n]*(?:\s-[a-z]*f[a-z]*|\s--force)\b/i,
      /\b(?:mkfs(?:\.[a-z0-9_+-]+)?|wipefs|fdisk|sfdisk|cfdisk|parted|gparted|mkswap|blkdiscard|sgdisk|gdisk)\b|\bnvme\s+(?:format|sanitize)\b/i,
      /\bdd\b[^;&|\n]*\bof\s*=\s*\/dev\/(?:sd[a-z0-9]*|nvme[0-9a-z]*|mmcblk[0-9a-z]*|vd[a-z0-9]*)\b/i,
      /\bflashrom\b|\bfwupdmgr\s+(?:update|install|downgrade|activate|reinstall)\b|\befibootmgr\b[^;&|\n]*(?:-B|--delete-bootnum|-O|--delete-bootorder|-c|--create|-o|--bootorder)|\b(?:grub-install|grub-mkconfig|update-grub)\b|\bbootctl\s+(?:install|update)\b|\bmokutil\s+--disable-validation\b/i,
      /:\(\)\s*\{\s*:\s*\|\s*:\s*&\s*\}\s*;\s*:/,
      /\bchmod\s+-R\s+777\s+\/(?:\s|$)/i,
      /(?:>|\btee\s+(?:-a\s+)?|\bcat\s+[^;&|\n]*>)\s*\/dev\/(?:sd[a-z0-9]*|nvme[0-9a-z]*|mmcblk[0-9a-z]*|vd[a-z0-9]*)\b/i
    ];'''
s = s[:start] + replacement + s[end:]
old_desc = 'Execute a Linux shell command in a selected ULTRON workspace, app root, or custom cwd (Autonomous mode). Protected catastrophic wipes and secret leaks remain blocked; requires a signed owner approval token in Normal mode.'
new_desc = 'Execute Linux shell commands in a selected ULTRON workspace or app root. File deletion, drive-format/raw-write, bootloader/firmware damage and fork-bomb commands are blocked; host reboot/shutdown requires signed owner approval.'
if s.count(old_desc) == 1:
    s = s.replace(old_desc, new_desc)
p.write_text(s)
print("Updated independent tools.mjs destructive command backstop.")

p = ROOT / "Ultrons.Tests/policy-mode.test.mjs"
t = p.read_text()
old = '  assert.equal(autoWorkspaceRm.allowed, true);'
if t.count(old) != 1:
    raise RuntimeError("autoWorkspaceRm assertion not found uniquely")
t = t.replace(old, '''  assert.equal(autoWorkspaceRm.allowed, false);
  assert.equal(autoWorkspaceRm.blockedBy, "protected_ops");

  // Host reboot/power-off always requires signed owner approval, even in Autonomous mode.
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
    const pendingPower = evaluatePolicy({
      toolName: "run_shell_command",
      args: powerArgs,
      executionMode: "autonomous",
      missionId: "power-approval-test"
    });
    assert.equal(pendingPower.allowed, false, powerCommand);
    assert.equal(pendingPower.decision, "require_approval", powerCommand);
    assert.equal(pendingPower.requiresOwnerApproval, true, powerCommand);
    assert.equal(pendingPower.blockedBy, "host_power_approval", powerCommand);

    const powerToken = issueApprovalToken({
      tool: "run_shell_command",
      args: powerArgs,
      missionId: "power-approval-test",
      ownerIdentity: "owner@local"
    });
    const approvedPower = evaluatePolicy({
      toolName: "run_shell_command",
      args: powerArgs,
      executionMode: "autonomous",
      missionId: "power-approval-test",
      approvalToken: powerToken.token,
      ownerIdentity: "owner@local"
    });
    assert.equal(approvedPower.allowed, true, powerCommand);
    assert.equal(approvedPower.approvalVerified, true, powerCommand);
  }''')
old_list = '''    "rm -rf --no-preserve-root /tmp/x",
    ":(){ :|:& };:",'''
new_list = '''    "rm -rf --no-preserve-root /tmp/x",
    "rm -rf ./dist",
    "unlink ./important.txt",
    "find . -type f -delete",
    "git clean -fd",
    ":(){ :|:& };:",'''
if t.count(old_list) != 1:
    raise RuntimeError("catastrophic command list insertion anchor mismatch")
t = t.replace(old_list, new_list)
needle = '  assert.equal(classifyToolRisk("run_shell_command", { command: "echo hi", dryRun: true }), "L0");'
if t.count(needle) != 1:
    raise RuntimeError("dryRun test anchor mismatch")
t = t.replace(needle, needle + '''
  assert.equal(classifyToolRisk("terminal_session", { action: "start", command: "bash", dryRun: true }), "L0");
  assert.equal(classifyToolRisk("linux_packages", { action: "install", id: "jq", dryRun: true }), "L2");''')
p.write_text(t)
print("Updated policy-mode tests.")

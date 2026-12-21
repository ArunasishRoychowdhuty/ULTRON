from pathlib import Path
import re

p = Path("/home/arun/ultron/Ultrons.Security/policy/policy-engine.mjs")
s = p.read_text()

start = s.index("function isCatastrophicRm(cmd) {")
end = s.index("\n\nconst PROTECTED_SHELL_PATTERNS", start)
helpers = r'''function isDestructiveFileRemoval(cmd) {
  const text = String(cmd || "");
  const commandLead = /(?:^|[;&|()\n\x60\x22\x27 ])\s*(?:(?:sudo|pkexec|doas|command|env)\s+(?:-[^\s]+\s+)*)*(?:[^\s/]+\/)*(?:rm|unlink|rmdir|shred)\b/i;
  if (commandLead.test(text)) return true;
  if (/\bxargs\b[^;&|\n]*\s(?:rm|unlink|rmdir|shred)\b/i.test(text)) return true;
  if (/\bfind\b[^;&|\n]*\s-delete\b/i.test(text)) return true;
  if (/\bfind\b[^;&|\n]*\s-exec(?:dir)?\s+[^;&|\n]*(?:rm|unlink|rmdir|shred)\b/i.test(text)) return true;
  if (/\bgit\s+clean\b[^;&|\n]*(?:\s-[a-z]*f[a-z]*|\s--force)\b/i.test(text)) return true;
  return false;
}

function isHostPowerTransitionCommand(toolName, args = {}) {
  const safeArgs = args && typeof args === "object" && !Array.isArray(args) ? args : {};
  let command = "";
  if (toolName === "run_shell_command") {
    command = String(safeArgs.command || "");
  } else if (toolName === "terminal_session") {
    const action = String(safeArgs.action || "").toLowerCase();
    if (action === "start") command = String(safeArgs.command || "");
    else if (action === "send_input") command = String(safeArgs.input || "");
  } else if (toolName === "linux_system_action") {
    const params = safeArgs.params && typeof safeArgs.params === "object" ? safeArgs.params : {};
    command = [safeArgs.action, params.action, params.operation, params.op, params.command].filter(Boolean).join(" ");
  } else if (toolName === "linux_dbus_native") {
    command = String(safeArgs.action || "");
  }
  if (!command.trim() || safeArgs.dryRun === true) return false;

  const directPower = /(?:^|[;&|()\n\x60\x22\x27 ])\s*(?:(?:sudo|pkexec|doas|command|env)\s+(?:-[^\s]+\s+)*)*(?:\/usr\/(?:s)?bin\/|\/s?bin\/)?(?:reboot|poweroff|halt|shutdown)\b/i;
  const quotedPower = /[\x60\x22\x27]\s*(?:(?:sudo|pkexec|doas)\s+)*(?:\/usr\/(?:s)?bin\/|\/s?bin\/)?(?:reboot|poweroff|halt|shutdown)\b/i;
  const serviceManagerPower = /\b(?:systemctl|loginctl)\s+(?:--no-block\s+)?(?:reboot|poweroff|halt)\b/i;
  const initPower = /(?:^|[;&|()\n])\s*(?:sudo\s+)?(?:init|telinit)\s+(?:0|6)\b/i;
  const desktopPower = /\bgnome-session-quit\b[^;&|\n]*(?:--reboot|--power-off)\b/i;
  const dbusPower = /\b(?:dbus-send|busctl|qdbus)\b[^;&|\n]*(?:org\.freedesktop\.login1|login1)[^;&|\n]*(?:Reboot|PowerOff|Halt)\b/i;
  return directPower.test(command) || quotedPower.test(command) || serviceManagerPower.test(command)
    || initPower.test(command) || desktopPower.test(command) || dbusPower.test(command);
}'''
s = s[:start] + helpers + s[end:]

def replace_line(prefix, replacement):
    global s
    lines = s.splitlines()
    hits = [i for i, line in enumerate(lines) if line.startswith(prefix)]
    if len(hits) != 1:
        raise RuntimeError("expected one line " + prefix + ", got " + str(len(hits)))
    lines[hits[0]] = replacement
    s = "\n".join(lines) + ("\n" if s.endswith("\n") else "")

replace_line(
    '  { category: "disk_format_or_partition",',
    r'  { category: "disk_format_or_partition", re: /\b(?:mkfs(?:\.[a-z0-9_+-]+)?|wipefs|fdisk|sfdisk|cfdisk|parted|gparted|mkswap|shred|blkdiscard|sgdisk|gdisk)\b|\bnvme\s+(?:format|sanitize)\b|\bhdparm\s+--security-erase\b/i },'
)
replace_line(
    '  { category: "disk_raw_write",',
    r'  { category: "disk_raw_write", re: /(?:\bdd\b[^;&|\n]*\bof\s*=\s*\/dev\/(?:sd[a-z0-9]*|nvme[0-9a-z]*|vd[a-z0-9]*|hd[a-z0-9]*|loop[0-9]*|mmcblk[0-9a-z]*|dm-[0-9]+|md[0-9]+)|(?:>|\btee\s+(?:-a\s+)?|\bcat\s+[^;&|\n]*>)\s*\/dev\/(?:sd[a-z0-9]*|nvme[0-9a-z]*|vd[a-z0-9]*|hd[a-z0-9]*|loop[0-9]*|mmcblk[0-9a-z]*|dm-[0-9]+|md[0-9]+))/i },'
)
replace_line(
    '  { category: "bios_firmware_destructive",',
    r'  { category: "bios_firmware_destructive", re: /\bflashrom\b|\bfwupdmgr\s+(?:update|install|downgrade|activate|reinstall)\b|\befibootmgr\b[^;&|\n]*(?:-B|--delete-bootnum|-O|--delete-bootorder|-c|--create|-o|--bootorder)|\b(?:grub-install|grub-mkconfig|update-grub)\b|\bbootctl\s+(?:install|update)\b|\bmokutil\s+--disable-validation\b|(?:>|\btee\s+)[^\n]*\/(?:boot|efi)(?:\/|\s|$)|(?:rm\b|>)[^\n]*\/sys\/firmware\/efi/i },'
)

# Replace the shell-specific protected guard. Normal-mode L2 approvals remain enforced later
# by evaluatePolicy; this only denies irreversible deletion and host-damage commands.
guard_start = s.index('    if (isCatastrophicRm(cmd)) {')
guard_end = s.index('\n  }\n\n  if (tool === "privileged_service_restart"', guard_start)
new_guard = '''    if (isDestructiveFileRemoval(cmd)) {
      return { blocked: true, category: "destructive_file_removal", message: "File deletion commands (rm/unlink/rmdir/shred/find -delete/git clean --force) are blocked by ULTRON safety policy." };
    }
    for (const rule of PROTECTED_SHELL_PATTERNS) {
      if (!AUTONOMOUS_BLOCKED_SHELL_CATEGORIES.has(rule.category) || !rule.re.test(cmd)) continue;
      return { blocked: true, category: rule.category, message: "Command blocked by ULTRON drive/boot/firmware safety guard (" + rule.category + ")." };
    }'''
s = s[:guard_start] + new_guard + s[guard_end:]

role_anchor = '''  if (!roleCheck.ok) {
    return buildResult({
      allowed: false,
      decision: "deny",
      reason: roleCheck.reason,
      message: roleCheck.message,
      blockedBy: "agent_policy"
    });
  }
'''
if s.count(role_anchor) != 1:
    raise RuntimeError("agent role check anchor not unique")
power_approval = role_anchor + '''
  // Host reboot and power-off are always owner-approved, even in Autonomous mode.
  if (isHostPowerTransitionCommand(resolvedTool, safeArgs)) {
    if (!approvalToken) {
      return buildResult({
        allowed: false,
        decision: "require_approval",
        reason: "host_power_transition_requires_owner_approval",
        message: "Host reboot/shutdown requires explicit owner approval before execution.",
        requiresOwnerApproval: true,
        blockedBy: "host_power_approval"
      });
    }
    const powerTokenResult = consumeToken
      ? consumeApprovalToken({
          token: approvalToken, tool: resolvedTool, canonicalTool: resolvedTool,
          args: safeArgs, operationId, missionId, ownerIdentity, secret, dataRoot, db
        })
      : verifyApprovalToken({
          token: approvalToken, tool: resolvedTool, canonicalTool: resolvedTool,
          args: safeArgs, operationId, missionId, ownerIdentity, secret, dataRoot, db
        });
    if (!powerTokenResult.ok) {
      return buildResult({
        allowed: false,
        decision: "deny",
        reason: powerTokenResult.reason,
        message: "Reboot/shutdown approval token rejected (" + powerTokenResult.reason + ").",
        requiresOwnerApproval: true,
        blockedBy: "approval_token"
      });
    }
    return buildResult({
      allowed: true,
      decision: "allow",
      reason: "host_power_transition_owner_approved",
      message: "Host reboot/shutdown approved by signed single-use owner token.",
      approvalVerified: true,
      approvalOperationId: powerTokenResult.claims.operationId
    });
  }
'''
s = s.replace(role_anchor, power_approval)

old_dry = '''  if (safeArgs.dryRun === true && !L3_ALLOWLISTED_TOOLS.has(tool)) {
    return "L0";
  }'''
new_dry = '''  const dryRunIsImplemented = safeArgs.dryRun === true && (
    tool === "run_shell_command" ||
    (tool === "terminal_session" && action === "start")
  );
  if (dryRunIsImplemented) return "L0";'''
if s.count(old_dry) != 1:
    raise RuntimeError("blanket dryRun downgrade not found")
s = s.replace(old_dry, new_dry)

p.write_text(s)
print("Applied shell deletion/host-damage deny and mandatory restart/shutdown approval.")

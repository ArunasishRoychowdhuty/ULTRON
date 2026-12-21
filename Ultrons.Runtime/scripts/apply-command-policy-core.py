from pathlib import Path
import re
ROOT = Path("/home/arun/ultron")
p = ROOT / "Ultrons.Security/policy/policy-engine.mjs"
s = p.read_text()
tick = chr(96)

start = s.index("function isCatastrophicRm(cmd) {")
end = s.index("\n\nconst PROTECTED_SHELL_PATTERNS", start)
new_rm = r'''function isDestructiveFileRemoval(cmd) {
  const text = String(cmd || "");
  const lead = "(?:^|[;&|()\\\\n" + "__BACKTICK__" + "\\\\\\"' ])\\\\s*";
  const wrappers = "(?:(?:sudo|pkexec|doas|command|env)\\\\s+(?:-[^\\\\s]+\\\\s+)*)*";
  const removal = new RegExp(lead + wrappers + "(?:[^\\\\s/]+\\\\/)*(?:rm|unlink|rmdir)\\\\b", "i");
  if (removal.test(text)) return true;
  if (/\\\\bfind\\\\b[^;&|\\\\n]*\\\\s-delete\\\\b/i.test(text)) return true;
  if (/\\\\bfind\\\\b[^;&|\\\\n]*\\\\s-exec(?:dir)?\\\\s+[^;&|\\\\n]*(?:rm|unlink|rmdir)\\\\b/i.test(text)) return true;
  if (/\\\\bgit\\\\s+clean\\\\b[^;&|\\\\n]*(?:\\\\s-[a-z]*f[a-z]*|\\\\s--force)\\\\b/i.test(text)) return true;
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

  const lead = "(?:^|[;&|()\\\\n" + "__BACKTICK__" + "\\\\\\"' ])\\\\s*";
  const wrappers = "(?:(?:sudo|pkexec|doas|command|env)\\\\s+(?:-[^\\\\s]+\\\\s+)*)*";
  const binaryPath = "(?:\\\\/usr\\\\/(?:s)?bin\\\\/|\\\\/s?bin\\\\/)?";
  const direct = new RegExp(lead + wrappers + binaryPath + "(?:reboot|poweroff|halt|shutdown)\\\\b", "i");
  const serviceManager = /\\\\b(?:systemctl|loginctl)\\\\s+(?:--no-block\\\\s+)?(?:reboot|poweroff|halt)\\\\b/i;
  const initPower = new RegExp(lead + "(?:sudo\\\\s+)?(?:init|telinit)\\\\s+(?:0|6)\\\\b", "i");
  const desktopPower = /\\\\bgnome-session-quit\\\\b[^;&|\\\\n]*(?:--reboot|--power-off)\\\\b/i;
  const dbusPower = /\\\\b(?:dbus-send|busctl|qdbus)\\\\b[^;&|\\\\n]*(?:org\\\\.freedesktop\\\\.login1|login1)[^;&|\\\\n]*(?:Reboot|PowerOff|Halt)\\\\b/i;
  return direct.test(command) || serviceManager.test(command) || initPower.test(command)
    || desktopPower.test(command) || dbusPower.test(command);
}'''
new_rm = new_rm.replace("__BACKTICK__", tick)
s = s[:start] + new_rm + s[end:]

def replace_line(prefix, new_line):
    global s
    lines = s.splitlines()
    matches = [i for i, line in enumerate(lines) if line.startswith(prefix)]
    if len(matches) != 1:
        raise RuntimeError("expected one line for prefix " + prefix + ", found " + str(len(matches)))
    lines[matches[0]] = new_line
    s = "\n".join(lines) + ("\n" if s.endswith("\n") else "")

replace_line(
    '  { category: "disk_format_or_partition",',
    r'  { category: "disk_format_or_partition", re: /\b(?:mkfs(?:\.[a-z0-9_+-]+)?|wipefs|fdisk|sfdisk|cfdisk|parted|gparted|mkswap|shred|blkdiscard|sgdisk|gdisk)\b|\bnvme\s+(?:format|sanitize)\b|\bhdparm\s+--security-erase\b/i },'
)
replace_line(
    '  { category: "disk_raw_write",',
    r'  { category: "disk_raw_write", re: /\bdd\b[^;&|\n]*\bof\s*=\s*\/dev\/(?:sd[a-z0-9]*|nvme[0-9a-z]*|vd[a-z0-9]*|hd[a-z0-9]*|loop[0-9]*|mmcblk[0-9a-z]*|dm-[0-9]+|md[0-9]+)/i|(?:>|\btee\s+(?:-a\s+)?|\bcat\s+[^;&|\n]*>)\s*\/dev\/(?:sd[a-z0-9]*|nvme[0-9a-z]*|vd[a-z0-9]*|hd[a-z0-9]*|loop[0-9]*|mmcblk[0-9a-z]*|dm-[0-9]+|md[0-9]+)/i },'
)
replace_line(
    '  { category: "bios_firmware_destructive",',
    r'  { category: "bios_firmware_destructive", re: /\bflashrom\b|\bfwupdmgr\s+(?:update|install|downgrade|activate|reinstall)\b|\befibootmgr\b[^;&|\n]*(?:-B|--delete-bootnum|-O|--delete-bootorder|-c|--create|-o|--bootorder)|\b(?:grub-install|grub-mkconfig|update-grub)\b|\bbootctl\s+(?:install|update)\b|\bmokutil\s+--disable-validation\b|(?:>|\btee\s+)[^\n]*\/(?:boot|efi)(?:\/|\s|$)|(?:rm\b|>)[^\n]*\/sys\/firmware\/efi/i },'
)

guard_re = re.compile(
    r'(?m)^    if \(isCatastrophicRm\(cmd\)\) \{\n.*?\n    \}\n'
    r'    for \(const rule of PROTECTED_SHELL_PATTERNS\) \{\n.*?\n    \}',
    re.S
)
new_guard = '''    if (isDestructiveFileRemoval(cmd)) {
      return { blocked: true, category: "destructive_file_removal", message: "File deletion commands (rm/unlink/rmdir/find -delete/git clean --force) are blocked by ULTRON safety policy." };
    }
    for (const rule of PROTECTED_SHELL_PATTERNS) {
      if (!AUTONOMOUS_BLOCKED_SHELL_CATEGORIES.has(rule.category) || !rule.re.test(cmd)) continue;
      return { blocked: true, category: rule.category, message: "Command blocked by ULTRON drive/boot/firmware safety guard (" + rule.category + ")." };
    }'''
s, n = guard_re.subn(new_guard, s, count=1)
if n != 1: raise RuntimeError("protected shell guard block replacement count " + str(n))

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
power_block = role_anchor + '''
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
if s.count(role_anchor) != 1: raise RuntimeError("role policy insertion anchor mismatch")
s = s.replace(role_anchor, power_block)

old_dry = '''  if (safeArgs.dryRun === true && !L3_ALLOWLISTED_TOOLS.has(tool)) {
    return "L0";
  }'''
new_dry = '''  const dryRunIsImplemented = safeArgs.dryRun === true && (
    tool === "run_shell_command" ||
    (tool === "terminal_session" && action === "start")
  );
  if (dryRunIsImplemented) return "L0";'''
if s.count(old_dry) != 1: raise RuntimeError("dryRun blanket risk downgrade not found")
s = s.replace(old_dry, new_dry)

p.write_text(s)
print("EDIT policy-engine.mjs: deletion, disk/boot and reboot approval policy")
print("DONE")

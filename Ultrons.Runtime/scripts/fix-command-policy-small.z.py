from pathlib import Path
p = Path("/home/arun/ultron/Ultrons.Security/policy/policy-engine.mjs")
s = p.read_text()
start = s.index("function isDestructiveFileRemoval(cmd) {")
end = s.index("\n\nconst PROTECTED_SHELL_PATTERNS", start)
helpers = r'''function isDestructiveFileRemoval(cmd) {
  const text = String(cmd || "");
  const commandLead = /(?:^|[;&|()\n])\s*(?:(?:sudo|pkexec|doas|command|env)\s+(?:-[^\s]+\s+)*)*(?:[^\s/]+\/)*(?:rm|unlink|rmdir)\b/i;
  if (commandLead.test(text)) return true;
  if (/\bxargs\b[^;&|\n]*\s(?:rm|unlink|rmdir)\b/i.test(text)) return true;
  if (/\bfind\b[^;&|\n]*\s-delete\b/i.test(text)) return true;
  if (/\bfind\b[^;&|\n]*\s-exec(?:dir)?\s+[^;&|\n]*(?:rm|unlink|rmdir)\b/i.test(text)) return true;
  if (/\bgit\s+clean\b[^;&|\n]*(?:\s-[a-z]*f[a-z]*|\s--force)\b/i.test(text)) return true;
  if (/\b(?:bash|sh|zsh|dash)\s+-c\s+["'][\s\S]*?(?:^|[;&|]\s*)(?:sudo\s+)?(?:rm|unlink|rmdir)\b/i.test(text)) return true;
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

  const direct = /(?:^|[;&|()\n])\s*(?:(?:sudo|pkexec|doas|command|env)\s+(?:-[^\s]+\s+)*)*(?:\/usr\/(?:s)?bin\/|\/s?bin\/)?(?:reboot|poweroff|halt|shutdown)\b/i;
  const quoted = /[\x60'"]\s*(?:(?:sudo|pkexec|doas)\s+)*(?:\/usr\/(?:s)?bin\/|\/s?bin\/)?(?:reboot|poweroff|halt|shutdown)\b/i;
  const serviceManager = /\b(?:systemctl|loginctl)\s+(?:--no-block\s+)?(?:reboot|poweroff|halt)\b/i;
  const initPower = /(?:^|[;&|()\n])\s*(?:sudo\s+)?(?:init|telinit)\s+(?:0|6)\b/i;
  const desktopPower = /\bgnome-session-quit\b[^;&|\n]*(?:--reboot|--power-off)\b/i;
  const dbusPower = /\b(?:dbus-send|busctl|qdbus)\b[^;&|\n]*(?:org\.freedesktop\.login1|login1)[^;&|\n]*(?:Reboot|PowerOff|Halt)\b/i;
  return direct.test(command) || quoted.test(command) || serviceManager.test(command)
    || initPower.test(command) || desktopPower.test(command) || dbusPower.test(command);
}'''
p.write_text(s[:start] + helpers + s[end:])
print("Replaced malformed helper block with syntax-safe functions.")

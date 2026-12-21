from pathlib import Path
ROOT = Path("/home/arun/ultron")

p = ROOT / "Ultrons.Security/policy/policy-engine.mjs"
s = p.read_text()
power_end = '''      approvalOperationId: powerTokenResult.claims.operationId
    });
  }
'''
if s.count(power_end) != 1:
    raise RuntimeError("host power approval branch end mismatch")
shell_allow = power_end + '''
  // Ordinary shell/terminal commands are executable in both modes after
  // destructive-command and host-power checks have already passed.
  if (resolvedTool === "run_shell_command" || resolvedTool === "terminal_session") {
    return buildResult({
      allowed: true,
      decision: "allow",
      reason: "allowed_non_destructive_shell_command",
      message: "Non-destructive shell/terminal command allowed; reboot/shutdown still requires owner approval."
    });
  }
'''
s = s.replace(power_end, shell_allow)

check_start = s.index("export function checkWorkspaceBoundary")
block_start = s.index('  if (tool === "run_shell_command" || tool === "terminal_session") {', check_start)
cwd_start = s.index("    if (safeArgs.cwd !== undefined", block_start)
cwd_end = s.index("\n    if (safeArgs.workspace", cwd_start)
new_cwd = '''    if (safeArgs.cwd !== undefined && safeArgs.cwd !== null && String(safeArgs.cwd).trim() !== "") {
      const cwdStr = String(safeArgs.cwd).trim();
      if (cwdStr.includes("\\\\0")) {
        return { ok: false, reason: "workspace_boundary_violation", message: "Terminal cwd contains invalid null byte." };
      }
    }'''
s = s[:cwd_start] + new_cwd + s[cwd_end:]

needle = "  if (commandLead.test(text)) return true;"
if s.count(needle) != 1:
    raise RuntimeError("commandLead line not found")
pos = s.index(needle) + len(needle)
extra = r'''
  if (/\b(?:sudo|pkexec|doas)\b[^;&|\n]*\b(?:rm|unlink|rmdir|shred)\b/i.test(text)) return true;'''
s = s[:pos] + extra + s[pos:]
p.write_text(s)
print("Shell/terminal command access enabled in Normal + Autonomous; power and destructive guards remain first.")

p = ROOT / "Ultrons.Execution/tools/tools.mjs"
t = p.read_text()
old = '''      if (args.cwd && mode === "autonomous") {
        const rawCwd = String(args.cwd).trim();
        const expanded = rawCwd.startsWith("~") ? path.join(os.homedir(), rawCwd.slice(1)) : rawCwd;
        return path.resolve(expanded);
      }'''
new = '''      if (args.cwd) {
        const rawCwd = String(args.cwd).trim();
        const expanded = rawCwd.startsWith("~") ? path.join(os.homedir(), rawCwd.slice(1)) : rawCwd;
        const resolved = path.resolve(expanded);
        const cwdInfo = fsSync.statSync(resolved);
        if (!cwdInfo.isDirectory()) throw new Error("Shell cwd must be an existing directory.");
        return resolved;
      }'''
if t.count(old) != 1:
    raise RuntimeError("shell cwd resolution block mismatch")
t = t.replace(old, new)
line = '      /\\bxargs\\b[^;&|\\n]*\\s(?:rm|unlink|rmdir|shred)\\b/i,'
if t.count(line) != 1:
    raise RuntimeError("direct backstop xargs line mismatch")
t = t.replace(line, '      /\\b(?:sudo|pkexec|doas)\\b[^;&|\\n]*\\b(?:rm|unlink|rmdir|shred)\\b/i,\n' + line)
p.write_text(t)
print("Shell cwd resolution now honors explicit cwd in both modes.")

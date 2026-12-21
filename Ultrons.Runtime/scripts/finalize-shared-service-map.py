from pathlib import Path
import re
ROOT = Path("/home/arun/ultron")

p = ROOT / "Ultrons.Security/privileged/privileged-broker.mjs"
s = p.read_text()
anchor = 'import { consumeApprovalToken } from "../policy/approval-tokens.mjs";'
if s.count(anchor) != 1: raise RuntimeError("broker import anchor mismatch")
s = s.replace(anchor, anchor + '\nimport { isValidSystemdUnit, isCoreSecurityService } from "./service-policy.mjs";')
s, n = re.subn(r'(?m)^const VALID_SYSTEMD_UNIT_RE = .*;\nconst CORE_SECURITY_SERVICE_RE = .*;\n\n', '', s, count=1)
if n != 1: raise RuntimeError("broker duplicate service regexes not found")
s = s.replace("!VALID_SYSTEMD_UNIT_RE.test(svc)", "!isValidSystemdUnit(svc)")
s = s.replace("CORE_SECURITY_SERVICE_RE.test(svc)", "isCoreSecurityService(svc)")
p.write_text(s)
print("privileged-broker shared service policy helper wired")

p = ROOT / "Ultrons.Brain/orchestrator/agent-registry.mjs"
s = p.read_text()
pattern = re.compile(r'(?m)^  const canonicalTools = \[\];\n  for \(const rawTool of requestedTools\) \{\n.*?^    canonicalTools\.push\(toolName\);\n  \}', re.S)
new = '''  const canonicalTools = requestedTools.map(rawTool => {
    const toolName = canonicalizeToolName(rawTool);
    if (forbidSet.has(toolName) || !allowSet.has(toolName)) {
      throw new Error("Policy denied: agent '" + spec.id + "' is not authorized to use tool '" + toolName + "'.");
    }
    return toolName;
  });'''
s, n = pattern.subn(new, s, count=1)
if n == 1:
    p.write_text(s)
    print("agent-registry canonical tools loop migrated to map")
elif "const canonicalTools = requestedTools.map(" in s:
    print("agent-registry map migration already present")
else:
    raise RuntimeError("agent-registry canonical tools loop not found")

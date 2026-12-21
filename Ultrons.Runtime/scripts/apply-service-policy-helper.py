from pathlib import Path
import re
ROOT = Path("/home/arun/ultron")

p = ROOT / "Ultrons.Security/policy/policy-engine.mjs"
s = p.read_text()
anchor = 'import { computeArgsHash, verifyApprovalToken, consumeApprovalToken } from "./approval-tokens.mjs";'
assert s.count(anchor) == 1, "policy engine import anchor mismatch"
s = s.replace(anchor, anchor + '\nimport { isValidSystemdUnit, isCoreSecurityService } from "../privileged/service-policy.mjs";')
s, n = re.subn(r'(?m)^const VALID_SYSTEMD_UNIT_RE = .*;\nconst CORE_SECURITY_SERVICE_RE = .*;\n', '', s)
assert n == 1, "policy regex definitions count " + str(n)
s = s.replace('!VALID_SYSTEMD_UNIT_RE.test(svc)', '!isValidSystemdUnit(svc)')
s = s.replace('CORE_SECURITY_SERVICE_RE.test(svc)', 'isCoreSecurityService(svc)')
s, n1 = re.subn(r'(?m)^const ALLOWLISTED_AUTONOMOUS_ELEVATED_BINS = new Set\(\[\n(?:.*\n)*?\]\);\n', '', s, count=1)
s, n2 = re.subn(r'(?m)^function isAllowlistedElevatedCommand\(cmd\) \{\n(?:.*\n)*?^\}\n\n', '', s, count=1)
assert n2 == 1, "unused elevated command helper not found"
p.write_text(s)
print("EDIT policy-engine.mjs; dead allowlist removed", n1, n2)

p = ROOT / "Ultrons.Security/privileged/privileged-broker.mjs"
s = p.read_text()
anchor = 'import { consumeApprovalToken } from "../policy/approval-tokens.mjs";'
assert s.count(anchor) == 1, "broker import anchor mismatch"
s = s.replace(anchor, anchor + '\nimport { isValidSystemdUnit, isCoreSecurityService } from "./service-policy.mjs";')
s, n = re.subn(r'(?m)^const VALID_SYSTEMD_UNIT_RE = .*;\nconst CORE_SECURITY_SERVICE_RE = .*;\n\n', '', s)
assert n == 1, "broker regex definitions count " + str(n)
s = s.replace('!VALID_SYSTEMD_UNIT_RE.test(svc)', '!isValidSystemdUnit(svc)')
s = s.replace('CORE_SECURITY_SERVICE_RE.test(svc)', 'isCoreSecurityService(svc)')
p.write_text(s)
print("EDIT privileged-broker.mjs")

p = ROOT / "Ultrons.Brain/orchestrator/agent-registry.mjs"
s = p.read_text()
tick = chr(96)
old = '''  const canonicalTools = [];
  for (const rawTool of requestedTools) {
    const toolName = canonicalizeToolName(rawTool);
    if (forbidSet.has(toolName) || !allowSet.has(toolName)) {
      throw new Error(''' + tick + '''Policy denied: agent ''' + "'" + '''$''' + '''{spec.id}''' + "''' " + '''is not authorized to use tool ''' + "'" + '''$''' + '''{toolName}''' + "'''." + tick + ''');
    }
    canonicalTools.push(toolName);
  }'''
new = '''  const canonicalTools = requestedTools.map(rawTool => {
    const toolName = canonicalizeToolName(rawTool);
    if (forbidSet.has(toolName) || !allowSet.has(toolName)) {
      throw new Error("Policy denied: agent '" + spec.id + "' is not authorized to use tool '" + toolName + "'.");
    }
    return toolName;
  });'''
if s.count(old) != 1:
    # Construct exact old string robustly, avoiding JS template interpolation.
    prefix = "  const canonicalTools = [];\n  for (const rawTool of requestedTools) {\n    const toolName = canonicalizeToolName(rawTool);\n    if (forbidSet.has(toolName) || !allowSet.has(toolName)) {\n      throw new Error(" + tick
    middle = "Policy denied: agent '" + "$" + "{spec.id}' is not authorized to use tool '" + "$" + "{toolName}'."
    suffix = tick + ");\n    }\n    canonicalTools.push(toolName);\n  }"
    old = prefix + middle + suffix
assert s.count(old) == 1, "canonical tools loop not found"
p.write_text(s.replace(old, new))
print("EDIT agent-registry.mjs")
print("DONE")

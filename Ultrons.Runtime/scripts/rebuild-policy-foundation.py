from pathlib import Path
p = Path("/home/arun/ultron/Ultrons.Security/policy/policy-engine.mjs")
s = p.read_text()

def rep(old, new):
    global s
    n = s.count(old)
    if n != 1:
        raise RuntimeError("Expected one occurrence, got " + str(n) + ": " + old[:70])
    s = s.replace(old, new)

rep('''  getPrimaryAgentPolicy,
  RISK_LEVEL_RANK
''', '''  getPrimaryAgentPolicy,
  CANONICAL_TOOL_ALIASES,
  RISK_LEVEL_RANK
''')
rep('''import { computeArgsHash, verifyApprovalToken, consumeApprovalToken } from "./approval-tokens.mjs";''',
    '''import { computeArgsHash, verifyApprovalToken, consumeApprovalToken } from "./approval-tokens.mjs";
import { isValidSystemdUnit, isCoreSecurityService } from "../privileged/service-policy.mjs";''')

start = s.index("const LEGACY_TOOL_ALIASES = Object.freeze({")
end = s.index("\n\nconst L0_TOOLS", start)
s = s[:start] + "const LEGACY_TOOL_ALIASES = CANONICAL_TOOL_ALIASES;" + s[end:]

rep('''const NON_SPECIALIST_ACTORS = new Set([
  "", "assistant", "owner", "ultron", "ultron-autonomous", "runtime", "interactive", "interactive_orchestrator"
]);''',
'''const NON_SPECIALIST_ACTORS = new Set([
  "assistant", "owner", "runtime", "interactive", "interactive_orchestrator"
]);''')
rep('''    } catch {
      return { ok: true };
    }
  }
  const allowSet = new Set(spec.allowedTools || []);''',
'''    } catch {
      return {
        ok: false,
        reason: "unknown_actor_role",
        message: "Unknown actor role '" + (raw || "empty") + "' is not authorized by Central Policy."
      };
    }
  }
  const allowSet = new Set(spec.allowedTools || []);''')
rep('''  if (RISK_LEVEL_RANK[riskLevel] > RISK_LEVEL_RANK[spec.maxRiskLevel] && riskLevel === "L3" && !["system", "agent:jarvis"].includes(spec.id)) {''',
'''  const l3PrivilegedRoles = new Set(["system", "jarvis"]);
  if (RISK_LEVEL_RANK[riskLevel] > RISK_LEVEL_RANK[spec.maxRiskLevel] && riskLevel === "L3" && !l3PrivilegedRoles.has(String(spec.id || "").toLowerCase())) {''')

rep('''const VALID_SYSTEMD_UNIT_RE = /^[a-zA-Z0-9@_.:-]+(?:\\.(?:service|socket|timer|target))?$/;
const CORE_SECURITY_SERVICE_RE = /^(?:ufw|firewalld|nftables|iptables|apparmor|fail2ban|ssh|sshd)(?:\\.service)?$/i;
''', "")
rep("!VALID_SYSTEMD_UNIT_RE.test(svc)", "!isValidSystemdUnit(svc)")
rep("CORE_SECURITY_SERVICE_RE.test(svc)", "isCoreSecurityService(svc)")

p.write_text(s)
print("Actor, aliases and service-policy sharing restored.")

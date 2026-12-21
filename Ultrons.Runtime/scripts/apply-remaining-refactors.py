from pathlib import Path

ROOT = Path("/home/arun/ultron")

def edit(rel, old, new, expected=1):
    p = ROOT / rel
    s = p.read_text()
    count = s.count(old)
    if count != expected:
        raise RuntimeError(f"{rel}: expected {expected} matches, found {count} for {old[:90]!r}")
    p.write_text(s.replace(old, new))
    print(f"EDIT {rel}: {count}")

(ROOT / "Ultrons.Brain/orchestrator/json-utils.mjs").write_text(
'''export function extractBalancedJsonCandidates(text, { includeArrays = true } = {}) {
  const source = String(text || "");
  const candidates = [];
  let index = 0;
  while (index < source.length) {
    const opener = source[index];
    if (opener !== "{" && (includeArrays !== true || opener !== "[")) {
      index++;
      continue;
    }
    const closer = opener === "{" ? "}" : "]";
    let depth = 0;
    let inString = false;
    let escaped = false;
    let matchedEnd = -1;
    for (let cursor = index; cursor < source.length; cursor++) {
      const char = source[cursor];
      if (inString) {
        if (escaped) escaped = false;
        else if (char === "\\\\") escaped = true;
        else if (char === '"') inString = false;
        continue;
      }
      if (char === '"') {
        inString = true;
        continue;
      }
      if (char === opener) depth++;
      else if (char === closer) {
        depth--;
        if (depth === 0) {
          matchedEnd = cursor;
          break;
        }
      }
    }
    if (matchedEnd >= 0) {
      candidates.push(source.slice(index, matchedEnd + 1));
      index = matchedEnd + 1;
    } else {
      index++;
    }
  }
  return candidates;
}
''')

(ROOT / "Ultrons.Execution/system/json-utils.mjs").write_text(
'''export function parseJsonSafe(raw, fallback) {
  try {
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

export function parseJsonOutput(raw, fallback = []) {
  if (!raw) return fallback;
  try {
    const parsed = JSON.parse(raw);
    return parsed === null ? fallback : parsed;
  } catch {
    return fallback;
  }
}

export function parseJsonOrNull(raw) {
  if (typeof raw !== "string") return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}
''')

edit(
    "Ultrons.Execution/missions/mission-supervisor.mjs",
    'import { getExecutionModeSync, isKillSwitchActiveSync } from "../../Ultrons.Security/policy/mode-store.mjs";',
    'import { getExecutionModeSync, isKillSwitchActiveSync } from "../../Ultrons.Security/policy/mode-store.mjs";\nimport { parseJsonSafe } from "../system/json-utils.mjs";'
)
edit(
    "Ultrons.Execution/missions/mission-supervisor.mjs",
    '''function isKillSwitchActive() {
  return fsSync.existsSync(path.join(DATA_ROOT, "KILL_SWITCH"));
}

function parseJsonSafe(raw, fallback) {
  try {
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}''',
    '''const isKillSwitchActive = () => isKillSwitchActiveSync();'''
)

edit(
    "Ultrons.Brain/orchestrator/agents.mjs",
    'import { validateGoalDag } from "./goal-dag-planner.mjs";',
    'import { validateGoalDag } from "./goal-dag-planner.mjs";\nimport { extractBalancedJsonCandidates } from "./json-utils.mjs";'
)
agents = ROOT / "Ultrons.Brain/orchestrator/agents.mjs"
asrc = agents.read_text()
old_scanner = '''function extractBalancedJsonCandidates(text) {
  const s = String(text || "");
  const out = [];
  let i = 0;
  while (i < s.length) {
    const ch = s[i];
    if (ch !== "{" && ch !== "[") {
      i++;
      continue;
    }
    const close = ch === "{" ? "}" : "]";
    let depth = 0;
    let inStr = false;
    let esc = false;
    let matchedEnd = -1;
    for (let j = i; j < s.length; j++) {
      const c = s[j];
      if (inStr) {
        if (esc) esc = false;
        else if (c === "\\\\") esc = true;
        else if (c === '"') inStr = false;
        continue;
      }
      if (c === '"') { inStr = true; continue; }
      if (c === ch) depth++;
      else if (c === close) {
        depth--;
        if (depth === 0) {
          matchedEnd = j;
          break;
        }
      }
    }
    if (matchedEnd !== -1) {
      out.push(s.slice(i, matchedEnd + 1));
      i = matchedEnd + 1;
    } else {
      i++;
    }
  }
  return out;
}

'''
if asrc.count(old_scanner) != 1:
    raise RuntimeError(f"agents scanner count {asrc.count(old_scanner)}")
agents.write_text(asrc.replace(old_scanner, ""))
print("EDIT agents.mjs: scanner consolidated")

edit(
    "Ultrons.Brain/orchestrator/goal-dag-planner.mjs",
    'const HIGH_RISK_TEXT = /',
    'import { extractBalancedJsonCandidates } from "./json-utils.mjs";\n\nconst HIGH_RISK_TEXT = /'
)
dag = ROOT / "Ultrons.Brain/orchestrator/goal-dag-planner.mjs"
dsrc = dag.read_text()
start = dsrc.index("function balancedJsonCandidates(input) {")
end = dsrc.index("\n\nexport function parseGoalPlanPayload", start)
dsrc = dsrc[:start] + dsrc[end+2:]
old_call = 'for (const candidate of balancedJsonCandidates(payload)) {'
bt = chr(96) * 3
new_call = 'const text = String(payload || "").replace(/^' + bt + '(?:json)?\\\\s*/i, "").replace(/\\\\s*' + bt + '$/, "").trim();\n  for (const candidate of extractBalancedJsonCandidates(text, { includeArrays: false })) {'
if dsrc.count(old_call) != 1:
    raise RuntimeError("DAG scanner call count mismatch")
dag.write_text(dsrc.replace(old_call, new_call))
print("EDIT goal-dag-planner.mjs: scanner consolidated")

edit(
    "Ultrons.Execution/engines/native-fast/index.mjs",
    '''function parseJsonOrNull(raw) {
  if (typeof raw !== "string") return null;
  try { return JSON.parse(raw); } catch { return null; }
}''',
    'import { parseJsonOrNull } from "../../system/json-utils.mjs";'
)
edit(
    "Ultrons.Execution/system/linux-manager.mjs",
    '''function parseJsonOutput(raw, fallback = []) {
  if (!raw) return fallback;
  try {
    const parsed = JSON.parse(raw);
    return parsed === null ? fallback : parsed;
  } catch {
    return fallback;
  }
}''',
    'import { parseJsonOutput } from "./json-utils.mjs";'
)

eco = ROOT / "Ultrons.Brain/orchestrator/ecosystem-mission.mjs"
esrc = eco.read_text()
block = '''  if (!agentRuntimeManager.initialized) {
    await agentRuntimeManager.initAgentMemoryConnections();
    agentRuntimeManager.startAgentEventListeners();
    await agentRuntimeManager.runReadinessChecks({ probes });
  }'''
if esrc.count(block) != 3:
    raise RuntimeError(f"ecosystem init block count {esrc.count(block)}")
anchor = '''const notifyMissionAgent = (missionId, source, target, event, taskId, status, payload, artifactRef = "") =>
  publishAgentMessage({
    mission_id: missionId, source_agent: source, target_agent: target,
    event, task_id: taskId, status, ...(artifactRef ? { artifact_ref: artifactRef } : {}), payload
  });'''
if esrc.count(anchor) != 1:
    raise RuntimeError("ecosystem helper insertion anchor mismatch")
esrc = esrc.replace(anchor, anchor + '''

async function ensureAgentRuntimeReady(probes = {}) {
  if (agentRuntimeManager.initialized) return;
  await agentRuntimeManager.initAgentMemoryConnections();
  agentRuntimeManager.startAgentEventListeners();
  await agentRuntimeManager.runReadinessChecks({ probes });
}''')
esrc = esrc.replace(block, '  await ensureAgentRuntimeReady(probes);')
eco.write_text(esrc)
print("EDIT ecosystem-mission.mjs: consolidated runtime initializer")
print("DONE")

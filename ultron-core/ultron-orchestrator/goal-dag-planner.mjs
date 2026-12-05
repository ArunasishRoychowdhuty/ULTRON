const NODE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const ALLOWED_ROLES = new Set(["planner", "researcher", "windows_agent", "engineer", "reviewer", "verifier", "recovery", "learning", "security", "orchestrator"]);
const ALLOWED_KINDS = new Set(["profile_check", "browse", "draft", "analyze", "os_action", "code", "verify", "wait"]);
const ALLOWED_RISK = new Set(["L0", "L1", "L2", "L3"]);
const HIGH_RISK_TEXT = /\b(delete|remove|overwrite|submit|send|purchase|pay|install|uninstall|credential|password|account|transfer|publish|deploy|administrator|admin|privileged|registry|driver|service|firewall|security setting)\b|মুছ|ডিলিট|ইনস্টল|পেমেন্ট|পাসওয়ার্ড|অ্যাকাউন্ট|সাবমিট|পাঠা|প্রকাশ/iu;

function balancedJsonCandidates(input) {
  const text = String(input || "").replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "").trim();
  const result = [];
  for (let start = 0; start < text.length; start++) {
    if (text[start] !== "{") continue;
    let depth = 0, string = false, escaped = false;
    for (let i = start; i < text.length; i++) {
      const c = text[i];
      if (string) {
        if (escaped) escaped = false;
        else if (c === "\\") escaped = true;
        else if (c === '"') string = false;
        continue;
      }
      if (c === '"') string = true;
      else if (c === "{") depth++;
      else if (c === "}" && --depth === 0) {
        result.push(text.slice(start, i + 1));
        start = i;
        break;
      }
    }
  }
  return result;
}

export function parseGoalPlanPayload(payload) {
  if (payload && typeof payload === "object" && !Array.isArray(payload)) return payload;
  for (const candidate of balancedJsonCandidates(payload)) {
    try {
      const parsed = JSON.parse(candidate);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed;
    } catch { /* try the next balanced JSON object */ }
  }
  throw new Error("Planner did not return a valid JSON object.");
}

export function validateGoalDag(payload, { maxNodes = 12 } = {}) {
  const data = parseGoalPlanPayload(payload);
  if (!Array.isArray(data.nodes) || data.nodes.length < 1 || data.nodes.length > maxNodes) {
    throw new Error(`Goal plan must contain 1-${maxNodes} nodes.`);
  }
  const ids = new Set();
  const nodes = data.nodes.map((raw, index) => {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error(`Node ${index + 1} must be an object.`);
    const nodeId = String(raw.nodeId || "").trim();
    if (!NODE_ID_RE.test(nodeId) || ids.has(nodeId)) throw new Error(`Node ${index + 1} has an invalid or duplicate nodeId.`);
    ids.add(nodeId);
    const kind = String(raw.kind || "analyze").toLowerCase();
    const role = String(raw.role || (kind === "browse" ? "researcher" : kind === "os_action" ? "windows_agent" : "orchestrator")).toLowerCase();
    if (!ALLOWED_KINDS.has(kind)) throw new Error(`Node '${nodeId}' has unsupported kind '${kind}'.`);
    if (!ALLOWED_ROLES.has(role)) throw new Error(`Node '${nodeId}' has unsupported role '${role}'.`);
    const requestedRiskTier = String(raw.riskTier || "L1").toUpperCase();
    if (!ALLOWED_RISK.has(requestedRiskTier)) throw new Error(`Node '${nodeId}' has unsupported risk tier.`);
    const instruction = String(raw.instruction || raw.title || "").trim().slice(0, 1800);
    const highRisk = kind === "code" || HIGH_RISK_TEXT.test(`${raw.title || ""} ${instruction}`);
    const riskTier = highRisk && ["L0", "L1"].includes(requestedRiskTier) ? "L2" : requestedRiskTier;
    return {
      nodeId,
      title: String(raw.title || nodeId).trim().slice(0, 140),
      kind,
      role,
      riskTier,
      idempotent: raw.idempotent === true,
      approvalRequired: riskTier === "L2" || riskTier === "L3" || raw.approvalRequired === true,
      dependsOn: Array.isArray(raw.dependsOn) ? [...new Set(raw.dependsOn.map(String))] : [],
      preconditions: Array.isArray(raw.preconditions) ? raw.preconditions.map(x => String(x).slice(0, 200)).slice(0, 10) : [],
      postconditions: Array.isArray(raw.postconditions) ? raw.postconditions.map(x => String(x).slice(0, 200)).slice(0, 10) : [],
      instruction
    };
  });
  for (const node of nodes) {
    for (const dependency of node.dependsOn) {
      if (!ids.has(dependency)) throw new Error(`Node '${node.nodeId}' depends on unknown node '${dependency}'.`);
      if (dependency === node.nodeId) throw new Error(`Node '${node.nodeId}' cannot depend on itself.`);
    }
  }
  const indegree = new Map(nodes.map(node => [node.nodeId, node.dependsOn.length]));
  const queue = nodes.filter(node => indegree.get(node.nodeId) === 0).map(node => node.nodeId);
  let visited = 0;
  while (queue.length) {
    const id = queue.shift();
    visited++;
    for (const node of nodes) {
      if (!node.dependsOn.includes(id)) continue;
      const next = indegree.get(node.nodeId) - 1;
      indegree.set(node.nodeId, next);
      if (next === 0) queue.push(node.nodeId);
    }
  }
  if (visited !== nodes.length) throw new Error("Goal plan contains a dependency cycle.");
  return {
    goal: String(data.goal || "").trim().slice(0, 6000),
    summary: String(data.summary || "").trim().slice(0, 1200),
    nodes,
    planner: String(data.planner || "model").slice(0, 60),
    validated: true
  };
}

export function toMissionNodes(plan) {
  const validated = validateGoalDag(plan);
  return validated.nodes.map(node => ({
    nodeId: node.nodeId,
    title: node.title,
    role: node.role,
    dependsOn: node.dependsOn,
    idempotent: node.idempotent,
    preconditions: node.preconditions,
    postconditions: node.postconditions,
    riskTier: node.riskTier,
    approvalRequired: node.approvalRequired
  }));
}

import { randomUUID } from "node:crypto";
import {
  loadAgentRegistry,
  getAgentDefinition,
  listAgentDefinitions,
  authorizeRoleHandoff,
  normalizeRiskLevel,
  canonicalizeToolName,
  resolveAgentRole,
  LEGACY_ROLE_ALIASES,
  LEGACY_ROLE_MAP
} from "./agent-registry.mjs";

export { LEGACY_ROLE_ALIASES, LEGACY_ROLE_MAP, resolveAgentRole };

/**
 * Twelve-agent V2 Specialist Registry (10 core specialists + recovery + orchestrator),
 * dynamically loaded from Ultrons.Agents/profiles/ and bounded by Central Constitution/Policy.
 */
export const V2_SPECIALIST_AGENTS = Object.freeze({ ...loadAgentRegistry().roles });

export function resolveV2Agent(agentOrRole) {
  return getAgentDefinition(agentOrRole);
}

export function listV2SpecialistAgents() {
  return listAgentDefinitions();
}

/**
 * Central Policy Engine check for Structured Agent Handoff (PDF Section 2.1).
 * Delegates to agent-registry so no specialist can inherit or escalate tools, risk, or memory scope.
 */
export function authorizeAgentHandoff(handoff) {
  return authorizeRoleHandoff(handoff);
}

export function createAgentHandoff({
  task_id = `task-${randomUUID().slice(0, 8)}`,
  objective,
  assigned_agent,
  context_refs = [],
  constraints = [],
  allowed_tools = null,
  success_criteria = [],
  risk_level = null,
  timeout_seconds = null,
  memory_scope = null,
  inherit_from = null
} = {}) {
  const spec = resolveV2Agent(assigned_agent);
  const cleanObjective = String(objective || "").trim().slice(0, 4000);
  if (!cleanObjective) throw new Error("Handoff requires a non-empty objective.");

  const handoff = {
    task_id: String(task_id || "").trim().slice(0, 128),
    objective: cleanObjective,
    assigned_agent: spec.id,
    context_refs: Array.isArray(context_refs) ? context_refs.map(String).slice(0, 25) : [],
    constraints: Array.isArray(constraints) ? constraints.map(String).slice(0, 25) : [],
    allowed_tools: Array.isArray(allowed_tools) ? allowed_tools.map(t => canonicalizeToolName(String(t))) : [...spec.allowedTools],
    success_criteria: Array.isArray(success_criteria) ? success_criteria.map(String).slice(0, 20) : [],
    risk_level: normalizeRiskLevel(risk_level || spec.maxRiskLevel),
    timeout_seconds: Math.max(5, Math.min(Number(timeout_seconds) || spec.defaultTimeoutSeconds, spec.defaultTimeoutSeconds, 1800)),
    ...(memory_scope ? { memory_scope: String(memory_scope) } : {}),
    ...(inherit_from ? { inherit_from: String(inherit_from) } : {})
  };

  authorizeAgentHandoff(handoff);
  return handoff;
}

export function createHandoffResult(handoff, {
  execution_status = "completed",
  changed_files = [],
  evidence = [],
  verification_result = { verified: false },
  remaining_tasks = [],
  suggested_next_agent = null
} = {}) {
  const allowedStatuses = new Set(["completed", "failed", "blocked", "partial", "cancelled"]);
  const status = allowedStatuses.has(execution_status) ? execution_status : "failed";
  const nextAgent = suggested_next_agent ? resolveV2Agent(suggested_next_agent).id : null;
  return {
    task_id: handoff.task_id,
    assigned_agent: handoff.assigned_agent,
    execution_status: status,
    changed_files: Array.isArray(changed_files) ? changed_files.map(String).slice(0, 100) : [],
    evidence: Array.isArray(evidence) ? evidence.slice(0, 50) : [],
    verification_result: verification_result && typeof verification_result === "object"
      ? verification_result
      : { verified: Boolean(verification_result) },
    remaining_tasks: Array.isArray(remaining_tasks) ? remaining_tasks.map(String).slice(0, 25) : [],
    suggested_next_agent: nextAgent
  };
}

/**
 * Closed-Loop Execution Controller: Observe -> Plan -> Act -> Verify -> Recover (PDF Section 4).
 */
export async function runClosedLoopExecution({
  observe,
  plan,
  act,
  verify,
  recover = null,
  maxAttempts = 3,
  signal = null
} = {}) {
  if (typeof observe !== "function" || typeof plan !== "function" || typeof act !== "function" || typeof verify !== "function") {
    throw new TypeError("Closed-loop execution requires observe, plan, act, and verify handlers.");
  }

  const attempts = [];
  let recoveryHint = null;
  const limit = Math.max(1, Math.min(Number(maxAttempts) || 3, 6));

  for (let attempt = 1; attempt <= limit; attempt++) {
    if (signal?.aborted) throw signal.reason || new Error("Closed-loop execution aborted.");
    const observation = await observe({ attempt, recoveryHint, signal });
    const currentPlan = await plan({ attempt, observation, recoveryHint, signal });

    let actionResult = null;
    let actionError = null;
    try {
      actionResult = await act({ attempt, observation, plan: currentPlan, signal });
    } catch (err) {
      actionError = String(err?.message || err);
    }

    const verification = actionError
      ? { ok: false, reason: actionError }
      : await verify({ attempt, observation, plan: currentPlan, result: actionResult, signal });

    const verified = verification === true || verification?.ok === true;
    attempts.push({ attempt, observation, plan: currentPlan, result: actionResult, error: actionError, verification, verified });

    if (verified) {
      return { ok: true, attempts, finalResult: actionResult, verification };
    }

    if (attempt < limit && typeof recover === "function") {
      recoveryHint = await recover({ attempt, observation, plan: currentPlan, result: actionResult, error: actionError, verification, signal });
      if (recoveryHint?.abort) break;
    }
  }

  return {
    ok: false,
    attempts,
    finalResult: attempts[attempts.length - 1]?.result ?? null,
    verification: attempts[attempts.length - 1]?.verification ?? { ok: false, reason: "verification_failed" }
  };
}

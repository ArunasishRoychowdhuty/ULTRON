import os from "node:os";
import { randomUUID } from "node:crypto";
import { updateJson, logEvent } from "../../Ultrons.Memory/store/store.mjs";
import {
  getMemoryDb,
  appendAuditEntry,
  acquireMissionLease,
  renewMissionLease,
  releaseMissionLease,
  recordTaskTrace
} from "../../Ultrons.Memory/store/memory-db.mjs";
import { getExecutionModeSync, isKillSwitchActiveSync } from "../../Ultrons.Security/policy/mode-store.mjs";
import { parseJsonSafe } from "../system/json-utils.mjs";
import { resolveAgentRole, getAgentDefinition, normalizeRiskLevel, RISK_LEVEL_RANK } from "../../Ultrons.Brain/orchestrator/agent-registry.mjs";
import { recordEpisodicExperience, recordFailureExperience } from "../../Ultrons.Memory/store/memory-gateway.mjs";
import { getRecoveryStrategyCandidates, registerLearnedRecoveryStrategy, recordRecoveryOutcome } from "../../Ultrons.Brain/orchestrator/adaptive-recovery.mjs";

const activeAbortControllers = new Map();

export const DEFAULT_MISSION_BUDGETS = Object.freeze({
  maxRuntimeSeconds: 900,
  maxRetries: 8,
  // Keep the Ubuntu desktop, companion and a single local LLM responsive.
  // Existing missions are also clamped to this floor at execution time.
  minFreeRamMB: 1100,
  maxSubagents: 1
});

function nowIso() {
  return new Date().toISOString();
}

const isKillSwitchActive = () => isKillSwitchActiveSync();

function mapDagRow(row) {
  const checkpoint = parseJsonSafe(row.checkpoint_json, {});
  return {
    taskId: row.task_id,
    nodeId: row.node_id,
    title: row.title,
    role: row.role,
    dependsOn: parseJsonSafe(row.depends_on, []),
    status: row.status,
    idempotent: Boolean(checkpoint.idempotent),
    checkpoint,
    attempts: Number(row.attempts || 0),
    updatedAt: row.updated_at
  };
}

function mapMissionRow(row, dagNodes = []) {
  return {
    id: row.id,
    objective: row.objective,
    normalizedIntent: row.normalized_intent,
    taskType: row.task_type,
    workspace: row.workspace,
    mode: row.mode,
    riskTier: row.risk_tier,
    status: row.status,
    budgets: parseJsonSafe(row.budgets_json, DEFAULT_MISSION_BUDGETS),
    acceptanceChecks: parseJsonSafe(row.acceptance_json, []),
    evidence: parseJsonSafe(row.evidence_json, {}),
    checkpointId: row.checkpoint_id || "",
    error: row.error || "",
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    finishedAt: row.finished_at || "",
    dagNodes
  };
}

export function buildDefaultMissionNodes(taskType = "general", mode = "supervised") {
  const readOnly = mode === "read_only";
  return [
    {
      nodeId: "plan",
      title: "Planner",
      role: "planner",
      riskTier: "L0",
      dependsOn: [],
      idempotent: true,
      preconditions: ["objective_validated", "workspace_safe"],
      postconditions: ["ordered_plan_produced"]
    },
    {
      nodeId: "research",
      title: "Researcher",
      role: "researcher",
      riskTier: "L0",
      dependsOn: ["plan"],
      idempotent: true,
      preconditions: ["plan_completed"],
      postconditions: ["facts_and_risks_identified"]
    },
    {
      nodeId: "execute",
      title: "Engineer",
      role: "engineer",
      riskTier: readOnly ? "L0" : "L1",
      dependsOn: ["research"],
      idempotent: readOnly,
      preconditions: ["research_completed"],
      postconditions: [readOnly ? "read_only_analysis_produced" : "proposals_or_actions_staged"]
    },
    {
      nodeId: "review",
      title: "Reviewer",
      role: "security",
      riskTier: "L0",
      dependsOn: ["execute"],
      idempotent: true,
      preconditions: ["execute_completed"],
      postconditions: ["security_and_quality_reviewed"]
    },
    {
      nodeId: "verify",
      title: "Verifier",
      role: "verifier",
      riskTier: "L0",
      dependsOn: ["review"],
      idempotent: true,
      preconditions: ["review_completed"],
      postconditions: ["independent_postconditions_verified"]
    },
    {
      nodeId: "synthesize",
      title: "Synthesizer",
      role: "orchestrator",
      riskTier: "L0",
      dependsOn: ["verify"],
      idempotent: true,
      preconditions: ["verify_completed"],
      postconditions: ["evidence_backed_summary_recorded"]
    }
  ];
}

export function createMission({
  missionId = randomUUID(),
  objective,
  normalizedIntent = "",
  taskType = "general",
  workspace = "sample-project",
  mode = "supervised",
  riskTier = "L1",
  budgets = {},
  acceptanceChecks = [],
  nodes = null
}) {
  const db = getMemoryDb();
  const now = nowIso();
  const mergedBudgets = { ...DEFAULT_MISSION_BUDGETS, ...(budgets || {}) };
  const dagSpecs = Array.isArray(nodes) && nodes.length ? nodes : buildDefaultMissionNodes(taskType, mode);

  db.prepare(`
    INSERT OR IGNORE INTO missions
      (id, objective, normalized_intent, task_type, workspace, mode, risk_tier, status, budgets_json, acceptance_json, evidence_json, checkpoint_id, error, created_at, updated_at, finished_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, 'queued', ?, ?, '{}', ?, '', ?, ?, '')
  `).run(
    missionId,
    String(objective || ""),
    String(normalizedIntent || objective || "").slice(0, 500),
    String(taskType || "general"),
    String(workspace || "sample-project"),
    String(mode || "supervised"),
    String(riskTier || "L1"),
    JSON.stringify(mergedBudgets),
    JSON.stringify(Array.isArray(acceptanceChecks) ? acceptanceChecks : []),
    "chk-" + randomUUID().slice(0, 8),
    now,
    now
  );

  const insertNode = db.prepare(`
    INSERT OR IGNORE INTO task_dag (task_id, node_id, title, role, depends_on, status, checkpoint_json, attempts, updated_at)
    VALUES (?, ?, ?, ?, ?, 'pending', ?, 0, ?)
  `);
  for (const n of dagSpecs) {
    let defaultNodeRisk = riskTier || "L1";
    if (!n.riskTier) {
      try {
        const mappedRole = String(n.role || "").toLowerCase() === "security" ? "verifier" : String(n.role || "").toLowerCase() === "learning" ? "memory" : String(n.role || "orchestrator");
        const spec = getAgentDefinition(resolveAgentRole(mappedRole));
        if (RISK_LEVEL_RANK[defaultNodeRisk] > RISK_LEVEL_RANK[spec.maxRiskLevel]) {
          defaultNodeRisk = spec.maxRiskLevel;
        }
      } catch { /* synthetic test role */ }
    }
    const ck = {
      idempotent: Boolean(n.idempotent),
      deterministic: Boolean(n.deterministic),
      nonLlm: Boolean(n.nonLlm),
      preconditions: Array.isArray(n.preconditions) ? n.preconditions : [],
      postconditions: Array.isArray(n.postconditions) ? n.postconditions : [],
      kind: String(n.kind || "analyze").slice(0, 40),
      instruction: String(n.instruction || "").slice(0, 3000),
      personaId: String(n.personaId || "").trim().toUpperCase().slice(0, 32),
      riskTier: String(n.riskTier || defaultNodeRisk),
      approvalRequired: n.approvalRequired === true,
      output: null
    };
    insertNode.run(
      missionId,
      String(n.nodeId),
      String(n.title || n.nodeId),
      String(n.role || "orchestrator"),
      JSON.stringify(Array.isArray(n.dependsOn) ? n.dependsOn : []),
      JSON.stringify(ck),
      now
    );
  }

  appendAuditEntry({
    trustTier: riskTier,
    action: "mission_created",
    actor: "mission-supervisor",
    detail: { missionId, workspace, taskType, nodeCount: dagSpecs.length }
  });
  return getMission(missionId);
}

export function getMission(missionId) {
  const db = getMemoryDb();
  const row = db.prepare("SELECT * FROM missions WHERE id = ?").get(String(missionId));
  if (!row) return null;
  const dagRows = db.prepare("SELECT * FROM task_dag WHERE task_id = ? ORDER BY rowid ASC").all(String(missionId));
  return mapMissionRow(row, dagRows.map(mapDagRow));
}

export function listMissions(limit = 30) {
  const db = getMemoryDb();
  const safeLimit = Math.max(1, Math.min(Number(limit) || 30, 200));
  const rows = db.prepare("SELECT * FROM missions ORDER BY created_at DESC LIMIT ?").all(safeLimit);
  return rows.map(r => {
    const dagRows = db.prepare("SELECT * FROM task_dag WHERE task_id = ? ORDER BY rowid ASC").all(r.id);
    return mapMissionRow(r, dagRows.map(mapDagRow));
  });
}

export function saveNodeCheckpoint(missionId, nodeId, status, checkpointPatch = {}, { incrementAttempt = false } = {}) {
  const db = getMemoryDb();
  const now = nowIso();
  const existing = db.prepare("SELECT checkpoint_json FROM task_dag WHERE task_id = ? AND node_id = ?").get(String(missionId), String(nodeId));
  const prevCk = parseJsonSafe(existing?.checkpoint_json || "{}", {});
  const nextCk = { ...prevCk, ...(checkpointPatch || {}) };
  const checkpointId = "chk-" + randomUUID().slice(0, 8);

  if (incrementAttempt) {
    db.prepare(`
      UPDATE task_dag
      SET status = ?, checkpoint_json = ?, attempts = attempts + 1, updated_at = ?
      WHERE task_id = ? AND node_id = ?
    `).run(status, JSON.stringify(nextCk), now, String(missionId), String(nodeId));
  } else {
    db.prepare(`
      UPDATE task_dag
      SET status = ?, checkpoint_json = ?, updated_at = ?
      WHERE task_id = ? AND node_id = ?
    `).run(status, JSON.stringify(nextCk), now, String(missionId), String(nodeId));
  }

  db.prepare("UPDATE missions SET checkpoint_id = ?, updated_at = ? WHERE id = ?")
    .run(checkpointId, now, String(missionId));
  return { checkpointId, checkpoint: nextCk };
}

export function updateMissionStatus(missionId, status, patch = {}) {
  const db = getMemoryDb();
  const now = nowIso();
  const current = db.prepare("SELECT * FROM missions WHERE id = ?").get(String(missionId));
  if (!current) return null;
  if (current.status === "cancelled" && status !== "cancelled") {
    return getMission(missionId);
  }
  const nextEvidence = patch.evidence !== undefined
    ? JSON.stringify(patch.evidence)
    : current.evidence_json;
  const nextError = patch.error !== undefined ? String(patch.error) : current.error;
  const finishedAt = ["completed", "failed", "cancelled"].includes(status)
    ? (patch.finishedAt || now)
    : (patch.finishedAt !== undefined ? patch.finishedAt : current.finished_at);

  db.prepare(`
    UPDATE missions
    SET status = ?, evidence_json = ?, error = ?, updated_at = ?, finished_at = ?
    WHERE id = ?
  `).run(status, nextEvidence, nextError, now, finishedAt, String(missionId));
  return getMission(missionId);
}

async function syncMissionToTasksJson(mission) {
  if (!mission) return;
  await updateJson("tasks.json", { items: [] }, db => {
    const nodes = mission.dagNodes || [];
    const doneCount = nodes.filter(n => n.status === "completed").length;
    const progress = mission.status === "completed"
      ? 100
      : Math.min(95, nodes.length ? Math.round((doneCount / nodes.length) * 100) : 0);
    const stages = nodes.map(n => ({
      nodeId: n.nodeId,
      name: n.title,
      role: n.role,
      idempotent: n.idempotent,
      dependsOn: n.dependsOn,
      status: n.status,
      attempts: n.attempts,
      output: typeof n.checkpoint?.output === "string"
        ? n.checkpoint.output
        : (n.checkpoint?.summary || n.checkpoint?.error || ""),
      at: n.updatedAt
    }));
    const existing = db.items.find(x => x.id === mission.id);
    const target = existing || {
      id: mission.id,
      objective: mission.objective,
      taskType: mission.taskType,
      workspace: mission.workspace,
      proposals: [],
      createdAt: mission.createdAt
    };
    target.status = mission.status;
    target.progress = progress;
    target.checkpointId = mission.checkpointId;
    target.riskTier = mission.riskTier;
    target.stages = stages;
    target.dagNodes = nodes;
    if (mission.error) target.error = mission.error;
    else delete target.error;
    if (mission.evidence?.finalResult) target.result = mission.evidence.finalResult;
    if (Array.isArray(mission.evidence?.proposals)) target.proposals = mission.evidence.proposals;
    if (mission.finishedAt) target.finishedAt = mission.finishedAt;
    if (!existing) db.items.unshift(target);
    db.items = db.items.slice(0, 100);
    return db;
  }).catch(() => {});
}

/**
 * On startup, scan persisted missions for work left in-flight during a crash/reboot.
 * Non-idempotent interrupted nodes are paused as `reconciliation_required` so ULTRON never
 * blindly replays side effects.
 */
export async function reconcileInterruptedMissionsOnStartup() {
  const db = getMemoryDb();
  const activeRows = db.prepare(`
    SELECT * FROM missions
    WHERE status IN ('queued', 'planning', 'running', 'verifying', 'recovering', 'interrupted')
  `).all();
  const reconciled = [];
  const now = nowIso();

  for (const row of activeRows) {
    const dagRows = db.prepare("SELECT * FROM task_dag WHERE task_id = ? ORDER BY rowid ASC").all(row.id);
    const nodes = dagRows.map(mapDagRow);
    let needsReconciliation = false;
    let interruptedNode = null;

    for (const node of nodes) {
      if (node.status === "running" || node.status === "interrupted") {
        if (!node.idempotent) {
          needsReconciliation = true;
          interruptedNode = node.nodeId;
        }
        saveNodeCheckpoint(row.id, node.nodeId, "interrupted", {
          interruptedByRestartAt: now,
          previousStatus: node.status
        });
      }
    }

    const nextStatus = needsReconciliation ? "reconciliation_required" : "paused";
    const reason = needsReconciliation
      ? `Interrupted during non-idempotent node '${interruptedNode}'; owner reconciliation required before replay.`
      : "Interrupted before completion; safe to resume from last verified checkpoint.";
    const updated = updateMissionStatus(row.id, nextStatus, { error: reason });
    await syncMissionToTasksJson(updated);
    appendAuditEntry({
      trustTier: row.risk_tier || "L1",
      action: needsReconciliation ? "mission_reconciliation_required" : "mission_paused_for_resume",
      actor: "startup-reconciler",
      detail: { missionId: row.id, interruptedNode, previousStatus: row.status }
    });
    reconciled.push({ missionId: row.id, status: nextStatus, interruptedNode });
  }
  return reconciled;
}

export async function reconcileMissionNode(missionId, { decision = "confirm_completed", nodeId = "", note = "" } = {}) {
  const mission = getMission(missionId);
  if (!mission) throw new Error("Mission not found: " + missionId);

  const targetNode = nodeId
    ? mission.dagNodes.find(n => n.nodeId === nodeId)
    : mission.dagNodes.find(n => ["interrupted", "running", "failed"].includes(n.status));

  if (decision === "abort") {
    if (targetNode && targetNode.status !== "completed") {
      saveNodeCheckpoint(missionId, targetNode.nodeId, "failed", { abortedByOwner: true, note: String(note || "") });
    }
    const updated = updateMissionStatus(missionId, "cancelled", { error: note || "Cancelled during reconciliation by owner." });
    await syncMissionToTasksJson(updated);
    appendAuditEntry({ trustTier: mission.riskTier, action: "mission_reconcile_abort", actor: "owner", detail: { missionId, nodeId: targetNode?.nodeId || "" } });
    return updated;
  }

  if (!targetNode) throw new Error("No interrupted or failed node found to reconcile.");

  if (decision === "confirm_completed") {
    saveNodeCheckpoint(missionId, targetNode.nodeId, "completed", {
      reconciledAt: nowIso(),
      reconcileDecision: "confirm_completed",
      reconcileNote: String(note || "Owner verified external postcondition."),
      output: targetNode.checkpoint?.output || "Verified by owner reconciliation."
    });
    const updated = updateMissionStatus(missionId, "paused", { error: "" });
    await syncMissionToTasksJson(updated);
    appendAuditEntry({ trustTier: mission.riskTier, action: "mission_reconcile_confirmed", actor: "owner", detail: { missionId, nodeId: targetNode.nodeId } });
    return updated;
  }

  if (decision === "retry_node") {
    saveNodeCheckpoint(missionId, targetNode.nodeId, "pending", {
      reconciledAt: nowIso(),
      reconcileDecision: "retry_node",
      reconcileNote: String(note || "Owner authorized retry."),
      idempotentOverride: true
    });
    const updated = updateMissionStatus(missionId, "paused", { error: "" });
    await syncMissionToTasksJson(updated);
    appendAuditEntry({ trustTier: mission.riskTier, action: "mission_reconcile_retry_authorized", actor: "owner", detail: { missionId, nodeId: targetNode.nodeId } });
    return updated;
  }

  throw new Error("Unsupported reconciliation decision: " + decision);
}

export async function pauseMission(missionId, reason = "Paused by owner.") {
  const mission = getMission(missionId);
  if (!mission) throw new Error("Mission not found: " + missionId);
  if (["completed", "failed", "cancelled", "blocked"].includes(String(mission.status || "").toLowerCase())) {
    return mission;
  }
  const updated = updateMissionStatus(missionId, "paused", { error: String(reason || "Paused") });
  const controller = activeAbortControllers.get(String(missionId));
  if (controller && !controller.signal.aborted) {
    try { controller.abort(new Error(String(reason || "Mission paused by owner."))); } catch {}
  }
  await syncMissionToTasksJson(updated);
  appendAuditEntry({
    trustTier: mission.riskTier,
    action: "mission_paused",
    actor: "owner",
    detail: { missionId, reason }
  });
  return updated;
}

export async function cancelMission(missionId, reason = "Cancelled by owner.") {
  const mission = getMission(missionId);
  if (!mission) throw new Error("Mission not found: " + missionId);
  const updated = updateMissionStatus(missionId, "cancelled", { error: String(reason || "Cancelled") });
  const controller = activeAbortControllers.get(String(missionId));
  if (controller && !controller.signal.aborted) {
    try {
      controller.abort(new Error(String(reason || "Mission cancelled by owner.")));
    } catch {}
  }
  await syncMissionToTasksJson(updated);
  appendAuditEntry({ trustTier: mission.riskTier, action: "mission_cancelled", actor: "owner", detail: { missionId, reason } });
  return updated;
}


function applyReplannedDag(missionId, mission, proposedNodes) {
  if (!Array.isArray(proposedNodes) || proposedNodes.length < 1 || proposedNodes.length > 12) {
    throw new Error("Re-planned DAG must contain between 1 and 12 nodes.");
  }
  const completed = new Map((mission?.dagNodes || [])
    .filter(node => node.status === "completed")
    .map(node => [node.nodeId, node]));
  const allowedRoles = new Set(["planner", "research", "researcher", "reviewer", "verifier", "security", "learning", "memory", "vision", "recovery", "orchestrator"]);
  const ids = new Set(completed.keys());
  const pending = [];

  for (const raw of proposedNodes) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      throw new Error("Re-planned DAG contains an invalid node.");
    }
    const nodeId = String(raw.nodeId || "").trim();
    if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(nodeId)) {
      throw new Error("Re-planned DAG contains an invalid node ID.");
    }
    if (completed.has(nodeId)) continue;
    if (ids.has(nodeId)) throw new Error("Re-planned DAG contains a duplicate node ID: " + nodeId);
    ids.add(nodeId);
    const role = String(raw.role || "").toLowerCase();
    const riskTier = String(raw.riskTier || "L1").toUpperCase();
    const dependsOn = Array.isArray(raw.dependsOn) ? [...new Set(raw.dependsOn.map(String))] : [];
    if (!allowedRoles.has(role)) throw new Error("Re-planned node role is not eligible for automatic execution: " + role);
    if (raw.idempotent !== true || !["L0", "L1"].includes(riskTier) || raw.approvalRequired === true) {
      throw new Error("Automatic re-planning only accepts idempotent L0/L1 analysis tasks.");
    }
    pending.push({
      nodeId,
      title: String(raw.title || nodeId).trim().slice(0, 140),
      role,
      riskTier,
      dependsOn,
      preconditions: Array.isArray(raw.preconditions) ? raw.preconditions.map(String).slice(0, 10) : [],
      postconditions: Array.isArray(raw.postconditions) ? raw.postconditions.map(String).slice(0, 10) : []
    });
  }

  if (!pending.length) throw new Error("Re-planner returned no remaining executable nodes.");
  for (const node of pending) {
    for (const dependency of node.dependsOn) {
      if (!ids.has(dependency)) throw new Error("Re-planned node '" + node.nodeId + "' depends on unknown node '" + dependency + "'.");
      if (dependency === node.nodeId) throw new Error("Re-planned node cannot depend on itself.");
    }
  }

  const indegree = new Map(pending.map(node => [node.nodeId, node.dependsOn.filter(dep => !completed.has(dep)).length]));
  const queue = pending.filter(node => indegree.get(node.nodeId) === 0).map(node => node.nodeId);
  let visited = 0;
  while (queue.length) {
    const id = queue.shift();
    visited++;
    for (const node of pending) {
      if (!node.dependsOn.includes(id)) continue;
      const next = indegree.get(node.nodeId) - 1;
      indegree.set(node.nodeId, next);
      if (next === 0) queue.push(node.nodeId);
    }
  }
  if (visited !== pending.length) throw new Error("Re-planned DAG contains a dependency cycle.");

  const db = getMemoryDb();
  db.prepare("DELETE FROM task_dag WHERE task_id = ? AND status <> 'completed'").run(String(missionId));
  const insert = db.prepare(
    "INSERT INTO task_dag (task_id, node_id, title, role, depends_on, status, checkpoint_json, attempts, updated_at) " +
    "VALUES (?, ?, ?, ?, ?, 'pending', ?, 0, ?)"
  );
  const now = nowIso();
  for (const node of pending) {
    insert.run(
      String(missionId),
      node.nodeId,
      node.title,
      node.role,
      JSON.stringify(node.dependsOn),
      JSON.stringify({
        idempotent: true,
        preconditions: node.preconditions,
        postconditions: node.postconditions,
        riskTier: node.riskTier,
        approvalRequired: false,
        output: null,
        replanned: true
      }),
      now
    );
  }
  return { inserted: pending.length, retainedCompleted: completed.size, nodeIds: pending.map(node => node.nodeId) };
}

/**
 * Executes or resumes a persistent Task DAG mission with checkpointing, idempotency protection,
 * budget enforcement, cooperative cancellation, persistent single-runner lease, and verification.
 */
function classifyAndAuthorizeNode(node, mission, options = {}) {
  const rawRole = String(node.role || "orchestrator").toLowerCase();
  const mappedRole = rawRole === "security" ? "verifier" : rawRole === "learning" ? "memory" : rawRole;
  const riskTier = normalizeRiskLevel(node.checkpoint?.riskTier || mission.riskTier || "L1");
  let spec = null;
  try {
    spec = getAgentDefinition(resolveAgentRole(mappedRole));
  } catch {
    // Allow custom synthetic roles in isolated tests unless strict registry mode requested
    if (options.enforceRegistryRoles === true) {
      throw new Error(`Policy denied: unregistered mission node role '${rawRole}'.`);
    }
  }
  if (spec && RISK_LEVEL_RANK[riskTier] > RISK_LEVEL_RANK[spec.maxRiskLevel]) {
    throw new Error(`Policy denied: node '${node.nodeId}' (${spec.id}) is capped at ${spec.maxRiskLevel}, cannot execute ${riskTier}.`);
  }
  const execMode = getExecutionModeSync();
  const needsOwnerApproval = node.checkpoint?.approvalRequired === true && execMode === "normal" && !node.checkpoint?.approvalGranted && options.bypassApprovalGate !== true;
  return {
    roleId: spec?.id || rawRole,
    riskTier,
    executionMode: execMode,
    authorized: !needsOwnerApproval,
    requiresOwnerApproval: needsOwnerApproval
  };
}

async function verifyNodeExecution(node, mission, result, priorOutputs, options = {}) {
  if (result && typeof result === "object") {
    if (result.ok === false) {
      return { ok: false, reason: String(result.error || result.message || "Node execution returned ok:false.") };
    }
    if (result.error) {
      return { ok: false, reason: String(result.error) };
    }
    if (result.verification && result.verification.verified === false) {
      return { ok: false, reason: String(result.verification.reason || "Node postcondition verification failed.") };
    }
    if (Array.isArray(result.postconditionChecks) && result.postconditionChecks.some(c => c && c.ok === false)) {
      const failed = result.postconditionChecks.find(c => c && c.ok === false);
      return { ok: false, reason: String(failed?.reason || failed?.name || "Postcondition check failed.") };
    }
  }
  if (typeof options.verifyNode === "function") {
    const check = await options.verifyNode({ mission, node, result, priorOutputs });
    if (check === false || (check && typeof check === "object" && check.ok === false)) {
      return { ok: false, reason: String(check?.error || check?.reason || "Independent node verification failed.") };
    }
    return { ok: true, ...(check && typeof check === "object" ? check : {}) };
  }
  return { ok: true, verified: true };
}

function recordMissionNodeTrace({ missionId, node, riskTier, approvalRef = "", inputSummary = "", outputSummary = "", verification = {}, errorInfo = "", recovery = {} }) {
  try {
    recordTaskTrace({
      missionId,
      agentId: node.role,
      taskId: `${missionId}:${node.nodeId}`,
      toolCallId: `node:${node.nodeId}:attempt:${Math.max(1, Number(node.attempts || 1))}`,
      riskLevel: riskTier,
      approvalRef,
      inputSummary,
      outputSummary,
      verification,
      errorInfo,
      recovery
    });
  } catch { /* never break mission loop if trace insert fails */ }
}

export async function runMissionDag(missionId, executors = {}, options = {}) {
  const mission0 = getMission(missionId);
  if (!mission0) throw new Error("Mission not found: " + missionId);

  if (mission0.status === "cancelled" || options.abortSignal?.aborted) {
    return { status: "cancelled", mission: mission0, executed: [], skipped: [] };
  }

  const idempotentOverride = new Set(options.idempotentNodes || []);
  const requestedBudgets = { ...DEFAULT_MISSION_BUDGETS, ...(mission0.budgets || {}), ...(options.budgets || {}) };
  const budgets = {
    ...requestedBudgets,
    // Persisted missions cannot lower the host safety floor.
    minFreeRamMB: Math.max(DEFAULT_MISSION_BUDGETS.minFreeRamMB, Number(requestedBudgets.minFreeRamMB) || 0)
  };
  const leaseTtlMs = Math.max(10_000, Math.min((Number(budgets.maxRuntimeSeconds) || 900) * 1000, 3_600_000));
  const leaseToken = randomUUID();
  const lease = acquireMissionLease(missionId, leaseToken, leaseTtlMs);
  if (!lease.acquired) {
    return {
      status: "already_running",
      ownerPid: lease.ownerPid,
      mission: getMission(missionId),
      executed: [],
      skipped: []
    };
  }

  const controller = new AbortController();
  if (options.abortSignal) {
    if (options.abortSignal.aborted) {
      controller.abort(options.abortSignal.reason);
    } else {
      options.abortSignal.addEventListener("abort", () => controller.abort(options.abortSignal.reason), { once: true });
    }
  }
  activeAbortControllers.set(String(missionId), controller);

  const isMissionCancelled = () => {
    if (controller.signal.aborted) return true;
    const live = getMission(missionId);
    return !live || live.status === "cancelled";
  };

  const finishCancelled = async (node = null, checkpointError = "") => {
    if (node) {
      saveNodeCheckpoint(missionId, node.nodeId, "interrupted", {
        error: checkpointError,
        cancelledAt: nowIso()
      });
    }
    const cancelled = getMission(missionId);
    await syncMissionToTasksJson(cancelled);
    return { status: "cancelled", mission: cancelled, executed, skipped };
  };

  const startTime = Date.now();
  const executed = [];
  const skipped = (mission0.dagNodes || [])
    .filter(n => n.status === "completed")
    .map(n => n.nodeId)
    .sort();

  try {
    updateMissionStatus(missionId, "running", { error: "" });
    await syncMissionToTasksJson(getMission(missionId));

    while (true) {
      if (isMissionCancelled()) {
        return await finishCancelled();
      }

      if (isKillSwitchActive()) {
        const m = updateMissionStatus(missionId, "paused", { error: "Halted by ULTRON emergency kill-switch." });
        await syncMissionToTasksJson(m);
        return { status: "halted", mission: m, executed, skipped };
      }

      const elapsedSec = (Date.now() - startTime) / 1000;
      if (elapsedSec > budgets.maxRuntimeSeconds) {
        const m = updateMissionStatus(missionId, "paused", { error: `Mission deadline exceeded (${budgets.maxRuntimeSeconds}s).` });
        await syncMissionToTasksJson(m);
        return { status: "budget_exceeded", mission: m, executed, skipped };
      }

      const freeRamMB = os.freemem() / (1024 * 1024);
      if (options.enforceMemoryBudget !== false && freeRamMB < budgets.minFreeRamMB) {
        const m = updateMissionStatus(missionId, "paused", { error: `Low free RAM (${Math.round(freeRamMB)} MB < ${budgets.minFreeRamMB} MB).` });
        await syncMissionToTasksJson(m);
        return { status: "budget_exceeded", mission: m, executed, skipped };
      }

      renewMissionLease(missionId, leaseToken, leaseTtlMs);
      const current = getMission(missionId);
      if (!current || current.status === "cancelled") {
        await syncMissionToTasksJson(current);
        return { status: "cancelled", mission: current, executed, skipped };
      }
      const nodes = current.dagNodes || [];
      if (!nodes.length) {
        const m = updateMissionStatus(missionId, "failed", { error: "Mission has no DAG nodes." });
        await syncMissionToTasksJson(m);
        return { status: "failed", mission: m, executed, skipped };
      }

      const completedIds = new Set(nodes.filter(n => n.status === "completed").map(n => n.nodeId));

      if (completedIds.size === nodes.length) {
        let verification = { ok: true, checks: ["all_dag_nodes_completed"] };
        if (typeof options.verifier === "function") {
          updateMissionStatus(missionId, "verifying");
          await syncMissionToTasksJson(getMission(missionId));
          try {
            verification = await options.verifier(current);
          } catch (err) {
            verification = { ok: false, error: err?.message || String(err) };
          }
          if (isMissionCancelled()) {
            return await finishCancelled();
          }
          if (!verification?.ok) {
            const m = updateMissionStatus(missionId, "failed", {
              error: verification?.error || "Post-execution verification failed.",
              evidence: { ...(current.evidence || {}), verification }
            });
            await syncMissionToTasksJson(m);
            return { status: "failed", mission: m, executed, skipped };
          }
        }
        if (isMissionCancelled()) {
          return await finishCancelled();
        }
        const prevEvidence = current.evidence || {};
        const priorOutputs = Object.fromEntries(nodes.map(n => [n.nodeId, n.checkpoint]));
        const finalResult = prevEvidence.finalResult
          || priorOutputs.synthesize?.output
          || priorOutputs.verify?.output
          || priorOutputs.review?.output
          || "";
        const finished = updateMissionStatus(missionId, "completed", {
          error: "",
          evidence: { ...prevEvidence, verification, finalResult, executedNodes: executed, skippedNodes: skipped }
        });
        await syncMissionToTasksJson(finished);
        if (finished?.status === "cancelled") {
          return { status: "cancelled", mission: finished, executed, skipped };
        }
        appendAuditEntry({
          trustTier: current.riskTier,
          action: "mission_completed",
          actor: "mission-supervisor",
          detail: { missionId, executed, skipped }
        });
        await recordEpisodicExperience({
          summary: `Mission '${current.objective.slice(0, 180)}' completed (${nodes.length} DAG nodes, ${skipped.length} resumed from checkpoint).`,
          workspace: current.workspace,
          source: "mission-supervisor",
          tags: ["mission", current.taskType]
        }).catch(() => {});
        return { status: "completed", mission: finished, executed, skipped };
      }

      const ready = nodes.filter(n => n.status !== "completed" && n.dependsOn.every(dep => completedIds.has(dep)));
      if (!ready.length) {
        const m = updateMissionStatus(missionId, "blocked", { error: "Dependency cycle or failed upstream node." });
        await syncMissionToTasksJson(m);
        return { status: "blocked", mission: m, executed, skipped };
      }

      // Bounded parallel execution ONLY for independent deterministic non-LLM DAG nodes
      const maxDetParallel = Math.max(1, Math.min(Number(options.maxParallelDeterministic) || 3, 4));
      const readyDet = ready.filter(n =>
        n.status === "pending" &&
        (n.checkpoint?.deterministic === true && n.checkpoint?.nonLlm === true) &&
        typeof executors[n.nodeId] === "function" &&
        classifyAndAuthorizeNode(n, current, options).authorized
      );
      if (readyDet.length > 1 && maxDetParallel > 1) {
        const batch = readyDet.slice(0, maxDetParallel);
        const priorOutputs = Object.fromEntries(nodes.filter(n => n.status === "completed").map(n => [n.nodeId, n.checkpoint]));
        for (const dn of batch) {
          saveNodeCheckpoint(missionId, dn.nodeId, "running", {
            startedAt: nowIso(),
            idempotentOverride: false,
            activeStrategyId: dn.checkpoint?.activeStrategyId || "baseline",
            closedLoopPhases: ["observe", "plan", "classify", "authorize", "act"]
          }, { incrementAttempt: true });
        }
        await syncMissionToTasksJson(getMission(missionId));
        const outcomes = await Promise.all(batch.map(async dn => {
          const auth = classifyAndAuthorizeNode(dn, current, options);
          try {
            const res = await executors[dn.nodeId](priorOutputs, current, {
              ...dn.checkpoint,
              activeStrategyId: dn.checkpoint?.activeStrategyId || "baseline",
              abortSignal: controller.signal,
              phase: "act"
            });
            const ver = await verifyNodeExecution(dn, current, res, priorOutputs, options);
            if (!ver.ok) throw new Error(ver.reason || "Deterministic node verification failed.");
            return { dn, auth, ok: true, res, ver };
          } catch (err) {
            return { dn, auth, ok: false, err };
          }
        }));
        let anySucceeded = false;
        for (const item of outcomes) {
          if (item.ok) {
            anySucceeded = true;
            const patch = item.res && typeof item.res === "object" && !Array.isArray(item.res)
              ? { ...item.res, verification: item.ver, closedLoopPhases: ["observe", "plan", "classify", "authorize", "act", "verify", "checkpoint"], completedAt: nowIso() }
              : { output: String(item.res ?? ""), verification: item.ver, closedLoopPhases: ["observe", "plan", "classify", "authorize", "act", "verify", "checkpoint"], completedAt: nowIso() };
            saveNodeCheckpoint(missionId, item.dn.nodeId, "completed", patch);
            recordMissionNodeTrace({
              missionId, node: item.dn, riskTier: item.auth.riskTier,
              inputSummary: item.dn.title,
              outputSummary: typeof patch.output === "string" ? patch.output : JSON.stringify(patch).slice(0, 800),
              verification: item.ver
            });
            executed.push(item.dn.nodeId);
          } else {
            const errMsg = item.err?.message || String(item.err);
            saveNodeCheckpoint(missionId, item.dn.nodeId, "interrupted", { error: errMsg, interruptedAt: nowIso() });
            recordMissionNodeTrace({
              missionId, node: item.dn, riskTier: item.auth.riskTier,
              inputSummary: item.dn.title, errorInfo: errMsg, verification: { ok: false, reason: errMsg }
            });
          }
        }
        await syncMissionToTasksJson(getMission(missionId));
        if (anySucceeded) continue;
      }

      const node = ready[0];
      const isIdempotent = node.idempotent || node.checkpoint?.idempotentOverride || idempotentOverride.has(node.nodeId);
      if ((node.status === "running" || node.status === "interrupted") && !isIdempotent) {
        const reason = `Node '${node.nodeId}' was interrupted after start and is not idempotent; reconciliation required.`;
        const m = updateMissionStatus(missionId, "reconciliation_required", { error: reason });
        await syncMissionToTasksJson(m);
        appendAuditEntry({
          trustTier: current.riskTier,
          action: "mission_reconciliation_required",
          actor: "mission-supervisor",
          detail: { missionId, nodeId: node.nodeId, status: node.status }
        });
        return { status: "reconciliation_required", failedNode: node.nodeId, mission: m, executed, skipped };
      }

      if (node.attempts > budgets.maxRetries && !node.checkpoint?.idempotentOverride) {
        const reason = `Node '${node.nodeId}' exceeded retry budget (${budgets.maxRetries}).`;
        const m = updateMissionStatus(missionId, "failed", { error: reason });
        await syncMissionToTasksJson(m);
        return { status: "failed", failedNode: node.nodeId, mission: m, executed, skipped };
      }

      let auth;
      try {
        auth = classifyAndAuthorizeNode(node, current, options);
      } catch (policyErr) {
        saveNodeCheckpoint(missionId, node.nodeId, "failed", { error: policyErr.message });
        const m = updateMissionStatus(missionId, "failed", { error: policyErr.message });
        await syncMissionToTasksJson(m);
        return { status: "failed", failedNode: node.nodeId, error: policyErr.message, mission: m, executed, skipped };
      }
      if (!auth.authorized) {
        const reason = `Node '${node.nodeId}' (${auth.riskTier}) requires owner approval in Normal mode.`;
        const m = updateMissionStatus(missionId, "reconciliation_required", { error: reason });
        await syncMissionToTasksJson(m);
        appendAuditEntry({
          trustTier: auth.riskTier,
          action: "mission_node_requires_approval",
          actor: "mission-supervisor",
          detail: { missionId, nodeId: node.nodeId, role: auth.roleId, riskTier: auth.riskTier }
        });
        return { status: "reconciliation_required", failedNode: node.nodeId, error: reason, mission: m, executed, skipped };
      }

      const fn = executors[node.nodeId];
      if (typeof fn !== "function") {
        saveNodeCheckpoint(missionId, node.nodeId, "failed", { error: `No executor registered for '${node.nodeId}'.` });
        const m = updateMissionStatus(missionId, "failed", { error: `Missing executor for node '${node.nodeId}'.` });
        await syncMissionToTasksJson(m);
        return { status: "failed", failedNode: node.nodeId, mission: m, executed, skipped };
      }

      const priorOutputs = Object.fromEntries(nodes.filter(n => n.status === "completed").map(n => [n.nodeId, n.checkpoint]));
      saveNodeCheckpoint(missionId, node.nodeId, "running", {
        startedAt: nowIso(),
        idempotentOverride: false,
        activeStrategyId: node.checkpoint?.activeStrategyId || "baseline",
        closedLoopPhases: ["observe", "plan", "classify", "authorize", "act"]
      }, { incrementAttempt: true });
      await syncMissionToTasksJson(getMission(missionId));
      await logEvent("task", `${node.title} running`, { missionId, nodeId: node.nodeId, workspace: current.workspace });

      try {
        const activeStrategyId = node.checkpoint?.activeStrategyId || "baseline";
        const result = await fn(priorOutputs, current, {
          ...node.checkpoint,
          activeStrategyId,
          abortSignal: controller.signal,
          phase: "act",
          riskTier: auth.riskTier
        });
        if (isMissionCancelled()) {
          return await finishCancelled(node, "Mission cancelled before completing node.");
        }
        const nodeVerification = await verifyNodeExecution(node, current, result, priorOutputs, options);
        if (!nodeVerification.ok) {
          throw new Error(nodeVerification.reason || `Node '${node.nodeId}' failed independent verification.`);
        }
        const phases = ["observe", "plan", "classify", "authorize", "act", "verify", ...(node.attempts > 0 ? ["recover"] : []), "checkpoint"];
        const patch = result && typeof result === "object" && !Array.isArray(result)
          ? { ...result, verification: nodeVerification, closedLoopPhases: phases, completedAt: nowIso() }
          : { output: String(result ?? ""), verification: nodeVerification, closedLoopPhases: phases, completedAt: nowIso() };
        saveNodeCheckpoint(missionId, node.nodeId, "completed", patch);
        recordMissionNodeTrace({
          missionId,
          node,
          riskTier: auth.riskTier,
          approvalRef: String(result?.approvalId || result?.approvalOperationId || ""),
          inputSummary: `${node.title} (${auth.roleId})`,
          outputSummary: typeof patch.output === "string" ? patch.output : JSON.stringify(patch).slice(0, 1000),
          verification: nodeVerification
        });
        await recordRecoveryOutcome({ strategyId: activeStrategyId, category: node.role, success: true, missionId, nodeId: node.nodeId }).catch(() => {});
        if (result && typeof result === "object" && Array.isArray(result.proposals)) {
          const cur = getMission(missionId);
          updateMissionStatus(missionId, "running", {
            evidence: { ...(cur.evidence || {}), proposals: result.proposals }
          });
        }
        if (result && typeof result === "object" && typeof result.finalResult === "string") {
          const cur = getMission(missionId);
          updateMissionStatus(missionId, "running", {
            evidence: { ...(cur.evidence || {}), finalResult: result.finalResult }
          });
        }
        executed.push(node.nodeId);
        await syncMissionToTasksJson(getMission(missionId));
        await logEvent("task", `${node.title} completed`, { missionId, nodeId: node.nodeId, workspace: current.workspace });
      } catch (err) {
        if (isMissionCancelled()) {
          return await finishCancelled(node, "Mission cancelled during execution.");
        }
        const msg = err?.message || String(err);
        const failedAt = nowIso();
        const activeStrategyId = node.checkpoint?.activeStrategyId || "baseline";
        saveNodeCheckpoint(missionId, node.nodeId, "interrupted", { error: msg, interruptedAt: failedAt, closedLoopPhases: ["observe", "plan", "classify", "authorize", "act", "verify", "recover"] });
        recordMissionNodeTrace({
          missionId,
          node,
          riskTier: auth.riskTier,
          inputSummary: `${node.title} (${auth.roleId})`,
          verification: { ok: false, reason: msg },
          errorInfo: msg,
          recovery: { activeStrategyId, attempt: Number(node.attempts || 0) + 1 }
        });
        await recordRecoveryOutcome({ strategyId: activeStrategyId, category: node.role, success: false, missionId, nodeId: node.nodeId, error: msg }).catch(() => {});
        let m = updateMissionStatus(missionId, "interrupted", { error: msg });
        await syncMissionToTasksJson(m);
        await recordFailureExperience({
          action: `mission_node:${node.nodeId}`,
          error: msg,
          workspace: current.workspace,
          source: "mission-supervisor"
        }).catch(() => {});
        await logEvent("error", `${node.title} interrupted: ${msg}`, { missionId, nodeId: node.nodeId });

        const latestMission = getMission(missionId);
        if (!latestMission || latestMission.status === "cancelled") {
          return { status: "cancelled", mission: latestMission, executed, skipped };
        }
        const latestNode = latestMission?.dagNodes?.find(item => item.nodeId === node.nodeId);
        const nodeAllowsRetry = Boolean(node.idempotent || idempotentOverride.has(node.nodeId));
        if (!nodeAllowsRetry) {
          const reason = `Node '${node.nodeId}' failed after a potentially non-idempotent action. Inspect the external state and reconcile with the owner before retrying. Original error: ${msg}`;
          m = updateMissionStatus(missionId, "reconciliation_required", { error: reason });
          await syncMissionToTasksJson(m);
          appendAuditEntry({ trustTier: current.riskTier, action: "mission_recovery_blocked_for_reconciliation", actor: "mission-supervisor", detail: { missionId, nodeId: node.nodeId } });
          return { status: "reconciliation_required", failedNode: node.nodeId, error: reason, mission: m, executed, skipped };
        }

        const attempts = Number(latestNode?.attempts || 0);
        const recoveryHistory = Array.isArray(latestNode?.checkpoint?.recoveryHistory) ? latestNode.checkpoint.recoveryHistory : [];
        const elapsedAfterFailure = (Date.now() - startTime) / 1000;
        if (typeof options.recover === "function" && attempts <= budgets.maxRetries && elapsedAfterFailure < budgets.maxRuntimeSeconds) {
          try {
            const attemptedIds = recoveryHistory.map(item => item.strategyId).filter(Boolean);
            const candidates = await getRecoveryStrategyCandidates({ category: node.role, attemptedStrategyIds: attemptedIds, limit: 12 });
            const decision = await options.recover({
              mission: latestMission,
              node: latestNode,
              error: msg,
              priorOutputs,
              recoveryHistory,
              candidates,
              abortSignal: controller.signal,
              allowLearnedStrategy: candidates.length === 0
            });
            if (isMissionCancelled()) {
              return await finishCancelled();
            }
            if (decision?.noStrategy === true) {
              throw new Error(String(decision?.reason || "Recovery declined further strategies."));
            }
            let selected = candidates.find(item => item.id === String(decision?.strategyId || ""));
            if (!selected && candidates.length > 0) selected = candidates[0];
            if (!selected && candidates.length === 0 && decision?.learnedStrategy && typeof decision.learnedStrategy === "object") {
              selected = await registerLearnedRecoveryStrategy({
                name: decision.learnedStrategy.name,
                instructions: decision.learnedStrategy.instructions,
                category: node.role,
                source: "adaptive-recovery-planner"
              });
            }
            const instructions = String(decision?.instructions || selected?.instructions || "").trim().slice(0, 2500);
            if (selected && instructions) {
              const nextHistory = [...recoveryHistory, {
                failedAttempt: attempts,
                failedStrategyId: activeStrategyId,
                strategyId: selected.id,
                strategyName: selected.name || selected.id,
                learnedStrategy: Boolean(selected.learned),
                instructions,
                error: msg.slice(0, 500),
                selectedAt: nowIso()
              }].slice(-16);
              saveNodeCheckpoint(missionId, node.nodeId, "pending", {
                recoveryHistory: nextHistory,
                activeStrategyId: selected.id,
                lastRecoveryDecisionAt: nowIso(),
                error: ""
              });
              m = updateMissionStatus(missionId, "running", { error: "" });
              appendAuditEntry({
                trustTier: current.riskTier,
                action: "mission_adaptive_recovery_scheduled",
                actor: "adaptive-recovery",
                detail: { missionId, nodeId: node.nodeId, failedStrategyId: activeStrategyId, nextStrategyId: selected.id, learnedStrategy: Boolean(selected.learned), attempt: attempts }
              });
              await syncMissionToTasksJson(m);
              await logEvent("learning", "ULTRON selected a different recovery strategy", { missionId, nodeId: node.nodeId, strategyId: selected.id, learnedStrategy: Boolean(selected.learned), attempt: attempts });
              continue;
            }
          } catch (recoveryError) {
            await logEvent("error", "Adaptive recovery planner failed", { missionId, nodeId: node.nodeId, error: recoveryError?.message || String(recoveryError) });
          }
        }


        if (typeof options.replan === "function" && nodeAllowsRetry &&
            attempts <= budgets.maxRetries && elapsedAfterFailure < budgets.maxRuntimeSeconds) {
          try {
            const replanned = await options.replan({
              mission: getMission(missionId),
              failedNode: latestNode,
              error: msg,
              priorOutputs,
              completedNodeIds: [...(getMission(missionId)?.dagNodes || [])
                .filter(item => item.status === "completed").map(item => item.nodeId)],
              abortSignal: controller.signal,
              traceId: options.traceId || ""
            });
            if (isMissionCancelled()) {
              return await finishCancelled();
            }
            const planNodes = Array.isArray(replanned) ? replanned : replanned?.nodes;
            const replanResult = applyReplannedDag(missionId, getMission(missionId), planNodes);
            m = updateMissionStatus(missionId, "running", {
              error: "",
              evidence: {
                ...(getMission(missionId)?.evidence || {}),
                latestReplan: {
                  failedNodeId: node.nodeId,
                  inserted: replanResult.inserted,
                  retainedCompleted: replanResult.retainedCompleted,
                  nodeIds: replanResult.nodeIds,
                  traceId: options.traceId || "",
                  at: nowIso()
                }
              }
            });
            appendAuditEntry({
              trustTier: current.riskTier,
              action: "mission_remaining_dag_replanned",
              actor: "mission-replanner",
              detail: { missionId, failedNodeId: node.nodeId, ...replanResult, traceId: options.traceId || "" }
            });
            await syncMissionToTasksJson(m);
            await logEvent("learning", "ULTRON replanned the remaining mission DAG", {
              missionId, failedNodeId: node.nodeId, inserted: replanResult.inserted, traceId: options.traceId || ""
            });
            continue;
          } catch (replanError) {
            await logEvent("error", "Live mission re-planner rejected or failed", {
              missionId, failedNodeId: node.nodeId, error: replanError?.message || String(replanError)
            });
          }
        }

        return { status: "interrupted", failedNode: node.nodeId, error: msg, mission: getMission(missionId), executed, skipped };
      }
    }
  } finally {
    if (activeAbortControllers.get(String(missionId)) === controller) {
      activeAbortControllers.delete(String(missionId));
    }
    try { releaseMissionLease(missionId, leaseToken); } catch {}
  }
}

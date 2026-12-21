import { randomUUID } from "node:crypto";
import { readJson, updateJson, logEvent } from "../../../../Ultrons.Memory/store/store.mjs";
import { getExecutionModeSync } from "../../../../Ultrons.Memory/store/mode-policy.mjs";
import { grantMissionLease, revokeMissionLease, getMissionLeaseStatus } from "../../../../Ultrons.Security/policy/mission-leases.mjs";
import { appendAuditEntry } from "../../../../Ultrons.Memory/store/memory-db.mjs";
import { writeMemory as addMemoryRecord, removeMemory as deleteMemoryRecord, searchMemory as searchMemoryFTS, recordMemoryFeedback, reflectMemories } from "../../../../Ultrons.Memory/store/memory-gateway.mjs";
import { proposeSkillVersion, testSkillInSandbox, promoteSkillVersion, approveSkillActivation, rollbackSkillVersion, listSkillVersions } from "../../../../Ultrons.Agents/skill-macros/skill-lifecycle.mjs";
import { runMultiAgentTask, resumePersistedMission } from "../../../../Ultrons.Brain/orchestrator/agents.mjs";
import { routeTask, normalizeTaskType } from "../../../../Ultrons.Brain/orchestrator/task-router.mjs";
import { assertSafeProjectPath, executeTool } from "../../../../Ultrons.Execution/tools/tools.mjs";
import { createMission, getMission, listMissions, reconcileMissionNode, cancelMission, pauseMission, updateMissionStatus } from "../../../../Ultrons.Execution/missions/mission-supervisor.mjs";
import { send, bodyJson, safeString, requireKillSwitchOff } from "../http-utils.mjs";

function assertValidSkillId(id, { required = true } = {}) {
  const clean = safeString(id, 120);
  if (!clean) {
    if (required) throw Object.assign(new Error("Skill id is required."), { statusCode: 400 });
    return "";
  }
  if (!/^[a-zA-Z0-9._-]+$/.test(clean) || clean === "." || clean === ".." || clean.startsWith("-")) {
    throw Object.assign(new Error("Invalid skill id."), { statusCode: 400 });
  }
  return clean;
}

export async function handleMissionAndSkillRoutes(req, res, url) {
  if (req.method === "GET" && url.pathname === "/api/missions") {
    send(res, 200, { ok: true, items: listMissions(40) });
    return true;
  }
  if (req.method === "POST" && url.pathname === "/api/missions") {
    if (!(await requireKillSwitchOff(res))) return true;
    const input = await bodyJson(req);
    const objective = safeString(input.objective, 10000);
    const workspace = safeString(input.workspace, 120) || "sample-project";
    const rawType = safeString(input.type || input.taskType, 40) || "general";
    if (objective.length < 10) {
      send(res, 400, { error: "Mission objective must contain at least 10 characters." });
      return true;
    }
    try { await assertSafeProjectPath(workspace, ""); }
    catch (err) {
      send(res, 400, { error: "Invalid project workspace: " + err.message });
      return true;
    }
    const id = randomUUID();
    executeTool("run_goal_workflow", {
      goal: objective,
      workspace,
      customSteps: Array.isArray(input.nodes) && input.nodes.length ? input.nodes.slice(0, 8).map(node => ({
        nodeId: safeString(node.nodeId, 80),
        title: safeString(node.title, 140),
        kind: safeString(node.kind, 40) || "analyze",
        role: safeString(node.role, 48),
        personaId: ["ULTRON", "JARVIS", "FRIDAY", "MAYA", "PRERONA"].includes(String(node.personaId || "").toUpperCase()) ? String(node.personaId).toUpperCase() : undefined,
        riskTier: ["L0", "L1", "L2", "L3"].includes(node.riskTier) ? node.riskTier : undefined,
        approvalRequired: node.approvalRequired === true,
        idempotent: node.idempotent === true,
        dependsOn: Array.isArray(node.dependsOn) ? node.dependsOn.slice(0, 8).map(value => safeString(value, 80)).filter(Boolean) : [],
        preconditions: Array.isArray(node.preconditions) ? node.preconditions.slice(0, 12).map(value => safeString(value, 120)).filter(Boolean) : [],
        postconditions: Array.isArray(node.postconditions) ? node.postconditions.slice(0, 12).map(value => safeString(value, 120)).filter(Boolean) : [],
        instruction: safeString(node.instruction || node.title, 1500)
      })) : undefined
    }, {
      actorRole: "agent:ULTRON",
      centralBrainMode: true,
      personaId: "ULTRON",
      missionId: id
    }).catch(err => console.error("ULTRON Central Brain mission failed:", err.message));
    send(res, 202, { id, missionId: id, status: "queued", workspace, centralBrain: true });
    return true;
  }
  const autonomyRoute = url.pathname.match(/^\/api\/missions\/([^/]+)\/autonomy\/(grant|revoke)$/);
  if (autonomyRoute && req.method === "POST") {
    if (!(await requireKillSwitchOff(res, "ULTRON emergency kill-switch is active; mission autonomy changes are blocked."))) return true;
    const missionId = autonomyRoute[1];
    const action = autonomyRoute[2];
    const mission = getMission(missionId);
    if (!mission) {
      send(res, 404, { error: "Mission not found." });
      return true;
    }
    const input = await bodyJson(req);
    if (input.confirmed !== true) {
      send(res, 400, { error: "Explicit owner confirmation is required to change a mission autonomy lease." });
      return true;
    }
    try {
      if (action === "grant") {
        const granted = grantMissionLease({
          missionId,
          classes: input.classes,
          ttlSeconds: input.ttlSeconds,
          budget: input.budget,
          level: input.level || "L2",
          actor: "owner",
          ownerIdentity: "owner"
        });
        await logEvent("safety", "Owner granted a scoped L2 mission autonomy lease", {
          missionId,
          leaseId: granted.leaseId,
          classes: granted.classes,
          ttlSeconds: granted.ttlSeconds,
          budget: granted.budget
        });
        send(res, 201, { ok: true, lease: granted });
        return true;
      }
      const revoked = revokeMissionLease({ missionId, leaseId: safeString(input.leaseId || "", 80), actor: "owner" });
      await logEvent("safety", "Owner revoked mission autonomy lease", {
        missionId,
        leaseId: safeString(input.leaseId || "", 80),
        revokedCount: revoked.revokedCount
      });
      send(res, 200, revoked);
      return true;
    } catch (error) {
      send(res, 400, { ok: false, error: safeString(error.message || error, 500), lease: getMissionLeaseStatus(missionId) });
      return true;
    }
  }

  if (req.method === "GET" && url.pathname.startsWith("/api/missions/")) {
    const id = url.pathname.split("/")[3];
    const mission = getMission(id);
    if (!mission) { send(res, 404, { error: "Mission not found." }); return true; }
    send(res, 200, { ok: true, mission, autonomyLease: getMissionLeaseStatus(id) });
    return true;
  }
  if (req.method === "POST" && url.pathname.startsWith("/api/missions/")) {
    const parts = url.pathname.split("/"), id = parts[3], action = parts[4];
    const mission = getMission(id);
    if (!mission) { send(res, 404, { error: "Mission not found." }); return true; }
    const input = await bodyJson(req);
    if (action === "reconcile") {
      const updated = await reconcileMissionNode(id, {
        decision: safeString(input.decision, 40) || "confirm_completed",
        nodeId: safeString(input.nodeId, 80),
        note: safeString(input.note, 500)
      });
      send(res, 200, { ok: true, mission: updated });
      return true;
    }
    if (action === "pause") {
      const updated = await pauseMission(id, safeString(input.reason, 300) || "Paused by owner.");
      send(res, 200, { ok: true, mission: updated });
      return true;
    }
    if (action === "cancel") {
      const updated = await cancelMission(id, safeString(input.reason, 300) || "Cancelled by owner.");
      send(res, 200, { ok: true, mission: updated });
      return true;
    }
    if (action === "resume") {
      if (!(await requireKillSwitchOff(res))) return true;
      if (mission.status === "reconciliation_required") {
        send(res, 409, { error: "Mission requires owner reconciliation of an interrupted non-idempotent node before resume." });
        return true;
      }
      if (!["paused", "interrupted"].includes(mission.status)) {
        send(res, 409, { error: "Only paused or interrupted missions can be resumed. Current status: " + mission.status });
        return true;
      }
      const resumePromise = mission.normalizedIntent === "goal_workflow"
        ? executeTool("run_goal_workflow", {
            goal: mission.objective,
            workspace: mission.workspace,
            resumeMissionId: id
          }, {
            actorRole: "agent:ULTRON",
            centralBrainMode: true,
            personaId: "ULTRON",
                missionId: id
          })
        : resumePersistedMission(id);
      resumePromise.then(async result => {
        await logEvent("task", "Persisted mission resumed from verified checkpoint", {
          missionId: id,
          status: result.status || result.mission?.status || "unknown",
          executed: result.executed || []
        });
      }).catch(async error => {
        const current = getMission(id);
        if (current && ["paused", "interrupted"].includes(current.status)) {
          updateMissionStatus(id, "paused", { error: "Resume failed: " + safeString(error.message, 800) });
        }
        await logEvent("error", "Persisted mission resume failed", { missionId: id, error: safeString(error.message, 800) });
      });
      send(res, 202, { ok: true, status: "resuming", missionId: id });
      return true;
    }
    send(res, 404, { error: "Unknown mission action." });
    return true;
  }
  if (req.method === "POST" && url.pathname === "/api/tasks") {
    if (!(await requireKillSwitchOff(res, "ULTRON emergency kill-switch is active; tasks are blocked."))) return true;
    const input = await bodyJson(req);
    const objective = safeString(input.objective, 10000);
    const workspace = safeString(input.workspace, 120) || "sample-project";
    const rawType = safeString(input.type, 40) || "general";
    if (objective.length < 10) { send(res, 400, { error: "Task objective must contain at least 10 characters." }); return true; }
    try { await assertSafeProjectPath(workspace, ""); }
    catch (err) { send(res, 400, { error: "Invalid project workspace: " + err.message }); return true; }
    const id = randomUUID();
    let route;
    try {
      route = routeTask({
        taskId: id,
        taskType: normalizeTaskType(rawType),
        objective,
        workspace,
        mode: rawType === "read_only_inspection" ? "read_only" : (getExecutionModeSync() === "autonomous" ? "autonomous" : "supervised")
      });
    } catch (err) {
      send(res, 400, { error: err.message });
      return true;
    }
    executeTool("run_goal_workflow", { goal: objective, workspace }, {
      actorRole: "agent:ULTRON",
      centralBrainMode: true,
      personaId: "ULTRON",
      missionId: id
    }).catch(err => console.error("ULTRON Central Brain task failed:", err.message));
    send(res, 202, { id, missionId: id, status: "queued", workspace, route, centralBrain: true });
    return true;
  }
  if (req.method === "GET" && url.pathname.startsWith("/api/tasks/")) {
    const id = url.pathname.split("/").pop();
    const db = await readJson("tasks.json", { items: [] });
    const task = db.items.find(x => x.id === id);
    if (!task) { send(res, 404, { error: "Task not found." }); return true; }
    send(res, 200, task);
    return true;
  }
  if (req.method === "GET" && url.pathname === "/api/memory/search") {
    const q = safeString(url.searchParams.get("q") || "", 500);
    const tier = safeString(url.searchParams.get("tier") || "", 30) || null;
    send(res, 200, searchMemoryFTS(q, { tier, limit: 50 }));
    return true;
  }
  if (req.method === "POST" && url.pathname === "/api/memory") {
    const input = await bodyJson(req);
    const text = safeString(input.text, 3000);
    const allowedCats = ["personal", "project", "preference", "procedure", "episodic", "semantic", "procedural", "failure"];
    const category = allowedCats.includes(input.category) ? input.category : "project";
    if (!text) { send(res, 400, { error: "Memory text is empty." }); return true; }
    const item = await addMemoryRecord({
      text,
      category,
      rootCause: safeString(input.rootCause || "", 1500),
      verifiedFix: safeString(input.verifiedFix || "", 1500),
      source: "owner"
    });
    await logEvent("memory", "Owner added a memory", { tier: item.tier, category });
    send(res, 201, item);
    return true;
  }
  if (req.method === "POST" && url.pathname === "/api/memory/feedback") {
    const input = await bodyJson(req);
    const memoryId = safeString(input.memoryId || input.id, 128);
    if (!memoryId) { send(res, 400, { error: "memoryId is required." }); return true; }
    try {
      const resFb = recordMemoryFeedback(memoryId, {
        signal: safeString(input.signal || "helpful", 20),
        note: safeString(input.note || "", 500),
        reject: input.reject === true
      });
      await logEvent("memory", `Memory feedback (${resFb.verificationState}) recorded`, { memoryId, signal: input.signal });
      send(res, 200, resFb);
    } catch (err) {
      send(res, 400, { error: err.message });
    }
    return true;
  }
  if (req.method === "POST" && url.pathname === "/api/memory/reflect") {
    const input = await bodyJson(req).catch(() => ({}));
    const reflected = await reflectMemories({ entity: safeString(input.entity || "", 160) });
    await logEvent("memory", "Memory reflection & entity summary synthesis completed", {
      contradictionsResolved: reflected.contradictionsResolved,
      summariesUpdated: reflected.summariesUpdated?.length || 0
    });
    send(res, 200, reflected);
    return true;
  }
  if (req.method === "DELETE" && url.pathname.startsWith("/api/memory/")) {
    const id = url.pathname.split("/").pop();
    await deleteMemoryRecord(id);
    await logEvent("memory", "A memory was removed", { id });
    send(res, 200, { ok: true });
    return true;
  }
  if (req.method === "POST" && url.pathname === "/api/skills") {
    if (!(await requireKillSwitchOff(res, "ULTRON emergency kill-switch is active; skill creation is blocked."))) return true;
    const input = await bodyJson(req);
    const name = safeString(input.name, 80);
    const description = safeString(input.description, 500);
    const instructions = safeString(input.instructions, 6000);
    const category = safeString(input.category, 30) || "custom";
    if (!name || !description || !instructions) {
      send(res, 400, { error: "Name, description and instructions are required." });
      return true;
    }
    try {
      const proposal = await proposeSkillVersion({
        name,
        description,
        instructions,
        category,
        source: "control-center"
      });
      const tested = await testSkillInSandbox(proposal);
      const promo = await promoteSkillVersion(tested.proposal, { mode: getExecutionModeSync() });
      let skill = promo.skill;
      if (input.enabled === true && skill && !skill.enabled && tested.passed) {
        const act = await approveSkillActivation(skill.id, { actor: "owner", approvalRef: "cc-owner-create" });
        skill = act.skill;
      }
      await logEvent("skill", "Skill processed through sandbox lifecycle", { name, enabled: Boolean(skill?.enabled), sandboxVerified: tested.sandboxVerified });
      send(res, 201, { ...skill, sandboxVerified: tested.sandboxVerified, benchmarkPassed: tested.benchmarkPassed });
    } catch (err) {
      send(res, 403, { error: err.message });
    }
    return true;
  }
  if (req.method === "POST" && url.pathname === "/api/skills/verify") {
    const input = await bodyJson(req);
    const id = assertValidSkillId(input.id, { required: false });
    const name = safeString(input.name, 80) || id || "Custom Skill";
    const description = safeString(input.description, 500) || "ULTRON workflow skill";
    const instructions = safeString(input.instructions, 6000) || "1. Verify inputs and preconditions";
    const category = safeString(input.category, 30) || "custom";
    const prop = await proposeSkillVersion({ id, name, description, instructions, category, source: "api-verify" });
    const result = await testSkillInSandbox(prop);
    const promo = result.passed ? await promoteSkillVersion(prop.proposalId, { actor: "api-verify" }) : null;
    const payload = {
      ok: Boolean(result.passed),
      skillId: prop.id,
      passed: Boolean(result.passed),
      isolatedSandbox: true,
      ...result,
      ...(promo || {}),
      pendingActivation: promo ? Boolean(promo.pendingActivation) : false,
    };
    await logEvent("skill", "Skill isolated verification ran", { skillId: prop.id, passed: Boolean(result.passed) });
    send(res, payload.ok ? 200 : 422, payload);
    return true;
  }
  if (req.method === "GET" && url.pathname.startsWith("/api/skills/") && url.pathname.endsWith("/versions")) {
    const id = assertValidSkillId(url.pathname.split("/")[3]);
    const versions = await listSkillVersions(id).catch(() => []);
    send(res, 200, { ok: true, skillId: id, versions });
    return true;
  }
  if (req.method === "POST" && url.pathname.startsWith("/api/skills/") && url.pathname.endsWith("/activate")) {
    const id = assertValidSkillId(url.pathname.split("/")[3]);
    const input = await bodyJson(req).catch(() => ({}));
    try {
      const activated = await approveSkillActivation(id, {
        actor: "owner",
        approvalRef: safeString(input.approvalRef || "", 128)
      });
      await logEvent("skill", "Owner activated skill via lifecycle gate", { id, version: activated.skill?.version });
      send(res, 200, activated);
    } catch (err) {
      send(res, /not found/i.test(err.message) ? 404 : 409, { error: err.message });
    }
    return true;
  }
  if (req.method === "POST" && url.pathname.startsWith("/api/skills/") && url.pathname.endsWith("/rollback")) {
    const id = assertValidSkillId(url.pathname.split("/")[3]);
    const input = await bodyJson(req);
    const localRollback = await rollbackSkillVersion(id, {
      targetVersion: Number.isInteger(input.version) ? input.version : null,
      actor: "owner",
      reason: safeString(input.reason || "owner_rollback", 200)
    }).catch(() => null);
    if (!localRollback?.restored) { send(res, 404, { error: "No backup version found for skill rollback." }); return true; }
    await logEvent("skill", "Skill rolled back to prior version", { id, version: localRollback.version });
    send(res, 200, localRollback);
    return true;
  }
  if (req.method === "POST" && url.pathname.startsWith("/api/skills/")) {
    const id = assertValidSkillId(url.pathname.slice("/api/skills/".length));
    const input = await bodyJson(req);
    let updatedItem = null;
    let activationError = "";
    const requestedEnabled = Boolean(input.enabled);
    await updateJson("skills.json", { items: [] }, db => {
      const item = db.items.find(x => x.id === id);
      if (item) {
        if (requestedEnabled && item.pendingActivation) {
          if (item.sandboxVerified !== true || typeof item.benchmarkScore !== "number" || !Number.isFinite(item.benchmarkScore)) {
            activationError = "Skill candidate has no valid sandbox and benchmark evidence.";
            return db;
          }
          item.pendingActivation = false;
          item.ownerActivatedAt = new Date().toISOString();
        }
        item.enabled = requestedEnabled;
        updatedItem = item;
      }
      return db;
    });
    if (activationError) { send(res, 409, { error: activationError }); return true; }
    if (!updatedItem) { send(res, 404, { error: "Skill not found." }); return true; }
    appendAuditEntry({
      trustTier: "L2",
      action: updatedItem.enabled ? "skill_owner_activated" : "skill_disabled",
      actor: "owner",
      detail: { id: updatedItem.id, name: updatedItem.name, version: updatedItem.version || 1 }
    });
    await logEvent("skill", "Skill status changed", { name: updatedItem.name, enabled: updatedItem.enabled, ownerActivated: Boolean(updatedItem.ownerActivatedAt) });
    send(res, 200, updatedItem);
    return true;
  }
  return false;
}

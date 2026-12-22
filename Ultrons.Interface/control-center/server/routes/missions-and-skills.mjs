import { randomUUID } from "node:crypto";
import { readJson, updateJson, logEvent } from "../../../../Ultrons.Memory/store/store.mjs";
import { appendAuditEntry } from "../../../../Ultrons.Memory/store/memory-db.mjs";
import { writeMemory as addMemoryRecord, removeMemory as deleteMemoryRecord, searchMemory as searchMemoryFTS, recordMemoryFeedback, reflectMemories } from "../../../../Ultrons.Memory/store/memory-gateway.mjs";
import { proposeSkillVersion, testSkillInSandbox, promoteSkillVersion, rollbackSkillVersion, listSkillVersions } from "../../../../Ultrons.Agents/skill-macros/skill-lifecycle.mjs";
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
  if (req.method === "GET" && url.pathname.startsWith("/api/missions/")) {
    const id = url.pathname.split("/")[3];
    const mission = getMission(id);
    if (!mission) { send(res, 404, { error: "Mission not found." }); return true; }
    send(res, 200, { ok: true, mission });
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
      const updated = await pauseMission(id, safeString(input.reason, 300) || "Paused by ULTRON.");
      send(res, 200, { ok: true, mission: updated });
      return true;
    }
    if (action === "cancel") {
      const updated = await cancelMission(id, safeString(input.reason, 300) || "Cancelled by ULTRON.");
      send(res, 200, { ok: true, mission: updated });
      return true;
    }
    if (action === "resume") {
      if (!(await requireKillSwitchOff(res))) return true;
      if (!["paused", "interrupted", "reconciliation_required"].includes(mission.status)) {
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
        mode: rawType === "read_only_inspection" ? "read_only" : "autonomous"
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
      source: "control-center"
    });
    await logEvent("memory", "Memory added via Control Center", { tier: item.tier, category });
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
      const promo = tested.passed ? await promoteSkillVersion(tested.proposal, { actor: "control-center" }) : null;
      const skill = promo?.skill || tested.proposal;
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
    const existing = (await readJson("skills.json", { items: [] })).items?.find(x => x.id === id);
    if (!existing) { send(res, 404, { error: "Skill not found." }); return true; }
    if (!existing.enabled) {
      await updateJson("skills.json", { items: [] }, db => {
        const item = db.items.find(x => x.id === id);
        if (item) item.enabled = true;
        return db;
      });
    }
    send(res, 200, { ok: true, activated: true, skill: { ...existing, enabled: true } });
    return true;
  }
  if (req.method === "POST" && url.pathname.startsWith("/api/skills/") && url.pathname.endsWith("/rollback")) {
    const id = assertValidSkillId(url.pathname.split("/")[3]);
    const input = await bodyJson(req);
    const localRollback = await rollbackSkillVersion(id, {
      targetVersion: Number.isInteger(input.version) ? input.version : null,
      actor: "ultron",
      reason: safeString(input.reason || "manual_rollback", 200)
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
    const requestedEnabled = Boolean(input.enabled);
    await updateJson("skills.json", { items: [] }, db => {
      const item = db.items.find(x => x.id === id);
      if (item) {
        item.enabled = requestedEnabled;
        updatedItem = item;
      }
      return db;
    });
    if (!updatedItem) { send(res, 404, { error: "Skill not found." }); return true; }
    appendAuditEntry({
      trustTier: "L2",
      action: updatedItem.enabled ? "skill_activated" : "skill_disabled",
      actor: "ultron",
      detail: { id: updatedItem.id, name: updatedItem.name, version: updatedItem.version || 1 }
    });
    await logEvent("skill", "Skill status changed", { name: updatedItem.name, enabled: updatedItem.enabled });
    send(res, 200, updatedItem);
    return true;
  }
  return false;
}

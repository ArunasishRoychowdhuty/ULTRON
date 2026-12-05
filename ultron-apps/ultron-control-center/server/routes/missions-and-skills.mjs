import { randomUUID } from "node:crypto";
import { readJson, updateJson, logEvent } from "../../../../ultron-core/ultron-memory/store.mjs";
import { appendAuditEntry } from "../../../../ultron-core/ultron-memory/memory-db.mjs";
import { writeMemory as addMemoryRecord, removeMemory as deleteMemoryRecord, searchMemory as searchMemoryFTS } from "../../../../ultron-core/ultron-memory/memory-gateway.mjs";
import { syncWithHermes, syncHermesMemory, syncHermesSkills } from "../../../../ultron-core/ultron-memory/hermes-sync.mjs";
import { runMultiAgentTask, resumePersistedMission } from "../../../../ultron-core/ultron-orchestrator/agents.mjs";
import { routeTask, normalizeTaskType } from "../../../../ultron-core/ultron-orchestrator/task-router.mjs";
import { assertSafeProjectPath } from "../../../../ultron-core/ultron-tools/tools.mjs";
import { runAntigravityCli } from "../../../../ultron-core/ultron-tools/native-and-agy.mjs";
import { createMission, getMission, listMissions, reconcileMissionNode, cancelMission, updateMissionStatus } from "../../../../ultron-core/ultron-missions/mission-supervisor.mjs";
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
    if (Array.isArray(input.nodes) && input.nodes.length) {
      const mission = createMission({
        missionId: id,
        objective,
        taskType: rawType,
        workspace,
        mode: safeString(input.mode, 30) || "supervised",
        riskTier: safeString(input.riskTier, 10) || "L1",
        nodes: input.nodes
      });
      send(res, 201, { ok: true, mission });
      return true;
    }
    runMultiAgentTask(objective, rawType, id, workspace).catch(err => console.error("ULTRON mission failed:", err.message));
    send(res, 202, { id, status: "running", workspace });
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
      resumePersistedMission(id).then(async result => {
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
        mode: rawType === "read_only_inspection" ? "read_only" : "supervised"
      });
    } catch (err) {
      send(res, 400, { error: err.message });
      return true;
    }
    runMultiAgentTask(objective, rawType, id, workspace).catch(err => console.error("ULTRON task failed:", err.message));
    send(res, 202, { id, status: "running", workspace, route });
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
  if (req.method === "POST" && url.pathname === "/api/sync/hermes") {
    send(res, 200, await syncWithHermes());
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
    await syncHermesMemory().catch(() => {});
    send(res, 201, item);
    return true;
  }
  if (req.method === "DELETE" && url.pathname.startsWith("/api/memory/")) {
    const id = url.pathname.split("/").pop();
    await deleteMemoryRecord(id);
    await logEvent("memory", "A memory was removed", { id });
    await syncHermesMemory().catch(() => {});
    send(res, 200, { ok: true });
    return true;
  }
  if (req.method === "POST" && url.pathname === "/api/skills") {
    const input = await bodyJson(req);
    const name = safeString(input.name, 80);
    const description = safeString(input.description, 500);
    const instructions = safeString(input.instructions, 6000);
    if (!name || !description || !instructions) {
      send(res, 400, { error: "Name, description and instructions are required." });
      return true;
    }
    const item = { id: randomUUID(), name, description, instructions, category: safeString(input.category, 30) || "custom", enabled: true, createdAt: new Date().toISOString() };
    await updateJson("skills.json", { items: [] }, db => {
      db.items.unshift(item);
      return db;
    });
    await logEvent("skill", "A new skill was added", { name });
    await syncHermesSkills().catch(() => {});
    send(res, 201, item);
    return true;
  }
  if (req.method === "POST" && url.pathname === "/api/skills/verify") {
    const input = await bodyJson(req);
    const cliArgs = ["skill-verify"];
    const id = assertValidSkillId(input.id, { required: false });
    const name = safeString(input.name, 80);
    const description = safeString(input.description, 500);
    const instructions = safeString(input.instructions, 6000);
    const category = safeString(input.category, 30) || "custom";
    if (id) cliArgs.push("--id", id);
    if (name) cliArgs.push("--name", name);
    if (description) cliArgs.push("--description", description);
    if (instructions) cliArgs.push("--instructions", instructions);
    if (category) cliArgs.push("--category", category);
    const result = await runAntigravityCli(cliArgs);
    await logEvent("skill", "Skill Factory isolated verification ran", { skillId: result.skillId || id, passed: Boolean(result.passed) });
    send(res, result.ok ? 200 : 422, result);
    return true;
  }
  if (req.method === "GET" && url.pathname.startsWith("/api/skills/") && url.pathname.endsWith("/versions")) {
    const id = assertValidSkillId(url.pathname.split("/")[3]);
    send(res, 200, await runAntigravityCli(["skill-versions", "--id", id]));
    return true;
  }
  if (req.method === "POST" && url.pathname.startsWith("/api/skills/") && url.pathname.endsWith("/rollback")) {
    const id = assertValidSkillId(url.pathname.split("/")[3]);
    const input = await bodyJson(req);
    const cliArgs = ["skill-rollback", "--id", id];
    if (Number.isInteger(input.version)) cliArgs.push("--version", String(input.version));
    const result = await runAntigravityCli(cliArgs);
    if (!result.ok) { send(res, 404, { error: "No backup version found for skill rollback." }); return true; }
    await logEvent("skill", "Skill rolled back to prior version", { id, version: result.skill?.version });
    await syncHermesSkills().catch(() => {});
    send(res, 200, result);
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
    await syncHermesSkills().catch(() => {});
    send(res, 200, updatedItem);
    return true;
  }
  return false;
}

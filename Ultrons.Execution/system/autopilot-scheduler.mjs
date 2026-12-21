import { randomUUID } from "node:crypto";
import { readJson, updateJson, logEvent } from "../../Ultrons.Memory/store/store.mjs";
import { appendAuditEntry } from "../../Ultrons.Memory/store/memory-db.mjs";
import { runGoalWorkflow } from "../../Ultrons.Brain/orchestrator/goal-workflow.mjs";
import { localDateKey } from "./date-utils.mjs";

const AUTOPILOT_FILE = "autopilot-missions.json";


function normalizeTimeHHMM(raw) {
  const m = String(raw || "09:30").trim().match(/^(\d{1,2}):(\d{2})$/);
  if (!m) return "09:30";
  const h = Math.max(0, Math.min(23, Number(m[1])));
  const min = Math.max(0, Math.min(59, Number(m[2])));
  return `${String(h).padStart(2, "0")}:${String(min).padStart(2, "0")}`;
}

export async function listAutopilotMissions() {
  const db = await readJson(AUTOPILOT_FILE, { items: [] });
  return Array.isArray(db?.items) ? db.items : [];
}

export async function saveAutopilotMission(input = {}) {
  const name = String(input.name || "").trim().slice(0, 120);
  const goal = String(input.goal || "").trim().slice(0, 2000);
  if (name.length < 2) throw new Error("Autopilot mission name must be at least 2 characters.");
  if (goal.length < 5) throw new Error("Autopilot mission goal must be at least 5 characters.");
  const scheduleKind = ["daily", "interval", "once"].includes(String(input.scheduleKind || "").toLowerCase())
    ? String(input.scheduleKind).toLowerCase()
    : "daily";
  const scheduleTime = normalizeTimeHHMM(input.scheduleTime || "09:30");
  const intervalMinutes = scheduleKind === "interval"
    ? Math.max(1, Math.min(1440, Number(input.intervalMinutes) || 60))
    : null;
  const runAt = scheduleKind === "once" && input.runAt ? String(input.runAt) : null;
  const targetAgent = String(input.targetAgent || "ULTRON").trim().toUpperCase();
  const kind = ["goal", "ecosystem", "routine"].includes(String(input.kind || "").toLowerCase())
    ? String(input.kind).toLowerCase()
    : "goal";
  const id = String(input.id || randomUUID()).trim();
  const nowIso = new Date().toISOString();
  let saved = null;

  await updateJson(AUTOPILOT_FILE, { items: [] }, db => {
    const existing = db.items.find(x => x.id === id);
    const record = {
      id,
      name,
      goal,
      kind,
      targetAgent,
      scheduleKind,
      scheduleTime,
      intervalMinutes,
      runAt,
      enabled: input.enabled !== false,
      visibleBrowser: input.visibleBrowser !== false,
      escalateOnFailure: input.escalateOnFailure !== false,
      lastRunDate: existing?.lastRunDate || "",
      lastRunAt: existing?.lastRunAt || "",
      lastStatus: existing?.lastStatus || "scheduled",
      lastMissionId: existing?.lastMissionId || "",
      lastSummary: existing?.lastSummary || "",
      createdAt: existing?.createdAt || nowIso,
      updatedAt: nowIso
    };
    if (existing) Object.assign(existing, record);
    else db.items.unshift(record);
    db.items = db.items.slice(0, 50);
    saved = record;
    return db;
  });

  appendAuditEntry({
    trustTier: "L1",
    action: "autopilot_mission_saved",
    actor: targetAgent.toLowerCase(),
    detail: { id: saved.id, name: saved.name, scheduleKind: saved.scheduleKind, scheduleTime: saved.scheduleTime, intervalMinutes, enabled: saved.enabled }
  });
  return saved;
}

export async function deleteAutopilotMission(id) {
  let removed = false;
  await updateJson(AUTOPILOT_FILE, { items: [] }, db => {
    const before = db.items.length;
    db.items = db.items.filter(x => x.id !== String(id));
    removed = db.items.length < before;
    return db;
  });
  return { ok: removed, id: String(id) };
}

export async function runAutopilotMissionNow(id, { runner = runGoalWorkflow, dryRun = false } = {}) {
  const items = await listAutopilotMissions();
  const mission = items.find(x => x.id === String(id));
  if (!mission) throw new Error("Autopilot mission not found: " + id);

  const now = new Date();
  const result = await runner({
    goal: mission.goal,
    visibleBrowser: mission.visibleBrowser !== false,
    persistentProfile: true,
    escalateOnFailure: mission.escalateOnFailure !== false,
    dryRun
  });

  const lastStep = Array.isArray(result.steps) && result.steps.length
    ? result.steps[result.steps.length - 1]
    : null;
  const summary = String(lastStep?.output || result.status || "completed").slice(0, 500);

  if (!dryRun) {
    await updateJson(AUTOPILOT_FILE, { items: [] }, db => {
      const target = db.items.find(x => x.id === mission.id);
      if (target) {
        target.lastRunDate = localDateKey(now);
        target.lastRunAt = now.toISOString();
        target.lastStatus = result.ok ? "completed" : (result.status || "failed");
        target.lastMissionId = result.missionId || "";
        target.lastSummary = summary;
        target.updatedAt = now.toISOString();
      }
      return db;
    });
    await logEvent("proactive", `Autopilot mission '${mission.name}' finished (${result.status || "ok"})`, {
      autopilotId: mission.id,
      missionId: result.missionId || ""
    }).catch(() => {});
  }

  return { ok: Boolean(result.ok), autopilotId: mission.id, name: mission.name, result };
}

export async function tickAutopilotMissions({
  now = new Date(),
  isKillSwitchActive = () => false,
  runner = runGoalWorkflow
} = {}) {
  if (isKillSwitchActive()) return { skipped: true, reason: "kill_switch", triggered: [] };
  const items = await listAutopilotMissions();
  const today = localDateKey(now);
  const minuteOfDay = now.getHours() * 60 + now.getMinutes();
  const triggered = [];

  for (const item of items) {
    if (item.enabled === false) continue;
    const kindMode = item.scheduleKind || "daily";
    let shouldTrigger = false;
    if (kindMode === "interval" && Number(item.intervalMinutes) > 0) {
      const lastMs = item.lastRunAt ? Date.parse(item.lastRunAt) : 0;
      const dueMs = Number(item.intervalMinutes) * 60 * 1000;
      shouldTrigger = !lastMs || (now.getTime() - lastMs >= dueMs);
    } else if (kindMode === "once") {
      if (!item.lastRunAt) {
        const targetMs = item.runAt ? Date.parse(item.runAt) : 0;
        shouldTrigger = !targetMs || now.getTime() >= targetMs;
      }
    } else if (item.lastRunDate !== today) {
      const [hRaw, mRaw] = String(item.scheduleTime || "09:30").split(":");
      const targetMin = Number(hRaw) * 60 + Number(mRaw || 0);
      shouldTrigger = minuteOfDay >= targetMin && minuteOfDay < targetMin + 15;
    }

    if (shouldTrigger) {
      try {
        const res = await runAutopilotMissionNow(item.id, { runner });
        triggered.push({ id: item.id, name: item.name, ok: res.ok, missionId: res.result?.missionId || "" });
      } catch (err) {
        triggered.push({ id: item.id, name: item.name, ok: false, error: err.message });
      }
    }
  }
  return { skipped: false, triggered };
}

import os from "node:os";
import fs from "node:fs";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { readJson, updateJson, logEvent, DATA_ROOT } from "../ultron-memory/store.mjs";
import { appendAuditEntry } from "../ultron-memory/memory-db.mjs";
import { tickAutopilotMissions } from "./autopilot-scheduler.mjs";

const execFileAsync = promisify(execFile);
const STATE_FILE = "proactive-engine-state.json";
const POWER_SAVER_GUID = "a1841308-3541-4fab-bc81-f71556f20b4a";

const DEFAULT_STATE = Object.freeze({
  batteryLowActive: false,
  batteryLowNotified: false,
  powerSaverApplied: false,
  previousPowerPlan: "",
  ramAlertArmed: true,
  lastRamAlertAt: "",
  lastDailyBriefingDate: "",
  lastCheckAt: "",
  lastError: ""
});

async function readActivePowerPlan() {
  if (process.platform !== "win32") throw new Error("Power plan automation requires Windows.");
  const { stdout } = await execFileAsync("powercfg.exe", ["/getactivescheme"], {
    windowsHide: true, timeout: 5000, maxBuffer: 32 * 1024
  });
  const match = String(stdout).match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i);
  if (!match) throw new Error("Could not identify the active Windows power plan.");
  return match[0].toLowerCase();
}

async function switchWindowsPowerSaver(enable, previousGuid = "") {
  const current = await readActivePowerPlan();
  if (enable) {
    if (current === POWER_SAVER_GUID) {
      return { ok: true, changed: false, previousGuid: previousGuid || "" , currentGuid: current };
    }
    await execFileAsync("powercfg.exe", ["/setactive", POWER_SAVER_GUID], {
      windowsHide: true, timeout: 5000, maxBuffer: 32 * 1024
    });
    const verify = await readActivePowerPlan();
    if (verify !== POWER_SAVER_GUID) throw new Error("Windows did not confirm Power Saver activation.");
    return { ok: true, changed: true, previousGuid: current, currentGuid: verify };
  }

  if (!previousGuid || current !== POWER_SAVER_GUID) {
    return { ok: true, changed: false, restored: false, currentGuid: current };
  }
  await execFileAsync("powercfg.exe", ["/setactive", previousGuid], {
    windowsHide: true, timeout: 5000, maxBuffer: 32 * 1024
  });
  const verify = await readActivePowerPlan();
  if (verify !== previousGuid) throw new Error("Windows did not confirm restoration of the previous power plan.");
  return { ok: true, changed: true, restored: true, currentGuid: verify };
}

function localDateKey(date) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return y + "-" + m + "-" + d;
}

function briefTaskSummary(tasks) {
  const items = Array.isArray(tasks?.items) ? tasks.items : [];
  const pending = items.filter(item => !["completed", "done", "cancelled"].includes(
    String(item.status || "").trim().toLowerCase()
  )).slice(0, 4);
  if (!pending.length) return "No pending tasks are recorded.";
  return pending.map((item, index) =>
    String(index + 1) + ". " + String(item.title || item.name || item.description || "Untitled task").slice(0, 90)
  ).join("; ");
}

export function createProactiveEngine({
  readPowerStatus = async () => null,
  readTopProcesses = async () => ({ processes: [] }),
  speak = async () => ({ ok: false, error: "voice_not_configured" }),
  switchPowerSaver = switchWindowsPowerSaver,
  memorySnapshot = () => ({ totalBytes: os.totalmem(), freeBytes: os.freemem() }),
  readTasks = () => readJson("tasks.json", { items: [] }),
  isKillSwitchActive = () => fs.existsSync(DATA_ROOT + "/KILL_SWITCH"),
  now = () => new Date(),
  batteryThreshold = 20,
  batteryRestoreThreshold = 25,
  ramThresholdPercent = 88,
  ramRearmPercent = 82,
  ramAlertCooldownMs = 30 * 60 * 1000,
  dailyBriefingAt = "09:00"
} = {}) {
  let state = { ...DEFAULT_STATE };
  let loaded = false;
  let running = false;
  let timer = null;
  let inFlight = false;
  let lastResult = null;

  async function persist() {
    await updateJson(STATE_FILE, { ...DEFAULT_STATE }, db => ({ ...db, ...state }));
  }

  async function notify(kind, message, detail = {}) {
    await logEvent("proactive", message, { kind, ...detail }).catch(() => {});
    appendAuditEntry({
      trustTier: "L1", action: "proactive_notification", actor: "proactive-engine",
      detail: { kind, ...detail }
    });
    try {
      const result = await speak(message);
      return { spoken: Boolean(result?.ok), voiceError: result?.error || "" };
    } catch (error) {
      return { spoken: false, voiceError: String(error?.message || error).slice(0, 200) };
    }
  }

  async function ensureLoaded() {
    if (loaded) return;
    const saved = await readJson(STATE_FILE, { ...DEFAULT_STATE });
    state = { ...DEFAULT_STATE, ...(saved && typeof saved === "object" ? saved : {}) };
    loaded = true;
  }

  async function runCheck() {
    if (inFlight) return { ok: false, skipped: "check_in_progress" };
    inFlight = true;
    try {
      await ensureLoaded();
      const current = now();
      const snapshot = memorySnapshot();
      const totalBytes = Math.max(1, Number(snapshot.totalBytes) || os.totalmem());
      const freeBytes = Math.max(0, Math.min(totalBytes, Number(snapshot.freeBytes) || 0));
      const usedPercent = Math.round(((totalBytes - freeBytes) / totalBytes) * 1000) / 10;
      const freeGB = Math.round((freeBytes / (1024 ** 3)) * 100) / 100;
      const totalGB = Math.round((totalBytes / (1024 ** 3)) * 100) / 100;
      const result = {
        ok: true,
        checkedAt: current.toISOString(),
        ram: { usedPercent, freeGB, totalGB },
        battery: null,
        actions: []
      };

      let killSwitch = false;
      try { killSwitch = Boolean(await isKillSwitchActive()); } catch { killSwitch = true; }

      let power = null;
      try { power = await readPowerStatus(); } catch (error) {
        state.lastError = "power_status: " + String(error?.message || error);
      }
      if (power && power.ok !== false && power.hasBattery !== false && Number.isFinite(Number(power.batteryPercent))) {
        const percent = Math.max(0, Math.min(100, Number(power.batteryPercent)));
        result.battery = { percent, acOnline: Boolean(power.acOnline), batterySaver: Boolean(power.batterySaver) };

        if (percent < batteryThreshold && !power.acOnline) {
          if (killSwitch) {
            result.actions.push({ type: "battery_low", skipped: "kill_switch_active" });
          } else {
            let saver = { ok: true, changed: false };
            if (!state.powerSaverApplied) {
              try {
                saver = await switchPowerSaver(true, state.previousPowerPlan);
                if (saver?.previousGuid) state.previousPowerPlan = saver.previousGuid;
                state.powerSaverApplied = Boolean(saver?.ok && (saver.changed || saver.currentGuid === POWER_SAVER_GUID));
              } catch (error) {
                saver = { ok: false, error: String(error?.message || error) };
                state.lastError = "power_saver: " + String(error?.message || error);
              }
            }
            state.batteryLowActive = true;
            if (!state.batteryLowNotified) {
              const notice = await notify("battery_low",
                "Battery is below " + batteryThreshold + " percent. Power Saver was " +
                (state.powerSaverApplied ? "enabled." : "not changed.") ,
                { batteryPercent: percent, powerSaverApplied: state.powerSaverApplied, error: saver.error || "" });
              state.batteryLowNotified = true;
              result.actions.push({ type: "battery_low", powerSaver: saver, ...notice });
            } else if (!saver.ok) {
              result.actions.push({ type: "battery_low", powerSaver: saver, retrying: true });
            }
          }
        } else if ((percent >= batteryRestoreThreshold || power.acOnline) &&
                   (state.batteryLowActive || state.batteryLowNotified || state.powerSaverApplied)) {
          let restore = { ok: true, changed: false };
          if (!killSwitch && state.powerSaverApplied && state.previousPowerPlan) {
            try { restore = await switchPowerSaver(false, state.previousPowerPlan); }
            catch (error) { restore = { ok: false, error: String(error?.message || error) }; }
          }
          if (restore.ok) {
            state.batteryLowActive = false;
            state.batteryLowNotified = false;
            state.powerSaverApplied = false;
            state.previousPowerPlan = "";
            if (restore.changed) result.actions.push({ type: "restore_power_plan", ...restore });
          }
        }
      }

      if (usedPercent > ramThresholdPercent) {
        const lastAt = Date.parse(state.lastRamAlertAt || "") || 0;
        if (!state.ramAlertArmed && lastAt && current.getTime() - lastAt >= ramAlertCooldownMs) {
          state.ramAlertArmed = true;
        }
        if (state.ramAlertArmed && current.getTime() - lastAt >= ramAlertCooldownMs) {
          let processReport = { processes: [] };
          try { processReport = await readTopProcesses(); } catch (error) {
            processReport = { error: String(error?.message || error), processes: [] };
          }
          const top = (Array.isArray(processReport?.processes) ? processReport.processes : [])
            .slice(0, 5).map(p => ({
              name: String(p.name || "unknown").slice(0, 60),
              pid: Number(p.pid) || 0,
              ramMB: Number(p.ramMB) || 0
            }));
          state.ramAlertArmed = false;
          state.lastRamAlertAt = current.toISOString();
          const topText = top.length
            ? top.map(p => p.name + " " + Math.round(p.ramMB) + " MB").join(", ")
            : "Top process details were unavailable.";
          const notice = await notify("ram_high",
            "RAM usage is " + usedPercent + " percent. Highest memory processes: " + topText,
            { usedPercent, freeGB, topProcesses: top });
          result.actions.push({ type: "ram_high", topProcesses: top, ...notice });
        }
      } else if (usedPercent < ramRearmPercent) {
        state.ramAlertArmed = true;
      }

      const [briefHourRaw, briefMinuteRaw] = String(dailyBriefingAt).split(":");
      const briefHour = Number(briefHourRaw);
      const briefMinute = Number(briefMinuteRaw || 0);
      const minuteOfDay = current.getHours() * 60 + current.getMinutes();
      const targetMinute = briefHour * 60 + briefMinute;
      const today = localDateKey(current);
      if (Number.isInteger(briefHour) && briefHour >= 0 && briefHour <= 23 &&
          Number.isInteger(briefMinute) && briefMinute >= 0 && briefMinute <= 59 &&
          minuteOfDay >= targetMinute && minuteOfDay < targetMinute + 15 &&
          state.lastDailyBriefingDate !== today) {
        const tasks = await readTasks().catch(() => ({ items: [] }));
        const uptimeHours = Math.round((os.uptime() / 3600) * 10) / 10;
        const batteryPart = result.battery ? ", battery " + result.battery.percent + "%" : "";
        const taskPart = briefTaskSummary(tasks);
        const message = "Daily ULTRON briefing. RAM used " + usedPercent +
          " percent, free " + freeGB + " of " + totalGB + " gigabytes" +
          batteryPart + ", uptime " + uptimeHours + " hours. Pending tasks: " + taskPart;
        const notice = await notify("daily_briefing", message, {
          date: today, ramUsedPercent: usedPercent, pendingTaskCount:
            (Array.isArray(tasks?.items) ? tasks.items : []).filter(item =>
              !["completed", "done", "cancelled"].includes(String(item.status || "").toLowerCase())
            ).length
        });
        state.lastDailyBriefingDate = today;
        result.actions.push({ type: "daily_briefing", ...notice });
      }

      const autopilotTick = await tickAutopilotMissions({
        now: current,
        isKillSwitchActive
      }).catch(error => ({ skipped: false, triggered: [], error: String(error?.message || error) }));
      if (autopilotTick.triggered?.length) {
        for (const t of autopilotTick.triggered) {
          result.actions.push({ type: "autopilot_mission", ...t });
        }
      }

      state.lastCheckAt = current.toISOString();
      if (!state.lastError || !state.lastError.startsWith("power_status:")) state.lastError = "";
      await persist().catch(error => { state.lastError = String(error?.message || error); });
      lastResult = result;
      return result;
    } finally {
      inFlight = false;
    }
  }

  async function start({ intervalMs = 60_000 } = {}) {
    await ensureLoaded();
    if (timer) return getStatus();
    running = true;
    const interval = Math.max(30_000, Math.min(300_000, Number(intervalMs) || 60_000));
    timer = setInterval(() => { void runCheck().catch(() => {}); }, interval);
    timer.unref?.();
    await runCheck();
    return getStatus();
  }

  function stop() {
    if (timer) clearInterval(timer);
    timer = null;
    running = false;
    return getStatus();
  }

  function getStatus() {
    return {
      running,
      enabled: true,
      batteryThreshold,
      batteryRestoreThreshold,
      ramThresholdPercent,
      ramRearmPercent,
      dailyBriefingAt,
      state: { ...state },
      lastResult
    };
  }

  return { start, stop, runCheck, getStatus };
}

let defaultEngine = null;

export function startProactiveEngine(options = {}) {
  if (!defaultEngine) defaultEngine = createProactiveEngine(options);
  return defaultEngine.start(options);
}

export function stopProactiveEngine() {
  return defaultEngine?.stop() || { running: false, enabled: true };
}

export function getProactiveEngineStatus() {
  return defaultEngine?.getStatus() || { running: false, enabled: true, state: { ...DEFAULT_STATE } };
}

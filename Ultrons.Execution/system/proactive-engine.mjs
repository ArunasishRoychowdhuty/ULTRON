import os from "node:os";
import path from "node:path";
import fs from "node:fs";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { readJson, updateJson, logEvent, DATA_ROOT } from "../../Ultrons.Memory/store/store.mjs";
import { appendAuditEntry } from "../../Ultrons.Memory/store/memory-db.mjs";
import { agentEventBus } from "../../Ultrons.Brain/runtime/agent-event-bus.mjs";
import { localDateKey } from "./date-utils.mjs";
import { tickAutopilotMissions } from "./autopilot-scheduler.mjs";
import { runNativeAgentCommand } from "../desktop/native-client.mjs";

const execFileAsync = promisify(execFile);
const STATE_FILE = "proactive-engine-state.json";
const POWER_SAVER_PROFILE = "power-saver";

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

async function readActivePowerProfile() {
  const dbus = await runNativeAgentCommand("dbus_native", { action: "power_profile_get" }, { timeoutMs: 2000 }).catch(() => null);
  if (dbus?.ok && dbus.powerProfile) return String(dbus.powerProfile).trim().toLowerCase();
  const { stdout } = await execFileAsync("powerprofilesctl", ["get"], { timeout: 4000, maxBuffer: 16 * 1024 });
  const profile = String(stdout || "").trim().toLowerCase();
  if (!profile) throw new Error("Could not identify the active Linux power profile.");
  return profile;
}

async function setLinuxPowerProfile(profile) {
  const dbus = await runNativeAgentCommand("dbus_native", { action: "power_profile_set", profile }, { timeoutMs: 2500 }).catch(() => null);
  if (dbus?.ok && String(dbus.powerProfile || "").trim().toLowerCase() === profile) return profile;
  await execFileAsync("powerprofilesctl", ["set", profile], { timeout: 4000, maxBuffer: 16 * 1024 });
  return await readActivePowerProfile();
}

async function switchLinuxPowerSaver(enable, previousProfile = "") {
  const current = await readActivePowerProfile();
  if (enable) {
    if (current === POWER_SAVER_PROFILE) {
      return { ok: true, changed: false, previousGuid: previousProfile || "", currentGuid: current };
    }
    const verify = await setLinuxPowerProfile(POWER_SAVER_PROFILE);
    if (verify !== POWER_SAVER_PROFILE) throw new Error("Linux powerprofilesctl did not confirm power-saver activation.");
    return { ok: true, changed: true, previousGuid: current, currentGuid: verify };
  }

  if (!previousProfile || current !== POWER_SAVER_PROFILE) {
    return { ok: true, changed: false, restored: false, currentGuid: current };
  }
  const verify = await setLinuxPowerProfile(previousProfile);
  if (verify !== previousProfile) throw new Error("Linux powerprofilesctl did not confirm restoration of previous power profile.");
  return { ok: true, changed: true, restored: true, currentGuid: verify };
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
  switchPowerSaver = switchLinuxPowerSaver,
  memorySnapshot = () => ({ totalBytes: os.totalmem(), freeBytes: os.freemem() }),
  readTasks = () => readJson("tasks.json", { items: [] }),
  isKillSwitchActive = () => fs.existsSync(DATA_ROOT + "/KILL_SWITCH"),
  now = () => new Date(),
  eventBus = agentEventBus,
  listenToBus = true,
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
  let unsubscribeBus = null;
  let inFlight = false;
  let lastResult = null;
  let osEventsHandled = 0;
  const osCooldowns = new Map();
  const NOTABLE_DOWNLOAD_EXTS = new Set([".pdf", ".zip", ".deb", ".appimage", ".tar", ".gz", ".docx", ".xlsx"]);
  const URGENT_NOTIFY_RE = /\b(critical|urgent|security|error|failed|battery|warning)\b/i;

  function canTriggerOsRule(key, windowMs = 15_000) {
    const prev = osCooldowns.get(key) || 0;
    const t = now().getTime();
    if (t - prev < windowMs) return false;
    osCooldowns.set(key, t);
    if (osCooldowns.size > 120) {
      for (const [k, ts] of osCooldowns) {
        if (t - ts > 120_000) osCooldowns.delete(k);
      }
    }
    return true;
  }

  async function handleOsEvent(envelope) {
    if (!envelope || typeof envelope !== "object") return { handled: false };
    const type = String(envelope.type || "").toUpperCase();
    const detail = envelope.detail || {};
    if (type === "OS_BATTERY_EVENT") {
      const pct = Number(detail.percent);
      if (Number.isFinite(pct) && pct <= batteryThreshold && detail.onBattery !== false) {
        osEventsHandled++;
        await runCheck().catch(() => {});
        return { handled: true, rule: "battery_threshold" };
      }
    } else if (type === "OS_USB_EVENT") {
      const act = String(detail.action || "change").toLowerCase();
      const dev = String(detail.devname || detail.devpath || detail.product || "USB device").slice(0, 80);
      if ((act === "add" || act === "remove") && canTriggerOsRule(`usb:${act}:${dev}`, 15_000)) {
        osEventsHandled++;
        await notify("usb_device_change", `USB device ${act === "add" ? "connected" : "disconnected"}: ${dev}.`, { action: act, device: dev });
        return { handled: true, rule: "usb_device_change" };
      }
    } else if (type === "OS_FILE_EVENT") {
      const scope = String(detail.scope || "").toLowerCase();
      const name = String(detail.name || path.basename(String(detail.path || "")) || "").slice(0, 120);
      const ext = path.extname(name).toLowerCase();
      if ((scope === "downloads" || scope === "desktop") && NOTABLE_DOWNLOAD_EXTS.has(ext) && canTriggerOsRule(`file:${detail.path || name}`, 30_000)) {
        osEventsHandled++;
        await notify("download_arrival", `New file saved in ${scope}: ${name}.`, { scope, name, path: detail.path || "" });
        return { handled: true, rule: "download_arrival" };
      }
    } else if (type === "OS_NOTIFICATION") {
      const app = String(detail.appName || "").trim();
      const summary = String(detail.summary || "");
      const body = String(detail.body || "");
      if (app.toUpperCase() !== "ULTRON" && URGENT_NOTIFY_RE.test(`${summary} ${body}`) && canTriggerOsRule(`notif:${app}:${summary}`, 30_000)) {
        osEventsHandled++;
        await notify("urgent_os_notification", `Urgent notification from ${app || "system"}: ${summary.slice(0, 120)}.`, { app, summary });
        return { handled: true, rule: "urgent_os_notification" };
      }
    }
    return { handled: false };
  }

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
                state.powerSaverApplied = Boolean(saver?.ok && (saver.changed || saver.currentGuid === POWER_SAVER_PROFILE));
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
    if (listenToBus && eventBus?.onEvent && !unsubscribeBus) {
      unsubscribeBus = eventBus.onEvent("*", ev => { void handleOsEvent(ev).catch(() => {}); });
    }
    const interval = Math.max(30_000, Math.min(300_000, Number(intervalMs) || 60_000));
    timer = setInterval(() => { void runCheck().catch(() => {}); }, interval);
    timer.unref?.();
    await runCheck();
    return getStatus();
  }

  function stop() {
    if (timer) clearInterval(timer);
    timer = null;
    if (unsubscribeBus) {
      try { unsubscribeBus(); } catch {}
      unsubscribeBus = null;
    }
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
      osEventsHandled,
      busSubscribed: Boolean(unsubscribeBus),
      state: { ...state },
      lastResult
    };
  }

  return { start, stop, runCheck, handleOsEvent, getStatus };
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

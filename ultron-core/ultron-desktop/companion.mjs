import os from "node:os";
import { runNativeAgentCommand, getNativeAgentStatus } from "./native-client.mjs";
import { inspectWindowsSystem } from "../ultron-system/windows-manager.mjs";

const INTERVAL_MS = 15000;
const OS_TELEMETRY_EVERY_N_CYCLES = 4;
const MAX_RECENT_WINDOWS = 8;
let timer = null;
let refreshing = null;
let lastSnapshot = null;
let lastOsTelemetry = null;
let lastError = "";
let startedAt = null;
let cycleCount = 0;
const recentForegroundWindows = [];

function recordForegroundWindow(hwnd, title) {
  const cleanHwnd = Number(hwnd || 0);
  if (!cleanHwnd) return;
  const cleanTitle = String(title || "").trim().slice(0, 140);
  const top = recentForegroundWindows[0];
  if (top && top.hwnd === cleanHwnd && top.title === cleanTitle) return;
  const idx = recentForegroundWindows.findIndex(w => w.hwnd === cleanHwnd);
  if (idx >= 0) recentForegroundWindows.splice(idx, 1);
  recentForegroundWindows.unshift({ hwnd: cleanHwnd, title: cleanTitle, at: new Date().toISOString() });
  if (recentForegroundWindows.length > MAX_RECENT_WINDOWS) {
    recentForegroundWindows.length = MAX_RECENT_WINDOWS;
  }
}

export async function refreshDesktopCompanion({ includeOsTelemetry = false } = {}) {
  if (refreshing) return refreshing;
  refreshing = (async () => {
    try {
      cycleCount += 1;
      const shouldPollOs = includeOsTelemetry || !lastOsTelemetry || (cycleCount % OS_TELEMETRY_EVERY_N_CYCLES === 0);
      const metricsPromise = runNativeAgentCommand("metrics", {}, { timeoutMs: 5000 });
      const osPromise = shouldPollOs
        ? Promise.all([
            inspectWindowsSystem("os_events", { fresh: includeOsTelemetry }).catch(() => null),
            inspectWindowsSystem("search_index", { fresh: includeOsTelemetry }).catch(() => null)
          ])
        : Promise.resolve(null);
      const [metrics, osTuple] = await Promise.all([metricsPromise, osPromise]);
      if (osTuple) {
        lastOsTelemetry = {
          osEvents: osTuple[0] || null,
          searchIndex: osTuple[1] || null,
          capturedAt: new Date().toISOString()
        };
      }
      recordForegroundWindow(metrics?.foregroundHwnd, metrics?.foregroundTitle);
      lastSnapshot = {
        ok: Boolean(metrics?.ok !== false),
        telemetrySource: "windows-builtin-apis-only",
        externalToolsUsed: false,
        host: os.hostname(),
        sessionName: process.env.SESSIONNAME || "unknown",
        pid: process.pid,
        integrityLevel: metrics?.integrityLevel || "unknown",
        foregroundHwnd: Number(metrics?.foregroundHwnd || 0),
        foregroundTitle: String(metrics?.foregroundTitle || ""),
        screenWidth: Number(metrics?.screenWidth || 0),
        screenHeight: Number(metrics?.screenHeight || 0),
        recentForegroundWindows: [...recentForegroundWindows],
        osTelemetry: lastOsTelemetry,
        refreshedAt: new Date().toISOString(),
        nativeAgent: getNativeAgentStatus()
      };
      lastError = "";
      return lastSnapshot;
    } catch (error) {
      lastError = error?.message || String(error);
      lastSnapshot = {
        ok: false,
        telemetrySource: "windows-builtin-apis-only",
        externalToolsUsed: false,
        host: os.hostname(),
        sessionName: process.env.SESSIONNAME || "unknown",
        pid: process.pid,
        recentForegroundWindows: [...recentForegroundWindows],
        osTelemetry: lastOsTelemetry,
        refreshedAt: new Date().toISOString(),
        nativeAgent: getNativeAgentStatus(),
        error: lastError
      };
      return lastSnapshot;
    } finally {
      refreshing = null;
    }
  })();
  return refreshing;
}

export function startDesktopCompanion() {
  if (timer) return getDesktopCompanionStatus();
  startedAt = new Date().toISOString();
  refreshDesktopCompanion({ includeOsTelemetry: false }).catch(() => {});
  timer = setInterval(() => refreshDesktopCompanion({ includeOsTelemetry: false }).catch(() => {}), INTERVAL_MS);
  timer.unref?.();
  return getDesktopCompanionStatus();
}

export function stopDesktopCompanion() {
  if (timer) clearInterval(timer);
  timer = null;
  return { stopped: true };
}

export function getDesktopCompanionStatus() {
  return {
    running: Boolean(timer),
    mode: "user-session-native-bridge",
    telemetrySource: "windows-builtin-apis-only",
    externalToolsUsed: false,
    intervalMs: INTERVAL_MS,
    cycleCount,
    startedAt,
    lastError,
    lastSnapshot,
    recentForegroundWindows: [...recentForegroundWindows],
    osTelemetry: lastOsTelemetry,
    nativeAgent: getNativeAgentStatus()
  };
}

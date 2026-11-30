import os from "node:os";
import { runNativeAgentCommand, getNativeAgentStatus } from "./native-client.mjs";

const INTERVAL_MS = 15000;
let timer = null;
let refreshing = null;
let lastSnapshot = null;
let lastError = "";
let startedAt = null;

export async function refreshDesktopCompanion() {
  if (refreshing) return refreshing;
  refreshing = (async () => {
    try {
      const metrics = await runNativeAgentCommand("metrics", {}, { timeoutMs: 5000 });
      lastSnapshot = {
        ok: Boolean(metrics?.ok !== false),
        host: os.hostname(),
        sessionName: process.env.SESSIONNAME || "unknown",
        pid: process.pid,
        integrityLevel: metrics?.integrityLevel || "unknown",
        foregroundHwnd: Number(metrics?.foregroundHwnd || 0),
        foregroundTitle: String(metrics?.foregroundTitle || ""),
        screenWidth: Number(metrics?.screenWidth || 0),
        screenHeight: Number(metrics?.screenHeight || 0),
        refreshedAt: new Date().toISOString(),
        nativeAgent: getNativeAgentStatus()
      };
      lastError = "";
      return lastSnapshot;
    } catch (error) {
      lastError = error?.message || String(error);
      lastSnapshot = {
        ok: false,
        host: os.hostname(),
        sessionName: process.env.SESSIONNAME || "unknown",
        pid: process.pid,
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
  refreshDesktopCompanion().catch(() => {});
  timer = setInterval(() => refreshDesktopCompanion().catch(() => {}), INTERVAL_MS);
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
    intervalMs: INTERVAL_MS,
    startedAt,
    lastError,
    lastSnapshot,
    nativeAgent: getNativeAgentStatus()
  };
}

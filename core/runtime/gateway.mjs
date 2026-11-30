import fsSync from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { APP_ROOT, DATA_ROOT, logEvent } from "../memory/store.mjs";
import { getMemoryDb, verifyAuditChain, appendAuditEntry } from "../memory/memory-db.mjs";
import { getNativeAgentStatus, runNativeAgentCommand } from "../desktop/native-client.mjs";
import { startDesktopCompanion, getDesktopCompanionStatus } from "../desktop/companion.mjs";
import { getPrivilegedBrokerStatus } from "../system/privileged-broker.mjs";
import { getPublicProviderConfig } from "../model-router/providers.mjs";
import { HERMES_ROOT } from "../memory/hermes-sync.mjs";
import { reconcileInterruptedMissionsOnStartup, listMissions } from "../missions/mission-supervisor.mjs";
import { refreshSystemGraphIfChanged } from "../knowledge/system-graph.mjs";

const LOGS_DIR = path.join(APP_ROOT, "logs");
const MAX_LOG_BYTES = 5 * 1024 * 1024;
const MAX_LOG_ROTATIONS = 3;

let watchdogTimer = null;
let lastHealthSnapshot = null;
let startupSummary = null;

export function getHermesBinaryPath() {
  if (process.env.ULTRON_HERMES_EXE && fsSync.existsSync(process.env.ULTRON_HERMES_EXE)) {
    return process.env.ULTRON_HERMES_EXE;
  }
  const localApp = process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local");
  const cand = path.join(localApp, "hermes", "bin", "hermes.exe");
  return fsSync.existsSync(cand) ? cand : null;
}

export async function rotateLogsIfNeeded(logsDir = LOGS_DIR, maxBytes = MAX_LOG_BYTES) {
  await fsp.mkdir(logsDir, { recursive: true }).catch(() => {});
  const entries = await fsp.readdir(logsDir, { withFileTypes: true }).catch(() => []);
  const rotated = [];
  for (const ent of entries) {
    if (!ent.isFile() || !ent.name.endsWith(".log")) continue;
    const full = path.join(logsDir, ent.name);
    const st = await fsp.stat(full).catch(() => null);
    if (!st || st.size <= maxBytes) continue;
    for (let i = MAX_LOG_ROTATIONS; i >= 1; i--) {
      const src = i === 1 ? full : `${full}.${i - 1}`;
      const dst = `${full}.${i}`;
      if (fsSync.existsSync(src)) {
        if (i === MAX_LOG_ROTATIONS) await fsp.rm(dst, { force: true }).catch(() => {});
        await fsp.rename(src, dst).catch(() => {});
      }
    }
    await fsp.writeFile(full, "", "utf8").catch(() => {});
    rotated.push({ file: ent.name, previousBytes: st.size });
  }
  return rotated;
}

function checkHermesGatewayProcess() {
  return new Promise(resolve => {
    if (process.platform !== "win32") {
      resolve({ running: false, pids: [] });
      return;
    }
    const child = spawn(
      "powershell.exe",
      [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        "Get-CimInstance Win32_Process -Filter \"Name LIKE 'hermes%' OR CommandLine LIKE '%hermes%gateway%'\" -ErrorAction SilentlyContinue | Select-Object ProcessId,Name | ConvertTo-Json -Compress"
      ],
      { windowsHide: true, stdio: ["ignore", "pipe", "ignore"] }
    );
    let out = "";
    const timer = setTimeout(() => {
      try { child.kill(); } catch {}
      resolve({ running: false, pids: [], timedOut: true });
    }, 3000);
    timer.unref?.();
    child.stdout.on("data", d => { out += d.toString(); });
    child.on("close", () => {
      clearTimeout(timer);
      try {
        const parsed = out.trim() ? JSON.parse(out.trim()) : [];
        const rows = Array.isArray(parsed) ? parsed : (parsed ? [parsed] : []);
        resolve({ running: rows.length > 0, pids: rows.map(r => r.ProcessId) });
      } catch {
        resolve({ running: false, pids: [] });
      }
    });
    child.on("error", () => {
      clearTimeout(timer);
      resolve({ running: false, pids: [] });
    });
  });
}

export async function getAssistantRuntimeStatus({ checkProcess = false } = {}) {
  const hermesExe = getHermesBinaryPath();
  const hermesDirExists = fsSync.existsSync(HERMES_ROOT);
  const configYamlPath = path.join(HERMES_ROOT, "config.yaml");
  let mcpRegistered = false;
  if (fsSync.existsSync(configYamlPath)) {
    const raw = await fsp.readFile(configYamlPath, "utf8").catch(() => "");
    mcpRegistered = raw.includes("ultron_engineering");
  }
  const syncFileExists = fsSync.existsSync(path.join(HERMES_ROOT, "memories", "ULTRON_SYNC.md"));
  const gatewayProc = checkProcess ? await checkHermesGatewayProcess() : { running: false, pids: [] };

  return {
    installed: Boolean(hermesExe || hermesDirExists),
    executable: hermesExe,
    hermesRoot: HERMES_ROOT,
    ultronEngineeringMcpRegistered: mcpRegistered,
    memorySyncActive: syncFileExists,
    messagingGatewayRunning: Boolean(gatewayProc.running),
    messagingChannelsPolicy: "disabled_until_owner_credentials_and_consent",
    controlCenterGateway: {
      listening: true,
      uptimeSeconds: Math.round(process.uptime()),
      pid: process.pid
    }
  };
}

export async function captureRuntimeHealthSnapshot({ probeNative = false } = {}) {
  const mem = process.memoryUsage();
  const rssMB = +(mem.rss / (1024 * 1024)).toFixed(2);
  const heapUsedMB = +(mem.heapUsed / (1024 * 1024)).toFixed(2);
  const freeMemGB = +(os.freemem() / 1024 ** 3).toFixed(2);
  const totalMemGB = +(os.totalmem() / 1024 ** 3).toFixed(2);
  const killSwitch = fsSync.existsSync(path.join(DATA_ROOT, "KILL_SWITCH"));

  let freeDiskGB = 0;
  try {
    const statFs = await fsp.statfs(APP_ROOT);
    freeDiskGB = +((statFs.bavail * statFs.bsize) / 1024 ** 3).toFixed(2);
  } catch {}

  let nativeMetrics = null;
  if (probeNative) {
    nativeMetrics = await runNativeAgentCommand("metrics", {}, { timeoutMs: 4000 }).catch(e => ({ ok: false, error: e.message }));
  }

  const db = getMemoryDb();
  const statRow = db.prepare("SELECT COALESCE(SUM(success_count),0) AS ok, COALESCE(SUM(failure_count),0) AS fail FROM strategy_outcomes").get();
  const totalOps = Number(statRow?.ok || 0) + Number(statRow?.fail || 0);
  const failureRate = totalOps > 0 ? +(Number(statRow.fail) / totalOps).toFixed(3) : 0;

  const memoryPressure = freeMemGB < 0.6 || rssMB > 250;
  const status = killSwitch
    ? "halted_by_kill_switch"
    : (memoryPressure || (freeDiskGB > 0 && freeDiskGB < 2.0))
      ? "degraded"
      : "healthy";

  const auditChain = verifyAuditChain();
  const nativeStatus = getNativeAgentStatus();
  const providers = await getPublicProviderConfig().catch(() => ({}));
  const missions = listMissions(20);
  const needsReconciliation = missions.filter(m => m.status === "reconciliation_required").length;

  const detail = {
    pid: process.pid,
    nodeVersion: process.version,
    memoryPressure,
    nativeAgent: nativeStatus,
    nativeMetrics,
    auditValid: auditChain.valid,
    providerMode: providers.mode || "hybrid",
    needsReconciliation
  };

  const snapId = randomUUID();
  const now = new Date().toISOString();
  db.prepare(`
    INSERT INTO health_snapshots (id, rss_mb, heap_used_mb, free_mem_gb, free_disk_gb, failure_rate, status, detail_json, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(snapId, rssMB, heapUsedMB, freeMemGB, freeDiskGB, failureRate, status, JSON.stringify(detail), now);

  lastHealthSnapshot = {
    id: snapId,
    status,
    rssMB,
    heapUsedMB,
    freeMemGB,
    totalMemGB,
    freeDiskGB,
    memoryPressure,
    failureRate,
    killSwitch,
    auditChain,
    nativeAgent: nativeStatus,
    needsReconciliation,
    startupSummary,
    createdAt: now
  };
  return lastHealthSnapshot;
}

export async function runStartupLifecycle({ probeNative = true } = {}) {
  const rotatedLogs = await rotateLogsIfNeeded().catch(() => []);
  const reconciledMissions = await reconcileInterruptedMissionsOnStartup().catch(() => []);
  const health = await captureRuntimeHealthSnapshot({ probeNative }).catch(() => null);
  const assistant = await getAssistantRuntimeStatus({ checkProcess: false }).catch(() => null);
  const systemGraph = await refreshSystemGraphIfChanged().catch(err => ({ error: err.message }));
  startDesktopCompanion();
  const desktopCompanion = getDesktopCompanionStatus();
  const privilegedBroker = await getPrivilegedBrokerStatus();

  startupSummary = {
    startedAt: new Date().toISOString(),
    rotatedLogs,
    reconciledMissions,
    healthStatus: health?.status || "unknown",
    systemGraph: systemGraph?.graph ? { generatedAt: systemGraph.graph.generatedAt, stats: systemGraph.graph.stats, refreshed: systemGraph.refreshed } : { error: systemGraph?.error || "unavailable" },
    desktopCompanion: { running: desktopCompanion.running, mode: desktopCompanion.mode, startedAt: desktopCompanion.startedAt },
    privilegedBroker: { installed: privilegedBroker.installed, connected: privilegedBroker.connected, service: privilegedBroker.service, error: privilegedBroker.error || "" }
  };

  if (reconciledMissions.length) {
    await logEvent("recovery", `Reconciled ${reconciledMissions.length} interrupted mission(s) from previous session`, {
      reconciledMissions
    }).catch(() => {});
  }
  appendAuditEntry({
    trustTier: "L0",
    action: "gateway_startup_lifecycle",
    actor: "runtime-gateway",
    detail: {
      rotatedLogCount: rotatedLogs.length,
      reconciledMissionCount: reconciledMissions.length,
      healthStatus: health?.status || "unknown"
    }
  });
  return { startupSummary, health, assistant, systemGraph: startupSummary.systemGraph };
}

export function startRuntimeWatchdog(intervalMs = 60_000) {
  if (watchdogTimer) return;
  watchdogTimer = setInterval(() => {
    rotateLogsIfNeeded().catch(() => {});
    captureRuntimeHealthSnapshot({ probeNative: false }).catch(() => {});
  }, Math.max(5000, intervalMs));
  watchdogTimer.unref?.();
}

export function stopRuntimeWatchdog() {
  if (watchdogTimer) {
    clearInterval(watchdogTimer);
    watchdogTimer = null;
  }
}

export function getLatestWatchdogHealth() {
  return lastHealthSnapshot;
}

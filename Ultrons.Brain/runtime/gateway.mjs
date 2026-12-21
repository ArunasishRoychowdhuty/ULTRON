import fsSync from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { APP_ROOT, DATA_ROOT, logEvent } from "../../Ultrons.Memory/store/store.mjs";
import { getMemoryDb, verifyAuditChain, appendAuditEntry } from "../../Ultrons.Memory/store/memory-db.mjs";
import { getNativeAgentStatus, getWaylandPortalStatus, runNativeAgentCommand } from "../../Ultrons.Execution/desktop/native-client.mjs";
import { startDesktopCompanion, getDesktopCompanionStatus } from "../../Ultrons.Execution/desktop/companion.mjs";
import { getPrivilegedBrokerStatus } from "../../Ultrons.Security/privileged/privileged-broker.mjs";
import { getPublicProviderConfig, getProviderReadiness } from "../model-router/providers.mjs";
import { reconcileInterruptedMissionsOnStartup, listMissions } from "../../Ultrons.Execution/missions/mission-supervisor.mjs";
import { refreshSystemGraphIfChanged } from "../knowledge/system-graph.mjs";
import { getBrainRuntimeStatus } from "./brain-queue.mjs";
import { listV2SpecialistAgents } from "../orchestrator/agent-handoff.mjs";
import { loadAgentRegistry } from "../orchestrator/agent-registry.mjs";
import { resumePersistedMission } from "../orchestrator/agents.mjs";
import { getExecutionModeSync, isKillSwitchActiveSync } from "../../Ultrons.Security/policy/mode-store.mjs";
import { getMemoryGatewayStatus } from "../../Ultrons.Memory/store/memory-gateway.mjs";
import { emitEcosystemEvent, publishAgentMessage } from "./agent-event-bus.mjs";
import { agentRuntimeManager } from "./agent-runtime-manager.mjs";

const LOGS_DIR = path.join(APP_ROOT, "Ultrons.Runtime", "logs");
const MAX_LOG_BYTES = 5 * 1024 * 1024;
const MAX_LOG_ROTATIONS = 3;

export const STARTUP_STAGE_DEFS = Object.freeze([
  { id: 1, key: "init_ultron_core", label: "Initialize ULTRON Core" },
  { id: 2, key: "init_primary_brain", label: "Initialize Primary Brain" },
  { id: 3, key: "init_runtime_manager", label: "Initialize Agent Runtime Manager" },
  { id: 4, key: "load_global_config", label: "Load Global Configuration" },
  { id: 5, key: "load_agent_configs", label: "Load Agent Configurations" },
  { id: 6, key: "init_agent_memories", label: "Initialize Agent Memory Connections" },
  { id: 7, key: "start_agent_listeners", label: "Start Agent Event Listeners" },
  { id: 8, key: "init_jarvis", label: "Initialize JARVIS" },
  { id: 9, key: "init_maya", label: "Initialize MAYA" },
  { id: 10, key: "init_friday", label: "Initialize FRIDAY" },
  { id: 11, key: "init_prerona", label: "Initialize PRERONA" },
  { id: 12, key: "register_health_states", label: "Register Agent Health States" },
  { id: 13, key: "run_readiness_checks", label: "Run Readiness Checks" },
  { id: 14, key: "activate_mission_controller", label: "Activate Mission Controller" },
  { id: 15, key: "publish_system_readiness", label: "Publish System Readiness" }
]);

let watchdogTimer = null;
let lastHealthSnapshot = null;
let startupSummary = null;
let startupState = {
  running: false,
  complete: false,
  startedAt: "",
  finishedAt: "",
  durationMs: 0,
  stages: STARTUP_STAGE_DEFS.map(s => ({ ...s, status: "pending", durationMs: 0, detail: "", error: "" }))
};
let lastBrokerStatus = null;
let lastPortalStatus = null;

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
        try {
          await fsp.rename(src, dst);
        } catch {
          if (i === 1) continue;
        }
      }
    }
    if (!fsSync.existsSync(full)) {
      await fsp.writeFile(full, "", "utf8").catch(() => {});
      rotated.push({ file: ent.name, previousBytes: st.size });
    }
  }
  return rotated;
}

export async function getAssistantRuntimeStatus() {
  return {
    installed: true,
    controlCenterGateway: {
      listening: true,
      uptimeSeconds: Math.round(process.uptime()),
      pid: process.pid
    }
  };
}

export function assessMemoryPressure({ freeMemGB = 0, rssMB = 0 } = {}) {
  const free = Number(freeMemGB) || 0;
  const rss = Number(rssMB) || 0;
  // Node RSS alone is not system pressure when Linux still has healthy free RAM.
  // Escalate on low physical headroom; RSS is a secondary signal only below 0.9 GB.
  const memoryPressure = free < 0.6 || (free < 0.9 && rss > 900);
  return {
    memoryPressure,
    reason: free < 0.6 ? "low_free_physical_memory" : memoryPressure ? "high_node_rss_with_low_headroom" : ""
  };
}

export async function captureRuntimeHealthSnapshot({ probeNative = false, probeProviders = false, persistSnapshot = true } = {}) {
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
    lastPortalStatus = await getWaylandPortalStatus({ timeoutMs: 3000 }).catch(e => ({ ok: false, error: e.message }));
  }

  const db = getMemoryDb();
  const statRow = db.prepare("SELECT COALESCE(SUM(success_count),0) AS ok, COALESCE(SUM(failure_count),0) AS fail FROM strategy_outcomes").get();
  const totalOps = Number(statRow?.ok || 0) + Number(statRow?.fail || 0);
  const failureRate = totalOps > 0 ? +(Number(statRow.fail) / totalOps).toFixed(3) : 0;
  let taskTracesCount = 0;
  try {
    taskTracesCount = Number(db.prepare("SELECT COUNT(*) AS count FROM task_traces").get()?.count || 0);
  } catch { /* ignore if table unavailable */ }

  let registryStatus = { ready: false, specialistCount: 0, schemaVersion: "", error: "" };
  try {
    const reg = loadAgentRegistry();
    const count = Object.keys(reg.roles || {}).length;
    registryStatus = { ready: count === 12, specialistCount: count, schemaVersion: reg.schemaVersion, error: "" };
  } catch (err) {
    registryStatus.error = err?.message || String(err);
  }

  const executionMode = getExecutionModeSync();
  const brokerStatus = await getPrivilegedBrokerStatus().catch(e => ({ installed: false, connected: false, error: e.message }));
  lastBrokerStatus = brokerStatus;
  const brainQueueStatus = getBrainRuntimeStatus();

  const memoryAssessment = assessMemoryPressure({ freeMemGB, rssMB });
  const memoryPressure = memoryAssessment.memoryPressure;
  const diskLow = freeDiskGB > 0 && freeDiskGB < 2.0;
  const resourceStatus = killSwitch
    ? "halted_by_kill_switch"
    : (memoryPressure || diskLow)
      ? "degraded"
      : "healthy";

  const auditChain = verifyAuditChain();
  const nativeStatus = getNativeAgentStatus();
  const companion = getDesktopCompanionStatus();
  const providers = await getProviderReadiness({ probeLocal: Boolean(probeProviders), timeoutMs: 1200 }).catch(() => getPublicProviderConfig().catch(() => ({})));
  const missions = listMissions(20);
  const needsReconciliation = missions.filter(m => m.status === "reconciliation_required").length;

  const modelConfigured = Boolean(providers?.cloud?.configured || providers?.local?.configured);
  const localSelected = providers?.mode === "local" || (providers?.mode === "hybrid" && providers?.local?.configured && !providers?.cloud?.configured);
  const localUnreachable = Boolean(probeProviders && localSelected && providers?.local?.configured && providers?.local?.endpointReachable === false);
  const localMissingModel = Boolean(probeProviders && localSelected && providers?.local?.modelPresent === false);
  const localOversized = Boolean(localSelected && providers?.local?.fitsRam === false);

  const nativeReady = Boolean(nativeStatus?.executableExists || nativeStatus?.built);
  const issues = [];
  if (killSwitch) issues.push("kill_switch_active");
  if (!auditChain.valid) issues.push("audit_chain_invalid");
  if (!registryStatus.ready) issues.push("agent_registry_incomplete");
  if (!modelConfigured) issues.push("no_model_provider_configured");
  if (localUnreachable) issues.push("local_model_endpoint_unreachable");
  if (localMissingModel) issues.push("configured_local_model_missing");
  if (localOversized) issues.push("configured_local_model_exceeds_ram_profile");
  if (!nativeReady) issues.push("native_agent_not_built");
  if (nativeMetrics && nativeMetrics.ok === false) issues.push("native_agent_probe_failed");
  if (needsReconciliation > 0) issues.push("missions_pending_reconciliation");
  if (memoryPressure) issues.push("memory_pressure");
  if (diskLow) issues.push("low_disk_space");

  const readinessStatus = killSwitch
    ? "halted_by_kill_switch"
    : (!auditChain.valid || !modelConfigured || localUnreachable || localMissingModel)
      ? "blocked"
      : (localOversized || !nativeReady || (nativeMetrics && nativeMetrics.ok === false) || needsReconciliation > 0 || memoryPressure || diskLow)
        ? "degraded"
        : "ready";

  const status = killSwitch
    ? "halted_by_kill_switch"
    : (resourceStatus === "degraded" || readinessStatus !== "ready")
      ? "degraded"
      : "healthy";

  const resourceHealth = {
    status: resourceStatus,
    memoryPressure,
    diskLow,
    rssMB,
    heapUsedMB,
    freeMemGB,
    totalMemGB,
    freeDiskGB
  };
  const operationalReadiness = {
    status: readinessStatus,
    auditValid: Boolean(auditChain.valid),
    auditCount: Number(auditChain.count || 0),
    executionMode,
    killSwitchActive: killSwitch,
    agentRegistry: registryStatus,
    taskTracesCount,
    brainQueue: brainQueueStatus,
    privilegedBroker: brokerStatus,
    waylandPortal: lastPortalStatus,
    modelConfigured,
    providerMode: providers.mode || "hybrid",
    localModelAssessment: providers.local || null,
    nativeAgentBuilt: nativeReady,
    nativeAgentRunning: Boolean(nativeStatus?.processRunning),
    nativeMetricsOk: nativeMetrics ? nativeMetrics.ok !== false : null,
    desktopCompanionRunning: Boolean(companion?.running),
    needsReconciliation,
    issues
  };

  const detail = {
    pid: process.pid,
    nodeVersion: process.version,
    resourceHealth,
    operationalReadiness,
    nativeMetrics
  };

  let snapId = lastHealthSnapshot?.id || randomUUID();
  const now = new Date().toISOString();
  const statusChanged = !lastHealthSnapshot || lastHealthSnapshot.status !== status || lastHealthSnapshot.readinessStatus !== readinessStatus;
  if (persistSnapshot || statusChanged) {
    snapId = randomUUID();
    db.prepare(`
      INSERT INTO health_snapshots (id, rss_mb, heap_used_mb, free_mem_gb, free_disk_gb, failure_rate, status, detail_json, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(snapId, rssMB, heapUsedMB, freeMemGB, freeDiskGB, failureRate, status, JSON.stringify(detail), now);
    db.prepare(`
      DELETE FROM health_snapshots WHERE id NOT IN (
        SELECT id FROM health_snapshots ORDER BY created_at DESC LIMIT 400
      )
    `).run();
  }

  lastHealthSnapshot = {
    id: snapId,
    status,
    readinessStatus,
    resourceHealth,
    operationalReadiness,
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

export function getStartupLifecycleStatus() {
  return {
    running: startupState.running,
    complete: startupState.complete,
    startedAt: startupState.startedAt,
    finishedAt: startupState.finishedAt,
    durationMs: startupState.durationMs,
    stages: startupState.stages.map(s => ({ ...s })),
    summary: startupSummary
  };
}

export async function runStartupLifecycle({ probeNative = true, probes = {}, probeProviders = false, autoResumeAutonomous = true } = {}) {
  const startedMs = performance.now();
  const startedAt = new Date().toISOString();
  startupState = {
    running: true,
    complete: false,
    startedAt,
    finishedAt: "",
    durationMs: 0,
    stages: STARTUP_STAGE_DEFS.map(s => ({ ...s, status: "pending", durationMs: 0, detail: "", error: "" }))
  };

  let rotatedLogs = [];
  let reconciledMissions = [];
  let health = null;
  let assistant = null;
  let systemGraph = null;
  let desktopCompanion = { running: false, mode: "off", startedAt: "" };
  let privilegedBroker = { installed: false, connected: false, error: "" };
  let providerReadiness = {};
  let brainStatus = {};

  const runStage = async (stageNum, fn) => {
    const idx = stageNum - 1;
    const stage = startupState.stages[idx];
    const t0 = performance.now();
    stage.status = "running";
    emitEcosystemEvent("STARTUP_STAGE", { stage: { ...stage }, completed: idx, total: STARTUP_STAGE_DEFS.length });
    try {
      const res = await fn();
      stage.durationMs = Math.max(0, Math.round(performance.now() - t0));
      if (res && typeof res === "object" && res.status) {
        stage.status = res.status;
        stage.detail = String(res.detail || "");
        stage.error = String(res.error || "");
      } else {
        stage.status = "completed";
        stage.detail = typeof res === "string" ? res : String(res?.detail || "OK");
      }
    } catch (err) {
      stage.durationMs = Math.max(0, Math.round(performance.now() - t0));
      stage.status = "failed";
      stage.error = String(err?.message || err);
    }
    emitEcosystemEvent("STARTUP_STAGE", { stage: { ...stage }, completed: stageNum, total: STARTUP_STAGE_DEFS.length });
    return stage;
  };

  // Stage 1: Initialize ULTRON Core (DB + log rotation)
  await runStage(1, async () => {
    getMemoryDb();
    rotatedLogs = await rotateLogsIfNeeded().catch(() => []);
    return { detail: `SQLite core ready (rotated ${rotatedLogs.length} log(s))` };
  });

  // Stage 2: Initialize Primary Brain
  await runStage(2, async () => {
    brainStatus = getBrainRuntimeStatus();
    providerReadiness = await getProviderReadiness({ probeLocal: Boolean(probeProviders), timeoutMs: 1200 }).catch(() => ({}));
    return {
      status: brainStatus.maxConcurrent === 1 ? "completed" : "degraded",
      detail: `Single-Brain queue ready (maxConcurrent=${brainStatus.maxConcurrent}, mode=${providerReadiness.mode || "local"})`
    };
  });

  // Stage 3: Initialize Agent Runtime Manager
  await runStage(3, async () => {
    const res = await agentRuntimeManager.initializeAgent("ULTRON", { probes });
    return {
      status: res.healthStatus === "unavailable" ? "degraded" : "completed",
      detail: `ULTRON orchestrator ${res.runtimeState}/${res.healthStatus}`,
      error: res.lastError || ""
    };
  });

  // Stage 4: Load Global Configuration
  await runStage(4, async () => {
    const mode = getExecutionModeSync();
    loadAgentRegistry();
    return { detail: `Policy mode=${mode}, constitution & 12-role registry loaded` };
  });

  // Stage 5: Load Agent Configurations
  await runStage(5, async () => {
    const loaded = agentRuntimeManager.loadAgentConfigurations();
    return { detail: `Loaded ${loaded.length} primary agent profiles from ecosystem.json` };
  });

  // Stage 6: Initialize Agent Memory Connections
  await runStage(6, async () => {
    const mems = agentRuntimeManager.initAgentMemoryConnections();
    const scopes = Object.entries(mems).map(([k, v]) => `${k}:${v.count}`).join(", ");
    return { detail: `Connected 5 persona-attribution scopes over shared SQLite memory (${scopes}); Central Brain global recall can read across all personas.` };
  });

  // Stage 7: Start Agent Event Listeners
  await runStage(7, async () => {
    const listeners = agentRuntimeManager.startAgentEventListeners();
    return { detail: `Event bus listeners active for ${Object.keys(listeners).length} agents` };
  });

  // Stage 8: Initialize JARVIS
  await runStage(8, async () => {
    const r = await agentRuntimeManager.initializeAgent("JARVIS", { probes });
    return {
      status: r.healthStatus === "unavailable" ? "degraded" : "completed",
      detail: `JARVIS ${r.runtimeState} (${r.healthStatus})`,
      error: r.lastError || ""
    };
  });

  // Stage 9: Initialize MAYA (failures keep MAYA unavailable honestly without blocking other agents)
  await runStage(9, async () => {
    const r = await agentRuntimeManager.initializeAgent("MAYA", { probes });
    return {
      status: r.healthStatus === "unavailable" ? "degraded" : "completed",
      detail: `MAYA ${r.runtimeState} (${r.healthStatus})`,
      error: r.lastError || ""
    };
  });

  // Stage 10: Initialize FRIDAY
  await runStage(10, async () => {
    const r = await agentRuntimeManager.initializeAgent("FRIDAY", { probes });
    return {
      status: r.healthStatus === "unavailable" ? "degraded" : "completed",
      detail: `FRIDAY ${r.runtimeState} (${r.healthStatus})`,
      error: r.lastError || ""
    };
  });

  // Stage 11: Initialize PRERONA
  await runStage(11, async () => {
    const r = await agentRuntimeManager.initializeAgent("PRERONA", { probes });
    return {
      status: r.healthStatus === "unavailable" ? "degraded" : "completed",
      detail: `PRERONA ${r.runtimeState} (${r.healthStatus})`,
      error: r.lastError || ""
    };
  });

  // Stage 12: Register Agent Health States
  await runStage(12, async () => {
    const agents = agentRuntimeManager.listAgents();
    const healthy = agents.filter(a => a.healthStatus === "healthy").length;
    const degraded = agents.filter(a => a.healthStatus === "degraded").length;
    const unavailable = agents.filter(a => a.healthStatus === "unavailable").length;
    return { detail: `Registered ${agents.length} agents (${healthy} healthy, ${degraded} degraded, ${unavailable} unavailable)` };
  });

  // Stage 13: Run Readiness Checks
  await runStage(13, async () => {
    await agentRuntimeManager.runReadinessChecks({ probes });
    health = await captureRuntimeHealthSnapshot({ probeNative, probeProviders }).catch(() => null);
    assistant = await getAssistantRuntimeStatus({ checkProcess: false }).catch(() => null);
    startDesktopCompanion();
    desktopCompanion = getDesktopCompanionStatus();
    privilegedBroker = await getPrivilegedBrokerStatus().catch(e => ({ installed: false, connected: false, error: e.message }));
    return {
      status: health?.status === "halted_by_kill_switch" ? "degraded" : "completed",
      detail: `System health=${health?.status || "unknown"}, broker=${privilegedBroker.connected ? "connected" : "standby"}`
    };
  });

  // Stage 14: Activate Mission Controller
  await runStage(14, async () => {
    reconciledMissions = await reconcileInterruptedMissionsOnStartup().catch(() => []);
    if (autoResumeAutonomous !== false && getExecutionModeSync() === "autonomous" && !isKillSwitchActiveSync()) {
      const resumable = listMissions({ limit: 15 }).filter(m =>
        m && m.mode === "autonomous" && m.status === "interrupted" && String(m.id || "").startsWith("eco-")
      );
      for (const m of resumable.slice(0, 3)) {
        resumePersistedMission(m.id).catch(() => {});
      }
    }
    systemGraph = await refreshSystemGraphIfChanged().catch(err => ({ error: err.message }));
    return { detail: `Mission controller active (reconciled ${reconciledMissions.length} interrupted mission(s))` };
  });

  // Stage 15: Publish System Readiness
  await runStage(15, async () => {
    const agents = agentRuntimeManager.listAgents();
    const unavailableAgents = agents.filter(a => a.healthStatus === "unavailable").map(a => a.id);
    const degradedAgents = agents.filter(a => a.healthStatus === "degraded").map(a => a.id);
    try {
      publishAgentMessage({
        mission_id: "",
        source_agent: "ULTRON",
        target_agent: "ULTRON",
        event: "STARTUP_STAGE",
        status: unavailableAgents.length ? "degraded" : "ready",
        payload: {
          stageCount: 15,
          unavailableAgents,
          degradedAgents
        }
      });
    } catch {}
    return {
      status: unavailableAgents.length ? "degraded" : "completed",
      detail: unavailableAgents.length
        ? `Mission Control live (unavailable: ${unavailableAgents.join(", ")})`
        : "All 5 primary agents & Mission Control ready"
    };
  });

  const finishedAt = new Date().toISOString();
  const durationMs = Math.max(0, Math.round(performance.now() - startedMs));
  startupState.running = false;
  startupState.complete = true;
  startupState.finishedAt = finishedAt;
  startupState.durationMs = durationMs;

  const agentsList = agentRuntimeManager.listAgents();
  startupSummary = {
    startedAt,
    finishedAt,
    durationMs,
    complete: true,
    stageCount: startupState.stages.length,
    stages: startupState.stages.map(s => ({ ...s })),
    degradedAgents: agentsList.filter(a => a.healthStatus === "degraded").map(a => a.id),
    unavailableAgents: agentsList.filter(a => a.healthStatus === "unavailable").map(a => a.id),
    rotatedLogs,
    reconciledMissions,
    healthStatus: health?.status || "unknown",
    calibration: agentRuntimeManager.getCalibrationSnapshot(),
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
      stageCount: startupState.stages.length,
      durationMs,
      rotatedLogCount: rotatedLogs.length,
      reconciledMissionCount: reconciledMissions.length,
      unavailableAgents: startupSummary.unavailableAgents,
      healthStatus: health?.status || "unknown"
    }
  });
  return { startupSummary, health, assistant, systemGraph: startupSummary.systemGraph, startupState: getStartupLifecycleStatus() };
}

export function startRuntimeWatchdog(intervalMs = 60_000) {
  if (watchdogTimer) return;
  watchdogTimer = setInterval(() => {
    rotateLogsIfNeeded().catch(() => {});
    captureRuntimeHealthSnapshot({ probeNative: false, persistSnapshot: false }).catch(() => {});
    agentRuntimeManager.checkSystemHealthAndAlert().catch(() => {});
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

export function getV2ArchitectureStatus() {
  const db = getMemoryDb();
  let taskTracesCount = 0;
  try {
    taskTracesCount = Number(db.prepare("SELECT COUNT(*) AS count FROM task_traces").get()?.count || 0);
  } catch { /* ignore */ }
  let registryInfo = { ready: false, schemaVersion: "", constitutionVersion: "" };
  try {
    const reg = loadAgentRegistry();
    registryInfo = {
      ready: Object.keys(reg.roles || {}).length === 12,
      schemaVersion: reg.schemaVersion,
      constitutionVersion: reg.constitutionVersion
    };
  } catch { /* ignore */ }
  const audit = verifyAuditChain();
  const policyMode = getExecutionModeSync();
  const killSwitchActive = fsSync.existsSync(path.join(DATA_ROOT, "KILL_SWITCH"));
  const specialists = listV2SpecialistAgents();

  return {
    architectureVersion: "2.0",
    layers: {
      humanInterface: { transport: "http+sse", controlCenter: true },
      centralBrainRuntime: getBrainRuntimeStatus(),
      multiAgentOrchestration: {
        specialistCount: specialists.length,
        specialists: specialists.map(a => a.id),
        registryReady: registryInfo.ready,
        schemaVersion: registryInfo.schemaVersion,
        constitutionVersion: registryInfo.constitutionVersion,
        structuredHandoff: true
      },
      unifiedMemory: {
        ...getMemoryGatewayStatus(),
        taskTracesCount
      },
      executionEngine: {
        contractVersion: 1,
        closedLoop: ["observe", "plan", "classify", "authorize", "act", "verify", "recover", "checkpoint"]
      },
      linuxPerception: {
        ...getNativeAgentStatus(),
        waylandPortal: lastPortalStatus
      },
      securityControl: {
        auditValid: audit.valid,
        auditCount: audit.count,
        permissionModel: ["L0", "L1", "L2", "L3"],
        policyMode,
        killSwitchActive,
        privilegedBroker: lastBrokerStatus
      }
    }
  };
}

export async function getLiveV2ArchitectureStatus({ probeNative = false } = {}) {
  lastBrokerStatus = await getPrivilegedBrokerStatus().catch(e => ({ installed: false, connected: false, error: e.message }));
  if (probeNative) {
    lastPortalStatus = await getWaylandPortalStatus({ timeoutMs: 3000 }).catch(e => ({ ok: false, error: e.message }));
  }
  return getV2ArchitectureStatus();
}

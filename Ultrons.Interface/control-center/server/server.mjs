import http from "node:http";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { randomUUID } from "node:crypto";
import { ensureStore, readJson, updateJson, logEvent, APP_ROOT, DATA_ROOT } from "../../../Ultrons.Memory/store/store.mjs";
import {
  getExecutionMode,
  setExecutionMode,
  describeExecutionMode,
  getModeSwitchAuditLog,
  issueApprovalToken,
  classifyToolRisk,
  describeActionConsequences
} from "../../../Ultrons.Memory/store/mode-policy.mjs";
import { bootstrapMemoryDbFromJson, getMemoryDb, getMemoryStats, listMemories, listTaskTraces, listAgentMessages, appendAuditEntry, verifyAuditChain, getConversationSummary } from "../../../Ultrons.Memory/store/memory-db.mjs";
import { backfillMemoryEmbeddings, searchMemoryHybridVector } from "../../../Ultrons.Memory/store/vector-memory.mjs";
import { getOwnerProfile, updateOwnerProfile as saveOwnerProfile, getMemoryGatewayStatus, listMemory, retrieveAgentMemory, getAgentMemoryStats } from "../../../Ultrons.Memory/store/memory-gateway.mjs";
import { listAgentDefinitions, getPrimaryAgentPolicy } from "../../../Ultrons.Brain/orchestrator/agent-registry.mjs";
import { getBrainRuntimeStatus } from "../../../Ultrons.Brain/runtime/brain-queue.mjs";
import { getPrivilegedBrokerStatus } from "../../../Ultrons.Security/privileged/privileged-broker.mjs";
import { listAutopilotMissions, saveAutopilotMission, deleteAutopilotMission, runAutopilotMissionNow } from "../../../Ultrons.Execution/system/autopilot-scheduler.mjs";
import { runAssistantTurn, runPrimaryAgentTurn } from "../../../Ultrons.Brain/orchestrator/agents.mjs";
import { getExecutionModeSync } from "../../../Ultrons.Security/policy/mode-store.mjs";
import { planGoalWorkflow, runGoalWorkflow } from "../../../Ultrons.Brain/orchestrator/goal-workflow.mjs";
import { getPublicProviderConfig, getProviderReadiness, saveProviderConfig } from "../../../Ultrons.Brain/model-router/providers.mjs";
import { executeTool } from "../../../Ultrons.Execution/tools/tools.mjs";
import { getMissionLeaseStatus } from "../../../Ultrons.Security/policy/mission-leases.mjs";
import { runNativeLinuxPerceive, checkGitAvailability } from "../../../Ultrons.Execution/tools/native-and-agy.mjs";
import { shutdownNativeAgent, getNativeOsSnapshot, getNativeAgentStatus, getWaylandPortalStatus } from "../../../Ultrons.Execution/desktop/native-client.mjs";
import { stopDesktopCompanion } from "../../../Ultrons.Execution/desktop/companion.mjs";
import { shutdownVoiceDaemon, publishVoicePipelineEvent, createChunkedSpeechStream } from "../../../Ultrons.Execution/voice/voice-service.mjs";
import { startProcessMonitor, stopProcessMonitor, getProcessMonitorStatus, takeProcessMonitorSnapshot } from "../../../Ultrons.Execution/system/process-monitor.mjs";
import { startProactiveEngine, stopProactiveEngine, getProactiveEngineStatus } from "../../../Ultrons.Execution/system/proactive-engine.mjs";
import { startOsEventDaemon, stopOsEventDaemon } from "../../../Ultrons.Execution/system/os-event-daemon.mjs";
import { shutdownTerminalSessions } from "../../../Ultrons.Execution/system/terminal-manager.mjs";
import { observeSuccessfulWorkflow, getAutoMacroDetectorStatus } from "../../../Ultrons.Agents/skill-macros/auto-macro-detector.mjs";
import { resolveBuiltinFastCommand } from "../../../Ultrons.Brain/orchestrator/fast-command-router.mjs";
import { discoverLocalServer, localLlmStatus, get12GBRamProfile, getHybridEngineStatus, runTwoTierHybridTurn } from "../../../Ultrons.Brain/local-llm/index.mjs";
import { getEngineeringStatus } from "../../../Ultrons.Execution/engines/code-engine/bridge.mjs";
import { listMissions } from "../../../Ultrons.Execution/missions/mission-supervisor.mjs";
import * as runtimeGateway from "../../../Ultrons.Brain/runtime/gateway.mjs";
import { subscribeEcosystemEvents, publishAgentMessage } from "../../../Ultrons.Brain/runtime/agent-event-bus.mjs";
import { agentRuntimeManager } from "../../../Ultrons.Brain/runtime/agent-runtime-manager.mjs";
import { runEcosystemMission, startAutonomousBackgroundMission, handlePreronaConversation, classifyEcosystemIntent, classifyAgentIntentSmart, getUnifiedEcosystemStatus } from "../../../Ultrons.Brain/orchestrator/ecosystem-mission.mjs";
import { PRIMARY_AGENT_IDS, getAgentIdentity, getAgentVoiceProfile, listAgentIdentities } from "../../../Ultrons.Brain/orchestrator/agent-identity.mjs";
import { listAgentSkills } from "../../../Ultrons.Agents/skill-macros/agent-skills.mjs";
import {
  getAgentChatHistory,
  getAgentTurnContextHistory,
  recordAgentChatTurn,
  clearAgentChatHistory,
  getAllAgentConversationSummaries,
  getSessionActiveAgent,
  setSessionActiveAgent,
  clearSessionActiveAgent
} from "../../../Ultrons.Brain/runtime/conversation-store.mjs";
import { buildPreronaCompanionState } from "../../../Ultrons.Brain/orchestrator/prerona-companion.mjs";

const {
  runStartupLifecycle,
  startRuntimeWatchdog,
  stopRuntimeWatchdog,
  captureRuntimeHealthSnapshot,
  getAssistantRuntimeStatus,
  rotateLogsIfNeeded
} = runtimeGateway;
import {
  KILL_SWITCH_PATH,
  PORT,
  HOST,
  isKillSwitchActive,
  requireKillSwitchOff,
  send,
  verifySameOriginAndJson,
  bodyJson,
  safeString,
  serveStatic,
  initLocalApiToken
} from "./http-utils.mjs";
import { buildPendingChangeView, handleChangeRoutes } from "./routes/changes.mjs";
import { handleBridgeRoutes } from "./routes/bridges.mjs";
import { handleComputerRoutes } from "./routes/computer.mjs";
import { handleMissionAndSkillRoutes } from "./routes/missions-and-skills.mjs";

const PKG = JSON.parse(await fs.readFile(path.join(APP_ROOT, "package.json"), "utf8"));
const APP_VERSION = PKG.version || "1.0.0";

const LOCAL_API_TOKEN = initLocalApiToken(DATA_ROOT);

const failedAuthStats = { total: 0, unauthorized401: 0, forbidden403: 0, recent: [] };

function recordFailedAuth(guard, req) {
  if (guard.status !== 401 && guard.status !== 403) return;
  failedAuthStats.total++;
  if (guard.status === 401) failedAuthStats.unauthorized401++;
  if (guard.status === 403) failedAuthStats.forbidden403++;
  failedAuthStats.recent.unshift({
    status: guard.status,
    method: req.method,
    path: String(req.url || "").split("?")[0].slice(0, 120),
    error: guard.error,
    at: new Date().toISOString()
  });
  failedAuthStats.recent = failedAuthStats.recent.slice(0, 20);
  try {
    appendAuditEntry({
      trustTier: "L2",
      action: "http_auth_rejected",
      actor: "control-center",
      detail: { status: guard.status, path: String(req.url || "").split("?")[0].slice(0, 120), error: guard.error }
    });
  } catch {}
}

const server = http.createServer(async (req, res) => {
  try {
    const activePort = server.address()?.port || PORT;
    const guard = verifySameOriginAndJson(req, activePort, LOCAL_API_TOKEN);
    if (guard) {
      recordFailedAuth(guard, req);
      send(res, guard.status, { error: guard.error });
      return;
    }

    const url = new URL(req.url, `http://127.0.0.1:${activePort}`);
    if (req.method === "GET" && url.pathname === "/api/health") {
      const startup = typeof runtimeGateway.getStartupLifecycleStatus === "function"
        ? runtimeGateway.getStartupLifecycleStatus()
        : { complete: false };
      send(res, 200, {
        ok: true,
        name: "ULTRON",
        version: APP_VERSION,
        host: HOST,
        port: activePort,
        uptimeSeconds: Math.round(process.uptime()),
        startupComplete: Boolean(startup.complete),
        dataDirectory: DATA_ROOT
      });
      return;
    }
    if (req.method === "GET" && url.pathname === "/api/mode") {
      const mode = await getExecutionMode();
      send(res, 200, {
        ok: true,
        ...describeExecutionMode(mode),
        modeHistory: getModeSwitchAuditLog({ limit: 20 })
      });
      return;
    }
    if (req.method === "POST" && url.pathname === "/api/mode") {
      const input = await bodyJson(req);
      const updated = await setExecutionMode(input.mode, {
        actor: "owner",
        reason: safeString(input.reason || "", 200)
      });
      send(res, 200, {
        ok: true,
        ...updated,
        modeHistory: getModeSwitchAuditLog({ limit: 20 })
      });
      return;
    }
    if (req.method === "POST" && url.pathname.startsWith("/api/actions/")) {
      const parts = url.pathname.split("/"), actionId = parts[3], verb = parts[4];
      const db = await readJson("pending-actions.json", { items: [] });
      const item = (db.items || []).find(x => x.id === actionId && x.status === "pending");
      if (!item) return send(res, 404, { error: "Pending action not found." });
      const canonicalTool = item.canonicalTool || item.tool;
      const riskLevel = item.riskLevel || classifyToolRisk(canonicalTool, item.args || {});
      const expectedConsequences = item.expectedConsequences || describeActionConsequences(canonicalTool, item.args || {});
      if (verb === "reject") {
        const input = await bodyJson(req).catch(() => ({}));
        const reviewedAt = new Date().toISOString();
        await updateJson("pending-actions.json", { items: [] }, latest => {
          const t = latest.items.find(x => x.id === actionId && x.status === "pending");
          if (t) {
            t.status = "rejected";
            t.riskLevel = riskLevel;
            t.expectedConsequences = expectedConsequences;
            t.reviewedBy = "owner";
            t.reviewedAt = reviewedAt;
            t.rejectionReason = safeString(input?.reason || "", 300);
          }
          return latest;
        });
        appendAuditEntry({ trustTier: riskLevel, action: "pending_action_rejected", actor: "owner", detail: { id: actionId, tool: item.tool, canonicalTool } });
        await logEvent("approval", `Owner rejected pending action '${item.tool}'`, { id: actionId, tool: item.tool, riskLevel });
        return send(res, 200, { ok: true, status: "rejected", riskLevel });
      }
      if (verb === "approve") {
        if (!(await requireKillSwitchOff(res))) return;
        const expiresMs = item.expiresAt ? Date.parse(item.expiresAt) : NaN;
        if (Number.isFinite(expiresMs) && Date.now() > expiresMs) {
          await updateJson("pending-actions.json", { items: [] }, latest => {
            const t = latest.items.find(x => x.id === actionId && x.status === "pending");
            if (t) {
              t.status = "expired";
              t.reviewedAt = new Date().toISOString();
            }
            return latest;
          });
          appendAuditEntry({
            trustTier: riskLevel,
            action: "pending_action_expired",
            actor: "policy",
            detail: { id: actionId, tool: item.tool, canonicalTool, expiresAt: item.expiresAt }
          });
          await logEvent("approval", `Rejected expired pending action '${item.tool}'`, { id: actionId, tool: item.tool, expiresAt: item.expiresAt });
          return send(res, 410, { ok: false, status: "expired", error: "Pending action approval expired." });
        }
        const issued = issueApprovalToken({
          tool: canonicalTool,
          canonicalTool,
          args: item.args || {},
          operationId: actionId,
          missionId: item.missionId || "",
          ownerIdentity: "owner"
        });
        const result = await executeTool(item.tool, { ...(item.args || {}) }, {
          approvalToken: issued.token,
          operationId: actionId,
          missionId: item.missionId || "",
          actorRole: "owner",
          ownerIdentity: "owner"
        });
        const reviewedAt = new Date().toISOString();
        await updateJson("pending-actions.json", { items: [] }, latest => {
          const t = latest.items.find(x => x.id === actionId && x.status === "pending");
          if (t) {
            t.status = "approved";
            t.riskLevel = riskLevel;
            t.expectedConsequences = expectedConsequences;
            t.approvalRef = issued.operationId;
            t.reviewedBy = "owner";
            t.reviewedAt = reviewedAt;
            t.result = result;
          }
          return latest;
        });
        appendAuditEntry({ trustTier: "L3", action: "pending_action_approved", actor: "owner", detail: { id: actionId, tool: item.tool, canonicalTool, approvalRef: issued.operationId } });
        await logEvent("approval", `Owner approved and executed '${item.tool}'`, { id: actionId, tool: item.tool, approvalRef: issued.operationId });
        return send(res, 200, { ok: true, status: "approved", approvalRef: issued.operationId, riskLevel, result });
      }
      return send(res, 404, { error: "Unknown action operation." });
    }
    if (req.method === "GET" && url.pathname === "/api/traces") {
      const items = listTaskTraces({
        missionId: safeString(url.searchParams.get("missionId") || "", 128),
        agentId: safeString(url.searchParams.get("agentId") || "", 128),
        taskId: safeString(url.searchParams.get("taskId") || "", 128),
        limit: Number(url.searchParams.get("limit")) || 50
      });
      send(res, 200, { ok: true, count: items.length, items });
      return;
    }
    if (req.method === "GET" && url.pathname === "/api/v2/status") {
      const mode = await getExecutionMode();
      const killSwitch = await isKillSwitchActive();
      const modeHistory = getModeSwitchAuditLog({ limit: 20 });
      const traces = listTaskTraces({ limit: 30 });
      const missions = listMissions(25);
      const pubProviders = await getPublicProviderConfig().catch(() => null);
      const agents = listAgentDefinitions().map(a => {
        let activeNode = null;
        let activeMission = null;
        for (const m of missions) {
          const hit = (m.dagNodes || []).find(n => (n.role === a.id || (a.aliases || []).includes(n.role)) && ["running", "retrying"].includes(n.status));
          if (hit) { activeNode = hit; activeMission = m; break; }
        }
        const agentTraces = traces.filter(t => t.agentId === a.id);
        return {
          id: a.id,
          role: a.role,
          status: activeNode ? "running" : "standby",
          activeMissionId: activeMission?.id || null,
          currentTask: activeNode ? (activeNode.title || activeNode.nodeId) : null,
          traceCount: agentTraces.length,
          lastTraceAt: agentTraces[0]?.createdAt || null,
          responsibility: a.responsibility,
          memoryScope: a.memoryScope,
          maxRiskLevel: a.maxRiskLevel,
          allowedTools: a.allowedTools,
          allowedToolsCount: a.allowedTools.length,
          forbiddenToolsCount: a.forbiddenTools.length,
          executionBudget: a.executionBudget,
          defaultTimeoutSeconds: a.defaultTimeoutSeconds
        };
      });
      const db = getMemoryDb();
      const traceCount = Number(db.prepare("SELECT COUNT(*) AS count FROM task_traces").get()?.count || 0);
      const entitySummaries = db.prepare("SELECT * FROM entity_summaries ORDER BY updated_at DESC LIMIT 20").all();
      let v2Architecture = null;
      if (typeof runtimeGateway.getLiveV2ArchitectureStatus === "function") {
        try { v2Architecture = await runtimeGateway.getLiveV2ArchitectureStatus({ probeNative: true }); } catch {}
      } else if (typeof runtimeGateway.getV2ArchitectureStatus === "function") {
        try { v2Architecture = await Promise.resolve(runtimeGateway.getV2ArchitectureStatus()); } catch {}
      }
      const wayland = v2Architecture?.layers?.linuxPerception?.waylandPortal
        ?? await getWaylandPortalStatus({ timeoutMs: 2000 }).catch(e => ({ ok: false, error: e.message }));
      const broker = v2Architecture?.layers?.securityControl?.privilegedBroker
        ?? await getPrivilegedBrokerStatus().catch(e => ({ connected: false, error: e.message }));
      const mem = process.memoryUsage();
      const activeProviderMode = pubProviders?.mode || "local";
      const activeModelName = activeProviderMode === "cloud"
        ? (pubProviders?.cloud?.model || "cloud-unconfigured")
        : (pubProviders?.local?.model || get12GBRamProfile().preferredModel || "local-unconfigured");
      send(res, 200, {
        ok: true,
        architectureVersion: "2.0",
        v2Architecture,
        executionMode: { ...describeExecutionMode(mode), history: modeHistory },
        policy: { mode, history: modeHistory, failedAuth: failedAuthStats, killSwitch },
        agents,
        traces: { count: traceCount, recent: traces },
        brainRuntime: {
          ...getBrainRuntimeStatus(),
          activeProvider: activeProviderMode,
          activeModel: activeModelName,
          ramProfile: get12GBRamProfile(),
          tokenBudget: 8192,
          rssMB: +(mem.rss / (1024 * 1024)).toFixed(2),
          freeMemGB: +(os.freemem() / 1024 ** 3).toFixed(2),
          totalMemGB: +(os.totalmem() / 1024 ** 3).toFixed(2)
        },
        missions,
        wayland,
        nativeAgent: getNativeAgentStatus(),
        memory: { ...getMemoryGatewayStatus(), entitySummaries },
        security: {
          killSwitch,
          auditChain: verifyAuditChain(),
          broker,
          failedAuth: failedAuthStats
        }
      });
      return;
    }
    if (req.method === "GET" && url.pathname === "/api/state") {
      const [memory, skills, tasks, events, changes, pendingActionsDb, chats, providers, killSwitch, executionMode] = await Promise.all([
        readJson("memory.json", { items: [] }),
        readJson("skills.json", { items: [] }),
        readJson("tasks.json", { items: [] }),
        readJson("events.json", { items: [] }),
        readJson("changes.json", { items: [] }),
        readJson("pending-actions.json", { items: [] }),
        readJson("chats.json", { items: [] }),
        getPublicProviderConfig(),
        isKillSwitchActive(),
        getExecutionMode()
      ]);
      const pendingChanges = await Promise.all(
        changes.items.filter(x => x.status === "pending").map(buildPendingChangeView)
      );
      const pendingActions = (pendingActionsDb.items || []).filter(x => x.status === "pending").slice(0, 30).map(a => ({
        ...a,
        riskLevel: a.riskLevel || classifyToolRisk(a.canonicalTool || a.tool, a.args || {}),
        expectedConsequences: a.expectedConsequences || describeActionConsequences(a.canonicalTool || a.tool, a.args || {})
      }));
      const actionHistory = (pendingActionsDb.items || []).filter(x => x.status !== "pending").slice(0, 20);
      const recentChanges = changes.items
        .filter(x => x.status === "approved" || x.status === "rolled_back")
        .slice(0, 15)
        .map(({ content, ...meta }) => meta);
      const ftsMemory = listMemory({ limit: 150 });
      send(res, 200, {
        memory: ftsMemory.length ? ftsMemory : memory.items.slice(0, 100),
        memoryStats: getMemoryStats(),
        memoryGateway: getMemoryGatewayStatus(),
        skills: skills.items,
        tasks: tasks.items.slice(0, 30),
        missions: listMissions(25).map(m => ({ ...m, autonomyLease: getMissionLeaseStatus(m.id) })),
        events: events.items.slice(0, 60),
        changes: pendingChanges,
        pendingActions,
        actionHistory,
        recentChanges,
        chatHistory: (chats.items || []).slice(-60),
        killSwitch,
        executionMode,
        executionModeInfo: describeExecutionMode(executionMode),
        modeHistory: getModeSwitchAuditLog({ limit: 15 }),
        providers,
        processMonitor: getProcessMonitorStatus(),
        proactiveEngine: getProactiveEngineStatus(),
        pc: {
          platform: os.platform(),
          release: os.release(),
          cpu: os.cpus()[0]?.model || "Unknown",
          cores: os.cpus().length,
          totalGB: +(os.totalmem() / 1024 ** 3).toFixed(1),
          freeGB: +(os.freemem() / 1024 ** 3).toFixed(1),
          uptimeHours: +(os.uptime() / 3600).toFixed(1)
        }
      });
      return;
    }
    if (req.method === "GET" && url.pathname === "/api/process-monitor") {
      send(res, 200, getProcessMonitorStatus());
      return;
    }
    if (req.method === "GET" && url.pathname === "/api/process-monitor/snapshot") {
      send(res, 200, await takeProcessMonitorSnapshot());
      return;
    }
    if (req.method === "GET" && url.pathname === "/api/proactive/status") {
      send(res, 200, getProactiveEngineStatus());
      return;
    }
    if (req.method === "GET" && url.pathname === "/api/auto-macros/status") {
      send(res, 200, await getAutoMacroDetectorStatus());
      return;
    }
    if (req.method === "GET" && url.pathname === "/api/chat/history") {
      const qAgent = safeString(url.searchParams.get("agent") || "", 32).toUpperCase();
      if (PRIMARY_AGENT_IDS.includes(qAgent)) {
        const items = getAgentChatHistory(qAgent, { limit: Number(url.searchParams.get("limit")) || 60 });
        send(res, 200, { ok: true, agentId: qAgent, items });
        return;
      }
      const chats = await readJson("chats.json", { items: [] });
      send(res, 200, { items: (chats.items || []).slice(-60) });
      return;
    }
    const agentHistMatch = url.pathname.match(/^\/api\/agents\/([A-Za-z0-9_-]+)\/chat\/history$/);
    if (agentHistMatch && req.method === "GET") {
      const targetId = agentHistMatch[1].toUpperCase();
      if (!PRIMARY_AGENT_IDS.includes(targetId)) return send(res, 404, { error: "Unknown primary agent." });
      const items = getAgentChatHistory(targetId, { limit: Number(url.searchParams.get("limit")) || 60 });
      const compacted = getConversationSummary(targetId);
      send(res, 200, { ok: true, agentId: targetId, identity: getAgentIdentity(targetId), rollingSummary: compacted?.summary || "", items });
      return;
    }
    if (agentHistMatch && req.method === "DELETE") {
      const targetId = agentHistMatch[1].toUpperCase();
      if (!PRIMARY_AGENT_IDS.includes(targetId)) return send(res, 404, { error: "Unknown primary agent." });
      const cleared = clearAgentChatHistory(targetId);
      send(res, 200, cleared);
      return;
    }
    const agentDashMatch = url.pathname.match(/^\/api\/agents\/([A-Za-z0-9_-]+)\/dashboard$/);
    if (agentDashMatch && req.method === "GET") {
      const targetId = agentDashMatch[1].toUpperCase();
      if (!PRIMARY_AGENT_IDS.includes(targetId)) return send(res, 404, { error: "Unknown primary agent." });
      const identity = getAgentIdentity(targetId);
      const runtimeAgent = agentRuntimeManager.getAgent(targetId)?.toPublicObject() || null;
      const policy = getPrimaryAgentPolicy(targetId);
      const skills = await listAgentSkills(targetId).catch(() => []);
      const memory = await retrieveAgentMemory(targetId, "", { limit: 10 }).catch(() => ({ memories: [] }));
      const conversationHistory = getAgentChatHistory(targetId, { limit: 40 });
      const conversationSummary = getAllAgentConversationSummaries()[targetId] || { agentId: targetId, messageCount: 0, activeTopics: [] };
      const companion = targetId === "PRERONA"
        ? buildPreronaCompanionState({
            conversationHistory,
            memories: memory.memories || [],
            profile: await getOwnerProfile().catch(() => null),
            missions: listMissions({ limit: 4 })
          })
        : null;
      send(res, 200, {
        ok: true,
        agentId: targetId,
        identity,
        runtime: runtimeAgent,
        permissions: policy ? { maxRiskLevel: policy.maxRiskLevel, memoryScope: policy.memoryScope, toolCount: policy.allowedTools.length, allowedTools: policy.allowedTools.slice(0, 30) } : null,
        skills,
        memory: { scope: identity.memoryScope, count: (getAgentMemoryStats()[identity.memoryScope] || 0), recent: (memory.memories || []).slice(0, 6) },
        conversationSummary,
        conversationHistory,
        ...(companion ? { companion: { mood: companion.mood, activeTopics: companion.activeTopics, motivationAdvice: companion.motivationAdvice, recentMissions: companion.recentMissions } } : {})
      });
      return;
    }
    if (req.method === "GET" && url.pathname === "/api/profile") {
      send(res, 200, { ok: true, profile: await getOwnerProfile() });
      return;
    }
    if (req.method === "POST" && url.pathname === "/api/profile") {
      const input = await bodyJson(req);
      const profile = await saveOwnerProfile(input, { replace: input.replace === true, source: "owner" });
      send(res, 200, { ok: true, profile });
      return;
    }
    if (req.method === "POST" && url.pathname === "/api/workflows/goal") {
      if (!(await requireKillSwitchOff(res, "ULTRON emergency kill-switch is active; goal workflows are blocked."))) return;
      const input = await bodyJson(req);
      const goal = safeString(input.goal || input.objective, 6000);
      if (goal.length < 5) return send(res, 400, { error: "Goal must contain at least 5 characters." });
      if (input.planOnly === true || input.dryRun === true) {
        const plan = await planGoalWorkflow(goal, { customSteps: Array.isArray(input.steps) ? input.steps : null });
        send(res, 200, { ok: true, dryRun: true, ...plan });
        return;
      }
      const result = await runGoalWorkflow({
        goal,
        visibleBrowser: input.visibleBrowser !== false,
        persistentProfile: input.persistentProfile !== false,
        escalateOnFailure: input.escalateOnFailure !== false,
        customSteps: Array.isArray(input.steps) ? input.steps : null
      });
      send(res, 200, result);
      return;
    }
    if (req.method === "GET" && url.pathname === "/api/autopilot/missions") {
      send(res, 200, { ok: true, items: await listAutopilotMissions() });
      return;
    }
    if (req.method === "POST" && url.pathname === "/api/autopilot/missions") {
      const input = await bodyJson(req);
      const saved = await saveAutopilotMission(input);
      send(res, 201, { ok: true, item: saved });
      return;
    }
    if (req.method === "DELETE" && url.pathname.startsWith("/api/autopilot/missions/")) {
      const id = url.pathname.split("/").pop();
      send(res, 200, await deleteAutopilotMission(id));
      return;
    }
    if (req.method === "POST" && url.pathname.startsWith("/api/autopilot/missions/") && url.pathname.endsWith("/run")) {
      if (!(await requireKillSwitchOff(res, "ULTRON emergency kill-switch is active; autopilot missions are blocked."))) return;
      const parts = url.pathname.split("/");
      const id = parts[4];
      const input = await bodyJson(req);
      const resRun = await runAutopilotMissionNow(id, { dryRun: Boolean(input.dryRun) });
      send(res, 200, resRun);
      return;
    }
    if (req.method === "GET" && url.pathname === "/api/memory/semantic") {
      const q = safeString(url.searchParams.get("q") || "", 500);
      const tier = safeString(url.searchParams.get("tier") || "", 30) || null;
      send(res, 200, await searchMemoryHybridVector(q, { tier, limit: Number(url.searchParams.get("limit")) || 12 }));
      return;
    }
    if (req.method === "POST" && url.pathname === "/api/memory/embed-backfill") {
      const input = await bodyJson(req);
      send(res, 200, await backfillMemoryEmbeddings({ limit: Number(input.limit) || 40 }));
      return;
    }
    if (req.method === "DELETE" && url.pathname === "/api/chat/history") {
      const qAgent = safeString(url.searchParams.get("agent") || "", 32).toUpperCase();
      if (PRIMARY_AGENT_IDS.includes(qAgent)) {
        send(res, 200, clearAgentChatHistory(qAgent));
        return;
      }
      await updateJson("chats.json", { items: [] }, () => ({ items: [] }));
      await logEvent("chat", "Owner cleared server chat history");
      send(res, 200, { ok: true });
      return;
    }
    const directAgentChatMatch = url.pathname.match(/^\/api\/agents\/([A-Za-z0-9_-]+)\/chat(\/stream)?$/);
    if (req.method === "POST" && (["/api/chat", "/api/chat/stream"].includes(url.pathname) || directAgentChatMatch)) {
      const forcedAgentId = directAgentChatMatch ? directAgentChatMatch[1].toUpperCase() : "";
      if (forcedAgentId && !PRIMARY_AGENT_IDS.includes(forcedAgentId)) {
        return send(res, 404, { error: "Unknown primary agent." });
      }
      if (!(await requireKillSwitchOff(res, "ULTRON emergency kill-switch is active. Disable it in Desktop Control before sending commands."))) return;
      const input = await bodyJson(req), text = safeString(input.text || input.message, 12000);
      if (!text) return send(res, 400, { error: "Message is empty." });
      const requestedAgent = String(forcedAgentId || input.agent || "").trim().toUpperCase();
      const hasExplicitPrimary = PRIMARY_AGENT_IDS.includes(requestedAgent);
      const storedChats = input.freshSession === true
        ? { items: [] }
        : (hasExplicitPrimary ? { items: getAgentTurnContextHistory(requestedAgent, { limit: 12 }) } : await readJson("chats.json", { items: [] }));
      const fallbackHistory = (storedChats.items || []).slice(-12).map(x => ({ role: x.role, content: x.content }));
      const history = hasExplicitPrimary && input.freshSession !== true
        ? fallbackHistory
        : (input.freshSession === true
            ? (Array.isArray(input.history)
                ? input.history.filter(x => x && typeof x === "object" && ["user", "assistant"].includes(x.role)).slice(-12).map(x => ({ role: x.role, content: safeString(x.content, 10000) }))
                : [])
            : (Array.isArray(input.history) && input.history.length
                ? input.history.filter(x => x && typeof x === "object" && ["user", "assistant"].includes(x.role)).slice(-12).map(x => ({ role: x.role, content: safeString(x.content, 10000) }))
                : fallbackHistory));
      const requestId = safeString(input.requestId || randomUUID(), 120);
      const streaming = url.pathname === "/api/chat/stream" || Boolean(directAgentChatMatch && directAgentChatMatch[2]);
      const turnController = new AbortController();
      const onClientAbort = () => {
        if (!res.writableEnded) turnController.abort(new Error("Client disconnected."));
      };
      req.once("aborted", onClientAbort);
      res.once("close", onClientAbort);
      res.once("finish", () => {
        req.off("aborted", onClientAbort);
        res.off("close", onClientAbort);
      });
      const emitSse = (event, payload) => {
        if (!streaming || res.destroyed || res.writableEnded) return;
        res.write("event: " + event + "\n");
        res.write("data: " + JSON.stringify(payload ?? {}) + "\n\n");
      };
      if (streaming) {
        res.writeHead(200, {
          "content-type": "text/event-stream; charset=utf-8",
          "cache-control": "no-cache, no-transform",
          connection: "keep-alive",
          "x-accel-buffering": "no"
        });
        res.flushHeaders?.();
        emitSse("status", { stage: "received", requestId });
      }
      const osSnapshot = await getNativeOsSnapshot({ windowLimit: 5, timeoutMs: 3500 }).catch(() => null);
      if (streaming) emitSse("status", { stage: "context_ready", snapshotAvailable: Boolean(osSnapshot) });
      const createFastTokenGate = (onReady = null) => {
        let pending = "";
        let escalated = false;
        const sentinel = "ESCALATE_DEEP";
        const emitReady = chunk => {
          if (streaming) emitSse("token", { text: chunk });
          onReady?.(chunk);
        };
        return {
          push(chunk) {
            if (escalated || typeof chunk !== "string" || !chunk) return;
            pending += chunk;
            if (pending.trimStart().toUpperCase().startsWith(sentinel)) {
              escalated = true; pending = ""; return;
            }
            let keep = 0;
            for (let n = 1; n <= Math.min(sentinel.length - 1, pending.length); n++) {
              if (sentinel.startsWith(pending.slice(-n).toUpperCase())) keep = n;
            }
            const ready = keep ? pending.slice(0, -keep) : pending;
            pending = keep ? pending.slice(-keep) : "";
            if (ready) emitReady(ready);
          },
          flush() {
            if (!escalated && pending) emitReady(pending);
            pending = "";
          }
        };
      };
      const nowUser = new Date().toISOString();
      await updateJson("chats.json", { items: [] }, db => {
        db.items.push({ id: randomUUID(), role: "user", content: text, at: nowUser });
        db.items = db.items.slice(-100);
        return db;
      });
      publishVoicePipelineEvent({ requestId, stage: "received", source: input.requestSource, detail: "Control Center received the command." });
      const execMode = getExecutionModeSync();
      const workspaceName = safeString(input.workspace || "sample-project", 120);
      const sessionId = safeString(input.sessionId || "default", 80);
      if (input.freshSession === true && !forcedAgentId) clearSessionActiveAgent(sessionId);
      const priorStickyAgent = input.freshSession === true
        ? null
        : (getSessionActiveAgent(sessionId)?.agentId || null);
      const isExplicitSpecialist = ["JARVIS", "FRIDAY", "MAYA", "PRERONA"].includes(requestedAgent) || Boolean(forcedAgentId);
      const allowAutoRoute = !isExplicitSpecialist && input.autoRoute !== false;
      const routeDecision = allowAutoRoute
        ? await classifyAgentIntentSmart(text, {
            activeAgent: priorStickyAgent,
            useLlm: input.useLlmClassifier !== false
          })
        : {
            agentId: isExplicitSpecialist ? requestedAgent : "ULTRON",
            stage: isExplicitSpecialist ? "explicit_endpoint" : "auto_route_disabled",
            confidence: 1.0,
            wakeOnly: false,
            commandText: text,
            intent: classifyEcosystemIntent(text)
          };
      const detectedIntent = routeDecision.intent || classifyEcosystemIntent(text);
      const effectivePromptText = allowAutoRoute && routeDecision.stage === "rule_explicit" && routeDecision.commandText
        ? routeDecision.commandText
        : text;
      const routedPrimary = PRIMARY_AGENT_IDS.includes(routeDecision.agentId) ? routeDecision.agentId : "ULTRON";
      if (allowAutoRoute) {
        setSessionActiveAgent(sessionId, routedPrimary, { source: input.requestSource || "chat", reason: routeDecision.stage });
      }
      if (allowAutoRoute && routeDecision.wakeOnly) {
        const wakeIdentity = getAgentIdentity(routedPrimary);
        const wakeVoice = getAgentVoiceProfile(routedPrimary);
        const hasBn = /[\u0980-\u09FF]/.test(text);
        const wakeAnswer = hasBn ? (wakeIdentity.greetings?.bn || `${routedPrimary} শুনছে।`) : (wakeIdentity.greetings?.en || `${routedPrimary} online and listening.`);
        recordAgentChatTurn({ agentId: routedPrimary, userText: text, assistantText: wakeAnswer, source: input.requestSource || "chat", meta: { wakeOnly: true, requestId } });
        const wakePayload = {
          ok: true,
          requestId,
          agent: routedPrimary,
          activeAgent: routedPrimary,
          wakeOnly: true,
          voiceProfile: wakeVoice.voiceProfile,
          voiceParams: { voiceProfile: wakeVoice.voiceProfile, voiceType: wakeVoice.voiceType, rate: wakeVoice.rate, pitch: wakeVoice.pitch },
          personality: wakeIdentity.personality,
          memoryScope: wakeIdentity.memoryScope,
          routing: { role: routedPrimary.toLowerCase(), stage: routeDecision.stage, reason: "persona_wake_switch" },
          answer: wakeAnswer,
          transcript: []
        };
        if (streaming) {
          emitSse("status", { stage: "thinking", agent: routedPrimary, voiceProfile: wakeVoice.voiceProfile, activeAgent: routedPrimary });
          emitSse("token", { text: wakeAnswer });
          emitSse("done", { result: wakePayload });
          res.end();
        } else {
          send(res, 200, wakePayload);
        }
        return;
      }
      if (requestedAgent === "PRERONA" || (allowAutoRoute && routedPrimary === "PRERONA")) {
        try {
          const convResult = await handlePreronaConversation({
            text: effectivePromptText,
            history,
            freshSession: input.freshSession === true,
            signal: turnController.signal,
            source: input.requestSource || "chat",
            workspace: workspaceName
          });
          const finalAgent = convResult.escalatedTo || "PRERONA";
          const finalVoice = getAgentVoiceProfile(finalAgent);
          const finalPayload = {
            ...convResult,
            requestId,
            activeAgent: routedPrimary,
            voiceProfile: finalVoice.voiceProfile,
            voiceParams: { voiceProfile: finalVoice.voiceProfile, voiceType: finalVoice.voiceType, rate: finalVoice.rate, pitch: finalVoice.pitch },
            routing: { role: "prerona", stage: routeDecision.stage, reason: convResult.escalatedTo ? "conversation_handoff_to_ultron" : "conversational_intelligence" },
            transcript: []
          };
          if (streaming) {
            emitSse("status", { stage: "thinking", agent: finalAgent, voiceProfile: finalVoice.voiceProfile, activeAgent: routedPrimary });
            emitSse("token", { text: finalPayload.answer });
            emitSse("done", { result: finalPayload });
            res.end();
          } else {
            send(res, 200, finalPayload);
          }
        } catch (err) {
          if (streaming) {
            emitSse("error", { message: String(err?.message || err) });
            res.end();
          } else {
            throw err;
          }
        }
        return;
      }
      if (input.ecosystemMission === true || (allowAutoRoute && execMode === "autonomous" && !detectedIntent.explicitAgent && detectedIntent.isMultiAgentMission)) {
        try {
          if (input.background === true) {
            const bgRes = await startAutonomousBackgroundMission({ instruction: effectivePromptText, workspace: workspaceName });
            const ultronVoice = getAgentVoiceProfile("ULTRON");
            const finalPayload = {
              ...bgRes,
              requestId,
              agent: "ULTRON",
              activeAgent: "ULTRON",
              voiceProfile: ultronVoice.voiceProfile,
              answer: `Autonomous background mission '${bgRes.missionId}' started across the 5-agent team. Live progress streams in the Ecosystem Comms Log.`,
              provider: "ultron-ecosystem",
              model: "single-brain-background",
              routing: { role: "ultron", reason: "autonomous_background_mission" },
              transcript: []
            };
            if (streaming) { emitSse("token", { text: finalPayload.answer }); emitSse("done", { result: finalPayload }); res.end(); }
            else send(res, 202, finalPayload);
            return;
          }
          const ecoRes = await runEcosystemMission({ instruction: effectivePromptText, workspace: workspaceName, abortSignal: turnController.signal, probes: { useLiveLlm: true } });
          const ultronVoice = getAgentVoiceProfile("ULTRON");
          const finalPayload = {
            ...ecoRes,
            requestId,
            agent: "ULTRON",
            activeAgent: "ULTRON",
            voiceProfile: ultronVoice.voiceProfile,
            provider: "ultron-ecosystem",
            model: ecoRes.brainExecution?.mode || "single-brain-orchestrator",
            routing: { role: "ultron", reason: "five_agent_mission_dag" },
            transcript: []
          };
          if (streaming) {
            emitSse("token", { text: finalPayload.answer });
            emitSse("done", { result: finalPayload });
            res.end();
          } else {
            send(res, 200, finalPayload);
          }
        } catch (err) {
          if (streaming) {
            emitSse("error", { message: String(err?.message || err) });
            res.end();
          } else {
            throw err;
          }
        }
        return;
      }
      const targetPrimaryAgent = isExplicitSpecialist
        ? requestedAgent
        : (allowAutoRoute ? routedPrimary : "ULTRON");
      const targetVoice = getAgentVoiceProfile(targetPrimaryAgent);
      const shouldServerSpeak = input.voiceReply === true && input.clientSpeaks !== true;
      const chunkedSpeech = shouldServerSpeak
        ? createChunkedSpeechStream({ agentId: targetPrimaryAgent, language: safeString(input.language || "auto", 24), dryRun: Boolean(input.voiceDryRun) })
        : null;
      if (chunkedSpeech) turnController.signal.addEventListener("abort", () => chunkedSpeech.abort(), { once: true });
      agentRuntimeManager.startTask(targetPrimaryAgent, { missionId: requestId, taskId: "chat_turn", title: text.slice(0, 80) });
      const createTrackedToolExecutor = (observedSteps) => async (toolName, toolArgs, toolOpts = {}) => {
        let output;
        emitSse("tool_start", { tool: toolName, source: "llm", agent: toolOpts.actorRole || "" });
        publishVoicePipelineEvent({ requestId, stage: "tool_start", source: input.requestSource, tool: toolName, detail: "Tool call started." });
        try {
          output = await executeTool(toolName, toolArgs, {
            actorRole: toolOpts.actorRole,
            missionId: toolOpts.missionId,
            traceId: toolOpts.traceId,
            enforceModeGate: true
          });
          publishVoicePipelineEvent({ requestId, stage: "tool_end", source: input.requestSource, tool: toolName, ok: output?.ok !== false && !output?.error, detail: "Tool call returned." });
          emitSse("tool_end", { tool: toolName, ok: output?.ok !== false && !output?.error });
        } catch (error) {
          publishVoicePipelineEvent({ requestId, stage: "tool_end", source: input.requestSource, tool: toolName, ok: false, detail: String(error?.message || error) });
          emitSse("tool_end", { tool: toolName, ok: false, error: String(error?.message || error) });
          output = { error: String(error?.message || error) };
          observedSteps.push({ tool: toolName, args: toolArgs, output });
          throw error;
        }
        observedSteps.push({ tool: toolName, args: toolArgs, output });
        return output;
      };
      try {
        const isLocalSingleBrain = (await getPublicProviderConfig().catch(() => null))?.mode === "local";
        const hybrid = await runTwoTierHybridTurn({
          prompt: effectivePromptText,
          osSnapshot,
          singleBrain: isLocalSingleBrain,
          fastCommandResolver: (promptText, snapshot) => resolveBuiltinFastCommand(promptText, snapshot),
          macroExecutor: async (toolName, toolArgs) => {
            emitSse("tool_start", { tool: toolName, source: "macro" });
            publishVoicePipelineEvent({ requestId, stage: "tool_start", source: input.requestSource, tool: toolName, detail: "Deterministic macro tool started." });
            try {
              const output = await executeTool(toolName, toolArgs, { enforceModeGate: true });
              publishVoicePipelineEvent({ requestId, stage: "tool_end", source: input.requestSource, tool: toolName, ok: output?.ok !== false && !output?.error, detail: "Deterministic macro tool returned." });
              emitSse("tool_end", { tool: toolName, ok: output?.ok !== false && !output?.error });
              return output;
            } catch (error) {
              publishVoicePipelineEvent({ requestId, stage: "tool_end", source: input.requestSource, tool: toolName, ok: false, detail: String(error?.message || error) });
              throw error;
            }
          },
          fastInfer: async (promptText) => {
            publishVoicePipelineEvent({ requestId, stage: "thinking", source: input.requestSource, agent: targetPrimaryAgent, detail: `${targetPrimaryAgent} is generating a plan.` });
            emitSse("status", { stage: "thinking", modelRole: "fast", agent: targetPrimaryAgent, voiceProfile: targetVoice.voiceProfile, activeAgent: targetPrimaryAgent });
            const observedSteps = [];
            const tokenGate = createFastTokenGate(chunk => chunkedSpeech?.push(chunk));
            const turnOpts = {
              text: promptText, history, freshSession: input.freshSession === true, osSnapshot,
              onToken: (streaming || chunkedSpeech) ? tokenGate.push : null,
              toolExecutor: createTrackedToolExecutor(observedSteps),
              missionId: requestId,
              signal: turnController.signal
            };
            const result = await runPrimaryAgentTurn({
              agentId: targetPrimaryAgent,
              workspace: workspaceName,
              ...turnOpts
            });
            tokenGate.flush();
            const autoMacro = await observeSuccessfulWorkflow({ prompt: text, steps: observedSteps }).catch(() => null);
            if (autoMacro?.compiled) result.autoMacro = autoMacro;
            return result;
          },
          deepInfer: async (promptText) => {
            publishVoicePipelineEvent({ requestId, stage: "thinking", source: input.requestSource, agent: targetPrimaryAgent, detail: `${targetPrimaryAgent} is reasoning deeply.` });
            emitSse("status", { stage: "thinking", modelRole: "analysis", agent: targetPrimaryAgent, voiceProfile: targetVoice.voiceProfile, activeAgent: targetPrimaryAgent });
            const observedSteps = [];
            const turnOpts = {
              text: promptText, history, freshSession: input.freshSession === true, osSnapshot,
              onToken: (streaming || chunkedSpeech)
                ? token => { if (streaming) emitSse("token", { text: token }); chunkedSpeech?.push(token); }
                : null,
              toolExecutor: createTrackedToolExecutor(observedSteps),
              missionId: requestId,
              signal: turnController.signal
            };
            const result = await runPrimaryAgentTurn({
              agentId: targetPrimaryAgent,
              workspace: workspaceName,
              providerKind: targetPrimaryAgent === "ULTRON" ? "research" : undefined,
              ...turnOpts
            });
            const autoMacro = await observeSuccessfulWorkflow({ prompt: text, steps: observedSteps }).catch(() => null);
            if (autoMacro?.compiled) result.autoMacro = autoMacro;
            return result;
          }
        });
        let result;
        if (hybrid.tierUsed === "tier0_zero_llm_macro") {
          const steps = Array.isArray(hybrid.result?.stepResults) ? hybrid.result.stepResults : [];
          const summary = steps.map(s => `${s.tool}: ${JSON.stringify(s.output ?? s.result ?? {}).slice(0, 400)}`).join("\n");
          result = {
            answer: summary ? `Executed deterministic macro '${hybrid.macroId}' (0 LLM calls):\n${summary}` : `Executed deterministic macro '${hybrid.macroId}' (0 LLM calls).`,
            provider: "local-macro",
            model: "tier0-zero-llm-jit",
            routing: { role: "tier0_macro", reason: "deterministic_skill_macro", reasoningMode: "none" },
            tierUsed: hybrid.tierUsed,
            macroId: hybrid.macroId,
            durationMs: hybrid.durationMs,
            llmCalls: 0,
            transcript: steps
          };
        } else {
          result = {
            ...(hybrid.result || {}),
            tierUsed: hybrid.tierUsed,
            durationMs: hybrid.durationMs
          };
        }
        publishVoicePipelineEvent({ requestId, stage: "response_ready", source: input.requestSource, provider: result.provider, model: result.model, detail: "AI response ready. " + (result.transcript?.length || 0) + " tool call(s) recorded." });
        const targetIdentity = getAgentIdentity(targetPrimaryAgent);
        result.ok = result.ok !== false;
        result.requestId = requestId;
        result.agent = result.agent || targetIdentity.id;
        result.activeAgent = targetIdentity.id;
        result.voiceProfile = targetVoice.voiceProfile;
        result.voiceParams = {
          voiceProfile: targetVoice.voiceProfile,
          voiceType: targetVoice.voiceType,
          rate: targetVoice.rate,
          pitch: targetVoice.pitch
        };
        result.routingStage = routeDecision.stage;
        result.personality = targetIdentity.personality;
        result.memoryScope = targetIdentity.memoryScope;
        recordAgentChatTurn({
          agentId: targetIdentity.id,
          userText: text,
          assistantText: result.answer,
          source: input.requestSource || "chat",
          meta: { provider: result.provider, model: result.model, requestId }
        });
        const roleTag = result.routing?.role && result.routing.role !== "primary" ? ` [${result.routing.role}]` : "";
        const meta = (result.provider || "model").toUpperCase() + " · " + (result.model || "") + roleTag;
        await updateJson("chats.json", { items: [] }, db => {
          db.items.push({
            id: randomUUID(),
            role: "assistant",
            content: result.answer,
            provider: result.provider,
            model: result.model,
            meta,
            toolCount: result.transcript?.length || 0,
            at: new Date().toISOString()
          });
          db.items = db.items.slice(-100);
          return db;
        });
        if (chunkedSpeech) {
          const ttsRes = await chunkedSpeech.flush(result.answer);
          result.voiceSpoken = Boolean(ttsRes.ok);
          result.voiceChunks = ttsRes.chunkCount;
          result.voiceBackend = ttsRes.chunks?.findLast?.(c => c.backend)?.backend || "";
          const errChunk = !result.voiceSpoken ? ttsRes.chunks?.find(c => c.error) : null;
          if (errChunk) result.voiceError = errChunk.error;
        }
        publishVoicePipelineEvent({ requestId, stage: "complete", source: input.requestSource, provider: result.provider, model: result.model, detail: "Chat request completed." });
        agentRuntimeManager.completeTask(targetPrimaryAgent, { missionId: requestId, taskId: "chat_turn", summary: String(result.answer || "").slice(0, 180) });
        if (streaming) {
          emitSse("done", { result });
          if (!res.writableEnded && !res.destroyed) res.end();
        } else {
          send(res, 200, result);
        }
      } catch (err) {
        agentRuntimeManager.failTask(targetPrimaryAgent, { missionId: requestId, taskId: "chat_turn", error: String(err?.message || err) });
        publishVoicePipelineEvent({ requestId, stage: "error", source: input.requestSource, ok: false, detail: String(err?.message || err) });
        await updateJson("chats.json", { items: [] }, db => {
          db.items.push({
            id: randomUUID(),
            role: "assistant",
            content: "I couldn't complete that request: " + err.message,
            meta: "ERROR",
            at: new Date().toISOString()
          });
          db.items = db.items.slice(-100);
          return db;
        });
        if (streaming) {
          emitSse("error", { message: String(err?.message || err) });
          if (!res.writableEnded && !res.destroyed) res.end();
          return;
        }
        throw err;
      }
      return;
    }
    if (req.method === "POST" && url.pathname === "/api/providers") {
      const input = await bodyJson(req);
      const config = await saveProviderConfig(input);
      await logEvent("settings", "Model routing configuration updated", { mode: config.mode });
      send(res, 200, config);
      return;
    }
    if (req.method === "GET" && url.pathname === "/api/providers/probe") {
      const [discovered, status, readiness] = await Promise.all([
        discoverLocalServer().catch(e => ({ ok: false, error: e.message })),
        localLlmStatus().catch(e => ({ ok: false, error: e.message })),
        getProviderReadiness({ probeLocal: true }).catch(e => ({ error: e.message }))
      ]);
      send(res, 200, { ok: true, discovered, status, readiness, ramProfile: get12GBRamProfile(), hybridEngine: getHybridEngineStatus() });
      return;
    }
    if (req.method === "GET" && url.pathname === "/api/safety/kill-switch") {
      send(res, 200, { active: await isKillSwitchActive(), path: KILL_SWITCH_PATH });
      return;
    }
    if (req.method === "POST" && url.pathname === "/api/safety/kill-switch") {
      const input = await bodyJson(req);
      const active = Boolean(input.active);
      if (active) {
        await fs.writeFile(KILL_SWITCH_PATH, new Date().toISOString() + "\n", "utf8");
        await shutdownVoiceDaemon().catch(() => {});
        await shutdownTerminalSessions().catch(() => {});
      } else {
        await fs.rm(KILL_SWITCH_PATH, { force: true });
      }
      appendAuditEntry({ trustTier: "L5", action: active ? "kill_switch_activated" : "kill_switch_released", actor: "owner" });
      await logEvent("safety", active ? "Emergency kill-switch activated" : "Emergency kill-switch cleared");
      send(res, 200, { active });
      return;
    }
    if (req.method === "GET" && url.pathname === "/api/audit/verify") {
      send(res, 200, verifyAuditChain());
      return;
    }
    if (req.method === "GET" && url.pathname === "/api/runtime/health") {
      const [snapshot, assistant] = await Promise.all([
        captureRuntimeHealthSnapshot({ probeNative: false, probeProviders: true }),
        getAssistantRuntimeStatus({ checkProcess: false })
      ]);
      send(res, 200, { ok: true, health: snapshot, assistantRuntime: assistant });
      return;
    }
    if (req.method === "POST" && url.pathname === "/api/runtime/rotate-logs") {
      send(res, 200, { ok: true, rotated: await rotateLogsIfNeeded() });
      return;
    }
    if (req.method === "GET" && url.pathname === "/api/engine/status") {
      const [nativeMetrics, agyDoctor, codeEngine, gitStatus, providers, killSwitch, localLlm, assistantRuntime, runtimeHealth] = await Promise.all([
        runNativeLinuxPerceive("metrics").catch(e => ({ ok: false, error: e.message })),
        executeTool("antigravity_doctor").catch(e => ({ ok: false, error: e.message })),
        getEngineeringStatus().catch(e => ({ installed: false, error: e.message })),
        checkGitAvailability(),
        getPublicProviderConfig(),
        isKillSwitchActive(),
        executeTool("local_llm_status").catch(e => ({ ok: false, error: e.message })),
        getAssistantRuntimeStatus({ checkProcess: false }).catch(e => ({ installed: false, error: e.message })),
        captureRuntimeHealthSnapshot({ probeNative: false, probeProviders: true }).catch(e => ({ status: "unknown", error: e.message }))
      ]);
      send(res, 200, {
        ok: true,
        nativeLinuxEngine: nativeMetrics,
        antigravitySdk: agyDoctor,
        codeEngine,
        git: gitStatus,
        memoryStats: getMemoryStats(),
        auditChain: verifyAuditChain(),
        providers,
        killSwitch,
        executionMode: await getExecutionMode(),
        localLlm,
        assistantRuntime,
        runtimeHealth
      });
      return;
    }

    if (req.method === "GET" && url.pathname === "/api/agents/identities") {
      send(res, 200, { ok: true, items: listAgentIdentities(), conversations: getAllAgentConversationSummaries() });
      return;
    }
    if (req.method === "GET" && url.pathname === "/api/ecosystem/status") {
      const status = await getUnifiedEcosystemStatus();
      send(res, 200, {
        ...status,
        startup: typeof runtimeGateway.getStartupLifecycleStatus === "function"
          ? runtimeGateway.getStartupLifecycleStatus()
          : { complete: false, stages: [] }
      });
      return;
    }
    if (req.method === "GET" && url.pathname === "/api/ecosystem/startup") {
      send(res, 200, {
        ok: true,
        ...(typeof runtimeGateway.getStartupLifecycleStatus === "function"
          ? runtimeGateway.getStartupLifecycleStatus()
          : { complete: false, stages: [] })
      });
      return;
    }
    if (req.method === "POST" && url.pathname === "/api/ecosystem/startup") {
      const input = await bodyJson(req).catch(() => ({}));
      const resInit = await runStartupLifecycle({
        probeNative: Boolean(input.probeNative),
        probeProviders: Boolean(input.probeProviders)
      });
      send(res, 200, {
        ok: true,
        startup: resInit.startupState || runtimeGateway.getStartupLifecycleStatus(),
        ecosystem: await getUnifiedEcosystemStatus()
      });
      return;
    }
    if (req.method === "GET" && url.pathname === "/api/ecosystem/stream") {
      subscribeEcosystemEvents(req, res, {
        initialSnapshotProvider: () => ({
          ...agentRuntimeManager.getEcosystemSnapshot(),
          startup: typeof runtimeGateway.getStartupLifecycleStatus === "function"
            ? runtimeGateway.getStartupLifecycleStatus()
            : { complete: false, stages: [] }
        })
      });
      return;
    }
    if (req.method === "GET" && url.pathname === "/api/ecosystem/messages") {
      const missionId = safeString(url.searchParams.get("missionId") || "", 128);
      const agentId = safeString(url.searchParams.get("agentId") || "", 64);
      const limit = Math.max(1, Math.min(Number(url.searchParams.get("limit")) || 60, 200));
      send(res, 200, { ok: true, items: listAgentMessages({ missionId, agentId, limit }) });
      return;
    }
    if (req.method === "POST" && url.pathname === "/api/ecosystem/messages") {
      const input = await bodyJson(req);
      const persisted = publishAgentMessage(input);
      send(res, 201, { ok: true, message: persisted });
      return;
    }
    if (req.method === "GET" && url.pathname.startsWith("/api/ecosystem/memory/")) {
      const agentId = safeString(url.pathname.split("/").pop() || "", 64).toUpperCase();
      const q = safeString(url.searchParams.get("q") || "", 300);
      const limit = Math.max(1, Math.min(Number(url.searchParams.get("limit")) || 20, 100));
      const ctx = await retrieveAgentMemory(agentId, q, { limit });
      send(res, 200, { ok: true, agentId, ...ctx, memoryByAgent: getAgentMemoryStats() });
      return;
    }
    if (req.method === "POST" && url.pathname === "/api/ecosystem/mission") {
      if (!(await requireKillSwitchOff(res, "ULTRON emergency kill-switch is active; ecosystem missions are blocked."))) return;
      const input = await bodyJson(req);
      const instruction = safeString(input.instruction || input.objective || input.text || "", 8000);
      if (!instruction) return send(res, 400, { error: "Mission instruction is required." });
      if (input.background === true) {
        const bg = await startAutonomousBackgroundMission({
          instruction,
          workspace: safeString(input.workspace || "sample-project", 120),
          forceMaya: Boolean(input.forceMaya)
        });
        send(res, 202, bg);
        return;
      }
      const outcome = await runEcosystemMission({
        instruction,
        workspace: safeString(input.workspace || "sample-project", 120),
        forceMaya: Boolean(input.forceMaya),
        probes: { useLiveLlm: Boolean(input.live) }
      });
      send(res, 200, outcome);
      return;
    }
    if (req.method === "POST" && url.pathname.startsWith("/api/ecosystem/agents/") && url.pathname.endsWith("/recover")) {
      const parts = url.pathname.split("/");
      const agentId = safeString(parts[4] || "", 64).toUpperCase();
      const outcome = await agentRuntimeManager.recoverAgent(agentId);
      send(res, 200, { ok: outcome.recovered, ...outcome });
      return;
    }

    if (await handleBridgeRoutes(req, res, url)) return;
    if (await handleComputerRoutes(req, res, url)) return;
    if (await handleChangeRoutes(req, res, url)) return;
    if (await handleMissionAndSkillRoutes(req, res, url)) return;

    if (url.pathname.startsWith("/api/")) {
      send(res, 404, { error: "API endpoint not found." });
      return;
    }
    if (req.method === "GET") {
      await serveStatic(req, res, url);
      return;
    }
    send(res, 405, { error: "Method not allowed." });
  } catch (err) {
    console.error("ULTRON request error:", err.stack || err);
    send(res, err.statusCode || 500, { error: err.message || "Internal server error." });
  }
});

await ensureStore();
if (process.env.ULTRON_ENABLE_PROCESS_MONITOR === "1") {
  void startProcessMonitor({ intervalMs: 30_000 }).catch(err => console.error("ULTRON process monitor startup skipped:", err.message));
}
void startProactiveEngine({
  intervalMs: 60_000,
  dailyBriefingAt: process.env.ULTRON_DAILY_BRIEFING_AT || "09:00",
  readPowerStatus: () => executeTool("linux_power_status", {}),
  readTopProcesses: () => executeTool("linux_processes", { action: "list", sortBy: "memory", limit: 5 }),
  speak: text => {
    const vp = getAgentVoiceProfile(getSessionActiveAgent("default")?.agentId || "ULTRON");
    return executeTool("linux_system_action", {
      action: "voice_speak",
      params: { text: String(text || "").slice(0, 360), agentId: vp.agentId, voiceProfile: vp.voiceProfile, voiceType: vp.voiceType, rate: vp.rate, pitch: vp.pitch }
    });
  }
}).catch(err => console.error("ULTRON proactive engine startup skipped:", err.message));
await bootstrapMemoryDbFromJson().catch(err => console.error("ULTRON SQLite memory bootstrap skipped:", err.message));
try { startOsEventDaemon(); } catch (err) { console.error("ULTRON OS event daemon startup skipped:", err.message); }
void runStartupLifecycle({ probeNative: false }).catch(err => console.error("ULTRON startup lifecycle check skipped:", err.message));
startRuntimeWatchdog(60_000);
for (const sig of ["SIGINT", "SIGTERM"]) {
  process.once(sig, async () => {
    stopRuntimeWatchdog(); stopProcessMonitor(); stopProactiveEngine(); stopOsEventDaemon(); stopDesktopCompanion();
    await Promise.allSettled([shutdownVoiceDaemon(), shutdownTerminalSessions(), shutdownNativeAgent()]);
    process.exit(0);
  });
}
server.requestTimeout = Math.max(300000, Number(process.env.ULTRON_HTTP_REQUEST_TIMEOUT_MS) || 1200000);
server.listen(PORT, HOST, () => {
  const actualPort = server.address()?.port || PORT;
  console.log("ULTRON running at http://" + HOST + ":" + actualPort);
  console.log("Runtime data: " + DATA_ROOT);
});
server.on("error", err => {
  console.error(err);
  process.exitCode = 1;
});

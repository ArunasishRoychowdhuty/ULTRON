import { randomUUID } from "node:crypto";
import { issueApprovalToken } from "../../../../Ultrons.Memory/store/mode-policy.mjs";
import { logEvent } from "../../../../Ultrons.Memory/store/store.mjs";
import { listAppAdapters } from "../../../../Ultrons.Execution/app-adapters/adapters.mjs";
import { executeLinuxSystemAction, inspectLinuxSystem } from "../../../../Ultrons.Execution/system/linux-manager.mjs";
import { executeTool } from "../../../../Ultrons.Execution/tools/tools.mjs";
import { ownerToolOptions } from "./computer.mjs";
import { getSystemGraphStatus, searchSystemGraph, readSystemGraphSvg, updateSystemGraphOperationalState } from "../../../../Ultrons.Brain/knowledge/system-graph.mjs";
import { getDesktopCompanionStatus, refreshDesktopCompanion } from "../../../../Ultrons.Execution/desktop/companion.mjs";
import { getPrivilegedBrokerStatus } from "../../../../Ultrons.Security/privileged/privileged-broker.mjs";
import { executePrivilegedOperation, getPrivilegedOperationsSnapshot } from "../../../../Ultrons.Security/privileged/privileged-operations.mjs";
import {
  getVoiceStatus,
  listLinuxMicrophones,
  listenOnceLinuxMicrophone,
  probeLinuxMicrophone,
  recordVoiceTranscript,
  routeVoiceCommandToAgent,
  setVoiceControl,
  subscribeVoiceStream
} from "../../../../Ultrons.Execution/voice/voice-service.mjs";
import { send, bodyJson, safeString, requireKillSwitchOff } from "../http-utils.mjs";

export async function handleBridgeRoutes(req, res, url) {
  if (req.method === "GET" && url.pathname === "/api/brain/system-graph") {
    send(res, 200, await getSystemGraphStatus());
    return true;
  }
  if (req.method === "GET" && url.pathname === "/api/brain/system-graph.svg") {
    send(res, 200, await readSystemGraphSvg(), { "content-type": "image/svg+xml; charset=utf-8" });
    return true;
  }
  if (req.method === "GET" && url.pathname === "/api/brain/system-graph/search") {
    const q = safeString(url.searchParams.get("q"), 500);
    if (q.length < 2) {
      send(res, 400, { error: "Search query must contain at least two characters." });
      return true;
    }
    send(res, 200, { ok: true, items: await searchSystemGraph(q, { limit: Number(url.searchParams.get("limit")) || 5 }) });
    return true;
  }
  if (req.method === "GET" && url.pathname === "/api/bridges/status") {
    const [broker, companion, operations] = await Promise.all([
      getPrivilegedBrokerStatus(),
      Promise.resolve(getDesktopCompanionStatus()),
      Promise.resolve(getPrivilegedOperationsSnapshot({ limit: 1 }))
    ]);
    const recoveryState = operations.recovery?.status || "ready";
    await updateSystemGraphOperationalState({
      componentUpdates: [
        {
          id: "runtime:privileged-broker",
          name: "Privileged OS Broker",
          status: broker.connected && broker.clientAuthorized ? "running" : "stopped",
          subsystem: "Ultrons.Security/privileged",
          dependencies: ["system:Ultrons.Security/privileged", "system:Ultrons.Execution/system", "system:Ultrons.Execution/engines/linux-native"],
          serviceAccount: broker.serviceAccount || "unknown",
          clientAuthorized: broker.clientAuthorized === true
        },
        {
          id: "runtime:desktop-companion",
          name: "Desktop Companion",
          status: companion.running && companion.lastSnapshot?.ok !== false ? "running" : companion.running ? "degraded" : "stopped",
          subsystem: "Ultrons.Execution/desktop",
          dependencies: ["system:Ultrons.Execution/desktop", "system:Ultrons.Execution/engines/linux-native"]
        },
        {
          id: "runtime:action-audit-log",
          name: "Action Audit Log",
          status: operations.audit?.integrity?.valid === true ? "healthy" : "degraded",
          subsystem: "Ultrons.Memory/store",
          dependencies: ["system:Ultrons.Memory/store"],
          integrity: operations.audit?.integrity || null
        },
        {
          id: "runtime:recovery-engine",
          name: "Recovery Engine",
          status: recoveryState,
          subsystem: "Ultrons.Security/privileged",
          dependencies: ["runtime:privileged-broker", "runtime:action-audit-log"]
        },
        {
          id: "runtime:brain-graph-sync",
          name: "Brain Graph Operational Sync",
          status: "healthy",
          subsystem: "Ultrons.Brain/knowledge",
          dependencies: ["system:Ultrons.Brain/knowledge", "runtime:action-audit-log"]
        }
      ]
    });
    const graph = await getSystemGraphStatus();
    send(res, 200, { ok: true, broker, companion, operations, systemGraph: graph });
    return true;
  }
  if (req.method === "GET" && url.pathname === "/api/bridges/operations") {
    send(res, 200, getPrivilegedOperationsSnapshot({ limit: Number(url.searchParams.get("limit")) || 30 }));
    return true;
  }
  if (req.method === "POST" && url.pathname === "/api/bridges/desktop/refresh") {
    const companion = await refreshDesktopCompanion();
    send(res, 200, { ok: Boolean(companion?.ok), companion });
    return true;
  }
  if (req.method === "POST" && url.pathname === "/api/bridges/service") {
    if (!(await requireKillSwitchOff(res, "ULTRON emergency kill-switch is active; broker actions are blocked."))) return true;
    const input = await bodyJson(req);
    const action = safeString(input.action, 32);
    const service = safeString(input.service, 40);
    if (!["query_service", "restart_service"].includes(action)) {
      send(res, 400, { error: "Use query_service or restart_service." });
      return true;
    }
    if (action === "restart_service" && (input.confirmed !== true || input.confirmation !== "RESTART_SERVICE:" + service)) {
      send(res, 400, { error: "Explicit owner confirmation is required. confirmation must equal RESTART_SERVICE:<service>." });
      return true;
    }
    try {
      const mappedService = service;
      const isRestart = action === "restart_service";
      let result;
      if (isRestart) {
        const operationId = randomUUID();
        const issued = issueApprovalToken({
          tool: "privileged_service_restart",
          canonicalTool: "privileged_service_restart",
          args: { service: mappedService },
          operationId,
          ownerIdentity: "owner"
        });
        result = await executePrivilegedOperation({
          action,
          service: mappedService,
          approvalToken: issued.token,
          operationId,
          actorRole: "owner",
          ownerIdentity: "owner"
        });
      } else {
        result = await executePrivilegedOperation({
          action,
          service: mappedService,
          actorRole: "owner",
          ownerIdentity: "owner"
        });
      }
      await logEvent("system", "Owner-requested Broker service operation completed", {
        operationId: result.operationId,
        action,
        service,
        verified: result.verification?.postcondition === true
      });
      send(res, 200, result);
    } catch (error) {
      send(res, 502, {
        ok: false,
        error: safeString(error.message, 800),
        operationId: error.operationId || null,
        verification: error.verification || { verified: false },
        recovery: error.recovery || null,
        auditEntryId: error.auditEntryId || null
      });
    }
    return true;
  }
  if (req.method === "POST" && url.pathname === "/api/bridges/restart-spooler") {
    if (!(await requireKillSwitchOff(res, "ULTRON emergency kill-switch is active; broker actions are blocked."))) return true;
    const input = await bodyJson(req);
    if (input.confirmed !== true || input.confirmation !== "RESTART_SPOOLER") {
      send(res, 400, { error: "Explicit owner confirmation is required. Set confirmed=true and confirmation=RESTART_SPOOLER." });
      return true;
    }
    try {
      const operationId = randomUUID();
      const issued = issueApprovalToken({
        tool: "privileged_service_restart",
        canonicalTool: "privileged_service_restart",
        args: { service: "cups" },
        operationId,
        ownerIdentity: "owner"
      });
      const result = await executePrivilegedOperation({
        action: "restart_spooler",
        service: "cups",
        approvalToken: issued.token,
        operationId,
        actorRole: "owner",
        ownerIdentity: "owner"
      });
      await logEvent("system", "Owner-approved CUPS print service restart completed through the PolicyKit Broker", {
        operationId: result.operationId,
        verified: result.verification?.postcondition === true,
        recovery: result.recovery
      });
      send(res, 200, result);
    } catch (error) {
      await logEvent("system", "Privileged CUPS print service operation failed", {
        operationId: error.operationId || "",
        error: safeString(error.message, 800),
        recovery: error.recovery || null
      });
      send(res, 502, {
        ok: false,
        error: safeString(error.message, 800),
        operationId: error.operationId || null,
        verification: error.verification || { verified: false },
        recovery: error.recovery || null,
        auditEntryId: error.auditEntryId || null
      });
    }
    return true;
  }
  if (req.method === "GET" && url.pathname === "/api/system/inventory") {
    const category = safeString(url.searchParams.get("category") || "summary", 32) || "summary";
    send(res, 200, await inspectLinuxSystem(category));
    return true;
  }
  if (req.method === "POST" && url.pathname === "/api/system/action") {
    if (!(await requireKillSwitchOff(res, "ULTRON emergency kill-switch is active; system actions are blocked."))) return true;
    const input = await bodyJson(req);
    const sysArgs = {
      action: safeString(input.action, 60),
      params: input.params && typeof input.params === "object" ? input.params : {}
    };
    try {
      const result = await executeTool("linux_system_action", sysArgs, ownerToolOptions("linux_system_action", sysArgs));
      send(res, result?.blocked ? 403 : 200, result);
    } catch (err) {
      send(res, 403, { ok: false, error: err.message });
    }
    return true;
  }
  if (req.method === "GET" && url.pathname === "/api/voice/status") {
    await listLinuxMicrophones({ refresh: url.searchParams.get("refresh") === "1" });
    send(res, 200, getVoiceStatus());
    return true;
  }
  if (req.method === "GET" && url.pathname === "/api/voice/stream") {
    subscribeVoiceStream(req, res);
    return true;
  }
  if (req.method === "POST" && url.pathname === "/api/voice/probe") {
    if (!(await requireKillSwitchOff(res, "ULTRON emergency kill-switch is active; voice probe is blocked."))) return true;
    const input = await bodyJson(req);
    const result = await probeLinuxMicrophone({
      durationSec: input.durationSec,
      deviceIndex: input.deviceIndex !== undefined ? Number(input.deviceIndex) : null
    });
    send(res, 200, result);
    return true;
  }
  if (req.method === "POST" && url.pathname === "/api/voice/listen-once") {
    if (!(await requireKillSwitchOff(res, "ULTRON emergency kill-switch is active; voice capture is blocked."))) return true;
    const input = await bodyJson(req);
    const result = await listenOnceLinuxMicrophone({
      timeoutSeconds: input.timeoutSeconds,
      language: safeString(input.language || "auto", 24),
      deviceIndex: input.deviceIndex !== undefined && input.deviceIndex !== null ? Number(input.deviceIndex) : undefined,
      whisperModel: safeString(input.whisperModel || "", 16) || undefined
    });
    send(res, 200, result);
    return true;
  }
  if (req.method === "POST" && url.pathname === "/api/voice/speak") {
    if (!(await requireKillSwitchOff(res, "ULTRON emergency kill-switch is active; voice output is blocked."))) return true;
    const input = await bodyJson(req);
    const result = await executeLinuxSystemAction({
      action: "voice_speak",
      params: {
        text: safeString(input.text || "", 400),
        agentId: safeString(input.agentId || "", 32) || undefined,
        voiceProfile: safeString(input.voiceProfile || "", 64) || undefined,
        voice: safeString(input.voice || "", 80) || undefined,
        voiceType: safeString(input.voiceType || "", 32) || undefined,
        pitch: input.pitch,
        rate: input.rate,
        volume: input.volume,
        language: safeString(input.language || "", 24) || undefined,
        dryRun: Boolean(input.dryRun)
      }
    });
    send(res, 200, result);
    return true;
  }
  if (req.method === "POST" && url.pathname === "/api/voice/control") {
    const input = await bodyJson(req);
    if (input.mode && ["always_on", "standby"].includes(String(input.mode).toLowerCase())) {
      if (!(await requireKillSwitchOff(res, "ULTRON emergency kill-switch is active; voice capture is blocked."))) return true;
    }
    const status = await setVoiceControl({
      mode: input.mode,
      language: input.language,
      whisperModel: input.whisperModel,
      autoSend: input.autoSend,
      deviceIndex: input.deviceIndex,
      useHardwareDaemon: input.useHardwareDaemon
    });
    send(res, 200, status);
    return true;
  }
  if (req.method === "POST" && url.pathname === "/api/voice/transcript") {
    const input = await bodyJson(req);
    const result = await recordVoiceTranscript({
      text: safeString(input.text, 4000),
      language: safeString(input.language || "auto", 24),
      source: safeString(input.source || "web-speech", 40),
      confidence: Number(input.confidence) || 0.9,
      mode: safeString(input.mode || "always_on", 24)
    });
    send(res, 200, result);
    return true;
  }
  if (req.method === "POST" && url.pathname === "/api/voice/mission") {
    if (!(await requireKillSwitchOff(res, "ULTRON emergency kill-switch is active; voice missions are blocked."))) return true;
    const input = await bodyJson(req);
    const result = await routeVoiceCommandToAgent({
      text: safeString(input.text, 4000),
      language: safeString(input.language || "auto", 24),
      source: safeString(input.source || "voice-api", 40),
      workspace: safeString(input.workspace || "sample-project", 120),
      sessionId: safeString(input.sessionId || "voice", 80),
      ...(Object.hasOwn(input, "activeAgent") ? { activeAgent: input.activeAgent } : {}),
      useLlmClassifier: input.useLlmClassifier !== false,
      autoSpeak: Boolean(input.autoSpeak),
      dryRun: Boolean(input.dryRun),
      probes: { centralBrainMode: true }
    });
    send(res, result?.ok === false ? 400 : 200, result);
    return true;
  }
  if (req.method === "GET" && url.pathname === "/api/apps/adapters") {
    send(res, 200, { ok: true, adapters: listAppAdapters() });
    return true;
  }
  if (req.method === "POST" && url.pathname === "/api/apps/workflow") {
    if (!(await requireKillSwitchOff(res, "ULTRON emergency kill-switch is active; app workflows are blocked."))) return true;
    const input = await bodyJson(req);
    const wfArgs = {
      app: safeString(input.app, 32),
      action: safeString(input.action, 60),
      params: input.params && typeof input.params === "object" ? input.params : {}
    };
    try {
      const result = await executeTool("run_app_workflow", wfArgs, ownerToolOptions("run_app_workflow", wfArgs));
      send(res, result?.blocked ? 403 : 200, result);
    } catch (err) {
      send(res, 403, { ok: false, error: err.message });
    }
    return true;
  }
  return false;
}

import { logEvent } from "../../../../core/memory/store.mjs";
import { listAppAdapters, runAppAdapterWorkflow } from "../../../../core/apps/adapters.mjs";
import { inspectWindowsSystem, executeWindowsSystemAction } from "../../../../core/system/windows-manager.mjs";
import { getSystemGraphStatus, searchSystemGraph, readSystemGraphSvg, updateSystemGraphOperationalState } from "../../../../core/knowledge/system-graph.mjs";
import { getDesktopCompanionStatus, refreshDesktopCompanion } from "../../../../core/desktop/companion.mjs";
import { getPrivilegedBrokerStatus } from "../../../../core/system/privileged-broker.mjs";
import { executePrivilegedOperation, getPrivilegedOperationsSnapshot } from "../../../../core/system/privileged-operations.mjs";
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
          subsystem: "core/system",
          dependencies: ["system:core/system", "system:engines/windows-native"],
          serviceAccount: broker.serviceAccount || "unknown",
          clientAuthorized: broker.clientAuthorized === true
        },
        {
          id: "runtime:desktop-companion",
          name: "Desktop Companion",
          status: companion.running && companion.lastSnapshot?.ok !== false ? "running" : companion.running ? "degraded" : "stopped",
          subsystem: "core/desktop",
          dependencies: ["system:core/desktop", "system:engines/windows-native"]
        },
        {
          id: "runtime:action-audit-log",
          name: "Action Audit Log",
          status: operations.audit?.integrity?.valid === true ? "healthy" : "degraded",
          subsystem: "core/memory",
          dependencies: ["system:core/memory"],
          integrity: operations.audit?.integrity || null
        },
        {
          id: "runtime:recovery-engine",
          name: "Recovery Engine",
          status: recoveryState,
          subsystem: "core/system",
          dependencies: ["runtime:privileged-broker", "runtime:action-audit-log"]
        },
        {
          id: "runtime:brain-graph-sync",
          name: "Brain Graph Operational Sync",
          status: "healthy",
          subsystem: "core/knowledge",
          dependencies: ["system:core/knowledge", "runtime:action-audit-log"]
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
      const result = await executePrivilegedOperation({ action, service, ownerConfirmed: action === "restart_service" });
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
      const result = await executePrivilegedOperation({ action: "restart_spooler", ownerConfirmed: true });
      await logEvent("system", "Owner-approved Print Spooler restart completed through the Privileged OS Broker", {
        operationId: result.operationId,
        verified: result.verification?.postcondition === true,
        recovery: result.recovery
      });
      send(res, 200, result);
    } catch (error) {
      await logEvent("system", "Privileged Print Spooler operation failed", {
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
    send(res, 200, await inspectWindowsSystem(category));
    return true;
  }
  if (req.method === "POST" && url.pathname === "/api/system/action") {
    if (!(await requireKillSwitchOff(res, "ULTRON emergency kill-switch is active; system actions are blocked."))) return true;
    const input = await bodyJson(req);
    const result = await executeWindowsSystemAction({
      action: safeString(input.action, 60),
      params: input.params && typeof input.params === "object" ? input.params : {}
    });
    send(res, 200, result);
    return true;
  }
  if (req.method === "GET" && url.pathname === "/api/apps/adapters") {
    send(res, 200, { ok: true, adapters: listAppAdapters() });
    return true;
  }
  if (req.method === "POST" && url.pathname === "/api/apps/workflow") {
    if (!(await requireKillSwitchOff(res, "ULTRON emergency kill-switch is active; app workflows are blocked."))) return true;
    const input = await bodyJson(req);
    const result = await runAppAdapterWorkflow({
      app: safeString(input.app, 32),
      action: safeString(input.action, 60),
      params: input.params && typeof input.params === "object" ? input.params : {}
    });
    send(res, 200, result);
    return true;
  }
  return false;
}

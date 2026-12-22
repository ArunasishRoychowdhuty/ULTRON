import { randomUUID } from "node:crypto";
import { appendAuditEntry, listAuditEntries, verifyAuditChain } from "../../Ultrons.Memory/store/memory-db.mjs";
import { recordFailureExperience } from "../../Ultrons.Memory/store/memory-gateway.mjs";
import { updateSystemGraphOperationalState } from "../../Ultrons.Brain/knowledge/system-graph.mjs";
import { evaluatePolicy } from "../policy/policy-engine.mjs";
import { getPrivilegedBrokerStatus, restartSpoolerThroughBroker, queryServiceThroughBroker, queryServiceLogsThroughBroker, restartServiceThroughBroker, controlServiceThroughBroker } from "./privileged-broker.mjs";

const SUPPORTED_OPERATIONS = new Set(["query_service", "service_logs", "restart_service", "start_service", "stop_service", "restart_spooler"]);
const graphUpdates = (brokerStatus, recoveryStatus, auditStatus = "healthy") => [
  { id: "runtime:privileged-broker", name: "Privileged OS Broker", status: brokerStatus, subsystem: "Ultrons.Security/privileged", dependencies: ["system:Ultrons.Security/privileged", "system:Ultrons.Execution/system", "system:Ultrons.Execution/engines/linux-native"] },
  { id: "runtime:action-audit-log", name: "Action Audit Log", status: auditStatus, subsystem: "Ultrons.Memory/store", dependencies: ["system:Ultrons.Memory/store"], storage: "SQLite audit_trail (SHA-256 hash chain)" },
  { id: "runtime:recovery-engine", name: "Recovery Engine", status: recoveryStatus, subsystem: "Ultrons.Security/privileged", dependencies: ["runtime:privileged-broker", "runtime:action-audit-log"], strategy: "broker-native restore-to-original-state; no blind retry" },
  { id: "runtime:brain-graph-sync", name: "Brain Graph Operational Sync", status: "ready", subsystem: "Ultrons.Brain/knowledge", dependencies: ["system:Ultrons.Brain/knowledge", "runtime:action-audit-log"] }
];
function audit(action, operationId, phase, request, result = null, verification = null, recovery = null, error = "") {
  return appendAuditEntry({ trustTier: "L4", action, actor: "owner", detail: { operationId, phase, request, result, verification, recovery, error: error ? String(error).slice(0, 800) : "" } });
}
function recoveryStatus(readOnly, recovery) {
  if (readOnly) return "ready";
  if (recovery?.status === "manual_review_required") return "manual_review_required";
  if (recovery?.attempted) return recovery.restoredOriginalState === true ? "restored_after_failure" : "manual_review_required";
  return "ready";
}
async function syncGraph({ brokerStatus = "unknown", recoveryStatus: rs = "ready", operation = null, quiet = false } = {}) {
  const payload = { componentUpdates: graphUpdates(brokerStatus, rs), ...(operation ? { operation } : {}) };
  await updateSystemGraphOperationalState(payload).catch(error => { if (!quiet) throw error; });
}
export async function executePrivilegedOperation({ action, service = "cups", lines = 25, operationId: requestedOperationId = null, brokerClient = null } = {}) {
  if (!SUPPORTED_OPERATIONS.has(action)) throw new Error(`Unsupported privileged operation '${action || "unknown"}'. Supported: ${[...SUPPORTED_OPERATIONS].join(", ")}.`);
  const readOnlyQuery = action === "query_service" || action === "service_logs";
  const serviceName = action === "restart_spooler" ? "cups" : String(service || "");
  if (!readOnlyQuery && !serviceName) throw new Error("A systemd service name is required.");
  const mappedTool = action === "query_service" ? "privileged_service_query" : action === "service_logs" ? "privileged_service_logs" : (action === "start_service" || action === "stop_service") ? "privileged_service_control" : "privileged_service_restart";
  const policy = evaluatePolicy({ toolName: mappedTool, canonicalTool: mappedTool, args: { action, service: serviceName } });
  if (!policy.allowed) throw new Error(policy.message);
  const operationId = requestedOperationId || randomUUID();
  const startedAt = new Date().toISOString();
  const request = { action, service: serviceName, policyApproved: true, executionMode: "autonomous", requestedAt: startedAt };
  const client = brokerClient || { getStatus: getPrivilegedBrokerStatus, queryService: queryServiceThroughBroker, queryServiceLogs: queryServiceLogsThroughBroker, restartService: restartServiceThroughBroker, controlService: controlServiceThroughBroker, restartSpooler: restartSpoolerThroughBroker };
  audit("privileged_operation_requested", operationId, "requested", request);
  try {
    await syncGraph({ brokerStatus: "checking", recoveryStatus: "ready" });
    const brokerStatus = await client.getStatus();
    if (brokerStatus?.connected !== true || brokerStatus?.clientAuthorized !== true) throw new Error("Preflight failed: Broker connection could not be verified.");
    const result = action === "service_logs"
      ? await (client.queryServiceLogs || queryServiceLogsThroughBroker)({ service: serviceName, lines })
      : action === "query_service" ? await client.queryService({ service: serviceName })
        : (action === "start_service" || action === "stop_service")
          ? await (client.controlService || controlServiceThroughBroker)({ action, service: serviceName })
          : action === "restart_spooler" && typeof client.restartSpooler === "function" ? await client.restartSpooler()
            : await client.restartService({ service: serviceName });
    const verification = action === "service_logs"
      ? { postcondition: result?.ok === true && result?.verified === true && Array.isArray(result?.lines), service: result?.service || serviceName, lineCount: Number(result?.lineCount || 0) }
      : action === "query_service"
        ? { postcondition: result?.ok === true && result?.verified === true && Boolean(result?.state), service: result?.service || serviceName, state: result?.state || "unknown" }
        : { postcondition: result?.ok === true && result?.verified === true, service: result?.service || serviceName, initialState: result?.initialState || "unknown", finalState: result?.finalState || "unknown" };
    if (result?.ok !== true || verification.postcondition !== true) {
      const failure = new Error(result?.error || "Broker action did not pass postcondition verification.");
      failure.brokerResult = result;
      throw failure;
    }
    const recovery = result.recovery || { attempted: false, restoredOriginalState: false, status: readOnlyQuery ? "not_applicable" : "ready" };
    const auditEntry = audit("privileged_operation_succeeded", operationId, "succeeded", request, result, verification, recovery);
    await syncGraph({ brokerStatus: "running", recoveryStatus: "ready", operation: { operationId, action, status: "succeeded", verification, recovery, at: new Date().toISOString() } });
    return { ok: true, operationId, action, startedAt, finishedAt: new Date().toISOString(), result, verification, recovery, auditEntryId: auditEntry.id, auditChain: verifyAuditChain() };
  } catch (error) {
    const brokerResult = error?.brokerResult || null;
    const recovery = brokerResult?.recovery || error?.recovery || (readOnlyQuery
      ? { attempted: false, restoredOriginalState: false, status: "not_applicable", reason: "Read-only service query failed; no mutation was requested." }
      : { attempted: false, restoredOriginalState: false, status: "manual_review_required", reason: "No broker recovery result was returned; automatic retry was intentionally skipped." });
    const verification = { verified: false, statusKnown: Boolean(brokerResult?.finalState), finalState: brokerResult?.finalState || "unknown" };
    const message = String(error?.message || error || "Privileged operation failed").slice(0, 800);
    const auditEntry = audit("privileged_operation_failed", operationId, "failed", request, brokerResult, verification, recovery, message);
    await recordFailureExperience({ action, error: message, rootCause: brokerResult?.error || message, verifiedFix: recovery?.restoredOriginalState === true ? "Broker recovery restored the Linux systemd service to its previously running state." : "", source: "privileged-operation-recovery" }).catch(() => {});
    await syncGraph({ brokerStatus: brokerResult ? "running" : "unknown", recoveryStatus: recoveryStatus(readOnlyQuery, recovery), operation: { operationId, action, status: "failed", verification, recovery, at: new Date().toISOString() }, quiet: true });
    const wrapped = new Error(message);
    wrapped.operationId = operationId;
    wrapped.recovery = recovery;
    wrapped.verification = verification;
    wrapped.auditEntryId = auditEntry.id;
    throw wrapped;
  }
}
export function getPrivilegedOperationsSnapshot({ limit = 30 } = {}) {
  const entries = listAuditEntries({ limit: Math.max(10, Math.min(Number(limit) || 30, 100)) * 3, actionPrefix: "privileged_operation_" });
  const latestTerminal = entries.find(entry => entry.action === "privileged_operation_succeeded" || entry.action === "privileged_operation_failed");
  const lastRecovery = latestTerminal?.detail?.recovery || null;
  const status = !latestTerminal || latestTerminal.action === "privileged_operation_succeeded" ? "ready" : recoveryStatus(false, lastRecovery);
  return {
    ok: true,
    audit: { storage: "SQLite audit_trail", integrity: verifyAuditChain(), entries: entries.slice(0, Math.max(1, Math.min(Number(limit) || 30, 100))) },
    recovery: { status, strategy: "restore the service to its original running state after a failed restart; no blind retries", lastRecovery }
  };
}

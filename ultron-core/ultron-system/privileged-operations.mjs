import { randomUUID } from "node:crypto";
import {
  appendAuditEntry,
  listAuditEntries,
  verifyAuditChain
} from "../ultron-memory/memory-db.mjs";
import { recordFailureExperience } from "../ultron-memory/memory-gateway.mjs";
import { updateSystemGraphOperationalState } from "../ultron-knowledge/system-graph.mjs";
import {
  getPrivilegedBrokerStatus,
  restartSpoolerThroughBroker,
  queryServiceThroughBroker,
  restartServiceThroughBroker,
  PRIVILEGED_SERVICE_ALLOWLISTS
} from "./privileged-broker.mjs";

const ALLOWED_OPERATIONS = new Set(["query_service", "restart_service", "restart_spooler"]);

function errorText(error) {
  return String(error?.message || error || "Unknown privileged operation error").slice(0, 800);
}

function graphUpdates({ brokerStatus = "unknown", recoveryStatus = "ready", auditStatus = "ready" } = {}) {
  return [
    {
      id: "runtime:privileged-broker",
      name: "Privileged OS Broker",
      status: brokerStatus,
      subsystem: "ultron-core/ultron-system",
      dependencies: ["system:ultron-core/ultron-system", "system:ultron-engines/ultron-windows-native"]
    },
    {
      id: "runtime:action-audit-log",
      name: "Action Audit Log",
      status: auditStatus,
      subsystem: "ultron-core/ultron-memory",
      dependencies: ["system:ultron-core/ultron-memory"],
      storage: "SQLite audit_trail (SHA-256 hash chain)"
    },
    {
      id: "runtime:recovery-engine",
      name: "Recovery Engine",
      status: recoveryStatus,
      subsystem: "ultron-core/ultron-system",
      dependencies: ["runtime:privileged-broker", "runtime:action-audit-log"],
      strategy: "broker-native restore-to-original-state; no blind retry"
    },
    {
      id: "runtime:brain-graph-sync",
      name: "Brain Graph Operational Sync",
      status: "ready",
      subsystem: "ultron-core/ultron-knowledge",
      dependencies: ["system:ultron-core/ultron-knowledge", "runtime:action-audit-log"]
    }
  ];
}

function audit({ action, operationId, phase, request, result = null, verification = null, recovery = null, error = "", actor = "owner" }) {
  return appendAuditEntry({
    trustTier: "L4",
    action,
    actor,
    detail: {
      operationId,
      phase,
      request,
      result,
      verification,
      recovery,
      error: error ? String(error).slice(0, 800) : "",
      recordedAt: new Date().toISOString()
    }
  });
}

export async function executePrivilegedOperation({ action, service = "Spooler", ownerConfirmed = false, brokerClient = null, actor = "owner" } = {}) {
  if (!ALLOWED_OPERATIONS.has(action)) throw new Error("Privileged operation is not allowlisted.");
  const serviceName = String(service || "");
  const readOnlyQuery = action === "query_service";
  if (readOnlyQuery && !PRIVILEGED_SERVICE_ALLOWLISTS.query.includes(serviceName)) {
    throw new Error("Service is not in the read-only Broker allowlist.");
  }
  if (!readOnlyQuery && !PRIVILEGED_SERVICE_ALLOWLISTS.restart.includes(serviceName)) {
    throw new Error("Service is not in the Broker restart allowlist.");
  }
  if (!readOnlyQuery && ownerConfirmed !== true) {
    throw new Error("This privileged operation requires explicit owner confirmation.");
  }

  const operationId = randomUUID();
  const startedAt = new Date().toISOString();
  const request = { action, service: serviceName, ownerConfirmed: readOnlyQuery ? false : true, requestedAt: startedAt };
  const client = brokerClient || {
    getStatus: getPrivilegedBrokerStatus,
    queryService: queryServiceThroughBroker,
    restartService: restartServiceThroughBroker,
    restartSpooler: restartSpoolerThroughBroker
  };

  audit({
    action: "privileged_operation_requested",
    operationId,
    phase: "requested",
    request,
    actor
  });

  try {
    await updateSystemGraphOperationalState({
      componentUpdates: graphUpdates({ brokerStatus: "checking", recoveryStatus: "ready", auditStatus: "healthy" })
    });
    const brokerStatus = await client.getStatus();
    if (brokerStatus?.connected !== true || brokerStatus?.clientAuthorized !== true || brokerStatus?.serviceAccount !== "LocalSystem") {
      throw new Error("Preflight rejected: Broker connection, client SID authorization or LocalSystem identity could not be verified.");
    }

    const result = readOnlyQuery
      ? await client.queryService({ service: serviceName })
      : (action === "restart_spooler" && typeof client.restartSpooler === "function"
        ? await client.restartSpooler({ ownerConfirmed: true })
        : await client.restartService({ service: serviceName, ownerConfirmed: true }));
    const verification = readOnlyQuery
      ? {
          brokerReportedVerified: result?.verified === true,
          service: result?.service || serviceName,
          state: result?.state || "unknown",
          postcondition: result?.ok === true && result?.verified === true && Boolean(result?.state)
        }
      : {
          brokerReportedVerified: result?.verified === true,
          service: result?.service || serviceName,
          initialState: result?.initialState || "unknown",
          finalState: result?.finalState || "unknown",
          postcondition: result?.ok === true && result?.verified === true && result?.finalState === "RUNNING"
        };
    if (result?.ok !== true || verification.postcondition !== true) {
      const failure = new Error(result?.error || "Broker action did not pass postcondition verification.");
      failure.brokerResult = result;
      throw failure;
    }

    const recovery = result.recovery || { attempted: false, restoredOriginalState: false, status: readOnlyQuery ? "not_applicable" : "ready" };
    const auditEntry = audit({
      action: "privileged_operation_succeeded",
      operationId,
      phase: "succeeded",
      request,
      result,
      verification,
      recovery,
      actor
    });

    await updateSystemGraphOperationalState({
      componentUpdates: graphUpdates({ brokerStatus: "running", recoveryStatus: "ready", auditStatus: "healthy" }),
      operation: { operationId, action, status: "succeeded", verification, recovery, at: new Date().toISOString() }
    });

    return {
      ok: true,
      operationId,
      action,
      startedAt,
      finishedAt: new Date().toISOString(),
      result,
      verification,
      recovery,
      auditEntryId: auditEntry.id,
      auditChain: verifyAuditChain()
    };
  } catch (error) {
    const brokerResult = error?.brokerResult || null;
    const recovery = brokerResult?.recovery || error?.recovery || (readOnlyQuery ? {
      attempted: false,
      restoredOriginalState: false,
      status: "not_applicable",
      reason: "Read-only service query failed; no mutation was requested."
    } : {
      attempted: false,
      restoredOriginalState: false,
      status: "manual_review_required",
      reason: "No broker recovery result was returned; the operation outcome may be unknown, so automatic retry was intentionally skipped."
    });
    const verification = {
      verified: false,
      statusKnown: Boolean(brokerResult?.finalState),
      finalState: brokerResult?.finalState || "unknown"
    };
    const message = errorText(error);
    const auditEntry = audit({
      action: "privileged_operation_failed",
      operationId,
      phase: "failed",
      request,
      result: brokerResult,
      verification,
      recovery,
      error: message,
      actor
    });

    await recordFailureExperience({
      action,
      error: message,
      rootCause: brokerResult?.error || message,
      verifiedFix: recovery?.restoredOriginalState === true ? "Broker recovery restored the Windows service to its previously running state." : "",
      source: "privileged-operation-recovery"
    }).catch(() => {});

    const recoveryStatus = readOnlyQuery
      ? "ready"
      : recovery?.status === "manual_review_required"
        ? "manual_review_required"
        : recovery?.attempted
          ? (recovery?.restoredOriginalState === true ? "restored_after_failure" : "manual_review_required")
          : "ready";
    await updateSystemGraphOperationalState({
      componentUpdates: graphUpdates({
        brokerStatus: brokerResult ? "running" : "unknown",
        recoveryStatus,
        auditStatus: "healthy"
      }),
      operation: {
        operationId,
        action,
        status: "failed",
        verification,
        recovery,
        at: new Date().toISOString()
      }
    }).catch(() => {});

    const wrapped = new Error(message);
    wrapped.operationId = operationId;
    wrapped.recovery = recovery;
    wrapped.verification = verification;
    wrapped.auditEntryId = auditEntry.id;
    throw wrapped;
  }
}

export function getPrivilegedOperationsSnapshot({ limit = 30 } = {}) {
  const entries = listAuditEntries({
    limit: Math.max(10, Math.min(Number(limit) || 30, 100) * 3),
    actionPrefix: "privileged_operation_"
  });
  const latestTerminal = entries.find(entry =>
    entry.action === "privileged_operation_succeeded" || entry.action === "privileged_operation_failed"
  );
  const lastRecovery = latestTerminal?.detail?.recovery || null;
  const recoveryStatus = !latestTerminal || latestTerminal.action === "privileged_operation_succeeded"
    ? "ready"
    : lastRecovery?.status === "manual_review_required"
      ? "manual_review_required"
      : lastRecovery?.attempted
        ? (lastRecovery.restoredOriginalState === true ? "restored_after_failure" : "manual_review_required")
        : "ready";
  return {
    ok: true,
    audit: {
      storage: "SQLite audit_trail",
      integrity: verifyAuditChain(),
      entries: entries.slice(0, Math.max(1, Math.min(Number(limit) || 30, 100)))
    },
    recovery: {
      status: recoveryStatus,
      strategy: "restore the service to its original running state after a failed restart; no blind retries",
      lastRecovery
    }
  };
}

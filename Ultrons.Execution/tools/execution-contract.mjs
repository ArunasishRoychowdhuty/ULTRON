import { randomUUID } from "node:crypto";
import { updateSystemGraphOperationalState } from "../../Ultrons.Brain/knowledge/system-graph.mjs";
import { recordPersonaActivity } from "../../Ultrons.Memory/store/memory-db.mjs";

export const EXECUTION_CONTRACT_VERSION = 1;

export function classifyToolIdempotency(toolName, explicit = null) {
  if (["safe", "idempotent", "non_idempotent", "unknown"].includes(explicit)) return explicit;
  const name = String(toolName || "").toLowerCase();
  if (/(^|_)(list|read|inspect|status|snapshot|search|tree|capture|health|probe|windows|metrics|devices|ports)(_|$)/.test(name)) return "idempotent";
  if (/(delete|remove|submit|send|purchase|install|set_|click|type|key|write|move|rename|apply|launch)/.test(name)) return "unknown";
  return "unknown";
}

function normalizeCheck(value, fallbackName) {
  if (value === true) return { ok: true, name: fallbackName };
  if (value === false) return { ok: false, name: fallbackName };
  if (value && typeof value === "object") return { name: fallbackName, ...value, ok: value.ok === true };
  return { ok: null, name: fallbackName, status: "not_supplied" };
}

function traceActionName(toolName, args) {
  const base = String(toolName || "unknown_tool").slice(0, 80);
  const subAction = String(args?.action || "").trim().toLowerCase();
  return /^[a-z0-9_-]{1,48}$/.test(subAction)
    ? (base + ":" + subAction).slice(0, 120)
    : base;
}

function safeErrorCode(error) {
  const candidate = String(error?.code || "operation_error");
  return /^[A-Za-z0-9_.-]{1,48}$/.test(candidate) ? candidate : "operation_error";
}

async function recordExecutionTrace({
  traceId, operationId = randomUUID(), toolName, action = "", status, verification,
  idempotency, missionId = null, personaId = "ULTRON", inputSummary = "", outputSummary = "", errorInfo = "", startedAt = null, finishedAt = new Date().toISOString(), errorCode = ""
} = {}) {
  const elapsed = startedAt ? Date.parse(finishedAt) - Date.parse(startedAt) : null;
  const durationMs = Number.isFinite(elapsed) ? Math.max(0, elapsed) : null;
  await updateSystemGraphOperationalState({
    operation: {
      operationId,
      traceId: String(traceId || "").slice(0, 128),
      missionId: missionId ? String(missionId).slice(0, 128) : null,
      toolName: String(toolName || "").slice(0, 120),
      action: String(action || toolName || "").slice(0, 120),
      status: String(status || "unknown").slice(0, 32),
      idempotency: String(idempotency || "unknown").slice(0, 32),
      verification: verification || null,
      startedAt,
      finishedAt,
      durationMs,
      errorCode: /^[A-Za-z0-9_.-]{1,48}$/.test(String(errorCode || "")) ? String(errorCode) : ""
    }
  }).catch(() => {});
  try {
    recordPersonaActivity({
      personaId,
      missionId: missionId || "",
      taskId: traceId || operationId,
      activityType: status === "tool_started" ? "tool_started" : "tool_finished",
      toolName,
      inputSummary,
      outputSummary,
      status,
      verification: verification || {},
      errorInfo,
      metadata: { operationId, durationMs, idempotency, errorCode }
    });
  } catch {}
}

export async function executeWithContract({
  toolName,
  args = {},
  execute,
  precondition = null,
  postcondition = null,
  evidence = null,
  idempotency = null,
  signal = null,
  traceId = randomUUID(),
  missionId = null,
  personaId = "ULTRON"
} = {}) {
  if (typeof execute !== "function") throw new TypeError("Execution contract requires an execute function.");
  if (signal?.aborted) throw signal.reason || new Error("Execution cancelled before tool dispatch.");
  const idem = classifyToolIdempotency(toolName, idempotency);
  const before = precondition
    ? normalizeCheck(await precondition({ toolName, args, signal }), "precondition")
    : normalizeCheck(null, "precondition");
  if (before.ok === false) {
    const error = new Error(`Tool '${toolName}' precondition failed: ${before.reason || "not satisfied"}`);
    error.code = "ULTRON_PRECONDITION_FAILED";
    error.execution = { traceId, contractVersion: EXECUTION_CONTRACT_VERSION, idempotency: idem, precondition: before };
    await recordExecutionTrace({
      traceId, toolName, action: traceActionName(toolName, args), status: "precondition_failed", idempotency: idem, missionId, personaId,
      inputSummary: traceActionName(toolName, args), errorInfo: error.message,
      verification: { status: "precondition_failed" }
    });
    throw error;
  }
  const startedAt = new Date().toISOString();
  const inputSummary = traceActionName(toolName, args);
  await recordExecutionTrace({
    traceId, toolName, action: inputSummary, status: "tool_started", idempotency: idem,
    missionId, personaId, inputSummary, startedAt, verification: { status: "started" }
  });
  let result;
  try {
    result = await execute(args, { signal, traceId });
  } catch (error) {
    await recordExecutionTrace({
      traceId, toolName, action: traceActionName(toolName, args), status: "execution_failed", idempotency: idem, missionId, personaId, startedAt,
      inputSummary, errorInfo: String(error?.message || error).slice(0, 1000),
      verification: { status: "execution_failed" }, errorCode: safeErrorCode(error)
    });
    throw error;
  }
  if (signal?.aborted) {
    const error = new Error("Execution was cancelled after dispatch; external state must be reconciled before retry.");
    error.code = "ULTRON_EXECUTION_INTERRUPTED";
    error.execution = { traceId, contractVersion: EXECUTION_CONTRACT_VERSION, idempotency: idem, dispatched: true, result };
    await recordExecutionTrace({
      traceId, toolName, action: traceActionName(toolName, args), status: "interrupted", idempotency: idem, missionId, personaId, startedAt,
      inputSummary, outputSummary: JSON.stringify(result ?? "").slice(0, 1000),
      verification: { status: "interrupted", postconditionChecked: false }
    });
    throw error;
  }
  let post;
  try {
    post = postcondition
      ? normalizeCheck(await postcondition({ toolName, args, result, signal }), "postcondition")
      : normalizeCheck(null, "postcondition");
  } catch (error) {
    await recordExecutionTrace({
      traceId, toolName, action: traceActionName(toolName, args), status: "verification_error", idempotency: idem, missionId, personaId, startedAt,
      inputSummary, outputSummary: JSON.stringify(result ?? "").slice(0, 1000),
      errorInfo: String(error?.message || error).slice(0, 1000),
      verification: { status: "verification_error", postconditionChecked: true },
      errorCode: safeErrorCode(error)
    });
    throw error;
  }
  const capturedEvidence = evidence
    ? await evidence({ toolName, args, result, signal })
    : (post.evidence ?? (result && typeof result === "object" ? result.evidence ?? null : null));
  const succeeded = !(result && typeof result === "object" && (result.ok === false || result.error));
  const finishedAt = new Date().toISOString();
  const verificationStatus = !succeeded ? "execution_failed" : post.ok === true ? "verified" : "unverified";
  const execution = {
    contractVersion: EXECUTION_CONTRACT_VERSION,
    traceId,
    toolName: String(toolName || ""),
    idempotency: idem,
    startedAt,
    finishedAt,
    precondition: before,
    postcondition: post,
    postconditionVerified: post.ok === true,
    executionReportedSuccess: succeeded,
    evidence: capturedEvidence,
    evidenceStatus: capturedEvidence ? "captured" : "not_available",
    verificationStatus,
    claimableSuccess: succeeded && post.ok === true,
    warnings: succeeded && post.ok !== true
      ? ["Execution returned without an independently satisfied postcondition; do not report the action as verified."]
      : []
  };
  await recordExecutionTrace({
    traceId, toolName, action: traceActionName(toolName, args), status: verificationStatus, idempotency: idem, missionId, personaId, startedAt, finishedAt,
    inputSummary,
    outputSummary: JSON.stringify(result ?? "").slice(0, 1200),
    errorInfo: !succeeded ? String(result?.error || "Tool reported failure").slice(0, 1000) : "",
    verification: {
      status: verificationStatus,
      postconditionVerified: post.ok === true,
      evidenceStatus: capturedEvidence ? "captured" : "not_available",
      postconditionName: String(post.name || "").slice(0, 100)
    }
  });
  if (Array.isArray(result)) {
    Object.defineProperty(result, "execution", { value: execution, enumerable: false, configurable: true });
    return result;
  }
  if (result && typeof result === "object") return { ...result, execution };
  return { output: result, execution };
}

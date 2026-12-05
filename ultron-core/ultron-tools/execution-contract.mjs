import { randomUUID } from "node:crypto";

export const EXECUTION_CONTRACT_VERSION = 1;

export function classifyToolIdempotency(toolName, explicit = null) {
  if (["safe", "idempotent", "non_idempotent", "unknown"].includes(explicit)) return explicit;
  const name = String(toolName || "").toLowerCase();
  if (/(^|_)(list|read|inspect|status|snapshot|search|tree|capture|health|probe)(_|$)/.test(name)) return "idempotent";
  if (/(delete|remove|submit|send|purchase|install|set_|click|type|key|write|move|rename|apply|launch)/.test(name)) return "unknown";
  return "unknown";
}

function normalizeCheck(value, fallbackName) {
  if (value === true) return { ok: true, name: fallbackName };
  if (value === false) return { ok: false, name: fallbackName };
  if (value && typeof value === "object") return { name: fallbackName, ...value, ok: value.ok === true };
  return { ok: null, name: fallbackName, status: "not_supplied" };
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
  traceId = randomUUID()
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
    throw error;
  }
  const startedAt = new Date().toISOString();
  const result = await execute(args, { signal, traceId });
  if (signal?.aborted) {
    const error = new Error("Execution was cancelled after dispatch; external state must be reconciled before retry.");
    error.code = "ULTRON_EXECUTION_INTERRUPTED";
    error.execution = { traceId, contractVersion: EXECUTION_CONTRACT_VERSION, idempotency: idem, dispatched: true, result };
    throw error;
  }
  const post = postcondition
    ? normalizeCheck(await postcondition({ toolName, args, result, signal }), "postcondition")
    : normalizeCheck(null, "postcondition");
  const capturedEvidence = evidence
    ? await evidence({ toolName, args, result, signal })
    : (post.evidence ?? (result && typeof result === "object" ? result.evidence ?? null : null));
  const succeeded = !(result && typeof result === "object" && (result.ok === false || result.error));
  const execution = {
    contractVersion: EXECUTION_CONTRACT_VERSION,
    traceId,
    toolName: String(toolName || ""),
    idempotency: idem,
    startedAt,
    finishedAt: new Date().toISOString(),
    precondition: before,
    postcondition: post,
    postconditionVerified: post.ok === true,
    executionReportedSuccess: succeeded,
    evidence: capturedEvidence,
    evidenceStatus: capturedEvidence ? "captured" : "not_available",
    verificationStatus: !succeeded ? "execution_failed" : post.ok === true ? "verified" : "unverified",
    claimableSuccess: succeeded && post.ok === true,
    warnings: succeeded && post.ok !== true
      ? ["Execution returned without an independently satisfied postcondition; do not report the action as verified."]
      : []
  };
  if (Array.isArray(result)) {
    Object.defineProperty(result, "execution", { value: execution, enumerable: false, configurable: true });
    return result;
  }
  if (result && typeof result === "object") return { ...result, execution };
  return { output: result, execution };
}

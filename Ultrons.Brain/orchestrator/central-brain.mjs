import { runAssistantTurn } from "./agents.mjs";
import {
  PRIMARY_AGENT_IDS,
  getAgentIdentity,
  resolveAgentCallFromText
} from "./agent-identity.mjs";
import { getAgentTurnContextHistory, getSharedPersonaActivity } from "../runtime/conversation-store.mjs";
import { listMissions } from "../../Ultrons.Execution/missions/mission-supervisor.mjs";

const ACTIVE_MISSION_STATES = new Set([
  "queued", "planning", "running", "verifying", "recovering",
  "paused", "interrupted", "reconciliation_required"
]);

const PERSONA_RULES = Object.freeze({
  JARVIS: /\b(ubuntu|linux|wi-?fi|bluetooth|volume|audio|sound|brightness|battery|hardware|desktop|window|system|process|package|install|service|disk|storage|terminal|monitor|thermal)\b|উবুন্টু|লিনাক্স|ওয়াই.?ফাই|ওয়াই.?ফাই|ব্লুটুথ|ভলিউম|শব্দ|ব্রাইটনেস|ব্যাটারি|হার্ডওয়্যার|হার্ডওয়্যার|ডেস্কটপ|উইন্ডো|সিস্টেম|প্রসেস|ইনস্টল|সার্ভিস|ডিস্ক|স্টোরেজ|টার্মিনাল/iu,
  MAYA: /\b(research|researching|web|website|browse|browser|latest|current|documentation|docs|source|online search|fact.?check|citation|news|paper)\b|রিসার্চ|গবেষণা|ওয়েব|ওয়েব|ওয়েবসাইট|ওয়েবসাইট|ব্রাউজ|সাম্প্রতিক|সর্বশেষ|ডকুমেন্টেশন|তথ্যসূত্র|খবর|পেপার/iu,
  FRIDAY: /\b(code|coding|program|programming|debug|debugging|bug|test|testing|build|compile|refactor|git|repository|repo|script|implement|patch|source file|software)\b|কোড|প্রোগ্রাম|ডিবাগ|বাগ|টেস্ট|বিল্ড|কম্পাইল|রিফ্যাক্টর|গিট|রিপোজিটরি|স্ক্রিপ্ট|ইমপ্লিমেন্ট|প্যাচ|সোর্স ফাইল|সফটওয়্যার|সফটওয়্যার/iu,
  PRERONA: /\b(motivate|motivation|feel|feeling|mood|routine|reminder|remind me|schedule|talk with me|conversation|encourage|personal goal|daily goal)\b|মোটিভেশন|উৎসাহ|মন খারাপ|মন ভালো|অনুভূতি|রুটিন|রিমাইন্ডার|মনে করিয়ে|মনে করিয়ে|সময়সূচি|সময়সূচি|কথা বল|আড্ডা|ব্যক্তিগত লক্ষ্য|দৈনিক লক্ষ্য/iu
});

function normalizePersona(value) {
  const id = String(value || "").trim().toUpperCase();
  return PRIMARY_AGENT_IDS.includes(id) ? id : null;
}

/**
 * Selects only a communication/persona mode. It does not select another executor,
 * model, runtime, or memory owner. Ambiguous and cross-domain requests stay ULTRON.
 */
export function selectCentralPersona(text, {
  explicitPersona = null,
  activePersona = null,
  autoSelect = true
} = {}) {
  const rawText = String(text || "").normalize("NFKC").trim();
  const requested = normalizePersona(explicitPersona);
  if (requested) {
    return {
      owner: "ULTRON",
      personaId: requested,
      stage: "explicit_persona",
      confidence: 1,
      wakeOnly: false,
      commandText: rawText,
      reason: "Persona selected from the active UI or explicit API request."
    };
  }

  const explicitCall = resolveAgentCallFromText(rawText);
  if (explicitCall.explicitCall && explicitCall.agentId) {
    return {
      owner: "ULTRON",
      personaId: explicitCall.agentId,
      stage: explicitCall.wakeOnly ? "persona_wake" : "explicit_persona_call",
      confidence: 1,
      wakeOnly: Boolean(explicitCall.wakeOnly),
      commandText: explicitCall.commandText || rawText,
      reason: "Persona selected from an explicit owner call."
    };
  }

  if (autoSelect) {
    const matches = Object.entries(PERSONA_RULES)
      .filter(([, pattern]) => pattern.test(rawText))
      .map(([id]) => id);
    if (matches.length === 1) {
      return {
        owner: "ULTRON",
        personaId: matches[0],
        stage: "intent_persona_hint",
        confidence: 0.72,
        wakeOnly: false,
        commandText: rawText,
        reason: "A single task domain suggests this communication persona."
      };
    }
    if (matches.length > 1) {
      return {
        owner: "ULTRON",
        personaId: "ULTRON",
        stage: "central_multi_domain",
        confidence: 0.85,
        wakeOnly: false,
        commandText: rawText,
        reason: "Cross-domain request remains under the ULTRON commander persona."
      };
    }
  }

  const sticky = normalizePersona(activePersona);
  return {
    owner: "ULTRON",
    personaId: sticky || "ULTRON",
    stage: sticky ? "session_persona" : "central_default",
    confidence: sticky ? 0.55 : 1,
    wakeOnly: false,
    commandText: rawText,
    reason: sticky ? "No new domain detected; keep the active conversation persona." : "ULTRON is the default central persona."
  };
}

/**
 * ULTRON's persona-decision stage. The optional classifier is a short, queued
 * inference on the same Brain/model, not a delegated agent or separate executor.
 */
export async function resolveCentralPersona(text, {
  explicitPersona = null,
  activePersona = null,
  autoSelect = true,
  classifier = null,
  useLlm = true
} = {}) {
  const deterministic = selectCentralPersona(text, {
    explicitPersona,
    activePersona,
    autoSelect: false
  });
  const explicit = normalizePersona(explicitPersona)
    || ["explicit_persona_call", "persona_wake"].includes(deterministic.stage);

  if (explicit || !autoSelect || typeof classifier !== "function") {
    return selectCentralPersona(text, {
      explicitPersona,
      activePersona,
      autoSelect
    });
  }

  try {
    const decision = await classifier(String(text || ""), {
      activeAgent: normalizePersona(activePersona),
      useLlm: useLlm !== false,
      forceLlm: useLlm !== false
    });
    const selected = normalizePersona(decision?.agentId);
    if (selected) {
      return {
        owner: "ULTRON",
        personaId: selected,
        stage: String(decision.stage || "central_brain_classifier"),
        confidence: Number.isFinite(Number(decision.confidence)) ? Number(decision.confidence) : 0.8,
        wakeOnly: Boolean(decision.wakeOnly),
        commandText: String(decision.commandText || text || "").trim(),
        reason: String(decision.reason || "ULTRON selected a persona profile using its single-brain intent classifier."),
        intent: decision.intent || null
      };
    }
  } catch {
    // The deterministic selector remains the safe fallback when classification is unavailable.
  }

  return selectCentralPersona(text, {
    explicitPersona,
    activePersona,
    autoSelect
  });
}

function safeMissionSummary(mission) {
  const nodes = Array.isArray(mission?.dagNodes) ? mission.dagNodes : [];
  return {
    id: String(mission?.id || "").slice(0, 100),
    objective: String(mission?.objective || "").replace(/\s+/g, " ").slice(0, 220),
    status: String(mission?.status || "unknown"),
    taskType: String(mission?.taskType || "general"),
    progress: nodes.length
      ? Math.round(nodes.filter(n => n.status === "completed").length / nodes.length * 100)
      : 0,
    pendingNodes: nodes.filter(n => !["completed", "skipped"].includes(n.status)).slice(0, 6).map(n => ({
      id: String(n.nodeId || ""),
      title: String(n.title || n.nodeId || "").slice(0, 100),
      status: String(n.status || "pending")
    })),
    updatedAt: String(mission?.updatedAt || "")
  };
}

/** Read-only mission registry inspection. No mission is auto-resumed or duplicated here. */
export function inspectCentralMissionState({ limit = 40 } = {}) {
  try {
    const missions = listMissions(Math.max(1, Math.min(100, Number(limit) || 40)));
    const active = missions
      .filter(m => ACTIVE_MISSION_STATES.has(String(m.status || "").toLowerCase()))
      .map(safeMissionSummary);
    return {
      ok: true,
      activeCount: active.length,
      activeMissions: active.slice(0, 8),
      requiresReconciliation: active.filter(m => m.status === "reconciliation_required").map(m => m.id)
    };
  } catch (error) {
    return {
      ok: false,
      activeCount: 0,
      activeMissions: [],
      requiresReconciliation: [],
      error: String(error?.message || error).slice(0, 180)
    };
  }
}

function buildCentralRuntimeContext({ personaId, missionState, sharedActivity = {}, requestId = "" }) {
  const missions = missionState.activeMissions.length
    ? missionState.activeMissions.map(m =>
      `- ${m.id} | ${m.status} | ${m.progress}% | ${m.objective}` +
      (m.pendingNodes.length ? ` | next/pending: ${m.pendingNodes.map(n => `${n.title}(${n.status})`).join(", ")}` : "")
    ).join("\n")
    : "No active or paused mission is currently recorded.";
  const teamTurns = (sharedActivity.recentTurns || []).map(turn =>
    `- ${turn.personaId} | request: ${turn.request} | response: ${turn.result}`
  ).join("\n") || "No saved cross-persona conversation activity yet.";
  const teamTasks = (sharedActivity.recentTasks || []).map(task =>
    `- ${task.personaId} | task: ${task.taskId} | input: ${task.input} | output: ${task.output}` +
    (task.error ? ` | error: ${task.error}` : "") +
    (task.verification?.ok === true ? " | verified: yes" : task.verification?.ok === false ? " | verified: no" : "")
  ).join("\n") || "No task traces recorded yet.";
  const teamActivity = (sharedActivity.recentActivity || []).map(item =>
    "- " + item.personaId + " | " + item.type + " | tool: " + (item.tool || "n/a") + " | task: " + (item.taskId || "n/a") + " | status: " + (item.status || "unknown") +
    (item.input ? " | input: " + item.input : "") +
    (item.output ? " | output: " + item.output : "") +
    (item.error ? " | error: " + item.error : "") +
    (item.verification?.status ? " | verification: " + item.verification.status : "")
  ).join("\n") || "No persona-attributed tool activity recorded yet.";

  return [
    "ULTRON SHARED-BRAIN CONTROL CONTRACT:",
    "The shared ULTRON Brain receives and classifies the request, selects the appropriate persona, and loads that persona's identity, task skills, memory context and tool allowlist. All five personas are distinct identities with their own behaviour and communication style; they are not merely cosmetic labels.",
    `ACTIVE PERSONA FOR THIS TURN: ${personaId}. Speak and behave as ${personaId} throughout this response. Do not answer as ULTRON unless ULTRON itself was selected. Do not narrate an internal persona transition.`,
    "The five personas share one underlying AI model and one shared memory store. All personas may read relevant memories and prior work from every other persona. Preserve the author persona when writing new memories. Conversation identity/history remains attributed to the persona that produced it.",
    "Never use peer-delegation or memory-handoff tools in this shared-brain path. When a task needs multiple domains, ULTRON plans the mission and runs the required persona-specific steps through the same Brain, one capability pack at a time.",
    "SHARED CROSS-PERSONA ACTIVITY — use this to avoid repeating work and to continue where another persona stopped:",
    "Recent persona conversations:",
    teamTurns,
    "Recent mission/task traces:",
    teamTasks,
    "Recent persona-attributed tool lifecycle and activity ledger:",
    teamActivity,
    "MISSION CHECK (read-only snapshot before planning):",
    missions,
    missionState.requiresReconciliation.length
      ? `Missions requiring reconciliation: ${missionState.requiresReconciliation.join(", ")}. Never blindly replay an interrupted non-idempotent action.`
      : "",
    "Choose the lightest correct path: answer without acting when no action is needed; use only the selected persona's permitted tools for a simple bounded task; continue a clearly matching active mission rather than duplicating it; create or update a persisted mission only for genuinely multi-step work. For multi-domain work, use sequential persona-specific steps while preserving each persona's distinct identity.",
    "The central Policy Engine, owner approval rules, kill-switch, privileged broker, and non-bypassable destructive-operation protections are mandatory. Never claim completion without a verified postcondition.",
    requestId ? `Request ID: ${requestId}` : ""
  ].filter(Boolean).join("\n");
}

/**
 * One shared model and Brain loop serves five distinct personas.
 * The Brain routes the request; the selected persona supplies its own identity,
 * behaviour, skills and tool capabilities. Memory and activity are shared across
 * personas, while conversation and task authorship remain attributed.
 */
export async function runCentralBrainTurn({
  text,
  personaId = "ULTRON",
  history = [],
  freshSession = false,
  workspace = "sample-project",
  missionId = null,
  osSnapshot = null,
  onToken = null,
  toolExecutor,
  signal = null,
  priority = "interactive",
  providerKind = "chat",
  dryRun = false,
  requestId = "",
  allowedToolNames = undefined,
  assistantRunner = runAssistantTurn
} = {}) {
  const input = String(text || "").trim();
  if (!input) throw new Error("Central Brain requires non-empty human input.");
  const persona = normalizePersona(personaId) || "ULTRON";
  const missionState = inspectCentralMissionState();
  const sharedActivity = getSharedPersonaActivity({ turnsPerPersona: 2, taskLimit: 20, activityLimit: 30 });

  if (dryRun) {
    return {
      ok: true,
      dryRun: true,
      agent: persona,
      decisionOwner: "ULTRON",
      activePersona: persona,
      personaIdentity: getAgentIdentity(persona),
      memoryScope: "global",
      missionState,
      sharedActivity,
      answer: `ULTRON Brain dry-run selected persona ${persona}; shared memory is available to every persona; activeMissions=${missionState.activeCount}. No tools were executed.`,
      transcript: []
    };
  }

  const personaHistory = Array.isArray(history) && history.length
    ? history
    : getAgentTurnContextHistory(persona, { limit: 12 });
  const runtimeContext = buildCentralRuntimeContext({ personaId: persona, missionState, sharedActivity, requestId });
  const promptText = workspace
    ? `${input}\n\n[Workspace context: ${String(workspace).slice(0, 120)}]`
    : input;

  let result;
  try {
    result = await assistantRunner({
      text: promptText,
      history: personaHistory,
      freshSession,
      role: "orchestrator",
      agentId: null,
      strictRolePolicy: false,
      providerKind,
      allowedToolNames,
      toolExecutor,
      osSnapshot,
      onToken,
      missionId,
      signal,
      priority,
      personaId: persona,
      memoryScopeOverride: "global",
      runtimeContext,
      centralBrainMode: true
    });
  } catch (error) {
    const message = String(error?.message || error);
    if (!/no model configured|not reachable|not ready|no provider|provider.*unavailable|connection refused/i.test(message)) {
      throw error;
    }
    const isBengali = /[ঀ-৿]/u.test(input);
    const answer = isBengali
      ? `ULTRON Brain অনলাইনে আছে এবং ${persona} persona profile নির্বাচন করেছে, কিন্তু কোনো configured model provider এখন প্রস্তুত নয়। Ollama বা cloud provider চালু করে আবার চেষ্টা করুন। এই turn-এ কোনো tool বা OS action চালানো হয়নি।`
      : `ULTRON Brain is online and selected the ${persona} persona profile, but no configured model provider is ready. Start the configured Ollama or cloud provider and retry. No tool or OS action was executed in this turn.`;
    result = {
      ok: false,
      answer,
      provider: "unavailable",
      model: "none",
      error: message,
      transcript: []
    };
  }

  return {
    ...result,
    ok: result?.ok !== false,
    agent: persona,
    decisionOwner: "ULTRON",
    activePersona: persona,
    personaIdentity: getAgentIdentity(persona),
    memoryScope: "global",
    missionState,
    routing: {
      ...(result?.routing || {}),
      role: "ultron-central-brain",
      persona,
      reason: "single_brain_persona_mode"
    }
  };
}

export function getCentralBrainArchitectureStatus() {
  return {
    router: "ULTRON shared Brain",
    decisionOwner: "ULTRON",
    primaryBrainCount: 1,
    primaryPersonas: [...PRIMARY_AGENT_IDS],
    distinctPersonaIdentities: true,
    personaSpecificSkillsAndTools: true,
    separatePersonaExecutors: false,
    separatePersonaLlmInstances: false,
    memoryArchitecture: "one shared global memory store plus cross-persona activity ledger",
    sharedMemoryReadableBy: [...PRIMARY_AGENT_IDS],
    missionRegistry: "shared-persisted-mission-supervisor",
    droneAdapter: "not-integrated"
  };
}

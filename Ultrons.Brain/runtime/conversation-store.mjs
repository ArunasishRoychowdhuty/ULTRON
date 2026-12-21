import {
  appendAgentConversationMessage,
  listAgentConversationMessages,
  clearAgentConversationMessages,
  getAgentConversationStats,
  countAgentConversationMessages,
  listOlderAgentConversationMessages,
  getConversationSummary,
  upsertConversationSummary,
  upsertAgentSession,
  getAgentSession,
  deleteAgentSession,
  listTaskTraces,
  listPersonaActivity
} from "../../Ultrons.Memory/store/memory-db.mjs";
import { PRIMARY_AGENT_IDS, normalizePrimaryAgentId } from "../orchestrator/agent-identity.mjs";

export function extractConversationTopic(text = "") {
  const clean = String(text || "").replace(/\s+/g, " ").trim();
  if (!clean) return "";
  return clean.slice(0, 72);
}

export function recordAgentChatTurn({
  agentId,
  userText = "",
  assistantText = "",
  language = "auto",
  source = "chat",
  topic = "",
  meta = {}
} = {}) {
  const cleanAgent = normalizePrimaryAgentId(agentId);
  const derivedTopic = topic || extractConversationTopic(userText);
  const saved = [];
  if (String(userText || "").trim()) {
    const u = appendAgentConversationMessage({
      agentId: cleanAgent,
      role: "user",
      content: userText,
      topic: derivedTopic,
      language,
      source,
      meta: { ...meta, kind: "user_turn" }
    });
    if (u) saved.push(u);
  }
  if (String(assistantText || "").trim()) {
    const a = appendAgentConversationMessage({
      agentId: cleanAgent,
      role: "assistant",
      content: assistantText,
      topic: derivedTopic,
      language,
      source,
      meta: { ...meta, kind: "assistant_turn" }
    });
    if (a) saved.push(a);
  }
  const total = countAgentConversationMessages(cleanAgent);
  if (total > 12) compactAgentConversationHistory(cleanAgent, { keepRecent: 12 });
  return { agentId: cleanAgent, topic: derivedTopic, saved };
}

export function compactAgentConversationHistory(agentId, { keepRecent = 12 } = {}) {
  const cleanAgent = normalizePrimaryAgentId(agentId);
  const total = countAgentConversationMessages(cleanAgent);
  if (total <= keepRecent) return getConversationSummary(cleanAgent);

  const older = listOlderAgentConversationMessages(cleanAgent, { skipRecent: keepRecent, limit: 40 });
  if (!older.length) return getConversationSummary(cleanAgent);
  const lastOlder = older[older.length - 1];
  const prev = getConversationSummary(cleanAgent);
  if (prev && prev.coveredCount >= total - keepRecent && prev.lastMessageAt === lastOlder.createdAt) {
    return prev;
  }

  const lines = [];
  for (const m of older) {
    const snippet = String(m.content || "").replace(/\s+/g, " ").trim().slice(0, 110);
    if (!snippet) continue;
    const line = `${m.role === "assistant" ? cleanAgent : "User"}: ${snippet}`;
    if (!lines.includes(line)) lines.push(line);
  }
  return upsertConversationSummary(cleanAgent, {
    summary: lines.slice(-8).join(" | ").slice(0, 850),
    coveredCount: total - keepRecent,
    lastMessageAt: lastOlder.createdAt
  });
}

export function getAgentChatHistory(agentId, { limit = 50 } = {}) {
  const cleanAgent = normalizePrimaryAgentId(agentId);
  return listAgentConversationMessages(cleanAgent, { limit });
}

export function getAgentTurnContextHistory(agentId, { limit = 12, includeSummary = true } = {}) {
  const cleanAgent = normalizePrimaryAgentId(agentId);
  const rows = getAgentChatHistory(cleanAgent, { limit }).map(r => ({ role: r.role, content: r.content, topic: r.topic }));
  if (includeSummary && countAgentConversationMessages(cleanAgent) > limit) {
    const compacted = compactAgentConversationHistory(cleanAgent, { keepRecent: limit });
    if (compacted?.summary) {
      return [{ role: "system", content: `[Earlier conversation summary (${compacted.coveredCount} turns)]: ${compacted.summary}`, topic: "summary" }, ...rows];
    }
  }
  return rows;
}

export function clearAgentChatHistory(agentId) {
  const cleanAgent = normalizePrimaryAgentId(agentId);
  return clearAgentConversationMessages(cleanAgent);
}

export function getSessionActiveAgent(sessionId = "default") {
  return getAgentSession(sessionId);
}

export function setSessionActiveAgent(sessionId = "default", agentId = "ULTRON", { source = "router", reason = "" } = {}) {
  return upsertAgentSession({
    sessionId,
    agentId: normalizePrimaryAgentId(agentId),
    source,
    reason,
    updatedAt: new Date().toISOString()
  });
}

export function clearSessionActiveAgent(sessionId = "default") {
  return deleteAgentSession(sessionId);
}

export function getAllAgentConversationSummaries() {
  const raw = getAgentConversationStats();
  const out = {};
  for (const id of PRIMARY_AGENT_IDS) {
    const recent = getAgentChatHistory(id, { limit: 6 });
    const topics = [...new Set(recent.map(r => r.topic).filter(Boolean))].slice(-4);
    const compacted = getConversationSummary(id);
    out[id] = {
      agentId: id,
      messageCount: Number(raw[id]?.messageCount || 0),
      lastMessageAt: raw[id]?.lastMessageAt || "",
      activeTopics: topics,
      ...(compacted?.summary ? { rollingSummary: compacted.summary, compactedTurns: compacted.coveredCount } : {})
    };
  }
  return out;
}

/**
 * Cross-persona activity view for the shared Brain.
 * Conversation histories remain attributed to their persona, while every persona
 * can inspect a compact summary of the others' recent work and task traces.
 */
function normalizeActivityPersona(rawValue) {
  const raw = String(rawValue || "").replace(/^agent:/i, "").trim().toUpperCase();
  if (PRIMARY_AGENT_IDS.includes(raw)) return raw;
  const roleMap = {
    RESEARCH: "MAYA", RESEARCHER: "MAYA", WEB: "MAYA", BROWSER: "MAYA",
    ENGINEER: "FRIDAY", CODING: "FRIDAY", CODE: "FRIDAY",
    COMPUTER: "JARVIS", SYSTEM: "JARVIS", LINUX_AGENT: "JARVIS", WINDOWS_AGENT: "JARVIS", VISION: "JARVIS",
    DAILY: "PRERONA", COMPANION: "PRERONA"
  };
  return roleMap[raw] || "ULTRON";
}

/**
 * Shared, bounded activity view. Full records remain persisted in SQLite;
 * the prompt receives a recent redacted window to control context size.
 */
export function getSharedPersonaActivity({ turnsPerPersona = 2, taskLimit = 20, activityLimit = 30 } = {}) {
  const recentTurns = [];
  const turnLimit = Math.max(1, Math.min(Number(turnsPerPersona) || 2, 4));
  for (const personaId of PRIMARY_AGENT_IDS) {
    const rows = getAgentChatHistory(personaId, { limit: Math.max(8, turnLimit * 6) });
    let found = 0;
    for (let i = rows.length - 1; i >= 0 && found < turnLimit; i--) {
      const assistant = rows[i];
      if (assistant.role !== "assistant" || !String(assistant.content || "").trim()) continue;
      let user = null;
      for (let j = i - 1; j >= 0; j--) {
        if (rows[j].role === "user") { user = rows[j]; break; }
      }
      recentTurns.push({
        personaId,
        request: String(user?.content || assistant.topic || "").replace(/\s+/g, " ").slice(0, 240),
        result: String(assistant.content || "").replace(/\s+/g, " ").slice(0, 420),
        topic: String(assistant.topic || "").slice(0, 100),
        createdAt: assistant.createdAt || ""
      });
      found++;
    }
  }

  const recentTasks = listTaskTraces({ limit: Math.max(1, Math.min(Number(taskLimit) || 20, 100)) })
    .map(trace => ({
      personaId: normalizeActivityPersona(trace.agentId),
      taskId: String(trace.taskId || "").slice(0, 100),
      missionId: String(trace.missionId || "").slice(0, 100),
      input: String(trace.inputSummary || "").replace(/\s+/g, " ").slice(0, 220),
      output: String(trace.outputSummary || "").replace(/\s+/g, " ").slice(0, 260),
      error: String(trace.errorInfo || "").replace(/\s+/g, " ").slice(0, 180),
      verification: trace.verification || {},
      at: trace.ts || ""
    }));

  const recentActivity = listPersonaActivity({ limit: Math.max(1, Math.min(Number(activityLimit) || 30, 100)) })
    .map(item => ({
      personaId: normalizeActivityPersona(item.personaId),
      missionId: String(item.missionId || "").slice(0, 100),
      taskId: String(item.taskId || "").slice(0, 100),
      type: String(item.activityType || "activity").slice(0, 64),
      tool: String(item.toolName || "").slice(0, 100),
      input: String(item.inputSummary || "").replace(/\s+/g, " ").slice(0, 180),
      output: String(item.outputSummary || "").replace(/\s+/g, " ").slice(0, 220),
      status: String(item.status || "").slice(0, 48),
      error: String(item.errorInfo || "").replace(/\s+/g, " ").slice(0, 140),
      verification: item.verification || {},
      at: item.createdAt || ""
    }));

  return {
    recentTurns: recentTurns.slice(-PRIMARY_AGENT_IDS.length * turnLimit),
    recentTasks,
    recentActivity
  };
}

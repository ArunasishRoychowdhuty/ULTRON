import { EventEmitter } from "node:events";
import { randomUUID } from "node:crypto";
import { appendAgentMessage, listAgentMessages, redactSecrets } from "../../Ultrons.Memory/store/memory-db.mjs";

export const VALID_ECOSYSTEM_EVENTS = Object.freeze(new Set([
  "STARTUP_STAGE",
  "AGENT_STATE_CHANGED",
  "AGENT_HEALTH_CHANGED",
  "TASK_ASSIGNED",
  "TASK_PROGRESS",
  "TASK_COMPLETED",
  "TASK_FAILED",
  "CONVERSATION_HANDOFF",
  "SYSTEM_ALERT",
  "RECOVERY_TRIGGERED",
  "RECOVERY_COMPLETED",
  "BRAIN_QUEUE_UPDATED",
  "CALIBRATION_UPDATED",
  "MISSION_UPDATED",
  "OS_NOTIFICATION",
  "OS_BATTERY_EVENT",
  "OS_USB_EVENT",
  "OS_WINDOW_CHANGED",
  "OS_FILE_EVENT",
  "OS_MPRIS_EVENT",
  "OS_AUDIO_EVENT",
  "OS_NETWORK_EVENT",
  "VOICE_SPEECH_START",
  "VOICE_SPEECH_END",
  "VOICE_BARGE_IN",
  "MESSAGE"
]));

const PRIORITY_RANK = Object.freeze({ low: 1, normal: 2, high: 3, critical: 4 });
const MAX_RECENT_EVENTS = 160;
const MAX_OS_SIGNAL_BUFFER = 60;

class EcosystemEventBus extends EventEmitter {
  constructor() {
    super();
    this.setMaxListeners(64);
    this.recentEvents = [];
    this.osSignals = [];
    this.dedupeMap = new Map();
    this.sseClients = new Set();
  }

  emitOsEvent(eventType, detail = {}, { priority = "normal", dedupeKey = "", dedupeWindowMs = 4000 } = {}) {
    const type = String(eventType || "OS_NOTIFICATION").trim().toUpperCase();
    const prio = Object.hasOwn(PRIORITY_RANK, priority) ? priority : "normal";
    const now = Date.now();
    const key = dedupeKey || `${type}:${JSON.stringify(detail).slice(0, 140)}`;
    const prevTs = this.dedupeMap.get(key) || 0;
    if (dedupeWindowMs > 0 && now - prevTs < dedupeWindowMs) {
      return { suppressed: true, reason: "deduped", type, key };
    }
    this.dedupeMap.set(key, now);
    if (this.dedupeMap.size > 200) {
      for (const [k, ts] of this.dedupeMap) {
        if (now - ts > 60_000) this.dedupeMap.delete(k);
      }
    }
    const envelope = this.emitEcosystemEvent(type, { ...detail, priority: prio });
    this.osSignals.push({ ...envelope, priority: prio, epochMs: now });
    if (this.osSignals.length > MAX_OS_SIGNAL_BUFFER) {
      this.osSignals = this.osSignals.slice(-MAX_OS_SIGNAL_BUFFER);
    }
    return envelope;
  }

  getPrunedOsContext({ maxItems = 8, minPriority = "normal", maxAgeMs = 180_000 } = {}) {
    const cutoff = Date.now() - Math.max(1000, Number(maxAgeMs) || 180_000);
    const minRank = PRIORITY_RANK[minPriority] || PRIORITY_RANK.normal;
    const eligible = this.osSignals.filter(ev => ev.epochMs >= cutoff && (PRIORITY_RANK[ev.priority] || 2) >= minRank);
    eligible.sort((a, b) => (PRIORITY_RANK[b.priority] - PRIORITY_RANK[a.priority]) || (b.epochMs - a.epochMs));
    return eligible.slice(0, Math.max(1, Math.min(Number(maxItems) || 8, 20))).map(ev => ({
      type: ev.type,
      priority: ev.priority,
      ts: ev.ts,
      detail: ev.detail
    }));
  }

  emitEcosystemEvent(eventType, detail = {}) {
    const type = String(eventType || "MESSAGE").trim().toUpperCase();
    const safeDetail = redactSecrets(detail && typeof detail === "object" ? detail : { value: detail });
    const envelope = {
      id: randomUUID(),
      type,
      ts: new Date().toISOString(),
      detail: safeDetail
    };
    this.recentEvents.push(envelope);
    if (this.recentEvents.length > MAX_RECENT_EVENTS) {
      this.recentEvents = this.recentEvents.slice(-MAX_RECENT_EVENTS);
    }
    this.emit(type, envelope);
    this.emit("*", envelope);
    this.#broadcastSse("ecosystem", envelope);
    return envelope;
  }

  publishAgentMessage(raw = {}) {
    const sourceAgent = String(raw.source_agent ?? raw.sourceAgent ?? "").trim().toUpperCase();
    const targetAgent = String(raw.target_agent ?? raw.targetAgent ?? "").trim().toUpperCase();
    const event = String(raw.event || "MESSAGE").trim().toUpperCase();
    if (!sourceAgent || !targetAgent) {
      throw new Error("Structured agent message requires source_agent and target_agent.");
    }
    if (!VALID_ECOSYSTEM_EVENTS.has(event)) {
      throw new Error(`Unsupported inter-agent event '${event}'.`);
    }
    const persisted = appendAgentMessage({
      id: raw.id || randomUUID(),
      mission_id: raw.mission_id ?? raw.missionId ?? "",
      source_agent: sourceAgent,
      target_agent: targetAgent,
      event,
      task_id: raw.task_id ?? raw.taskId ?? "",
      status: raw.status || "",
      artifact_ref: raw.artifact_ref ?? raw.artifactRef ?? "",
      payload: raw.payload || {},
      created_at: raw.created_at || new Date().toISOString()
    });
    this.emit(`agent:${targetAgent}`, persisted);
    this.emit("agent_message", persisted);
    this.emitEcosystemEvent(event, {
      messageId: persisted.id,
      missionId: persisted.mission_id,
      sourceAgent: persisted.source_agent,
      targetAgent: persisted.target_agent,
      taskId: persisted.task_id,
      status: persisted.status,
      artifactRef: persisted.artifact_ref,
      payload: persisted.payload
    });
    this.#broadcastSse("agent_message", persisted);
    return persisted;
  }

  onEvent(eventName, listener) {
    this.on(eventName, listener);
    return () => this.off(eventName, listener);
  }

  getRecentEvents({ limit = 40 } = {}) {
    const safeLimit = Math.max(1, Math.min(Number(limit) || 40, MAX_RECENT_EVENTS));
    return this.recentEvents.slice(-safeLimit);
  }

  subscribeSse(req, res, { initialSnapshotProvider = null } = {}) {
    res.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      "Connection": "keep-alive"
    });

    const writeEvent = (eventName, data) => {
      if (res.writableEnded) return;
      res.write(`event: ${eventName}\ndata: ${JSON.stringify(data)}\n\n`);
    };

    const client = { res, writeEvent };
    this.sseClients.add(client);

    if (typeof initialSnapshotProvider === "function") {
      try {
        writeEvent("snapshot", initialSnapshotProvider());
      } catch {}
    }

    try {
      const recentMessages = listAgentMessages({ limit: 25 }).reverse();
      for (const msg of recentMessages) {
        writeEvent("agent_message", msg);
      }
    } catch {}

    const heartbeat = setInterval(() => {
      if (res.writableEnded) return;
      res.write(`: heartbeat ${Date.now()}\n\n`);
    }, 15_000);
    heartbeat.unref?.();

    const cleanup = () => {
      clearInterval(heartbeat);
      this.sseClients.delete(client);
    };
    req.once("close", cleanup);
    res.once("close", cleanup);
  }

  resetForTest() {
    this.recentEvents = [];
    this.osSignals = [];
    this.dedupeMap.clear();
    for (const client of this.sseClients) {
      try { clearInterval(client.heartbeat); } catch {}
    }
    this.sseClients.clear();
  }

  #broadcastSse(eventName, payload) {
    for (const client of [...this.sseClients]) {
      try {
        client.writeEvent(eventName, payload);
      } catch {
        this.sseClients.delete(client);
      }
    }
  }
}

export const agentEventBus = new EcosystemEventBus();

export function emitEcosystemEvent(eventType, detail = {}) {
  return agentEventBus.emitEcosystemEvent(eventType, detail);
}

export function emitOsEvent(eventType, detail = {}, options = {}) {
  return agentEventBus.emitOsEvent(eventType, detail, options);
}

export function getPrunedOsContext(options = {}) {
  return agentEventBus.getPrunedOsContext(options);
}

export function publishAgentMessage(message = {}) {
  return agentEventBus.publishAgentMessage(message);
}

export function onEcosystemEvent(eventName, handler) {
  return agentEventBus.onEvent(eventName, handler);
}

export function subscribeEcosystemEvents(req, res, options = {}) {
  return agentEventBus.subscribeSse(req, res, options);
}

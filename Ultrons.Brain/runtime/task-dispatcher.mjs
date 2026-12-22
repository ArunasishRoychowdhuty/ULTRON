import { randomUUID } from "node:crypto";
import { emitEcosystemEvent } from "./agent-event-bus.mjs";
import { agentRuntimeManager } from "./agent-runtime-manager.mjs";

const MAX_ARTIFACTS_PER_MISSION = 40;
const missionArtifacts = new Map();

export function storeMissionArtifact(missionId, key, data, { sourceAgent = "ULTRON", summary = "" } = {}) {
  const mId = String(missionId || "").trim();
  const k = String(key || "").trim();
  if (!mId || !k) return null;
  if (!missionArtifacts.has(mId)) missionArtifacts.set(mId, new Map());
  const bucket = missionArtifacts.get(mId);
  if (!bucket.has(k) && bucket.size >= MAX_ARTIFACTS_PER_MISSION) {
    const oldest = bucket.keys().next().value;
    bucket.delete(oldest);
  }
  const entry = {
    key: k,
    sourceAgent: String(sourceAgent || "ULTRON").toUpperCase(),
    summary: String(summary || "").slice(0, 400),
    data,
    updatedAt: new Date().toISOString()
  };
  bucket.set(k, entry);
  return entry;
}

export function getMissionArtifacts(missionId, key = null) {
  const bucket = missionArtifacts.get(String(missionId || "").trim());
  if (!bucket) return key ? null : [];
  if (key) return bucket.get(String(key).trim()) || null;
  return Array.from(bucket.values());
}

export function clearMissionArtifacts(missionId) {
  missionArtifacts.delete(String(missionId || "").trim());
}

export class TaskDispatcher {
  constructor({ maxConcurrentWorkers = 2, defaultTimeoutMs = 120000 } = {}) {
    this.maxConcurrentWorkers = Math.max(1, Math.min(4, Number(maxConcurrentWorkers) || 2));
    this.defaultTimeoutMs = Math.max(1000, Number(defaultTimeoutMs) || 120000);
    this.pending = [];
    this.active = new Map();
    this.completed = [];
    this.stats = { dispatched: 0, succeeded: 0, failed: 0, cancelled: 0 };
  }

  enqueue(taskSpec = {}, handler) {
    if (typeof handler !== "function") {
      throw new Error("TaskDispatcher.enqueue requires an executor handler function.");
    }
    const id = String(taskSpec.id || taskSpec.taskId || `job-${randomUUID().slice(0, 8)}`);
    const agentId = String(taskSpec.agentId || "ULTRON").trim().toUpperCase();
    const missionId = String(taskSpec.missionId || "").trim();
    const title = String(taskSpec.title || id).slice(0, 140);
    const priority = Number.isFinite(Number(taskSpec.priority)) ? Number(taskSpec.priority) : 2;
    const timeoutMs = Math.max(500, Number(taskSpec.timeoutMs || this.defaultTimeoutMs));

    return new Promise((resolve, reject) => {
      const controller = new AbortController();
      const item = {
        id,
        agentId,
        missionId,
        title,
        priority,
        timeoutMs,
        signal: taskSpec.signal || null,
        controller,
        artifactKey: String(taskSpec.artifactKey || id),
        manageRuntime: taskSpec.manageRuntime !== false,
        handler,
        resolve,
        reject,
        enqueuedAt: new Date().toISOString()
      };

      if (item.manageRuntime && agentRuntimeManager.getAgent(agentId)) {
        try {
          agentRuntimeManager.enqueueTask(agentId, { missionId, taskId: id, title, priority });
        } catch {
          // Proceed cleanly if runtime hasn't initialized this agent in unit-test isolation
        }
      }

      this.pending.push(item);
      this.pending.sort((a, b) => a.priority - b.priority || a.enqueuedAt.localeCompare(b.enqueuedAt));
      this.stats.dispatched++;
      this.#pump();
    });
  }

  async dispatchBatch(jobs = []) {
    return Promise.all((Array.isArray(jobs) ? jobs : []).map(job => this.enqueue(job, job.handler)));
  }

  cancelMission(missionId) {
    const mId = String(missionId || "").trim();
    if (!mId) return 0;
    let count = 0;
    const remaining = [];
    for (const item of this.pending) {
      if (item.missionId === mId) {
        count++;
        this.stats.cancelled++;
        item.controller?.abort(new Error(`Task '${item.id}' cancelled for mission ${mId}.`));
        item.reject(new Error(`Task '${item.id}' cancelled for mission ${mId}.`));
      } else {
        remaining.push(item);
      }
    }
    this.pending = remaining;
    for (const [id, active] of this.active.entries()) {
      if (active.missionId !== mId) continue;
      const item = active.item;
      if (!item) continue;
      count++;
      this.stats.cancelled++;
      item.controller?.abort(new Error(`Task '${item.id}' cancelled for mission ${mId}.`));
      void id;
    }
    return count;
  }

  #pump() {
    while (this.active.size < this.maxConcurrentWorkers && this.pending.length > 0) {
      const next = this.pending.shift();
      this.#runOne(next);
    }
  }

  async #runOne(item) {
    const startedMs = Date.now();
    this.active.set(item.id, {
      id: item.id,
      item,
      agentId: item.agentId,
      missionId: item.missionId,
      title: item.title,
      startedAt: new Date().toISOString()
    });

    if (item.manageRuntime && agentRuntimeManager.getAgent(item.agentId)) {
      try {
        agentRuntimeManager.startTask(item.agentId, { missionId: item.missionId, taskId: item.id, title: item.title });
      } catch {}
    }

    emitEcosystemEvent("TASK_PROGRESS", {
      missionId: item.missionId,
      agentId: item.agentId,
      taskId: item.id,
      title: item.title,
      phase: "started"
    });

    let timer = null;
    let externalAbortHandler = null;
    try {
      if (item.signal?.aborted) {
        item.controller.abort(item.signal.reason || new Error(`Task '${item.id}' aborted before start.`));
        throw new Error(`Task '${item.id}' aborted before start.`);
      }
      const abortPromise = new Promise((_, rej) => {
        if (!item.signal) return;
        externalAbortHandler = () => {
          const reason = item.signal.reason instanceof Error
            ? item.signal.reason
            : new Error(`Task '${item.id}' aborted.`);
          item.controller.abort(reason);
          rej(reason);
        };
        item.signal.addEventListener("abort", externalAbortHandler, { once: true });
      });
      const timeoutPromise = new Promise((_, rej) => {
        timer = setTimeout(() => {
          const timeoutError = new Error(`Task '${item.id}' timed out after ${item.timeoutMs}ms.`);
          item.controller.abort(timeoutError);
          rej(timeoutError);
        }, item.timeoutMs);
        timer.unref?.();
      });
      const result = await Promise.race([
        Promise.resolve().then(() => item.handler({
          taskId: item.id,
          agentId: item.agentId,
          missionId: item.missionId,
          signal: item.controller.signal,
          getArtifacts: (key = null) => getMissionArtifacts(item.missionId, key),
          saveArtifact: (key, data, summary = "") => storeMissionArtifact(item.missionId, key, data, { sourceAgent: item.agentId, summary })
        })),
        timeoutPromise,
        abortPromise
      ]);

      if (item.missionId && result !== undefined) {
        storeMissionArtifact(item.missionId, item.artifactKey, result, {
          sourceAgent: item.agentId,
          summary: typeof result?.output === "string" ? result.output : item.title
        });
      }

      if (item.manageRuntime && agentRuntimeManager.getAgent(item.agentId)) {
        try {
          agentRuntimeManager.completeTask(item.agentId, {
            missionId: item.missionId,
            taskId: item.id,
            summary: typeof result?.output === "string" ? result.output : `${item.title} completed`,
            artifactRef: item.missionId ? `artifact_${item.missionId}_${item.artifactKey}` : ""
          });
        } catch {}
      }

      emitEcosystemEvent("TASK_PROGRESS", {
        missionId: item.missionId,
        agentId: item.agentId,
        taskId: item.id,
        title: item.title,
        phase: "completed",
        durationMs: Date.now() - startedMs
      });

      this.stats.succeeded++;
      this.completed.push({ id: item.id, agentId: item.agentId, missionId: item.missionId, ok: true, durationMs: Date.now() - startedMs });
      if (this.completed.length > 60) this.completed.shift();
      item.resolve(result);
    } catch (err) {
      const msg = err?.message || String(err);
      if (item.signal?.aborted) this.stats.cancelled++;
      else this.stats.failed++;

      if (item.manageRuntime && agentRuntimeManager.getAgent(item.agentId)) {
        try {
          agentRuntimeManager.failTask(item.agentId, { missionId: item.missionId, taskId: item.id, error: msg });
        } catch {}
      }

      emitEcosystemEvent("TASK_PROGRESS", {
        missionId: item.missionId,
        agentId: item.agentId,
        taskId: item.id,
        title: item.title,
        phase: "failed",
        error: msg.slice(0, 240)
      });

      this.completed.push({ id: item.id, agentId: item.agentId, missionId: item.missionId, ok: false, error: msg, durationMs: Date.now() - startedMs });
      if (this.completed.length > 60) this.completed.shift();
      item.reject(err);
    } finally {
      if (timer) clearTimeout(timer);
      if (externalAbortHandler && item.signal) item.signal.removeEventListener("abort", externalAbortHandler);
      this.active.delete(item.id);
      this.#pump();
    }
  }

  getStatus() {
    return {
      maxConcurrentWorkers: this.maxConcurrentWorkers,
      queuedCount: this.pending.length,
      activeCount: this.active.size,
      active: Array.from(this.active.values()),
      queued: this.pending.slice(0, 20).map(x => ({ id: x.id, agentId: x.agentId, missionId: x.missionId, title: x.title, priority: x.priority })),
      recentCompleted: this.completed.slice(-15),
      stats: { ...this.stats }
    };
  }
}

export const taskDispatcher = new TaskDispatcher({ maxConcurrentWorkers: 3 });

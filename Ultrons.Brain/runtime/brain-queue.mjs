import { randomUUID } from "node:crypto";

const PRIORITY_WEIGHTS = Object.freeze({
  urgent: 100,
  user_interrupt: 100,
  interactive: 75,
  mission: 50,
  background: 25
});

/**
 * Single-Brain Priority Inference Queue (ULTRON V2 Section 2.2).
 * Enforces one active generation slot for local/shared inference while
 * prioritizing user interruptions and enforcing timeout/AbortSignal bounds.
 */
export class BrainInferenceQueue {
  constructor({ maxConcurrent = 1 } = {}) {
    this.maxConcurrent = Math.max(1, Number(maxConcurrent) || 1);
    this.activeCount = 0;
    this.activeJob = null;
    this.queue = [];
    this.stats = { completed: 0, failed: 0, cancelled: 0, timedOut: 0 };
  }

  enqueue(taskFn, {
    agent = "orchestrator",
    priority = "interactive",
    budgetTokens = 896,
    timeoutMs = 120000,
    signal = null
  } = {}) {
    if (typeof taskFn !== "function") throw new TypeError("Brain queue task must be a function.");
    if (signal?.aborted) {
      this.stats.cancelled++;
      return Promise.reject(signal.reason || new Error("Brain generation cancelled before queuing."));
    }

    const weight = PRIORITY_WEIGHTS[String(priority || "interactive").toLowerCase()] ?? PRIORITY_WEIGHTS.interactive;
    const job = {
      id: randomUUID(),
      agent: String(agent || "orchestrator"),
      priority: String(priority || "interactive").toLowerCase(),
      weight,
      budgetTokens: Math.max(64, Number(budgetTokens) || 896),
      timeoutMs: Math.max(100, Number(timeoutMs) || 120000),
      signal,
      taskFn,
      enqueuedAt: Date.now(),
      resolve: null,
      reject: null,
      abortHandler: null
    };

    const promise = new Promise((resolve, reject) => {
      job.resolve = resolve;
      job.reject = reject;
    });

    if (signal) {
      job.abortHandler = () => {
        const idx = this.queue.indexOf(job);
        if (idx !== -1) {
          this.queue.splice(idx, 1);
          this.stats.cancelled++;
          job.reject(signal.reason || new Error("Brain generation cancelled while queued."));
        }
      };
      signal.addEventListener("abort", job.abortHandler, { once: true });
    }

    // Insert sorted by descending priority weight, FIFO within same weight
    let insertAt = this.queue.length;
    for (let i = 0; i < this.queue.length; i++) {
      if (job.weight > this.queue[i].weight) {
        insertAt = i;
        break;
      }
    }
    this.queue.splice(insertAt, 0, job);
    this.#drain();
    return promise;
  }

  #drain() {
    while (this.activeCount < this.maxConcurrent && this.queue.length > 0) {
      const job = this.queue.shift();
      if (job.signal && job.abortHandler) {
        job.signal.removeEventListener("abort", job.abortHandler);
      }
      if (job.signal?.aborted) {
        this.stats.cancelled++;
        job.reject(job.signal.reason || new Error("Brain generation aborted."));
        continue;
      }
      this.#runJob(job);
    }
  }

  async #runJob(job) {
    this.activeCount++;
    this.activeJob = { id: job.id, agent: job.agent, priority: job.priority, startedAt: Date.now() };
    const controller = new AbortController();
    const onParentAbort = () => controller.abort(job.signal?.reason || new Error("Brain generation aborted."));
    job.signal?.addEventListener("abort", onParentAbort, { once: true });

    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort(new Error(`Brain generation timed out after ${job.timeoutMs}ms`));
    }, job.timeoutMs);
    timer.unref?.();

    try {
      const result = await Promise.race([
        Promise.resolve(job.taskFn({ signal: controller.signal, budgetTokens: job.budgetTokens, jobId: job.id })),
        new Promise((_, reject) => {
          controller.signal.addEventListener("abort", () => {
            reject(controller.signal.reason || new Error("Brain generation aborted."));
          }, { once: true });
        })
      ]);
      this.stats.completed++;
      job.resolve(result);
    } catch (err) {
      if (timedOut) this.stats.timedOut++;
      else if (job.signal?.aborted) this.stats.cancelled++;
      else this.stats.failed++;
      job.reject(err);
    } finally {
      clearTimeout(timer);
      job.signal?.removeEventListener("abort", onParentAbort);
      this.activeCount--;
      if (this.activeCount === 0) this.activeJob = null;
      this.#drain();
    }
  }

  getStatus() {
    return {
      singleSlotInvariant: this.maxConcurrent === 1,
      maxConcurrent: this.maxConcurrent,
      activeCount: this.activeCount,
      activeJob: this.activeJob,
      queuedCount: this.queue.length,
      queuedAgents: this.queue.map(j => ({ agent: j.agent, priority: j.priority })),
      stats: { ...this.stats }
    };
  }
}

export const centralBrainQueue = new BrainInferenceQueue({ maxConcurrent: 1 });
export const cloudBrainQueue = new BrainInferenceQueue({
  maxConcurrent: Math.max(2, Math.min(8, Number(process.env.ULTRON_CLOUD_MAX_CONCURRENT) || 4))
});

export function enqueueBrainGeneration(taskFn, options = {}) {
  const isCloud = Boolean(options?.isCloud) || (options?.providerKind && String(options.providerKind).toLowerCase() !== "local");
  const queue = isCloud ? cloudBrainQueue : centralBrainQueue;
  return queue.enqueue(taskFn, options);
}

export function getBrainRuntimeStatus() {
  return {
    ...centralBrainQueue.getStatus(),
    cloudQueue: cloudBrainQueue.getStatus()
  };
}

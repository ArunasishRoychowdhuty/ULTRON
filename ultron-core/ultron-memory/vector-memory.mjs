import { getMemoryDb, listMemories, searchMemoryFTS } from "./memory-db.mjs";

export const DEFAULT_EMBED_MODEL = String(process.env.ULTRON_EMBED_MODEL || "").trim();
export const DEFAULT_OLLAMA_BASE = (process.env.ULTRON_OLLAMA_BASE || "http://127.0.0.1:11434").replace(/\/+$/, "");

let tableReady = false;

function ensureEmbeddingTable() {
  const db = getMemoryDb();
  if (!tableReady) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS memory_embeddings (
        memory_id TEXT PRIMARY KEY,
        model TEXT NOT NULL,
        dims INTEGER NOT NULL,
        vector_json TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
    `);
    tableReady = true;
  }
  return db;
}

export function denseCosineSimilarity(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b) || !a.length || a.length !== b.length) return 0;
  let dot = 0, normA = 0, normB = 0;
  for (let i = 0; i < a.length; i++) {
    const x = a[i], y = b[i];
    dot += x * y;
    normA += x * x;
    normB += y * y;
  }
  if (!normA || !normB) return 0;
  return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}

export async function fetchEmbedding(text, { model = DEFAULT_EMBED_MODEL, ollamaBase = DEFAULT_OLLAMA_BASE, timeoutMs = 6000 } = {}) {
  const clean = String(text || "").trim().slice(0, 2000);
  if (!clean || !String(model || "").trim()) return null;
  try {
    const res = await fetch(`${ollamaBase}/api/embeddings`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model, prompt: clean }),
      signal: AbortSignal.timeout(timeoutMs)
    });
    if (!res.ok) return null;
    const data = await res.json().catch(() => null);
    if (Array.isArray(data?.embedding) && data.embedding.length > 0) {
      return data.embedding;
    }
    return null;
  } catch {
    return null;
  }
}

export async function upsertMemoryEmbedding(memoryId, text, options = {}) {
  const db = ensureEmbeddingTable();
  const model = String(options.model || DEFAULT_EMBED_MODEL).trim();
  if (!model) return { ok: false, memoryId, reason: "embedding_model_not_configured" };
  const vec = Array.isArray(options.vector)
    ? options.vector
    : await fetchEmbedding(text, { model, ollamaBase: options.ollamaBase, timeoutMs: options.timeoutMs });
  if (!vec || !vec.length) return { ok: false, memoryId, reason: "embedding_unavailable" };

  const now = new Date().toISOString();
  db.prepare(`
    INSERT INTO memory_embeddings (memory_id, model, dims, vector_json, updated_at)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(memory_id) DO UPDATE SET
      model = excluded.model,
      dims = excluded.dims,
      vector_json = excluded.vector_json,
      updated_at = excluded.updated_at
  `).run(String(memoryId), model, vec.length, JSON.stringify(vec), now);

  return { ok: true, memoryId: String(memoryId), model, dims: vec.length };
}

export async function backfillMemoryEmbeddings({ limit = 40, model = DEFAULT_EMBED_MODEL, ollamaBase = DEFAULT_OLLAMA_BASE } = {}) {
  if (!String(model || "").trim()) {
    return { ok: false, disabled: true, reason: "embedding_model_not_configured", embedded: 0, skipped: 0, failed: 0, totalEmbedded: 0 };
  }
  const db = ensureEmbeddingTable();
  const memories = listMemories({ limit: Math.max(1, Math.min(Number(limit) || 40, 200)) });
  const existing = new Set(
    db.prepare("SELECT memory_id FROM memory_embeddings WHERE model = ?").all(model).map(r => r.memory_id)
  );
  let embedded = 0;
  let skipped = 0;
  let failed = 0;

  for (const m of memories) {
    if (existing.has(m.id)) { skipped++; continue; }
    const docText = [m.text, m.category, m.rootCause, m.verifiedFix].filter(Boolean).join(" | ");
    const res = await upsertMemoryEmbedding(m.id, docText, { model, ollamaBase });
    if (res.ok) embedded++;
    else {
      failed++;
      if (failed >= 2 && embedded === 0) break; // Ollama unreachable
    }
  }
  const totalRow = db.prepare("SELECT COUNT(*) AS c FROM memory_embeddings WHERE model = ?").get(model);
  return { ok: true, model, embedded, skipped, failed, totalEmbedded: Number(totalRow?.c || 0) };
}

export async function searchMemoryHybridVector(query, { tier = null, limit = 10, model = DEFAULT_EMBED_MODEL, ollamaBase = DEFAULT_OLLAMA_BASE, queryVector = null } = {}) {
  const t0 = performance.now();
  const ftsResult = searchMemoryFTS(query, { tier, limit });
  if (!String(model || "").trim()) {
    return { ...ftsResult, vectorUsed: false, model: "", retrievalReason: "embedding_model_not_configured", durationMs: +(performance.now() - t0).toFixed(2) };
  }
  const db = ensureEmbeddingTable();
  const qVec = Array.isArray(queryVector) ? queryVector : await fetchEmbedding(query, { model, ollamaBase, timeoutMs: 4000 });
  if (!qVec) {
    return {
      ...ftsResult,
      vectorUsed: false,
      model,
      durationMs: +(performance.now() - t0).toFixed(2)
    };
  }

  const rows = db.prepare("SELECT memory_id, vector_json FROM memory_embeddings WHERE model = ?").all(model);
  if (!rows.length) {
    return {
      ...ftsResult,
      vectorUsed: false,
      model,
      durationMs: +(performance.now() - t0).toFixed(2)
    };
  }

  const byId = new Map(listMemories({ tier, limit: 500 }).map(m => [m.id, m]));
  const scored = [];
  for (const r of rows) {
    const mem = byId.get(r.memory_id);
    if (!mem) continue;
    let vec;
    try { vec = JSON.parse(r.vector_json); } catch { continue; }
    const sim = denseCosineSimilarity(qVec, vec);
    if (sim >= 0.28) {
      scored.push({ ...mem, score: +sim.toFixed(4), matchType: "vector" });
    }
  }
  scored.sort((a, b) => b.score - a.score);

  const merged = [];
  const seen = new Set();
  for (const item of [...scored, ...ftsResult.items]) {
    if (seen.has(item.id)) continue;
    seen.add(item.id);
    merged.push(item);
    if (merged.length >= limit) break;
  }

  return {
    items: merged,
    vectorUsed: scored.length > 0,
    model,
    mode: scored.length > 0 ? "vector+fts5" : ftsResult.mode,
    durationMs: +(performance.now() - t0).toFixed(2)
  };
}

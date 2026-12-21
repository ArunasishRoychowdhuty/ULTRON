import { getMemoryDb, listMemories, searchMemoryFTS } from "./memory-db.mjs";
import { nativeCosineSimilarity, nativeEmbed128, nativeBatchCosineTopK } from "../../Ultrons.Execution/engines/native-fast/index.mjs";

const matrixCacheByDb = new WeakMap();
function getModelCache(db) {
  let map = matrixCacheByDb.get(db);
  if (!map) { map = new Map(); matrixCacheByDb.set(db, map); }
  return map;
}
function invalidateModelCache(db, model) {
  getModelCache(db).delete(model);
}

export function getDenseMatrixForModel(db, model) {
  const cleanModel = String(model || "").trim();
  if (!cleanModel) return null;
  const dbCount = Number(db.prepare("SELECT COUNT(*) AS c FROM memory_embeddings WHERE model = ?").get(cleanModel)?.c || 0);
  if (!dbCount) return null;
  const cache = getModelCache(db);
  const cached = cache.get(cleanModel);
  if (cached && cached.dbCount === dbCount) return cached;
  const rows = db.prepare("SELECT memory_id, dims, vector_json FROM memory_embeddings WHERE model = ?").all(cleanModel);
  if (!rows.length) return null;
  const dims = Number(rows[0].dims) || 128;
  const ids = [];
  const validRows = [];
  for (const r of rows) {
    if (Number(r.dims) !== dims) continue;
    try {
      const parsed = JSON.parse(r.vector_json);
      if (Array.isArray(parsed) && parsed.length === dims) {
        ids.push(r.memory_id);
        validRows.push(parsed);
      }
    } catch {}
  }
  if (!ids.length) return null;
  const matrix = new Float32Array(ids.length * dims);
  for (let i = 0; i < validRows.length; i++) matrix.set(validRows[i], i * dims);
  const entry = { dbCount, ids, dims, matrix };
  cache.set(cleanModel, entry);
  return entry;
}

export function scoreDenseBatchForIds(db, model, queryVector, allowedIds = null, { minScore = 0.1, maxOut = 100 } = {}) {
  const mat = getDenseMatrixForModel(db, model);
  if (!mat || !queryVector?.length) return new Map();
  const hits = nativeBatchCosineTopK(queryVector, mat.matrix, mat.dims, minScore, Math.min(mat.ids.length, Math.max(maxOut, allowedIds ? mat.ids.length : maxOut)));
  const scores = new Map();
  for (const h of hits) {
    const id = mat.ids[h.index];
    if (!allowedIds || allowedIds.has(id)) scores.set(id, h.score);
  }
  return scores;
}

export const DEFAULT_EMBED_MODEL = String(process.env.ULTRON_EMBED_MODEL || "").trim();
export const LOCAL_VECTOR_MODEL = "ultron-local-128";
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

export function buildLocalDenseVector(text) {
  return Array.from(nativeEmbed128(text));
}

export function denseCosineSimilarity(a, b) {
  return nativeCosineSimilarity(a, b);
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

export function upsertLocalMemoryVectorSync(memoryId, text) {
  const clean = String(text || "").trim();
  if (!memoryId || !clean) return null;
  const db = ensureEmbeddingTable();
  const vec = buildLocalDenseVector(clean);
  const now = new Date().toISOString();
  db.prepare(`
    INSERT INTO memory_embeddings (memory_id, model, dims, vector_json, updated_at)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(memory_id) DO UPDATE SET
      model = excluded.model,
      dims = excluded.dims,
      vector_json = excluded.vector_json,
      updated_at = excluded.updated_at
  `).run(String(memoryId), LOCAL_VECTOR_MODEL, vec.length, JSON.stringify(vec), now);
  invalidateModelCache(db, LOCAL_VECTOR_MODEL);
  return { ok: true, memoryId: String(memoryId), model: LOCAL_VECTOR_MODEL, dims: vec.length };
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
  invalidateModelCache(db, model);

  return { ok: true, memoryId: String(memoryId), model, dims: vec.length };
}

export async function backfillMemoryEmbeddings({ limit = 40, model = DEFAULT_EMBED_MODEL, ollamaBase = DEFAULT_OLLAMA_BASE, localFallback = false } = {}) {
  const resolvedModel = String(model || "").trim() || (localFallback ? LOCAL_VECTOR_MODEL : "");
  if (!resolvedModel) {
    return { ok: false, disabled: true, reason: "embedding_model_not_configured", embedded: 0, skipped: 0, failed: 0, totalEmbedded: 0 };
  }
  const db = ensureEmbeddingTable();
  const memories = listMemories({ limit: Math.max(1, Math.min(Number(limit) || 40, 200)) });
  const existing = new Set(
    db.prepare("SELECT memory_id FROM memory_embeddings WHERE model = ?").all(resolvedModel).map(r => r.memory_id)
  );
  let embedded = 0;
  let skipped = 0;
  let failed = 0;

  for (const m of memories) {
    if (existing.has(m.id)) { skipped++; continue; }
    const docText = [m.text, m.category, m.rootCause, m.verifiedFix].filter(Boolean).join(" | ");
    if (resolvedModel === LOCAL_VECTOR_MODEL) {
      if (upsertLocalMemoryVectorSync(m.id, docText)) embedded++;
      else failed++;
      continue;
    }
    const res = await upsertMemoryEmbedding(m.id, docText, { model: resolvedModel, ollamaBase });
    if (res.ok) embedded++;
    else {
      failed++;
      if (failed >= 2 && embedded === 0) break; // Ollama unreachable
    }
  }
  const totalRow = db.prepare("SELECT COUNT(*) AS c FROM memory_embeddings WHERE model = ?").get(resolvedModel);
  return { ok: true, model: resolvedModel, embedded, skipped, failed, totalEmbedded: Number(totalRow?.c || 0) };
}

export async function searchMemoryHybridVector(query, { tier = null, limit = 10, model = DEFAULT_EMBED_MODEL, ollamaBase = DEFAULT_OLLAMA_BASE, queryVector = null, localFallback = false } = {}) {
  const t0 = performance.now();
  const ftsResult = searchMemoryFTS(query, { tier, limit });
  const resolvedModel = String(model || "").trim() || (localFallback ? LOCAL_VECTOR_MODEL : "");
  if (!resolvedModel) {
    return { ...ftsResult, vectorUsed: false, model: "", retrievalReason: "embedding_model_not_configured", durationMs: +(performance.now() - t0).toFixed(2) };
  }
  const db = ensureEmbeddingTable();
  const qVec = Array.isArray(queryVector)
    ? queryVector
    : (resolvedModel === LOCAL_VECTOR_MODEL
        ? buildLocalDenseVector(query)
        : await fetchEmbedding(query, { model: resolvedModel, ollamaBase, timeoutMs: 4000 }));
  if (!qVec) {
    return {
      ...ftsResult,
      vectorUsed: false,
      model: resolvedModel,
      durationMs: +(performance.now() - t0).toFixed(2)
    };
  }

  const mat = getDenseMatrixForModel(db, resolvedModel);
  if (!mat) {
    return {
      ...ftsResult,
      vectorUsed: false,
      model,
      durationMs: +(performance.now() - t0).toFixed(2)
    };
  }

  const byId = new Map(listMemories({ tier, limit: 500 }).map(m => [m.id, m]));
  const hits = nativeBatchCosineTopK(qVec, mat.matrix, mat.dims, 0.28, Math.max(limit * 3, 25));
  const scored = [];
  for (const h of hits) {
    const mem = byId.get(mat.ids[h.index]);
    if (mem) scored.push({ ...mem, score: +h.score.toFixed(4), matchType: "vector" });
  }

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

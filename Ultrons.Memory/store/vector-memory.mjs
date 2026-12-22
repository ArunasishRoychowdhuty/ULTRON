import { getMemoryDb, listMemories, searchMemoryFTS } from "./memory-db.mjs";
import { nativeCosineSimilarity, nativeEmbed128, nativeBatchCosineTopK } from "../../Ultrons.Execution/engines/native-fast/index.mjs";

const matrixCacheByDb = new WeakMap();
const readyDbs = new WeakSet();

function getModelCache(db) {
  let map = matrixCacheByDb.get(db);
  if (!map) { map = new Map(); matrixCacheByDb.set(db, map); }
  return map;
}
function invalidateModelCache(db, model) { getModelCache(db).delete(model); }

const EMBEDDING_TABLE_SQL = `
  CREATE TABLE IF NOT EXISTS memory_embeddings (
    memory_id TEXT NOT NULL,
    model TEXT NOT NULL,
    dims INTEGER NOT NULL,
    vector_json TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (memory_id, model)
  );
`;

function ensureEmbeddingTable() {
  const db = getMemoryDb();
  if (readyDbs.has(db)) return db;
  db.exec(EMBEDDING_TABLE_SQL);
  const primaryKey = db.prepare("PRAGMA table_info(memory_embeddings)").all()
    .filter(column => Number(column.pk) > 0)
    .sort((a, b) => Number(a.pk) - Number(b.pk))
    .map(column => column.name);
  if (primaryKey.join(",") !== "memory_id,model") {
    db.exec("BEGIN IMMEDIATE");
    try {
      db.exec("ALTER TABLE memory_embeddings RENAME TO memory_embeddings_legacy_v1");
      db.exec(EMBEDDING_TABLE_SQL);
      db.exec(`
        INSERT OR REPLACE INTO memory_embeddings (memory_id, model, dims, vector_json, updated_at)
        SELECT memory_id, model, dims, vector_json, updated_at FROM memory_embeddings_legacy_v1;
        DROP TABLE memory_embeddings_legacy_v1;
      `);
      db.exec("COMMIT");
    } catch (error) {
      try { db.exec("ROLLBACK"); } catch {}
      throw error;
    }
  }
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_memory_embeddings_model_updated
      ON memory_embeddings(model, updated_at DESC);
    CREATE TRIGGER IF NOT EXISTS trg_memory_embeddings_delete
    AFTER DELETE ON memories
    BEGIN
      DELETE FROM memory_embeddings WHERE memory_id = old.id;
    END;
    CREATE TRIGGER IF NOT EXISTS trg_memory_embeddings_content_update
    AFTER UPDATE OF text, category, root_cause, verified_fix, tags ON memories
    WHEN old.text IS NOT new.text
      OR old.category IS NOT new.category
      OR old.root_cause IS NOT new.root_cause
      OR old.verified_fix IS NOT new.verified_fix
      OR old.tags IS NOT new.tags
    BEGIN
      DELETE FROM memory_embeddings WHERE memory_id = new.id;
    END;
  `);
  db.prepare(`
    DELETE FROM memory_embeddings
    WHERE NOT EXISTS (SELECT 1 FROM memories WHERE memories.id = memory_embeddings.memory_id)
  `).run();
  readyDbs.add(db);
  return db;
}

export function getDenseMatrixForModel(db, model) {
  const cleanModel = String(model || "").trim();
  if (!cleanModel) return null;
  ensureEmbeddingTable();
  const state = db.prepare("SELECT COUNT(*) AS c, COALESCE(MAX(updated_at), '') AS latest FROM memory_embeddings WHERE model = ?").get(cleanModel);
  const dbCount = Number(state?.c || 0);
  if (!dbCount) return null;
  const signature = dbCount + ":" + String(state.latest || "");
  const cache = getModelCache(db);
  const cached = cache.get(cleanModel);
  if (cached && cached.signature === signature) return cached;
  const rows = db.prepare("SELECT memory_id, dims, vector_json FROM memory_embeddings WHERE model = ? ORDER BY memory_id").all(cleanModel);
  if (!rows.length) return null;
  const dims = Number(rows[0].dims) || 128;
  const ids = [];
  const validRows = [];
  for (const row of rows) {
    if (Number(row.dims) !== dims) continue;
    try {
      const parsed = JSON.parse(row.vector_json);
      if (Array.isArray(parsed) && parsed.length === dims && parsed.every(value => Number.isFinite(Number(value)))) {
        ids.push(row.memory_id);
        validRows.push(parsed.map(Number));
      }
    } catch {}
  }
  if (!ids.length) return null;
  const matrix = new Float32Array(ids.length * dims);
  for (let i = 0; i < validRows.length; i++) matrix.set(validRows[i], i * dims);
  const entry = { signature, dbCount, ids, dims, matrix };
  cache.set(cleanModel, entry);
  return entry;
}

export function scoreDenseBatchForIds(db, model, queryVector, allowedIds = null, { minScore = 0.1, maxOut = 100 } = {}) {
  const mat = getDenseMatrixForModel(db, model);
  if (!mat || !queryVector?.length || queryVector.length !== mat.dims) return new Map();
  const hits = nativeBatchCosineTopK(queryVector, mat.matrix, mat.dims, minScore,
    Math.min(mat.ids.length, Math.max(maxOut, allowedIds ? mat.ids.length : maxOut)));
  const scores = new Map();
  for (const hit of hits) {
    const id = mat.ids[hit.index];
    if (!allowedIds || allowedIds.has(id)) scores.set(id, hit.score);
  }
  return scores;
}

export const DEFAULT_EMBED_MODEL = String(process.env.ULTRON_EMBED_MODEL || "").trim();
export const LOCAL_VECTOR_MODEL = "ultron-local-128";
export const DEFAULT_OLLAMA_BASE = (process.env.ULTRON_OLLAMA_BASE || "http://127.0.0.1:11434").replace(/\/+$/, "");

export function buildLocalDenseVector(text) { return Array.from(nativeEmbed128(text)); }
export function denseCosineSimilarity(a, b) { return nativeCosineSimilarity(a, b); }

export async function fetchEmbedding(text, { model = DEFAULT_EMBED_MODEL, ollamaBase = DEFAULT_OLLAMA_BASE, timeoutMs = 6000 } = {}) {
  const clean = String(text || "").trim().slice(0, 2000);
  if (!clean || !String(model || "").trim()) return null;
  try {
    const response = await fetch(`${ollamaBase}/api/embeddings`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ model, prompt: clean }), signal: AbortSignal.timeout(timeoutMs)
    });
    if (!response.ok) return null;
    const data = await response.json().catch(() => null);
    return Array.isArray(data?.embedding) && data.embedding.length > 0 ? data.embedding : null;
  } catch { return null; }
}

function validateVector(vector) {
  if (!Array.isArray(vector) || vector.length < 1 || vector.length > 4096) {
    throw new Error("Memory embedding must contain between 1 and 4096 dimensions.");
  }
  const clean = vector.map(Number);
  if (!clean.every(Number.isFinite)) throw new Error("Memory embedding contains a non-finite value.");
  return clean;
}

export function upsertLocalMemoryVectorSync(memoryId, text) {
  const clean = String(text || "").trim();
  if (!memoryId || !clean) return null;
  const db = ensureEmbeddingTable();
  const vector = validateVector(buildLocalDenseVector(clean));
  const now = new Date().toISOString();
  db.prepare(`
    INSERT INTO memory_embeddings (memory_id, model, dims, vector_json, updated_at) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(memory_id, model) DO UPDATE SET dims=excluded.dims, vector_json=excluded.vector_json, updated_at=excluded.updated_at
  `).run(String(memoryId), LOCAL_VECTOR_MODEL, vector.length, JSON.stringify(vector), now);
  invalidateModelCache(db, LOCAL_VECTOR_MODEL);
  return { ok: true, memoryId: String(memoryId), model: LOCAL_VECTOR_MODEL, dims: vector.length };
}

export async function upsertMemoryEmbedding(memoryId, text, options = {}) {
  const db = ensureEmbeddingTable();
  const model = String(options.model || DEFAULT_EMBED_MODEL).trim();
  if (!model) return { ok: false, memoryId, reason: "embedding_model_not_configured" };
  const rawVector = Array.isArray(options.vector) ? options.vector
    : await fetchEmbedding(text, { model, ollamaBase: options.ollamaBase, timeoutMs: options.timeoutMs });
  if (!rawVector || !rawVector.length) return { ok: false, memoryId, reason: "embedding_unavailable" };
  const vector = validateVector(rawVector);
  const now = new Date().toISOString();
  db.prepare(`
    INSERT INTO memory_embeddings (memory_id, model, dims, vector_json, updated_at) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(memory_id, model) DO UPDATE SET dims=excluded.dims, vector_json=excluded.vector_json, updated_at=excluded.updated_at
  `).run(String(memoryId), model, vector.length, JSON.stringify(vector), now);
  invalidateModelCache(db, model);
  return { ok: true, memoryId: String(memoryId), model, dims: vector.length };
}

export async function backfillMemoryEmbeddings({ limit = 40, model = DEFAULT_EMBED_MODEL, ollamaBase = DEFAULT_OLLAMA_BASE, localFallback = false } = {}) {
  const resolvedModel = String(model || "").trim() || (localFallback ? LOCAL_VECTOR_MODEL : "");
  if (!resolvedModel) return { ok: false, disabled: true, reason: "embedding_model_not_configured", embedded: 0, skipped: 0, failed: 0, totalEmbedded: 0 };
  const db = ensureEmbeddingTable();
  const memories = listMemories({ limit: Math.max(1, Math.min(Number(limit) || 40, 1000)) });
  const existing = new Set(db.prepare("SELECT memory_id FROM memory_embeddings WHERE model = ?").all(resolvedModel).map(row => row.memory_id));
  let embedded = 0, skipped = 0, failed = 0;
  for (const memory of memories) {
    if (existing.has(memory.id)) { skipped++; continue; }
    const docText = [memory.text, memory.category, memory.rootCause, memory.verifiedFix].filter(Boolean).join(" | ");
    if (resolvedModel === LOCAL_VECTOR_MODEL) {
      if (upsertLocalMemoryVectorSync(memory.id, docText)) embedded++; else failed++;
      continue;
    }
    const result = await upsertMemoryEmbedding(memory.id, docText, { model: resolvedModel, ollamaBase });
    if (result.ok) embedded++;
    else { failed++; if (failed >= 2 && embedded === 0) break; }
  }
  const totalRow = db.prepare("SELECT COUNT(*) AS c FROM memory_embeddings WHERE model = ?").get(resolvedModel);
  return { ok: true, model: resolvedModel, embedded, skipped, failed, totalEmbedded: Number(totalRow?.c || 0) };
}

export async function searchMemoryHybridVector(query, { tier = null, limit = 10, model = DEFAULT_EMBED_MODEL, ollamaBase = DEFAULT_OLLAMA_BASE, queryVector = null, localFallback = false } = {}) {
  const t0 = performance.now();
  const ftsResult = searchMemoryFTS(query, { tier, limit });
  const resolvedModel = String(model || "").trim() || (localFallback ? LOCAL_VECTOR_MODEL : "");
  if (!resolvedModel) return { ...ftsResult, vectorUsed: false, model: "", retrievalReason: "embedding_model_not_configured", durationMs: +(performance.now() - t0).toFixed(2) };
  const db = ensureEmbeddingTable();
  const queryVec = Array.isArray(queryVector) ? validateVector(queryVector)
    : (resolvedModel === LOCAL_VECTOR_MODEL ? buildLocalDenseVector(query)
      : await fetchEmbedding(query, { model: resolvedModel, ollamaBase, timeoutMs: 4000 }));
  if (!queryVec) return { ...ftsResult, vectorUsed: false, model: resolvedModel, durationMs: +(performance.now() - t0).toFixed(2) };
  const matrix = getDenseMatrixForModel(db, resolvedModel);
  if (!matrix) return { ...ftsResult, vectorUsed: false, model: resolvedModel, durationMs: +(performance.now() - t0).toFixed(2) };

  const safeLimit = Math.max(1, Math.min(Number(limit) || 10, 100));
  const hits = nativeBatchCosineTopK(queryVec, matrix.matrix, matrix.dims, 0.28, Math.min(matrix.ids.length, Math.max(safeLimit * 5, 100)));
  const ids = [...new Set(hits.map(hit => matrix.ids[hit.index]).filter(Boolean))];
  const rows = ids.length ? db.prepare(`SELECT * FROM memories WHERE id IN (${ids.map(() => "?").join(",")})`).all(...ids) : [];
  const byId = new Map(rows.map(row => [row.id, {
    id: row.id, tier: row.tier, category: row.category, text: row.text,
    rootCause: row.root_cause, verifiedFix: row.verified_fix,
    tags: String(row.tags || "").split(",").map(tag => tag.trim()).filter(Boolean),
    source: row.source, outcome: row.outcome, createdAt: row.created_at, updatedAt: row.updated_at
  }]));
  const scored = hits.map(hit => {
    const memory = byId.get(matrix.ids[hit.index]);
    return memory ? { ...memory, score: +hit.score.toFixed(4), matchType: "vector" } : null;
  }).filter(Boolean);
  const merged = [], seen = new Set();
  for (const item of [...scored, ...ftsResult.items]) {
    if (seen.has(item.id)) continue;
    seen.add(item.id);
    merged.push(item);
    if (merged.length >= safeLimit) break;
  }
  return { items: merged, vectorUsed: scored.length > 0, model: resolvedModel, mode: scored.length > 0 ? "vector+fts5" : ftsResult.mode, durationMs: +(performance.now() - t0).toFixed(2) };
}

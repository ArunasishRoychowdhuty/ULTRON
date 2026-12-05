import { randomUUID } from "node:crypto";
import {
  addMemoryRecord,
  deleteMemoryRecord,
  recordFailureMemory as recordFailureMemoryLegacy,
  recordEpisodicMemory as recordEpisodicMemoryLegacy,
  getMemoryDb,
  getMemoryStats,
  listMemories,
  searchMemoryFTS
} from "./memory-db.mjs";
import { getOwnerProfile, saveOwnerProfile, formatOwnerProfileContext } from "./owner-profile.mjs";

const VERIFICATION_STATES = new Set(["unverified", "observed", "verified", "rejected", "superseded"]);
const PREDICATE_RE = /^[a-z][a-z0-9_:.\-/]{0,63}$/i;
let schemaDb = null;

function ensureGatewaySchema() {
  const db = getMemoryDb();
  if (schemaDb === db) return db;
  db.exec(`
    CREATE TABLE IF NOT EXISTS memory_metadata (
      memory_id TEXT PRIMARY KEY,
      confidence REAL NOT NULL DEFAULT 0.5 CHECK (confidence >= 0 AND confidence <= 1),
      verification_state TEXT NOT NULL DEFAULT 'unverified',
      source_ref TEXT NOT NULL DEFAULT '',
      provenance_json TEXT NOT NULL DEFAULT '{}',
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS memory_triples (
      id TEXT PRIMARY KEY,
      subject TEXT NOT NULL,
      predicate TEXT NOT NULL,
      object TEXT NOT NULL,
      confidence REAL NOT NULL DEFAULT 0.5 CHECK (confidence >= 0 AND confidence <= 1),
      verification_state TEXT NOT NULL DEFAULT 'unverified',
      source_memory_id TEXT DEFAULT NULL,
      source_ref TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE(subject, predicate, object),
      FOREIGN KEY(source_memory_id) REFERENCES memories(id) ON DELETE SET NULL
    );
    CREATE INDEX IF NOT EXISTS idx_memory_triples_subject ON memory_triples(subject, predicate);
    CREATE INDEX IF NOT EXISTS idx_memory_triples_object ON memory_triples(object, predicate);
    CREATE INDEX IF NOT EXISTS idx_memory_triples_source ON memory_triples(source_memory_id);
  `);
  schemaDb = db;
  return db;
}

function normalizeMetadata(metadata = {}) {
  const confidence = Number(metadata.confidence ?? 0.5);
  if (!Number.isFinite(confidence) || confidence < 0 || confidence > 1) {
    throw new Error("Memory confidence must be a number between 0 and 1.");
  }
  const verificationState = String(metadata.verificationState || "unverified").toLowerCase();
  if (!VERIFICATION_STATES.has(verificationState)) {
    throw new Error(`Unsupported memory verification state: ${verificationState}`);
  }
  return {
    confidence,
    verificationState,
    sourceRef: String(metadata.sourceRef || "").slice(0, 1000),
    provenance: metadata.provenance && typeof metadata.provenance === "object" && !Array.isArray(metadata.provenance)
      ? metadata.provenance : {}
  };
}

function saveMetadata(memoryId, metadata) {
  const db = ensureGatewaySchema();
  db.prepare(`
    INSERT INTO memory_metadata (memory_id, confidence, verification_state, source_ref, provenance_json, updated_at)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(memory_id) DO UPDATE SET
      confidence=excluded.confidence,
      verification_state=excluded.verification_state,
      source_ref=excluded.source_ref,
      provenance_json=excluded.provenance_json,
      updated_at=excluded.updated_at
  `).run(memoryId, metadata.confidence, metadata.verificationState, metadata.sourceRef,
    JSON.stringify(metadata.provenance), new Date().toISOString());
}

export async function writeMemory(input = {}) {
  ensureGatewaySchema();
  const metadata = normalizeMetadata(input.metadata || {});
  const record = await addMemoryRecord({ ...input, syncJson: input.syncJson !== false });
  saveMetadata(record.id, metadata);
  return { ...record, metadata };
}

export function readMemoryMetadata(memoryId) {
  const db = ensureGatewaySchema();
  const row = db.prepare("SELECT * FROM memory_metadata WHERE memory_id = ?").get(String(memoryId));
  if (!row) return { confidence: 0.5, verificationState: "unverified", sourceRef: "", provenance: {} };
  let provenance = {};
  try { provenance = JSON.parse(row.provenance_json || "{}"); } catch {}
  return { confidence: Number(row.confidence), verificationState: row.verification_state, sourceRef: row.source_ref, provenance };
}

export function searchMemory(query, options = {}) {
  const db = ensureGatewaySchema();
  const result = searchMemoryFTS(query, options);
  const items = result.items.map(item => ({ ...item, metadata: readMemoryMetadata(item.id) }));
  const ids = items.map(item => item.id);
  const relationships = ids.length
    ? db.prepare(`SELECT * FROM memory_triples WHERE source_memory_id IN (${ids.map(() => "?").join(",")}) ORDER BY confidence DESC LIMIT 50`).all(...ids)
    : [];
  return { ...result, items, relationships };
}

export function listMemory(options = {}) {
  return listMemories(options).map(item => ({ ...item, metadata: readMemoryMetadata(item.id) }));
}

export async function removeMemory(memoryId, options = {}) {
  const db = ensureGatewaySchema();
  db.prepare("DELETE FROM memory_metadata WHERE memory_id = ?").run(String(memoryId));
  db.prepare("DELETE FROM memory_triples WHERE source_memory_id = ?").run(String(memoryId));
  return deleteMemoryRecord(memoryId, options);
}

export function upsertMemoryTriple({ subject, predicate, object, confidence = 0.5, verificationState = "unverified", sourceMemoryId = null, sourceRef = "" } = {}) {
  const db = ensureGatewaySchema();
  const cleanSubject = String(subject || "").trim().slice(0, 500);
  const cleanPredicate = String(predicate || "").trim().toLowerCase();
  const cleanObject = String(object || "").trim().slice(0, 500);
  if (!cleanSubject || !cleanObject || !PREDICATE_RE.test(cleanPredicate)) {
    throw new Error("A memory triple requires a subject, valid predicate, and object.");
  }
  const score = Number(confidence);
  if (!Number.isFinite(score) || score < 0 || score > 1) throw new Error("Triple confidence must be between 0 and 1.");
  const state = String(verificationState || "unverified").toLowerCase();
  if (!VERIFICATION_STATES.has(state)) throw new Error(`Unsupported verification state: ${state}`);
  const now = new Date().toISOString();
  const id = randomUUID();
  db.prepare(`
    INSERT INTO memory_triples (id, subject, predicate, object, confidence, verification_state, source_memory_id, source_ref, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(subject, predicate, object) DO UPDATE SET
      confidence = excluded.confidence,
      verification_state = excluded.verification_state,
      source_memory_id = COALESCE(excluded.source_memory_id, memory_triples.source_memory_id),
      source_ref = CASE WHEN excluded.source_ref <> '' THEN excluded.source_ref ELSE memory_triples.source_ref END,
      updated_at = excluded.updated_at
  `).run(id, cleanSubject, cleanPredicate, cleanObject, score, state, sourceMemoryId || null, String(sourceRef || "").slice(0, 1000), now, now);
  return db.prepare("SELECT * FROM memory_triples WHERE subject = ? AND predicate = ? AND object = ?").get(cleanSubject, cleanPredicate, cleanObject);
}

export function searchMemoryGraph({ entity = "", predicate = "", includeUnverified = false, limit = 50 } = {}) {
  const db = ensureGatewaySchema();
  const cleanEntity = String(entity || "").trim();
  const cleanPredicate = String(predicate || "").trim().toLowerCase();
  const safeLimit = Math.max(1, Math.min(Number(limit) || 50, 200));
  return db.prepare(`
    SELECT * FROM memory_triples
    WHERE (? = '' OR subject = ? OR object = ?)
      AND (? = '' OR predicate = ?)
      AND (? = 1 OR verification_state IN ('observed', 'verified'))
    ORDER BY CASE verification_state WHEN 'verified' THEN 0 WHEN 'observed' THEN 1 ELSE 2 END,
             confidence DESC, updated_at DESC
    LIMIT ?
  `).all(cleanEntity, cleanEntity, cleanEntity, cleanPredicate, cleanPredicate, includeUnverified ? 1 : 0, safeLimit);
}

export async function retrieveMemoryContext(query, options = {}) {
  const result = searchMemory(query, options);
  const profile = options.includeProfile === false ? null : await getOwnerProfile();
  return {
    query: String(query || ""),
    memories: result.items,
    relationships: result.relationships,
    profile,
    profileContext: profile ? formatOwnerProfileContext(profile) : "",
    retrieval: { mode: result.mode, durationMs: result.durationMs, count: result.items.length }
  };
}

export async function updateOwnerProfile(profile, options = {}) {
  return saveOwnerProfile(profile, options);
}

export async function recordFailureExperience(input = {}) {
  const record = await recordFailureMemoryLegacy(input);
  const verified = Boolean(input.verifiedFix);
  const metadata = normalizeMetadata({
    confidence: verified ? 0.9 : 0.65,
    verificationState: verified ? "verified" : "observed",
    sourceRef: input.source || "recovery-engine",
    provenance: { kind: "failure_experience", action: String(input.action || "") }
  });
  saveMetadata(record.id, metadata);
  return { ...record, metadata };
}

export async function recordEpisodicExperience(input = {}) {
  const record = await recordEpisodicMemoryLegacy(input);
  const verified = input.outcome === "success_pattern";
  const metadata = normalizeMetadata({
    confidence: verified ? 0.85 : 0.6,
    verificationState: verified ? "verified" : "observed",
    sourceRef: input.source || "orchestrator",
    provenance: { kind: "episodic_experience", workspace: String(input.workspace || "") }
  });
  saveMetadata(record.id, metadata);
  return { ...record, metadata };
}

export function getMemoryGatewayStatus() {
  ensureGatewaySchema();
  return {
    ...getMemoryStats(),
    graph: getMemoryDb().prepare("SELECT COUNT(*) AS count FROM memory_triples").get().count,
    metadata: getMemoryDb().prepare("SELECT COUNT(*) AS count FROM memory_metadata").get().count,
    retrieval: { lexical: "SQLite FTS5", vector: "optional Ollama embedding adapter", graph: "SQLite relationship triples" }
  };
}

export { formatOwnerProfileContext, getOwnerProfile };

export { getOwnerProfile };

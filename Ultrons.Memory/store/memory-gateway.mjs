import { randomUUID } from "node:crypto";
import {
  addMemoryRecord,
  appendAgentMessage,
  appendAuditEntry,
  deleteMemoryRecord,
  getMemoryDb,
  getMemoryStats,
  listMemories,
  normalizeTier,
  recordEpisodicMemory as recordEpisodicMemoryLegacy,
  recordFailureMemory as recordFailureMemoryLegacy,
  searchMemoryFTS
} from "./memory-db.mjs";
import { formatOwnerProfileContext, getOwnerProfile, saveOwnerProfile } from "./owner-profile.mjs";
import { DEFAULT_EMBED_MODEL, LOCAL_VECTOR_MODEL, DEFAULT_OLLAMA_BASE, denseCosineSimilarity, fetchEmbedding, buildLocalDenseVector, upsertLocalMemoryVectorSync, scoreDenseBatchForIds } from "./vector-memory.mjs";
import { nativeSparseTrigramTopK } from "../../Ultrons.Execution/engines/native-fast/index.mjs";

export const HINDSIGHT_NETWORKS = Object.freeze(["world", "experience", "entity_summary", "belief"]);
const VERIFICATION_STATES = new Set(["unverified", "observed", "verified", "rejected", "superseded"]);
const LIFECYCLE_STAGES = new Set(["candidate", "verified", "consolidated"]);
const PREDICATE_RE = /^[a-z][a-z0-9_:.\-/]{0,63}$/i;
const UNTRUSTED_OUTPUT_SOURCE_RE = /^(model|llm|web|external|unverified|draft|hallucination|scraper|agent:|subagent)/i;
const STATE_PRIORITY = { verified: 3, observed: 2, unverified: 1, superseded: 0, rejected: -1 };

export const MEMORY_SCOPE_POLICIES = Object.freeze({
  global: {
    id: "global",
    allowedTiers: null,
    allowedStates: null,
    allowOwnerProfile: true
  },
  unified_memory_gateway: {
    id: "unified_memory_gateway",
    allowedTiers: null,
    allowedStates: null,
    allowOwnerProfile: true
  },
  global_task_context: {
    id: "global_task_context",
    allowedTiers: ["episodic", "procedural", "semantic", "failure"],
    allowedStates: ["verified", "observed", "unverified"],
    allowOwnerProfile: true
  },
  web_history_and_page_evidence: {
    id: "web_history_and_page_evidence",
    allowedTiers: ["semantic", "episodic", "failure", "procedural"],
    allowedStates: ["verified", "observed", "unverified"],
    allowOwnerProfile: false
  },
  desktop_ui_workflow_memory: {
    id: "desktop_ui_workflow_memory",
    allowedTiers: ["procedural", "episodic", "failure", "semantic"],
    allowedStates: ["verified", "observed", "unverified"],
    allowOwnerProfile: false
  },
  workspace_project_knowledge: {
    id: "workspace_project_knowledge",
    allowedTiers: ["semantic", "procedural", "failure", "episodic"],
    allowedStates: ["verified", "observed", "unverified"],
    allowOwnerProfile: false
  },
  host_configuration_diagnostics: {
    id: "host_configuration_diagnostics",
    allowedTiers: ["semantic", "failure", "procedural", "episodic"],
    allowedStates: ["verified", "observed"],
    allowOwnerProfile: false
  },
  approved_knowledge_base: {
    id: "approved_knowledge_base",
    allowedTiers: ["semantic", "procedural", "episodic", "failure"],
    allowedStates: ["verified", "observed"],
    allowOwnerProfile: false
  },
  approved_personal_memory: {
    id: "approved_personal_memory",
    allowedTiers: ["personal", "episodic", "procedural", "semantic", "failure"],
    allowedStates: ["verified", "observed"],
    allowOwnerProfile: true
  },
  visual_context: {
    id: "visual_context",
    allowedTiers: ["semantic", "episodic", "failure"],
    allowedStates: ["verified", "observed", "unverified"],
    allowOwnerProfile: false
  },
  execution_evidence_only: {
    id: "execution_evidence_only",
    allowedTiers: ["episodic", "failure", "procedural", "semantic"],
    allowedStates: ["verified", "observed"],
    allowOwnerProfile: false
  },
  agent_ultron: {
    id: "agent_ultron",
    allowedTiers: ["episodic", "semantic", "procedural", "failure", "personal"],
    allowedStates: ["verified", "observed"],
    allowOwnerProfile: true
  },
  agent_jarvis: {
    id: "agent_jarvis",
    allowedTiers: ["episodic", "procedural", "failure", "semantic"],
    allowedStates: ["verified", "observed"],
    allowOwnerProfile: false
  },
  agent_maya: {
    id: "agent_maya",
    allowedTiers: ["semantic", "episodic", "procedural", "failure"],
    allowedStates: ["verified", "observed", "unverified"],
    allowOwnerProfile: false
  },
  agent_prerona: {
    id: "agent_prerona",
    allowedTiers: ["personal", "episodic", "semantic"],
    allowedStates: ["verified", "observed"],
    allowOwnerProfile: true
  },
  agent_friday: {
    id: "agent_friday",
    allowedTiers: ["procedural", "semantic", "failure", "episodic"],
    allowedStates: ["verified", "observed"],
    allowOwnerProfile: false
  }
});

export function resolveMemoryScopePolicy(memoryScope = "", options = {}) {
  const raw = String(memoryScope || "").trim();
  const key = raw.toLowerCase();
  if (!key || key === "global" || key === "unified_memory_gateway") {
    return {
      ...(MEMORY_SCOPE_POLICIES[key || "global"]),
      strictScope: options.strictScope === true
    };
  }
  if (Object.hasOwn(MEMORY_SCOPE_POLICIES, key)) {
    return {
      ...MEMORY_SCOPE_POLICIES[key],
      strictScope: options.strictScope === true
    };
  }
  return {
    id: raw.slice(0, 120),
    allowedTiers: null,
    allowedStates: options.requireVerified ? ["verified", "observed"] : null,
    allowOwnerProfile: false,
    strictScope: options.strictScope === true
  };
}

let schemaDb = null;

function ensureColumns(db, tableName, columns) {
  const existing = new Set(db.prepare(`PRAGMA table_info(${tableName})`).all().map(c => c.name));
  for (const [col, ddl] of columns) {
    if (!existing.has(col)) {
      db.exec(`ALTER TABLE ${tableName} ADD COLUMN ${col} ${ddl}`);
    }
  }
}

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
    CREATE TABLE IF NOT EXISTS entity_summaries (
      entity_key TEXT PRIMARY KEY,
      display_name TEXT NOT NULL,
      summary TEXT NOT NULL,
      fact_count INTEGER NOT NULL DEFAULT 0,
      confidence REAL NOT NULL DEFAULT 0.7,
      last_reflected_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS memory_events (
      id TEXT PRIMARY KEY,
      event_type TEXT NOT NULL,
      memory_id TEXT DEFAULT NULL,
      entity_key TEXT NOT NULL DEFAULT '',
      detail_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS memory_versions (
      id TEXT PRIMARY KEY,
      memory_id TEXT NOT NULL,
      previous_state TEXT NOT NULL DEFAULT '',
      next_state TEXT NOT NULL,
      confidence REAL NOT NULL,
      reason TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS memory_feedback (
      id TEXT PRIMARY KEY,
      memory_id TEXT NOT NULL,
      signal TEXT NOT NULL,
      note TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_memory_triples_subject ON memory_triples(subject, predicate);
    CREATE INDEX IF NOT EXISTS idx_memory_triples_object ON memory_triples(object, predicate);
    CREATE INDEX IF NOT EXISTS idx_memory_triples_source ON memory_triples(source_memory_id);
    CREATE INDEX IF NOT EXISTS idx_memory_events_type ON memory_events(event_type, created_at);
    CREATE INDEX IF NOT EXISTS idx_memory_versions_mem ON memory_versions(memory_id, created_at);
  `);

  ensureColumns(db, "memory_metadata", [
    ["network", "TEXT NOT NULL DEFAULT 'world'"],
    ["entity_key", "TEXT NOT NULL DEFAULT ''"],
    ["lifecycle_stage", "TEXT NOT NULL DEFAULT 'candidate'"],
    ["valid_at", "TEXT NOT NULL DEFAULT ''"],
    ["invalid_at", "TEXT NOT NULL DEFAULT ''"],
    ["valid_until", "TEXT NOT NULL DEFAULT ''"],
    ["access_scope", "TEXT NOT NULL DEFAULT 'global'"],
    ["superseded_by", "TEXT NOT NULL DEFAULT ''"]
  ]);
  ensureColumns(db, "memory_triples", [
    ["valid_at", "TEXT NOT NULL DEFAULT ''"],
    ["invalid_at", "TEXT NOT NULL DEFAULT ''"],
    ["superseded_by", "TEXT NOT NULL DEFAULT ''"]
  ]);
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_memory_metadata_network ON memory_metadata(network, verification_state);
    CREATE INDEX IF NOT EXISTS idx_memory_metadata_entity ON memory_metadata(entity_key);
    CREATE INDEX IF NOT EXISTS idx_memory_metadata_scope_state_validity
      ON memory_metadata(access_scope, verification_state, valid_until);
    CREATE INDEX IF NOT EXISTS idx_memories_tier_updated_id
      ON memories(tier, updated_at DESC, id);
  `);
  schemaDb = db;
  return db;
}

export function normalizeEntityKey(value) {
  return String(value || "").trim().toLowerCase().replace(/\s+/g, " ").slice(0, 160);
}

export function inferMemoryNetwork({ category = "", tier = "", text = "", metadata = {} } = {}) {
  const explicit = String(metadata?.network || "").trim().toLowerCase();
  if (HINDSIGHT_NETWORKS.includes(explicit)) return explicit;
  const resolvedTier = normalizeTier(tier || category);
  if (resolvedTier === "episodic" || resolvedTier === "failure") return "experience";
  if (resolvedTier === "personal") return "belief";
  if (/\b(prefer|prefers|always|usually|believe|opinion|পছন্দ)\b/i.test(String(text || ""))) return "belief";
  return "world";
}

function hasVerificationEvidence(context = {}, metadata = {}) {
  const prov = metadata?.provenance && typeof metadata.provenance === "object" ? metadata.provenance : {};
  if (context.verified === true || prov.verified === true || prov.testRun === true || prov.toolVerified === true) {
    return true;
  }
  if (String(context.verifiedFix || "").trim()) return true;
  if (String(prov.verifier || prov.evidenceHash || prov.evidence || prov.command || "").trim()) return true;
  return Boolean(metadata.evidence && (typeof metadata.evidence === "string" ? metadata.evidence.trim() : Object.keys(metadata.evidence).length));
}

function logMemoryEvent(db, eventType, { memoryId = null, entityKey = "", detail = {} } = {}) {
  db.prepare(`
    INSERT INTO memory_events (id, event_type, memory_id, entity_key, detail_json, created_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(randomUUID(), String(eventType), memoryId ? String(memoryId) : null, normalizeEntityKey(entityKey), JSON.stringify(detail || {}), new Date().toISOString());
}

function logMemoryVersion(db, memoryId, { previousState = "", nextState, confidence = 0.5, reason = "" }) {
  db.prepare(`
    INSERT INTO memory_versions (id, memory_id, previous_state, next_state, confidence, reason, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(randomUUID(), String(memoryId), String(previousState || ""), String(nextState || "unverified"), Number(confidence), String(reason || "").slice(0, 300), new Date().toISOString());
}

function normalizeMetadata(metadata = {}, context = {}) {
  const confidence = Number(metadata.confidence ?? 0.5);
  if (!Number.isFinite(confidence) || confidence < 0 || confidence > 1) {
    throw new Error("Memory confidence must be a number between 0 and 1.");
  }
  let verificationState = String(metadata.verificationState || "unverified").toLowerCase();
  if (!VERIFICATION_STATES.has(verificationState)) {
    throw new Error(`Unsupported memory verification state: ${verificationState}`);
  }
  const provenance = metadata.provenance && typeof metadata.provenance === "object" && !Array.isArray(metadata.provenance)
    ? { ...metadata.provenance } : {};
  const source = String(context.source ?? metadata.source ?? "owner").trim();

  // Evidence-based promotion rule: unverified output never becomes verified permanent memory.
  if (context.verified === false || provenance.verified === false) {
    if (verificationState === "verified") {
      provenance.downgradedFrom = "verified";
      provenance.downgradeReason = "unverified_output_blocked";
      verificationState = "unverified";
    }
  } else if (verificationState === "verified") {
    const hasEvidence = hasVerificationEvidence(context, { ...metadata, provenance });
    if (!hasEvidence && (UNTRUSTED_OUTPUT_SOURCE_RE.test(source) || metadata.requireEvidence === true)) {
      provenance.downgradedFrom = "verified";
      provenance.downgradeReason = "missing_verification_evidence";
      verificationState = UNTRUSTED_OUTPUT_SOURCE_RE.test(source) ? "unverified" : "observed";
    }
  }

  const network = inferMemoryNetwork({ ...context, metadata });
  const rawStage = String(metadata.lifecycleStage || (verificationState === "verified" ? "verified" : "candidate")).toLowerCase();
  let lifecycleStage = LIFECYCLE_STAGES.has(rawStage) ? rawStage : "candidate";
  if (verificationState !== "verified" && lifecycleStage !== "candidate") {
    lifecycleStage = "candidate";
  }
  const now = new Date().toISOString();
  return {
    confidence,
    verificationState,
    network,
    lifecycleStage,
    entityKey: normalizeEntityKey(metadata.entityKey || context.entityKey || ""),
    validAt: String(metadata.validAt || now).slice(0, 64),
    invalidAt: String(metadata.invalidAt || "").slice(0, 64),
    validUntil: String(metadata.validUntil || "").slice(0, 64),
    accessScope: String(metadata.accessScope || context.accessScope || "global").slice(0, 120),
    supersededBy: String(metadata.supersededBy || "").slice(0, 120),
    sourceRef: String(metadata.sourceRef || "").slice(0, 1000),
    provenance
  };
}

function saveMetadata(memoryId, metadata) {
  const db = ensureGatewaySchema();
  db.prepare(`
    INSERT INTO memory_metadata (
      memory_id, confidence, verification_state, source_ref, provenance_json, updated_at,
      network, entity_key, lifecycle_stage, valid_at, invalid_at, valid_until, access_scope, superseded_by
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(memory_id) DO UPDATE SET
      confidence=excluded.confidence,
      verification_state=excluded.verification_state,
      source_ref=excluded.source_ref,
      provenance_json=excluded.provenance_json,
      updated_at=excluded.updated_at,
      network=excluded.network,
      entity_key=excluded.entity_key,
      lifecycle_stage=excluded.lifecycle_stage,
      valid_at=excluded.valid_at,
      invalid_at=excluded.invalid_at,
      valid_until=excluded.valid_until,
      access_scope=excluded.access_scope,
      superseded_by=excluded.superseded_by
  `).run(
    memoryId,
    metadata.confidence,
    metadata.verificationState,
    metadata.sourceRef,
    JSON.stringify(metadata.provenance),
    new Date().toISOString(),
    metadata.network,
    metadata.entityKey,
    metadata.lifecycleStage,
    metadata.validAt,
    metadata.invalidAt,
    metadata.validUntil,
    metadata.accessScope,
    metadata.supersededBy
  );
}

export function extractDeterministicTriples(text, { entityKey = "", rootCause = "", verifiedFix = "" } = {}) {
  const raw = String(text || "").trim();
  if (!raw && !rootCause && !verifiedFix) return [];
  const triples = [];
  const patterns = [
    [/^([A-Z][\w.-]{1,40})\s+(uses|prefers|requires|runs_on|runs on|targets|stores|implements|hosts|supports)\s+([^.,;\n]{2,100})/i, (m) => [m[1], m[2].replace(/\s+/g, "_"), m[3]]],
    [/^([A-Z][\w.-]{1,40})\s+(?:is|are)\s+(?:a|an|the)?\s*([^.,;\n]{2,100})/i, (m) => [m[1], "is_a", m[2]]],
    [/\b(owner|user)\s+(prefers|uses|wants|works_on|lives_in|speaks)\s+([^.,;\n]{2,100})/i, (m) => [entityKey || m[1], m[2], m[3]]],
    [/^Mission\s+['"]([^'"]{3,100})['"]\s+completed/i, (m) => [entityKey || "ultron", "completed_mission", m[1]]]
  ];
  for (const [re, mapper] of patterns) {
    const match = raw.match(re);
    if (!match) continue;
    const [s, p, o] = mapper(match);
    const pred = String(p || "").trim().toLowerCase().replace(/[^a-z0-9_:.\-/]/g, "_");
    if (s && o && PREDICATE_RE.test(pred)) {
      triples.push({ subject: s.trim(), predicate: pred, object: o.trim() });
    }
  }
  const subj = String(entityKey || "").trim();
  if (subj && verifiedFix) triples.push({ subject: subj, predicate: "verified_fix", object: String(verifiedFix).trim().slice(0, 200) });
  if (subj && rootCause) triples.push({ subject: subj, predicate: "root_cause", object: String(rootCause).trim().slice(0, 200) });
  return triples;
}

function supersedeMemoryRecord(db, oldMemoryId, newMemoryId, reason) {
  const prev = readMemoryMetadata(oldMemoryId);
  if (prev.verificationState === "superseded" || prev.verificationState === "rejected") return false;
  const now = new Date().toISOString();
  db.prepare(`
    UPDATE memory_metadata
    SET verification_state = 'superseded', invalid_at = ?, superseded_by = ?, updated_at = ?
    WHERE memory_id = ?
  `).run(now, String(newMemoryId), now, String(oldMemoryId));
  db.prepare(`
    UPDATE memory_triples
    SET verification_state = 'superseded', invalid_at = ?, superseded_by = ?, updated_at = ?
    WHERE source_memory_id = ? AND invalid_at = '' AND verification_state NOT IN ('rejected', 'superseded')
  `).run(now, String(newMemoryId), now, String(oldMemoryId));
  logMemoryVersion(db, oldMemoryId, {
    previousState: prev.verificationState,
    nextState: "superseded",
    confidence: prev.confidence,
    reason: reason || `Superseded by ${newMemoryId}`
  });
  logMemoryEvent(db, "supersede", {
    memoryId: oldMemoryId,
    entityKey: prev.entityKey,
    detail: { supersededBy: newMemoryId, reason }
  });
  return true;
}

function resolveContradictionsForSubjectPredicate(db, subject, predicate, winningTriple) {
  const active = db.prepare(`
    SELECT * FROM memory_triples
    WHERE lower(subject) = lower(?) AND lower(predicate) = lower(?)
      AND invalid_at = '' AND verification_state NOT IN ('rejected', 'superseded')
  `).all(subject, predicate);

  const now = new Date().toISOString();
  let supersededCount = 0;
  const winPri = STATE_PRIORITY[winningTriple.verification_state] ?? 1;

  for (const row of active) {
    if (row.id === winningTriple.id || row.object.toLowerCase() === winningTriple.object.toLowerCase()) continue;
    const rowPri = STATE_PRIORITY[row.verification_state] ?? 1;
    const shouldReplace = winPri > rowPri || (winPri === rowPri && winningTriple.confidence >= row.confidence);
    if (!shouldReplace) continue;

    db.prepare(`
      UPDATE memory_triples
      SET verification_state = 'superseded', invalid_at = ?, superseded_by = ?, updated_at = ?
      WHERE id = ?
    `).run(now, winningTriple.source_memory_id || winningTriple.id, now, row.id);
    supersededCount++;

    if (row.source_memory_id && row.source_memory_id !== winningTriple.source_memory_id) {
      supersedeMemoryRecord(
        db,
        row.source_memory_id,
        winningTriple.source_memory_id || winningTriple.id,
        `Contradictory fact for ${subject} ${predicate}: '${row.object}' replaced by '${winningTriple.object}'`
      );
    }
  }
  return supersededCount;
}

export async function retainMemory(input = {}) {
  const db = ensureGatewaySchema();
  const text = String(input.text || "").trim();

  const metadata = normalizeMetadata(input.metadata || {}, input);
  const resolvedTier = normalizeTier(input.tier || input.category || "semantic");
  if (metadata.provenance?.downgradeReason) {
    logMemoryEvent(db, "promotion_blocked_unverified", {
      entityKey: metadata.entityKey,
      detail: { source: input.source || "owner", reason: metadata.provenance.downgradeReason }
    });
  }

  // Deduplicate within the data scope: persona-authored owner memories share "global" and deduplicate across personas, while purpose-specific scopes stay separate.
  if (input.deduplicate !== false && text) {
    const existing = db.prepare(`
      SELECT m.id, mm.verification_state, mm.confidence
      FROM memories m
      LEFT JOIN memory_metadata mm ON mm.memory_id = m.id
      WHERE m.tier = ? AND lower(trim(m.text)) = lower(?)
        AND COALESCE(mm.access_scope, 'global') = ?
        AND COALESCE(mm.verification_state, 'unverified') NOT IN ('rejected', 'superseded')
      LIMIT 1
    `).get(resolvedTier, text, metadata.accessScope || "global");

    if (existing) {
      const nextConf = Math.max(Number(existing.confidence ?? 0.5), metadata.confidence);
      const nextState = (STATE_PRIORITY[metadata.verificationState] ?? 1) >= (STATE_PRIORITY[existing.verification_state] ?? 1)
        ? metadata.verificationState : (existing.verification_state || "unverified");
      saveMetadata(existing.id, { ...metadata, confidence: nextConf, verificationState: nextState });
      logMemoryEvent(db, "deduplicate", { memoryId: existing.id, entityKey: metadata.entityKey, detail: { nextState, nextConf } });
      return { id: existing.id, tier: resolvedTier, category: input.category || resolvedTier, text, deduplicated: true, metadata: readMemoryMetadata(existing.id) };
    }
  }

  const record = await addMemoryRecord({ ...input, syncJson: input.syncJson === true });
  saveMetadata(record.id, metadata);
  try { upsertLocalMemoryVectorSync(record.id, [text, input.rootCause, input.verifiedFix].filter(Boolean).join(" | ")); } catch {}
  logMemoryVersion(db, record.id, { nextState: metadata.verificationState, confidence: metadata.confidence, reason: `retained:${metadata.network}` });
  logMemoryEvent(db, "retain", { memoryId: record.id, entityKey: metadata.entityKey, detail: { network: metadata.network, tier: record.tier } });

  if (input.supersedesId) {
    supersedeMemoryRecord(db, input.supersedesId, record.id, "Explicitly superseded on retain");
  }

  const shouldExtract = input.extractTriples !== false;
  const triples = Array.isArray(input.triples)
    ? input.triples
    : (shouldExtract ? extractDeterministicTriples(text, { entityKey: metadata.entityKey, rootCause: input.rootCause || "", verifiedFix: input.verifiedFix || "" }) : []);

  const storedTriples = [];
  for (const t of triples) {
    if (!t?.subject || !t?.predicate || !t?.object) continue;
    const saved = upsertMemoryTriple({
      subject: t.subject,
      predicate: t.predicate,
      object: t.object,
      confidence: t.confidence ?? metadata.confidence,
      verificationState: metadata.verificationState === "unverified" ? "unverified" : (t.verificationState ?? metadata.verificationState),
      sourceMemoryId: record.id,
      sourceRef: metadata.sourceRef || input.source || "retain",
      validAt: metadata.validAt
    });
    storedTriples.push(saved);
    if (input.autoReflect !== false) {
      const spActive = db.prepare(`
        SELECT * FROM memory_triples
        WHERE lower(subject) = lower(?) AND lower(predicate) = lower(?)
          AND invalid_at = '' AND verification_state NOT IN ('rejected', 'superseded')
        ORDER BY CASE verification_state WHEN 'verified' THEN 0 WHEN 'observed' THEN 1 ELSE 2 END,
                 confidence DESC, updated_at DESC
      `).all(saved.subject, saved.predicate);
      const winner = spActive[0] || saved;
      resolveContradictionsForSubjectPredicate(db, winner.subject, winner.predicate, winner);
    }
  }

  return { ...record, triples: storedTriples, metadata: readMemoryMetadata(record.id) };
}

export async function writeMemory(input = {}) {
  return retainMemory({
    extractTriples: false,
    deduplicate: false,
    autoReflect: false,
    ...input
  });
}

export function readMemoryMetadata(memoryId) {
  const db = ensureGatewaySchema();
  const row = db.prepare("SELECT * FROM memory_metadata WHERE memory_id = ?").get(String(memoryId));
  if (!row) {
    return {
      confidence: 0.5,
      verificationState: "unverified",
      network: "world",
      lifecycleStage: "candidate",
      entityKey: "",
      validAt: "",
      invalidAt: "",
      validUntil: "",
      accessScope: "global",
      supersededBy: "",
      sourceRef: "",
      provenance: {}
    };
  }
  let provenance = {};
  try { provenance = JSON.parse(row.provenance_json || "{}"); } catch {}
  return {
    confidence: Number(row.confidence),
    verificationState: row.verification_state,
    network: row.network || "world",
    lifecycleStage: row.lifecycle_stage || "candidate",
    entityKey: row.entity_key || "",
    validAt: row.valid_at || "",
    invalidAt: row.invalid_at || "",
    validUntil: row.valid_until || "",
    accessScope: row.access_scope || "global",
    supersededBy: row.superseded_by || "",
    sourceRef: row.source_ref || "",
    provenance
  };
}

function getAllActiveMemoryRows(db, { tier = null, network = null, includeSuperseded = false, scopePolicy = null, limit = 400 } = {}) {
  const clauses = [];
  const params = [];
  if (tier) {
    clauses.push("m.tier = ?");
    params.push(normalizeTier(tier));
  }
  if (network && HINDSIGHT_NETWORKS.includes(String(network).toLowerCase())) {
    clauses.push("COALESCE(mm.network, 'world') = ?");
    params.push(String(network).toLowerCase());
  }
  if (scopePolicy && scopePolicy.id && (scopePolicy.strictScope || !["global", "unified_memory_gateway"].includes(scopePolicy.id))) {
    clauses.push(scopePolicy.strictScope ? "COALESCE(mm.access_scope, 'global') = ?" : "COALESCE(mm.access_scope, 'global') IN ('global', ?)");
    params.push(scopePolicy.id);
    if (Array.isArray(scopePolicy.allowedStates) && scopePolicy.allowedStates.length) {
      clauses.push(`COALESCE(mm.verification_state, 'unverified') IN (${scopePolicy.allowedStates.map(() => "?").join(",")})`);
      params.push(...scopePolicy.allowedStates);
    }
  }
  if (!includeSuperseded) {
    const now = new Date().toISOString();
    clauses.push("COALESCE(mm.verification_state, 'unverified') NOT IN ('rejected', 'superseded')");
    clauses.push("COALESCE(mm.invalid_at, '') = ''");
    clauses.push("(COALESCE(mm.valid_until, '') = '' OR mm.valid_until >= ?)");
    params.push(now);
  }
  const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
  params.push(limit);
  return db.prepare(`
    SELECT m.*, mm.confidence AS mm_confidence, mm.verification_state AS mm_state,
           mm.network AS mm_network, mm.entity_key AS mm_entity_key, mm.lifecycle_stage AS mm_stage,
           mm.valid_at AS mm_valid_at, mm.invalid_at AS mm_invalid_at, mm.valid_until AS mm_valid_until,
           mm.access_scope AS mm_scope, mm.superseded_by AS mm_superseded_by,
           mm.source_ref AS mm_source_ref, mm.provenance_json AS mm_provenance_json
    FROM memories m
    LEFT JOIN memory_metadata mm ON mm.memory_id = m.id
    ${where}
    ORDER BY m.updated_at DESC
    LIMIT ?
  `).all(...params);
}

function rowWithMetadata(r) {
  let tags = [];
  if (Array.isArray(r.tags)) {
    tags = r.tags;
  } else if (typeof r.tags === "string" && r.tags.trim()) {
    if (r.tags.trim().startsWith("[")) {
      try { tags = JSON.parse(r.tags); } catch {}
    }
    if (!tags.length) {
      tags = r.tags.split(",").map(t => t.trim()).filter(Boolean);
    }
  }
  let provenance = {};
  try { provenance = JSON.parse(r.mm_provenance_json || "{}"); } catch {}
  return {
    id: r.id,
    tier: r.tier,
    category: r.category,
    text: r.text,
    rootCause: r.root_cause,
    verifiedFix: r.verified_fix,
    tags,
    source: r.source,
    outcome: r.outcome,
    externalKey: r.external_key,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    metadata: {
      confidence: Number(r.mm_confidence ?? 0.5),
      verificationState: r.mm_state || "unverified",
      network: r.mm_network || "world",
      lifecycleStage: r.mm_stage || "candidate",
      entityKey: r.mm_entity_key || "",
      validAt: r.mm_valid_at || r.updated_at,
      invalidAt: r.mm_invalid_at || "",
      validUntil: r.mm_valid_until || "",
      accessScope: r.mm_scope || "global",
      supersededBy: r.mm_superseded_by || "",
      sourceRef: r.mm_source_ref || "",
      provenance
    }
  };
}

function itemMatchesScopePolicy(item, scopePolicy) {
  if (!scopePolicy || (scopePolicy.id === "global" && !scopePolicy.strictScope) || (scopePolicy.id === "unified_memory_gateway" && !scopePolicy.strictScope)) {
    return true;
  }
  const itemScope = String(item?.metadata?.accessScope || "global");
  if (scopePolicy.strictScope) {
    if (itemScope !== scopePolicy.id) return false;
  } else if (itemScope !== "global" && itemScope !== scopePolicy.id) {
    return false;
  }
  if (Array.isArray(scopePolicy.allowedStates) && !scopePolicy.allowedStates.includes(item.metadata.verificationState)) {
    return false;
  }
  if (Array.isArray(scopePolicy.allowedTiers) && !scopePolicy.allowedTiers.includes(item.tier)) {
    return false;
  }
  return true;
}

function getMemoryRowsByIds(db, ids, { tier = null, network = null, includeSuperseded = false, scopePolicy = null } = {}) {
  const uniqueIds = [...new Set((ids || []).map(id => String(id || "").trim()).filter(Boolean))].slice(0, 3000);
  if (!uniqueIds.length) return [];
  const rows = db.prepare(`
    SELECT m.*, mm.confidence AS mm_confidence, mm.verification_state AS mm_state,
           mm.network AS mm_network, mm.entity_key AS mm_entity_key, mm.lifecycle_stage AS mm_stage,
           mm.valid_at AS mm_valid_at, mm.invalid_at AS mm_invalid_at, mm.valid_until AS mm_valid_until,
           mm.access_scope AS mm_scope, mm.superseded_by AS mm_superseded_by,
           mm.source_ref AS mm_source_ref, mm.provenance_json AS mm_provenance_json
    FROM memories m
    LEFT JOIN memory_metadata mm ON mm.memory_id = m.id
    WHERE m.id IN (${uniqueIds.map(() => "?").join(",")})
  `).all(...uniqueIds);
  const now = new Date().toISOString();
  return rows.map(rowWithMetadata).filter(item => {
    if (tier && item.tier !== normalizeTier(tier)) return false;
    if (network && item.metadata.network !== String(network).toLowerCase()) return false;
    if (!includeSuperseded && (
      ["rejected", "superseded"].includes(item.metadata.verificationState) ||
      item.metadata.invalidAt ||
      (item.metadata.validUntil && item.metadata.validUntil < now)
    )) return false;
    return itemMatchesScopePolicy(item, scopePolicy);
  });
}

function collectGraphHopBoosts(db, query, seedItems = [], { maxHops = 2, allowedMemoryIds = null, allowedStates = null } = {}) {
  const queryTerms = String(query || "").toLowerCase().split(/[^\p{L}\p{M}\p{N}_-]+/u).filter(t => t.length >= 2);
  const triples = db.prepare(`
    SELECT * FROM memory_triples
    WHERE invalid_at = '' AND verification_state NOT IN ('rejected', 'superseded')
    ORDER BY confidence DESC, updated_at DESC
    LIMIT 400
  `).all().filter((t) => {
    if (Array.isArray(allowedStates) && !allowedStates.includes(t.verification_state)) return false;
    if (allowedMemoryIds && t.source_memory_id && !allowedMemoryIds.has(t.source_memory_id)) return false;
    return true;
  });

  const seedMemoryIds = new Set(seedItems.map(x => x.id));
  const activeEntities = new Set();
  for (const t of triples) {
    const sLow = t.subject.toLowerCase();
    const oLow = t.object.toLowerCase();
    if (queryTerms.some(q => sLow.includes(q) || oLow.includes(q)) || (t.source_memory_id && seedMemoryIds.has(t.source_memory_id))) {
      activeEntities.add(sLow);
      activeEntities.add(oLow);
    }
  }

  const memGraphScore = new Map();
  const matchedTriples = new Map();
  for (let hop = 0; hop < maxHops; hop++) {
    const hopWeight = 1 / (hop + 1);
    const nextEntities = new Set();
    for (const t of triples) {
      const sLow = t.subject.toLowerCase();
      const oLow = t.object.toLowerCase();
      if (!activeEntities.has(sLow) && !activeEntities.has(oLow)) continue;
      matchedTriples.set(t.id, t);
      nextEntities.add(sLow);
      nextEntities.add(oLow);
      if (t.source_memory_id) {
        const prev = memGraphScore.get(t.source_memory_id) || 0;
        memGraphScore.set(t.source_memory_id, prev + hopWeight * (Number(t.confidence) || 0.5));
      }
    }
    for (const e of nextEntities) activeEntities.add(e);
  }
  return { memGraphScore, matchedTriples: [...matchedTriples.values()], activeEntities };
}

function runTemprFusion(db, cleanQuery, candidates, candidateById, { tier = null, safeLimit = 10, halfLifeDays = 30, denseQVec = null, denseScores = null, denseByMem = null, scopePolicy = null } = {}) {
  const ftsRes = searchMemoryFTS(cleanQuery, { tier, limit: Math.max(safeLimit * 3, 25), semanticFallback: false });
  const lexicalRanks = new Map();
  let lexRank = 1;
  for (const item of ftsRes.items) {
    if (candidateById.has(item.id)) lexicalRanks.set(item.id, lexRank++);
  }

  const semScored = [];
  const needSparse = [];
  for (const c of candidates) {
    let sim = denseScores?.get(c.id) ?? 0;
    if (!sim) {
      const denseVec = denseByMem?.get(c.id);
      if (denseQVec && denseVec) {
        sim = denseCosineSimilarity(denseQVec, denseVec);
      } else {
        needSparse.push(c);
        continue;
      }
    }
    if (sim >= 0.1) semScored.push({ id: c.id, sim });
  }
  if (needSparse.length) {
    const docs = needSparse.map(c => [c.text, c.category, c.rootCause, c.verifiedFix, c.metadata.entityKey, (c.tags || []).join(" ")].filter(Boolean).join(" "));
    for (const hit of (nativeSparseTrigramTopK(cleanQuery, docs, 0.1, needSparse.length) || [])) {
      const cand = needSparse[hit.index];
      if (cand) semScored.push({ id: cand.id, sim: hit.score });
    }
  }
  semScored.sort((a, b) => b.sim - a.sim);
  const semanticRanks = new Map(semScored.map((s, idx) => [s.id, idx + 1]));

  const seedForGraph = [...lexicalRanks.keys(), ...semScored.slice(0, 5).map(s => s.id)].map(id => candidateById.get(id)).filter(Boolean);
  const isScoped = scopePolicy && scopePolicy.id !== "global" && scopePolicy.id !== "unified_memory_gateway";
  const { memGraphScore, matchedTriples, activeEntities } = collectGraphHopBoosts(db, cleanQuery, seedForGraph, {
    maxHops: 2,
    allowedMemoryIds: isScoped || scopePolicy?.strictScope ? new Set(candidateById.keys()) : null,
    allowedStates: scopePolicy?.allowedStates || null
  });
  const graphRanks = new Map([...memGraphScore.entries()].sort((a, b) => b[1] - a[1]).map(([id], idx) => [id, idx + 1]));

  const nowMs = Date.now();
  const temporalRanks = new Map(
    candidates.map(c => {
      const ts = Date.parse(c.metadata.validAt || c.updatedAt || c.createdAt || "") || nowMs;
      return { id: c.id, recency: Math.exp(-Math.max(0, (nowMs - ts) / 86400000) / halfLifeDays) };
    }).sort((a, b) => b.recency - a.recency).map((t, idx) => [t.id, idx + 1])
  );

  const k = 60;
  const relevantIds = new Set([...lexicalRanks.keys(), ...semanticRanks.keys(), ...graphRanks.keys()]);
  const fused = [];
  for (const id of relevantIds) {
    const item = candidateById.get(id);
    if (!item) continue;
    const rLex = lexicalRanks.get(id);
    const rSem = semanticRanks.get(id);
    const rGraph = graphRanks.get(id);
    const rTime = temporalRanks.get(id);
    const stateBoost = item.metadata.verificationState === "verified" ? 1.15 : item.metadata.verificationState === "observed" ? 1.05 : 1.0;
    const confBoost = 0.8 + 0.4 * Number(item.metadata.confidence ?? 0.5);
    const temprScore = +(((rLex ? 1.35 / (k + rLex) : 0) + (rSem ? 1.15 / (k + rSem) : 0) + (rGraph ? 1.0 / (k + rGraph) : 0) + (rTime ? 0.35 / (k + rTime) : 0)) * stateBoost * confBoost).toFixed(6);
    fused.push({
      ...item,
      score: temprScore,
      metadata: {
        ...item.metadata,
        temprScore,
        signals: { lexicalRank: rLex || null, semanticRank: rSem || null, graphRank: rGraph || null, temporalRank: rTime || null }
      }
    });
  }
  fused.sort((a, b) => b.score - a.score);

  const candidateEntities = new Set(candidates.map(c => normalizeEntityKey(c.metadata?.entityKey)).filter(Boolean));
  const entitySummaries = db.prepare("SELECT * FROM entity_summaries ORDER BY confidence DESC, updated_at DESC LIMIT 50").all()
    .filter((es) => {
      const matchesQuery = activeEntities.has(es.entity_key) || cleanQuery.toLowerCase().includes(es.entity_key);
      if (!matchesQuery) return false;
      if (isScoped || scopePolicy?.strictScope) {
        return candidateEntities.has(es.entity_key) || activeEntities.has(es.entity_key);
      }
      return true;
    });

  return { items: fused.slice(0, safeLimit), relationships: matchedTriples.slice(0, 50), entitySummaries: entitySummaries.slice(0, 10) };
}

function recentRecallSnapshot(db, candidates, safeLimit, t0, scopePolicy = null) {
  const items = candidates.slice(0, safeLimit);
  const ids = items.map(i => i.id);
  const relationships = ids.length
    ? db.prepare(`SELECT * FROM memory_triples WHERE source_memory_id IN (${ids.map(() => "?").join(",")}) AND invalid_at = '' AND verification_state NOT IN ('rejected', 'superseded') ORDER BY confidence DESC LIMIT 50`)
        .all(...ids)
        .filter(t => !Array.isArray(scopePolicy?.allowedStates) || scopePolicy.allowedStates.includes(t.verification_state))
    : [];
  return { items, relationships, entitySummaries: [], durationMs: +(performance.now() - t0).toFixed(3), mode: "tempr_recent", memoryScope: scopePolicy?.id || "global" };
}

function buildQueryCandidateIds(db, cleanQuery, options, safeLimit, denseScores = null) {
  const tier = options.tier || null;
  const scopePolicy = resolveMemoryScopePolicy(options.memoryScope || options.accessScope || "", options);
  const recentRows = getAllActiveMemoryRows(db, {
    tier,
    network: options.network || null,
    includeSuperseded: options.includeSuperseded === true,
    scopePolicy,
    limit: Math.max(120, Math.min(400, safeLimit * 10))
  });
  const fts = searchMemoryFTS(cleanQuery, {
    tier,
    limit: Math.min(100, Math.max(40, safeLimit * 8)),
    semanticFallback: false
  });
  const ids = new Set(recentRows.map(row => row.id));
  for (const item of fts.items || []) ids.add(item.id);
  if (denseScores) {
    for (const id of denseScores.keys()) ids.add(id);
  }
  return [...ids];
}

export async function recallMemoryTEMPRAsync(query, options = {}) {
  const t0 = performance.now();
  const db = ensureGatewaySchema();
  const safeLimit = Math.max(1, Math.min(Number(options.limit) || 10, 100));
  const cleanQuery = String(query || "").trim();
  const scopePolicy = resolveMemoryScopePolicy(options.memoryScope || options.accessScope || "", options);
  if (!cleanQuery) {
    const recent = getAllActiveMemoryRows(db, {
      tier: options.tier || null,
      network: options.network || null,
      includeSuperseded: options.includeSuperseded === true,
      scopePolicy,
      limit: 400
    }).map(rowWithMetadata).filter(item => itemMatchesScopePolicy(item, scopePolicy));
    return recentRecallSnapshot(db, recent, safeLimit, t0, scopePolicy);
  }

  let denseQVec = null;
  let denseScores = null;
  if (options.useDenseEmbeddings !== false) {
    const activeEmbedModel = String(options.embedModel || DEFAULT_EMBED_MODEL || "").trim();
    let loadedModel = LOCAL_VECTOR_MODEL;
    if (Array.isArray(options.queryVector)) {
      denseQVec = options.queryVector;
      loadedModel = activeEmbedModel || LOCAL_VECTOR_MODEL;
    } else if (activeEmbedModel) {
      denseQVec = await fetchEmbedding(cleanQuery, {
        model: activeEmbedModel,
        ollamaBase: options.ollamaBase || DEFAULT_OLLAMA_BASE,
        timeoutMs: 2500
      });
      if (denseQVec) loadedModel = activeEmbedModel;
    }
    if (!denseQVec) {
      denseQVec = buildLocalDenseVector(cleanQuery);
      loadedModel = LOCAL_VECTOR_MODEL;
    }
    if (denseQVec) {
      denseScores = scoreDenseBatchForIds(db, loadedModel, denseQVec, null, {
        minScore: 0.1,
        maxOut: Math.max(200, Math.min(1000, safeLimit * 20))
      });
    }
  }

  // Query matches from FTS and vector search are unioned with recent memories.
  // This prevents the old fixed "latest 400" window from hiding older relevant memories.
  const candidateIds = buildQueryCandidateIds(db, cleanQuery, options, safeLimit, denseScores);
  const candidates = getMemoryRowsByIds(db, candidateIds, {
    tier: options.tier || null,
    network: options.network || null,
    includeSuperseded: options.includeSuperseded === true,
    scopePolicy
  });
  const candidateById = new Map(candidates.map(item => [item.id, item]));
  const filteredDenseScores = denseScores
    ? new Map([...denseScores].filter(([id]) => candidateById.has(id)))
    : null;

  const res = runTemprFusion(db, cleanQuery, candidates, candidateById, {
    tier: options.tier || null,
    safeLimit,
    halfLifeDays: Math.max(1, Number(options.halfLifeDays) || 30),
    denseQVec,
    denseScores: filteredDenseScores,
    scopePolicy
  });
  return {
    ...res,
    durationMs: +(performance.now() - t0).toFixed(3),
    mode: denseQVec ? "tempr_rrf+dense" : "tempr_rrf",
    memoryScope: scopePolicy.id,
    candidateCount: candidates.length
  };
}

export function searchMemory(query, options = {}) {
  const t0 = performance.now();
  const db = ensureGatewaySchema();
  const safeLimit = Math.max(1, Math.min(Number(options.limit) || 10, 100));
  const cleanQuery = String(query || "").trim();
  const scopePolicy = resolveMemoryScopePolicy(options.memoryScope || options.accessScope || "", options);
  if (!cleanQuery) {
    const recent = getAllActiveMemoryRows(db, {
      tier: options.tier || null,
      network: options.network || null,
      includeSuperseded: options.includeSuperseded === true,
      scopePolicy,
      limit: 400
    }).map(rowWithMetadata).filter(item => itemMatchesScopePolicy(item, scopePolicy));
    return recentRecallSnapshot(db, recent, safeLimit, t0, scopePolicy);
  }

  const candidateIds = buildQueryCandidateIds(db, cleanQuery, options, safeLimit);
  const candidates = getMemoryRowsByIds(db, candidateIds, {
    tier: options.tier || null,
    network: options.network || null,
    includeSuperseded: options.includeSuperseded === true,
    scopePolicy
  });
  const candidateById = new Map(candidates.map(item => [item.id, item]));
  const res = runTemprFusion(db, cleanQuery, candidates, candidateById, {
    tier: options.tier || null,
    safeLimit,
    halfLifeDays: Math.max(1, Number(options.halfLifeDays) || 30),
    scopePolicy
  });
  return {
    ...res,
    durationMs: +(performance.now() - t0).toFixed(3),
    mode: "tempr_rrf",
    memoryScope: scopePolicy.id,
    candidateCount: candidates.length
  };
}

export function listMemory(options = {}) {
  return listMemories(options).map(item => ({ ...item, metadata: readMemoryMetadata(item.id) }));
}

export async function removeMemory(memoryId, options = {}) {
  const db = ensureGatewaySchema();
  db.prepare("DELETE FROM memory_metadata WHERE memory_id = ?").run(String(memoryId));
  db.prepare("DELETE FROM memory_triples WHERE source_memory_id = ?").run(String(memoryId));
  logMemoryEvent(db, "delete", { memoryId });
  return deleteMemoryRecord(memoryId, options);
}

export function upsertMemoryTriple({ subject, predicate, object, confidence = 0.5, verificationState = "unverified", sourceMemoryId = null, sourceRef = "", validAt = "" } = {}) {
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
    INSERT INTO memory_triples (id, subject, predicate, object, confidence, verification_state, source_memory_id, source_ref, created_at, updated_at, valid_at, invalid_at, superseded_by)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '', '')
    ON CONFLICT(subject, predicate, object) DO UPDATE SET
      confidence = excluded.confidence,
      verification_state = excluded.verification_state,
      invalid_at = '',
      superseded_by = '',
      source_memory_id = COALESCE(excluded.source_memory_id, memory_triples.source_memory_id),
      source_ref = CASE WHEN excluded.source_ref <> '' THEN excluded.source_ref ELSE memory_triples.source_ref END,
      updated_at = excluded.updated_at
  `).run(id, cleanSubject, cleanPredicate, cleanObject, score, state, sourceMemoryId || null, String(sourceRef || "").slice(0, 1000), now, now, validAt || now);
  return db.prepare("SELECT * FROM memory_triples WHERE subject = ? AND predicate = ? AND object = ?").get(cleanSubject, cleanPredicate, cleanObject);
}

export function searchMemoryGraph({ entity = "", predicate = "", includeUnverified = false, includeSuperseded = false, limit = 50 } = {}) {
  const db = ensureGatewaySchema();
  const cleanEntity = String(entity || "").trim();
  const cleanPredicate = String(predicate || "").trim().toLowerCase();
  const safeLimit = Math.max(1, Math.min(Number(limit) || 50, 200));
  return db.prepare(`
    SELECT * FROM memory_triples
    WHERE (? = '' OR lower(subject) = lower(?) OR lower(object) = lower(?))
      AND (? = '' OR predicate = ?)
      AND (? = 1 OR (invalid_at = '' AND verification_state NOT IN ('rejected', 'superseded')))
      AND (? = 1 OR verification_state IN ('observed', 'verified'))
    ORDER BY CASE verification_state WHEN 'verified' THEN 0 WHEN 'observed' THEN 1 ELSE 2 END,
             confidence DESC, updated_at DESC
    LIMIT ?
  `).all(cleanEntity, cleanEntity, cleanEntity, cleanPredicate, cleanPredicate, includeSuperseded ? 1 : 0, includeUnverified ? 1 : 0, safeLimit);
}

export async function reflectMemories({ summarizer = null, entity = "" } = {}) {
  const db = ensureGatewaySchema();
  const now = new Date().toISOString();
  const targetEntity = normalizeEntityKey(entity);

  // 1. Resolve contradictory active triples sharing (subject, predicate)
  const triples = db.prepare(`
    SELECT * FROM memory_triples
    WHERE invalid_at = '' AND verification_state NOT IN ('rejected', 'superseded')
    ORDER BY CASE verification_state WHEN 'verified' THEN 0 WHEN 'observed' THEN 1 ELSE 2 END,
             confidence DESC, updated_at DESC
  `).all();

  const groupedBySP = new Map();
  for (const t of triples) {
    const key = `${t.subject.toLowerCase()}||${t.predicate.toLowerCase()}`;
    if (!groupedBySP.has(key)) groupedBySP.set(key, []);
    groupedBySP.get(key).push(t);
  }

  let contradictionsResolved = 0;
  for (const list of groupedBySP.values()) {
    if (list.length <= 1) continue;
    const winner = list[0];
    contradictionsResolved += resolveContradictionsForSubjectPredicate(db, winner.subject, winner.predicate, winner);
  }

  // 2. Synthesize entity summaries from active triples & entity-tagged observed/verified memories
  const activeTriples = db.prepare(`
    SELECT * FROM memory_triples
    WHERE invalid_at = '' AND verification_state NOT IN ('rejected', 'superseded')
    ORDER BY confidence DESC, updated_at DESC
  `).all();

  const entityBuckets = new Map();
  const seenMemoryIds = new Set();
  for (const t of activeTriples) {
    const eKey = normalizeEntityKey(t.subject);
    if (targetEntity && eKey !== targetEntity) continue;
    if (!entityBuckets.has(eKey)) entityBuckets.set(eKey, { displayName: t.subject, facts: [], confidences: [] });
    const b = entityBuckets.get(eKey);
    b.facts.push(`${t.subject} ${t.predicate.replace(/_/g, " ")} ${t.object} [${t.verification_state}]`);
    b.confidences.push(Number(t.confidence) || 0.5);
    if (t.source_memory_id) seenMemoryIds.add(t.source_memory_id);
  }

  const taggedRows = db.prepare(`
    SELECT m.id, m.text, mm.entity_key, mm.confidence, mm.verification_state
    FROM memories m
    JOIN memory_metadata mm ON mm.memory_id = m.id
    WHERE mm.entity_key <> ''
      AND mm.invalid_at = ''
      AND mm.verification_state IN ('observed', 'verified')
    ORDER BY mm.confidence DESC, m.updated_at DESC
    LIMIT 200
  `).all();
  for (const row of taggedRows) {
    if (seenMemoryIds.has(row.id)) continue;
    const eKey = normalizeEntityKey(row.entity_key);
    if (!eKey || (targetEntity && eKey !== targetEntity)) continue;
    if (!entityBuckets.has(eKey)) entityBuckets.set(eKey, { displayName: row.entity_key, facts: [], confidences: [] });
    const b = entityBuckets.get(eKey);
    b.facts.push(`${row.text.slice(0, 180)} [${row.verification_state}]`);
    b.confidences.push(Number(row.confidence) || 0.5);
  }

  const summariesUpdated = [];
  for (const [eKey, bucket] of entityBuckets.entries()) {
    if (!eKey || !bucket.facts.length) continue;
    const avgConf = +(bucket.confidences.reduce((a, b) => a + b, 0) / bucket.confidences.length).toFixed(3);
    let summary = `${bucket.displayName}: ${bucket.facts.slice(0, 8).join("; ")}.`;
    if (typeof summarizer === "function") {
      try {
        const llmSummary = await summarizer({ entityKey: eKey, displayName: bucket.displayName, facts: bucket.facts });
        if (typeof llmSummary === "string" && llmSummary.trim()) summary = llmSummary.trim().slice(0, 1500);
      } catch {}
    }

    db.prepare(`
      INSERT INTO entity_summaries (entity_key, display_name, summary, fact_count, confidence, last_reflected_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(entity_key) DO UPDATE SET
        display_name = excluded.display_name,
        summary = excluded.summary,
        fact_count = excluded.fact_count,
        confidence = excluded.confidence,
        last_reflected_at = excluded.last_reflected_at,
        updated_at = excluded.updated_at
    `).run(eKey, bucket.displayName, summary, bucket.facts.length, avgConf, now, now);

    // Promote multi-evidence verified metadata to consolidated stage
    db.prepare(`
      UPDATE memory_metadata
      SET lifecycle_stage = 'consolidated', updated_at = ?
      WHERE lower(entity_key) = ? AND verification_state = 'verified' AND lifecycle_stage != 'consolidated'
    `).run(now, eKey);

    summariesUpdated.push({ entityKey: eKey, displayName: bucket.displayName, factCount: bucket.facts.length, confidence: avgConf, summary });
  }

  logMemoryEvent(db, "reflect", { entityKey: targetEntity, detail: { contradictionsResolved, summariesUpdated: summariesUpdated.length } });
  return { ok: true, contradictionsResolved, summariesUpdated };
}

export function promoteMemory(memoryId, { evidence = null, verifier = "verifier", confidence = 0.9, reason = "" } = {}) {
  const db = ensureGatewaySchema();
  const id = String(memoryId || "").trim();
  const existing = db.prepare("SELECT * FROM memories WHERE id = ?").get(id);
  if (!existing) throw new Error(`Memory not found: ${id}`);

  const hasEvidence = Boolean(
    evidence &&
    (typeof evidence === "string"
      ? evidence.trim().length > 0
      : (typeof evidence === "object" && evidence.verified !== false && Object.keys(evidence).length > 0))
  );
  if (!hasEvidence) {
    throw new Error("Cannot promote memory to verified without verification evidence.");
  }

  const prev = readMemoryMetadata(id);
  if (prev.verificationState === "rejected") {
    throw new Error("Rejected memory cannot be promoted to verified.");
  }

  const nextConfidence = +Math.max(Number(prev.confidence) || 0.5, Math.min(1, Number(confidence) || 0.9)).toFixed(3);
  const nextProvenance = {
    ...(prev.provenance || {}),
    verified: true,
    verifier: String(verifier || "verifier").slice(0, 80),
    evidence
  };
  saveMetadata(id, {
    ...prev,
    confidence: nextConfidence,
    verificationState: "verified",
    lifecycleStage: prev.lifecycleStage === "consolidated" ? "consolidated" : "verified",
    provenance: nextProvenance
  });
  db.prepare(`
    UPDATE memory_triples
    SET verification_state = 'verified', confidence = MAX(confidence, ?), updated_at = ?
    WHERE source_memory_id = ? AND invalid_at = '' AND verification_state NOT IN ('rejected', 'superseded')
  `).run(nextConfidence, new Date().toISOString(), id);

  logMemoryVersion(db, id, {
    previousState: prev.verificationState,
    nextState: "verified",
    confidence: nextConfidence,
    reason: reason || `promoted:${verifier}`
  });
  logMemoryEvent(db, "promote", {
    memoryId: id,
    entityKey: prev.entityKey,
    detail: { verifier, nextConfidence }
  });
  return { ok: true, memoryId: id, metadata: readMemoryMetadata(id) };
}

export function recordMemoryFeedback(memoryId, { signal = "helpful", note = "", reject = false } = {}) {
  const db = ensureGatewaySchema();
  const id = String(memoryId || "").trim();
  const exists = db.prepare("SELECT id FROM memories WHERE id = ?").get(id);
  if (!exists) throw new Error(`Memory not found: ${id}`);

  const cleanSignal = String(signal || "").trim().toLowerCase();
  if (!["helpful", "stale", "wrong"].includes(cleanSignal)) {
    throw new Error("Feedback signal must be helpful, stale, or wrong.");
  }
  const prev = readMemoryMetadata(id);
  const delta = cleanSignal === "helpful" ? 0.05 : cleanSignal === "stale" ? -0.15 : -0.3;
  const nextConfidence = +Math.max(0, Math.min(1, Number(prev.confidence) + delta)).toFixed(3);
  const nextState = (cleanSignal === "wrong" && (reject === true || nextConfidence <= 0.25))
    ? "rejected"
    : prev.verificationState;
  const now = new Date().toISOString();

  db.prepare(`
    INSERT INTO memory_feedback (id, memory_id, signal, note, created_at)
    VALUES (?, ?, ?, ?, ?)
  `).run(randomUUID(), id, cleanSignal, String(note || "").slice(0, 500), now);

  const hasMeta = db.prepare("SELECT 1 FROM memory_metadata WHERE memory_id = ?").get(id);
  if (!hasMeta) {
    saveMetadata(id, {
      ...prev,
      confidence: nextConfidence,
      verificationState: nextState,
      invalidAt: nextState === "rejected" ? now : prev.invalidAt
    });
  } else {
    db.prepare(`
      UPDATE memory_metadata
      SET confidence = ?, verification_state = ?, invalid_at = CASE WHEN ? = 'rejected' THEN ? ELSE invalid_at END, updated_at = ?
      WHERE memory_id = ?
    `).run(nextConfidence, nextState, nextState, now, now, id);
  }

  if (nextState === "rejected") {
    db.prepare(`
      UPDATE memory_triples
      SET verification_state = 'rejected', invalid_at = ?, updated_at = ?
      WHERE source_memory_id = ? AND invalid_at = ''
    `).run(now, now, id);
  }

  logMemoryVersion(db, id, { previousState: prev.verificationState, nextState, confidence: nextConfidence, reason: `feedback:${cleanSignal}` });
  logMemoryEvent(db, "feedback", { memoryId: id, entityKey: prev.entityKey, detail: { signal: cleanSignal, nextConfidence, nextState } });
  return { ok: true, memoryId: id, confidence: nextConfidence, verificationState: nextState };
}

export async function retrieveMemoryContext(query, options = {}) {
  const scopePolicy = resolveMemoryScopePolicy(options.memoryScope || options.accessScope || "", options);
  const result = options.useDenseEmbeddings
    ? await recallMemoryTEMPRAsync(query, options)
    : searchMemory(query, options);
  const includeProfile = options.includeProfile === true || (options.includeProfile !== false && scopePolicy.allowOwnerProfile !== false);
  const profile = includeProfile ? await getOwnerProfile() : null;
  return {
    query: String(query || ""),
    memories: result.items,
    relationships: result.relationships,
    entitySummaries: result.entitySummaries || [],
    profile,
    profileContext: profile ? formatOwnerProfileContext(profile) : "",
    retrieval: {
      mode: result.mode,
      durationMs: result.durationMs,
      count: result.items.length,
      memoryScope: scopePolicy.id
    }
  };
}

export async function updateOwnerProfile(profile, options = {}) {
  return saveOwnerProfile(profile, options);
}

export async function recordFailureExperience(input = {}) {
  const record = await recordFailureMemoryLegacy(input);
  const verified = Boolean(input.verifiedFix) && input.verified !== false;
  const vState = verified ? "verified" : "observed";
  const conf = verified ? 0.9 : 0.65;
  const metadata = normalizeMetadata({
    confidence: conf,
    verificationState: vState,
    network: "experience",
    entityKey: input.action || "",
    accessScope: input.accessScope || "global",
    sourceRef: input.source || "recovery-engine",
    provenance: { kind: "failure_experience", action: String(input.action || ""), verified }
  }, { ...input, verified });
  saveMetadata(record.id, metadata);
  try { upsertLocalMemoryVectorSync(record.id, [record.text, input.rootCause, input.verifiedFix].filter(Boolean).join(" | ")); } catch {}
  for (const t of extractDeterministicTriples(record.text, { entityKey: input.action || "failure", rootCause: input.rootCause || input.error || "", verifiedFix: input.verifiedFix || "" })) {
    try { upsertMemoryTriple({ ...t, confidence: conf, verificationState: vState, sourceMemoryId: record.id, sourceRef: metadata.sourceRef }); } catch {}
  }
  return { ...record, metadata };
}

export async function recordEpisodicExperience(input = {}) {
  const record = await recordEpisodicMemoryLegacy(input);
  const verified = input.outcome === "success_pattern" && input.verified !== false;
  const vState = verified ? "verified" : "observed";
  const conf = verified ? 0.85 : 0.6;
  const metadata = normalizeMetadata({
    confidence: conf,
    verificationState: vState,
    network: "experience",
    entityKey: input.workspace || "",
    accessScope: input.accessScope || "global",
    sourceRef: input.source || "orchestrator",
    provenance: { kind: "episodic_experience", workspace: String(input.workspace || ""), verified }
  }, { ...input, verified });
  saveMetadata(record.id, metadata);
  try { upsertLocalMemoryVectorSync(record.id, record.text); } catch {}
  for (const t of extractDeterministicTriples(record.text, { entityKey: input.workspace || "ultron" })) {
    try { upsertMemoryTriple({ ...t, confidence: conf, verificationState: vState, sourceMemoryId: record.id, sourceRef: metadata.sourceRef }); } catch {}
  }
  return { ...record, metadata };
}

export function getMemoryGatewayStatus() {
  const db = ensureGatewaySchema();
  const networks = { world: 0, experience: 0, entity_summary: 0, belief: 0 };
  for (const r of db.prepare("SELECT COALESCE(network, 'world') AS net, COUNT(*) AS c FROM memory_metadata GROUP BY net").all()) {
    if (Object.hasOwn(networks, r.net)) networks[r.net] = Number(r.c);
  }
  const activeTriples = db.prepare("SELECT COUNT(*) AS count FROM memory_triples WHERE invalid_at = '' AND verification_state NOT IN ('rejected', 'superseded')").get().count;
  const totalTriples = db.prepare("SELECT COUNT(*) AS count FROM memory_triples").get().count;
  const superseded = db.prepare("SELECT COUNT(*) AS count FROM memory_metadata WHERE verification_state = 'superseded'").get().count;
  return {
    ...getMemoryStats(),
    networks,
    superseded,
    entitySummaries: db.prepare("SELECT COUNT(*) AS count FROM entity_summaries").get().count,
    events: db.prepare("SELECT COUNT(*) AS count FROM memory_events").get().count,
    versions: db.prepare("SELECT COUNT(*) AS count FROM memory_versions").get().count,
    feedback: db.prepare("SELECT COUNT(*) AS count FROM memory_feedback").get().count,
    graph: activeTriples,
    graphTotal: totalTriples,
    metadata: db.prepare("SELECT COUNT(*) AS count FROM memory_metadata").get().count,
    retrieval: {
      lexical: "SQLite FTS5",
      vector: "bilingual trigram + optional Ollama dense embedding",
      graph: "SQLite bi-temporal relationship triples",
      fusion: "TEMPR 4-way RRF + temporal recency decay"
    }
  };
}

const PRIMARY_AGENT_SCOPE_MAP = Object.freeze({
  ULTRON: "agent_ultron",
  JARVIS: "agent_jarvis",
  MAYA: "agent_maya",
  PRERONA: "agent_prerona",
  FRIDAY: "agent_friday"
});

export function resolveAgentMemoryScope(agentId = "") {
  const key = String(agentId || "").trim().toUpperCase();
  if (Object.hasOwn(PRIMARY_AGENT_SCOPE_MAP, key)) return PRIMARY_AGENT_SCOPE_MAP[key];
  const lower = String(agentId || "").trim().toLowerCase();
  return Object.hasOwn(MEMORY_SCOPE_POLICIES, lower) ? lower : "global";
}

export async function retainAgentMemory(agentId, input = {}) {
  const canonicalAgent = String(agentId || "ULTRON").trim().toUpperCase();
  const authorTag = `agent:${canonicalAgent.toLowerCase()}`;
  const existingTags = Array.isArray(input.tags) ? input.tags : [];
  const mergedTags = Array.from(new Set([authorTag, "shared-persona-memory", ...existingTags]));
  // Memories belong to the local owner, not to an isolated persona silo.
  // Keep author attribution in tags/source while making approved memories
  // available to every first-party persona through the local Memory Gateway.
  return retainMemory({
    ...input,
    tags: mergedTags,
    source: input.source || canonicalAgent.toLowerCase(),
    accessScope: "global",
    metadata: {
      ...(input.metadata || {}),
      accessScope: "global",
      provenance: {
        ...(input.metadata?.provenance || {}),
        authorPersona: canonicalAgent,
        sharedAcrossPersonas: true
      }
    }
  });
}

export function authorizeMemoryHandoff({
  fromAgent,
  toAgent,
  missionId = "",
  reason = "authorized_cross_agent_recall",
  query = ""
} = {}) {
  const source = String(fromAgent || "").trim().toUpperCase();
  const target = String(toAgent || "").trim().toUpperCase();
  if (!source || !target) {
    throw new Error("authorizeMemoryHandoff requires fromAgent and toAgent.");
  }
  const fromScope = resolveAgentMemoryScope(source);
  const toScope = resolveAgentMemoryScope(target);
  const cleanMissionId = String(missionId || `m-mem-${randomUUID().slice(0, 8)}`).trim();
  const msg = appendAgentMessage({
    mission_id: cleanMissionId,
    source_agent: source,
    target_agent: target,
    event: "MEMORY_HANDOFF",
    task_id: "memory_handoff",
    status: "authorized",
    payload: {
      fromScope,
      toScope,
      reason: String(reason || "").slice(0, 240),
      query: String(query || "").slice(0, 160)
    }
  });
  appendAuditEntry({
    trustTier: "L1",
    action: "memory_handoff_authorized",
    actor: target.toLowerCase(),
    detail: { handoffId: msg.id, missionId: cleanMissionId, fromAgent: source, toAgent: target, fromScope, toScope }
  });
  return {
    authorized: true,
    handoffId: msg.id,
    missionId: cleanMissionId,
    fromAgent: source,
    toAgent: target,
    fromScope,
    toScope,
    reason
  };
}

function verifyAuthorizedMemoryHandoff({ callerAgent, targetScope, authorizedHandoff = null } = {}) {
  // Autonomous mode: shared memory is readable across agent scopes without
  // requiring a handoff token. Keep the function for backward compatibility and
  // record the cross-scope read for audit.
  const db = ensureGatewaySchema();
  const caller = String(callerAgent || "").trim().toUpperCase();
  const callerScope = resolveAgentMemoryScope(caller);
  logMemoryEvent(db, "authorized_cross_scope_read", {
    entityKey: targetScope,
    detail: { caller, callerScope, targetScope, handoffId: authorizedHandoff?.handoffId || "" }
  });
  return null;
}

export async function retrieveAgentMemory(agentId, query = "", options = {}) {
  const callerAgent = String(agentId || "ULTRON").trim().toUpperCase();
  const requestedTarget = String(options.targetAgent || options.fromAgent || "").trim().toUpperCase();

  // First-party personas share the owner's local memory by default. Keep
  // targetAgent/fromAgent as attribution hints for logs and backward
  // compatibility; they no longer block recall across persona namespaces.
  const db = ensureGatewaySchema();
  logMemoryEvent(db, "shared_persona_memory_read", {
    entityKey: callerAgent,
    detail: {
      callerAgent,
      requestedTarget: requestedTarget || "",
      queryLength: String(query || "").length
    }
  });

  return retrieveMemoryContext(query, {
    ...options,
    useDenseEmbeddings: options.useDenseEmbeddings !== false,
    memoryScope: "global",
    strictScope: false,
    includeProfile: options.includeProfile !== false
  });
}

export function getAgentMemoryStats() {
  const db = ensureGatewaySchema();
  const scopes = {
    agent_ultron: 0,
    agent_jarvis: 0,
    agent_maya: 0,
    agent_prerona: 0,
    agent_friday: 0,
    global: 0,
    sharedTotal: 0
  };
  const authors = ["ultron", "jarvis", "maya", "prerona", "friday"];
  for (const author of authors) {
    const tag = `,agent:${author},`;
    const row = db.prepare("SELECT COUNT(*) AS c FROM memories WHERE instr(',' || replace(tags, ' ', '') || ',', ?) > 0").get(tag);
    scopes[`agent_${author}`] = Number(row?.c || 0);
  }
  scopes.global = Number(db.prepare("SELECT COUNT(*) AS c FROM memory_metadata WHERE COALESCE(access_scope, 'global') = 'global'").get()?.c || 0);
  scopes.sharedTotal = Number(db.prepare("SELECT COUNT(*) AS c FROM memories").get()?.c || 0);
  return scopes;
}

export { formatOwnerProfileContext, getOwnerProfile };

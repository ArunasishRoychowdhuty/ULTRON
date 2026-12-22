import fs from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { DATA_ROOT, DB_PATH, readJson, writeJson, closeStoreDb } from "./store.mjs";
import { nativeSparseTrigramTopK, nativeVerifyAuditBatch } from "../../Ultrons.Execution/engines/native-fast/index.mjs";

export const MEMORY_TIERS = ["personal", "episodic", "semantic", "procedural", "failure"];

const SECRET_TOKEN_RE = /\b(sk-[A-Za-z0-9_-]{16,}|ghp_[A-Za-z0-9]{20,}|gho_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|AIza[0-9A-Za-z_-]{30,}|AKIA[0-9A-Z]{16}|xox[baprs]-[A-Za-z0-9-]{10,})\b/g;
const SECRET_PEM_RE = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----(?:[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----)?/g;
const SECRET_BEARER_RE = /\b(Bearer)\s+[A-Za-z0-9._~+/=-]{12,}/gi;
const SECRET_KV_RE = /\b(password|passphrase|passwd|secret_key|client_secret|api_key|apikey|access_token|refresh_token|auth_token|private_key|sudo\s+pass)\b(\s*[:=]\s*)(?:"[^"]*"|'[^']*'|\S+)/gi;
const SENSITIVE_FIELD_KEY_RE = /^(password|passphrase|passwd|secret|secret_?key|client_?secret|api_?key|apikey|token|access_?token|refresh_?token|auth_?token|private_?key|sudo_?pass|authorization|cookie|credential|credentials)$/i;
export function redactSecrets(value, depth = 0) {
  if (depth > 8 || value == null) return value;
  if (typeof value === "string") {
    return value
      .replace(SECRET_PEM_RE, "[REDACTED_PRIVATE_KEY]")
      .replace(SECRET_TOKEN_RE, "[REDACTED_SECRET]")
      .replace(SECRET_BEARER_RE, "$1 [REDACTED_TOKEN]")
      .replace(SECRET_KV_RE, "$1$2[REDACTED]");
  }
  if (Array.isArray(value)) return value.map(item => redactSecrets(item, depth + 1));
  if (typeof value === "object") {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = SENSITIVE_FIELD_KEY_RE.test(k) ? "[REDACTED]" : redactSecrets(v, depth + 1);
    }
    return out;
  }
  return value;
}

const LEGACY_MEMORY_JSON_PATH = path.join(DATA_ROOT, "memory.json");
const LEGACY_MEMORY_BACKUP_PATH = path.join(DATA_ROOT, "memory.json.pre-sqlite-backup");
let legacyMemoryBackupPromise = null;

async function ensureLegacyMemoryBackup() {
  if (legacyMemoryBackupPromise) return legacyMemoryBackupPromise;
  legacyMemoryBackupPromise = (async () => {
    if (fs.existsSync(LEGACY_MEMORY_BACKUP_PATH)) {
      return { created: false, path: LEGACY_MEMORY_BACKUP_PATH };
    }
    if (!fs.existsSync(LEGACY_MEMORY_JSON_PATH)) {
      return { created: false, path: "", reason: "legacy_source_missing" };
    }
    const temporary = LEGACY_MEMORY_BACKUP_PATH + "." + process.pid + "." + randomUUID() + ".tmp";
    try {
      fs.copyFileSync(LEGACY_MEMORY_JSON_PATH, temporary, fs.constants.COPYFILE_EXCL);
      const sourceHash = createHash("sha256").update(fs.readFileSync(LEGACY_MEMORY_JSON_PATH)).digest("hex");
      const backupHash = createHash("sha256").update(fs.readFileSync(temporary)).digest("hex");
      if (sourceHash !== backupHash) {
        throw new Error("Legacy memory backup checksum did not match the source JSON.");
      }
      try {
        // Hard-link publication is atomic and fails rather than overwriting an existing backup.
        fs.linkSync(temporary, LEGACY_MEMORY_BACKUP_PATH);
      } catch (error) {
        if (error?.code !== "EEXIST") throw error;
      }
      return {
        created: sourceHash === createHash("sha256").update(fs.readFileSync(LEGACY_MEMORY_BACKUP_PATH)).digest("hex"),
        path: LEGACY_MEMORY_BACKUP_PATH,
        sha256: sourceHash
      };
    } finally {
      fs.rmSync(temporary, { force: true });
    }
  })();
  try {
    return await legacyMemoryBackupPromise;
  } finally {
    legacyMemoryBackupPromise = null;
  }
}

function deterministicLegacyMemoryId(item, normalized = {}) {
  const stableRecord = {
    text: String(normalized.text ?? item?.text ?? "").trim().slice(0, 4000),
    tier: String(normalized.tier ?? item?.tier ?? item?.category ?? "semantic"),
    category: String(normalized.category ?? item?.category ?? item?.tier ?? "semantic"),
    rootCause: String(normalized.rootCause ?? item?.rootCause ?? "").slice(0, 2000),
    verifiedFix: String(normalized.verifiedFix ?? item?.verifiedFix ?? "").slice(0, 2000),
    tags: normalized.tags ?? (Array.isArray(item?.tags) ? item.tags : String(item?.tags || "")),
    source: String(normalized.source ?? item?.source ?? "owner"),
    createdAt: String(normalized.createdAt ?? item?.createdAt ?? ""),
    updatedAt: String(normalized.updatedAt ?? item?.updatedAt ?? item?.createdAt ?? "")
  };
  const digest = createHash("sha256").update(JSON.stringify(stableRecord)).digest("hex");
  return "legacy-" + digest.slice(0, 40);
}


const CATEGORY_TO_TIER = {
  personal: "personal",
  preference: "personal",
  episodic: "episodic",
  semantic: "semantic",
  project: "semantic",
  procedural: "procedural",
  procedure: "procedural",
  failure: "failure"
};

let cachedDb = null;
let cachedDbPath = null;

export function normalizeTier(tierOrCategory) {
  const key = String(tierOrCategory || "").trim().toLowerCase();
  return CATEGORY_TO_TIER[key] || "semantic";
}

export function classifyMemoryOutcome({ text = "", tier = "semantic", rootCause = "", verifiedFix = "", outcome = "" }) {
  if (outcome) return outcome;
  const normalized = normalizeTier(tier);
  const lower = String(text).toLowerCase();
  if (normalized === "failure" || rootCause || /\b(error|failed|eperm|enoent|timeout|bug|crash|antipattern|rejected)\b/.test(lower)) {
    return "failure_trap";
  }
  if (normalized === "procedural" || verifiedFix || /\b(verified|succeeded|workflow|recipe|passed|step)\b/.test(lower)) {
    return "success_pattern";
  }
  if (normalized === "personal") return "preference";
  return "fact";
}

function initSchema(db) {
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;
    PRAGMA journal_size_limit = 2097152;
    PRAGMA busy_timeout = 5000;
    PRAGMA foreign_keys = ON;

    CREATE TABLE IF NOT EXISTS memories (
      id TEXT PRIMARY KEY,
      tier TEXT NOT NULL,
      category TEXT NOT NULL,
      text TEXT NOT NULL,
      root_cause TEXT NOT NULL DEFAULT '',
      verified_fix TEXT NOT NULL DEFAULT '',
      tags TEXT NOT NULL DEFAULT '',
      source TEXT NOT NULL DEFAULT 'owner',
      outcome TEXT NOT NULL DEFAULT 'fact',
      external_key TEXT DEFAULT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE UNIQUE INDEX IF NOT EXISTS idx_memories_external_key
      ON memories(external_key) WHERE external_key IS NOT NULL;
    CREATE INDEX IF NOT EXISTS idx_memories_tier ON memories(tier, updated_at DESC);

    CREATE VIRTUAL TABLE IF NOT EXISTS memories_fts USING fts5(
      id UNINDEXED,
      tier,
      category,
      text,
      root_cause,
      verified_fix,
      tags,
      content='memories',
      content_rowid='rowid',
      tokenize='porter unicode61'
    );

    CREATE TRIGGER IF NOT EXISTS memories_ai AFTER INSERT ON memories BEGIN
      INSERT INTO memories_fts(rowid, id, tier, category, text, root_cause, verified_fix, tags)
      VALUES (new.rowid, new.id, new.tier, new.category, new.text, new.root_cause, new.verified_fix, new.tags);
    END;

    CREATE TRIGGER IF NOT EXISTS memories_ad AFTER DELETE ON memories BEGIN
      INSERT INTO memories_fts(memories_fts, rowid, id, tier, category, text, root_cause, verified_fix, tags)
      VALUES ('delete', old.rowid, old.id, old.tier, old.category, old.text, old.root_cause, old.verified_fix, old.tags);
    END;

    CREATE TRIGGER IF NOT EXISTS memories_au AFTER UPDATE ON memories BEGIN
      INSERT INTO memories_fts(memories_fts, rowid, id, tier, category, text, root_cause, verified_fix, tags)
      VALUES ('delete', old.rowid, old.id, old.tier, old.category, old.text, old.root_cause, old.verified_fix, old.tags);
      INSERT INTO memories_fts(rowid, id, tier, category, text, root_cause, verified_fix, tags)
      VALUES (new.rowid, new.id, new.tier, new.category, new.text, new.root_cause, new.verified_fix, new.tags);
    END;

    CREATE TABLE IF NOT EXISTS skills (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      description TEXT NOT NULL,
      instructions TEXT NOT NULL DEFAULT '',
      category TEXT NOT NULL DEFAULT 'custom',
      enabled INTEGER NOT NULL DEFAULT 1,
      source TEXT NOT NULL DEFAULT 'ultron',
      version INTEGER NOT NULL DEFAULT 1,
      benchmark_score REAL NOT NULL DEFAULT 0.0,
      sandbox_verified INTEGER NOT NULL DEFAULT 0,
      external_key TEXT DEFAULT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE UNIQUE INDEX IF NOT EXISTS idx_skills_external_key
      ON skills(external_key) WHERE external_key IS NOT NULL;

    CREATE TABLE IF NOT EXISTS missions (
      id TEXT PRIMARY KEY,
      objective TEXT NOT NULL,
      normalized_intent TEXT NOT NULL DEFAULT '',
      task_type TEXT NOT NULL DEFAULT 'general',
      workspace TEXT NOT NULL DEFAULT 'sample-project',
      mode TEXT NOT NULL DEFAULT 'autonomous',
      risk_tier TEXT NOT NULL DEFAULT 'L1',
      status TEXT NOT NULL DEFAULT 'queued',
      budgets_json TEXT NOT NULL DEFAULT '{}',
      acceptance_json TEXT NOT NULL DEFAULT '[]',
      evidence_json TEXT NOT NULL DEFAULT '{}',
      checkpoint_id TEXT NOT NULL DEFAULT '',
      error TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      finished_at TEXT NOT NULL DEFAULT ''
    );

    CREATE TABLE IF NOT EXISTS task_dag (
      task_id TEXT NOT NULL,
      node_id TEXT NOT NULL,
      title TEXT NOT NULL,
      role TEXT NOT NULL,
      depends_on TEXT NOT NULL DEFAULT '[]',
      status TEXT NOT NULL DEFAULT 'pending',
      checkpoint_json TEXT NOT NULL DEFAULT '{}',
      attempts INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (task_id, node_id)
    );

    CREATE TABLE IF NOT EXISTS strategy_outcomes (
      error_class TEXT NOT NULL,
      strategy_id TEXT NOT NULL,
      success_count INTEGER NOT NULL DEFAULT 0,
      failure_count INTEGER NOT NULL DEFAULT 0,
      avg_latency_ms REAL NOT NULL DEFAULT 0.0,
      last_error TEXT NOT NULL DEFAULT '',
      updated_at TEXT NOT NULL,
      PRIMARY KEY (error_class, strategy_id)
    );

    CREATE TABLE IF NOT EXISTS audit_trail (
      seq INTEGER PRIMARY KEY AUTOINCREMENT,
      id TEXT NOT NULL,
      trust_tier TEXT NOT NULL,
      action TEXT NOT NULL,
      actor TEXT NOT NULL,
      detail_json TEXT NOT NULL DEFAULT '{}',
      prev_hash TEXT NOT NULL,
      entry_hash TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS health_snapshots (
      id TEXT PRIMARY KEY,
      rss_mb REAL NOT NULL,
      heap_used_mb REAL NOT NULL,
      free_mem_gb REAL NOT NULL,
      free_disk_gb REAL NOT NULL DEFAULT 0.0,
      failure_rate REAL NOT NULL DEFAULT 0.0,
      status TEXT NOT NULL DEFAULT 'healthy',
      detail_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS task_traces (
      id TEXT PRIMARY KEY,
      mission_id TEXT NOT NULL DEFAULT '',
      agent_id TEXT NOT NULL DEFAULT '',
      task_id TEXT NOT NULL DEFAULT '',
      tool_call_id TEXT NOT NULL DEFAULT '',
      ts TEXT NOT NULL,
      risk_level TEXT NOT NULL DEFAULT 'L0',
      approval_ref TEXT NOT NULL DEFAULT '',
      input_summary TEXT NOT NULL DEFAULT '',
      output_summary TEXT NOT NULL DEFAULT '',
      verification_json TEXT NOT NULL DEFAULT '{}',
      error_info TEXT NOT NULL DEFAULT '',
      recovery_json TEXT NOT NULL DEFAULT '{}'
    );

    CREATE INDEX IF NOT EXISTS idx_task_traces_mission ON task_traces(mission_id, ts DESC);
    CREATE INDEX IF NOT EXISTS idx_task_traces_agent ON task_traces(agent_id, ts DESC);
    CREATE INDEX IF NOT EXISTS idx_task_traces_task ON task_traces(task_id, ts DESC);

    CREATE TABLE IF NOT EXISTS persona_activity (
      id TEXT PRIMARY KEY,
      persona_id TEXT NOT NULL,
      mission_id TEXT NOT NULL DEFAULT '',
      task_id TEXT NOT NULL DEFAULT '',
      activity_type TEXT NOT NULL,
      tool_name TEXT NOT NULL DEFAULT '',
      input_summary TEXT NOT NULL DEFAULT '',
      output_summary TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT '',
      verification_json TEXT NOT NULL DEFAULT '{}',
      error_info TEXT NOT NULL DEFAULT '',
      metadata_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_persona_activity_persona ON persona_activity(persona_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_persona_activity_mission ON persona_activity(mission_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_persona_activity_task ON persona_activity(task_id, created_at DESC);

    CREATE TABLE IF NOT EXISTS agent_runtime_states (
      agent_id TEXT PRIMARY KEY,
      display_name TEXT NOT NULL,
      role TEXT NOT NULL,
      canonical_roles_json TEXT NOT NULL DEFAULT '[]',
      memory_scope TEXT NOT NULL DEFAULT 'global',
      runtime_state TEXT NOT NULL DEFAULT 'stopped',
      health_status TEXT NOT NULL DEFAULT 'unknown',
      current_mission_id TEXT NOT NULL DEFAULT '',
      current_task_id TEXT NOT NULL DEFAULT '',
      queue_depth INTEGER NOT NULL DEFAULT 0,
      checks_json TEXT NOT NULL DEFAULT '{}',
      last_error TEXT NOT NULL DEFAULT '',
      last_heartbeat_at TEXT NOT NULL DEFAULT '',
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS agent_messages (
      id TEXT PRIMARY KEY,
      mission_id TEXT NOT NULL DEFAULT '',
      source_agent TEXT NOT NULL,
      target_agent TEXT NOT NULL,
      event TEXT NOT NULL,
      task_id TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT '',
      artifact_ref TEXT NOT NULL DEFAULT '',
      payload_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_agent_messages_mission ON agent_messages(mission_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_agent_messages_agents ON agent_messages(source_agent, target_agent, created_at DESC);

    CREATE TABLE IF NOT EXISTS agent_conversations (
      id TEXT PRIMARY KEY,
      agent_id TEXT NOT NULL,
      role TEXT NOT NULL,
      content TEXT NOT NULL,
      topic TEXT NOT NULL DEFAULT '',
      language TEXT NOT NULL DEFAULT 'auto',
      source TEXT NOT NULL DEFAULT 'chat',
      meta_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_agent_conv_agent ON agent_conversations(agent_id, created_at DESC);

    CREATE TABLE IF NOT EXISTS agent_sessions (
      session_id TEXT PRIMARY KEY,
      agent_id TEXT NOT NULL,
      source TEXT NOT NULL DEFAULT 'router',
      reason TEXT NOT NULL DEFAULT '',
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS agent_conversation_summaries (
      agent_id TEXT PRIMARY KEY,
      summary TEXT NOT NULL DEFAULT '',
      covered_count INTEGER NOT NULL DEFAULT 0,
      last_message_at TEXT NOT NULL DEFAULT '',
      updated_at TEXT NOT NULL
    );
  `);
}

export function getMemoryDb(dbPath = DB_PATH) {
  if (cachedDb && cachedDbPath === dbPath) return cachedDb;
  if (cachedDb) {
    try { cachedDb.close(); } catch {}
    cachedDb = null;
  }
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  initSchema(db);
  try { db.exec("PRAGMA wal_checkpoint(PASSIVE);"); } catch {}
  cachedDb = db;
  cachedDbPath = dbPath;
  return db;
}

export function closeMemoryDb() {
  if (cachedDb) {
    try { cachedDb.close(); } catch {}
    cachedDb = null;
    cachedDbPath = null;
  }
  closeStoreDb();
}

export function upsertSkillRecord(skill = {}) {
  const id = String(skill?.id || "").trim();
  const name = String(skill?.name || "").trim();
  if (!id || !name) return null;
  const db = getMemoryDb();
  const now = skill.updatedAt || new Date().toISOString();
  const createdAt = skill.createdAt || now;
  const instructions = String(
    skill.instructions || (Array.isArray(skill.steps) ? skill.steps.join("\n") : "") || ""
  ).slice(0, 6000);
  db.prepare(`
    INSERT INTO skills (id, name, description, instructions, category, enabled, source, version, benchmark_score, sandbox_verified, external_key, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      name = excluded.name,
      description = excluded.description,
      instructions = excluded.instructions,
      category = excluded.category,
      enabled = excluded.enabled,
      version = excluded.version,
      benchmark_score = excluded.benchmark_score,
      sandbox_verified = excluded.sandbox_verified,
      updated_at = excluded.updated_at
  `).run(
    id,
    name.slice(0, 120),
    String(skill.description || name).slice(0, 500),
    instructions,
    String(skill.category || "custom").slice(0, 64),
    skill.enabled === false ? 0 : 1,
    String(skill.source || "ultron").slice(0, 64),
    Number(skill.version || 1),
    Number(skill.benchmarkScore || 0),
    skill.sandboxVerified ? 1 : 0,
    skill.externalKey || `skill:${id}`,
    createdAt,
    now
  );
  return db.prepare("SELECT * FROM skills WHERE id = ?").get(id);
}

export function resetMemoryDbForTest() {
  closeMemoryDb();
}

function rowToMemoryItem(row) {
  return {
    id: row.id,
    tier: row.tier,
    category: row.category,
    text: row.text,
    rootCause: row.root_cause || "",
    verifiedFix: row.verified_fix || "",
    tags: row.tags ? row.tags.split(",").filter(Boolean) : [],
    source: row.source || "owner",
    outcome: row.outcome || "fact",
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

export async function bootstrapMemoryDbFromJson() {
  // Preserve the original user-owned JSON before any later SQLite snapshot can replace it.
  await ensureLegacyMemoryBackup();
  const db = getMemoryDb();
  const memJson = await readJson("memory.json", { items: [] });
  const now = new Date().toISOString();
  const insert = db.prepare(`
    INSERT OR IGNORE INTO memories (id, tier, category, text, root_cause, verified_fix, tags, source, outcome, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  for (const item of memJson.items || []) {
    if (!item?.text) continue;
    const tier = normalizeTier(item.tier || item.category);
    const category = item.category || tier;
    const text = String(item.text).trim().slice(0, 4000);
    const rootCause = String(item.rootCause || "").slice(0, 2000);
    const verifiedFix = String(item.verifiedFix || "").slice(0, 2000);
    const tags = Array.isArray(item.tags) ? item.tags.join(",") : String(item.tags || "");
    const source = String(item.source || "owner");
    const outcome = classifyMemoryOutcome({
      text,
      tier,
      rootCause,
      verifiedFix,
      outcome: item.outcome || ""
    });
    const createdAt = item.createdAt || now;
    const updatedAt = item.updatedAt || item.createdAt || now;
    const id = String(item.id || "").trim() || deterministicLegacyMemoryId(item, {
      text, tier, category, rootCause, verifiedFix, tags, source, createdAt, updatedAt
    });
    insert.run(
      id,
      tier,
      category,
      text,
      rootCause,
      verifiedFix,
      tags,
      source,
      outcome,
      createdAt,
      updatedAt
    );
  }

  // Sync skills.json -> SQLite skills table
  const skillsJson = await readJson("skills.json", { items: [] }).catch(() => ({ items: [] }));
  for (const s of skillsJson.items || []) {
    try { upsertSkillRecord(s); } catch {}
  }

  // Sync adaptive-strategies.json -> SQLite strategy_outcomes table (missing rows only)
  const stratJson = await readJson("adaptive-strategies.json", { items: [] }).catch(() => ({ items: [] }));
  for (const item of stratJson.items || []) {
    const errorClass = String(item?.category || "").trim();
    const strategyId = String(item?.strategyId || "").trim();
    if (!errorClass || !strategyId) continue;
    const exists = db.prepare("SELECT 1 FROM strategy_outcomes WHERE error_class = ? AND strategy_id = ?").get(errorClass, strategyId);
    if (!exists) {
      db.prepare(`
        INSERT INTO strategy_outcomes (error_class, strategy_id, success_count, failure_count, avg_latency_ms, last_error, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `).run(
        errorClass,
        strategyId,
        Math.max(0, Number(item.successes || 0)),
        Math.max(0, Number(item.failures || 0)),
        0,
        String(item.lastError || "").slice(0, 500),
        item.lastUsedAt || now
      );
    }
  }

  // Backfill memory_triples for existing memories that have structured facts/fixes and 0 triples
  try {
    const hasTriplesTable = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='memory_triples'").get();
    if (hasTriplesTable) {
      const orphans = db.prepare(`
        SELECT m.id, m.tier, m.text, m.root_cause, m.verified_fix,
               COALESCE(mm.verification_state, CASE WHEN m.verified_fix <> '' THEN 'observed' ELSE 'observed' END) AS vstate,
               COALESCE(mm.confidence, 0.7) AS conf,
               COALESCE(mm.entity_key, '') AS entity_key
        FROM memories m
        LEFT JOIN memory_metadata mm ON mm.memory_id = m.id
        WHERE NOT EXISTS (SELECT 1 FROM memory_triples t WHERE t.source_memory_id = m.id)
        LIMIT 200
      `).all();
      const insTriple = db.prepare(`
        INSERT OR IGNORE INTO memory_triples (id, subject, predicate, object, confidence, verification_state, source_memory_id, source_ref, valid_at, invalid_at, superseded_by, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, '', '', ?, ?)
      `);
      for (const m of orphans) {
        const subj = String(m.entity_key || m.tier || "ultron").trim().slice(0, 120) || "ultron";
        if (m.verified_fix) {
          insTriple.run(randomUUID(), subj, "verified_fix", String(m.verified_fix).slice(0, 240), m.conf, m.vstate, m.id, "bootstrap-backfill", now, now, now);
        }
        if (m.root_cause) {
          insTriple.run(randomUUID(), subj, "root_cause", String(m.root_cause).slice(0, 240), m.conf, m.vstate, m.id, "bootstrap-backfill", now, now, now);
        }
        const kvMatch = String(m.text || "").match(/^([A-Z][\w.-]{1,40})\s+(uses|prefers|requires|runs_on|runs on|is|has)\s+([^.,;\n]{2,100})/i);
        if (kvMatch) {
          const pred = kvMatch[2].toLowerCase().replace(/\s+/g, "_");
          insTriple.run(randomUUID(), kvMatch[1].trim(), pred, kvMatch[3].trim(), m.conf, m.vstate, m.id, "bootstrap-backfill", now, now, now);
        }
        const missionMatch = String(m.text || "").match(/^Mission\s+['"]([^'"]{3,100})['"]\s+completed/i);
        if (missionMatch) {
          insTriple.run(randomUUID(), subj, "completed_mission", missionMatch[1].trim(), m.conf, m.vstate, m.id, "bootstrap-backfill", now, now, now);
        }
      }
    }
  } catch {}

  return listMemories({ limit: 500 });
}

export async function syncMemoryJsonSnapshot() {
  await ensureLegacyMemoryBackup();
  const items = listMemories({ limit: 500 });
  await writeJson("memory.json", { items });
  return items;
}

export async function addMemoryRecord({
  id = randomUUID(),
  text,
  category = "project",
  tier = null,
  rootCause = "",
  verifiedFix = "",
  tags = [],
  source = "owner",
  outcome = "",
  externalKey = null,
  syncJson = false
}) {
  const db = getMemoryDb();
  const resolvedTier = normalizeTier(tier || category);
  const resolvedCategory = category || resolvedTier;
  const resolvedOutcome = classifyMemoryOutcome({ text, tier: resolvedTier, rootCause, verifiedFix, outcome });
  const now = new Date().toISOString();
  const tagsStr = Array.isArray(tags) ? tags.map(t => String(t).trim()).filter(Boolean).join(",") : String(tags || "");
  const cleanText = String(text || "").trim().slice(0, 4000);
  if (!cleanText) throw new Error("Memory text cannot be empty.");

  if (externalKey) {
    const existing = db.prepare("SELECT id FROM memories WHERE external_key = ?").get(externalKey);
    if (existing) {
      db.prepare(`
        UPDATE memories
        SET tier = ?, category = ?, text = ?, root_cause = ?, verified_fix = ?, tags = ?, source = ?, outcome = ?, updated_at = ?
        WHERE id = ?
      `).run(
        resolvedTier,
        resolvedCategory,
        cleanText,
        String(rootCause || "").slice(0, 2000),
        String(verifiedFix || "").slice(0, 2000),
        tagsStr,
        source,
        resolvedOutcome,
        now,
        existing.id
      );
      const updated = rowToMemoryItem(db.prepare("SELECT * FROM memories WHERE id = ?").get(existing.id));
      if (syncJson) await syncMemoryJsonSnapshot();
      return updated;
    }
  }

  db.prepare(`
    INSERT INTO memories (id, tier, category, text, root_cause, verified_fix, tags, source, outcome, external_key, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    id,
    resolvedTier,
    resolvedCategory,
    cleanText,
    String(rootCause || "").slice(0, 2000),
    String(verifiedFix || "").slice(0, 2000),
    tagsStr,
    source,
    resolvedOutcome,
    externalKey,
    now,
    now
  );

  const created = rowToMemoryItem(db.prepare("SELECT * FROM memories WHERE id = ?").get(id));
  if (syncJson) await syncMemoryJsonSnapshot();
  return created;
}

export async function deleteMemoryRecord(id, { syncJson = false } = {}) {
  const db = getMemoryDb();
  const info = db.prepare("DELETE FROM memories WHERE id = ?").run(String(id));
  if (syncJson) await syncMemoryJsonSnapshot();
  return info.changes > 0;
}

export function listMemories({ tier = null, limit = 100 } = {}) {
  const db = getMemoryDb();
  const safeLimit = Math.max(1, Math.min(Number(limit) || 100, 1000));
  if (tier) {
    const resolved = normalizeTier(tier);
    return db.prepare("SELECT * FROM memories WHERE tier = ? ORDER BY updated_at DESC LIMIT ?")
      .all(resolved, safeLimit)
      .map(rowToMemoryItem);
  }
  return db.prepare("SELECT * FROM memories ORDER BY updated_at DESC LIMIT ?")
    .all(safeLimit)
    .map(rowToMemoryItem);
}

function buildFtsMatchQuery(query) {
  const tokens = String(query || "")
    .toLowerCase()
    .split(/[^\p{L}\p{M}\p{N}_]+/u)
    .map(t => t.trim())
    .filter(t => t.length >= 2)
    .slice(0, 12);
  if (!tokens.length) return "";
  return tokens.map(t => `"${t.replace(/"/g, "")}"*`).join(" OR ");
}

function escapeSqlLike(value) {
  return String(value || "").replace(/[\\%_]/g, "\\$&");
}

// Sparse bilingual word+trigram vectors now execute natively in Rust (ultron_sparse_trigram_top_k).

export function searchMemoryFTS(query, { tier = null, limit = 10, semanticFallback = true } = {}) {
  const t0 = performance.now();
  const db = getMemoryDb();
  const safeLimit = Math.max(1, Math.min(Number(limit) || 10, 100));
  const cleanQuery = String(query || "").trim();
  if (!cleanQuery) {
    const items = listMemories({ tier, limit: safeLimit });
    return { items, durationMs: +(performance.now() - t0).toFixed(3), mode: "recent" };
  }

  const ftsQuery = buildFtsMatchQuery(cleanQuery);
  let rows = [];
  let usedFts = false;
  if (ftsQuery) {
    try {
      if (tier) {
        const resolved = normalizeTier(tier);
        rows = db.prepare(`
          SELECT m.*, bm25(memories_fts) AS rank
          FROM memories_fts
          JOIN memories m ON m.rowid = memories_fts.rowid
          WHERE memories_fts MATCH ? AND m.tier = ?
          ORDER BY rank ASC, m.updated_at DESC
          LIMIT ?
        `).all(ftsQuery, resolved, safeLimit);
      } else {
        rows = db.prepare(`
          SELECT m.*, bm25(memories_fts) AS rank
          FROM memories_fts
          JOIN memories m ON m.rowid = memories_fts.rowid
          WHERE memories_fts MATCH ?
          ORDER BY rank ASC, m.updated_at DESC
          LIMIT ?
        `).all(ftsQuery, safeLimit);
      }
      if (rows.length) usedFts = true;
    } catch {
      rows = [];
    }
  }

  if (!rows.length) {
    const like = `%${escapeSqlLike(cleanQuery.toLowerCase())}%`;
    if (tier) {
      const resolved = normalizeTier(tier);
      rows = db.prepare(`
        SELECT * FROM memories
        WHERE tier = ? AND (lower(text) LIKE ? ESCAPE '\\' OR lower(root_cause) LIKE ? ESCAPE '\\' OR lower(verified_fix) LIKE ? ESCAPE '\\' OR lower(tags) LIKE ? ESCAPE '\\')
        ORDER BY updated_at DESC LIMIT ?
      `).all(resolved, like, like, like, like, safeLimit);
    } else {
      rows = db.prepare(`
        SELECT * FROM memories
        WHERE lower(text) LIKE ? ESCAPE '\\' OR lower(root_cause) LIKE ? ESCAPE '\\' OR lower(verified_fix) LIKE ? ESCAPE '\\' OR lower(tags) LIKE ? ESCAPE '\\'
        ORDER BY updated_at DESC LIMIT ?
      `).all(like, like, like, like, safeLimit);
    }
  }

  const items = rows.map(r => ({
    ...rowToMemoryItem(r),
    score: typeof r.rank === "number" ? +(-r.rank).toFixed(4) : 0
  }));

  let usedSemantic = false;
  if (semanticFallback && items.length < safeLimit) {
    const seenIds = new Set(items.map(x => x.id));
    const unseen = listMemories({ tier, limit: 250 }).filter(c => !seenIds.has(c.id));
    const needed = safeLimit - items.length;
    const docs = unseen.map(c => [c.text, c.category, c.rootCause, c.verifiedFix, (c.tags || []).join(" ")].filter(Boolean).join(" "));
    const hits = nativeSparseTrigramTopK(cleanQuery, docs, 0.14, needed) || [];
    if (hits.length) {
      for (const hit of hits) {
        const c = unseen[hit.index];
        if (c) items.push({ ...c, score: +hit.score.toFixed(4), matchType: "semantic" });
      }
      usedSemantic = true;
    }
  }

  return {
    items,
    durationMs: +(performance.now() - t0).toFixed(3),
    mode: usedSemantic ? (usedFts ? "fts5+semantic" : "hybrid_semantic") : (usedFts ? "fts5" : "like")
  };
}

export async function recordFailureMemory({ action, error, rootCause = "", verifiedFix = "", workspace = "", source = "recovery-engine" }) {
  const summary = `Action '${action}' failed${workspace ? ` in ${workspace}` : ""}: ${String(error || "Unknown error").slice(0, 600)}`;
  return addMemoryRecord({
    text: summary,
    category: "failure",
    tier: "failure",
    rootCause: rootCause || String(error || "").slice(0, 400),
    verifiedFix,
    tags: ["failure", action, workspace].filter(Boolean),
    source,
    outcome: "failure_trap"
  });
}

export async function recordEpisodicMemory({ summary, workspace = "", outcome = "success_pattern", source = "orchestrator", tags = [] }) {
  return addMemoryRecord({
    text: summary,
    category: "episodic",
    tier: "episodic",
    tags: ["episodic", workspace, ...tags].filter(Boolean),
    source,
    outcome
  });
}

export function getMemoryStats() {
  const db = getMemoryDb();
  const rows = db.prepare("SELECT tier, COUNT(*) AS count FROM memories GROUP BY tier").all();
  const byTier = { personal: 0, episodic: 0, semantic: 0, procedural: 0, failure: 0 };
  let total = 0;
  for (const r of rows) {
    byTier[r.tier] = r.count;
    total += r.count;
  }
  return { total, byTier, dbPath: cachedDbPath || DB_PATH, dataRoot: DATA_ROOT };
}

export function appendAuditEntry({ trustTier = "L0", action, actor = "ultron", detail = {} }) {
  const db = getMemoryDb();
  const id = randomUUID();
  const createdAt = new Date().toISOString();
  const detailJson = JSON.stringify(detail || {});
  db.exec("BEGIN IMMEDIATE");
  try {
    const last = db.prepare("SELECT entry_hash FROM audit_trail ORDER BY seq DESC LIMIT 1").get();
    const prevHash = last?.entry_hash || "GENESIS";
    const payload = `${prevHash}|${id}|${trustTier}|${action}|${actor}|${detailJson}|${createdAt}`;
    const entryHash = createHash("sha256").update(payload).digest("hex");
    db.prepare(`
      INSERT INTO audit_trail (id, trust_tier, action, actor, detail_json, prev_hash, entry_hash, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(id, trustTier, action, actor, detailJson, prevHash, entryHash, createdAt);
    db.exec("COMMIT");
    return { id, trustTier, action, actor, prevHash, entryHash, createdAt };
  } catch (err) {
    try { db.exec("ROLLBACK"); } catch {}
    throw err;
  }
}

export function verifyAuditChain(limit = 0) {
  const db = getMemoryDb();
  const maxRows = Number(limit) > 0 ? Number(limit) : Infinity;
  const stmt = db.prepare(
    "SELECT seq, prev_hash, entry_hash, (prev_hash || '|' || id || '|' || trust_tier || '|' || action || '|' || actor || '|' || detail_json || '|' || created_at) AS payload FROM audit_trail WHERE seq > ? ORDER BY seq ASC LIMIT ?"
  );
  let lastSeq = 0;
  let checked = 0;
  let expectedPrev = "GENESIS";
  while (checked < maxRows) {
    const batchSize = Math.min(1000, maxRows - checked);
    const rows = stmt.all(lastSeq, batchSize);
    if (!rows.length) break;
    const native = nativeVerifyAuditBatch(rows, expectedPrev);
    if (!native?.valid) {
      return {
        valid: false,
        brokenAtSeq: native?.brokenAtSeq ?? rows[0].seq,
        reason: native?.reasonCode === 1 ? "prev_hash mismatch" : "entry_hash mismatch"
      };
    }
    expectedPrev = native.headHash;
    lastSeq = rows[rows.length - 1].seq;
    checked += native.verified;
    if (rows.length < batchSize) break;
  }
  const remaining = maxRows < Infinity && Boolean(db.prepare("SELECT 1 FROM audit_trail WHERE seq > ? LIMIT 1").get(lastSeq));
  return { valid: true, count: checked, headHash: expectedPrev, truncated: remaining };
}

export function listAuditEntries({ limit = 100, actionPrefix = "" } = {}) {
  const db = getMemoryDb();
  const max = Math.max(1, Math.min(Number(limit) || 100, 500));
  const prefix = String(actionPrefix || "");
  const rows = db.prepare(`
    SELECT seq, id, trust_tier, action, actor, detail_json, prev_hash, entry_hash, created_at
    FROM audit_trail
    WHERE (? = '' OR substr(action, 1, length(?)) = ?)
    ORDER BY seq DESC
    LIMIT ?
  `).all(prefix, prefix, prefix, max);
  return rows.map(row => {
    let detail = {};
    try { detail = JSON.parse(row.detail_json || "{}"); } catch {}
    return {
      seq: row.seq, id: row.id, trustTier: row.trust_tier, action: row.action,
      actor: row.actor, detail, prevHash: row.prev_hash, entryHash: row.entry_hash,
      createdAt: row.created_at
    };
  });
}

export function recordStrategyOutcome({ errorClass, strategyId, success, latencyMs = 0, lastError = "" }) {
  const db = getMemoryDb();
  const now = new Date().toISOString();
  const existing = db.prepare("SELECT * FROM strategy_outcomes WHERE error_class = ? AND strategy_id = ?").get(errorClass, strategyId);
  if (!existing) {
    db.prepare(`
      INSERT INTO strategy_outcomes (error_class, strategy_id, success_count, failure_count, avg_latency_ms, last_error, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(errorClass, strategyId, success ? 1 : 0, success ? 0 : 1, latencyMs, String(lastError || "").slice(0, 500), now);
    return;
  }
  const totalPrev = existing.success_count + existing.failure_count;
  const newAvg = (existing.avg_latency_ms * totalPrev + latencyMs) / (totalPrev + 1);
  db.prepare(`
    UPDATE strategy_outcomes
    SET success_count = ?, failure_count = ?, avg_latency_ms = ?, last_error = ?, updated_at = ?
    WHERE error_class = ? AND strategy_id = ?
  `).run(
    existing.success_count + (success ? 1 : 0),
    existing.failure_count + (success ? 0 : 1),
    newAvg,
    success ? existing.last_error : String(lastError || "").slice(0, 500),
    now,
    errorClass,
    strategyId
  );
}

export function getRankedStrategies(errorClass) {
  const db = getMemoryDb();
  return db.prepare(`
    SELECT *,
      CASE WHEN (success_count + failure_count) = 0 THEN 0.5
           ELSE CAST(success_count AS REAL) / (success_count + failure_count) END AS win_rate
    FROM strategy_outcomes
    WHERE error_class = ?
    ORDER BY win_rate DESC, avg_latency_ms ASC
  `).all(errorClass);
}

function serializeTraceJson(rawValue, fallbackObj = {}) {
  let parsed = fallbackObj;
  if (typeof rawValue === "string") {
    const trimmed = rawValue.trim();
    if (trimmed) {
      try { parsed = JSON.parse(trimmed); } catch { parsed = { raw: trimmed }; }
    }
  } else if (rawValue && typeof rawValue === "object") {
    parsed = rawValue;
  }
  const redacted = redactSecrets(parsed);
  return { parsed: redacted, json: JSON.stringify(redacted) };
}

function rowToTaskTrace(row) {
  let verification = {};
  let recovery = {};
  try { verification = JSON.parse(row.verification_json || "{}"); } catch {}
  try { recovery = JSON.parse(row.recovery_json || "{}"); } catch {}
  return {
    id: row.id,
    missionId: row.mission_id,
    agentId: row.agent_id,
    taskId: row.task_id,
    toolCallId: row.tool_call_id,
    ts: row.ts,
    riskLevel: row.risk_level,
    approvalRef: row.approval_ref,
    inputSummary: row.input_summary,
    outputSummary: row.output_summary,
    verification,
    verificationJson: row.verification_json,
    errorInfo: row.error_info,
    recovery,
    recoveryJson: row.recovery_json
  };
}

export function recordTaskTrace(trace = {}) {
  const db = getMemoryDb();
  const id = String(trace.id || randomUUID()).slice(0, 128);
  const missionId = String(trace.missionId ?? trace.mission_id ?? "").trim().slice(0, 128);
  const agentId = String(trace.agentId ?? trace.agent_id ?? "").trim().slice(0, 128);
  const taskId = String(trace.taskId ?? trace.task_id ?? "").trim().slice(0, 128);
  const toolCallId = String(trace.toolCallId ?? trace.tool_call_id ?? "").trim().slice(0, 128);
  const ts = String(trace.ts || new Date().toISOString()).slice(0, 64);
  const riskLevel = String(trace.riskLevel ?? trace.risk_level ?? "L0").trim().toUpperCase().slice(0, 16);
  const approvalRef = String(redactSecrets(String(trace.approvalRef ?? trace.approval_ref ?? ""))).trim().slice(0, 256);
  const inputSummary = String(redactSecrets(String(trace.inputSummary ?? trace.input_summary ?? ""))).slice(0, 4000);
  const outputSummary = String(redactSecrets(String(trace.outputSummary ?? trace.output_summary ?? ""))).slice(0, 4000);
  const errorInfo = String(redactSecrets(String(trace.errorInfo ?? trace.error_info ?? ""))).slice(0, 4000);
  const ver = serializeTraceJson(trace.verification ?? trace.verificationJson ?? trace.verification_json, {});
  const rec = serializeTraceJson(trace.recovery ?? trace.recoveryJson ?? trace.recovery_json, {});

  db.prepare(`
    INSERT INTO task_traces (
      id, mission_id, agent_id, task_id, tool_call_id, ts, risk_level,
      approval_ref, input_summary, output_summary, verification_json, error_info, recovery_json
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    id, missionId, agentId, taskId, toolCallId, ts, riskLevel,
    approvalRef, inputSummary, outputSummary, ver.json, errorInfo, rec.json
  );

  return rowToTaskTrace(db.prepare("SELECT * FROM task_traces WHERE id = ?").get(id));
}

export function listTaskTraces(filters = {}) {
  const db = getMemoryDb();
  const missionId = String(filters.missionId ?? filters.mission_id ?? "").trim();
  const agentId = String(filters.agentId ?? filters.agent_id ?? "").trim();
  const taskId = String(filters.taskId ?? filters.task_id ?? "").trim();
  const riskLevel = String(filters.riskLevel ?? filters.risk_level ?? "").trim().toUpperCase();
  const safeLimit = Math.max(1, Math.min(Number(filters.limit) || 100, 1000));

  const clauses = [];
  const params = [];
  if (missionId) { clauses.push("mission_id = ?"); params.push(missionId); }
  if (agentId) { clauses.push("agent_id = ?"); params.push(agentId); }
  if (taskId) { clauses.push("task_id = ?"); params.push(taskId); }
  if (riskLevel) { clauses.push("risk_level = ?"); params.push(riskLevel); }

  const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
  params.push(safeLimit);
  return db.prepare(`
    SELECT * FROM task_traces
    ${where}
    ORDER BY ts DESC, rowid DESC
    LIMIT ?
  `).all(...params).map(rowToTaskTrace);
}

function rowToPersonaActivity(row) {
  if (!row) return null;
  let verification = {};
  let metadata = {};
  try { verification = JSON.parse(row.verification_json || "{}"); } catch {}
  try { metadata = JSON.parse(row.metadata_json || "{}"); } catch {}
  return {
    id: row.id,
    personaId: row.persona_id,
    missionId: row.mission_id,
    taskId: row.task_id,
    activityType: row.activity_type,
    toolName: row.tool_name,
    inputSummary: row.input_summary,
    outputSummary: row.output_summary,
    status: row.status,
    verification,
    errorInfo: row.error_info,
    metadata,
    createdAt: row.created_at
  };
}

export function recordPersonaActivity(activity = {}) {
  const db = getMemoryDb();
  const id = String(activity.id || randomUUID()).slice(0, 128);
  const personaId = String(activity.personaId || activity.persona_id || "ULTRON").trim().toUpperCase().slice(0, 32);
  const missionId = String(activity.missionId || activity.mission_id || "").trim().slice(0, 128);
  const taskId = String(activity.taskId || activity.task_id || "").trim().slice(0, 128);
  const activityType = String(activity.activityType || activity.activity_type || "activity").trim().slice(0, 64);
  const toolName = String(activity.toolName || activity.tool_name || "").trim().slice(0, 128);
  const inputSummary = String(redactSecrets(String(activity.inputSummary || activity.input_summary || ""))).slice(0, 2000);
  const outputSummary = String(redactSecrets(String(activity.outputSummary || activity.output_summary || ""))).slice(0, 2000);
  const status = String(activity.status || "").trim().slice(0, 48);
  const errorInfo = String(redactSecrets(String(activity.errorInfo || activity.error_info || ""))).slice(0, 2000);
  const verification = serializeTraceJson(activity.verification || {}, {});
  const metadata = serializeTraceJson(activity.metadata || {}, {});
  const createdAt = String(activity.createdAt || activity.created_at || new Date().toISOString()).slice(0, 64);

  db.prepare(`
    INSERT INTO persona_activity (
      id, persona_id, mission_id, task_id, activity_type, tool_name,
      input_summary, output_summary, status, verification_json, error_info,
      metadata_json, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    id, personaId, missionId, taskId, activityType, toolName,
    inputSummary, outputSummary, status, verification.json, errorInfo,
    metadata.json, createdAt
  );
  return rowToPersonaActivity(db.prepare("SELECT * FROM persona_activity WHERE id = ?").get(id));
}

export function listPersonaActivity(filters = {}) {
  const db = getMemoryDb();
  const personaId = String(filters.personaId || filters.persona_id || "").trim().toUpperCase();
  const missionId = String(filters.missionId || filters.mission_id || "").trim();
  const taskId = String(filters.taskId || filters.task_id || "").trim();
  const activityType = String(filters.activityType || filters.activity_type || "").trim();
  const limit = Math.max(1, Math.min(Number(filters.limit) || 100, 1000));
  const clauses = [];
  const params = [];
  if (personaId) { clauses.push("persona_id = ?"); params.push(personaId); }
  if (missionId) { clauses.push("mission_id = ?"); params.push(missionId); }
  if (taskId) { clauses.push("task_id = ?"); params.push(taskId); }
  if (activityType) { clauses.push("activity_type = ?"); params.push(activityType); }
  params.push(limit);
  const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
  return db.prepare(`
    SELECT * FROM persona_activity
    ${where}
    ORDER BY created_at DESC, rowid DESC
    LIMIT ?
  `).all(...params).map(rowToPersonaActivity);
}

function rowToAgentRuntimeState(row) {
  if (!row) return null;
  let canonicalRoles = [];
  let checks = {};
  try { canonicalRoles = JSON.parse(row.canonical_roles_json || "[]"); } catch {}
  try { checks = JSON.parse(row.checks_json || "{}"); } catch {}
  return {
    agentId: row.agent_id,
    displayName: row.display_name,
    role: row.role,
    canonicalRoles: Array.isArray(canonicalRoles) ? canonicalRoles : [],
    memoryScope: row.memory_scope,
    runtimeState: row.runtime_state,
    healthStatus: row.health_status,
    currentMissionId: row.current_mission_id || "",
    currentTaskId: row.current_task_id || "",
    queueDepth: Number(row.queue_depth || 0),
    checks,
    lastError: row.last_error || "",
    lastHeartbeatAt: row.last_heartbeat_at || "",
    updatedAt: row.updated_at
  };
}

export function upsertAgentRuntimeState(entry = {}) {
  const db = getMemoryDb();
  const agentId = String(entry.agentId || entry.id || "").trim().toUpperCase().slice(0, 64);
  if (!agentId) throw new Error("agentId is required for runtime state persistence.");
  const now = new Date().toISOString();
  const existing = getAgentRuntimeState(agentId);
  const canonicalRoles = Array.isArray(entry.canonicalRoles)
    ? entry.canonicalRoles
    : (existing?.canonicalRoles || []);
  const checks = serializeTraceJson(entry.checks ?? existing?.checks ?? {}, {});
  const displayName = String(entry.displayName || existing?.displayName || agentId).slice(0, 80);
  const role = String(entry.role || existing?.role || agentId.toLowerCase()).slice(0, 80);
  const memoryScope = String(entry.memoryScope || existing?.memoryScope || `agent_${agentId.toLowerCase()}`).slice(0, 120);
  const runtimeState = String(entry.runtimeState || existing?.runtimeState || "stopped").slice(0, 40);
  const healthStatus = String(entry.healthStatus || existing?.healthStatus || "unknown").slice(0, 40);
  const currentMissionId = String(entry.currentMissionId ?? existing?.currentMissionId ?? "").slice(0, 128);
  const currentTaskId = String(entry.currentTaskId ?? existing?.currentTaskId ?? "").slice(0, 128);
  const queueDepth = Math.max(0, Number(entry.queueDepth ?? existing?.queueDepth ?? 0) || 0);
  const lastError = String(redactSecrets(String(entry.lastError ?? existing?.lastError ?? ""))).slice(0, 2000);
  const lastHeartbeatAt = String(entry.lastHeartbeatAt || now).slice(0, 64);

  db.prepare(`
    INSERT INTO agent_runtime_states (
      agent_id, display_name, role, canonical_roles_json, memory_scope,
      runtime_state, health_status, current_mission_id, current_task_id,
      queue_depth, checks_json, last_error, last_heartbeat_at, updated_at
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(agent_id) DO UPDATE SET
      display_name=excluded.display_name,
      role=excluded.role,
      canonical_roles_json=excluded.canonical_roles_json,
      memory_scope=excluded.memory_scope,
      runtime_state=excluded.runtime_state,
      health_status=excluded.health_status,
      current_mission_id=excluded.current_mission_id,
      current_task_id=excluded.current_task_id,
      queue_depth=excluded.queue_depth,
      checks_json=excluded.checks_json,
      last_error=excluded.last_error,
      last_heartbeat_at=excluded.last_heartbeat_at,
      updated_at=excluded.updated_at
  `).run(
    agentId, displayName, role, JSON.stringify(canonicalRoles), memoryScope,
    runtimeState, healthStatus, currentMissionId, currentTaskId,
    queueDepth, checks.json, lastError, lastHeartbeatAt, now
  );
  return getAgentRuntimeState(agentId);
}

export function getAgentRuntimeState(agentId) {
  const db = getMemoryDb();
  const id = String(agentId || "").trim().toUpperCase();
  if (!id) return null;
  return rowToAgentRuntimeState(db.prepare("SELECT * FROM agent_runtime_states WHERE agent_id = ?").get(id));
}

export function listAgentRuntimeStates() {
  const db = getMemoryDb();
  return db.prepare("SELECT * FROM agent_runtime_states ORDER BY agent_id ASC").all().map(rowToAgentRuntimeState);
}

function rowToAgentMessage(row) {
  let payload = {};
  try { payload = JSON.parse(row.payload_json || "{}"); } catch {}
  return {
    id: row.id,
    mission_id: row.mission_id,
    source_agent: row.source_agent,
    target_agent: row.target_agent,
    event: row.event,
    task_id: row.task_id,
    status: row.status,
    artifact_ref: row.artifact_ref,
    payload,
    created_at: row.created_at
  };
}

export function appendAgentMessage(msg = {}) {
  const db = getMemoryDb();
  const id = String(msg.id || randomUUID()).slice(0, 128);
  const missionId = String(msg.mission_id ?? msg.missionId ?? "").trim().slice(0, 128);
  const sourceAgent = String(msg.source_agent ?? msg.sourceAgent ?? "ULTRON").trim().toUpperCase().slice(0, 64);
  const targetAgent = String(msg.target_agent ?? msg.targetAgent ?? "ULTRON").trim().toUpperCase().slice(0, 64);
  const event = String(msg.event || "MESSAGE").trim().toUpperCase().slice(0, 80);
  const taskId = String(msg.task_id ?? msg.taskId ?? "").trim().slice(0, 128);
  const status = String(msg.status || "").trim().slice(0, 48);
  const artifactRef = String(redactSecrets(String(msg.artifact_ref ?? msg.artifactRef ?? ""))).trim().slice(0, 256);
  const payload = serializeTraceJson(msg.payload ?? {}, {});
  const createdAt = String(msg.created_at ?? msg.createdAt ?? new Date().toISOString()).slice(0, 64);

  db.prepare(`
    INSERT INTO agent_messages (
      id, mission_id, source_agent, target_agent, event,
      task_id, status, artifact_ref, payload_json, created_at
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(id, missionId, sourceAgent, targetAgent, event, taskId, status, artifactRef, payload.json, createdAt);

  return rowToAgentMessage(db.prepare("SELECT * FROM agent_messages WHERE id = ?").get(id));
}

export function listAgentMessages(filters = {}) {
  const db = getMemoryDb();
  const missionId = String(filters.mission_id ?? filters.missionId ?? "").trim();
  const agentId = String(filters.agent_id ?? filters.agentId ?? "").trim().toUpperCase();
  const safeLimit = Math.max(1, Math.min(Number(filters.limit) || 100, 500));
  const clauses = [];
  const params = [];
  if (missionId) {
    clauses.push("mission_id = ?");
    params.push(missionId);
  }
  if (agentId) {
    clauses.push("(source_agent = ? OR target_agent = ?)");
    params.push(agentId, agentId);
  }
  const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
  params.push(safeLimit);
  return db.prepare(`
    SELECT * FROM agent_messages
    ${where}
    ORDER BY created_at DESC, rowid DESC
    LIMIT ?
  `).all(...params).map(rowToAgentMessage);
}

function rowToAgentConversation(row) {
  let meta = {};
  try { meta = JSON.parse(row.meta_json || "{}"); } catch {}
  return {
    id: row.id,
    agentId: row.agent_id,
    role: row.role,
    content: row.content,
    topic: row.topic || "",
    language: row.language || "auto",
    source: row.source || "chat",
    meta,
    createdAt: row.created_at
  };
}

export function appendAgentConversationMessage({
  id = randomUUID(),
  agentId = "ULTRON",
  role = "user",
  content = "",
  topic = "",
  language = "auto",
  source = "chat",
  meta = {},
  createdAt = new Date().toISOString()
} = {}) {
  const db = getMemoryDb();
  const cleanAgent = String(agentId || "ULTRON").trim().toUpperCase().slice(0, 32);
  const cleanRole = ["user", "assistant", "system"].includes(String(role || "").toLowerCase())
    ? String(role).toLowerCase()
    : "user";
  const safeContent = String(redactSecrets(String(content || ""))).slice(0, 16000);
  if (!safeContent.trim()) return null;
  const serializedMeta = serializeTraceJson(meta ?? {}, {});
  db.prepare(`
    INSERT INTO agent_conversations (id, agent_id, role, content, topic, language, source, meta_json, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    String(id).slice(0, 128),
    cleanAgent,
    cleanRole,
    safeContent,
    String(topic || "").slice(0, 160),
    String(language || "auto").slice(0, 24),
    String(source || "chat").slice(0, 48),
    serializedMeta.json,
    String(createdAt).slice(0, 64)
  );
  return rowToAgentConversation(db.prepare("SELECT * FROM agent_conversations WHERE id = ?").get(String(id).slice(0, 128)));
}

export function listAgentConversationMessages(agentId, { limit = 50 } = {}) {
  const db = getMemoryDb();
  const cleanAgent = String(agentId || "ULTRON").trim().toUpperCase();
  const safeLimit = Math.max(1, Math.min(Number(limit) || 50, 200));
  const rows = db.prepare(`
    SELECT * FROM agent_conversations
    WHERE agent_id = ?
    ORDER BY created_at DESC, rowid DESC
    LIMIT ?
  `).all(cleanAgent, safeLimit).map(rowToAgentConversation);
  return rows.reverse();
}

export function clearAgentConversationMessages(agentId) {
  const db = getMemoryDb();
  const cleanAgent = String(agentId || "ULTRON").trim().toUpperCase();
  const res = db.prepare("DELETE FROM agent_conversations WHERE agent_id = ?").run(cleanAgent);
  db.prepare("DELETE FROM agent_conversation_summaries WHERE agent_id = ?").run(cleanAgent);
  return { ok: true, agentId: cleanAgent, deleted: Number(res?.changes || 0) };
}

export function countAgentConversationMessages(agentId) {
  const db = getMemoryDb();
  const cleanAgent = String(agentId || "ULTRON").trim().toUpperCase();
  return Number(db.prepare("SELECT COUNT(*) AS c FROM agent_conversations WHERE agent_id = ?").get(cleanAgent)?.c || 0);
}

export function listOlderAgentConversationMessages(agentId, { skipRecent = 12, limit = 40 } = {}) {
  const db = getMemoryDb();
  const cleanAgent = String(agentId || "ULTRON").trim().toUpperCase();
  const rows = db.prepare(`
    SELECT * FROM agent_conversations
    WHERE agent_id = ?
    ORDER BY created_at DESC, rowid DESC
    LIMIT ? OFFSET ?
  `).all(cleanAgent, Math.max(1, Math.min(Number(limit) || 40, 200)), Math.max(0, Number(skipRecent) || 0)).map(rowToAgentConversation);
  return rows.reverse();
}

export function getConversationSummary(agentId) {
  const db = getMemoryDb();
  const row = db.prepare("SELECT * FROM agent_conversation_summaries WHERE agent_id = ?").get(String(agentId || "ULTRON").trim().toUpperCase());
  return row ? { agentId: row.agent_id, summary: row.summary, coveredCount: Number(row.covered_count || 0), lastMessageAt: row.last_message_at || "", updatedAt: row.updated_at || "" } : null;
}

export function upsertConversationSummary(agentId, { summary = "", coveredCount = 0, lastMessageAt = "" } = {}) {
  const db = getMemoryDb();
  const cleanAgent = String(agentId || "ULTRON").trim().toUpperCase();
  const safeSummary = String(redactSecrets(String(summary || ""))).slice(0, 1200);
  const now = new Date().toISOString();
  db.prepare(`
    INSERT INTO agent_conversation_summaries (agent_id, summary, covered_count, last_message_at, updated_at)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(agent_id) DO UPDATE SET
      summary = excluded.summary,
      covered_count = excluded.covered_count,
      last_message_at = excluded.last_message_at,
      updated_at = excluded.updated_at
  `).run(cleanAgent, safeSummary, Number(coveredCount) || 0, String(lastMessageAt || ""), now);
  return getConversationSummary(cleanAgent);
}

export function upsertAgentSession({ sessionId = "default", agentId = "ULTRON", source = "router", reason = "", updatedAt = new Date().toISOString() } = {}) {
  const db = getMemoryDb();
  const key = String(sessionId || "default").trim().slice(0, 64) || "default";
  const cleanAgent = String(agentId || "ULTRON").trim().toUpperCase().slice(0, 32);
  db.prepare(`
    INSERT INTO agent_sessions (session_id, agent_id, source, reason, updated_at)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(session_id) DO UPDATE SET
      agent_id = excluded.agent_id,
      source = excluded.source,
      reason = excluded.reason,
      updated_at = excluded.updated_at
  `).run(key, cleanAgent, String(source || "router").slice(0, 48), String(reason || "").slice(0, 240), String(updatedAt));
  return { sessionId: key, agentId: cleanAgent, source: String(source || "router"), reason: String(reason || ""), updatedAt: String(updatedAt) };
}

export function getAgentSession(sessionId = "default") {
  const db = getMemoryDb();
  const key = String(sessionId || "default").trim().slice(0, 64) || "default";
  const row = db.prepare("SELECT * FROM agent_sessions WHERE session_id = ?").get(key);
  return row ? { sessionId: row.session_id, agentId: row.agent_id, source: row.source, reason: row.reason, updatedAt: row.updated_at } : null;
}

export function deleteAgentSession(sessionId = "default") {
  const db = getMemoryDb();
  const key = String(sessionId || "default").trim().slice(0, 64) || "default";
  db.prepare("DELETE FROM agent_sessions WHERE session_id = ?").run(key);
  return { ok: true, sessionId: key };
}

export function getAgentConversationStats() {
  const db = getMemoryDb();
  const rows = db.prepare(`
    SELECT agent_id, COUNT(*) AS message_count, MAX(created_at) AS last_message_at
    FROM agent_conversations
    GROUP BY agent_id
  `).all();
  const stats = {};
  for (const r of rows) {
    stats[r.agent_id] = {
      messageCount: Number(r.message_count || 0),
      lastMessageAt: r.last_message_at || ""
    };
  }
  return stats;
}

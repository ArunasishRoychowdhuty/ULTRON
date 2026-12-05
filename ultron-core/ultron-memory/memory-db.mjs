import fs from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { DATA_ROOT, DB_PATH, isPidAlive, readJson, writeJson } from "./store.mjs";

export const MEMORY_TIERS = ["personal", "episodic", "semantic", "procedural", "failure"];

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
      mode TEXT NOT NULL DEFAULT 'supervised',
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

    CREATE TABLE IF NOT EXISTS mission_leases (
      mission_id TEXT PRIMARY KEY,
      lease_token TEXT NOT NULL,
      owner_pid INTEGER NOT NULL,
      acquired_at TEXT NOT NULL,
      heartbeat_at TEXT NOT NULL,
      expires_at TEXT NOT NULL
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
  syncJson = true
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

export async function deleteMemoryRecord(id, { syncJson = true } = {}) {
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

const BILINGUAL_SYNONYM_GROUPS = [
  ["job", "jobs", "career", "hiring", "vacancy", "role", "জব", "চাকরি", "চাকরী", "কাজ"],
  ["profile", "resume", "cv", "bio", "portfolio", "প্রোফাইল", "সিভি", "রেজুমে"],
  ["skill", "skills", "experience", "tech", "স্কিল", "দক্ষতা", "অভিজ্ঞতা"],
  ["browser", "web", "website", "chrome", "edge", "ব্রাউজার", "ওয়েব", "ওয়েব", "সাইট"],
  ["laptop", "pc", "computer", "windows", "system", "ল্যাপটপ", "পিসি", "কম্পিউটার", "উইন্ডোজ"],
  ["audio", "sound", "volume", "mic", "voice", "সাউন্ড", "ভলিউম", "শব্দ", "ভয়েস", "ভয়েস"],
  ["file", "folder", "document", "downloads", "desktop", "ফাইল", "ফোল্ডার", "ডকুমেন্ট"],
  ["memory", "remember", "note", "preference", "মেমরি", "মেমোরি", "মনে", "পছন্দ"]
];

function expandBilingualTerms(text) {
  const norm = String(text || "").normalize("NFKC").toLowerCase();
  const extra = [];
  for (const group of BILINGUAL_SYNONYM_GROUPS) {
    if (group.some(term => norm.includes(term))) {
      extra.push(...group);
    }
  }
  return extra.length ? norm + " " + extra.join(" ") : norm;
}

function buildSemanticVector(text) {
  const expanded = expandBilingualTerms(text);
  const vec = new Map();
  const tokens = expanded.split(/[^\p{L}\p{M}\p{N}_]+/u).filter(t => t.length >= 2);
  for (const tok of tokens) {
    vec.set("w:" + tok, (vec.get("w:" + tok) || 0) + 2.0);
    if (tok.length >= 3) {
      for (let i = 0; i <= tok.length - 3; i++) {
        const g = "g:" + tok.slice(i, i + 3);
        vec.set(g, (vec.get(g) || 0) + 0.6);
      }
    }
  }
  return vec;
}

function cosineSimilarity(vecA, vecB) {
  if (!vecA.size || !vecB.size) return 0;
  let dot = 0, normA = 0, normB = 0;
  for (const [k, v] of vecA.entries()) {
    normA += v * v;
    const bv = vecB.get(k);
    if (bv) dot += v * bv;
  }
  for (const v of vecB.values()) normB += v * v;
  if (!normA || !normB) return 0;
  return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}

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
    const qVec = buildSemanticVector(cleanQuery);
    if (qVec.size > 0) {
      const seenIds = new Set(items.map(x => x.id));
      const candidates = listMemories({ tier, limit: 250 });
      const scored = [];
      for (const c of candidates) {
        if (seenIds.has(c.id)) continue;
        const docText = [c.text, c.category, c.rootCause, c.verifiedFix, (c.tags || []).join(" ")].filter(Boolean).join(" ");
        const sim = cosineSimilarity(qVec, buildSemanticVector(docText));
        if (sim >= 0.14) {
          scored.push({ ...c, score: +sim.toFixed(4), matchType: "semantic" });
        }
      }
      scored.sort((a, b) => b.score - a.score);
      const needed = safeLimit - items.length;
      if (scored.length) {
        items.push(...scored.slice(0, needed));
        usedSemantic = true;
      }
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
  const stmt = db.prepare("SELECT * FROM audit_trail WHERE seq > ? ORDER BY seq ASC LIMIT ?");
  let lastSeq = 0;
  let checked = 0;
  let expectedPrev = "GENESIS";
  while (checked < maxRows) {
    const batchSize = Math.min(1000, maxRows - checked);
    const rows = stmt.all(lastSeq, batchSize);
    if (!rows.length) break;
    for (const row of rows) {
      if (row.prev_hash !== expectedPrev) return { valid: false, brokenAtSeq: row.seq, reason: "prev_hash mismatch" };
      const payload = `${row.prev_hash}|${row.id}|${row.trust_tier}|${row.action}|${row.actor}|${row.detail_json}|${row.created_at}`;
      const recomputed = createHash("sha256").update(payload).digest("hex");
      if (recomputed !== row.entry_hash) return { valid: false, brokenAtSeq: row.seq, reason: "entry_hash mismatch" };
      expectedPrev = row.entry_hash;
      lastSeq = row.seq;
      checked++;
    }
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

export function acquireMissionLease(missionId, leaseToken, ttlMs = 120_000) {
  const db = getMemoryDb();
  const id = String(missionId || "").trim();
  const token = String(leaseToken || "").trim();
  if (!id || !token) throw new Error("missionId and leaseToken are required for mission lease.");
  const ttl = Math.max(5_000, Math.min(Number(ttlMs) || 120_000, 3_600_000));
  const nowMs = Date.now();
  const now = new Date(nowMs).toISOString();
  const expiresAt = new Date(nowMs + ttl).toISOString();

  db.exec("BEGIN IMMEDIATE");
  try {
    const existing = db.prepare("SELECT * FROM mission_leases WHERE mission_id = ?").get(id);
    if (existing && existing.lease_token !== token) {
      const existingExpMs = Date.parse(existing.expires_at || "");
      const unexpired = Number.isFinite(existingExpMs) && existingExpMs > nowMs;
      const alive = isPidAlive(Number(existing.owner_pid));
      if (unexpired && alive) {
        db.exec("ROLLBACK");
        return {
          acquired: false,
          missionId: id,
          ownerPid: Number(existing.owner_pid),
          acquiredAt: existing.acquired_at,
          expiresAt: existing.expires_at
        };
      }
    }
    db.prepare(`
      INSERT OR REPLACE INTO mission_leases (mission_id, lease_token, owner_pid, acquired_at, heartbeat_at, expires_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(id, token, process.pid, now, now, expiresAt);
    db.exec("COMMIT");
    return {
      acquired: true,
      missionId: id,
      leaseToken: token,
      ownerPid: process.pid,
      acquiredAt: now,
      expiresAt
    };
  } catch (err) {
    try { db.exec("ROLLBACK"); } catch {}
    throw err;
  }
}

export function renewMissionLease(missionId, leaseToken, ttlMs = 120_000) {
  const db = getMemoryDb();
  const ttl = Math.max(5_000, Math.min(Number(ttlMs) || 120_000, 3_600_000));
  const nowMs = Date.now();
  const res = db.prepare(`
    UPDATE mission_leases
    SET heartbeat_at = ?, expires_at = ?
    WHERE mission_id = ? AND lease_token = ?
  `).run(new Date(nowMs).toISOString(), new Date(nowMs + ttl).toISOString(), String(missionId), String(leaseToken));
  return Number(res?.changes || 0) > 0;
}

export function releaseMissionLease(missionId, leaseToken) {
  const db = getMemoryDb();
  const res = db.prepare("DELETE FROM mission_leases WHERE mission_id = ? AND lease_token = ?")
    .run(String(missionId), String(leaseToken));
  return Number(res?.changes || 0) > 0;
}

export function getMissionLease(missionId) {
  const db = getMemoryDb();
  return db.prepare("SELECT * FROM mission_leases WHERE mission_id = ?").get(String(missionId)) || null;
}

import { randomUUID } from "node:crypto";
import { getMemoryDb } from "../../Ultrons.Memory/store/memory-db.mjs";
import { appendAuditEntry } from "../../Ultrons.Memory/store/memory-db.mjs";

export const AUTONOMY_LEVELS = Object.freeze({
  L0_OBSERVE: 0,
  L1_SANDBOX: 1,
  L2_AUTO_REVERSIBLE: 2,
  L3_AUTO_SNAPSHOT: 3,
  L4_PRIVILEGED: 4
});

export const BLAST_RADIUS = Object.freeze({
  PROCESS: 0,
  WORKSPACE: 1,
  PROJECT: 2,
  HOME: 3,
  SYSTEM: 4
});

export const MISSION_LEASE_LIMITS = Object.freeze({
  maxLevel: AUTONOMY_LEVELS.L2_AUTO_REVERSIBLE,
  maxTtlSeconds: 1800,
  maxActions: 40,
  minTtlSeconds: 60,
  minActions: 1
});

// Only operations whose effects are narrow and readily reversible are eligible.
// Shell, packages, privileged services, form submission, desktop input and HOME writes
// are deliberately excluded until their sandbox/snapshot/rollback contracts are proven.
export const MISSION_LEASE_CLASSES = Object.freeze({
  "app.launch": Object.freeze({
    level: AUTONOMY_LEVELS.L2_AUTO_REVERSIBLE,
    blast: BLAST_RADIUS.PROCESS,
    tools: Object.freeze(["launch_app"])
  }),
  "desktop.window.focus": Object.freeze({
    level: AUTONOMY_LEVELS.L2_AUTO_REVERSIBLE,
    blast: BLAST_RADIUS.PROCESS,
    tools: Object.freeze(["linux_focus"])
  }),
  "desktop.window.manage": Object.freeze({
    level: AUTONOMY_LEVELS.L2_AUTO_REVERSIBLE,
    blast: BLAST_RADIUS.PROCESS,
    tools: Object.freeze(["linux_manage_window"])
  })
});

const TERMINAL_MISSION_STATES = new Set(["completed", "failed", "cancelled", "blocked"]);
const OWNER_IDENTITY = "owner";

function ensureLeaseTable(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS approval_lease (
      id TEXT PRIMARY KEY,
      mission_id TEXT NOT NULL REFERENCES missions(id) ON DELETE CASCADE,
      classes TEXT NOT NULL,
      autonomy_level INTEGER NOT NULL,
      blast_max INTEGER NOT NULL,
      ttl_s INTEGER NOT NULL,
      budget INTEGER NOT NULL,
      used INTEGER NOT NULL DEFAULT 0,
      owner_identity TEXT NOT NULL,
      created_at TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      revoked_at TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_approval_lease_mission_active
      ON approval_lease(mission_id, revoked_at, expires_at);
  `);
}

function normalizeClasses(classes) {
  if (!Array.isArray(classes) || classes.length < 1 || classes.length > Object.keys(MISSION_LEASE_CLASSES).length) {
    throw new Error("Select between 1 and 3 supported mission action classes.");
  }
  const result = [...new Set(classes.map(value => String(value || "").trim()))];
  for (const name of result) {
    if (!Object.hasOwn(MISSION_LEASE_CLASSES, name)) {
      throw new Error(`Mission action class '${name}' is not eligible for automatic execution.`);
    }
  }
  return result;
}

function actionClassFor(toolName, args = {}) {
  const tool = String(toolName || "").trim();
  const a = args && typeof args === "object" && !Array.isArray(args) ? args : {};
  for (const [name, descriptor] of Object.entries(MISSION_LEASE_CLASSES)) {
    if (!descriptor.tools.includes(tool)) continue;
    if (name === "browser.navigate") {
      const rawUrl = String(a.url || "").trim();
      try {
        const url = new URL(rawUrl);
        if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) return null;
      } catch {
        return null;
      }
    }
    if (name === "desktop.window.manage" && !["minimize", "maximize", "restore", "move_resize"].includes(String(a.action || "").toLowerCase())) {
      return null;
    }
    if (name === "app.launch" && !String(a.app || "").trim()) return null;
    return { name, ...descriptor };
  }
  return null;
}

export function describeMissionLeaseAction(toolName, args = {}) {
  const descriptor = actionClassFor(toolName, args);
  if (!descriptor) return null;
  return {
    class: descriptor.name,
    level: descriptor.level,
    blast: descriptor.blast,
    reversible: true
  };
}

export function grantMissionLease({
  missionId,
  classes,
  ttlSeconds = 1800,
  budget = 40,
  level = "L2",
  actor = "owner",
  ownerIdentity = OWNER_IDENTITY
} = {}) {
  const id = String(missionId || "").trim();
  if (!id) throw new Error("Mission ID is required.");
  const normalizedClasses = normalizeClasses(classes);
  const requestedLevel = String(level || "L2").toUpperCase();
  if (requestedLevel !== "L2" || MISSION_LEASE_LIMITS.maxLevel < AUTONOMY_LEVELS.L2_AUTO_REVERSIBLE) {
    throw new Error("Only L2 reversible mission leases are currently available. L3 requires a verified snapshot/rollback backend; L4 requires a separately configured broker grant.");
  }

  const ttl = Number(ttlSeconds);
  const count = Number(budget);
  if (!Number.isInteger(ttl) || ttl < MISSION_LEASE_LIMITS.minTtlSeconds || ttl > MISSION_LEASE_LIMITS.maxTtlSeconds) {
    throw new Error(`Lease TTL must be ${MISSION_LEASE_LIMITS.minTtlSeconds}–${MISSION_LEASE_LIMITS.maxTtlSeconds} seconds.`);
  }
  if (!Number.isInteger(count) || count < MISSION_LEASE_LIMITS.minActions || count > MISSION_LEASE_LIMITS.maxActions) {
    throw new Error(`Lease action budget must be ${MISSION_LEASE_LIMITS.minActions}–${MISSION_LEASE_LIMITS.maxActions}.`);
  }

  const db = getMemoryDb();
  ensureLeaseTable(db);
  const mission = db.prepare("SELECT id, status FROM missions WHERE id = ?").get(id);
  if (!mission) throw new Error("Mission not found; a lease cannot be granted to an unknown mission.");
  if (TERMINAL_MISSION_STATES.has(String(mission.status || "").toLowerCase())) {
    throw new Error("A lease cannot be granted to a terminal mission.");
  }

  const nowMs = Date.now();
  const createdAt = new Date(nowMs).toISOString();
  const expiresAt = new Date(nowMs + ttl * 1000).toISOString();
  const leaseId = randomUUID();
  const blastMax = Math.max(...normalizedClasses.map(name => MISSION_LEASE_CLASSES[name].blast));
  const safeOwner = String(ownerIdentity || OWNER_IDENTITY).trim().slice(0, 80) || OWNER_IDENTITY;

  db.exec("BEGIN IMMEDIATE");
  try {
    db.prepare("UPDATE approval_lease SET revoked_at = ? WHERE mission_id = ? AND revoked_at IS NULL")
      .run(createdAt, id);
    db.prepare(`
      INSERT INTO approval_lease
        (id, mission_id, classes, autonomy_level, blast_max, ttl_s, budget, used, owner_identity, created_at, expires_at, revoked_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, NULL)
    `).run(
      leaseId,
      id,
      JSON.stringify(normalizedClasses),
      AUTONOMY_LEVELS.L2_AUTO_REVERSIBLE,
      blastMax,
      ttl,
      count,
      safeOwner,
      createdAt,
      expiresAt
    );
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }

  appendAuditEntry({
    trustTier: "L2",
    action: "mission_autonomy_lease_granted",
    actor: String(actor || "owner").slice(0, 64),
    detail: {
      missionId: id,
      leaseId,
      level: "L2",
      classes: normalizedClasses,
      blastMax,
      ttlSeconds: ttl,
      budget: count,
      expiresAt
    }
  });

  return {
    ok: true,
    leaseId,
    missionId: id,
    level: "L2",
    classes: normalizedClasses,
    blastMax,
    ttlSeconds: ttl,
    budget: count,
    used: 0,
    remaining: count,
    createdAt,
    expiresAt,
    revokedAt: null
  };
}

export function consumeMissionLease({ missionId, toolName, args = {}, ownerIdentity = OWNER_IDENTITY } = {}) {
  const id = String(missionId || "").trim();
  if (!id) return { ok: false, reason: "mission_id_required" };
  const descriptor = actionClassFor(toolName, args);
  if (!descriptor) return { ok: false, reason: "action_not_lease_eligible" };

  const db = getMemoryDb();
  ensureLeaseTable(db);
  const now = new Date().toISOString();
  const safeOwner = String(ownerIdentity || OWNER_IDENTITY).trim() || OWNER_IDENTITY;

  db.exec("BEGIN IMMEDIATE");
  try {
    const rows = db.prepare(`
      SELECT id, classes, autonomy_level, blast_max, budget, used, owner_identity, expires_at
      FROM approval_lease
      WHERE mission_id = ? AND revoked_at IS NULL
      ORDER BY created_at DESC
    `).all(id);

    let eligible = null;
    for (const row of rows) {
      if (row.owner_identity !== safeOwner) continue;
      if (!Number.isFinite(Date.parse(row.expires_at)) || Date.parse(row.expires_at) <= Date.now()) continue;
      if (Number(row.used) >= Number(row.budget)) continue;
      let classes;
      try { classes = JSON.parse(row.classes); } catch { continue; }
      if (!Array.isArray(classes) || !classes.includes(descriptor.name)) continue;
      if (Number(row.autonomy_level) < descriptor.level || Number(row.blast_max) < descriptor.blast) continue;
      eligible = row;
      break;
    }

    if (!eligible) {
      db.exec("COMMIT");
      return { ok: false, reason: "no_matching_active_lease", actionClass: descriptor.name };
    }

    const update = db.prepare(`
      UPDATE approval_lease
      SET used = used + 1
      WHERE id = ? AND revoked_at IS NULL AND used < budget AND expires_at > ?
    `).run(eligible.id, now);
    if (Number(update.changes || 0) !== 1) {
      db.exec("ROLLBACK");
      return { ok: false, reason: "lease_race_or_budget_exhausted", actionClass: descriptor.name };
    }
    const current = db.prepare("SELECT used, budget, expires_at FROM approval_lease WHERE id = ?").get(eligible.id);
    db.exec("COMMIT");
    return {
      ok: true,
      reason: "mission_lease_authorized",
      leaseId: eligible.id,
      actionClass: descriptor.name,
      level: "L2",
      used: Number(current.used),
      remaining: Math.max(0, Number(current.budget) - Number(current.used)),
      expiresAt: current.expires_at
    };
  } catch (error) {
    try { db.exec("ROLLBACK"); } catch {}
    throw error;
  }
}

export function revokeMissionLease({ missionId, leaseId = "", actor = "owner" } = {}) {
  const id = String(missionId || "").trim();
  if (!id) throw new Error("Mission ID is required.");
  const db = getMemoryDb();
  ensureLeaseTable(db);
  const revokedAt = new Date().toISOString();
  const result = leaseId
    ? db.prepare("UPDATE approval_lease SET revoked_at = ? WHERE mission_id = ? AND id = ? AND revoked_at IS NULL").run(revokedAt, id, String(leaseId))
    : db.prepare("UPDATE approval_lease SET revoked_at = ? WHERE mission_id = ? AND revoked_at IS NULL").run(revokedAt, id);
  appendAuditEntry({
    trustTier: "L2",
    action: "mission_autonomy_lease_revoked",
    actor: String(actor || "owner").slice(0, 64),
    detail: { missionId: id, leaseId: leaseId || null, revokedCount: Number(result.changes || 0), revokedAt }
  });
  return { ok: true, missionId: id, revokedCount: Number(result.changes || 0), revokedAt };
}

export function getMissionLeaseStatus(missionId) {
  const id = String(missionId || "").trim();
  if (!id) return null;
  const db = getMemoryDb();
  ensureLeaseTable(db);
  const row = db.prepare(`
    SELECT id, mission_id, classes, autonomy_level, blast_max, ttl_s, budget, used, created_at, expires_at, revoked_at
    FROM approval_lease
    WHERE mission_id = ?
    ORDER BY created_at DESC LIMIT 1
  `).get(id);
  if (!row) return null;
  let classes = [];
  try { classes = JSON.parse(row.classes); } catch {}
  const expired = !Number.isFinite(Date.parse(row.expires_at)) || Date.parse(row.expires_at) <= Date.now();
  return {
    leaseId: row.id,
    missionId: row.mission_id,
    classes,
    level: row.autonomy_level,
    ttlSeconds: row.ttl_s,
    budget: row.budget,
    used: row.used,
    remaining: Math.max(0, row.budget - row.used),
    createdAt: row.created_at,
    expiresAt: row.expires_at,
    revokedAt: row.revoked_at,
    active: !row.revoked_at && !expired && row.used < row.budget
  };
}

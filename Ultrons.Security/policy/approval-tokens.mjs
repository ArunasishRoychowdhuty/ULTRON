import fsSync from "node:fs";
import path from "node:path";
import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { DATA_ROOT } from "../../Ultrons.Memory/store/store.mjs";
import { getMemoryDb } from "../../Ultrons.Memory/store/memory-db.mjs";

const TOKEN_PREFIX = "ultok_v1";
const KEY_FILENAME = "approval-hmac.key";
const keyCache = new Map();
const initializedDbs = new WeakSet();

export function canonicalJson(value) {
  if (value === null) return "null";
  const t = typeof value;
  if (t === "boolean" || t === "string") return JSON.stringify(value);
  if (t === "number") return Number.isFinite(value) ? JSON.stringify(value) : "null";
  if (Array.isArray(value)) {
    return "[" + value.map(v => (v === undefined || typeof v === "function" || typeof v === "symbol") ? "null" : canonicalJson(v)).join(",") + "]";
  }
  if (t === "object") {
    const keys = Object.keys(value)
      .filter(k => value[k] !== undefined && typeof value[k] !== "function" && typeof value[k] !== "symbol")
      .sort();
    return "{" + keys.map(k => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(",") + "}";
  }
  return "null";
}

export function computeArgsHash(args = {}) {
  const normalized = (args && typeof args === "object" && !Array.isArray(args)) ? args : {};
  return createHash("sha256").update(canonicalJson(normalized)).digest("hex");
}

function getHmacSecret({ secret = null, dataRoot = DATA_ROOT } = {}) {
  if (secret) return Buffer.from(String(secret), "utf8");
  if (process.env.ULTRON_APPROVAL_SECRET) {
    return Buffer.from(process.env.ULTRON_APPROVAL_SECRET, "utf8");
  }
  const root = path.resolve(dataRoot || DATA_ROOT);
  const cached = keyCache.get(root);
  if (cached) return cached;

  const keyPath = path.join(root, KEY_FILENAME);
  let hexKey = "";
  if (fsSync.existsSync(keyPath)) {
    hexKey = fsSync.readFileSync(keyPath, "utf8").trim();
  }
  if (!/^[a-f0-9]{64,}$/i.test(hexKey)) {
    fsSync.mkdirSync(root, { recursive: true });
    const generated = randomBytes(32).toString("hex");
    const tmp = `${keyPath}.${process.pid}.${randomUUID()}.tmp`;
    try {
      fsSync.writeFileSync(tmp, generated, { encoding: "utf8", mode: 0o600 });
      try {
        fsSync.linkSync(tmp, keyPath);
      } catch (err) {
        if (err?.code !== "EEXIST") throw err;
      }
      hexKey = fsSync.readFileSync(keyPath, "utf8").trim();
    } finally {
      try { fsSync.rmSync(tmp, { force: true }); } catch {}
    }
  }
  const buf = Buffer.from(hexKey, "hex");
  keyCache.set(root, buf);
  return buf;
}

function ensureTokenTable(db) {
  if (initializedDbs.has(db)) return;
  db.exec(`
    CREATE TABLE IF NOT EXISTS approval_token_consumptions (
      operation_id TEXT PRIMARY KEY,
      token_hash TEXT NOT NULL UNIQUE,
      tool TEXT NOT NULL,
      args_hash TEXT NOT NULL,
      mission_id TEXT NOT NULL DEFAULT '',
      owner_identity TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      consumed_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_approval_token_expires ON approval_token_consumptions(expires_at);
  `);
  initializedDbs.add(db);
}

function signPayload(payloadB64, key) {
  return createHmac("sha256", key).update(`${TOKEN_PREFIX}.${payloadB64}`).digest("base64url");
}

function extractTokenString(token) {
  if (typeof token === "string") return token.trim();
  if (token && typeof token === "object" && typeof token.token === "string") return token.token.trim();
  return "";
}

export function issueApprovalToken({
  tool,
  canonicalTool = "",
  args = {},
  operationId = randomUUID(),
  missionId = "",
  ttlMs = 300_000,
  expiresAt = null,
  ownerIdentity = "owner",
  secret = null,
  dataRoot = DATA_ROOT
} = {}) {
  const resolvedTool = String(canonicalTool || tool || "").trim();
  if (!resolvedTool) throw new Error("Approval token requires a tool name.");
  const resolvedOwner = String(ownerIdentity || "").trim();
  if (!resolvedOwner) throw new Error("Approval token requires ownerIdentity.");
  const resolvedOpId = String(operationId || "").trim();
  if (!resolvedOpId) throw new Error("Approval token requires operationId.");

  let expMs;
  if (expiresAt !== null && expiresAt !== undefined) {
    expMs = typeof expiresAt === "number" ? expiresAt : Date.parse(String(expiresAt));
    if (!Number.isFinite(expMs)) throw new Error("Invalid expiresAt for approval token.");
  } else {
    const ttl = Number.isFinite(Number(ttlMs)) ? Number(ttlMs) : 300_000;
    expMs = Date.now() + ttl;
  }

  const claims = {
    v: 1,
    tool: resolvedTool,
    argsHash: computeArgsHash(args),
    operationId: resolvedOpId,
    missionId: String(missionId || "").trim(),
    expiresAt: new Date(expMs).toISOString(),
    ownerIdentity: resolvedOwner,
    issuedAt: new Date().toISOString()
  };

  const payloadB64 = Buffer.from(canonicalJson(claims), "utf8").toString("base64url");
  const key = getHmacSecret({ secret, dataRoot });
  const sigB64 = signPayload(payloadB64, key);
  return {
    token: `${TOKEN_PREFIX}.${payloadB64}.${sigB64}`,
    ...claims
  };
}

function validateTokenClaims({
  token,
  tool,
  canonicalTool = "",
  args = {},
  operationId = null,
  missionId = "",
  ownerIdentity = "owner",
  secret = null,
  dataRoot = DATA_ROOT
} = {}) {
  const rawToken = extractTokenString(token);
  if (!rawToken) return { ok: false, valid: false, reason: "missing_token" };

  const parts = rawToken.split(".");
  if (parts.length !== 3 || parts[0] !== TOKEN_PREFIX || !parts[1] || !parts[2]) {
    return { ok: false, valid: false, reason: "malformed_token" };
  }
  const [, payloadB64, sigB64] = parts;

  const key = getHmacSecret({ secret, dataRoot });
  const expectedSig = signPayload(payloadB64, key);
  const sigBuf = Buffer.from(sigB64, "base64url");
  const expBuf = Buffer.from(expectedSig, "base64url");
  if (sigBuf.length !== expBuf.length || !timingSafeEqual(sigBuf, expBuf)) {
    return { ok: false, valid: false, reason: "invalid_signature" };
  }

  let claims;
  try {
    claims = JSON.parse(Buffer.from(payloadB64, "base64url").toString("utf8"));
  } catch {
    return { ok: false, valid: false, reason: "malformed_payload" };
  }
  if (
    !claims ||
    claims.v !== 1 ||
    typeof claims.tool !== "string" ||
    typeof claims.argsHash !== "string" ||
    typeof claims.operationId !== "string" ||
    typeof claims.expiresAt !== "string" ||
    typeof claims.ownerIdentity !== "string"
  ) {
    return { ok: false, valid: false, reason: "invalid_claims_schema" };
  }

  const expMs = Date.parse(claims.expiresAt);
  if (!Number.isFinite(expMs) || Date.now() >= expMs) {
    return { ok: false, valid: false, reason: "token_expired", claims };
  }

  const expectedTool = String(canonicalTool || tool || "").trim();
  if (!expectedTool || claims.tool !== expectedTool) {
    return { ok: false, valid: false, reason: "tool_mismatch", claims };
  }

  const expectedArgsHash = computeArgsHash(args);
  if (claims.argsHash !== expectedArgsHash) {
    return { ok: false, valid: false, reason: "args_mismatch", claims };
  }

  if (operationId !== null && operationId !== undefined && String(operationId).trim() !== "") {
    if (claims.operationId !== String(operationId).trim()) {
      return { ok: false, valid: false, reason: "operation_mismatch", claims };
    }
  }

  const expectedMission = String(missionId || "").trim();
  if (String(claims.missionId || "") !== expectedMission) {
    return { ok: false, valid: false, reason: "mission_mismatch", claims };
  }

  const expectedOwner = String(ownerIdentity || "").trim();
  if (!expectedOwner || claims.ownerIdentity !== expectedOwner) {
    return { ok: false, valid: false, reason: "owner_mismatch", claims };
  }

  return { ok: true, valid: true, rawToken, claims };
}

export function verifyApprovalToken(options = {}) {
  const check = validateTokenClaims(options);
  if (!check.ok) return check;
  const db = options.db || getMemoryDb();
  ensureTokenTable(db);
  const existing = db.prepare("SELECT operation_id FROM approval_token_consumptions WHERE operation_id = ?").get(check.claims.operationId);
  if (existing) {
    return { ok: false, valid: false, reason: "token_already_consumed", claims: check.claims };
  }
  return { ok: true, valid: true, reason: "approval_token_valid", claims: check.claims };
}

export function consumeApprovalToken(options = {}) {
  const check = validateTokenClaims(options);
  if (!check.ok) return { ...check, consumed: false };

  const db = options.db || getMemoryDb();
  ensureTokenTable(db);
  const tokenHash = createHash("sha256").update(check.rawToken).digest("hex");
  const now = new Date().toISOString();
  const { claims } = check;

  db.exec("BEGIN IMMEDIATE");
  try {
    const existing = db.prepare("SELECT operation_id FROM approval_token_consumptions WHERE operation_id = ?").get(claims.operationId);
    if (existing) {
      db.exec("ROLLBACK");
      return { ok: false, valid: false, consumed: false, reason: "token_already_consumed", claims };
    }
    db.prepare(`
      INSERT INTO approval_token_consumptions (operation_id, token_hash, tool, args_hash, mission_id, owner_identity, expires_at, consumed_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(claims.operationId, tokenHash, claims.tool, claims.argsHash, claims.missionId || "", claims.ownerIdentity, claims.expiresAt, now);
    db.exec("COMMIT");
    return { ok: true, valid: true, consumed: true, reason: "approval_token_valid", claims, consumedAt: now };
  } catch (err) {
    try { db.exec("ROLLBACK"); } catch {}
    if (String(err?.message || "").toLowerCase().includes("unique")) {
      return { ok: false, valid: false, consumed: false, reason: "token_already_consumed", claims };
    }
    throw err;
  }
}

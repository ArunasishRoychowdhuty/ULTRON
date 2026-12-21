import fs from "node:fs/promises";
import fsSync from "node:fs";
import crypto from "node:crypto";
import path from "node:path";
import { APP_ROOT, DATA_ROOT } from "../../../Ultrons.Memory/store/store.mjs";
import { isKillSwitchActiveSync } from "../../../Ultrons.Security/policy/mode-store.mjs";

const TOKEN_FILE_NAME = "local-api.token";
const TOKEN_COOKIE_NAME = "ultron_local_token";
let cachedLocalToken = "";

function safeTokenMatch(candidate, expected) {
  const a = Buffer.from(String(candidate || ""), "utf8");
  const b = Buffer.from(String(expected || ""), "utf8");
  return a.length > 0 && a.length === b.length && crypto.timingSafeEqual(a, b);
}

function readCookieToken(cookieHeader) {
  for (const part of String(cookieHeader || "").split(";")) {
    const idx = part.indexOf("=");
    if (idx > 0 && part.slice(0, idx).trim() === TOKEN_COOKIE_NAME) {
      try {
        return decodeURIComponent(part.slice(idx + 1).trim());
      } catch {
        return part.slice(idx + 1).trim();
      }
    }
  }
  return "";
}

export function initLocalApiToken(dataRoot = process.env.ULTRON_DATA_DIR || DATA_ROOT) {
  const tokenPath = path.join(dataRoot, TOKEN_FILE_NAME);
  try {
    fsSync.mkdirSync(dataRoot, { recursive: true });
    if (fsSync.existsSync(tokenPath)) {
      const existing = fsSync.readFileSync(tokenPath, "utf8").trim();
      if (/^[a-f0-9]{64}$/i.test(existing)) {
        cachedLocalToken = existing;
        return cachedLocalToken;
      }
    }
    const token = crypto.randomBytes(32).toString("hex");
    fsSync.writeFileSync(tokenPath, token + "\n", { encoding: "utf8", mode: 0o600 });
    cachedLocalToken = token;
    return cachedLocalToken;
  } catch {
    if (!cachedLocalToken) cachedLocalToken = crypto.randomBytes(32).toString("hex");
    return cachedLocalToken;
  }
}

export const KILL_SWITCH_PATH = path.join(DATA_ROOT, "KILL_SWITCH");
export const PUBLIC = path.join(APP_ROOT, "Ultrons.Interface", "control-center", "web");
export const PORT = Number(process.env.ULTRON_PORT || 8765);
export const HOST = "127.0.0.1";
export const MAX_BODY = 1_500_000;

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon"
};

export async function isKillSwitchActive() {
  return isKillSwitchActiveSync(DATA_ROOT);
}

export async function requireKillSwitchOff(res, message = "ULTRON emergency kill-switch is active.") {
  if (await isKillSwitchActive()) {
    send(res, 423, { error: message });
    return false;
  }
  return true;
}

export function send(res, status, data, headers = {}) {
  const body = typeof data === "string" ? data : JSON.stringify(data);
  res.writeHead(status, {
    "content-type": typeof data === "string" ? "text/plain; charset=utf-8" : "application/json; charset=utf-8",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    ...headers
  });
  res.end(body);
}

function isAllowedHost(hostHeader, activePort) {
  if (!hostHeader) return true;
  const h = String(hostHeader).trim().toLowerCase();
  return h === `127.0.0.1:${activePort}` || h === `localhost:${activePort}` || h === "127.0.0.1" || h === "localhost";
}

function isAllowedOrigin(originHeader, activePort) {
  if (!originHeader) return true;
  const o = String(originHeader).trim().toLowerCase();
  return o === `http://127.0.0.1:${activePort}` || o === `http://localhost:${activePort}`;
}

export function verifySameOriginAndJson(req, activePort, localToken = cachedLocalToken) {
  if (!isAllowedHost(req.headers.host, activePort)) {
    return { status: 403, error: "Forbidden host header." };
  }
  const mutating = ["POST", "PUT", "PATCH", "DELETE"].includes(req.method);
  if (!mutating) return null;

  const secFetchSite = String(req.headers["sec-fetch-site"] || "").toLowerCase();
  if (secFetchSite && !["same-origin", "same-site", "none"].includes(secFetchSite)) {
    return { status: 403, error: "Cross-site requests are blocked." };
  }
  if (req.headers.origin && !isAllowedOrigin(req.headers.origin, activePort)) {
    return { status: 403, error: "Cross-origin requests are blocked." };
  }
  if (["POST", "PUT", "PATCH"].includes(req.method)) {
    const ct = String(req.headers["content-type"] || "").trim().toLowerCase();
    if (!/^application\/json(\s*;|$)/.test(ct)) {
      return { status: 415, error: "Content-Type must be application/json." };
    }
  }
  if (localToken) {
    const headerToken = String(req.headers["x-ultron-token"] || "").trim();
    const auth = String(req.headers.authorization || "");
    const bearer = auth.toLowerCase().startsWith("bearer ") ? auth.slice(7).trim() : "";
    const cookieToken = readCookieToken(req.headers.cookie);
    if (!safeTokenMatch(headerToken || bearer || cookieToken, localToken)) {
      return { status: 401, error: "Unauthorized: valid X-Ultron-Token required." };
    }
  }
  return null;
}

export async function bodyJson(req) {
  const chunks = [];
  let totalBytes = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    totalBytes += buf.length;
    if (totalBytes > MAX_BODY) {
      const err = new Error("Request body too large.");
      err.statusCode = 413;
      throw err;
    }
    chunks.push(buf);
  }
  const raw = Buffer.concat(chunks).toString("utf8");
  if (!raw.trim()) return {};
  try {
    return JSON.parse(raw);
  } catch {
    const err = new Error("Invalid JSON request body.");
    err.statusCode = 400;
    throw err;
  }
}

export function safeString(x, max = 5000) {
  return String(x ?? "").trim().slice(0, max);
}

export async function serveStatic(req, res, url) {
  let pathname;
  try {
    pathname = decodeURIComponent(url.pathname);
  } catch {
    send(res, 400, "Bad request");
    return;
  }
  if (pathname === "/") pathname = "/index.html";
  const target = path.resolve(PUBLIC, "." + pathname);
  const rel = path.relative(PUBLIC, target);
  if (rel.startsWith("..") || path.isAbsolute(rel)) {
    send(res, 403, "Forbidden");
    return;
  }
  try {
    const stat = await fs.stat(target);
    if (!stat.isFile()) {
      send(res, 404, "Not found");
      return;
    }
    const data = await fs.readFile(target);
    const respHeaders = {
      "content-type": MIME[path.extname(target).toLowerCase()] || "application/octet-stream",
      "cache-control": pathname.endsWith(".html") ? "no-cache" : "public, max-age=300",
      "x-content-type-options": "nosniff"
    };
    if (pathname.endsWith(".html") && cachedLocalToken) {
      respHeaders["set-cookie"] = `${TOKEN_COOKIE_NAME}=${encodeURIComponent(cachedLocalToken)}; Path=/; HttpOnly; SameSite=Strict`;
    }
    res.writeHead(200, respHeaders);
    res.end(data);
  } catch {
    send(res, 404, "Not found");
  }
}

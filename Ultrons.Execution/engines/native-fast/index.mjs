import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";

const DIR = import.meta.dirname;
const NODE_ADDON = path.join(DIR, "ultron_fast.node");
const SO_LIB = path.join(DIR, "libultron_fast.so");
const RUST_SRC = path.join(DIR, "src", "lib.rs");

const addon = fs.existsSync(NODE_ADDON) ? createRequire(import.meta.url)(NODE_ADDON) : null;

export function nativeCosineSimilarity(a, b) {
  if (!a?.length || !b?.length || a.length !== b.length || !addon?.cosineSimilarity) return 0;
  return addon.cosineSimilarity(a instanceof Float32Array ? a : new Float32Array(a), b instanceof Float32Array ? b : new Float32Array(b));
}

export function nativeEmbed128(text) {
  return addon.embed128(String(text || ""));
}

export function nativeBatchCosineTopK(query, matrix, dims = 128, minScore = 0.0, maxOut = 10) {
  if (!query?.length || !matrix?.length || !dims || !addon?.batchCosineTopK) return [];
  return addon.batchCosineTopK(
    query instanceof Float32Array ? query : new Float32Array(query),
    matrix instanceof Float32Array ? matrix : new Float32Array(matrix),
    dims, minScore, maxOut
  );
}

export function nativeScanProcRss(limit = 15) {
  return addon?.scanProcRss ? addon.scanProcRss(limit) : null;
}

export function nativeParseOsEvent(kindCode, rawText) {
  if (!addon?.parseOsEventJson || !rawText) return null;
  const raw = addon.parseOsEventJson(kindCode, String(rawText));
  if (!raw) return null;
  try { return JSON.parse(raw); } catch { return null; }
}

export function nativeSparseTrigramTopK(queryText, docs, minScore = 0.1, maxOut = 50) {
  if (!addon?.sparseTrigramTopK || !queryText || !Array.isArray(docs) || !docs.length) return null;
  return addon.sparseTrigramTopK(String(queryText), docs.map(d => String(d || "")), Number(minScore) || 0, Number(maxOut) || 50);
}

export function nativeUnifiedDiff(originalText, proposedText, filePath = "file", contextLines = 3) {
  if (!addon?.unifiedDiff) return null;
  const isNewFile = originalText === null || originalText === undefined;
  const res = addon.unifiedDiff(isNewFile ? "" : String(originalText), String(proposedText ?? ""), String(filePath || "file"), Number(contextLines ?? 3), isNewFile);
  if (!res) return null;
  return { ...res, isNewFile };
}

export function nativeVerifyAuditBatch(rows, expectedPrev = "GENESIS") {
  if (!addon?.verifyAuditBatch || !Array.isArray(rows)) return null;
  return addon.verifyAuditBatch(rows, String(expectedPrev || "GENESIS"));
}

import { parseJsonOrNull } from "../../system/json-utils.mjs";

export function nativeScanDesktopApps(dirs) {
  if (!addon?.scanDesktopApps || !Array.isArray(dirs) || !dirs.length) return null;
  return parseJsonOrNull(addon.scanDesktopApps(dirs.join("\n")));
}

export function nativeListUserDir(dirPath, filterText = "", maxItems = 80) {
  if (!addon?.listUserDir || !dirPath) return null;
  return parseJsonOrNull(addon.listUserDir(String(dirPath), String(filterText || ""), Number(maxItems) || 80));
}

export function nativeWalkCodeFiles(appRoot, roots, maxFiles = 2500, maxBytes = 1500000) {
  if (!addon?.walkCodeFiles || !appRoot || !Array.isArray(roots)) return null;
  return parseJsonOrNull(addon.walkCodeFiles(String(appRoot), roots.join("\n"), Number(maxFiles) || 2500, Number(maxBytes) || 1500000));
}

export function nativeScanProcDebugPorts(maxPorts = 64) {
  return addon?.scanProcDebugPorts ? addon.scanProcDebugPorts(Number(maxPorts) || 64) : null;
}

export const ULTRON_PTY_BIN = path.join(DIR, "ultron_pty");

export function getNativeFastStatus() {
  return {
    nodeAddonLoaded: Boolean(addon),
    nodeAddonPath: fs.existsSync(NODE_ADDON) ? NODE_ADDON : null,
    sharedLibPath: fs.existsSync(SO_LIB) ? SO_LIB : null,
    ptyBinaryPath: fs.existsSync(ULTRON_PTY_BIN) ? ULTRON_PTY_BIN : null,
    rustCrateReady: fs.existsSync(RUST_SRC),
    backend: addon ? "rust_napi_compiled" : "js_fallback"
  };
}

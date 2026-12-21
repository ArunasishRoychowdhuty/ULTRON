/**
 * Ultrons.Brain/local-llm/hybrid-streamer.mjs
 * Hybrid Engine for Linux hosts:
 *  1. Discovers read-only GGUF v3 blobs (including Ollama blobs) without duplicating disk space.
 *  2. Uses bounded sequential file-chunk scanning/pre-warming in pure Node.js (checking host free RAM).
 *  3. Uses one Ollama server at 127.0.0.1:11434; Ollama owns its internal llama.cpp worker process.
 *  4. Routes requests across Tier 0 (Zero-LLM Macro JIT) -> Tier 1 (fast role) -> Tier 2 (analysis role) on the same Ollama endpoint.
 */

import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { findLocalGgufModels } from "./probe.mjs";
import { get8GBRamProfile } from "./server-helper.mjs";
import { matchSkillMacro, runCompiledMacro, compileSkillMacro } from "../../Ultrons.Agents/skill-macros/macro-compiler.mjs";

export const GGUF_STREAMER_EXE = import.meta.filename;

function readGgufMagicSync(filePath) {
  const fd = fs.openSync(filePath, "r");
  try {
    const buf = Buffer.alloc(24);
    const n = fs.readSync(fd, buf, 0, 24, 0);
    if (n < 24 || buf.subarray(0, 4).toString("ascii") !== "GGUF") return null;
    return {
      ggufVersion: buf.readUInt32LE(4),
      tensorCount: Number(buf.readBigUInt64LE(8)),
      kvCount: Number(buf.readBigUInt64LE(16))
    };
  } finally {
    fs.closeSync(fd);
  }
}

/**
 * Discover both standalone `.gguf` files and Ollama's valid GGUF v3 blobs read-only.
 */
export async function discoverHybridModels() {
  const standalone = await findLocalGgufModels();
  const blobsDir = path.join(os.homedir(), ".ollama", "models", "blobs");
  const ollamaBlobs = [];
  if (fs.existsSync(blobsDir)) {
    for (const name of fs.readdirSync(blobsDir)) {
      const full = path.join(blobsDir, name);
      let st;
      try { st = fs.statSync(full); } catch { continue; }
      if (!st.isFile() || st.size < 50 * 1024 * 1024) continue;
      let magic = null;
      try { magic = readGgufMagicSync(full); } catch {}
      if (!magic) continue;
      const sizeGB = +(st.size / (1024 ** 3)).toFixed(2);
      const roleHint = st.size > 4 * 1024 ** 3
        ? "deep_target"
        : (magic.tensorCount < 150 && st.size < 1.2 * 1024 ** 3 && st.size > 400 * 1024 ** 2)
          ? "vision_or_mmproj"
          : "fast_ram_resident";
      ollamaBlobs.push({
        id: name,
        path: full,
        sizeGB,
        sizeMB: Math.round(st.size / (1024 * 1024)),
        source: "ollama_blob_readonly",
        roleHint,
        ...magic
      });
    }
  }
  ollamaBlobs.sort((a, b) => a.sizeMB - b.sizeMB);
  return {
    streamerExe: GGUF_STREAMER_EXE,
    streamerBuilt: true,
    standaloneGgufs: standalone,
    ollamaBlobs
  };
}

/**
 * Inspect GGUF header and/or sequentially pre-warm layers in bounded RAM.
 */
export async function streamGgufSequentially(modelPath, { maxScanMB = 128, chunkMB = 8, minFreeMB = 350, headerOnly = false } = {}) {
  const st = await fsp.stat(modelPath).catch(() => null);
  if (!st || !st.isFile() || st.size < 24) {
    throw new Error("GGUF file not found or too small: " + modelPath);
  }
  const magic = readGgufMagicSync(modelPath);
  if (!magic) {
    throw new Error("Invalid GGUF magic header: " + modelPath);
  }
  const t0 = Date.now();
  let scannedBytes = 24;
  let stoppedForMemoryGuard = false;
  if (!headerOnly) {
    const chunkBytes = Math.max(1, Math.min(32, Number(chunkMB) || 8)) * 1024 * 1024;
    const maxBytes = Math.min(st.size, Math.max(1, Number(maxScanMB) || 128) * 1024 * 1024);
    const buf = Buffer.allocUnsafe(chunkBytes);
    const fh = await fsp.open(modelPath, "r");
    try {
      let pos = 24;
      while (pos < maxBytes) {
        const freeMB = Math.round(os.freemem() / (1024 * 1024));
        if (freeMB < minFreeMB) {
          stoppedForMemoryGuard = true;
          break;
        }
        const toRead = Math.min(chunkBytes, maxBytes - pos);
        const { bytesRead } = await fh.read(buf, 0, toRead, pos);
        if (!bytesRead) break;
        pos += bytesRead;
        scannedBytes = pos;
      }
    } finally {
      await fh.close();
    }
  }
  const elapsedSec = Math.max(0.001, (Date.now() - t0) / 1000);
  return {
    ok: true,
    backend: "linux-node-sequential-reader",
    path: modelPath,
    fileSizeBytes: st.size,
    ...magic,
    scannedBytes,
    stoppedForMemoryGuard,
    throughputMBps: +((scannedBytes / (1024 * 1024)) / elapsedSec).toFixed(2)
  };
}

export function getHybridEngineStatus() {
  return {
    experimental: false,
    activeInDefaultChat: true,
    runtime: "single_ollama_server_11434",
    defaultChatRoute: "POST /api/chat -> runTwoTierHybridTurn() -> Tier 0 (Skill Macro JIT) / Tier 1 (fast model role) / Tier 2 (analysis model role on the same Ollama server)",
    ggufStreamerBuilt: true,
    note: "Tier 0 deterministic macros run with 0 LLM calls; Tier 1/2 route through runAssistantTurn()."
  };
}

/**
 * Two-Tier Hybrid Inference Pipeline wired into Control Center /api/chat:
 *  Tier 0: Zero-LLM deterministic Skill Macro (<50 ms)
 *  Tier 1: Fast RAM-resident local model (triage / direct reply)
 *  Tier 2: Configured analysis role on the same Ollama endpoint (invoked when the task requires deeper reasoning)
 */
export async function runTwoTierHybridTurn({
  prompt,
  macroExecutor = null,
  fastInfer = null,
  deepInfer = null,
  fastCommandResolver = null,
  osSnapshot = null,
  singleBrain = false
} = {}) {
  const t0 = Date.now();
  const matched = await matchSkillMacro(prompt).catch(() => null);
  if (matched && typeof macroExecutor === "function") {
    const res = await runCompiledMacro(matched.id, { executor: macroExecutor });
    return {
      ok: true,
      tierUsed: "tier0_zero_llm_macro",
      macroId: matched.id,
      durationMs: Date.now() - t0,
      result: res
    };
  }

  if (typeof fastCommandResolver === "function" && typeof macroExecutor === "function") {
    const spec = await Promise.resolve(fastCommandResolver(prompt, osSnapshot)).catch(() => null);
    if (spec?.steps?.length) {
      const compiled = await compileSkillMacro(spec);
      const res = await runCompiledMacro(compiled.id, { executor: macroExecutor });
      return {
        ok: true,
        tierUsed: "tier0_zero_llm_macro",
        macroId: compiled.id,
        durationMs: Date.now() - t0,
        result: res
      };
    }
  }

  const complexHint = /\b(architect|refactor|security audit|debug deep|multi-file|analyze full|deep reasoning)\b|বিশ্লেষণ|বিস্তারিত|আর্কিটেকচার|গভীর/iu.test(String(prompt || ""));
  if ((!complexHint || singleBrain) && typeof fastInfer === "function") {
    const fast = await fastInfer(prompt);
    const text = String(fast?.answer || fast?.text || fast?.reply || "").trim();
    if (singleBrain || (text && !/^ESCALATE_DEEP\b/i.test(text))) {
      return {
        ok: true,
        tierUsed: "tier1_fast_ram_resident",
        durationMs: Date.now() - t0,
        reply: text,
        result: fast,
        usage: fast?.usage || null
      };
    }
  }

  if (typeof deepInfer === "function") {
    const deep = await deepInfer(prompt);
    return {
      ok: true,
      tierUsed: "tier2_deep_streamed",
      durationMs: Date.now() - t0,
      reply: String(deep?.answer || deep?.text || deep?.reply || ""),
      result: deep,
      usage: deep?.usage || null
    };
  }

  throw new Error("No fastInfer or deepInfer handler supplied for hybrid turn.");
}

/**
 * ultron-engines/ultron-local-llm/hybrid-streamer.mjs
 * Experimental Hybrid Engine for 8 GB RAM Windows hosts:
 *  1. Discovers read-only GGUF v3 blobs (including Ollama blobs) without duplicating 25 GB on disk.
 *  2. Uses C++20 `ultron_gguf_streamer.exe` only for bounded file-chunk scanning/pre-warming (not inference-layer paging).
 *  3. Uses one Ollama server at 127.0.0.1:11434; Ollama owns its internal llama.cpp worker process.
 *  4. Routes requests across Tier 0 (Zero-LLM Macro JIT) -> Tier 1 (fast role) -> Tier 2 (analysis role) on the same Ollama endpoint.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { findLlamaServerExe, findLocalGgufModels } from "./probe.mjs";
import { get8GBRamProfile } from "./server-helper.mjs";
import { matchSkillMacro, runCompiledMacro } from "../../ultron-core/ultron-skill-macros/macro-compiler.mjs";

const REPO_ROOT = path.resolve(import.meta.dirname, "..", "..");
export const GGUF_STREAMER_EXE = path.join(REPO_ROOT, "ultron-engines", "ultron-windows-native", "build", "ultron_gguf_streamer.exe");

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
    llamaServerExe: findLlamaServerExe(),
    streamerExe: GGUF_STREAMER_EXE,
    streamerBuilt: fs.existsSync(GGUF_STREAMER_EXE),
    standaloneGgufs: standalone,
    ollamaBlobs
  };
}

/**
 * Inspect GGUF header and/or sequentially pre-warm layers in bounded RAM via C++20 `ultron_gguf_streamer.exe`.
 */
export function streamGgufSequentially(modelPath, { maxScanMB = 128, chunkMB = 8, minFreeMB = 350, headerOnly = false } = {}) {
  return new Promise((resolve, reject) => {
    if (!fs.existsSync(GGUF_STREAMER_EXE)) {
      return reject(new Error("C++20 streamer not built: " + GGUF_STREAMER_EXE));
    }
    const args = [modelPath, "--max-scan-mb", String(maxScanMB), "--chunk-mb", String(chunkMB), "--min-free-mb", String(minFreeMB)];
    if (headerOnly) args.push("--header-only");
    const child = spawn(GGUF_STREAMER_EXE, args, { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "", stderr = "";
    const timer = setTimeout(() => { child.kill(); reject(new Error("GGUF sequential streamer timed out.")); }, 30000);
    child.stdout.on("data", d => { stdout += d.toString(); });
    child.stderr.on("data", d => { stderr += d.toString(); });
    child.on("error", err => { clearTimeout(timer); reject(err); });
    child.on("close", code => {
      clearTimeout(timer);
      try {
        const parsed = JSON.parse(stdout.trim());
        if (code !== 0 || !parsed.ok) return reject(new Error(parsed.error || stderr || "Streamer failed."));
        resolve(parsed);
      } catch {
        reject(new Error("Invalid JSON from GGUF streamer: " + (stderr || stdout)));
      }
    });
  });
}

export function sanitizeLlamaEnv(baseEnv = process.env) {
  const env = { ...baseEnv };
  // ggml-vulkan in llama-server >= b12843 parses "-1" as uint64 max and aborts; pass --device none instead.
  delete env.GGML_VK_VISIBLE_DEVICES;
  delete env.HIP_VISIBLE_DEVICES;
  delete env.ROCR_VISIBLE_DEVICES;
  delete env.CUDA_VISIBLE_DEVICES;
  return env;
}

/**
 * Build `llama-server.exe` arguments tuned for Sequential mmap + KV Prefix Cache Reuse + optional Speculative Draft.
 */
export function buildHybridLlamaArgs({
  modelPath,
  draftModelPath = "",
  draftMaxTokens = 8,
  cacheReuseMinTokens = 256,
  host = "127.0.0.1",
  port = 8080,
  contextSize = 2048,
  threads = 6
} = {}) {
  if (!modelPath) throw new Error("modelPath is required.");
  const profile = get8GBRamProfile({ host, port, contextSize, threads });
  const h = String(profile.host || "").trim().toLowerCase();
  if (!["127.0.0.1", "localhost", "::1"].includes(h)) {
    throw new Error("Refusing to bind hybrid llama-server to non-loopback host: " + profile.host);
  }
  const p = Number(profile.port);
  if (!Number.isInteger(p) || p < 1 || p > 65535) {
    throw new Error("Invalid port for hybrid llama-server: " + profile.port);
  }
  const args = [
    "--model", modelPath,
    "--device", "none",
    "--host", profile.host,
    "--port", String(profile.port),
    "--ctx-size", String(profile.contextSize),
    "--threads", String(profile.threads),
    "--threads-batch", String(profile.threadsBatch),
    "--batch-size", String(profile.batchSize),
    "--ubatch-size", String(profile.ubatchSize),
    "--n-gpu-layers", "0",
    "--load-mode", "mmap",
    "--lazy-mode", "on",
    "--flash-attn", "auto",
    "--cache-type-k", "q4_0",
    "--cache-type-v", "q4_0",
    "--cache-reuse", String(Math.max(0, Number(cacheReuseMinTokens) || 0)),
    "--cont-batching",
    "--jinja"
  ];
  if (draftModelPath) {
    args.push(
      "--spec-draft-model", draftModelPath,
      "--spec-draft-n-max", String(Math.max(2, Math.min(16, Number(draftMaxTokens) || 8))),
      "--cache-type-k-draft", "q4_0",
      "--cache-type-v-draft", "q4_0"
    );
  }
  return args;
}

export function getHybridEngineStatus() {
  return {
    experimental: false,
    activeInDefaultChat: true,
    runtime: "single_ollama_server_11434",
    directLlamaServerEnabledByDefault: false,
    defaultChatRoute: "POST /api/chat -> runTwoTierHybridTurn() -> Tier 0 (Skill Macro JIT) / Tier 1 (fast model role) / Tier 2 (analysis model role on the same Ollama server)",
    ggufStreamerBuilt: fs.existsSync(GGUF_STREAMER_EXE),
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
  deepInfer = null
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

  const complexHint = /\b(architect|refactor|security audit|debug deep|multi-file|analyze full|deep reasoning)\b|বিশ্লেষণ|বিস্তারিত|আর্কিটেকচার|গভীর/iu.test(String(prompt || ""));
  if (!complexHint && typeof fastInfer === "function") {
    const fast = await fastInfer(prompt);
    const text = String(fast?.answer || fast?.text || fast?.reply || "").trim();
    if (text && !/^ESCALATE_DEEP\b/i.test(text)) {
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

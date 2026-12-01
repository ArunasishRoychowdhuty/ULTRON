import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const tmpDataDir = await fs.mkdtemp(path.join(os.tmpdir(), "ultron-hybrid-test-"));
process.env.ULTRON_DATA_DIR = tmpDataDir;

const { ensureStore } = await import("../ultron-core/ultron-memory/store.mjs");
const { closeMemoryDb } = await import("../ultron-core/ultron-memory/memory-db.mjs");
const { compileSkillMacro } = await import("../ultron-core/ultron-skill-macros/macro-compiler.mjs");
const {
  GGUF_STREAMER_EXE,
  discoverHybridModels,
  streamGgufSequentially,
  buildHybridLlamaArgs,
  runTwoTierHybridTurn
} = await import("../ultron-engines/ultron-local-llm/hybrid-streamer.mjs");

await ensureStore();

try {
  // 1. Discover GGUF models + C++20 sequential streamer binary
  const inv = await discoverHybridModels();
  assert.equal(Array.isArray(inv.standaloneGgufs), true);
  assert.equal(typeof inv.streamerBuilt, "boolean");
  assert.equal(inv.streamerExe, GGUF_STREAMER_EXE);
  assert.equal(inv.streamerBuilt, true, "ultron_gguf_streamer.exe must be built");

  // 2. Build hybrid llama-server args (prefix cache reuse + q4_0 KV + speculative draft flags)
  const draftArgs = buildHybridLlamaArgs({
    modelPath: "C:\\models\\qwen27b.gguf",
    draftModelPath: "C:\\models\\qwen1.5b-draft.gguf",
    draftMaxTokens: 8,
    cacheReuseMinTokens: 256,
    port: 18080
  });
  assert.ok(draftArgs.includes("--cache-reuse") && draftArgs.includes("256"));
  assert.ok(draftArgs.includes("--spec-draft-model") && draftArgs.includes("--spec-draft-n-max"));
  assert.ok(draftArgs.includes("--n-gpu-layers") && draftArgs.includes("0"));
  assert.ok(draftArgs.includes("--load-mode") && draftArgs.includes("mmap"));
  assert.ok(draftArgs.includes("--lazy-mode") && draftArgs.includes("on"));

  // 3. Real C++20 GGUF sequential streaming benchmark on discovered GGUF blob
  const target = inv.ollamaBlobs.find(b => b.roleHint === "fast_ram_resident") || inv.ollamaBlobs[0];
  if (target) {
    const streamRes = await streamGgufSequentially(target.path, { maxScanMB: 64, chunkMB: 4, minFreeMB: 256 });
    assert.equal(streamRes.ok, true);
    assert.equal(streamRes.ggufVersion, 3);
    assert.ok(streamRes.tensorCount > 0);
    assert.ok(streamRes.throughputMBps > 0);
  }

  // 4. Two-tier hybrid escalation: Tier 0 macro -> Tier 1 fast -> Tier 2 deep
  await compileSkillMacro({
    name: "Hybrid Tier0 Macro",
    triggers: ["check hybrid status"],
    steps: [{ tool: "get_pc_status", args: {} }]
  });
  const t0Res = await runTwoTierHybridTurn({
    prompt: "please check hybrid status",
    macroExecutor: async (t) => ({ ok: true, tool: t })
  });
  assert.equal(t0Res.tierUsed, "tier0_zero_llm_macro");

  let fastCalls = 0, deepCalls = 0;
  const t1Res = await runTwoTierHybridTurn({
    prompt: "say hello quickly",
    fastInfer: async () => { fastCalls++; return { text: "Hello quickly!" }; },
    deepInfer: async () => { deepCalls++; return { text: "Deep" }; }
  });
  assert.equal(t1Res.tierUsed, "tier1_fast_ram_resident");
  assert.equal(fastCalls, 1);
  assert.equal(deepCalls, 0);

  const t2Res = await runTwoTierHybridTurn({
    prompt: "Perform deep architecture refactor across multiple modules",
    fastInfer: async () => { fastCalls++; return { text: "Fast" }; },
    deepInfer: async () => { deepCalls++; return { text: "Deep reasoned reply" }; }
  });
  assert.equal(t2Res.tierUsed, "tier2_deep_streamed");
  assert.equal(deepCalls, 1);

  console.log("ULTRON hybrid layer-streamer & two-tier cognitive tests passed.");
} finally {
  closeMemoryDb();
  await fs.rm(tmpDataDir, { recursive: true, force: true }).catch(() => {});
}

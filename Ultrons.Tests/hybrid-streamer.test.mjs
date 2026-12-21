import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const tmpDataDir = await fs.mkdtemp(path.join(os.tmpdir(), "ultron-hybrid-test-"));
process.env.ULTRON_DATA_DIR = tmpDataDir;

const { ensureStore } = await import("../Ultrons.Memory/store/store.mjs");
const { closeMemoryDb } = await import("../Ultrons.Memory/store/memory-db.mjs");
const { compileSkillMacro } = await import("../Ultrons.Agents/skill-macros/macro-compiler.mjs");
const {
  GGUF_STREAMER_EXE,
  discoverHybridModels,
  streamGgufSequentially,
  runTwoTierHybridTurn
} = await import("../Ultrons.Brain/local-llm/hybrid-streamer.mjs");

await ensureStore();

try {
  // 1. Discover GGUF models + Pure-Node bounded sequential GGUF streamer
  const inv = await discoverHybridModels();
  assert.equal(Array.isArray(inv.standaloneGgufs), true);
  assert.equal(inv.streamerBuilt, true, "Pure-Node GGUF streamer must always be ready on Linux");
  assert.equal(inv.streamerExe, GGUF_STREAMER_EXE);

  // 2. Bounded GGUF sequential streaming benchmark on discovered GGUF blob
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

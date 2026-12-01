import assert from "node:assert/strict";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";

const tmpDataDir = await fs.mkdtemp(path.join(os.tmpdir(), "ultron-warm-model-test-"));
process.env.ULTRON_DATA_DIR = tmpDataDir;

const { ensureStore } = await import("../ultron-core/ultron-memory/store.mjs");
const { closeMemoryDb } = await import("../ultron-core/ultron-memory/memory-db.mjs");
const { saveProviderConfig, resolveProvider } = await import("../ultron-core/ultron-model-router/providers.mjs");

await ensureStore();

let loadedModel = "hf.co/unsloth/Qwen3.5-4B-GGUF:Q4_K_M";
const modelSizes = [
  { name: "openbmb/minicpm5-2b:latest", size: 1500 * 1024 * 1024 },
  { name: "hf.co/unsloth/Qwen3.5-4B-GGUF:Q4_K_M", size: 3255 * 1024 * 1024 }
];

const server = http.createServer((req, res) => {
  res.writeHead(200, { "content-type": "application/json" });
  if (req.method === "GET" && req.url === "/v1/models") {
    res.end(JSON.stringify({ data: modelSizes.map(item => ({ id: item.name })) }));
  } else if (req.method === "GET" && req.url === "/api/tags") {
    res.end(JSON.stringify({ models: modelSizes }));
  } else if (req.method === "GET" && req.url === "/api/ps") {
    res.end(JSON.stringify({ models: loadedModel ? [{ name: loadedModel }] : [] }));
  } else {
    res.writeHead(404);
    res.end(JSON.stringify({ error: "not_found" }));
  }
});

server.listen(0, "127.0.0.1");
await new Promise(resolve => server.once("listening", resolve));

try {
  const base = "http://127.0.0.1:" + server.address().port + "/v1";
  await saveProviderConfig({
    mode: "local",
    local: {
      apiBase: base,
      model: "openbmb/minicpm5-2b:latest",
      fastModel: "openbmb/minicpm5-2b:latest",
      analysisModel: "hf.co/unsloth/Qwen3.5-4B-GGUF:Q4_K_M"
    },
    cloud: { apiBase: "", model: "", apiKey: "" }
  });

  const reused = await resolveProvider("chat", {
    text: "Hello ULTRON, quick status please",
    availableMemoryMB: 2500,
    timeoutMs: 1200,
    forceWarmModelReuse: true
  });
  assert.equal(reused.provider, "local");
  assert.equal(reused.model, "hf.co/unsloth/Qwen3.5-4B-GGUF:Q4_K_M");
  assert.equal(reused.selectedRole, "analysis");
  assert.equal(reused.routingReason, "reuse_warm_analysis_model");
  assert.equal(reused.modelFit.alreadyLoaded, true);
  assert.equal(reused.modelFit.fitsRam, true,
    "A resident model needs only the reserved working headroom, not its full disk size again");

  loadedModel = "openbmb/minicpm5-2b:latest";
  const fast = await resolveProvider("chat", {
    text: "Hello ULTRON, quick status please",
    availableMemoryMB: 3500,
    timeoutMs: 1200,
    forceWarmModelReuse: true
  });
  assert.equal(fast.model, "openbmb/minicpm5-2b:latest");
  assert.equal(fast.selectedRole, "fast");
  assert.equal(fast.routingReason, "fast_tool_or_chat");

  console.log("PASS: warm loaded analysis model is reused without unloading; fast role remains selected when only it is resident.");
} finally {
  server.close();
  await new Promise(resolve => server.once("close", resolve));
  closeMemoryDb();
  await fs.rm(tmpDataDir, { recursive: true, force: true }).catch(() => {});
}

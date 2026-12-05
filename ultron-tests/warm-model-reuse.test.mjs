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
const unloadedModels = [];
const modelSizes = [
  { name: "openbmb/minicpm5-2b:latest", size: 1500 * 1024 * 1024 },
  { name: "hf.co/unsloth/Qwen3.5-4B-GGUF:Q4_K_M", size: 3255 * 1024 * 1024 }
];

const server = http.createServer((req, res) => {
  if (req.method === "GET" && req.url === "/v1/models") {
    // Model an Ollama-native endpoint: no OpenAI /v1/models surface, so the
    // probe must identify the server through /api/tags and activate lifecycle
    // reconciliation rather than treating it as generic OpenAI-compatible.
    res.writeHead(404, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: "not_found" }));
  } else if (req.method === "GET" && req.url === "/api/tags") {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ models: modelSizes }));
  } else if (req.method === "GET" && req.url === "/api/ps") {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ models: loadedModel ? [{ name: loadedModel }] : [] }));
  } else if (req.method === "POST" && req.url === "/api/generate") {
    let raw = "";
    req.on("data", chunk => raw += chunk);
    req.on("end", () => {
      const body = JSON.parse(raw || "{}");
      if (body.keep_alive === 0) { unloadedModels.push(body.model); loadedModel = null; }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ done: true }));
    });
  } else {
    res.writeHead(404, { "content-type": "application/json" });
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
  });
  assert.equal(reused.provider, "local");
  assert.equal(reused.model, "openbmb/minicpm5-2b:latest");
  assert.equal(reused.selectedRole, "fast");
  assert.equal(reused.modelLifecycle.ok, true);
  assert.equal(reused.modelLifecycle.unloaded.length, 1);
  assert.deepEqual(unloadedModels, ["hf.co/unsloth/Qwen3.5-4B-GGUF:Q4_K_M"]);
  assert.equal(reused.modelFit.fitsRam, true);

  loadedModel = "openbmb/minicpm5-2b:latest";
  const fast = await resolveProvider("chat", {
    text: "Hello ULTRON, quick status please",
    availableMemoryMB: 3500,
    timeoutMs: 1200,
    forceWarmModelReuse: true
  });
  assert.equal(fast.model, "openbmb/minicpm5-2b:latest");
  assert.equal(fast.selectedRole, "fast");
  assert.equal(fast.routingReason, "single_model_fast_tool");

  console.log("PASS: the selected single brain model is used for every role and stale resident models are unloaded.");
} finally {
  server.close();
  await new Promise(resolve => server.once("close", resolve));
  closeMemoryDb();
  await fs.rm(tmpDataDir, { recursive: true, force: true }).catch(() => {});
}

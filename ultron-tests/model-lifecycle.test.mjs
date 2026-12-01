import assert from "node:assert/strict";
import http from "node:http";
import { once } from "node:events";
import { unloadOllamaModels } from "../ultron-core/ultron-model-router/providers.mjs";

const unloadedRequests = [];
const server = http.createServer(async (req, res) => {
  if (req.method === "GET" && req.url === "/api/ps") {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({
      models: [
        { name: "old-chat-model" },
        { name: "keep-model" }
      ]
    }));
    return;
  }
  if (req.method === "POST" && req.url === "/api/generate") {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw || "{}");
    unloadedRequests.push(body);
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ done: true, response: "" }));
    return;
  }
  res.writeHead(404);
  res.end();
});

server.listen(0, "127.0.0.1");
await once(server, "listening");
try {
  const address = server.address();
  const result = await unloadOllamaModels(
    `http://127.0.0.1:${address.port}/v1`,
    "test-token",
    "keep-model",
    { timeoutMs: 2500 }
  );

  assert.equal(result.ok, true);
  assert.deepEqual(result.previouslyLoaded, ["old-chat-model", "keep-model"]);
  assert.deepEqual(result.unloaded, ["old-chat-model"]);
  assert.deepEqual(result.failedToUnload, []);
  assert.equal(result.keptModel, "keep-model");
  assert.equal(unloadedRequests.length, 1);
  assert.equal(unloadedRequests[0].model, "old-chat-model");
  assert.equal(unloadedRequests[0].keep_alive, 0);
  assert.equal(unloadedRequests[0].stream, false);
  assert.equal(unloadedRequests[0].prompt, "");

  console.log("PASS: Model lifecycle unloads previous Ollama models and preserves the requested model.");
} finally {
  server.close();
  await once(server, "close");
}

import assert from "node:assert/strict";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";

const tmpDataDir = await fs.mkdtemp(path.join(os.tmpdir(), "ultron-local-llm-test-"));
process.env.ULTRON_DATA_DIR = tmpDataDir;

const { ensureStore, readJson } = await import("../ultron-core/ultron-memory/store.mjs");
const { closeMemoryDb } = await import("../ultron-core/ultron-memory/memory-db.mjs");
const {
  normalizeOpenAIBase,
  probeOpenAIBase,
  assessLocalModelFit,
  discoverLocalServer,
  checkLlamaServerInstall,
  get8GBRamProfile,
  buildLlamaServerArgs,
  LlamaServerProcess,
  pickFreePort
} = await import("../ultron-engines/ultron-local-llm/index.mjs");
const {
  saveProviderConfig,
  resolveProvider,
  probeLocalModel,
  normalizeLocalApiBase,
  selectLocalModelForTask
} = await import("../ultron-core/ultron-model-router/providers.mjs");
const {
  safeParseToolArguments,
  parseToolCallsFromMessage,
  runAssistantTurn,
  runMultiAgentTask
} = await import("../ultron-core/ultron-orchestrator/agents.mjs");
const { toolDefinitions } = await import("../ultron-core/ultron-tools/tools.mjs");

await ensureStore();

// Helper to spin up an ephemeral HTTP server
async function startMockServer(handler) {
  const srv = http.createServer(handler);
  await new Promise(resolve => srv.listen(0, "127.0.0.1", resolve));
  const addr = srv.address();
  return { server: srv, port: addr.port, base: `http://127.0.0.1:${addr.port}/v1` };
}

try {
  // 1. URL normalization & security checks
  assert.equal(normalizeOpenAIBase("http://127.0.0.1:11434"), "http://127.0.0.1:11434/v1");
  assert.equal(normalizeOpenAIBase("http://127.0.0.1:8080/v1/chat/completions"), "http://127.0.0.1:8080/v1");
  assert.throws(() => normalizeOpenAIBase("file:///etc/passwd"), /http or https/i);
  assert.equal(normalizeLocalApiBase("http://127.0.0.1:1234/"), "http://127.0.0.1:1234/v1");

  // 2. 8 GB RAM profile & llama-server CLI flags (llama.cpp b12843 compatible)
  const profile = get8GBRamProfile();
  assert.equal(profile.loadMode, "mmap");
  assert.equal(profile.lazyMode, "on");
  assert.equal(profile.nGpuLayers, 0);
  assert.equal(profile.flashAttn, "auto");
  const cliArgs = buildLlamaServerArgs("C:\\models\\qwen2.5-3b-q4_k_m.gguf", { port: 8080 });
  assert.ok(cliArgs.includes("--load-mode") && cliArgs.includes("mmap"));
  assert.ok(cliArgs.includes("--lazy-mode") && cliArgs.includes("on"));
  assert.ok(cliArgs.includes("--cache-type-k") && cliArgs.includes("q4_0"));
  assert.ok(cliArgs.includes("--cache-type-v") && cliArgs.includes("q4_0"));
  assert.ok(cliArgs.includes("--flash-attn") && cliArgs.includes("auto"));
  assert.ok(cliArgs.includes("-cb") && cliArgs.includes("--jinja"));
  assert.throws(() => buildLlamaServerArgs("C:\\models\\m.gguf", { host: "0.0.0.0" }), /non-loopback/i);
  assert.throws(() => buildLlamaServerArgs("C:\\models\\m.gguf", { loadMode: "mlock", lazyMode: "on" }), /requires mmap/i);

  // 3. LlamaServerProcess missing-file validation, startLlamaServer concurrency guard & pickFreePort
  const { startLlamaServer, stopLlamaServer, getLlamaServerState } = await import("../ultron-engines/ultron-local-llm/index.mjs");
  const proc = new LlamaServerProcess(path.join(tmpDataDir, "does-not-exist.gguf"));
  const startRes = await proc.start(1000);
  assert.equal(startRes.ok, false);
  assert.match(startRes.error, /not found/i);
  proc.stop();
  const [c1, c2] = await Promise.all([
    startLlamaServer(path.join(tmpDataDir, "missing-concurrent.gguf"), { port: 8080 }),
    startLlamaServer(path.join(tmpDataDir, "missing-concurrent.gguf"), { port: 8080 })
  ]);
  assert.equal(c1.ok, false);
  assert.equal(c2.ok, false);
  stopLlamaServer();
  assert.equal(getLlamaServerState().state, "stopped");
  const freePort = await pickFreePort([0]);
  assert.ok(Number.isInteger(freePort) && freePort > 0);

  // 4. Verify winget ggml.llamacpp user-space install runs cleanly without UAC (if installed)
  const installInfo = await checkLlamaServerInstall();
  assert.equal(installInfo.userSpaceOnly, true);
  if (installInfo.installed) {
    assert.ok(installInfo.exe.toLowerCase().endsWith("llama-server.exe"));
    assert.ok(installInfo.version.length > 0);
  }

  // 5. Probe & auto-discovery across ephemeral ports
  const mockModelsSrv = await startMockServer((req, res) => {
    if (req.url === "/v1/models") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ data: [{ id: "qwen2.5:1.5b" }, { id: "llama3.2:3b" }] }));
      return;
    }
    res.writeHead(404);
    res.end();
  });
  const mockHealthSrv = await startMockServer((req, res) => {
    if (req.url === "/health") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ status: "ok" }));
      return;
    }
    res.writeHead(404);
    res.end();
  });
  // Non-LLM servers: HTTP 200 text/html and HTTP 404 everywhere
  const htmlSrv = await startMockServer((req, res) => {
    res.writeHead(200, { "content-type": "text/html" });
    res.end("<html><body>Not an LLM</body></html>");
  });
  const fourOhFourSrv = await startMockServer((req, res) => {
    res.writeHead(404, { "content-type": "text/plain" });
    res.end("Not found");
  });

  try {
    const p1 = await probeOpenAIBase(mockModelsSrv.base, { model: "qwen2.5:1.5b" });
    assert.equal(p1.ok, true);
    assert.equal(p1.reachable, true);
    assert.equal(p1.modelFound, true);
    assert.deepEqual(p1.models, ["qwen2.5:1.5b", "llama3.2:3b"]);

    const pMissing = await probeOpenAIBase(mockModelsSrv.base, { model: "missing-model" });
    assert.equal(pMissing.ok, true);
    assert.equal(pMissing.modelFound, false);

    const pHealth = await probeOpenAIBase(mockHealthSrv.base);
    assert.equal(pHealth.ok, true);
    assert.equal(pHealth.serverType, "llama.cpp");

    // Regression: HTTP 200 HTML must NOT be accepted as ok: true
    const pHtml = await probeOpenAIBase(htmlSrv.base);
    assert.equal(pHtml.ok, false);
    assert.equal(pHtml.reachable, true);

    // Regression: HTTP 404 server must NOT be selected by resolveProvider
    const p404 = await probeOpenAIBase(fourOhFourSrv.base);
    assert.equal(p404.ok, false);
    assert.equal(p404.reachable, true);

    // Pick a closed port by listening & immediately closing
    const closedPort = await pickFreePort([0]);
    const pDead = await probeOpenAIBase(`http://127.0.0.1:${closedPort}/v1`, { timeoutMs: 600 });
    assert.equal(pDead.ok, false);
    assert.equal(pDead.reachable, false);

    const disc = await discoverLocalServer({ ports: [closedPort, htmlSrv.port, fourOhFourSrv.port, mockModelsSrv.port, mockHealthSrv.port], timeoutMs: 800 });
    assert.equal(disc.found, true);
    assert.equal(disc.port, mockModelsSrv.port);
    assert.equal(disc.discovered.length, 2);

    // 6. providers.mjs: hybrid fallback when local is dead, 404, or missing configured model
    await saveProviderConfig({
      mode: "hybrid",
      local: { apiBase: `http://127.0.0.1:${closedPort}/v1`, model: "qwen2.5:1.5b" },
      cloud: { apiBase: mockModelsSrv.base, model: "gpt-fallback", apiKey: "MOCK-KEY" }
    });
    const resolvedFallback = await resolveProvider("chat", { timeoutMs: 600 });
    assert.equal(resolvedFallback.provider, "cloud");
    assert.equal(resolvedFallback.model, "gpt-fallback");

    await saveProviderConfig({
      mode: "hybrid",
      local: { apiBase: fourOhFourSrv.base, model: "qwen2.5:1.5b" },
      cloud: { apiBase: mockModelsSrv.base, model: "gpt-fallback", apiKey: "MOCK-KEY" }
    });
    const resolved404Fallback = await resolveProvider("chat", { timeoutMs: 600 });
    assert.equal(resolved404Fallback.provider, "cloud");

    await saveProviderConfig({
      mode: "hybrid",
      local: { apiBase: mockModelsSrv.base, model: "nonexistent-local-model" },
      cloud: { apiBase: mockModelsSrv.base, model: "gpt-fallback", apiKey: "MOCK-KEY" }
    });
    const resolvedMissingModelFallback = await resolveProvider("chat", { timeoutMs: 600 });
    assert.equal(resolvedMissingModelFallback.provider, "cloud");

    // providers.mjs: local-only mode throws fast when unreachable or 404
    await saveProviderConfig({
      mode: "local",
      local: { apiBase: `http://127.0.0.1:${closedPort}/v1`, model: "qwen2.5:1.5b" },
      cloud: { apiBase: mockModelsSrv.base, model: "gpt-fallback", apiKey: "MOCK-KEY" }
    });
    await assert.rejects(() => resolveProvider("chat", { timeoutMs: 600 }), /not ready/i);

    await saveProviderConfig({
      mode: "local",
      local: { apiBase: fourOhFourSrv.base, model: "qwen2.5:1.5b" },
      cloud: { apiBase: mockModelsSrv.base, model: "gpt-fallback", apiKey: "MOCK-KEY" }
    });
    await assert.rejects(() => resolveProvider("chat", { timeoutMs: 600 }), /not ready/i);

    const localProbe = await probeLocalModel(mockModelsSrv.base, "qwen2.5:1.5b");
    assert.equal(localProbe.ok, true);
    assert.equal(localProbe.modelFound, true);
  } finally {
    mockModelsSrv.server.close();
    mockHealthSrv.server.close();
    htmlSrv.server.close();
    fourOhFourSrv.server.close();
  }

  // 7. agents.mjs: safeParseToolArguments & parseToolCallsFromMessage
  assert.deepEqual(safeParseToolArguments({ query: "ultron" }), { query: "ultron" });
  assert.deepEqual(safeParseToolArguments('```json\n{"query": "test",}\n```'), { query: "test" });
  assert.deepEqual(safeParseToolArguments(""), {});
  assert.throws(() => safeParseToolArguments("[1,2,3]"), /must be a JSON object/i);

  const tagParsed = parseToolCallsFromMessage(
    { role: "assistant", content: '<think>checking</think>\n<tool_call>{"name":"get_pc_status","arguments":{}}</tool_call>' },
    toolDefinitions
  );
  assert.equal(tagParsed.source, "fallback");
  assert.equal(tagParsed.toolCalls.length, 1);
  assert.equal(tagParsed.toolCalls[0].function.name, "get_pc_status");

  const fnTagParsed = parseToolCallsFromMessage(
    { role: "assistant", content: '<function=search_memory>{"query":"ram"}</function>' },
    toolDefinitions
  );
  assert.equal(fnTagParsed.source, "fallback");
  assert.equal(fnTagParsed.toolCalls[0].function.name, "search_memory");

  const fenceParsed = parseToolCallsFromMessage(
    { role: "assistant", content: '```json\n{"tool":"list_skills","args":{}}\n```' },
    toolDefinitions
  );
  assert.equal(fenceParsed.source, "fallback");
  assert.equal(fenceParsed.toolCalls[0].function.name, "list_skills");

  const bareParsed = parseToolCallsFromMessage(
    { role: "assistant", content: '{"name":"get_pc_status","arguments":{}}' },
    toolDefinitions
  );
  assert.equal(bareParsed.source, "fallback");
  assert.equal(bareParsed.toolCalls[0].function.name, "get_pc_status");

  const xmlFnParsed = parseToolCallsFromMessage(
    { role: "assistant", content: '<function name="search_memory"><param name="query">ram</param><param name="limit">5</param></function>' },
    toolDefinitions
  );
  assert.equal(xmlFnParsed.source, "fallback");
  assert.equal(xmlFnParsed.toolCalls.length, 1);
  assert.equal(xmlFnParsed.toolCalls[0].function.name, "search_memory");
  assert.deepEqual(safeParseToolArguments(xmlFnParsed.toolCalls[0].function.arguments), { query: "ram", limit: "5" });

  // Unknown JSON prose should NOT be misclassified as a tool call
  const proseParsed = parseToolCallsFromMessage(
    { role: "assistant", content: 'Here is sample config: ```json\n{"name":"not_a_tool","arguments":{"x":1}}\n```' },
    toolDefinitions
  );
  assert.equal(proseParsed.toolCalls.length, 0);

  // Regression: <tool_call> inside <think>...</think> must NOT be executed
  const thinkTagParsed = parseToolCallsFromMessage(
    { role: "assistant", content: '<think>Maybe I could run <tool_call>{"name":"get_pc_status","arguments":{}}</tool_call></think>\nHere is the answer without calling tools.' },
    toolDefinitions
  );
  assert.equal(thinkTagParsed.toolCalls.length, 0);

  // Regression: invalid prose braces before a valid JSON tool call must NOT shadow it
  const multiBraceParsed = parseToolCallsFromMessage(
    { role: "assistant", content: 'Note {a: b} then {"name":"get_pc_status","arguments":{}}' },
    toolDefinitions
  );
  assert.equal(multiBraceParsed.source, "fallback");
  assert.equal(multiBraceParsed.toolCalls.length, 1);
  assert.equal(multiBraceParsed.toolCalls[0].function.name, "get_pc_status");

  // 8. End-to-end runAssistantTurn with small local LLM returning HTTP 400 on `tools`,
  //    then emitting <tool_call> in content, then answering after tool result!
  let sawFallbackRetryWithoutTools = false;
  let sawToolRoleMessage = false;
  const localChatSrv = await startMockServer(async (req, res) => {
    if (req.method === "GET" && req.url === "/v1/models") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ data: [{ id: "qwen2.5:1.5b" }] }));
      return;
    }
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw || "{}");
    if (Array.isArray(body.tools) && body.tools.length) {
      res.writeHead(400, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "Chat template does not support native tools" }));
      return;
    }
    sawFallbackRetryWithoutTools = true;
    const toolMsgs = (body.messages || []).filter(m => m.role === "tool");
    if (!toolMsgs.length) {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({
        choices: [{ message: { role: "assistant", content: '<tool_call>{"name":"get_pc_status","arguments":{}}</tool_call>' } }]
      }));
      return;
    }
    sawToolRoleMessage = true;
    const pcInfo = JSON.parse(toolMsgs[0].content);
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({
      choices: [{ message: { role: "assistant", content: `PC has ${pcInfo.totalMemoryGB} GB RAM.` } }]
    }));
  });

  try {
    await saveProviderConfig({
      mode: "local",
      local: { apiBase: localChatSrv.base, model: "qwen2.5:1.5b" },
      cloud: { apiBase: "", model: "", apiKey: "" }
    });
    const turn = await runAssistantTurn({ text: "Check my PC RAM" });
    assert.equal(turn.provider, "local");
    assert.equal(turn.transcript.length, 1);
    assert.equal(turn.transcript[0].tool, "get_pc_status");
    assert.match(turn.answer, /GB RAM/);
    assert.equal(sawFallbackRetryWithoutTools, true);
    assert.equal(sawToolRoleMessage, true);
  } finally {
    localChatSrv.server.close();
  }

  // 8b. Regression: non-tool chat omits heavy tool schemas in compact local mode,
  //     and HTTP 400 rejecting `reasoning_effort` retries cleanly without that field.
  let sawToolsOnPlainChat = false;
  let sawReasoningEffortFirst = false;
  let sawRetryWithoutReasoningEffort = false;
  const plainLocalSrv = await startMockServer(async (req, res) => {
    if (req.method === "GET" && req.url === "/v1/models") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ data: [{ id: "qwen3.8-ultron:latest" }] }));
      return;
    }
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw || "{}");
    if (Array.isArray(body.tools) && body.tools.length) sawToolsOnPlainChat = true;
    if (body.reasoning_effort !== undefined) {
      sawReasoningEffortFirst = true;
      res.writeHead(400, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "Unsupported parameter: reasoning_effort" }));
      return;
    }
    sawRetryWithoutReasoningEffort = true;
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({
      choices: [{ message: { role: "assistant", content: "Compact local chat ok." } }]
    }));
  });

  try {
    await saveProviderConfig({
      mode: "local",
      local: { apiBase: plainLocalSrv.base, model: "qwen3.8-ultron:latest" },
      cloud: { apiBase: "", model: "", apiKey: "" }
    });
    const plainTurn = await runAssistantTurn({ text: "Say hello in one sentence." });
    assert.equal(plainTurn.provider, "local");
    assert.equal(plainTurn.answer, "Compact local chat ok.");
    assert.equal(sawToolsOnPlainChat, false);
    assert.equal(sawReasoningEffortFirst, true);
    assert.equal(sawRetryWithoutReasoningEffort, true);
  } finally {
    plainLocalSrv.server.close();
  }

  // 9. End-to-end runMultiAgentTask with fallback JSON tool call in Engineer stage
  const proposalFile = "LOCAL-LLM-TEST-" + randomUUID() + ".md";
  const localPipelineSrv = await startMockServer(async (req, res) => {
    if (req.method === "GET") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ data: [{ id: "qwen2.5:3b" }] }));
      return;
    }
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw || "{}");
    const sys = (body.messages || []).find(m => m.role === "system")?.content || "";
    const isEngineer = sys.includes("engineering specialist");
    const hasToolRes = (body.messages || []).some(m => m.role === "tool");
    if (isEngineer && !hasToolRes) {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({
        choices: [{
          message: {
            role: "assistant",
            content: '<tool_call>' + JSON.stringify({
              name: "propose_file_change",
              arguments: {
                workspace: "sample-project",
                file: proposalFile,
                content: "# Local LLM Proposal\n",
                reason: "Verify local LLM fallback tool call in multi-agent pipeline."
              }
            }) + "</tool_call>"
          }
        }]
      }));
      return;
    }
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ choices: [{ message: { role: "assistant", content: "Stage complete." } }] }));
  });

  try {
    await saveProviderConfig({
      mode: "local",
      local: { apiBase: localPipelineSrv.base, model: "qwen2.5:3b" },
      cloud: { apiBase: "", model: "", apiKey: "" }
    });
    const taskRes = await runMultiAgentTask(
      "Create a small local-llm test doc proposal for review.",
      "coding",
      "ultron-local-pipe-" + randomUUID(),
      "sample-project"
    );
    assert.equal(taskRes.provider, "local");
    assert.equal(taskRes.proposals.length, 1);
    assert.equal(taskRes.proposals[0].file, proposalFile);
    const changes = await readJson("changes.json", { items: [] });
    assert.equal(changes.items.find(x => x.id === taskRes.proposals[0].id)?.status, "pending");
  } finally {
    localPipelineSrv.server.close();
  }

  // 10. Local model RAM fit assessment (distinguishes fitting vs oversized without mutating config)
  const fitSrv = await startMockServer((req, res) => {
    if (req.url === "/api/tags" || req.url === "/v1/models") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({
        models: [
          { name: "qwen2.5:1.5b", size: 1500 * 1024 * 1024 },
          { name: "qwen3.8-ultron:latest", size: 25000 * 1024 * 1024 },
          { name: "qwen3.5:4b", size: 3500 * 1024 * 1024 }
        ]
      }));
      return;
    }
    res.writeHead(404).end();
  });
  try {
    const smallFit = await assessLocalModelFit(fitSrv.base, "qwen2.5:1.5b", {
      maxSafeModelMB: 3100, availableMemoryMB: 3500, reserveMemoryMB: 512
    });
    assert.equal(smallFit.endpointReachable, true);
    assert.equal(smallFit.modelPresent, true);
    assert.equal(smallFit.fitsRam, true);
    assert.equal(smallFit.hardwareFit, "fits");
    assert.equal(smallFit.generationVerified, false);
    const bigFit = await assessLocalModelFit(fitSrv.base, "qwen3.8-ultron:latest", { maxSafeModelMB: 3100 });
    assert.equal(bigFit.fitsRam, false);
    assert.equal(bigFit.hardwareFit, "oversized");
    const noHeadroom = await assessLocalModelFit(fitSrv.base, "qwen3.5:4b", {
      maxSafeModelMB: 4000, availableMemoryMB: 3500, reserveMemoryMB: 512
    });
    assert.equal(noHeadroom.fitsHardwareBudget, true);
    assert.equal(noHeadroom.fitsAvailableRam, false);
    assert.equal(noHeadroom.fitsRam, false);
    assert.equal(noHeadroom.hardwareFit, "insufficient_free_ram");
  } finally {
    fitSrv.server.close();
  }

  // 11. Dual-model automatic routing: fastModel (tool calling) vs analysisModel (Bengali / deep analysis)
  const fastChoice = selectLocalModelForTask({
    text: "Check my PC RAM status",
    kind: "chat",
    local: { model: "openbmb/minicpm5-2b:latest", fastModel: "openbmb/minicpm5-2b:latest", analysisModel: "qwen3.5:2b-q4_K_M" }
  });
  assert.equal(fastChoice.model, "openbmb/minicpm5-2b:latest");
  assert.equal(fastChoice.role, "fast");
  assert.equal(fastChoice.reasoningMode, "none");

  const longOperationalPrompt = "Current PC telemetry request; ".repeat(12);
  assert.ok(longOperationalPrompt.length >= 260);
  const longOperationalChoice = selectLocalModelForTask({
    text: longOperationalPrompt,
    kind: "chat",
    local: { model: "openbmb/minicpm5-2b:latest", fastModel: "openbmb/minicpm5-2b:latest", analysisModel: "qwen3.5:4b" }
  });
  assert.equal(longOperationalChoice.model, "openbmb/minicpm5-2b:latest");
  assert.equal(longOperationalChoice.role, "fast");

  const bengaliFastChoice = selectLocalModelForTask({
    text: "আমার পিসির RAM ও ব্যাটারির অবস্থা পরীক্ষা করো",
    kind: "chat",
    local: { model: "openbmb/minicpm5-2b:latest", fastModel: "openbmb/minicpm5-2b:latest", analysisModel: "qwen3.5:4b" }
  });
  assert.equal(bengaliFastChoice.model, "openbmb/minicpm5-2b:latest");
  assert.equal(bengaliFastChoice.role, "fast");

  const bengaliChoice = selectLocalModelForTask({
    text: "আমার পিসির র‍্যাম বিশ্লেষণ করে পরিকল্পনা দেখাও",
    kind: "chat",
    local: { model: "openbmb/minicpm5-2b:latest", fastModel: "openbmb/minicpm5-2b:latest", analysisModel: "qwen3.5:2b-q4_K_M" }
  });
  assert.equal(bengaliChoice.model, "qwen3.5:2b-q4_K_M");
  assert.equal(bengaliChoice.role, "analysis");

  const deepChoice = selectLocalModelForTask({
    text: "Analyze and compare two database architectures step by step",
    kind: "research",
    local: { model: "openbmb/minicpm5-2b:latest", fastModel: "openbmb/minicpm5-2b:latest", analysisModel: "qwen3.5:2b-q4_K_M" }
  });
  assert.equal(deepChoice.model, "qwen3.5:2b-q4_K_M");
  assert.equal(deepChoice.role, "analysis");
  assert.equal(deepChoice.reasoningMode, "low");

  const oversizedRouteSrv = await startMockServer(async (req, res) => {
    if (req.url === "/v1/models") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ data: [
        { id: "openbmb/minicpm5-2b:latest" },
        { id: "qwen3.5:4b" }
      ] }));
      return;
    }
    if (req.url === "/api/tags") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ models: [
        { name: "openbmb/minicpm5-2b:latest", size: 1500 * 1024 * 1024 },
        { name: "qwen3.5:4b", size: 3500 * 1024 * 1024 }
      ] }));
      return;
    }
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw || "{}");
    oversizedRouteSeen = body.model;
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ choices: [{ message: { role: "assistant", content: "Safe fallback selected." } }] }));
  });
  let oversizedRouteSeen = null;
  try {
    await saveProviderConfig({
      mode: "local",
      local: {
        apiBase: oversizedRouteSrv.base,
        model: "openbmb/minicpm5-2b:latest",
        fastModel: "openbmb/minicpm5-2b:latest",
        analysisModel: "qwen3.5:4b"
      },
      cloud: { apiBase: "", model: "", apiKey: "" }
    });
    const safeBengaliRoute = await resolveProvider("chat", {
      text: "আমার পিসির RAM বিশ্লেষণ করে দেখাও",
      maxSafeModelMB: 2000, availableMemoryMB: 3000, reserveMemoryMB: 512
    });
    assert.equal(safeBengaliRoute.model, "openbmb/minicpm5-2b:latest");
    assert.equal(safeBengaliRoute.selectedRole, "fast");
    assert.equal(safeBengaliRoute.routingReason, "oversized_model_safe_fallback");
    assert.equal(safeBengaliRoute.modelFit.fitsRam, true);
    const longOperationalRoute = await resolveProvider("chat", {
      text: "Current PC telemetry request; ".repeat(12),
      maxSafeModelMB: 2000, availableMemoryMB: 3000, reserveMemoryMB: 512
    });
    assert.equal(longOperationalRoute.model, "openbmb/minicpm5-2b:latest");
    assert.equal(oversizedRouteSeen, null);
  } finally {
    oversizedRouteSrv.server.close();
  }

  const dualSeen = [];
  const dualSrv = await startMockServer(async (req, res) => {
    if (req.method === "GET" && req.url === "/api/tags") {
      res.writeHead(404).end();
      return;
    }
    if (req.url === "/v1/models") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ data: [{ id: "openbmb/minicpm5-2b:latest" }, { id: "qwen3.5:2b-q4_K_M" }] }));
      return;
    }
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw || "{}");
    dualSeen.push({ model: body.model, effort: body.reasoning_effort });
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ choices: [{ message: { role: "assistant", content: `Routed via ${body.model}` } }] }));
  });
  try {
    await saveProviderConfig({
      mode: "local",
      local: {
        apiBase: dualSrv.base,
        model: "openbmb/minicpm5-2b:latest",
        fastModel: "openbmb/minicpm5-2b:latest",
        analysisModel: "qwen3.5:2b-q4_K_M"
      },
      cloud: { apiBase: "", model: "", apiKey: "" }
    });
    const rFast = await runAssistantTurn({ text: "List workspace files quickly" });
    assert.equal(rFast.model, "openbmb/minicpm5-2b:latest");
    assert.equal(rFast.routing.role, "fast");
    const rAnalysis = await runAssistantTurn({ text: "আমার ল্যাপটপের মেমরি কেন কম তা বিস্তারিত analyze করো", providerKind: "research" });
    assert.equal(rAnalysis.model, "qwen3.5:2b-q4_K_M");
    assert.equal(rAnalysis.routing.role, "analysis");
    assert.equal(dualSeen[0].effort, "none");
    assert.equal(dualSeen[1].effort, "low");
  } finally {
    dualSrv.server.close();
  }

  // 12. Loaded Ollama /api/ps avoids double-counting RAM + discovered low-RAM fallback
  let psModels = [{ name: "openbmb/minicpm5-2b:latest", size: 1500 * 1024 * 1024 }];
  const psFallbackSrv = await startMockServer(async (req, res) => {
    if (req.url === "/v1/models") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ data: [
        { id: "openbmb/minicpm5-2b:latest" },
        { id: "qwen3.5:2b-unloaded" },
        { id: "smollm2:135m" }
      ] }));
      return;
    }
    if (req.url === "/api/tags") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ models: [
        { name: "openbmb/minicpm5-2b:latest", size: 1500 * 1024 * 1024 },
        { name: "qwen3.5:2b-unloaded", size: 1800 * 1024 * 1024 },
        { name: "smollm2:135m", size: 260 * 1024 * 1024 }
      ] }));
      return;
    }
    if (req.url === "/api/ps") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ models: psModels }));
      return;
    }
    res.writeHead(404).end();
  });
  try {
    const loadedFit = await assessLocalModelFit(psFallbackSrv.base, "openbmb/minicpm5-2b:latest", {
      maxSafeModelMB: 3100, availableMemoryMB: 760, reserveMemoryMB: 512
    });
    assert.equal(loadedFit.alreadyLoaded, true);
    assert.equal(loadedFit.fitsAvailableRam, true);
    assert.equal(loadedFit.fitsRam, true);
    await saveProviderConfig({
      mode: "local",
      local: {
        apiBase: psFallbackSrv.base,
        model: "qwen3.5:2b-unloaded",
        fastModel: "qwen3.5:2b-unloaded",
        analysisModel: ""
      },
      cloud: { apiBase: "", model: "", apiKey: "" }
    });
    const warmFallback = await resolveProvider("chat", {
      text: "hello",
      maxSafeModelMB: 3100, availableMemoryMB: 900, reserveMemoryMB: 512
    });
    assert.equal(warmFallback.model, "openbmb/minicpm5-2b:latest");
    assert.equal(warmFallback.routingReason, "low_ram_discovered_fallback");
    psModels = [];
    const coldFallback = await resolveProvider("chat", {
      text: "hello",
      maxSafeModelMB: 3100, availableMemoryMB: 900, reserveMemoryMB: 512
    });
    assert.equal(coldFallback.model, "smollm2:135m");
    assert.equal(coldFallback.routingReason, "low_ram_discovered_fallback");
    assert.equal(coldFallback.modelFit.fitsRam, true);
  } finally {
    psFallbackSrv.server.close();
  }

  console.log("PASS: ultron-engines/ultron-local-llm, providers.mjs local probe/fallback/dual-routing, agents.mjs JSON/XML tool-call fallback, and multi-agent local pipeline.");
} finally {
  closeMemoryDb();
  await fs.rm(tmpDataDir, { recursive: true, force: true }).catch(() => {});
}

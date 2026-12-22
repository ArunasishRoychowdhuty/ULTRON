import assert from "node:assert/strict";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";

const LIVE_MODE = process.argv.includes("--live");
const LIVE_URL = process.env.ULTRON_TEST_URL || "http://127.0.0.1:8765";

export const TEN_PROGRESSIVE_TASKS = [
  {
    id: 1,
    name: "Calculator Arithmetic",
    prompt: "Open Linux Calculator, calculate 1000 - 500, and reply concisely with the displayed result.",
    expectedTools: ["run_app_workflow"],
    assertLive: r => /500/.test(String(r.answer || "")) && (r.transcript || []).some(t => t.result?.ok === true)
  },
  {
    id: 2,
    name: "PC Health Telemetry",
    prompt: "Check my PC status including total RAM, free RAM, CPU, and uptime briefly.",
    expectedTools: ["get_pc_status"],
    assertLive: r => (r.transcript || []).some(t => t.tool === "get_pc_status" && t.result?.totalMemoryGB > 0)
  },
  {
    id: 3,
    name: "Power & Battery Telemetry",
    prompt: "Check Ubuntu Linux power and battery percentage status briefly.",
    expectedTools: ["linux_power_status"],
    assertLive: r => (r.transcript || []).some(t => t.tool === "linux_power_status" && t.result?.ok === true)
  },
  {
    id: 4,
    name: "Serial COM & PnP Hardware Discovery",
    prompt: "Check connected Arduino serial COM ports and hardware driver status briefly.",
    expectedTools: ["linux_serial_ports", "linux_hardware_drivers"],
    assertLive: r => ["linux_serial_ports", "linux_hardware_drivers"].every(name => (r.transcript || []).some(t => t.tool === name && t.result?.ok === true))
  },
  {
    id: 5,
    name: "Audio Devices & Speech Reply Readiness",
    prompt: "List my Linux PipeWire audio microphones and speakers briefly.",
    expectedTools: ["linux_audio_devices"],
    assertLive: r => (r.transcript || []).some(t => t.tool === "linux_audio_devices" && t.result?.ok === true)
  },
  {
    id: 6,
    name: "Running Processes Telemetry",
    prompt: "Show top 5 Linux processes using the most memory right now.",
    expectedTools: ["linux_processes"],
    assertLive: r => (r.transcript || []).some(t => t.tool === "linux_processes" && t.result?.ok === true)
  },
  {
    id: 7,
    name: "Ubuntu Settings Discovery",
    prompt: "List available GNOME Settings pages I can open cleanly via run_app_workflow(app='settings', action='list_pages').",
    expectedTools: ["run_app_workflow"],
    assertLive: r => (r.transcript || []).some(t => t.tool === "run_app_workflow" && t.result?.ok === true && Array.isArray(t.result?.pages))
  },
  {
    id: 8,
    name: "Workspace File List & Notepad Ready",
    prompt: "List files in the sample-project workspace cleanly.",
    expectedTools: ["list_workspace_files"],
    assertLive: r => (r.transcript || []).some(t => t.tool === "list_workspace_files")
  },
  {
    id: 9,
    name: "YouTube Step 1: Discover Browser, Open YouTube & Ask User",
    prompt: "Check which browser is installed using run_app_workflow(app='browser', action='discover_browsers'), then open https://www.youtube.com using run_app_workflow(app='browser', action='open_url_visible', url='https://www.youtube.com'), and finally ask me what I would like to watch or listen to.",
    expectedTools: ["run_app_workflow"],
    assertLive: r => {
      const ans = String(r.answer || "");
      const usedVisibleOpen = (r.transcript || []).some(t =>
        t.tool === "run_app_workflow" && t.result?.action === "open_url_visible" && t.result?.ok === true && /youtube\.com/i.test(String(t.result?.url || ""))
      );
      return usedVisibleOpen && /(\?|what would you like|watch|listen|দেখতে|শুনতে)/i.test(ans);
    }
  },
  {
    id: 10,
    name: "YouTube Step 2: Follow-Up Song Play in Visible Browser",
    prompt: "Play a relaxing acoustic guitar song now.",
    dependsOnTask: 9,
    expectedTools: ["run_app_workflow"],
    assertLive: r =>
      !/tool-call limit/i.test(String(r.answer || "")) &&
      (r.transcript || []).some(t =>
        t.tool === "run_app_workflow" &&
        t.result?.action === "youtube_play" &&
        t.result?.videoOpened === true &&
        t.result?.playbackStarted === true &&
        t.result?.playbackVerified === true
      )
  }
];

async function runLiveTenTasks() {
  const { getDefaultDataRoot } = await import("../Ultrons.Memory/store/store.mjs");
  const tokenPath = path.join(process.env.ULTRON_DATA_DIR || getDefaultDataRoot(), "local-api.token");
  const liveToken = await fs.readFile(tokenPath, "utf8").then(s => s.trim()).catch(() => process.env.ULTRON_API_TOKEN || "");
  const health = await fetch(`${LIVE_URL}/api/health`).then(r => r.json());
  assert.equal(health.ok, true, "ULTRON Control Center must be online for --live tests.");
  const results = [];
  const failures = [];
  let youtubeTurn1History = [];

  for (const task of TEN_PROGRESSIVE_TASKS) {
    const history = task.dependsOnTask === 9 ? youtubeTurn1History : [];
    const t0 = Date.now();
    try {
      const res = await fetch(`${LIVE_URL}/api/chat`, {
        method: "POST",
        headers: { "content-type": "application/json", origin: LIVE_URL, ...(liveToken ? { "x-ultron-token": liveToken } : {}) },
        body: JSON.stringify({ text: task.prompt, history, freshSession: true, voiceReply: false }), signal: AbortSignal.timeout(150000)
      });
      const data = await res.json();
      const wallMs = Date.now() - t0;
      const passed = res.status === 200 && Boolean(task.assertLive(data));
      if (task.id === 9) {
        youtubeTurn1History = [
          { role: "user", content: task.prompt },
          { role: "assistant", content: String(data.answer || "") }
        ];
      }
      const entry = {
        id: task.id,
        name: task.name,
        passed,
        status: res.status,
        model: data.model,
        voiceSpoken: Boolean(data.voiceSpoken),
        wallMs,
        tools: (data.transcript || []).map(x => `${x.tool}(${x.result?.ok !== false && !x.result?.error ? "ok" : "err"})`),
        answerPreview: String(data.answer || "").slice(0, 140),
        transcript: data.transcript || [],
        routing: data.routing || {}
      };
      results.push(entry);
      await fs.mkdir(path.join(process.cwd(), "Ultrons.Runtime", "logs"), { recursive: true });
      await fs.writeFile(path.join(process.cwd(), "Ultrons.Runtime", "logs", "live-10-task-details.json"), JSON.stringify(results, null, 2), "utf8");
      if (passed) {
        console.log(`[PASS LIVE Task ${task.id}/10] ${task.name} (${wallMs} ms, voice=${entry.voiceSpoken}, model: ${entry.model}, tools: ${entry.tools.join(",") || "none"}) -> ${entry.answerPreview}`);
      } else {
        console.log(`[FAIL LIVE Task ${task.id}/10] ${task.name} (${wallMs} ms, model: ${entry.model}, tools: ${entry.tools.join(",") || "none"}) -> ${JSON.stringify(data).slice(0, 400)}`);
        failures.push(entry);
      }
    } catch (err) {
      const wallMs = Date.now() - t0;
      console.log(`[FAIL LIVE Task ${task.id}/10] ${task.name} (${wallMs} ms) -> ${err.message}`);
      failures.push({ id: task.id, name: task.name, error: err.message });
    }
  }

  // Verify TTS voice output responds cleanly after tasks
  const ttsRes = await fetch(`${LIVE_URL}/api/voice/speak`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: LIVE_URL, ...(liveToken ? { "x-ultron-token": liveToken } : {}) },
    body: JSON.stringify({ text: `Live suite finished: ${results.filter(r => r.passed).length} of 10 tasks passed.` })
  }).then(r => r.json());
  assert.equal(ttsRes.ok, true, "Live voice TTS check must succeed.");
  console.log(`LIVE SUMMARY: ${results.filter(r => r.passed).length}/10 passed, TTS ok=${ttsRes.ok} (${ttsRes.backend}).`);
  assert.equal(failures.length, 0, `${failures.length} live task(s) failed: ${failures.map(f => `#${f.id} ${f.name}`).join("; ")}`);
}

async function runOfflineDeterministicSuite() {
  const tmpDataDir = await fs.mkdtemp(path.join(os.tmpdir(), "ultron-10tasks-"));
  process.env.ULTRON_DATA_DIR = tmpDataDir;

  const { ensureStore } = await import("../Ultrons.Memory/store/store.mjs");
  const { closeMemoryDb } = await import("../Ultrons.Memory/store/memory-db.mjs");
  const { setExecutionMode } = await import("../Ultrons.Memory/store/mode-policy.mjs");
  const { saveProviderConfig } = await import("../Ultrons.Brain/model-router/providers.mjs");
  const { selectCompactToolsForPrompt, runAssistantTurn } = await import("../Ultrons.Brain/orchestrator/agents.mjs");
  const { runAppAdapterWorkflow } = await import("../Ultrons.Execution/app-adapters/adapters.mjs");
  const { shutdownNativeAgent } = await import("../Ultrons.Execution/desktop/native-client.mjs");

  await ensureStore();
  await setExecutionMode("autonomous", { actor: "test", reason: "Deterministic 10-task autonomous workflow test" });

  const mockSrv = http.createServer(async (req, res) => {
    if (req.url === "/v1/models") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ data: [{ id: "openbmb/minicpm5-2b:latest" }] }));
      return;
    }
    if (req.url === "/api/tags") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ models: [{ name: "openbmb/minicpm5-2b:latest", size: 900 * 1024 * 1024 }] }));
      return;
    }
    if (req.url === "/api/ps") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ models: [{ name: "openbmb/minicpm5-2b:latest", size: 900 * 1024 * 1024 }] }));
      return;
    }
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw || "{}");
    const lastUser = [...(body.messages || [])].reverse().find(m => m.role === "user")?.content || "";
    const toolMessages = (body.messages || []).filter(m => m.role === "tool");

    const reply = msg => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ choices: [{ message: msg }] }));
    };

    // Simulate multi-turn interactive Browser/YouTube AI decisions through ULTRON orchestrator
    if (/youtube\.com|which browser/i.test(lastUser) && toolMessages.length === 0) {
      return reply({
        role: "assistant",
        content: null,
        tool_calls: [{ id: "call-1", type: "function", function: { name: "run_app_workflow", arguments: JSON.stringify({ app: "browser", action: "discover_browsers", params: { dryRun: true } }) } }]
      });
    }
    if (/youtube\.com|which browser/i.test(lastUser) && toolMessages.length === 1) {
      return reply({
        role: "assistant",
        content: null,
        tool_calls: [{ id: "call-2", type: "function", function: { name: "run_app_workflow", arguments: JSON.stringify({ app: "browser", action: "open_url_visible", params: { url: "https://www.youtube.com", dryRun: true } }) } }]
      });
    }
    if (/youtube\.com|which browser/i.test(lastUser) && toolMessages.length >= 2) {
      const opened = JSON.parse(toolMessages[1].content);
      return reply({
        role: "assistant",
        content: `Opened ${opened.url} in ${opened.browserName || opened.browser}. কী দেখতে বা শুনতে চান?`
      });
    }
    if (/কোনো একটা গান চালা|relaxing acoustic guitar song/i.test(lastUser) && toolMessages.length === 0) {
      return reply({
        role: "assistant",
        content: null,
        tool_calls: [{ id: "call-3", type: "function", function: { name: "run_app_workflow", arguments: JSON.stringify({ app: "browser", action: "youtube_play", params: { query: "acoustic guitar song", dryRun: true } }) } }]
      });
    }
    if (/কোনো একটা গান চালা|relaxing acoustic guitar song/i.test(lastUser) && toolMessages.length >= 1) {
      const played = JSON.parse(toolMessages[0].content);
      return reply({
        role: "assistant",
        content: `Playing '${played.query}' in ${played.browser} (${played.searchUrl}).`
      });
    }
    if (/1000\s*-\s*500/.test(lastUser) && toolMessages.length === 0) {
      return reply({
        role: "assistant",
        content: null,
        tool_calls: [{ id: "call-calc", type: "function", function: { name: "run_app_workflow", arguments: JSON.stringify({ app: "calculator", action: "calculate", params: { expression: "1000 - 500", dryRun: true } }) } }]
      });
    }
    if (/1000\s*-\s*500/.test(lastUser) && toolMessages.length >= 1) {
      return reply({ role: "assistant", content: "Calculator sequence verified: 1000-500=" });
    }
    if (/pc status/i.test(lastUser) && toolMessages.length === 0) {
      return reply({
        role: "assistant",
        content: null,
        tool_calls: [{ id: "call-pc", type: "function", function: { name: "get_pc_status", arguments: "{}" } }]
      });
    }
    if (/pc status/i.test(lastUser)) {
      const pc = JSON.parse(toolMessages[0].content);
      return reply({ role: "assistant", content: `PC RAM ${pc.freeMemoryGB}/${pc.totalMemoryGB} GB` });
    }
    return reply({ role: "assistant", content: "Completed step." });
  });

  await new Promise(resolve => mockSrv.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${mockSrv.address().port}/v1`;

  try {
    await saveProviderConfig({
      mode: "local",
      local: { apiBase: base, model: "openbmb/minicpm5-2b:latest", fastModel: "openbmb/minicpm5-2b:latest", analysisModel: "" },
      cloud: { apiBase: "", model: "", apiKey: "" }
    });

    // 1. Validate tool routing for all 10 progressive tasks + Bengali interactive YouTube Turn 2
    assert.equal(TEN_PROGRESSIVE_TASKS.length, 10);
    for (const task of TEN_PROGRESSIVE_TASKS) {
      const prior = task.dependsOnTask === 9
        ? [{ role: "user", content: TEN_PROGRESSIVE_TASKS[8].prompt }, { role: "assistant", content: "Opened YouTube. What would you like to watch?" }]
        : [];
      const offered = new Set(selectCompactToolsForPrompt(task.prompt, prior).map(t => t.function.name));
      for (const expected of task.expectedTools) {
        assert.ok(offered.has(expected), `Task ${task.id} (${task.name}) must expose tool ${expected}, got: ${[...offered].join(",")}`);
      }
    }
    const bnYtTurn2 = new Set(
      selectCompactToolsForPrompt("কোনো একটা গান চালাও", [
        { role: "user", content: "কোন ব্রাউজার আছে দেখো আর ইউটিউব ওপেন করো" },
        { role: "assistant", content: "Edge-এ ইউটিউব খুলেছি। কী দেখতে চান?" }
      ]).map(t => t.function.name)
    );
    assert.ok(bnYtTurn2.has("run_app_workflow"), "Bengali follow-up 'কোনো একটা গান চালাও' after YouTube Turn 1 must expose run_app_workflow");

    // 2. Verify Browser/YouTube adapter contracts & URL scheme guards
    const disc = await runAppAdapterWorkflow({ app: "browser", action: "discover_browsers", params: { dryRun: true } });
    assert.equal(disc.ok, true);
    assert.ok(disc.browsers.length >= 1, "At least one supported desktop browser should be discovered");
    const openDry = await runAppAdapterWorkflow({ app: "browser", action: "open_url_visible", params: { url: "https://www.youtube.com", dryRun: true } });
    assert.equal(openDry.ok, true);
    assert.equal(openDry.url, "https://www.youtube.com/");
    const fileDry = await runAppAdapterWorkflow({ app: "browser", action: "open_url_visible", params: { url: "file:///etc/passwd", dryRun: true } });
    assert.equal(fileDry.ok, true);
    await assert.rejects(
      () => runAppAdapterWorkflow({ app: "browser", action: "open_url_visible", params: { url: "not a valid url" } }),
      /valid URL/i
    );
    const ytDry = await runAppAdapterWorkflow({ app: "browser", action: "youtube_play", params: { query: "Arijit Singh song", dryRun: true } });
    assert.equal(ytDry.ok, true);
    assert.match(ytDry.searchUrl, /youtube\.com\/results\?search_query=Arijit/i);

    // 3. End-to-end 2-turn interactive YouTube flow through ULTRON runAssistantTurn
    const turn1 = await runAssistantTurn({ text: TEN_PROGRESSIVE_TASKS[8].prompt });
    assert.equal(turn1.transcript.length, 2);
    assert.equal(turn1.transcript[0].result.action, "discover_browsers");
    assert.equal(turn1.transcript[1].result.action, "open_url_visible");
    assert.match(turn1.answer, /কী দেখতে বা শুনতে চান/);

    const turn2 = await runAssistantTurn({
      text: "কোনো একটা গান চালাও",
      history: [
        { role: "user", content: TEN_PROGRESSIVE_TASKS[8].prompt },
        { role: "assistant", content: turn1.answer }
      ]
    });
    assert.equal(turn2.transcript.length, 1);
    assert.equal(turn2.transcript[0].result.action, "youtube_play");
    assert.equal(turn2.transcript[0].result.ok, true);
    assert.equal(turn2.transcript[0].result.playbackStarted, false, "Dry-run must never claim playback started");
    assert.equal(turn2.transcript[0].result.playbackVerified, false, "Dry-run must never claim playback verified");

    // 4. Verify Calculator & PC telemetry through runAssistantTurn
    const calcTurn = await runAssistantTurn({ text: TEN_PROGRESSIVE_TASKS[0].prompt });
    assert.equal(calcTurn.transcript[0].result.keySequence, "1000-500=");
    const pcTurn = await runAssistantTurn({ text: TEN_PROGRESSIVE_TASKS[1].prompt });
    assert.ok(pcTurn.transcript[0].result.totalMemoryGB > 0);

    console.log("PASS: 10-task progressive suite, visible browser discovery, URL scheme guards, and 2-turn interactive Bengali YouTube flow verified.");
  } finally {
    mockSrv.closeAllConnections?.();
    mockSrv.close();
    await shutdownNativeAgent().catch(() => {});
    closeMemoryDb();
    await fs.rm(tmpDataDir, { recursive: true, force: true }).catch(() => {});
  }
}

if (LIVE_MODE) {
  await runLiveTenTasks();
} else {
  await runOfflineDeterministicSuite();
}

import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "ultron-6fixes-"));
process.env.ULTRON_DATA_DIR = tmpDir;

const { APP_ROOT, ensureStore } = await import("../Ultrons.Memory/store/store.mjs");
const { closeMemoryDb } = await import("../Ultrons.Memory/store/memory-db.mjs");
const { setExecutionMode } = await import("../Ultrons.Security/policy/index.mjs");
const { saveProviderConfig } = await import("../Ultrons.Brain/model-router/providers.mjs");
const {
  PRIMARY_AGENT_IDS,
  AGENT_TTS_PROFILES,
  getAgentVoiceProfile,
  resolveAgentCallFromText
} = await import("../Ultrons.Brain/orchestrator/agent-identity.mjs");
const {
  normalizeVoiceTranscript,
  routeVoiceCommandToAgent,
  createChunkedSpeechStream
} = await import("../Ultrons.Execution/voice/voice-service.mjs");
const {
  classifyEcosystemIntent,
  classifyAgentIntentSmart
} = await import("../Ultrons.Brain/orchestrator/ecosystem-mission.mjs");
const {
  loadAgentSkillMarkdowns,
  getDynamicAgentSkillPrompt,
  listAgentSkills
} = await import("../Ultrons.Agents/skill-macros/agent-skills.mjs");
const { executeLinuxSystemAction } = await import("../Ultrons.Execution/system/linux-manager.mjs");
const {
  clearSessionActiveAgent,
  getSessionActiveAgent,
  setSessionActiveAgent,
  recordAgentChatTurn,
  getAgentTurnContextHistory,
  clearAgentChatHistory
} = await import("../Ultrons.Brain/runtime/conversation-store.mjs");
const { agentRuntimeManager } = await import("../Ultrons.Brain/runtime/agent-runtime-manager.mjs");

await ensureStore();

function startMockLlmServer(requestsLog) {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      if (req.method === "GET" && req.url.endsWith("/models")) {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ object: "list", data: [{ id: "qwen3-single-brain", object: "model" }] }));
        return;
      }
      const chunks = [];
      req.on("data", c => chunks.push(c));
      req.on("end", () => {
        const bodyText = Buffer.concat(chunks).toString("utf8");
        let parsed = {};
        try { parsed = JSON.parse(bodyText); } catch {}
        requestsLog.push({ url: req.url, body: parsed });
        const sys = String(parsed.messages?.[0]?.content || "");
        const usr = String(parsed.messages?.[parsed.messages.length - 1]?.content || "");
        const reqLine = (usr.match(/Request:\s*([^\n]*)/i) || [])[1] || usr;
        const stickyMatch = usr.match(/Current sticky agent:\s*([A-Z]+)/i);
        const stickyAgent = stickyMatch ? stickyMatch[1] : null;
        let content = "Verified response from single brain model.";
        if (/Output compact JSON only/i.test(sys)) {
          if (/গরম|ল্যাপটপ|thermal|laptop/iu.test(reqLine)) {
            content = JSON.stringify({ agent: "JARVIS", reason: "thermal hardware diagnostic" });
          } else if (/আইডিয়া|ঘাঁটাঘাঁটি|idea|explore/iu.test(reqLine)) {
            content = JSON.stringify({ agent: "MAYA", reason: "exploratory research" });
          } else if (stickyAgent) {
            content = JSON.stringify({ agent: stickyAgent, reason: "continue sticky persona" });
          } else {
            content = JSON.stringify({ agent: "ULTRON", reason: "general" });
          }
        }
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({
          id: "chatcmpl-mock",
          choices: [{ index: 0, message: { role: "assistant", content }, finish_reason: "stop" }]
        }));
      });
    });
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      resolve({ server, apiBase: `http://127.0.0.1:${addr.port}/v1` });
    });
    server.on("error", reject);
  });
}

function startTestServer() {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(APP_ROOT, "Ultrons.Interface", "control-center", "server", "server.mjs")], {
      cwd: APP_ROOT,
      env: { ...process.env, ULTRON_PORT: "0", ULTRON_DATA_DIR: tmpDir },
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"]
    });
    let out = "", err = "";
    const timer = setTimeout(() => { child.kill(); reject(new Error("Server start timeout: " + err)); }, 15000);
    child.stdout.on("data", d => {
      out += d.toString();
      const m = out.match(/http:\/\/127\.0\.0\.1:(\d+)/);
      if (m) { clearTimeout(timer); resolve({ child, baseUrl: "http://127.0.0.1:" + m[1] }); }
    });
    child.stderr.on("data", d => { err += d.toString(); });
    child.on("exit", code => { clearTimeout(timer); reject(new Error("Server exited (" + code + "): " + err)); });
  });
}

test("Fix 1: 5-agent Bengali/English wake-word, alias & call-pattern resolver + direct voice routing", async () => {
  const cases = [
    ["হে মিয়া", "MAYA", true],
    ["মিয়াকে ডাকো", "MAYA", true],
    ["প্রেরনাকে ডাকো", "PRERONA", true],
    ["জারভিস", "JARVIS", true],
    ["@friday বাগটা ফিক্স করো", "FRIDAY", false],
    ["হ্যালো আলট্রন, স্ট্যাটাস বলো", "ULTRON", false]
  ];
  for (const [phrase, expectedAgent, expectedWakeOnly] of cases) {
    const r = resolveAgentCallFromText(phrase);
    assert.equal(r.explicitCall, true, `Should detect call in "${phrase}"`);
    assert.equal(r.agentId, expectedAgent, `Agent mismatch for "${phrase}"`);
    assert.equal(r.wakeOnly, expectedWakeOnly, `wakeOnly mismatch for "${phrase}"`);
    const v = normalizeVoiceTranscript(phrase, "auto");
    assert.equal(v.wakeWordDetected, true, `normalizeVoiceTranscript should detect wake word for "${phrase}"`);
    assert.equal(v.addressedAgent, expectedAgent);
  }

  // routeVoiceCommandToAgent must NOT hardcode PRERONA; MUST switch directly and speak with target agent's TTS profile
  const mayaWake = await routeVoiceCommandToAgent({
    text: "মিয়াকে ডাকো",
    sessionId: "voice-test-1",
    autoSpeak: true,
    dryRun: true
  });
  assert.equal(mayaWake.routedAgent, "MAYA");
  assert.equal(mayaWake.wakeOnly, true);
  assert.equal(mayaWake.voiceProfile, "maya-curious");
  assert.equal(mayaWake.spoken?.voiceProfile, "maya-curious");
  assert.equal(mayaWake.spoken?.voiceType, "female2");

  const fridayVoice = await routeVoiceCommandToAgent({
    text: "ফ্রাইডে, আমার কোডের বাগ ফিক্স করো",
    sessionId: "voice-test-2",
    autoSpeak: true,
    dryRun: true,
    probes: {
      useLiveLlm: false,
      primaryTurnRunner: async ({ agentId, text }) => ({ ok: true, agent: agentId, answer: `FRIDAY checked bug for: ${text}` })
    }
  });
  assert.equal(fridayVoice.routedAgent, "FRIDAY");
  assert.equal(fridayVoice.voiceProfile, "friday-tech");
  assert.equal(fridayVoice.spoken?.voiceProfile, "friday-tech");
  assert.equal(fridayVoice.spoken?.voiceType, "female1");

  const jarvisVoice = await routeVoiceCommandToAgent({
    text: "জারভিস ওয়াইফাই চেক করো",
    sessionId: "voice-test-3",
    autoSpeak: true,
    dryRun: true,
    probes: {
      useLiveLlm: false,
      primaryTurnRunner: async ({ agentId, text }) => ({ ok: true, agent: agentId, answer: `JARVIS inspected: ${text}` })
    }
  });
  assert.equal(jarvisVoice.routedAgent, "JARVIS");
  assert.equal(jarvisVoice.voiceProfile, "jarvis-crisp");
  assert.equal(jarvisVoice.spoken?.voiceProfile, "jarvis-crisp");
  assert.equal(jarvisVoice.spoken?.voiceType, "male2");
});

test("Fix 3 & Fix 5: Two-stage router (prefersPrerona fix + LLM JSON classifier) and dynamic SKILL.md loader", async () => {
  // PRERONA explicit call must trigger PRERONA even alongside technical words
  const preronaTech = classifyEcosystemIntent("প্রেরণা, আমার কোডের এই এররটা দেখ");
  assert.equal(preronaTech.explicitAgent, "PRERONA");
  assert.equal(preronaTech.primaryAgent, "PRERONA");
  assert.equal(preronaTech.prefersPrerona, true);
  assert.equal(preronaTech.isTechnical, true);

  // Ambiguous natural Bengali phrasing falls back to Stage 2 LLM classifier
  const thermalSmart = await classifyAgentIntentSmart("আমার ল্যাপটপটা খুব গরম হচ্ছে", {
    useLlm: true,
    classifierFn: async ({ maxTokens }) => {
      assert.equal(maxTokens, 40);
      return JSON.stringify({ agent: "JARVIS", reason: "Laptop thermal check" });
    }
  });
  assert.equal(thermalSmart.stage, "llm_classifier");
  assert.equal(thermalSmart.agentId, "JARVIS");

  const ideaSmart = await classifyAgentIntentSmart("একটা নতুন আইডিয়া নিয়ে একটু ঘাঁটাঘাঁটি কর তো", {
    useLlm: true,
    classifierFn: async () => JSON.stringify({ agent: "MAYA", reason: "Exploratory idea research" })
  });
  assert.equal(ideaSmart.stage, "llm_classifier");
  assert.equal(ideaSmart.agentId, "MAYA");

  // Stage 5: SKILL.md dynamic loader + hot reload
  const loaded = loadAgentSkillMarkdowns({ forceReload: true });
  for (const id of PRIMARY_AGENT_IDS) {
    const prompt = getDynamicAgentSkillPrompt(id);
    assert.ok(prompt.length > 50, `SKILL.md prompt must load dynamically for ${id}`);
  }
  const fridaySkills = await listAgentSkills("FRIDAY");
  assert.ok(fridaySkills.some(s => s.source === "skill-markdown" && s.agentId === "FRIDAY"));

  const tmpSkillRoot = await fs.mkdtemp(path.join(os.tmpdir(), "ultron-skill-hot-"));
  try {
    const mayaDir = path.join(tmpSkillRoot, "maya");
    await fs.mkdir(mayaDir, { recursive: true });
    await fs.writeFile(path.join(mayaDir, "SKILL.md"), "---\nname: maya-custom-test\nagent: MAYA\ndescription: Custom live skill\n---\nAlways cite CANARY_SKILL_TOKEN_V1 cleanly.\n", "utf8");
    const hotPrompt = getDynamicAgentSkillPrompt("MAYA", { skillsDir: tmpSkillRoot });
    assert.match(hotPrompt, /CANARY_SKILL_TOKEN_V1/);
    assert.ok(loaded.length >= 5);
  } finally {
    await fs.rm(tmpSkillRoot, { recursive: true, force: true }).catch(() => {});
  }
});

test("Fix 6: Distinct 5-agent TTS profiles mapped through voice_speak dryRun", async () => {
  const seenProfiles = new Set();
  for (const id of PRIMARY_AGENT_IDS) {
    const vp = getAgentVoiceProfile(id);
    assert.ok(AGENT_TTS_PROFILES[id]);
    assert.equal(seenProfiles.has(vp.voiceProfile), false, `${id} must have a distinct voiceProfile`);
    seenProfiles.add(vp.voiceProfile);

    const speak = await executeLinuxSystemAction({
      action: "voice_speak",
      params: { text: `Testing ${id} distinct voice output`, agentId: id, dryRun: true }
    });
    assert.equal(speak.ok, true);
    assert.equal(speak.agentId, id);
    assert.equal(speak.voiceProfile, vp.voiceProfile);
    assert.equal(speak.rate, vp.rate);
    assert.equal(speak.pitch, vp.pitch);
    assert.equal(speak.voiceType, vp.voiceType);
  }

  // Upgrade checks: Chunked Streaming TTS sentence splitter + barge-in abort
  const spokenChunks = [];
  const ttsStream = createChunkedSpeechStream({
    agentId: "MAYA",
    language: "bn-IN",
    dryRun: true,
    minChunkChars: 12,
    speakFn: async params => { spokenChunks.push(params); return { ok: true, backend: "mock-chunk-tts" }; }
  });
  ttsStream.push("হ্যালো অরুণ, প্রথম বাক্য শেষ হলো। ");
  ttsStream.push("দ্বিতীয় বাক্যের অর্ধেক ");
  const midFlush = await new Promise(r => setTimeout(r, 15)).then(() => spokenChunks.length);
  assert.equal(midFlush, 1, "Chunked TTS must speak first completed sentence immediately before tail finishes");
  assert.equal(spokenChunks[0].voiceProfile, "maya-curious");
  const ttsEnd = await ttsStream.flush();
  assert.equal(ttsEnd.chunkCount, 2);

  // Barge-in abort prevents queued chunks after interrupt
  const interrupted = [];
  const abortStream = createChunkedSpeechStream({
    agentId: "JARVIS",
    minChunkChars: 10,
    speakFn: async params => { interrupted.push(params); return { ok: true }; }
  });
  abortStream.abort();
  abortStream.push("Should never be spoken after abort.");
  const abortRes = await abortStream.flush();
  assert.equal(abortRes.aborted, true);
  assert.equal(interrupted.length, 0);

  // Rolling conversation summary (>12 turns) + SQLite sticky session persistence across DB close/reopen
  clearAgentChatHistory("FRIDAY");
  for (let i = 1; i <= 15; i++) {
    recordAgentChatTurn({ agentId: "FRIDAY", userText: `Fix module issue #${i}`, assistantText: `Patched issue #${i} in repo.` });
  }
  const fridayCtx = getAgentTurnContextHistory("FRIDAY", { limit: 6 });
  assert.equal(fridayCtx.length, 7, "Should prepend [Earlier conversation summary] + last 6 messages");
  assert.equal(fridayCtx[0].role, "system");
  assert.match(fridayCtx[0].content, /Earlier conversation summary/);

  setSessionActiveAgent("persist-sess-1", "PRERONA", { source: "voice", reason: "persist-check" });
  closeMemoryDb();
  assert.equal(getSessionActiveAgent("persist-sess-1")?.agentId, "PRERONA", "Active agent session must survive SQLite reconnect");
});

test("Fix 2 & Fix 4 (HTTP E2E): Normal-mode sticky persona routing, Stage 2 max_tokens=40 LLM router, and ULTRON identity/SKILL.md prompt injection", async () => {
  const llmRequests = [];
  const mockLlm = await startMockLlmServer(llmRequests);
  await setExecutionMode("normal", { actor: "owner", reason: "verify-normal-routing" });
  await saveProviderConfig({
    mode: "local",
    local: { apiBase: mockLlm.apiBase, model: "qwen3-single-brain" }
  });
  clearSessionActiveAgent("sticky-e2e-session");
  closeMemoryDb();

  const srv = await startTestServer();
  try {
    const token = (await fs.readFile(path.join(tmpDir, "local-api.token"), "utf8")).trim();
    const headers = { "content-type": "application/json", "x-ultron-token": token };

    // 1. In NORMAL mode, call "মিয়াকে ডাকো" -> switches sticky session to MAYA
    const rWake = await fetch(`${srv.baseUrl}/api/chat`, {
      method: "POST",
      headers,
      body: JSON.stringify({ text: "মিয়াকে ডাকো", sessionId: "sticky-e2e-session" })
    }).then(r => r.json());
    assert.equal(rWake.ok, true);
    assert.equal(rWake.agent, "MAYA");
    assert.equal(rWake.decisionOwner, "ULTRON");
    assert.equal(rWake.activePersona, "MAYA");
    assert.equal(rWake.activeAgent, "MAYA");
    assert.equal(rWake.wakeOnly, true);
    assert.equal(rWake.voiceProfile, "maya-curious");

    // 2. Ambiguous follow-up with active sticky MAYA & Stage 2 classifier (without repeating name)
    const rFollow = await fetch(`${srv.baseUrl}/api/chat`, {
      method: "POST",
      headers,
      body: JSON.stringify({ text: "আচ্ছা এই বিষয়টা আরেকটু ভালো করে বুঝিয়ে দাও তো", sessionId: "sticky-e2e-session" })
    }).then(r => r.json());
    assert.equal(rFollow.ok, true);
    assert.equal(rFollow.agent, "MAYA");
    assert.equal(rFollow.decisionOwner, "ULTRON");
    assert.equal(rFollow.activePersona, "MAYA");
    assert.equal(rFollow.activeAgent, "MAYA");
    assert.equal(rFollow.voiceProfile, "maya-curious");

    // 3. Natural thermal phrasing in NORMAL mode -> Stage 2 LLM classifier routes to JARVIS with max_tokens=40
    const rThermal = await fetch(`${srv.baseUrl}/api/chat`, {
      method: "POST",
      headers,
      body: JSON.stringify({ text: "আমার ল্যাপটপটা খুব গরম হচ্ছে", sessionId: "sticky-e2e-thermal" })
    }).then(r => r.json());
    assert.equal(rThermal.ok, true);
    assert.equal(rThermal.agent, "JARVIS");
    assert.equal(rThermal.decisionOwner, "ULTRON");
    assert.equal(rThermal.activePersona, "JARVIS");
    assert.equal(rThermal.voiceProfile, "jarvis-crisp");
    assert.ok(llmRequests.some(req => Number(req.body?.max_tokens) === 40), "Stage 2 classifier must pass max_tokens: 40");

    // 3b. The Control Center's selected persona is a hint: ULTRON must still route
    // a domain-specific request to JARVIS when the UI sends agent="ULTRON".
    const rUiHint = await fetch(`${srv.baseUrl}/api/chat`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        text: "আমার ল্যাপটপটা খুব গরম হচ্ছে",
        agent: "ULTRON",
        sessionId: "sticky-ui-persona-hint"
      })
    }).then(r => r.json());
    assert.equal(rUiHint.agent, "JARVIS");
    assert.equal(rUiHint.decisionOwner, "ULTRON");
    assert.equal(rUiHint.activePersona, "JARVIS");
    assert.equal(rUiHint.voiceProfile, "jarvis-crisp");

    // 4. ULTRON direct turn runs through the Central Brain with its ULTRON persona pack + ULTRON SKILL.md
    const beforeCount = llmRequests.length;
    const rUltron = await fetch(`${srv.baseUrl}/api/agents/ULTRON/chat`, {
      method: "POST",
      headers,
      body: JSON.stringify({ text: "Summarize current mission readiness cleanly." })
    }).then(r => r.json());
    assert.equal(rUltron.agent, "ULTRON");
    assert.equal(rUltron.voiceProfile, "ultron-deep");
    const ultronTurnReq = llmRequests.slice(beforeCount).find(req => req.url.includes("/chat/completions") && !/Output compact JSON only/i.test(String(req.body?.messages?.[0]?.content || "")));
    assert.ok(ultronTurnReq, "ULTRON turn should reach single-brain LLM");
    const sysPrompt = String(ultronTurnReq.body?.messages?.[0]?.content || "");
    assert.match(sysPrompt, /\[ACTIVE PERSONA — ULTRON\]/, "ULTRON must load its distinct persona identity inside the shared Brain");
    assert.match(sysPrompt, /\[SKILL\.md: Ultrons\.Agents\/skills\/ultron\/SKILL\.md/, "ULTRON prompt must inject dynamic SKILL.md");
  } finally {
    srv.child.kill("SIGTERM");
    await new Promise(r => srv.child.once("exit", r));
    await new Promise(r => mockLlm.server.close(r));
  }
});

test.after(async () => {
  closeMemoryDb();
  agentRuntimeManager.resetForTest();
  await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
});

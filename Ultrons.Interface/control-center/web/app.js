const $ = (s, root = document) => root.querySelector(s);
const $$ = (s, root = document) => [...root.querySelectorAll(s)];
const CHAT_STORAGE_KEY = "ultron.chat.history.v1";
const SPEAK_STORAGE_KEY = "ultron.chat.speak.v1";
const VOICE_PROFILE_KEY = "ultron.voice.profile.v1";
const VOICE_LANG_KEY = "ultron.voice.lang.v1";
const VOICE_AUTOSEND_KEY = "ultron.voice.autosend.v1";
const VOICE_MODE_KEY = "ultron.voice.mode.v1";
const MAX_STORED_MESSAGES = 40;

const state = {
  data: null, v2: null, history: [], historyAgentId: "ULTRON",
  historySwitchToken: 0, chatHydrated: false, busy: false, recognition: null
};
const voiceState = {
  mode: "off", // off | standby | always_on | muted
  language: "auto",
  autoSend: true,
  micStream: null,
  audioCtx: null,
  analyser: null,
  rafId: 0,
  restartTimer: 0,
  awakeUntil: 0,
  ttsCooldownUntil: 0,
  selectedDeviceId: "",
  selectedDeviceLabel: "",
  hwDevices: [],
  sse: null,
  lastFinalKey: "",
  lastFinalAt: 0,
  pendingUtterances: [],
  pipelineStage: "idle",
  daemonReady: false,
  activeRequestId: ""
};
function esc(v = "") { return String(v).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])); }
function toast(m) { const e = $("#toast"); e.textContent = m; e.classList.add("show"); setTimeout(() => e.classList.remove("show"), 2600); }
async function api(url, options = {}) {
  const headers = { ...(options.headers || {}) };
  if (options.method && options.method !== "GET" && options.method !== "DELETE") {
    headers["content-type"] = "application/json";
  }
  const r = await fetch(url, { ...options, headers });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(d.error || "Request failed (" + r.status + ")");
  return d;
}

const PRIMARY_CHAT_AGENTS = Object.freeze(["ULTRON", "JARVIS", "MAYA", "FRIDAY", "PRERONA"]);

function normalizeChatAgentId(agentId = "ULTRON") {
  const id = String(agentId || "ULTRON").trim().toUpperCase();
  return PRIMARY_CHAT_AGENTS.includes(id) ? id : "ULTRON";
}

function getSelectedChatAgentId() {
  return normalizeChatAgentId(window.ultronEcosystem?.getActiveChatAgent?.() || state.historyAgentId);
}

function chatStorageKey(agentId) {
  return `${CHAT_STORAGE_KEY}.${normalizeChatAgentId(agentId)}`;
}

function loadChatHistory(agentId = state.historyAgentId) {
  const id = normalizeChatAgentId(agentId);
  try {
    const scopedKey = chatStorageKey(id);
    // Migrate the former shared browser history into ULTRON only; never copy it to peer agents.
    const raw = localStorage.getItem(scopedKey) || (id === "ULTRON" ? localStorage.getItem(CHAT_STORAGE_KEY) : null);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(m => m && (m.role === "user" || m.role === "assistant") && typeof m.content === "string")
      .slice(-MAX_STORED_MESSAGES);
  } catch {
    return [];
  }
}

function saveChatHistory(agentId = state.historyAgentId, history = state.history) {
  const id = normalizeChatAgentId(agentId);
  try {
    localStorage.setItem(chatStorageKey(id), JSON.stringify((Array.isArray(history) ? history : []).slice(-MAX_STORED_MESSAGES)));
  } catch {}
}

function renderAgentChatThread(agentId, messages = []) {
  const id = normalizeChatAgentId(agentId);
  const box = $("#chat-messages");
  if (!box) return;
  box.replaceChildren();
  if (!messages.length) {
    const greetings = {
      ULTRON: "ULTRON Command online. State your mission objective or review team readiness.",
      JARVIS: "JARVIS Systems online. What Ubuntu or desktop task should I inspect?",
      MAYA: "MAYA Research online. What topic or website should I investigate?",
      FRIDAY: "FRIDAY Engineering online. Which project or code issue should we work on?",
      PRERONA: "হ্যালো! আমি প্রেরণা। আজ তোমার দিন ও মন কেমন যাচ্ছে?"
    };
    addMessage("assistant", greetings[id], "READY", id);
    return;
  }
  for (const message of messages) {
    addMessage(message.role, message.content, message.meta || "SAVED", id);
  }
}

async function switchConversationAgent(agentId) {
  const id = normalizeChatAgentId(agentId);
  if (state.busy && state.historyAgentId !== id) {
    toast("বর্তমান উত্তরটি শেষ হলে Agent পরিবর্তন করতে পারবে।");
    return false;
  }

  state.historyAgentId = id;
  state.history = loadChatHistory(id);
  renderAgentChatThread(id, state.history);
  const switchToken = ++state.historySwitchToken;

  try {
    const result = await api(`/api/agents/${encodeURIComponent(id)}/chat/history?limit=60`);
    if (switchToken !== state.historySwitchToken || state.historyAgentId !== id) return false;
    const items = Array.isArray(result.items) ? result.items : [];
    state.history = items
      .map(m => ({ role: m.role, content: m.content, meta: m.meta || "SAVED", createdAt: m.createdAt || "" }))
      .slice(-MAX_STORED_MESSAGES);
    saveChatHistory(id, state.history);
    renderAgentChatThread(id, state.history);
    state.chatHydrated = true;
    return true;
  } catch {
    // Keep this agent's scoped local cache visible when the local server is unavailable.
    return false;
  }
}

const AGENT_TTS_CLIENT_PROFILES = Object.freeze({
  "ultron-deep": { agentId: "ULTRON", rate: -10, pitch: -28, voiceType: "male1", webRate: 0.91, webPitch: 0.76 },
  "jarvis-crisp": { agentId: "JARVIS", rate: 0, pitch: -10, voiceType: "male2", webRate: 0.98, webPitch: 0.90 },
  "maya-curious": { agentId: "MAYA", rate: 6, pitch: 20, voiceType: "female2", webRate: 1.03, webPitch: 1.08 },
  "friday-tech": { agentId: "FRIDAY", rate: 10, pitch: 12, voiceType: "female1", webRate: 1.05, webPitch: 1.02 },
  "prerona-warm": { agentId: "PRERONA", rate: -4, pitch: 28, voiceType: "female1", webRate: 0.96, webPitch: 1.12 }
});

function getVoiceProfile(overrideProfile = null) {
  if (overrideProfile && AGENT_TTS_CLIENT_PROFILES[overrideProfile]) return overrideProfile;
  const sel = $("#voice-profile");
  if (sel?.value) return sel.value;
  try { return localStorage.getItem(VOICE_PROFILE_KEY) || "ultron-deep"; } catch { return "ultron-deep"; }
}

function pickVoiceForProfile(voices, profile, text = "") {
  if (!Array.isArray(voices) || !voices.length) return null;
  const isBengali = /[\u0980-\u09FF]/.test(String(text || ""));
  if (isBengali) {
    const bnVoice = voices.find(v => /^bn(?:-|$)/i.test(v.lang || "") || /bengali/i.test(v.name || ""));
    if (bnVoice) return bnVoice;
  }
  if (profile === "mark") return voices.find(v => /mark/i.test(v.name)) || voices.find(v => /david/i.test(v.name)) || voices[0];
  if (profile === "david" || profile === "linux-native") return voices.find(v => /david|english/i.test(v.name)) || voices[0];
  if (profile === "prerona-warm") {
    return voices.find(v => /neerja|tanishaa|linda|aria|jenny|kalpana|samantha|female|woman|zira/i.test(v.name)) || voices[0];
  }
  if (profile === "maya-curious") {
    return voices.find(v => /alicia|jenny|sonia|natasha|aria|female|woman/i.test(v.name)) || voices[0];
  }
  if (profile === "friday-tech") {
    return voices.find(v => /annie|sonia|nabanita|clara|female|woman/i.test(v.name)) || voices[0];
  }
  if (profile === "jarvis-crisp") {
    return voices.find(v => /edward|ryan|daniel|george|brian|male/i.test(v.name)) || voices[0];
  }
  if (profile === "ultron-deep") {
    return voices.find(v => /adam|guy|mark|david|male|george|daniel|ravi|hemant/i.test(v.name)) || voices[0];
  }
  return voices[0];
}

async function speakText(text, { force = false, voiceProfile = null, agentId = null } = {}) {
  const toggle = $("#speak-replies");
  if (!force && !toggle?.checked) return { ok: false, skipped: true };
  const clean = String(text || "")
    .replace(/https?:\/\/\S+/gi, " a web link ")
    .replace(/[\x60*_#>[\]|~]+/g, " ")
    .replace(/[\u2600-\u27BF\u{1F300}-\u{1FAFF}â€¢Â·]+/gu, " ")
    .replace(/\s+/g, " ").trim().slice(0, 380);
  if (!clean) return { ok: false, skipped: true };
  const profile = getVoiceProfile(voiceProfile);
  const spec = AGENT_TTS_CLIENT_PROFILES[profile] || {
    agentId: agentId || "ULTRON",
    rate: profile === "ultron-deep" ? -10 : 0,
    pitch: profile === "ultron-deep" ? -28 : 0,
    voiceType: "male1",
    webRate: profile === "ultron-deep" ? 0.91 : 0.98,
    webPitch: profile === "ultron-deep" ? 0.78 : 0.96
  };
  voiceState.ttsCooldownUntil = Date.now() + Math.min(12000, Math.max(1800, clean.length * 45));

  try {
    const native = await api("/api/voice/speak", {
      method: "POST",
      body: JSON.stringify({
        text: clean,
        agentId: agentId || spec.agentId,
        voiceProfile: profile,
        voiceType: spec.voiceType,
        rate: spec.rate,
        pitch: spec.pitch,
        volume: 100
      })
    });
    if (native?.ok === true) {
      voiceState.ttsCooldownUntil = Date.now() + 650;
      return { ...native, clientFallback: false };
    }
  } catch {}

  if (!("speechSynthesis" in window)) {
    voiceState.ttsCooldownUntil = Date.now() + 500;
    return { ok: false, error: "Linux and browser speech output are unavailable." };
  }
  return await new Promise(resolve => {
    try {
      window.speechSynthesis.cancel();
      const utter = new SpeechSynthesisUtterance(clean);
      const voices = window.speechSynthesis.getVoices();
      const chosen = pickVoiceForProfile(voices, profile, clean);
      if (chosen) utter.voice = chosen;
      utter.pitch = spec.webPitch ?? (profile === "ultron-deep" ? 0.78 : 0.96);
      utter.rate = spec.webRate ?? (profile === "ultron-deep" ? 0.91 : 0.98);
      utter.volume = 1;
      let settled = false;
      const finish = result => {
        if (settled) return;
        settled = true;
        voiceState.ttsCooldownUntil = Date.now() + 500;
        resolve(result);
      };
      utter.onend = () => finish({ ok: true, backend: "browser-speechSynthesis", voice: chosen?.name || "system-default" });
      utter.onerror = event => finish({ ok: false, error: event.error || "Browser speech synthesis failed." });
      window.speechSynthesis.speak(utter);
      setTimeout(() => {
        if (!settled && !window.speechSynthesis.speaking && !window.speechSynthesis.pending) {
          finish({ ok: false, error: "Browser speech synthesis did not start." });
        }
      }, 1600);
    } catch (error) {
      voiceState.ttsCooldownUntil = Date.now() + 500;
      resolve({ ok: false, error: String(error?.message || error) });
    }
  });
}

function setVoicePipeline(stage, detail = "") {
  const allowed = new Set(["idle", "starting", "listening", "captured", "handoff", "thinking", "tools", "speaking", "ready", "muted", "error", "reconnecting"]);
  const next = allowed.has(stage) ? stage : "idle";
  voiceState.pipelineStage = next;
  const root = $("#ultron-console");
  if (root) root.dataset.pipeline = next;
  const labels = {
    idle: "SYSTEM STANDBY", starting: "STARTING LOCAL VOICE", listening: "LISTENING",
    captured: "VOICE CAPTURED", handoff: "SENDING TO ULTRON BRAIN", thinking: "THINKING",
    tools: "EXECUTING TOOLS", speaking: "VOICE RESPONSE", ready: "READY",
    muted: "MICROPHONE MUTED", error: "PIPELINE ERROR", reconnecting: "RECONNECTING VOICE"
  };
  const label = $("#voice-pipeline-label");
  const description = $("#voice-pipeline-detail");
  const confidence = $("#voice-conf-label");
  if (label) label.textContent = labels[next] || "SYSTEM";
  if (description) description.textContent = String(detail || "");
  if (confidence) confidence.textContent = next.toUpperCase();
  const badge = $("#chat-ready-badge");
  if (badge) badge.textContent = next === "error" ? "CHECK PIPELINE" : next === "ready" || next === "idle" ? "CORE READY" : labels[next];
  window.ultronEcosystem?.setPipelineState?.(next);
}

function renderToolSummary(transcript = []) {
  const box = $("#voice-tool-summary");
  if (!box) return;
  box.replaceChildren();
  if (!Array.isArray(transcript) || !transcript.length) return;
  for (const step of transcript.slice(0, 6)) {
    const result = step?.result;
    const failed = Boolean(result?.error || result?.ok === false || step?.error);
    const pill = document.createElement("span");
    pill.className = "voice-tool-pill " + (failed ? "fail" : "ok");
    pill.textContent = (failed ? "[FAIL] " : "[OK] ") + String(step?.tool || "tool").replace(/_/g, " ");
    box.append(pill);
  }
}
function page(name) {
  $$(".page").forEach(x => x.classList.toggle("active", x.id === "page-" + name));
  $$(".nav-item").forEach(x => x.classList.toggle("active", x.dataset.page === name));
  $("#page-label").textContent = ({ overview: "Overview", chat: "Command Center", tasks: "Agent Tasks", memory: "Memory Core", skills: "Skill Engine", computer: "Desktop Control", settings: "Model & Settings" })[name] || name;
}
$$(".nav-item").forEach(b => b.addEventListener("click", () => page(b.dataset.page)));
$$("[data-go]").forEach(b => b.addEventListener("click", () => page(b.dataset.go)));
$("#refresh-btn").addEventListener("click", () => refresh({ includeEngineStatus: true }).then(() => toast("System data refreshed.")).catch(e => toast(e.message)));

function renderOverview() {
  const d = state.data; if (!d) return;
  $("#metric-memory").textContent = d.memory.length; $("#metric-skills").textContent = d.skills.filter(x => x.enabled !== false).length;
  $("#metric-tasks").textContent = d.tasks.length; $("#metric-approvals").textContent = d.changes.length;
  $("#last-updated").textContent = "UPDATED " + new Date().toLocaleTimeString();
  $("#pc-cpu").textContent = d.pc.cpu; $("#pc-os").textContent = d.pc.platform + " · " + d.pc.release;
  $("#pc-ram").textContent = (d.pc.totalGB - d.pc.freeGB).toFixed(1) + " / " + d.pc.totalGB + " GB";
  $("#ram-bar").style.width = Math.min(100, (d.pc.totalGB - d.pc.freeGB) / d.pc.totalGB * 100) + "%";
  $("#pc-uptime").textContent = d.pc.uptimeHours + "h"; $("#pc-cores").textContent = d.pc.cores + " CPU threads";
  $("#activity-list").innerHTML = d.events.length ? d.events.slice(0, 6).map(e => '<div class="activity-row"><i class="activity-mark"></i><div class="activity-copy"><strong>' + esc(e.message) + '</strong><span>' + esc(e.type) + ' · ' + new Date(e.at).toLocaleString() + '</span></div></div>').join("") : '<div class="empty-state">No system activity yet.</div>';
  const p = d.providers;
  const mode = p.mode || "hybrid";
  const activeReady = mode === "local" ? p.local.configured : mode === "cloud" ? p.cloud.configured : (p.cloud.configured || p.local.configured);
  const primaryModel = mode === "local"
    ? (p.local.configured ? p.local.model : "Local model not configured")
    : mode === "cloud"
      ? (p.cloud.configured ? p.cloud.model : "Cloud model not configured")
      : (p.cloud.configured ? p.cloud.model : (p.local.configured ? p.local.model : "Model not configured"));
  const modelDesc = mode === "local"
    ? (p.local.configured ? "Local reasoning active; cloud fallback disabled." : "Local mode selected; configure a local model.")
    : mode === "cloud"
      ? (p.cloud.configured ? "Cloud reasoning active." : "Cloud mode selected; configure a cloud model.")
      : (p.cloud.configured ? "Cloud reasoning available; hybrid routing enabled." : p.local.configured ? "Local model connected." : "Set up a local or cloud model to enable reasoning.");
  $("#model-mode").textContent = mode.toUpperCase() + " · " + (activeReady ? "MODEL READY" : "NOT CONFIGURED");
  $("#system-status").textContent = "ONLINE"; $("#chat-model-name").textContent = primaryModel;
  $("#chat-model-desc").textContent = modelDesc;
  renderHardware(d.pc);
}
function renderHardware(pc) { $("#desktop-hardware").innerHTML = [["Operating system", pc.platform + " " + pc.release], ["Processor", pc.cpu], ["Logical cores", pc.cores], ["Installed memory", pc.totalGB + " GB"], ["Free memory", pc.freeGB + " GB"], ["System uptime", pc.uptimeHours + " hours"]].map(x => '<div class="hardware-detail"><span>' + esc(x[0]) + '</span><strong>' + esc(x[1]) + '</strong></div>').join(""); }
function renderTasks() {
  const tasks = state.data?.tasks || [];
  const missionsById = new Map((state.data?.missions || []).map(m => [m.id, m]));
  $("#task-list").innerHTML = tasks.length ? tasks.map(t => {
    const m = missionsById.get(t.id);
    const nodes = m?.dagNodes || t.dagNodes || t.stages || [];
    const status = m?.status || t.status || "unknown";
    const canReconcile = status === "reconciliation_required";
    const canResume = status === "paused" || status === "interrupted";
    const canCancel = ["running", "queued", "planning", "paused", "interrupted", "reconciliation_required"].includes(status);
    const canAutonomy = Boolean(m && ["running", "queued", "planning", "paused", "interrupted"].includes(status));
    const lease = m?.autonomyLease || null;
    const controls = (canReconcile || canResume || canCancel || canAutonomy)
      ? '<div class="task-create-bottom" style="margin-top:10px;">' +
        (canReconcile ? '<button class="primary-btn" data-mission-reconcile="confirm_completed" data-mission-id="' + esc(t.id) + '">Confirm External Step Done</button><button class="soft-btn" data-mission-reconcile="retry_node" data-mission-id="' + esc(t.id) + '">Authorize Retry</button>' : '') +
        (canResume ? '<button class="primary-btn" data-mission-resume="' + esc(t.id) + '">Resume Checkpoint</button>' : '') +
        (canAutonomy && lease?.active ? '<button class="soft-btn" data-mission-autonomy-revoke="' + esc(t.id) + '" data-lease-id="' + esc(lease.leaseId) + '">Revoke L2 lease (' + Number(lease.remaining || 0) + ' left)</button>' : '') +
        (canAutonomy && !lease?.active ? '<button class="primary-btn" data-mission-autonomy-grant="' + esc(t.id) + '">Grant L2 autonomy</button>' : '') +
        (canCancel ? '<button class="soft-btn" data-mission-cancel="' + esc(t.id) + '">Cancel</button>' : '') +
        '</div>'
      : '';
    return '<article class="panel task-card"><div class="task-card-top"><div><div class="eyebrow">' + esc(t.taskType || "AGENT MISSION") + (m?.riskTier ? ' · ' + esc(m.riskTier) : '') + (m?.checkpointId ? ' · ' + esc(m.checkpointId) : '') + '</div><h3>' + esc(t.objective) + '</h3></div><span class="task-status ' + esc(status) + '">' + esc(status.toUpperCase()) + '</span></div><div class="task-objective">Workspace: ' + esc(t.workspace || "—") + ' · Created ' + new Date(t.createdAt).toLocaleString() + '</div><div class="task-progress"><i style="width:' + Number(t.progress || 0) + '%"></i></div><div class="stage-list">' + nodes.map(s => '<span class="stage ' + esc(s.status) + '">' + esc(s.title || s.name) + ' · ' + esc(s.status) + (s.idempotent === false ? ' · non-idempotent' : '') + '</span>').join("") + '</div>' + controls + (t.error || m?.error ? '<div class="task-result">Status note: ' + esc(t.error || m?.error) + '</div>' : "") + (t.result ? '<div class="task-result">' + esc(t.result) + '</div>' : "") + '</article>';
  }).join("") : '<div class="empty-state panel">No agent tasks yet.</div>';

  $$("[data-mission-reconcile]").forEach(b => b.addEventListener("click", async () => {
    try {
      await api("/api/missions/" + b.dataset.missionId + "/reconcile", { method: "POST", body: JSON.stringify({ decision: b.dataset.missionReconcile }) });
      await refresh();
      toast("Mission node reconciled.");
    } catch (e) { toast(e.message); }
  }));
  $$("[data-mission-resume]").forEach(b => b.addEventListener("click", async () => {
    try {
      const result = await api("/api/missions/" + b.dataset.missionResume + "/resume", { method: "POST", body: "{}" });
      await refresh();
      toast(result.status === "resuming" ? "Mission resume started from its persisted checkpoint." : "Mission resume request accepted.");
    } catch (e) { toast(e.message); }
  }));
  $$("[data-mission-cancel]").forEach(b => b.addEventListener("click", async () => {
    try {
      await api("/api/missions/" + b.dataset.missionCancel + "/cancel", { method: "POST", body: "{}" });
      await refresh();
      toast("Mission cancelled.");
    } catch (e) { toast(e.message); }
  }));
  $$("[data-mission-autonomy-grant]").forEach(b => b.addEventListener("click", async () => {
    const missionId = b.dataset.missionAutonomyGrant;
    const classes = ["app.launch", "desktop.window.focus", "desktop.window.manage"];
    const message = [
      "Grant L2 mission autonomy for 30 minutes or 40 actions (whichever comes first)?",
      "Allowed classes: app.launch, desktop.window.focus, desktop.window.manage.",
      "This does NOT authorize shell commands, package installation/removal, arbitrary file writes, browser form submission, external publishing/payments, or privileged/root operations.",
      "The lease is mission-bound, audited and revocable."
    ].join("\n\n");
    if (!confirm(message)) return;
    b.disabled = true;
    try {
      const result = await api("/api/missions/" + missionId + "/autonomy/grant", {
        method: "POST",
        body: JSON.stringify({ confirmed: true, level: "L2", classes, ttlSeconds: 1800, budget: 40 })
      });
      await refresh();
      toast("L2 mission lease granted: " + (result.lease?.remaining ?? 40) + " actions available.");
    } catch (e) {
      toast(e.message);
    } finally {
      b.disabled = false;
    }
  }));
  $$("[data-mission-autonomy-revoke]").forEach(b => b.addEventListener("click", async () => {
    const missionId = b.dataset.missionAutonomyRevoke;
    if (!confirm("Revoke this mission's active L2 autonomy lease now?")) return;
    b.disabled = true;
    try {
      await api("/api/missions/" + missionId + "/autonomy/revoke", {
        method: "POST",
        body: JSON.stringify({ confirmed: true, leaseId: b.dataset.leaseId || "" })
      });
      await refresh();
      toast("Mission autonomy lease revoked.");
    } catch (e) {
      toast(e.message);
    } finally {
      b.disabled = false;
    }
  }));
}
function renderV2Overview() {
  const v2 = state.v2;
  const execMode = (v2?.executionMode?.mode || state.data?.executionMode || "normal").toUpperCase();
  const modeBadge = $("#v2-exec-mode-badge");
  if (modeBadge) modeBadge.textContent = execMode;

  const brainEl = $("#v2-brain-runtime");
  if (brainEl && v2?.brainRuntime) {
    const br = v2.brainRuntime;
    const activeJob = br.activeJob ? `${br.activeJob.agent} (${br.activeJob.priority})` : "IDLE";
    const waylandTxt = v2.wayland?.ok
      ? `${v2.wayland.sessionType || "wayland"} · portal ${v2.wayland.screencast ? "OK" : "limited"}`
      : (v2.wayland?.sessionType || "checked");
    brainEl.innerHTML = [
      ["Execution Policy", `${execMode} (separate from Model & Voice modes)`],
      ["Active Model / Provider", `${br.activeProvider || state.data?.providers?.mode || "local"} · ${br.activeModel || state.data?.providers?.local?.model || "single-slot"}`],
      ["Brain Queue", `Active: ${activeJob} · Queued: ${br.queuedCount || 0} · Completed: ${br.stats?.completed || 0} · Budget: ${br.tokenBudget || 8192} tok`],
      ["Process & System RAM", `${br.rssMB || 0} MB RSS · ${br.freeMemGB || 0} / ${br.totalMemGB || 0} GB free`],
      ["Wayland & AT-SPI2", waylandTxt]
    ].map(([k, v]) => '<div class="hardware-detail"><span>' + esc(k) + '</span><strong>' + esc(v) + '</strong></div>').join("");
  }

  const modeHist = v2?.executionMode?.history || state.data?.modeHistory || [];
  const renderModeRows = el => {
    if (!el) return;
    el.innerHTML = modeHist.length ? modeHist.slice(0, 6).map(h =>
      '<div class="activity-row"><i class="activity-mark"></i><div class="activity-copy"><strong>' +
      esc((h.detail?.mode || h.action || "normal").toUpperCase()) + ' · ' + esc(h.actor || "owner") +
      (h.detail?.reason ? ' (' + esc(h.detail.reason) + ')' : '') +
      '</strong><span>' + new Date(h.createdAt).toLocaleString() + '</span></div></div>'
    ).join("") : '<div class="empty-state">No mode switches recorded yet.</div>';
  };
  renderModeRows($("#v2-mode-history"));
  renderModeRows($("#settings-mode-history"));

  const secEl = $("#v2-security-dashboard");
  const secBadge = $("#v2-security-badge");
  if (secEl && v2?.security) {
    const sec = v2.security;
    const auditOk = Boolean(sec.auditChain?.valid);
    if (secBadge) {
      secBadge.textContent = sec.killSwitch ? "KILL-SWITCH ON" : (auditOk ? "VERIFIED" : "CHECK AUDIT");
      secBadge.classList.toggle("ready", !sec.killSwitch && auditOk);
    }
    secEl.innerHTML = [
      ["Kill-Switch", sec.killSwitch ? "ACTIVE (All mutations halted)" : "INACTIVE"],
      ["Audit Hash Chain", auditOk ? `VALID (${sec.auditChain?.count || 0} entries)` : "INVALID"],
      ["Privileged Broker", sec.broker?.connected ? `CONNECTED (${sec.broker.serviceAccount || "polkit"} · ${sec.broker?.elevationPolicy?.model || "scoped"})` : "STANDBY / STOPPED"],
      ["Failed Auth Rejections", `${sec.failedAuth?.total || 0} total (401: ${sec.failedAuth?.unauthorized401 || 0}, 403: ${sec.failedAuth?.forbidden403 || 0})`]
    ].map(([k, v]) => '<div class="hardware-detail"><span>' + esc(k) + '</span><strong>' + esc(v) + '</strong></div>').join("");

    const evEl = $("#v2-security-events");
    if (evEl) {
      const recent = sec.failedAuth?.recent || [];
      evEl.innerHTML = recent.length ? recent.slice(0, 6).map(r =>
        '<div class="activity-row"><i class="activity-mark"></i><div class="activity-copy"><strong>' +
        esc(`${r.status} ${r.method} ${r.path}`) + '</strong><span>' + esc(r.error) + ' · ' + new Date(r.at).toLocaleTimeString() + '</span></div></div>'
      ).join("") : '<div class="empty-state">No failed auth rejections.</div>';
    }
  }
}

function renderV2AgentsAndTraces() {
  const agentsEl = $("#v2-agents-grid");
  if (agentsEl) {
    const agents = state.v2?.agents || [];
    agentsEl.innerHTML = agents.length ? agents.map(a =>
      '<article class="v2-agent-card"><div class="v2-agent-top"><strong>' + esc(a.id) +
      '</strong><span class="v2-risk-badge">' + esc((a.status || "standby").toUpperCase()) + ' · ' + esc(a.maxRiskLevel) + '</span></div><p>' +
      esc(a.responsibility) + (a.currentTask ? ' — Active: ' + esc(a.currentTask) : '') +
      '</p><div class="v2-chip-row"><span class="v2-chip">scope: ' +
      esc(a.memoryScope) + '</span><span class="v2-chip">tools: ' + Number(a.allowedToolsCount || 0) +
      '</span><span class="v2-chip">traces: ' + Number(a.traceCount || 0) +
      '</span><span class="v2-chip">timeout: ' + Number(a.defaultTimeoutSeconds || 0) + 's</span></div></article>'
    ).join("") : '<div class="empty-state panel">Agent registry unavailable.</div>';
  }

  const tracesEl = $("#v2-traces-list");
  if (tracesEl) {
    const traces = state.v2?.traces?.recent || [];
    tracesEl.innerHTML = traces.length ? traces.slice(0, 12).map(t =>
      '<article class="panel task-card"><div class="task-card-top"><div><div class="eyebrow">' +
      esc((t.agentId || "agent").toUpperCase()) + ' · ' + esc(t.riskLevel || "L0") +
      (t.approvalRef ? ' · APR ' + esc(t.approvalRef.slice(0, 12)) : '') +
      '</div><h3>' + esc(t.taskId || t.toolCallId || t.id) + '</h3></div><span class="task-status ' +
      (t.errorInfo ? 'failed' : (t.verification?.verified ? 'completed' : '')) + '">' +
      (t.errorInfo ? 'ERROR' : (t.verification?.verified ? 'VERIFIED' : 'RECORDED')) +
      '</span></div><p class="task-objective">' + esc((t.inputSummary || "").slice(0, 200)) +
      (t.outputSummary ? ' -> ' + esc(t.outputSummary.slice(0, 200)) : '') +
      '</p>' + (t.errorInfo ? '<div class="task-result">' + esc(t.errorInfo) + '</div>' : '') + '</article>'
    ).join("") : '<div class="empty-state panel">No task traces recorded yet.</div>';
  }
}

function renderChanges() {
  const rows = state.data?.changes || [];
  const actionsEl = $("#actions-list");
  if (actionsEl) {
    const actions = state.data?.pendingActions || [];
    actionsEl.innerHTML = actions.length ? actions.map(a =>
      '<article class="panel task-card"><div class="task-card-top"><div><div class="eyebrow">NORMAL MODE · ACTION APPROVAL · ' +
      esc(a.riskLevel || "L2") + '</div><h3>' + esc(a.tool) + '</h3></div><span class="task-status">PENDING</span></div>' +
      (a.expectedConsequences ? '<p class="task-objective"><strong>Expected consequences:</strong> ' + esc(a.expectedConsequences) + '</p>' : '') +
      '<pre class="task-result" style="max-height:180px;overflow:auto;">' + esc(JSON.stringify(a.args || {}, null, 2)) +
      '</pre><div class="task-create-bottom"><button class="soft-btn" data-reject-action="' + esc(a.id) +
      '">Reject</button><button class="primary-btn" data-approve-action="' + esc(a.id) + '">Approve &amp; execute</button></div></article>'
    ).join("") : "";
    $$("[data-approve-action]").forEach(b => b.addEventListener("click", async () => { try { await api("/api/actions/" + b.dataset.approveAction + "/approve", { method: "POST", body: "{}" }); await refresh(); toast("Action approved and executed."); } catch (e) { toast(e.message); } }));
    $$("[data-reject-action]").forEach(b => b.addEventListener("click", async () => { try { await api("/api/actions/" + b.dataset.rejectAction + "/reject", { method: "POST", body: "{}" }); await refresh(); toast("Action rejected."); } catch (e) { toast(e.message); } }));
  }
  const histEl = $("#action-history-list");
  if (histEl) {
    const hist = state.data?.actionHistory || [];
    histEl.innerHTML = hist.length ? hist.slice(0, 6).map(a =>
      '<article class="panel task-card"><div class="task-card-top"><div><div class="eyebrow">APPROVAL HISTORY · ' +
      esc(a.riskLevel || "L2") + (a.approvalRef ? ' · REF ' + esc(a.approvalRef.slice(0, 12)) : '') +
      '</div><h3>' + esc(a.tool) + '</h3></div><span class="task-status ' +
      (a.status === "approved" ? "completed" : "failed") + '">' + esc((a.status || "").toUpperCase()) +
      '</span></div><p class="task-objective">' + esc(a.expectedConsequences || "") + ' · Reviewed ' +
      (a.reviewedAt ? new Date(a.reviewedAt).toLocaleString() : "") + '</p></article>'
    ).join("") : "";
  }
  const el = $("#changes-list"); if (!el) return;
  el.innerHTML = rows.length ? rows.map(x => {
    const stats = (x.isNewFile ? "NEW FILE · " : "") + "+" + Number(x.added || 0) + " / -" + Number(x.removed || 0) + " lines";
    const sourceTag = x.source ? " · " + esc(x.source.toUpperCase()) : "";
    const diffText = x.diff || x.preview || "";
    const fullContentBlock = typeof x.content === "string"
      ? '<details style="margin:8px 0;"><summary style="cursor:pointer;font-size:12px;opacity:.85;">View full proposed file (' + Number(x.contentLength || x.content.length) + ' chars)</summary><pre class="task-result" style="max-height:360px;overflow:auto;">' + esc(x.content) + '</pre></details>'
      : "";
    return '<article class="panel task-card"><div class="task-card-top"><div><div class="eyebrow">OWNER APPROVAL · ' + esc(x.workspace) + sourceTag + ' · ' + esc(stats) + '</div><h3>' + esc(x.file) + '</h3></div><span class="task-status">PENDING</span></div><p class="task-objective">' + esc(x.reason) + '</p><pre class="task-result" style="max-height:420px;overflow:auto;">' + esc(diffText) + '</pre>' + fullContentBlock + '<div class="task-create-bottom"><button class="soft-btn" data-reject-change="' + esc(x.id) + '">Reject</button><button class="primary-btn" data-approve-change="' + esc(x.id) + '">Approve & apply</button></div></article>';
  }).join("") : '<div class="empty-state panel">No changes awaiting review.</div>';
  $$("[data-approve-change]").forEach(b => b.addEventListener("click", async () => { if (!confirm("Apply this proposed change to the project workspace?")) return; try { await api("/api/changes/" + b.dataset.approveChange + "/approve", { method: "POST", body: "{}" }); await refresh(); toast("Approved change applied."); } catch (e) { toast(e.message); } }));
  $$("[data-reject-change]").forEach(b => b.addEventListener("click", async () => { try { await api("/api/changes/" + b.dataset.rejectChange + "/reject", { method: "POST", body: "{}" }); await refresh(); toast("Proposal rejected."); } catch (e) { toast(e.message); } }));

  const recentEl = $("#recent-changes-list");
  if (recentEl) {
    const recent = state.data?.recentChanges || [];
    recentEl.innerHTML = recent.length ? recent.map(x => {
      const canRollback = x.status === "approved";
      return '<article class="panel task-card"><div class="task-card-top"><div><div class="eyebrow">' + esc(x.workspace) + ' · ' + esc((x.source || "ultron").toUpperCase()) + '</div><h3>' + esc(x.file) + '</h3></div><span class="task-status ' + esc(x.status) + '">' + esc((x.status || "").toUpperCase()) + '</span></div><p class="task-objective">' + esc(x.reason || "") + '</p>' + (canRollback ? '<div class="task-create-bottom"><span class="muted small">Applied ' + new Date(x.reviewedAt || x.createdAt).toLocaleString() + '</span><button class="soft-btn" data-rollback-change="' + esc(x.id) + '">Rollback change</button></div>' : '') + '</article>';
    }).join("") : '<div class="empty-state panel">No applied changes yet.</div>';
    $$("[data-rollback-change]").forEach(b => b.addEventListener("click", async () => {
      if (!confirm("Revert this file change back to its pre-approval backup?")) return;
      try { await api("/api/changes/" + b.dataset.rollbackChange + "/rollback", { method: "POST", body: "{}" }); await refresh(); toast("Change rolled back."); }
      catch (e) { toast(e.message); }
    }));
  }
}
function renderMemory() {
  const netEl = $("#v2-memory-networks");
  const nets = state.v2?.memory?.networks || state.data?.memoryGateway?.networks;
  if (netEl && nets) {
    netEl.innerHTML = ["world", "experience", "entity_summary", "belief"]
      .map(k => '<span class="v2-chip">' + esc(k) + ': ' + Number(nets[k] || 0) + '</span>')
      .join("");
  }
  const sumEl = $("#v2-entity-summaries");
  const summaries = state.v2?.memory?.entitySummaries || [];
  if (sumEl) {
    sumEl.innerHTML = summaries.length ? summaries.slice(0, 8).map(es =>
      '<div class="activity-row"><i class="activity-mark"></i><div class="activity-copy"><strong>' +
      esc(es.display_name || es.entity_key) + ' · conf ' + Number(es.confidence || 0).toFixed(2) +
      '</strong><span>' + esc(es.summary) + '</span></div></div>'
    ).join("") : '<div class="empty-state">No entity summaries reflected yet.</div>';
  }

  const q = ($("#memory-search").value || "").toLowerCase();
  const rows = (state.data?.memory || []).filter(x => (x.text + " " + (x.tier || "") + " " + x.category + " " + (x.rootCause || "") + " " + (x.verifiedFix || "")).toLowerCase().includes(q));
  $("#memory-list").innerHTML = rows.length ? rows.map(x => {
    const tierLabel = (x.tier || x.category || "semantic").toUpperCase();
    const meta = x.metadata || {};
    const stateTag = meta.verificationState ? ` · ${meta.verificationState.toUpperCase()} (${Number(meta.confidence ?? 0.5).toFixed(2)})` : "";
    const extra = (x.rootCause ? '<p><strong>Root cause:</strong> ' + esc(x.rootCause) + '</p>' : '') + (x.verifiedFix ? '<p><strong>Verified fix:</strong> ' + esc(x.verifiedFix) + '</p>' : '');
    return '<article class="memory-item"><div><strong>' + esc(tierLabel) + esc(stateTag) + ' · ' + new Date(x.createdAt).toLocaleDateString() + (x.source ? ' · ' + esc(x.source) : '') + '</strong><p>' + esc(x.text) + '</p>' + extra + '</div><div class="v2-mem-actions"><button type="button" data-mem-fb="helpful" data-mem-id="' + esc(x.id) + '">Helpful</button><button type="button" data-mem-fb="stale" data-mem-id="' + esc(x.id) + '">Stale</button><button type="button" data-mem-fb="wrong" data-mem-id="' + esc(x.id) + '">Wrong</button><button class="danger" data-delete-memory="' + esc(x.id) + '">Remove</button></div></article>';
  }).join("") : '<div class="empty-state panel">No matching memories.</div>';
  $$("[data-mem-fb]").forEach(b => b.addEventListener("click", async () => {
    try {
      const r = await api("/api/memory/feedback", { method: "POST", body: JSON.stringify({ memoryId: b.dataset.memId, signal: b.dataset.memFb }) });
      await refresh();
      toast("Memory feedback saved (" + r.verificationState + ", conf " + r.confidence + ").");
    } catch (e) { toast(e.message); }
  }));
  $$("[data-delete-memory]").forEach(b => b.addEventListener("click", async () => { try { await api("/api/memory/" + b.dataset.deleteMemory, { method: "DELETE" }); await refresh(); toast("Memory removed."); } catch (e) { toast(e.message); } }));
}
function renderSkills() {
  const rows = state.data?.skills || [];
  $("#skill-list").innerHTML = rows.length ? rows.map(s => {
    const enabled = s.enabled !== false;
    const pending = s.pendingActivation === true;
    const canActivate = pending && s.sandboxVerified === true && typeof s.benchmarkScore === "number" && Number.isFinite(s.benchmarkScore);
    const stateLabel = pending ? (canActivate ? "APPROVE & ENABLE" : "VALIDATION REQUIRED") : (enabled ? "ENABLED" : "DISABLED");
    const disabled = pending && !canActivate ? "disabled" : "";
    const metaBadges = [
      "v" + Number(s.version || 1),
      s.sandboxVerified ? "SANDBOX VERIFIED" : "UNVERIFIED",
      typeof s.benchmarkScore === "number" && Number.isFinite(s.benchmarkScore) && s.benchmarkScore > 0 ? "SCORE " + s.benchmarkScore : ""
    ].filter(Boolean).join(" · ");
    const instructions = s.instructions
      ? '<details class="skill-details"><summary>Review full instructions</summary><pre style="white-space:pre-wrap;max-height:240px;overflow:auto;">' + esc(s.instructions) + '</pre></details>'
      : '';
    const actionBar = '<div class="task-create-bottom" style="margin-top:8px;">' +
      (s.instructions ? '<button class="soft-btn" type="button" data-skill-verify="' + esc(s.id) + '">Verify in Sandbox</button>' : '') +
      (Number(s.version || 1) > 1 ? '<button class="soft-btn" type="button" data-skill-rollback="' + esc(s.id) + '">Rollback</button>' : '') +
      '</div>';
    return '<article class="skill-card"><div class="skill-card-top"><small>' + esc(s.category || "CUSTOM") + ' · ' + esc(metaBadges) + (pending ? ' · AWAITING OWNER REVIEW' : '') + '</small><button class="switch ' + (enabled ? "on" : "") + '" data-skill-toggle="' + esc(s.id) + '" data-enabled="' + enabled + '" data-pending="' + pending + '" ' + disabled + '>' + stateLabel + '</button></div><h3>' + esc(s.name) + '</h3><p>' + esc(s.description) + '</p>' + instructions + actionBar + (pending ? '<p class="muted small">Benchmark passed. Review the instructions above; this skill remains disabled until you approve it.</p>' : '') + '</article>';
  }).join("") : '<div class="empty-state panel">No skills available.</div>';
  $$("[data-skill-toggle]").forEach(b => b.addEventListener("click", async () => {
    const isPending = b.dataset.pending === "true";
    if (isPending && !window.confirm("Enable this benchmarked skill? Continue only after reviewing its full instructions.")) return;
    try {
      if (isPending) {
        await api("/api/skills/" + b.dataset.skillToggle + "/activate", { method: "POST", body: JSON.stringify({ approvalRef: "ui-owner-approve" }) });
      } else {
        await api("/api/skills/" + b.dataset.skillToggle, { method: "POST", body: JSON.stringify({ enabled: b.dataset.enabled !== "true" }) });
      }
      await refresh();
      toast("Skill status updated.");
    } catch (e) { toast(e.message); }
  }));
  $$("[data-skill-verify]").forEach(b => b.addEventListener("click", async () => {
    const s = rows.find(x => x.id === b.dataset.skillVerify);
    if (!s) return;
    b.disabled = true;
    try {
      const r = await api("/api/skills/verify", {
        method: "POST",
        body: JSON.stringify({ id: s.id, name: s.name, description: s.description, instructions: s.instructions, category: s.category })
      });
      await refresh();
      toast(r.passed ? "Isolated sandbox & benchmark passed (score " + r.score + ")." : "Sandbox verification failed.");
    } catch (e) { toast(e.message); } finally { b.disabled = false; }
  }));
  $$("[data-skill-rollback]").forEach(b => b.addEventListener("click", async () => {
    if (!confirm("Roll back this skill to its previous backup version?")) return;
    try {
      await api("/api/skills/" + b.dataset.skillRollback + "/rollback", { method: "POST", body: "{}" });
      await refresh();
      toast("Skill rolled back.");
    } catch (e) { toast(e.message); }
  }));
}
function renderSettings() {
  const execMode = state.data?.executionMode === "autonomous" ? "autonomous" : "normal";
  const pill = $("#execution-mode-pill"), pillLabel = $("#execution-mode-label");
  if (pill) pill.dataset.execMode = execMode;
  if (pillLabel) pillLabel.textContent = execMode === "autonomous" ? "MODE: AUTONOMOUS" : "MODE: NORMAL";
  const modeSel = $("#execution-mode-select"), modeState = $("#execution-mode-state"), modeDesc = $("#execution-mode-desc");
  if (modeSel) modeSel.value = execMode;
  if (modeState) { modeState.textContent = execMode.toUpperCase(); modeState.classList.toggle("ready", execMode === "autonomous"); }
  if (modeDesc && state.data?.executionModeInfo?.description) modeDesc.textContent = state.data.executionModeInfo.description;
  const p = state.data?.providers; if (!p) return;
  $("#provider-mode").value = p.mode || "hybrid"; $("#cloud-base").value = p.cloud.apiBase || ""; $("#cloud-model").value = p.cloud.model || "";
  $("#local-base").value = p.local.apiBase || ""; $("#local-model").value = p.local.model || "";
  $("#cloud-state").textContent = p.cloud.configured ? "CONFIGURED" : "NOT SET"; $("#cloud-state").classList.toggle("ready", p.cloud.configured);
  $("#local-state").textContent = p.local.configured ? "CONFIGURED" : "OPTIONAL"; $("#local-state").classList.toggle("ready", p.local.configured);
}
function renderSafetyControls() {
  const active = Boolean(state.data?.killSwitch);
  const statusEl = $("#kill-switch-status");
  const btnEl = $("#kill-switch-btn");
  if (statusEl) statusEl.textContent = active ? "Safety Kill-Switch: ACTIVE (Execution Halted)" : "Safety Kill-Switch: INACTIVE";
  if (btnEl) btnEl.textContent = active ? "Release Kill-Switch" : "Activate Kill-Switch";
}

async function refreshEngineStatus() {
  const el = $("#engine-status-grid");
  if (!el) return;
  try {
    const e = await api("/api/engine/status");
    const disc = e.localLlm?.serverDiscovery || {};
    const llmModels = disc.models?.length || e.localLlm?.ggufModels?.length || 0;
    const llmText = disc.found
      ? "READY (" + (disc.serverType || "local") + ", " + llmModels + " models)"
      : "OFFLINE";
    const agy = e.antigravitySdk || {};
    const runtimeSubs = agy.runtimeSubagents?.length || 0;
    const agyText = agy.ok
      ? "READY (" + runtimeSubs + " primary agents" + (agy.operationalReady ? ", provider live" : ", provider offline") + ")"
      : "NOT READY";
    const gitText = e.git?.available
      ? (e.git.repoInitialized ? "READY (" + (e.git.branch || "git") + "@" + (e.git.headCommit || "head") + ")" : (e.git.version || "CLI ONLY (no .git)"))
      : "MISSING";
    const rows = [
      ["Native Linux Engine", e.nativeLinuxEngine?.built ? "READY (" + (e.nativeLinuxEngine.processRssMB || 0) + " MB RSS)" : "NOT BUILT"],
      ["Orchestrator Engine", agyText],
      ["ULTRON Engineering Engine", e.codeEngine?.installed ? "READY v" + (e.codeEngine.version || "") : "MISSING"],
      ["Local LLM Runtime", llmText],
      ["Assistant & Watchdog", (e.runtimeHealth?.status || "unknown").toUpperCase() + " (" + (e.runtimeHealth?.rssMB || 0) + " MB RSS)"],
      ["Git Rollback VCS", gitText],
      ["5-Tier FTS5 Memory", (e.memoryStats?.total ?? 0) + " records"],
      ["Audit Hash Chain", e.auditChain?.valid ? "VALID (" + (e.auditChain.count || 0) + " entries)" : "CHECK REQUIRED"]
    ];
    el.innerHTML = rows.map(r => '<div class="hardware-detail"><span>' + esc(r[0]) + '</span><strong>' + esc(r[1]) + '</strong></div>').join("");
  } catch (err) {
    el.innerHTML = '<div class="hardware-detail"><span>Engine Status</span><strong>' + esc(err.message) + '</strong></div>';
  }
}

async function refreshDesktopControl() {
  const powerEl = $("#desktop-power");
  const winEl = $("#desktop-windows");
  const autoEl = $("#desktop-automation-status");
  if (!powerEl && !winEl && !autoEl) return;
  try {
    const d = await api("/api/computer/windows");
    if (powerEl) {
      const p = d.power || {};
      if (p.ok === false) {
        powerEl.innerHTML = '<div class="hardware-detail"><span>Power Telemetry</span><strong>' + esc(p.error || "Unavailable") + '</strong></div>';
      } else {
        const ac = p.acOnline === true ? "AC Plugged In" : p.acOnline === false ? "On Battery" : "Unknown";
        const pct = p.batteryPercent !== undefined && p.batteryPercent !== 255 ? p.batteryPercent + "%" : "N/A";
        const saver = p.batterySaver ? "ON" : "OFF";
        powerEl.innerHTML = [
          ["Power Source", ac],
          ["Battery Level", pct + (p.charging ? " (Charging)" : "")],
          ["Battery Saver", saver]
        ].map(r => '<div class="hardware-detail"><span>' + esc(r[0]) + '</span><strong>' + esc(r[1]) + '</strong></div>').join("");
      }
    }
    if (autoEl) {
      autoEl.innerHTML = [
        ["CDP Headless Browser", d.browserOpen ? "ACTIVE SESSION" : "IDLE (READY)"]
      ].map(r => '<div class="hardware-detail"><span>' + esc(r[0]) + '</span><strong>' + esc(r[1]) + '</strong></div>').join("");
    }
    if (winEl) {
      const list = Array.isArray(d.windows) ? d.windows.slice(0, 10) : [];
      if (!list.length) {
        winEl.innerHTML = '<div class="empty-state">No visible windows detected.</div>';
      } else {
        winEl.innerHTML = list.map(w =>
          '<div class="hardware-detail" style="flex-direction:column;align-items:flex-start;gap:6px;">' +
            '<div><strong>' + esc(w.title || "(Untitled)") + '</strong> <small class="muted">HWND ' + esc(w.hwnd) + '</small></div>' +
            '<div style="display:flex;gap:6px;flex-wrap:wrap;">' +
              '<button class="soft-btn" type="button" data-win-action="focus" data-hwnd="' + esc(w.hwnd) + '">Focus</button>' +
              '<button class="soft-btn" type="button" data-win-action="minimize" data-hwnd="' + esc(w.hwnd) + '">Min</button>' +
              '<button class="soft-btn" type="button" data-win-action="maximize" data-hwnd="' + esc(w.hwnd) + '">Max</button>' +
              '<button class="soft-btn" type="button" data-win-action="restore" data-hwnd="' + esc(w.hwnd) + '">Restore</button>' +
              '<button class="soft-btn" type="button" data-win-uia="' + esc(w.hwnd) + '">UIA</button>' +
              '<button class="soft-btn" type="button" data-win-cap="' + esc(w.hwnd) + '">Capture</button>' +
              '<button class="soft-btn" type="button" data-win-action="close_safe" data-hwnd="' + esc(w.hwnd) + '">Close</button>' +
            '</div>' +
          '</div>'
        ).join("");
        $$("[data-win-action]", winEl).forEach(btn => {
          btn.addEventListener("click", async () => {
            const action = btn.dataset.winAction;
            const hwnd = Number(btn.dataset.hwnd);
            try {
              await api("/api/computer/window", { method: "POST", body: JSON.stringify({ action, hwnd }) });
              toast("Window action '" + action + "' executed.");
              await refreshDesktopControl();
            } catch (e) {
              toast(e.message);
            }
          });
        });
        $$("[data-win-uia]", winEl).forEach(btn => {
          btn.addEventListener("click", async () => {
            const hwnd = Number(btn.dataset.winUia);
            const outEl = $("#uia-inspect-output");
            try {
              const r = await api("/api/computer/uia", { method: "POST", body: JSON.stringify({ mode: "tree", hwnd, maxDepth: 3, maxNodes: 25 }) });
              if (outEl) outEl.textContent = "UIA HWND " + hwnd + ": " + (r.nodeCount || 0) + " nodes (" + (r.nodes || []).slice(0, 6).map(n => n.controlType + ":" + (n.name || n.automationId || "?")).join(", ") + ")";
            } catch (e) { toast(e.message); }
          });
        });
        $$("[data-win-cap]", winEl).forEach(btn => {
          btn.addEventListener("click", async () => {
            const hwnd = Number(btn.dataset.winCap);
            const outEl = $("#uia-inspect-output");
            try {
              const r = await api("/api/computer/capture", { method: "POST", body: JSON.stringify({ hwnd }) });
              if (outEl) outEl.textContent = r.ok ? "Captured " + r.width + "x" + r.height + " (" + r.backend + ", verified=" + r.contentVerified + ") -> " + r.outputPath : ("Capture error: " + r.error);
            } catch (e) { toast(e.message); }
          });
        });
      }
    }
  } catch (err) {
    if (winEl) winEl.innerHTML = '<div class="hardware-detail"><span>Desktop Status</span><strong>' + esc(err.message) + '</strong></div>';
  }
}

function hydrateChatFromServer() {
  // Agent chat history is loaded from /api/agents/:id/chat/history.
  // The legacy global chats.json must never overwrite an isolated agent thread.
  state.chatHydrated = true;
}

async function refreshSystemBridges() {
  const panel = $("#system-bridge-panel");
  if (!panel) return;
  try {
    const [d, operations] = await Promise.all([
      api("/api/bridges/status"),
      api("/api/bridges/operations?limit=20")
    ]);
    const stats = d.systemGraph?.stats || {};
    const companion = d.companion || {};
    const snap = companion.lastSnapshot || {};
    const broker = d.broker || {};
    const operational = d.systemGraph?.operationalState || {};
    const components = operational.components || [];
    const componentStatus = id => components.find(x => x.id === id)?.status || "unknown";

    $("#bridge-graph-status").textContent = stats.fileCount != null
      ? (stats.fileCount + " files · " + (stats.groupCount || 0) + " subsystem notes · " + (stats.dependencyCount || 0) + " edges")
      : "Unavailable";
    $("#bridge-companion-status").textContent = companion.running
      ? (snap.ok === false ? "Running · telemetry degraded" : "Running · user session")
      : "Stopped";
    $("#bridge-broker-status").textContent = broker.connected
      ? (broker.service + " · " + broker.serviceAccount + " · connected" + (broker.serviceBinaryProtected ? " · protected image" : ""))
      : (broker.binaryBuilt ? "Binary built · service not installed/running" : "Not built");
    $("#bridge-heartbeat").textContent = snap.refreshedAt || "No successful heartbeat yet";

    const integrity = operations.audit?.integrity || {};
    $("#bridge-audit-status").textContent = integrity.valid
      ? ("VALID · " + integrity.count + " hash-chain entries")
      : ("INVALID · " + (integrity.reason || "verification failed"));
    $("#bridge-recovery-status").textContent = operations.recovery?.status || componentStatus("runtime:recovery-engine");
    $("#bridge-graph-runtime").textContent = "Broker " + componentStatus("runtime:privileged-broker")
      + " · Audit " + componentStatus("runtime:action-audit-log")
      + " · Recovery " + componentStatus("runtime:recovery-engine");

    const log = $("#bridge-operation-log");
    if (log) {
      log.replaceChildren();
      const entries = operations.audit?.entries || [];
      if (!entries.length) {
        const empty = document.createElement("div");
        empty.className = "empty-state";
        empty.textContent = "No privileged operations recorded yet.";
        log.append(empty);
      } else {
        for (const entry of entries.slice(0, 12)) {
          const detail = entry.detail || {};
          const row = document.createElement("div");
          row.className = "bridge-operation-item";
          const title = document.createElement("strong");
          title.textContent = (detail.request?.action || "Privileged operation") + " · " + (detail.phase || entry.action);
          const meta = document.createElement("span");
          meta.textContent = new Date(entry.createdAt).toLocaleString() + " · " + (detail.verification?.postcondition ? "verified" : detail.verification?.verified ? "verification failed" : "recorded");
          row.append(title, meta);
          if (detail.recovery?.attempted || detail.recovery?.status === "manual_review_required") {
            const recovery = document.createElement("small");
            recovery.textContent = detail.recovery.restoredOriginalState
              ? "Recovery restored original service state"
              : "Recovery outcome requires manual owner review";
            row.append(recovery);
          }
          log.append(row);
        }
      }
    }

    const restart = $("#restart-spooler-btn");
    if (restart) restart.disabled = !broker.connected || !broker.supportedActions?.includes("restart_spooler");
    const queryService = $("#broker-query-service-btn");
    if (queryService) queryService.disabled = !broker.connected || !broker.supportedActions?.includes("query_service");
    const restartService = $("#broker-restart-service-btn");
    const selectedService = $("#broker-service-select")?.value || "cups";
    if (restartService) restartService.disabled = !broker.connected ||
      !broker.supportedActions?.includes("restart_service") ||
      !["cups", "NetworkManager", "systemd-resolved", "bluetooth", "power-profiles-daemon"].includes(selectedService);
    const graphImage = $("#system-brain-image");
    if (graphImage) graphImage.src = "/api/brain/system-graph.svg?refresh=" + Date.now();
  } catch (error) {
    $("#bridge-action-result").textContent = "Bridge status error: " + error.message;
  }
}

async function searchSystemBrain() {
  const query = $("#system-brain-search")?.value.trim() || "";
  const output = $("#system-brain-results");
  if (!query) { if (output) output.textContent = "Enter a subsystem, capability or file name."; return; }
  if (output) output.textContent = "Searching graph notes…";
  try {
    const result = await api("/api/brain/system-graph/search?q=" + encodeURIComponent(query) + "&limit=8");
    if (output) output.textContent = JSON.stringify(result, null, 2).slice(0, 6000);
  } catch (error) {
    if (output) output.textContent = error.message;
  }
}

async function refresh({ includeEngineStatus = false } = {}) {
  const [st, v2] = await Promise.all([
    api("/api/state"),
    api("/api/v2/status").catch(() => null)
  ]);
  state.data = st;
  if (v2) state.v2 = v2;
  hydrateChatFromServer();
  renderOverview();
  renderV2Overview();
  renderTasks();
  renderV2AgentsAndTraces();
  renderChanges();
  renderMemory();
  renderSkills();
  renderSettings();
  renderSafetyControls();
  if (includeEngineStatus) refreshEngineStatus();
  refreshDesktopControl();
  refreshSystemBridges();
}

function addMessage(role, content, meta = "", agentId = state.historyAgentId) {
  const id = normalizeChatAgentId(agentId);
  const wrap = document.createElement("div"); wrap.className = role === "user" ? "user-message" : "assistant-message";
  wrap.innerHTML = '<div class="bubble-avatar">' + (role === "user" ? "A" : id.slice(0, 1)) + '</div><div class="bubble"><div class="bubble-meta">' + (role === "user" ? "YOU" : esc(id)) + '<span>' + esc(meta || "JUST NOW") + '</span></div><p>' + esc(content) + '</p></div>';
  $("#chat-messages").appendChild(wrap); $("#chat-messages").scrollTop = $("#chat-messages").scrollHeight;
  return wrap;
}

function restoreChat() {
  state.historyAgentId = getSelectedChatAgentId();
  state.history = loadChatHistory(state.historyAgentId);
  renderAgentChatThread(state.historyAgentId, state.history);
}

const speakToggle = $("#speak-replies");
if (speakToggle) {
  try { speakToggle.checked = localStorage.getItem(SPEAK_STORAGE_KEY) === "1"; } catch {}
  speakToggle.addEventListener("change", () => {
    try { localStorage.setItem(SPEAK_STORAGE_KEY, speakToggle.checked ? "1" : "0"); } catch {}
    if (!speakToggle.checked && "speechSynthesis" in window) {
      try { window.speechSynthesis.cancel(); } catch {}
    }
    toast(speakToggle.checked ? "Spoken replies enabled." : "Spoken replies disabled.");
  });
}

const voiceProfileSel = $("#voice-profile");
if (voiceProfileSel) {
  try { voiceProfileSel.value = localStorage.getItem(VOICE_PROFILE_KEY) || "ultron-deep"; } catch {}
  voiceProfileSel.addEventListener("change", () => {
    try { localStorage.setItem(VOICE_PROFILE_KEY, voiceProfileSel.value); } catch {}
    toast("ULTRON voice profile: " + voiceProfileSel.value);
  });
}

const testVoiceBtn = $("#test-voice-btn");
if (testVoiceBtn) {
  testVoiceBtn.addEventListener("click", () => {
    speakText("ULTRON voice systems online. Deep vocal profile active.", { force: true });
    toast("Playing ULTRON voice sample.");
  });
}

const clearChatBtn = $("#clear-chat-btn");
if (clearChatBtn) {
  clearChatBtn.addEventListener("click", async () => {
    const agentId = state.historyAgentId;
    state.history = [];
    saveChatHistory(agentId, []);
    await api(`/api/agents/${encodeURIComponent(agentId)}/chat/history`, { method: "DELETE" }).catch(() => {});
    renderAgentChatThread(agentId, []);
    toast(agentId + " chat history cleared.");
  });
}

const killSwitchBtn = $("#kill-switch-btn");
if (killSwitchBtn) {
  killSwitchBtn.addEventListener("click", async () => {
    const next = !Boolean(state.data?.killSwitch);
    try {
      await api("/api/safety/kill-switch", { method: "POST", body: JSON.stringify({ active: next }) });
      await refresh();
      toast(next ? "Emergency Kill-Switch activated." : "Emergency Kill-Switch cleared.");
    } catch (e) { toast(e.message); }
  });
}

const refreshEngineBtn = $("#refresh-engine-btn");
if (refreshEngineBtn) {
  refreshEngineBtn.addEventListener("click", () => refreshEngineStatus().then(() => toast("Engine readiness refreshed.")));
}

const refreshWindowsBtn = $("#refresh-windows-btn");
if (refreshWindowsBtn) {
  refreshWindowsBtn.addEventListener("click", () => refreshDesktopControl().then(() => toast("Desktop state refreshed.")));
}

const browserCloseBtn = $("#browser-close-btn");
if (browserCloseBtn) {
  browserCloseBtn.addEventListener("click", async () => {
    try {
      await api("/api/computer/browser", { method: "POST", body: JSON.stringify({ action: "close" }) });
      await refreshDesktopControl();
      toast("Headless browser closed.");
    } catch (e) { toast(e.message); }
  });
}

const probeLocalBtn = $("#probe-local-btn");
if (probeLocalBtn) {
  probeLocalBtn.addEventListener("click", async () => {
    const statusEl = $("#local-probe-status");
    probeLocalBtn.disabled = true;
    if (statusEl) statusEl.textContent = "Probing local LLM endpoints…";
    try {
      const r = await api("/api/providers/probe");
      const disc = r.discovered || {};
      const models = Array.isArray(disc.models) ? disc.models : [];
      const roleReadiness = r.readiness?.local?.models || {};
      const readinessEl = $("#local-model-readiness");
      if (readinessEl) {
        const renderRole = (label, item) => {
          const m = item || {};
          const status = !m.model ? "NOT CONFIGURED"
            : !m.endpointReachable ? "ENDPOINT OFFLINE"
            : m.modelPresent === false ? "MODEL NOT INSTALLED"
            : m.fitsRam === true ? "RAM FITS"
            : m.hardwareFit === "insufficient_free_ram" ? "WAIT: MORE FREE RAM"
            : m.hardwareFit === "oversized" ? "MODEL TOO LARGE"
            : "FIT UNKNOWN";
          const size = Number.isFinite(Number(m.modelSizeMB)) ? Math.round(Number(m.modelSizeMB)) + " MB" : "size unknown";
          const free = Number.isFinite(Number(m.availableMemoryMB)) ? Math.round(Number(m.availableMemoryMB)) + " MB free" : "free RAM unknown";
          return '<div class="hardware-detail"><span>' + esc(label + " · " + (m.model || "not configured")) + '</span><strong>' + esc(status + " · " + size + " · " + free) + '</strong></div>';
        };
        readinessEl.innerHTML = renderRole("SINGLE SHARED BRAIN", roleReadiness.primary);
      }
      if (disc.found && disc.apiBase) {
        $("#local-base").value = disc.apiBase;
        if (models.length > 0 && !$("#local-model").value.trim()) {
          $("#local-model").value = models[0];
        }
        if (statusEl) {
          statusEl.textContent = "Detected " + (disc.serverType || "local") + " at " + disc.apiBase + " (" + models.length + " models). Fast/Analysis readiness shown below.";
        }
        toast("Local LLM endpoint detected.");
      } else {
        const ggufCount = r.status?.ggufModels?.length || 0;
        if (statusEl) {
          statusEl.textContent = "No running OpenAI-compatible local server found. GGUF files on disk: " + ggufCount + ".";
        }
        toast("No active local LLM server detected.");
      }
    } catch (e) {
      if (statusEl) statusEl.textContent = e.message;
      toast(e.message);
    } finally {
      probeLocalBtn.disabled = false;
    }
  });
}

async function sendChat(overrideText = null, options = {}) {
  const viaVoice = options.viaVoice === true;
  if (state.busy) {
    if (viaVoice) {
      if (voiceState.pendingUtterances.length < 3) {
        voiceState.pendingUtterances.push(String(overrideText || "").trim());
        setVoicePipeline("handoff", "Queued. ULTRON will process this after the current response.");
      } else {
        setVoicePipeline("error", "Voice queue is full. Wait for the current task to finish.");
      }
    }
    return;
  }
  const input = $("#chat-input");
  const text = (overrideText !== null ? String(overrideText) : input.value).trim();
  if (!text) return;
  const chatAgentId = getSelectedChatAgentId();
  if (state.historyAgentId !== chatAgentId) {
    await switchConversationAgent(chatAgentId);
  }
  state.busy = true;
  const sendButton = $("#send-btn");
  if (sendButton) { sendButton.disabled = true; sendButton.textContent = "..."; }
  setVoicePipeline(viaVoice ? "handoff" : "thinking", viaVoice ? "Recognized speech delivered to the ULTRON Control Center." : "Sending your command to the active AI model.");
  const nowLabel = new Date().toLocaleTimeString();
  addMessage("user", text, nowLabel, chatAgentId);
  const chatHistory = state.history;
  const history = chatHistory.slice(-12).map(x => ({ role: x.role, content: x.content }));
  chatHistory.push({ role: "user", content: text, meta: nowLabel });
  saveChatHistory(chatAgentId, chatHistory);
  if (overrideText === null && input) input.value = "";

  const requestId = (window.crypto && typeof window.crypto.randomUUID === "function") ? window.crypto.randomUUID() : ("ultron-" + Date.now() + "-" + Math.floor(Math.random() * 100000));
  voiceState.activeRequestId = requestId;
  const controller = new AbortController();
  const requestTimer = setTimeout(() => controller.abort(new Error("ULTRON request timed out after 180 seconds.")), 180000);
  let assistantWrap = null;
  let assistantParagraph = null;
  let streamedText = "";
  let speechBuffer = "";
  let speechQueue = Promise.resolve();
  let speechError = "";
  let finalResult = null;
  let streamedAgent = chatAgentId;
  let streamedVoiceProfile = getVoiceProfile();

  const ensureAssistantBubble = () => {
    if (assistantWrap) return;
    assistantWrap = addMessage("assistant", "", "STREAMING", streamedAgent);
    assistantParagraph = assistantWrap.querySelector(".bubble p");
  };
  const appendToken = token => {
    const chunk = String(token || "");
    if (!chunk) return;
    ensureAssistantBubble();
    streamedText += chunk;
    assistantParagraph.textContent += chunk;
    $("#chat-messages").scrollTop = $("#chat-messages").scrollHeight;
    speechBuffer += chunk;
    let match;
    while ((match = speechBuffer.match(/^([\s\S]*?[.!?।])(?=\s|$)/u))) {
      const sentence = match[1].trim();
      speechBuffer = speechBuffer.slice(match[1].length).trimStart();
      if (sentence.length >= 8) {
        speechQueue = speechQueue.then(async () => {
          setVoicePipeline("speaking", `${streamedAgent} is speaking the first completed sentence.`);
          const spoken = await speakText(sentence, { force: true, voiceProfile: streamedVoiceProfile, agentId: streamedAgent });
          if (!spoken?.ok && !spoken?.skipped) speechError = spoken?.error || "Sentence voice playback failed.";
        }).catch(error => { speechError = String(error?.message || error); });
      }
    }
  };
  const updateAssistantMeta = meta => {
    if (!assistantWrap) return;
    const target = assistantWrap.querySelector(".bubble-meta span");
    if (target) target.textContent = meta || "JUST NOW";
  };

  try {
    const response = await fetch("/api/chat/stream", {
      method: "POST",
      signal: controller.signal,
      headers: { "content-type": "application/json", "accept": "text/event-stream" },
      body: JSON.stringify({
        text, history, voiceReply: false, clientSpeaks: true,
        agent: chatAgentId,
        ecosystemMission: Boolean(window.ultronEcosystem?.isEcosystemMissionEnabled?.()),
        requestSource: viaVoice ? "voice" : "text", requestId
      })
    });
    if (!response.ok) {
      const problem = await response.json().catch(() => ({}));
      throw new Error(problem.error || "Streaming chat request failed (" + response.status + ").");
    }
    if (!response.body?.getReader) throw new Error("This browser does not support streamed chat responses.");

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    const handleFrame = frame => {
      let eventName = "message";
      const dataLines = [];
      for (const line of frame.split("\n")) {
        if (line.startsWith("event:")) eventName = line.slice(6).trim();
        else if (line.startsWith("data:")) dataLines.push(line.slice(5).trimStart());
      }
      if (!dataLines.length) return;
      let payload = {};
      try { payload = JSON.parse(dataLines.join("\n")); } catch { return; }
      if (eventName === "token") appendToken(payload.text);
      else if (eventName === "status") {
        if (payload.agent) streamedAgent = normalizeChatAgentId(payload.agent);
        if (payload.voiceProfile) streamedVoiceProfile = String(payload.voiceProfile);
        if (payload.stage === "thinking") setVoicePipeline("thinking", payload.modelRole === "analysis" ? `${streamedAgent} is reasoning deeply.` : `${streamedAgent} is generating.`);
      } else if (eventName === "tool_start") {
        setVoicePipeline("tools", "Running " + String(payload.tool || "ULTRON tool") + " through the local execution bridge.");
      } else if (eventName === "tool_end") {
        setVoicePipeline("tools", String(payload.tool || "Tool") + (payload.ok ? " completed." : " failed."));
      } else if (eventName === "done") {
        finalResult = payload.result || null;
      } else if (eventName === "error") {
        throw new Error(payload.message || "ULTRON streaming request failed.");
      }
    };

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, "\n");
      let boundary;
      while ((boundary = buffer.indexOf("\n\n")) >= 0) {
        const frame = buffer.slice(0, boundary);
        buffer = buffer.slice(boundary + 2);
        handleFrame(frame);
      }
    }
    buffer += decoder.decode();
    if (buffer.trim()) handleFrame(buffer);
    if (!finalResult) throw new Error("The streamed response ended without a completion event.");

    const answer = String(finalResult.answer || "");
    ensureAssistantBubble();
    if (!streamedText) {
      assistantParagraph.textContent = answer;
    } else if (answer.startsWith(streamedText)) {
      appendToken(answer.slice(streamedText.length));
    } else if (answer && answer !== streamedText) {
      assistantParagraph.textContent = answer;
    }
    const transcript = Array.isArray(finalResult.transcript) ? finalResult.transcript : [];
    if (transcript.length) {
      const failures = transcript.filter(t => t?.result?.ok === false || t?.result?.error || t?.error).length;
      setVoicePipeline("tools", transcript.length + " tool call(s) returned" + (failures ? " | " + failures + " failed" : " | results received") + ".");
      renderToolSummary(transcript);
    } else renderToolSummary([]);

    if (speechBuffer.trim()) {
      const remainder = speechBuffer.trim();
      speechBuffer = "";
      speechQueue = speechQueue.then(async () => {
        const finalAgent = normalizeChatAgentId(finalResult?.agent || streamedAgent);
        const finalProfile = finalResult?.voiceProfile || streamedVoiceProfile;
        setVoicePipeline("speaking", `${finalAgent} is speaking the remaining response.`);
        const spoken = await speakText(remainder, { force: true, voiceProfile: finalProfile, agentId: finalAgent });
        if (!spoken?.ok && !spoken?.skipped) speechError = spoken?.error || "Final voice playback failed.";
      }).catch(error => { speechError = String(error?.message || error); });
    }
    await speechQueue;

    const meta = (finalResult.provider || "model").toUpperCase() + " | " + (finalResult.model || "");
    updateAssistantMeta(meta);
    chatHistory.push({ role: "assistant", content: answer, meta });
    state.history = chatHistory;
    saveChatHistory(chatAgentId, chatHistory);

    if (speechError) setVoicePipeline("error", speechError);
    else setVoicePipeline("ready", "Streamed response delivered" + (streamedText ? " as tokens arrived" : "") + " with sentence-level Linux voice output.");
    if (transcript.length) toast("ULTRON completed " + transcript.length + " tool call(s).");
    await window.ultronEcosystem?.refreshActiveAgentDashboard?.().catch(() => {});
    await refresh();
  } catch (e) {
    const message = controller.signal.aborted
      ? "The AI request timed out. Check the model status and RAM availability."
      : String(e?.message || e);
    ensureAssistantBubble();
    assistantParagraph.textContent = "I couldn't complete that request: " + message;
    updateAssistantMeta("ERROR");
    setVoicePipeline("error", message);
    toast(message);
    if (viaVoice) await speakText(message, { force: true }).catch(() => {});
  } finally {
    clearTimeout(requestTimer);
    voiceState.activeRequestId = "";
    state.busy = false;
    if (sendButton) { sendButton.disabled = false; sendButton.innerHTML = "<span>&gt;</span>"; }
    if (voiceState.pendingUtterances.length) {
      const queued = voiceState.pendingUtterances.shift();
      setTimeout(() => sendChat(queued, { viaVoice: true }), 180);
    }
  }
}
$("#send-btn").addEventListener("click", () => sendChat());
$("#chat-input").addEventListener("keydown", e => {
  if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); sendChat(); }
});
$("#create-task-btn").addEventListener("click", async () => {
  const objective = $("#task-objective").value.trim(); if (objective.length < 10) return toast("Write a more specific task objective.");
  const b = $("#create-task-btn"); b.disabled = true; b.textContent = "Starting…";
  try { const r = await api("/api/tasks", { method: "POST", body: JSON.stringify({ objective, type: $("#task-type").value, workspace: $("#task-workspace").value.trim() }) }); $("#task-objective").value = ""; await refresh(); toast("Agent workflow started."); page("tasks"); pollTask(r.id); }
  catch (e) { toast(e.message); } finally { b.disabled = false; b.innerHTML = 'Start agent workflow <span>→</span>'; }
});
async function pollTask(id) { for (let i = 0; i < 120; i++) { await new Promise(r => setTimeout(r, 4000)); await refresh().catch(() => {}); const t = state.data?.tasks.find(x => x.id === id); if (!t || ["completed", "failed", "cancelled", "reconciliation_required"].includes(t.status)) break; } }

$("#save-memory-btn").addEventListener("click", async () => {
  const text = $("#memory-text").value.trim(); if (!text) return toast("Enter a memory first.");
  try { await api("/api/memory", { method: "POST", body: JSON.stringify({ text, category: $("#memory-category").value }) }); $("#memory-text").value = ""; await refresh(); toast("Memory saved."); } catch (e) { toast(e.message); }
});
$("#reflect-memory-btn")?.addEventListener("click", async () => {
  try {
    const r = await api("/api/memory/reflect", { method: "POST", body: "{}" });
    await refresh();
    toast(`Reflected ${r.summariesUpdated?.length || 0} entity summaries (${r.contradictionsResolved || 0} contradictions resolved).`);
  } catch (e) { toast(e.message); }
});
$("#refresh-bridges-btn")?.addEventListener("click", refreshSystemBridges);
$("#refresh-companion-btn")?.addEventListener("click", async () => {
  const out = $("#bridge-action-result");
  if (out) out.textContent = "Refreshing user-session Desktop Companion…";
  try {
    const result = await api("/api/bridges/desktop/refresh", { method: "POST", body: "{}" });
    if (out) out.textContent = result.ok ? "Desktop Companion heartbeat refreshed." : (result.companion?.error || "Companion refresh failed.");
    await refreshSystemBridges();
  } catch (error) { if (out) out.textContent = error.message; toast(error.message); }
});
$("#restart-spooler-btn")?.addEventListener("click", async () => {
  if (!window.confirm("Restart the CUPS Print Service (cups) now? Active print jobs may be interrupted.")) return;
  const out = $("#bridge-action-result");
  if (out) out.textContent = "Requesting owner-approved broker action…";
  try {
    const result = await api("/api/bridges/restart-spooler", {
      method: "POST",
      body: JSON.stringify({ confirmed: true, confirmation: "RESTART_SPOOLER" })
    });
    if (out) out.textContent = result.verification?.postcondition
      ? "CUPS Print Service restarted and verified. Operation ID: " + result.operationId
      : "Broker returned an unverified result.";
    toast("Broker action completed.");
    await refreshSystemBridges();
  } catch (error) {
    if (out) out.textContent = error.message;
    toast(error.message);
  }
});
$("#broker-service-select")?.addEventListener("change", () => {
  const service = $("#broker-service-select").value;
  const restart = $("#broker-restart-service-btn");
  if (restart) restart.disabled = !["cups", "NetworkManager", "systemd-resolved", "bluetooth", "power-profiles-daemon"].includes(service);
});
$("#broker-query-service-btn")?.addEventListener("click", async () => {
  const service = $("#broker-service-select")?.value || "cups";
  const out = $("#bridge-action-result");
  if (out) out.textContent = "Querying " + service + " through the PolicyKit Broker…";
  try {
    const result = await api("/api/bridges/service", {
      method: "POST",
      body: JSON.stringify({ action: "query_service", service })
    });
    if (out) out.textContent = result.verification?.postcondition
      ? service + " state: " + result.verification.state + " · verified · Operation ID: " + result.operationId
      : "Service state query returned an unverified result.";
    await refreshSystemBridges();
  } catch (error) {
    if (out) out.textContent = error.message;
    toast(error.message);
  }
});
$("#broker-restart-service-btn")?.addEventListener("click", async () => {
  const service = $("#broker-service-select")?.value || "cups";
  if (!["cups", "NetworkManager", "systemd-resolved", "bluetooth", "power-profiles-daemon"].includes(service)) {
    toast("This service is query-only.");
    return;
  }
  const expected = "RESTART_SERVICE:" + service;
  const confirmation = window.prompt(
    "This will restart " + service + ". It may interrupt dependent work. Type exactly " + expected + " to authorize:"
  );
  if (confirmation !== expected) {
    toast("Service restart was not authorized.");
    return;
  }
  const out = $("#bridge-action-result");
  if (out) out.textContent = "Requesting owner-approved restart for " + service + "…";
  try {
    const result = await api("/api/bridges/service", {
      method: "POST",
      body: JSON.stringify({ action: "restart_service", service, confirmed: true, confirmation })
    });
    if (out) out.textContent = result.verification?.postcondition
      ? service + " is RUNNING and verified. Operation ID: " + result.operationId
      : "Broker returned an unverified service result.";
    await refreshSystemBridges();
  } catch (error) {
    if (out) out.textContent = error.message;
    toast(error.message);
  }
});
$("#system-brain-search-btn")?.addEventListener("click", searchSystemBrain);
$("#system-brain-search")?.addEventListener("keydown", event => {
  if (event.key === "Enter") searchSystemBrain();
});

$("#memory-search").addEventListener("input", renderMemory);
$("#create-skill-btn").addEventListener("click", async () => {
  const input = { name: $("#skill-name").value.trim(), description: $("#skill-description").value.trim(), instructions: $("#skill-instructions").value.trim(), category: $("#skill-category").value };
  try { await api("/api/skills", { method: "POST", body: JSON.stringify(input) }); $("#skill-name").value = ""; $("#skill-description").value = ""; $("#skill-instructions").value = ""; await refresh(); toast("Skill added to the unified registry."); } catch (e) { toast(e.message); }
});
const execModePill = $("#execution-mode-pill");
if (execModePill) {
  execModePill.addEventListener("click", async () => {
    const next = state.data?.executionMode === "autonomous" ? "normal" : "autonomous";
    try {
      await api("/api/mode", { method: "POST", body: JSON.stringify({ mode: next }) });
      await refresh();
      toast(next === "autonomous" ? "Autonomous Mode activated." : "Normal Mode (approval required) activated.");
    } catch (e) { toast(e.message); }
  });
}

$("#save-settings-btn").addEventListener("click", async () => {
  const b = $("#save-settings-btn"); b.disabled = true; b.textContent = "Saving…";
  try {
    const nextExecMode = $("#execution-mode-select")?.value;
    if (nextExecMode) await api("/api/mode", { method: "POST", body: JSON.stringify({ mode: nextExecMode }) });
    await api("/api/providers", { method: "POST", body: JSON.stringify({ mode: $("#provider-mode").value, cloud: { apiBase: $("#cloud-base").value, model: $("#cloud-model").value, apiKey: $("#cloud-key").value }, local: { apiBase: $("#local-base").value, model: $("#local-model").value, apiKey: $("#local-key").value } }) }); $("#cloud-key").value = ""; $("#local-key").value = ""; $("#settings-result").textContent = "Saved. API keys are encrypted for this Linux user (AES-256-GCM)."; await refresh(); toast("Model & mode settings saved.");
  }
  catch (e) { $("#settings-result").textContent = e.message; toast(e.message); } finally { b.disabled = false; b.textContent = "Save model settings"; }
});
$$("[data-app]").forEach(b => b.addEventListener("click", async () => { const r = $("#computer-result"); r.textContent = "Launching " + b.dataset.app + "…"; try { await api("/api/computer/launch", { method: "POST", body: JSON.stringify({ app: b.dataset.app }) }); r.textContent = b.dataset.app + " launch request sent."; toast("Application launched."); } catch (e) { r.textContent = e.message; toast(e.message); } }));
function initWaveformBars() {
  const left = $("#voice-wave-left");
  const right = $("#voice-wave-right");
  if (left && !left.children.length) {
    left.innerHTML = Array.from({ length: 20 }, (_, i) => '<i style="--wave-delay:' + (-((i * 3) % 11) * 0.07) + 's"></i>').join("");
  }
  if (right && !right.children.length) {
    right.innerHTML = Array.from({ length: 20 }, (_, i) => '<i style="--wave-delay:' + (-((i * 5) % 13) * 0.06) + 's"></i>').join("");
  }

  const spikes = $("#voice-energy-spikes");
  if (spikes && !spikes.children.length) {
    const fragment = document.createDocumentFragment();
    for (let i = 0; i < 40; i++) {
      const spike = document.createElement("i");
      spike.className = "voice-energy-spike";
      spike.style.setProperty("--spike-angle", (i * 9) + "deg");
      spike.style.setProperty("--spike-height", (12 + ((i * 13) % 22)) + "px");
      spike.style.setProperty("--spike-speed", (0.24 + ((i * 7) % 8) * 0.045) + "s");
      spike.style.setProperty("--spike-delay", (-((i * 5) % 13) * 0.055) + "s");
      fragment.appendChild(spike);
    }
    spikes.appendChild(fragment);
  }
}

function updateWaveformVisual(bands, dbfs = -96) {
  const left = $("#voice-wave-left")?.children;
  const right = $("#voice-wave-right")?.children;
  const arr = Array.isArray(bands) && bands.length ? bands : new Array(14).fill(0);
  if (left && right) {
    const n = Math.min(left.length, right.length);
    for (let i = 0; i < n; i++) {
      const v = Math.max(0, Math.min(1, arr[i % arr.length] || 0));
      const h = Math.round(6 + v * 36);
      left[n - 1 - i].style.height = h + "px";
      right[i].style.height = h + "px";
    }
  }
  const fill = $("#voice-meter-fill");
  const dbEl = $("#voice-db-label");
  const pct = Math.max(0, Math.min(100, Math.round(((dbfs + 70) / 60) * 100)));
  if (fill) fill.style.width = (voiceState.mode === "off" || voiceState.mode === "muted" ? 0 : pct) + "%";
  if (dbEl) dbEl.textContent = voiceState.mode === "off" ? "OFF" : (voiceState.mode === "muted" ? "MUTED" : (Number.isFinite(dbfs) && dbfs > -95 ? dbfs.toFixed(0) + " dB" : "QUIET"));
  window.ultronEcosystem?.setPipelineState?.(voiceState.pipelineStage, arr);
}

function formatVoiceTextClient(raw) {
  let clean = String(raw || "").normalize("NFKC").replace(/\s+/g, " ").trim();
  if (!clean) return "";
  clean = clean
    .replace(/\s+([,?!।.])/g, "$1")
    .replace(/\b(?:altron|ultron|alltron)\b/gi, "ULTRON")
    .replace(/(?:অল্ট্রন|আল্ট্রন|আলট্রন|আলট্রোন|ওল্ট্রন)/gu, "ULTRON")
    .replace(/নোট\s+প্যাড/gu, "নোটপ্যাড")
    .replace(/ক্যালকু\s+লেটর/gu, "ক্যালকুলেটর")
    .replace(/এক্স\s+প্লোরার/gu, "এক্সপ্লোরার");
  if (/^[a-z]/.test(clean)) clean = clean[0].toUpperCase() + clean.slice(1);
  return clean;
}

function detectVoiceScript(text) {
  const s = String(text || "");
  const hasBn = /[\u0980-\u09FF]/.test(s);
  const hasEn = /[A-Za-z]/.test(s);
  if (hasBn && hasEn) return "বাংলা + EN";
  if (hasBn) return "বাংলা (BN)";
  if (hasEn) return "English (EN)";
  return voiceState.language === "auto" ? "বাংলা + EN" : voiceState.language;
}

function renderVoiceHudState() {
  const mode = voiceState.mode;
  const hud = $("#voice-hud");
  if (hud) hud.dataset.mode = mode;
  const topPill = $("#topbar-voice-pill");
  if (topPill) topPill.dataset.mode = mode;
  const topLabel = $("#topbar-voice-label");
  const modeLabels = {
    always_on: "VOICE: ALWAYS ON",
    standby: "VOICE: STANDBY",
    muted: "VOICE: MUTED",
    off: "VOICE: OFF"
  };
  if (topLabel) topLabel.textContent = modeLabels[mode] || "VOICE: OFF";

  $$(".v-mode-btn").forEach(btn => btn.classList.toggle("active", btn.dataset.voiceMode === mode));
  const orbSub = $("#voice-orb-sub");
  if (orbSub) {
    if (mode === "always_on") orbSub.textContent = "ALWAYS-ON · " + (voiceState.language === "auto" ? "বাংলা + ENGLISH" : voiceState.language.toUpperCase());
    else if (mode === "standby") orbSub.textContent = "STANDBY · SAY \"ULTRON\" OR \"আল্ট্রন\"";
    else if (mode === "muted") orbSub.textContent = "MICROPHONE MUTED";
    else orbSub.textContent = "ACTIVATE ALWAYS-ON INPUT";
  }

  const vBtn = $("#voice-btn");
  if (vBtn) vBtn.classList.toggle("listening", mode === "always_on" || mode === "standby");
  const vStatus = $("#voice-status");
  if (vStatus) {
    vStatus.textContent = mode === "always_on"
      ? "Always-On (" + (voiceState.language === "auto" ? "বাংলা+EN" : voiceState.language) + ")"
      : mode === "standby"
        ? "Standby (Wake: ULTRON)"
        : mode === "muted"
          ? "Muted"
          : "Voice: OFF";
  }
  const tag = $("#voice-detected-tag");
  if (tag && mode === "off") tag.textContent = voiceState.language === "auto" ? "বাংলা + EN" : voiceState.language;
}

function populateMicDropdown(devices = [], activeLabel = "") {
  const sel = $("#voice-mic-select");
  const badge = $("#voice-hw-badge");
  const list = Array.isArray(devices) ? devices : [];
  const isBuiltinName = name => /microphone array|built-?in|internal|amd audio|realtek/i.test(String(name || ""));
  if (sel) {
    const prev = voiceState.selectedDeviceId || sel.value;
    sel.innerHTML = "";
    if (!list.length) {
      const opt = document.createElement("option");
      opt.value = "";
      opt.textContent = activeLabel || "Linux Default Microphone";
      sel.append(opt);
    } else {
      for (const d of list) {
        const opt = document.createElement("option");
        opt.value = d.deviceId || String(d.index ?? "");
        const label = d.label || d.name || "Linux Microphone";
        opt.textContent = (isBuiltinName(label) || d.isBuiltIn ? "★ Built-in: " : "") + label;
        sel.append(opt);
      }
      const preferred = list.find(d => (d.deviceId || String(d.index ?? "")) === prev)
        || list.find(d => isBuiltinName(d.label || d.name) || d.isBuiltIn)
        || list[0];
      if (preferred) {
        voiceState.selectedDeviceId = preferred.deviceId || String(preferred.index ?? "");
        voiceState.selectedDeviceLabel = preferred.label || preferred.name || "Linux Built-in Mic";
        sel.value = voiceState.selectedDeviceId;
      }
    }
  }
  if (badge) {
    badge.textContent = "🎙 Linux Mic: " + (activeLabel || voiceState.selectedDeviceLabel || "Microphone Array (Built-in)");
  }
}

async function refreshWindowsMicInfo() {
  try {
    const srv = await api("/api/voice/status");
    const hwList = Array.isArray(srv.devices) ? srv.devices : [];
    voiceState.hwDevices = hwList;
    const hwLabel = srv.activeDevice?.name || hwList[0]?.name || "";
    let browserInputs = [];
    if (navigator.mediaDevices?.enumerateDevices) {
      const all = await navigator.mediaDevices.enumerateDevices().catch(() => []);
      browserInputs = all.filter(d => d.kind === "audioinput" && d.label);
    }
    populateMicDropdown(browserInputs.length ? browserInputs : hwList, hwLabel);
  } catch {}
}

function stopBrowserAudioStream() {
  if (voiceState.rafId) { cancelAnimationFrame(voiceState.rafId); voiceState.rafId = 0; }
  if (voiceState.micStream) {
    voiceState.micStream.getTracks().forEach(t => t.stop());
    voiceState.micStream = null;
  }
  if (voiceState.audioCtx) {
    voiceState.audioCtx.close().catch(() => {});
    voiceState.audioCtx = null;
    voiceState.analyser = null;
  }
  updateWaveformVisual(new Array(14).fill(0), -96);
}

async function startBrowserAudioMeter() {
  if (!navigator.mediaDevices?.getUserMedia) return;
  if (voiceState.micStream) {
    voiceState.micStream.getAudioTracks().forEach(t => { t.enabled = voiceState.mode !== "muted"; });
    return;
  }
  const constraints = {
    audio: {
      ...(voiceState.selectedDeviceId && voiceState.selectedDeviceId.length > 4 ? { deviceId: { ideal: voiceState.selectedDeviceId } } : {}),
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: true
    },
    video: false
  };
  const stream = await navigator.mediaDevices.getUserMedia(constraints);
  voiceState.micStream = stream;
  const track = stream.getAudioTracks()[0];
  if (track) {
    track.enabled = voiceState.mode !== "muted";
    if (track.label) voiceState.selectedDeviceLabel = track.label;
  }
  await refreshWindowsMicInfo();

  const AudioCtx = window.AudioContext || window.webkitAudioContext;
  if (!AudioCtx) return;
  const ctx = new AudioCtx();
  const src = ctx.createMediaStreamSource(stream);
  const analyser = ctx.createAnalyser();
  analyser.fftSize = 128;
  analyser.smoothingTimeConstant = 0.72;
  src.connect(analyser);
  voiceState.audioCtx = ctx;
  voiceState.analyser = analyser;

  const freq = new Uint8Array(analyser.frequencyBinCount);
  const time = new Uint8Array(analyser.fftSize);
  const tick = () => {
    if (!voiceState.analyser || voiceState.mode === "off") return;
    analyser.getByteFrequencyData(freq);
    analyser.getByteTimeDomainData(time);
    let sumSq = 0;
    for (let i = 0; i < time.length; i++) {
      const s = (time[i] - 128) / 128;
      sumSq += s * s;
    }
    const rms = Math.sqrt(sumSq / time.length);
    const dbfs = 20 * Math.log10(Math.max(rms, 1e-4));
    const bands = [];
    const step = Math.max(1, Math.floor(freq.length / 16));
    for (let i = 0; i < 14; i++) {
      bands.push((freq[i * step] || 0) / 255);
    }
    updateWaveformVisual(bands, dbfs);
    voiceState.rafId = requestAnimationFrame(tick);
  };
  voiceState.rafId = requestAnimationFrame(tick);
}

function stopSpeechRecognizer() {
  if (voiceState.restartTimer) { clearTimeout(voiceState.restartTimer); voiceState.restartTimer = 0; }
  if (state.recognition) {
    const r = state.recognition;
    state.recognition = null;
    try { r.onend = null; r.onerror = null; r.onresult = null; r.stop(); } catch {}
  }
}

function resolveRecognitionLang(langSetting) {
  if (!langSetting || langSetting === "auto") return "bn-IN";
  return langSetting;
}

async function applyVoiceEntry(entry) {
  if (!entry) return;
  const liveEl = $("#voice-live-text");
  const confEl = $("#voice-conf-label");
  if (entry.switchLanguageTo) {
    await setVoiceLanguage(entry.switchLanguageTo);
    setVoicePipeline("listening", "Voice language changed to " + entry.switchLanguageTo + ".");
    toast("Voice language switched to " + entry.switchLanguageTo);
    return;
  }

  let textToRun = entry.commandText || entry.cleanText || "";
  const wakeAgent = entry.addressedAgent || "ULTRON";
  if (entry.wakeOnly && entry.addressedAgent && entry.addressedAgent !== "ULTRON" && voiceState.autoSend) {
    textToRun = entry.cleanText || entry.rawText || "";
  } else if (voiceState.mode === "standby") {
    if (entry.wakeOnly) {
      voiceState.awakeUntil = Date.now() + 12000;
      if (liveEl) liveEl.textContent = `${wakeAgent} awake. Speak your command.`;
      setVoicePipeline("listening", `Wake word detected for ${wakeAgent}. Listening for your command.`);
      return;
    }
    if (entry.wakeWordDetected) {
      textToRun = entry.commandText || entry.cleanText || "";
      voiceState.awakeUntil = 0;
    } else if (Date.now() < voiceState.awakeUntil) {
      voiceState.awakeUntil = 0;
    } else {
      if (confEl) confEl.textContent = "STANDBY";
      setVoicePipeline("listening", "Say ULTRON, JARVIS, MAYA, FRIDAY, or PRERONA before your command.");
      return;
    }
  }
  if (!textToRun) return;
  if (liveEl) liveEl.textContent = textToRun;
  setVoicePipeline("captured", "Transcript received from " + String(entry.source || "microphone") + ".");
  if (voiceState.autoSend) {
    if (state.busy) {
      if (voiceState.pendingUtterances.length < 3) {
        voiceState.pendingUtterances.push(textToRun);
        setVoicePipeline("handoff", "Voice command queued until the current AI task completes.");
      } else {
        setVoicePipeline("error", "Voice queue full. Please wait before speaking another command.");
      }
      return;
    }
    await sendChat(textToRun, { viaVoice: true });
  } else {
    const input = $("#chat-input");
    if (input) {
      input.value = textToRun;
      input.focus();
    }
    setVoicePipeline("captured", "Transcript ready in the command bar. Press send when ready.");
  }
}
async function handleVoiceUtterance(rawText, confidence = 0.9) {
  const clean = formatVoiceTextClient(rawText);
  if (!clean) return;
  const key = clean.toLowerCase();
  if (key === voiceState.lastFinalKey && (Date.now() - voiceState.lastFinalAt) < 1600) return;
  voiceState.lastFinalKey = key;
  voiceState.lastFinalAt = Date.now();

  const liveEl = $("#voice-live-text");
  const tagEl = $("#voice-detected-tag");
  const confEl = $("#voice-conf-label");
  if (liveEl) { liveEl.classList.remove("interim"); liveEl.textContent = clean; }
  if (tagEl) tagEl.textContent = detectVoiceScript(clean);
  if (confEl) confEl.textContent = Math.round((confidence || 0.9) * 100) + "%";

  const srvRes = await api("/api/voice/transcript", {
    method: "POST",
    body: JSON.stringify({
      text: clean,
      language: voiceState.language,
      source: "browser-builtin-mic",
      confidence,
      mode: voiceState.mode
    })
  }).catch(() => null);

  const entry = srvRes?.entry || {
    cleanText: clean,
    commandText: clean,
    wakeWordDetected: /^(?:(?:hey|ok|okay|hi|hello|call|switch\s+to|talk\s+to|হ্যালো|হেলো|হে|ওকে)\s+)?@?(?:ultron|altron|jarvis|maya|mia|friday|prerona|prerna|আল্ট্রন|আলট্রন|জারভিস|জার্ভিস|মায়া|মায়া|মিয়া|মিয়া|ফ্রাইডে|প্রেরণা|প্রেরনা)(?:[-\s]*কে(?:\s+(?:ডাকো|ডাক))?)?(?:[,:.!?।\s]+|$)/iu.test(clean),
    wakeOnly: false,
    addressedAgent: null,
    switchLanguageTo: null
  };

  await applyVoiceEntry(entry);
}

function startSpeechRecognizer() {
  stopSpeechRecognizer();
  if (voiceState.mode !== "always_on" && voiceState.mode !== "standby") return;

  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SR) {
    const liveEl = $("#voice-live-text");
    if (liveEl) liveEl.textContent = "Using Linux PipeWire mic daemon (browser SpeechRecognition unavailable).";
    return;
  }

  const rec = new SR();
  state.recognition = rec;
  rec.lang = resolveRecognitionLang(voiceState.language);
  rec.continuous = true;
  rec.interimResults = true;
  rec.maxAlternatives = 1;

  rec.onresult = event => {
    if (voiceState.mode === "muted" || voiceState.mode === "off") return;
    if (("speechSynthesis" in window && window.speechSynthesis.speaking) || Date.now() < voiceState.ttsCooldownUntil) {
      return;
    }
    let interim = "";
    let finalChunk = "";
    let bestConf = 0.9;
    for (let i = event.resultIndex; i < event.results.length; i++) {
      const res = event.results[i];
      const txt = res[0]?.transcript || "";
      if (res.isFinal) {
        finalChunk += " " + txt;
        if (typeof res[0]?.confidence === "number" && res[0].confidence > 0) bestConf = res[0].confidence;
      } else {
        interim += " " + txt;
      }
    }
    const liveEl = $("#voice-live-text");
    const tagEl = $("#voice-detected-tag");
    if (interim.trim() && liveEl) {
      liveEl.classList.add("interim");
      liveEl.textContent = formatVoiceTextClient(interim);
      if (tagEl) tagEl.textContent = detectVoiceScript(interim);
    }
    if (finalChunk.trim()) {
      handleVoiceUtterance(finalChunk, bestConf);
    }
  };

  rec.onerror = event => {
    if (event.error === "not-allowed" || event.error === "service-not-allowed") {
      toast("Microphone permission denied in browser. Allow mic access for 127.0.0.1.");
      setVoiceMode("off", { persist: true });
      return;
    }
    if (event.error === "no-speech" || event.error === "aborted") return;
    const confEl = $("#voice-conf-label");
    if (confEl) confEl.textContent = String(event.error || "RETRY").toUpperCase();
  };

  rec.onend = () => {
    if (state.recognition !== rec) return;
    state.recognition = null;
    if (voiceState.mode === "always_on" || voiceState.mode === "standby") {
      voiceState.restartTimer = setTimeout(() => startSpeechRecognizer(), 180);
    }
  };

  try {
    rec.start();
  } catch {
    voiceState.restartTimer = setTimeout(() => startSpeechRecognizer(), 450);
  }
}

function connectVoiceSse() {
  if (voiceState.sse || typeof EventSource === "undefined") return;
  const es = new EventSource("/api/voice/stream");
  voiceState.sse = es;
  es.onopen = () => {
    voiceState.sseConnected = true;
    if (voiceState.mode === "always_on" || voiceState.mode === "standby") {
      setVoicePipeline(voiceState.daemonReady ? "listening" : "starting", voiceState.daemonReady ? "Local voice stream connected." : "Voice stream connected. Starting microphone...");
    }
  };
  es.addEventListener("level", e => {
    try {
      const d = JSON.parse(e.data);
      updateWaveformVisual(d.bands, d.dbfs);
    } catch {}
  });
  es.addEventListener("status", e => {
    try {
      const d = JSON.parse(e.data);
      voiceState.daemonReady = d.modelStatus === "ready" || d.modelStatus === "disabled_auxiliary_model";
      if (d.activeDevice?.name) {
        const badge = $("#voice-hw-badge");
        if (badge) badge.textContent = "Mic | " + d.activeDevice.name;
      }
      if (voiceState.mode === "always_on" || voiceState.mode === "standby") {
        setVoicePipeline(voiceState.daemonReady ? "listening" : "starting", d.modelStatus === "disabled_auxiliary_model" ? "Microphone active. Whisper is disabled by the one-model policy; Linux speech-dispatcher fallback is active." : (voiceState.daemonReady ? "Local microphone connected and ready." : "Starting microphone..."));
      }
    } catch {}
  });
  es.addEventListener("model_status", e => {
    try {
      const d = JSON.parse(e.data);
      if (d.status === "disabled_auxiliary_model") {
        voiceState.daemonReady = true;
        setVoicePipeline("listening", "Auxiliary Whisper STT is disabled to keep one local Brain Model; Bengali/English STT needs explicit auxiliary-model opt-in.");
      } else if (d.status === "ready") {
        voiceState.daemonReady = true;
        setVoicePipeline("listening", "Optional Whisper " + (d.model || "tiny") + " STT model is ready. Speak in Bengali or English.");
      } else if (d.status === "loading") {
        voiceState.daemonReady = false;
        setVoicePipeline("starting", "Loading local speech model " + (d.model || "") + "...");
      } else if (d.status === "error") {
        voiceState.daemonReady = false;
        setVoicePipeline("error", d.error || "Local speech model failed to load.");
      }
    } catch {}
  });
  es.addEventListener("vad", e => {
    try {
      const d = JSON.parse(e.data);
      if (voiceState.mode === "always_on" || voiceState.mode === "standby") {
        setVoicePipeline("listening", d.note || "Microphone active. Waiting for clear speech.");
      }
    } catch {}
  });
  es.addEventListener("transcript", e => {
    try {
      const entry = JSON.parse(e.data);
      if (entry.source === "browser-builtin-mic") return;
      if (voiceState.mode === "off" || voiceState.mode === "muted") return;
      const liveEl = $("#voice-live-text");
      const tagEl = $("#voice-detected-tag");
      if (liveEl) { liveEl.classList.remove("interim"); liveEl.textContent = entry.cleanText || ""; }
      if (tagEl && entry.cleanText) tagEl.textContent = detectVoiceScript(entry.cleanText);
      const key = String(entry.cleanText || "").toLowerCase();
      if (!key || (key === voiceState.lastFinalKey && (Date.now() - voiceState.lastFinalAt) < 1600)) return;
      voiceState.lastFinalKey = key;
      voiceState.lastFinalAt = Date.now();
      setVoicePipeline("captured", "Speech transcription received. Delivering to the single Brain Model...");
      applyVoiceEntry(entry).catch(error => setVoicePipeline("error", String(error?.message || error)));
    } catch (error) {
      setVoicePipeline("error", String(error?.message || error));
    }
  });
  es.addEventListener("pipeline", e => {
    try {
      const d = JSON.parse(e.data);
      if (d.requestId && voiceState.activeRequestId && d.requestId !== voiceState.activeRequestId) return;
      if (d.stage === "received") {
        setVoicePipeline("handoff", "Control Center received the command. Passing it to the AI brain...");
      } else if (d.stage === "thinking") {
        setVoicePipeline("thinking", d.detail || "The active model is reasoning.");
      } else if (d.stage === "tool_start") {
        setVoicePipeline("tools", "Calling " + String(d.tool || "tool").replace(/_/g, " ") + "...");
        const box = $("#voice-tool-summary");
        if (box) box.textContent = "RUNNING: " + String(d.tool || "tool").replace(/_/g, " ");
      } else if (d.stage === "tool_end") {
        setVoicePipeline("tools", String(d.tool || "Tool") + (d.ok ? " returned successfully." : " returned an error."));
      } else if (d.stage === "response_ready") {
        setVoicePipeline("speaking", "AI response ready. Starting voice output...");
      } else if (d.stage === "complete") {
        setVoicePipeline("ready", d.detail || "AI request complete.");
      } else if (d.stage === "error") {
        setVoicePipeline("error", d.detail || "AI request failed.");
      }
    } catch {}
  });  es.addEventListener("error", e => {
    if (e?.data) {
      try {
        const d = JSON.parse(e.data);
        setVoicePipeline("error", d.error || "Voice daemon reported an error.");
      } catch {
        setVoicePipeline("error", "Voice daemon reported an error.");
      }
    } else if (voiceState.mode === "always_on" || voiceState.mode === "standby") {
      setVoicePipeline("reconnecting", "Voice stream interrupted. Reconnecting...");
    }
  });
}
async function setVoiceMode(mode, { persist = true } = {}) {
  const next = ["off", "standby", "always_on", "muted"].includes(mode) ? mode : "off";
  voiceState.mode = next;
  if (persist) {
    try { localStorage.setItem(VOICE_MODE_KEY, next); } catch {}
  }
  renderVoiceHudState();
  stopSpeechRecognizer();
  if (next === "off" || next === "muted") stopBrowserAudioStream();

  if (next === "off") {
    setVoicePipeline("idle", "Microphone off. Tap the ULTRON core to start.");
  } else if (next === "muted") {
    setVoicePipeline("muted", "Microphone is disabled. Tap the core to resume.");
  } else {
    setVoicePipeline("starting", "Starting Linux PipeWire microphone; auxiliary Whisper STT is disabled by default...");
  }

  try {
    const status = await api("/api/voice/control", {
      method: "POST",
      body: JSON.stringify({
        mode: next,
        language: voiceState.language,
        whisperModel: "tiny",
        autoSend: voiceState.autoSend,
        useHardwareDaemon: next === "always_on" || next === "standby"
      })
    });
    voiceState.daemonReady = status.modelStatus === "ready";
    if (next === "always_on" || next === "standby") {
      connectVoiceSse();
      await refreshWindowsMicInfo();
      setVoicePipeline(voiceState.daemonReady ? "listening" : "starting",
        status.modelStatus === "disabled_auxiliary_model"
          ? "Microphone started. Linux speech-dispatcher is available; auxiliary Whisper STT is disabled."
          : (voiceState.daemonReady ? "Optional Whisper STT ready." : "Microphone started. Initializing speech input..."));
    }
  } catch (error) {
    voiceState.mode = "off";
    voiceState.daemonReady = false;
    renderVoiceHudState();
    stopSpeechRecognizer();
    stopBrowserAudioStream();
    setVoicePipeline("error", String(error?.message || error));
    toast("Voice startup failed: " + String(error?.message || error));
  }
}
async function setVoiceLanguage(lang) {
  voiceState.language = lang || "auto";
  try { localStorage.setItem(VOICE_LANG_KEY, voiceState.language); } catch {}
  const sel = $("#voice-lang");
  if (sel) sel.value = voiceState.language;
  renderVoiceHudState();
  await api("/api/voice/control", {
    method: "POST",
    body: JSON.stringify({ language: voiceState.language })
  }).catch(() => {});
  if (voiceState.mode === "always_on" || voiceState.mode === "standby") {
    setVoicePipeline("starting", "Updating local speech language...");
  }
}

function initVoiceControl() {
  initWaveformBars();
  try {
    voiceState.language = localStorage.getItem(VOICE_LANG_KEY) || "auto";
    const savedAuto = localStorage.getItem(VOICE_AUTOSEND_KEY);
    voiceState.autoSend = savedAuto === null ? true : savedAuto === "1";
  } catch {}
  const langSel = $("#voice-lang");
  if (langSel) {
    langSel.value = voiceState.language;
    langSel.addEventListener("change", () => setVoiceLanguage(langSel.value));
  }
  const autoChk = $("#voice-autosend");
  if (autoChk) {
    autoChk.checked = voiceState.autoSend;
    autoChk.addEventListener("change", () => {
      voiceState.autoSend = autoChk.checked;
      try { localStorage.setItem(VOICE_AUTOSEND_KEY, voiceState.autoSend ? "1" : "0"); } catch {}
      api("/api/voice/control", { method: "POST", body: JSON.stringify({ autoSend: voiceState.autoSend }) }).catch(() => {});
    });
  }
  $("#voice-mic-select")?.addEventListener("change", async e => {
    voiceState.selectedDeviceId = e.target.value;
    voiceState.selectedDeviceLabel = e.target.selectedOptions?.[0]?.textContent || "Linux Microphone";
    if (voiceState.mode !== "off") {
      stopBrowserAudioStream();
      await startBrowserAudioMeter().catch(() => {});
    }
    populateMicDropdown(voiceState.hwDevices, voiceState.selectedDeviceLabel);
  });

  const toggleAlwaysOn = () => setVoiceMode(voiceState.mode === "always_on" ? "off" : "always_on");
  $("#voice-orb-btn")?.addEventListener("click", toggleAlwaysOn);
  $("#voice-btn")?.addEventListener("click", toggleAlwaysOn);
  $("#topbar-voice-pill")?.addEventListener("click", toggleAlwaysOn);
  $$(".v-mode-btn").forEach(btn => btn.addEventListener("click", () => setVoiceMode(btn.dataset.voiceMode)));

  renderVoiceHudState();
  refreshWindowsMicInfo();

  try {
    const savedMode = localStorage.getItem(VOICE_MODE_KEY);
    if (savedMode === "always_on" || savedMode === "standby") {
      setVoiceMode(savedMode, { persist: false });
    }
  } catch {}
}

initVoiceControl();

let cameraStream = null;
const refreshSystemBtn = $("#refresh-system-btn");
if (refreshSystemBtn) {
  const loadSys = async () => {
    const cat = $("#sys-category")?.value || "peripherals";
    const view = $("#system-inventory-view");
    if (view) view.textContent = "Inspecting " + cat + "…";
    try {
      const r = await api("/api/system/inventory?category=" + encodeURIComponent(cat));
      if (view) {
        if (cat === "peripherals") {
          const rows = [
            ["Cameras", (r.cameras || []).map(c => c.Name + " (" + c.Status + ")").join(", ") || "None"],
            ["Microphones / Audio", (r.audioEndpoints || []).map(a => a.Name).join(" | ") || "None"],
            ["Keyboards", (r.keyboards || []).map(k => k.Description || k.Name).join(", ") || "None"],
            ["Trackpad / Pointing", (r.pointingDevices || []).map(p => p.Name).join(", ") || "None"],
            ["Linux Permissions (Mic / Cam)", (r.micConsent || "?") + " / " + (r.camConsent || "?")],
            ["Linux Speech / Voice Access", (r.voiceAccessAvailable ? "Available" : "No") + " · Recognizers: " + (r.speechRecognizers || 0) + " · TTS Voices: " + (r.ttsVoices || 0)]
          ];
          view.innerHTML = rows.map(x => '<div class="hardware-detail"><span>' + esc(x[0]) + '</span><strong>' + esc(x[1]) + '</strong></div>').join("");
        } else {
          view.innerHTML = '<pre class="task-result" style="margin:0;border:0;padding:0;">' + esc(JSON.stringify(r, null, 2).slice(0, 6000)) + '</pre>';
        }
      }
    } catch (e) { if (view) view.textContent = e.message; toast(e.message); }
  };
  refreshSystemBtn.addEventListener("click", loadSys);
  $("#sys-category")?.addEventListener("change", loadSys);
}

$("#launch-voice-access-btn")?.addEventListener("click", async () => {
  try {
    const r = await api("/api/system/action", { method: "POST", body: JSON.stringify({ action: "launch_voice_access" }) });
    toast(r.ok ? "Linux Voice Access launched." : "Voice Access unavailable.");
  } catch (e) { toast(e.message); }
});

$("#capture-desktop-btn")?.addEventListener("click", async () => {
  const out = $("#computer-result");
  try {
    const r = await api("/api/computer/capture", { method: "POST", body: "{}" });
    if (out) out.textContent = r.ok ? "Captured " + r.width + "x" + r.height + " (" + r.backend + ", verified=" + r.contentVerified + ") -> " + r.outputPath : ("Capture unavailable: " + (r.error || "blocked"));
  } catch (e) { if (out) out.textContent = e.message; toast(e.message); }
});

$("#test-camera-btn")?.addEventListener("click", async () => {
  const vid = $("#camera-preview");
  const out = $("#peripheral-test-result");
  if (!navigator.mediaDevices?.getUserMedia) return toast("Camera API unavailable in this browser.");
  try {
    cameraStream = await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
    if (vid) { vid.srcObject = cameraStream; vid.style.display = "block"; }
    if (out) out.textContent = "Camera preview ACTIVE (explicit owner test). Click Stop Camera to turn off.";
  } catch (e) { if (out) out.textContent = "Camera error: " + e.message; toast(e.message); }
});

$("#stop-camera-btn")?.addEventListener("click", () => {
  if (cameraStream) {
    cameraStream.getTracks().forEach(t => t.stop());
    cameraStream = null;
  }
  const vid = $("#camera-preview");
  if (vid) { vid.srcObject = null; vid.style.display = "none"; }
  const out = $("#peripheral-test-result");
  if (out) out.textContent = "Camera stopped.";
});

$("#probe-builtin-mic-btn")?.addEventListener("click", async () => {
  const out = $("#peripheral-test-result");
  if (out) out.textContent = "Probing Linux built-in microphone (PipeWire)…";
  try {
    const r = await api("/api/voice/probe", { method: "POST", body: JSON.stringify({ durationSec: 0.5 }) });
    if (out) out.textContent = r.ok
      ? `Built-in Mic OK: ${r.device?.name || "Linux Mic"} · RMS ${r.rms} (${r.dbfs} dBFS) · ${r.chunks} audio frames captured (raw audio not stored).`
      : ("Probe failed: " + (r.error || "unavailable"));
  } catch (e) { if (out) out.textContent = e.message; toast(e.message); }
});

$("#test-win-mic-btn")?.addEventListener("click", async () => {
  const out = $("#peripheral-test-result");
  if (out) out.textContent = "Listening for 5s via Linux Speech…";
  try {
    const r = await api("/api/system/action", { method: "POST", body: JSON.stringify({ action: "voice_listen_once", params: { timeoutSeconds: 5 } }) });
    if (out) out.textContent = r.ok ? "Recognized (" + r.confidence + "): " + r.text : "No speech recognized (raw audio not stored).";
  } catch (e) { if (out) out.textContent = e.message; toast(e.message); }
});

async function loadProfileAndAutopilot() {
  try {
    const pRes = await api("/api/profile");
    const p = pRes.profile || {};
    if ($("#prof-name")) $("#prof-name").value = p.name || "";
    if ($("#prof-headline")) $("#prof-headline").value = p.headline || "";
    if ($("#prof-location")) $("#prof-location").value = p.location || "";
    if ($("#prof-workmode")) $("#prof-workmode").value = p.workMode || "any";
    if ($("#prof-roles")) $("#prof-roles").value = (p.targetRoles || []).join(", ");
    if ($("#prof-skills")) $("#prof-skills").value = (p.skills || []).join(", ");
    if ($("#prof-summary")) $("#prof-summary").value = p.summary || "";
    if ($("#profile-state")) $("#profile-state").textContent = (p.skills?.length || p.targetRoles?.length) ? "READY" : "INCOMPLETE";
  } catch {}
  try {
    const aRes = await api("/api/autopilot/missions");
    const rows = aRes.items || [];
    const el = $("#autopilot-list");
    if (el) {
      el.innerHTML = rows.length ? rows.map(m =>
        '<div class="activity-row"><i class="activity-mark"></i><div class="activity-copy"><strong>' + esc(m.name) + ' · ' + esc(m.scheduleTime) + '</strong><span>' + esc(m.goal.slice(0, 120)) + (m.lastStatus ? ' · Last: ' + esc(m.lastStatus) : '') + '</span></div><div style="display:flex;gap:6px;"><button class="soft-btn" data-ap-run="' + esc(m.id) + '" type="button">Run</button><button class="soft-btn" data-ap-del="' + esc(m.id) + '" type="button">✕</button></div></div>'
      ).join("") : '<div class="empty-state">No scheduled autopilot missions yet.</div>';
      $$("[data-ap-run]").forEach(b => b.addEventListener("click", async () => {
        b.disabled = true; b.textContent = "…";
        try {
          const r = await api("/api/autopilot/missions/" + b.dataset.apRun + "/run", { method: "POST", body: JSON.stringify({ dryRun: false }) });
          renderGoalTimeline(r.result?.steps || [], r.result?.escalations || []);
          await loadProfileAndAutopilot();
          toast("Autopilot mission executed.");
        } catch (e) { toast(e.message); } finally { b.disabled = false; b.textContent = "Run"; }
      }));
      $$("[data-ap-del]").forEach(b => b.addEventListener("click", async () => {
        try { await api("/api/autopilot/missions/" + b.dataset.apDel, { method: "DELETE" }); await loadProfileAndAutopilot(); toast("Autopilot mission removed."); }
        catch (e) { toast(e.message); }
      }));
    }
  } catch {}
}

function renderGoalTimeline(steps = [], escalations = []) {
  const el = $("#goal-timeline");
  if (!el) return;
  if (!steps.length) {
    el.innerHTML = '<div class="empty-state">No steps returned.</div>';
    return;
  }
  el.innerHTML = steps.map((s, idx) =>
    '<div class="activity-row"><i class="activity-mark"></i><div class="activity-copy"><strong>' + (idx + 1) + '. ' + esc(s.title || s.nodeId) + ' · ' + esc((s.status || s.kind || "planned").toUpperCase()) + (s.escalated ? ' · ESCALATED' : '') + '</strong><span>' + esc((s.output || s.instruction || "").slice(0, 260)) + '</span></div></div>'
  ).join("") + (escalations.length ? '<div class="warning-note" style="margin-top:8px;">Auto-escalated ' + escalations.length + ' blocked step(s) to stronger-AI / ChatGPT advisor.</div>' : "");
}

$("#save-profile-btn")?.addEventListener("click", async () => {
  const splitCsv = v => String(v || "").split(",").map(s => s.trim()).filter(Boolean);
  try {
    await api("/api/profile", {
      method: "POST",
      body: JSON.stringify({
        replace: true,
        name: $("#prof-name")?.value || "",
        headline: $("#prof-headline")?.value || "",
        location: $("#prof-location")?.value || "",
        workMode: $("#prof-workmode")?.value || "any",
        targetRoles: splitCsv($("#prof-roles")?.value),
        skills: splitCsv($("#prof-skills")?.value),
        summary: $("#prof-summary")?.value || ""
      })
    });
    if ($("#profile-save-status")) $("#profile-save-status").textContent = "Profile saved (" + new Date().toLocaleTimeString() + ").";
    await loadProfileAndAutopilot();
    toast("Owner profile saved.");
  } catch (e) { toast(e.message); }
});

$("#preview-goal-btn")?.addEventListener("click", async () => {
  const goal = ($("#goal-input")?.value || "").trim();
  if (goal.length < 5) return toast("Enter a goal first.");
  try {
    const r = await api("/api/workflows/goal", { method: "POST", body: JSON.stringify({ goal, dryRun: true }) });
    renderGoalTimeline(r.steps || [], []);
    toast("Planned " + (r.steps?.length || 0) + " workflow steps.");
  } catch (e) { toast(e.message); }
});

$("#run-goal-btn")?.addEventListener("click", async () => {
  const goal = ($("#goal-input")?.value || "").trim();
  if (goal.length < 5) return toast("Enter a goal first.");
  const btn = $("#run-goal-btn");
  if (btn) { btn.disabled = true; btn.textContent = "Running…"; }
  try {
    const r = await api("/api/workflows/goal", {
      method: "POST",
      body: JSON.stringify({
        goal,
        visibleBrowser: Boolean($("#goal-visible-browser")?.checked),
        persistentProfile: true,
        escalateOnFailure: Boolean($("#goal-auto-escalate")?.checked)
      })
    });
    renderGoalTimeline(r.steps || [], r.escalations || []);
    toast(r.ok ? "Goal workflow completed." : "Goal workflow finished with status: " + (r.status || "partial"));
  } catch (e) { toast(e.message); } finally {
    if (btn) { btn.disabled = false; btn.innerHTML = 'Run goal workflow <span>→</span>'; }
  }
});

$("#add-autopilot-btn")?.addEventListener("click", async () => {
  const name = ($("#ap-name")?.value || "").trim();
  const goal = ($("#ap-goal")?.value || "").trim();
  const scheduleTime = ($("#ap-time")?.value || "09:30").trim();
  if (name.length < 2 || goal.length < 5) return toast("Enter mission name and goal.");
  try {
    await api("/api/autopilot/missions", { method: "POST", body: JSON.stringify({ name, goal, scheduleTime }) });
    if ($("#ap-name")) $("#ap-name").value = "";
    if ($("#ap-goal")) $("#ap-goal").value = "";
    await loadProfileAndAutopilot();
    toast("Autopilot mission scheduled for " + scheduleTime + ".");
  } catch (e) { toast(e.message); }
});

$("#embed-backfill-btn")?.addEventListener("click", async () => {
  const btn = $("#embed-backfill-btn");
  if (btn) { btn.disabled = true; btn.textContent = "Indexing…"; }
  try {
    const r = await api("/api/memory/embed-backfill", { method: "POST", body: JSON.stringify({ limit: 50 }) });
    if (r.disabled) toast("FTS5-only memory is active. Set ULTRON_EMBED_MODEL explicitly to enable a separate embedding model.");
    else toast("Optional vector memory indexed: " + (r.totalEmbedded || 0) + " records (" + (r.model || "configured embedding model") + ").");
  } catch (e) { toast(e.message); } finally {
    if (btn) { btn.disabled = false; btn.textContent = "Vector Embeddings (optional second model)"; }
  }
});

window.ultronApp = {
  switchConversationAgent,
  isBusy: () => state.busy,
  notify: toast
};

restoreChat();
loadProfileAndAutopilot();
refresh({ includeEngineStatus: true }).catch(e => { toast("Cannot connect to ULTRON: " + e.message); $("#system-status").textContent = "OFFLINE"; });
setInterval(() => { if (!document.hidden) refresh().catch(() => {}); }, 60000);

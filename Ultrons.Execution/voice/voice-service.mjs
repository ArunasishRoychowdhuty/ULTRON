import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { APP_ROOT, DATA_ROOT, logEvent, resolveVenvPython, assertKillSwitchInactive as _assertKs } from "../../Ultrons.Memory/store/store.mjs";
import { runNativeAgentCommand } from "../desktop/native-client.mjs";
import { appendAuditEntry } from "../../Ultrons.Memory/store/memory-db.mjs";
import {
  PRIMARY_AGENT_IDS,
  resolveAgentCallFromText,
  getAgentIdentity,
  getAgentVoiceProfile
} from "../../Ultrons.Brain/orchestrator/agent-identity.mjs";
import {
  getSessionActiveAgent,
  setSessionActiveAgent,
  recordAgentChatTurn
} from "../../Ultrons.Brain/runtime/conversation-store.mjs";
import { agentEventBus } from "../../Ultrons.Brain/runtime/agent-event-bus.mjs";

const WORKER = path.join(APP_ROOT, "Ultrons.Execution", "engines", "voice-engine", "linux_mic_capture.py");
const PYTHON = resolveVenvPython(APP_ROOT);
const KILL_SWITCH_PATH = path.join(DATA_ROOT, "KILL_SWITCH");

export const VALID_VOICE_MODES = new Set(["off", "standby", "always_on", "muted"]);
export const VALID_VOICE_LANGUAGES = new Set(["auto", "bn-IN", "bn-BD", "en-IN", "en-US"]);

const WAKE_WORD_REGEX = /^(?:(?:hey|ok|okay|hi|hello|call|ask|switch\s+to|talk\s+to|হ্যালো|হেলো|ওকে|এই|হে|হেই|শুনছো|শোনো)\s+)?@?(?:ultron|altron|alltron|jarvis|jarvish|maya|mia|miah|maiya|friday|fridai|prerona|prerna|prerana|অল্ট্রন|আল্ট্রন|আলট্রন|আলট্রোন|ওল্ট্রন|জারভিস|জার্ভিস|জার্ভিশ|জার্বিস|মায়া|মায়া|মিয়া|মিয়া|মাইয়া|মাইয়া|ফ্রাইডে|ফ্রাইডেই|প্রেরণা|প্রেরনা|প্রেরোণা|প্রেরোনা)(?:[-\s]*কে(?:\s+(?:ডাকো|ডাক|আনো|দাও))?)?(?:[,:.!?।\s]+|$)/iu;

const SWITCH_TO_ENGLISH_RE = /^(?:switch\s+to\s+english|english\s+mode|speak\s+english|ইংরেজি(?:তে)?\s*(?:শোনো|বলো|মোড)|ইংলিশ\s*মোড)$/iu;
const SWITCH_TO_BENGALI_RE = /^(?:switch\s+to\s+(?:bengali|bangla)|(?:bengali|bangla)\s+mode|speak\s+(?:bengali|bangla)|বাংলা(?:য়|য়|তে)?\s*(?:শোনো|বলো|মোড))$/iu;
const SWITCH_TO_AUTO_RE = /^(?:auto\s+language|bilingual\s+mode|both\s+languages|অটো\s*(?:ভাষা|মোড)|বাংলা\s*(?:ও|এবং|\+|and)\s*ইংরেজি)$/iu;

const state = {
  mode: "off",
  language: "auto",
  whisperModel: "tiny",
  modelStatus: "idle",
  autoSend: true,
  useHardwareDaemon: false,
  enableAuxiliaryStt: false,
  deviceIndex: null,
  activeDevice: null,
  devices: [],
  daemonRunning: false,
  speakingNow: false,
  assistantSpeaking: false,
  bargeInCount: 0,
  lastBargeInAt: "",
  lastLevel: { rms: 0, peak: 0, dbfs: -96, bands: new Array(24).fill(0) },
  recentTranscripts: [],
  lastError: ""
};

let daemonProc = null;
let daemonStdoutBuf = "";
let shutdownPromise = null;
const sseClients = new Set();
const ttsCancelHooks = new Set();
const voiceDuckReasons = new Set();
let voiceAudioDucked = false;
let unduckTimer = null;
const VOICE_DUCK_GRACE_MS = 800;

function updateVoiceAudioDucking(active, reason = "voice") {
  if (process.env.ULTRON_AUTO_DUCK === "0") return;
  if (active) {
    voiceDuckReasons.add(reason);
    if (unduckTimer) {
      clearTimeout(unduckTimer);
      unduckTimer = null;
    }
    if (!voiceAudioDucked) {
      voiceAudioDucked = true;
      void runNativeAgentCommand("audio_duck", { percent: 20 }, { timeoutMs: 2000 }).catch(() => {});
    }
    return;
  }
  voiceDuckReasons.delete(reason);
  if (voiceDuckReasons.size === 0 && voiceAudioDucked && !unduckTimer) {
    unduckTimer = setTimeout(() => {
      unduckTimer = null;
      if (voiceDuckReasons.size === 0 && voiceAudioDucked) {
        voiceAudioDucked = false;
        void runNativeAgentCommand("audio_unduck", {}, { timeoutMs: 2000 }).catch(() => {});
      }
    }, VOICE_DUCK_GRACE_MS);
    unduckTimer.unref?.();
  }
}

export function registerTtsCancelHook(hook) {
  if (typeof hook !== "function") return () => {};
  ttsCancelHooks.add(hook);
  return () => ttsCancelHooks.delete(hook);
}

export function setAssistantSpeaking(active) {
  state.assistantSpeaking = Boolean(active);
  updateVoiceAudioDucking(state.assistantSpeaking, "assistant_tts");
  sendDaemonCommand({ cmd: "set_tts_active", active: state.assistantSpeaking });
  broadcastVoiceEvent("assistant_speaking", { active: state.assistantSpeaking });
  return state.assistantSpeaking;
}

export function triggerBargeIn(detail = {}) {
  const wasSpeaking = state.assistantSpeaking;
  state.assistantSpeaking = false;
  updateVoiceAudioDucking(false, "assistant_tts");
  state.bargeInCount += 1;
  state.lastBargeInAt = new Date().toISOString();
  sendDaemonCommand({ cmd: "set_tts_active", active: false });
  let cancelledHooks = 0;
  for (const hook of [...ttsCancelHooks]) {
    try {
      hook({ reason: "barge_in", ...detail });
      cancelledHooks += 1;
    } catch {}
  }
  const payload = {
    at: state.lastBargeInAt,
    wasSpeaking,
    cancelledHooks,
    latencyMs: Number(detail.latencyMs) || 60,
    rms: Number(detail.rms) || 0,
    dbfs: Number(detail.dbfs) || -96
  };
  broadcastVoiceEvent("barge_in", payload);
  agentEventBus.emitOsEvent("VOICE_BARGE_IN", payload, { priority: "critical", dedupeWindowMs: 250 });
  return payload;
}

const assertKillSwitchInactive = () => _assertKs("voice capture");

function broadcastVoiceEvent(event, data) {
  const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const res of sseClients) {
    try {
      res.write(payload);
    } catch {
      sseClients.delete(res);
    }
  }
}

export function publishVoicePipelineEvent(detail = {}) {
  const requestId = String(detail.requestId || "").slice(0, 120);
  const stage = String(detail.stage || "update").slice(0, 32);
  const tool = String(detail.tool || "").slice(0, 80);
  const data = {
    requestId,
    stage,
    source: detail.source === "voice" ? "voice" : "text",
    ...(tool ? { tool } : {}),
    ...(detail.ok !== undefined ? { ok: Boolean(detail.ok) } : {}),
    ...(detail.provider ? { provider: String(detail.provider).slice(0, 60) } : {}),
    ...(detail.model ? { model: String(detail.model).slice(0, 100) } : {}),
    ...(detail.detail ? { detail: String(detail.detail).slice(0, 220) } : {}),
    at: new Date().toISOString()
  };
  broadcastVoiceEvent("pipeline", data);
  return data;
}
function runWorkerJson(args, timeoutMs = 10000) {
  return new Promise((resolve, reject) => {
    if (!fs.existsSync(PYTHON) || !fs.existsSync(WORKER)) {
      return resolve({ ok: false, error: "Linux voice Python worker or .venv not found.", devices: [] });
    }
    const child = spawn(PYTHON, [WORKER, ...args], {
      cwd: APP_ROOT,
      stdio: ["ignore", "pipe", "pipe"]
    });
    let out = "";
    let err = "";
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error("Voice worker timed out."));
    }, timeoutMs);
    child.stdout.on("data", d => { out += d.toString("utf8"); });
    child.stderr.on("data", d => { err += d.toString("utf8"); });
    child.once("error", e => { clearTimeout(timer); reject(e); });
    child.once("close", code => {
      clearTimeout(timer);
      try {
        const parsed = JSON.parse(out.trim());
        resolve(parsed);
      } catch {
        reject(new Error(err.trim() || `Voice worker exited (${code}) with invalid JSON.`));
      }
    });
  });
}

export function detectScriptLanguage(text) {
  const s = String(text || "");
  const hasBn = /[\u0980-\u09FF]/.test(s);
  const hasEn = /[A-Za-z]/.test(s);
  if (hasBn && hasEn) return "mixed (bn+en)";
  if (hasBn) return "bn";
  if (hasEn) return "en";
  return "unknown";
}

export function normalizeVoiceTranscript(rawText, languageHint = "auto") {
  let clean = String(rawText || "")
    .normalize("NFKC")
    .replace(/\s+/g, " ")
    .trim();

  if (!clean) {
    return {
      cleanText: "",
      commandText: "",
      wakeWordDetected: false,
      wakeOnly: false,
      addressedAgent: null,
      matchedAlias: null,
      explicitCall: false,
      detectedLanguage: "unknown",
      switchLanguageTo: null
    };
  }

  // Clean common spacing before punctuation & normalize ULTRON/agent name spacing artifacts
  clean = clean
    .replace(/\s+([,?!।.])/g, "$1")
    .replace(/\b(?:altron|ultron|alltron)\b/gi, "ULTRON")
    .replace(/(?:অল্ট্রন|আল্ট্রন|আলট্রন|আলট্রোন|ওল্ট্রন)/gu, "ULTRON");

  // Clean minor Bengali ASR compound word splits for ULTRON desktop commands
  clean = clean
    .replace(/নোট\s+প্যাড/gu, "নোটপ্যাড")
    .replace(/ক্যালকু\s+লেটর/gu, "ক্যালকুলেটর")
    .replace(/এক্স\s+প্লোরার/gu, "এক্সপ্লোরার").replace(/ফটো\s+শপ/gu, "ফটোশপ").replace(/(?:ইন\s+স্টল|ইন্?স\s+টল|ইনস্টাল)/gu, "ইনস্টল")
    .replace(/স্কেপিং|স্ক্র্যাপিং/gu, "scraping")
    .replace(/([a-zA-Z0-9\u0980-\u09FF])([?!।])$/u, "$1$2");

  // Capitalize leading English character for cleaner UI display
  if (/^[a-z]/.test(clean)) {
    clean = clean[0].toUpperCase() + clean.slice(1);
  }

  const callResolved = resolveAgentCallFromText(clean);
  const wakeWordDetected = callResolved.explicitCall || WAKE_WORD_REGEX.test(clean);
  const commandText = callResolved.explicitCall
    ? callResolved.commandText
    : (wakeWordDetected ? clean.replace(WAKE_WORD_REGEX, "").trim() : clean);
  const wakeOnly = callResolved.explicitCall ? callResolved.wakeOnly : (wakeWordDetected && !commandText);
  const addressedAgent = callResolved.explicitCall ? callResolved.agentId : (wakeWordDetected ? "ULTRON" : null);

  let switchLanguageTo = null;
  if (SWITCH_TO_ENGLISH_RE.test(commandText || clean)) switchLanguageTo = "en-IN";
  else if (SWITCH_TO_BENGALI_RE.test(commandText || clean)) switchLanguageTo = "bn-IN";
  else if (SWITCH_TO_AUTO_RE.test(commandText || clean)) switchLanguageTo = "auto";

  const detectedLanguage = detectScriptLanguage(commandText || clean);

  return {
    cleanText: clean,
    commandText,
    wakeWordDetected,
    wakeOnly,
    addressedAgent,
    matchedAlias: callResolved.matchedAlias,
    explicitCall: callResolved.explicitCall,
    detectedLanguage: detectedLanguage === "unknown" ? languageHint : detectedLanguage,
    switchLanguageTo
  };
}

export async function listLinuxMicrophones({ refresh = false } = {}) {
  if (!refresh && state.devices.length > 0 && state.activeDevice) {
    return { ok: true, devices: state.devices, builtInDevice: state.activeDevice };
  }
  const res = await runWorkerJson(["--list-devices"], 8000).catch(err => ({
    ok: false,
    error: err.message,
    devices: []
  }));
  if (Array.isArray(res.devices)) state.devices = res.devices;
  if (res.builtInDevice) state.activeDevice = res.builtInDevice;
  return res;
}

export async function probeLinuxMicrophone({ durationSec = 0.45, deviceIndex = null } = {}) {
  const args = ["--probe-level", "--duration", String(Math.max(0.2, Math.min(Number(durationSec) || 0.45, 2.0)))];
  if (Number.isInteger(deviceIndex)) args.push("--device-index", String(deviceIndex));
  const res = await runWorkerJson(args, 9000);
  if (res?.device) state.activeDevice = res.device;
  if (typeof res?.rms === "number") {
    state.lastLevel = {
      rms: res.rms,
      peak: res.peak || 0,
      dbfs: res.dbfs ?? -96,
      bands: Array.isArray(res.bands) ? res.bands : new Array(24).fill(0)
    };
  }
  return res;
}

export async function listenOnceLinuxMicrophone({
  timeoutSeconds = 7,
  language = state.language || "auto",
  deviceIndex = state.deviceIndex,
  whisperModel = state.whisperModel || "base"
} = {}) {
  assertKillSwitchInactive();
  const sec = Math.max(2, Math.min(Number(timeoutSeconds) || 7, 15));
  const args = [
    "--listen-once",
    "--duration", String(sec),
    "--language", String(language || "auto"),
    "--whisper-model", String(whisperModel || "base")
  ];
  if (Number.isInteger(deviceIndex)) args.push("--device-index", String(deviceIndex));
  updateVoiceAudioDucking(true, "mic_listen");
  let res;
  try {
    res = await runWorkerJson(args, (sec + 35) * 1000);
  } finally {
    updateVoiceAudioDucking(false, "mic_listen");
  }
  if (res?.device) state.activeDevice = res.device;
  if (res?.ok && res?.text) {
    await recordVoiceTranscript({
      text: res.text,
      language: res.language || language,
      source: res.backend || "linux-pipewire",
      confidence: Number(res.confidence) || 0.85,
      mode: "push_to_talk"
    }).catch(() => {});
  }
  return res;
}

function ensureHardwareDaemonStarted() {
  if (daemonProc && !daemonProc.killed) return;
  if (!fs.existsSync(PYTHON) || !fs.existsSync(WORKER)) {
    throw new Error("Linux PipeWire mic daemon requires .venv Python and linux_mic_capture.py.");
  }
  daemonStdoutBuf = "";
  daemonProc = spawn(PYTHON, [WORKER, "daemon"], {
    cwd: APP_ROOT,
    env: {
      ...process.env,
      ...(state.enableAuxiliaryStt ? { ULTRON_ENABLE_AUXILIARY_STT_MODEL: "1" } : {})
    },
    stdio: ["pipe", "pipe", "pipe"]
  });
  state.daemonRunning = true;
  state.modelStatus = "loading";
  state.lastError = "";
  broadcastVoiceEvent("status", getVoiceStatus());
  daemonProc.stdout.setEncoding("utf8");
  daemonProc.stdout.on("data", chunk => {
    daemonStdoutBuf += chunk;
    const lines = daemonStdoutBuf.split(/\r?\n/);
    daemonStdoutBuf = lines.pop() || "";
    for (const line of lines) {
      if (!line.trim()) continue;
      let msg;
      try { msg = JSON.parse(line); } catch { continue; }
      if (msg.event === "speech_start") {
        state.speakingNow = true;
        updateVoiceAudioDucking(true, "user_speech");
        broadcastVoiceEvent("speech_start", msg);
        agentEventBus.emitOsEvent("VOICE_SPEECH_START", {
          rms: msg.rms || 0,
          dbfs: msg.dbfs ?? -96,
          latencyMs: msg.latencyMs || 60
        }, { priority: "high", dedupeWindowMs: 250 });
        if (state.assistantSpeaking || msg.bargeIn) {
          triggerBargeIn(msg);
        }
      } else if (msg.event === "speech_end") {
        state.speakingNow = false;
        updateVoiceAudioDucking(false, "user_speech");
        broadcastVoiceEvent("speech_end", msg);
        agentEventBus.emitOsEvent("VOICE_SPEECH_END", {
          durationMs: msg.durationMs || 0
        }, { priority: "normal", dedupeWindowMs: 250 });
      } else if (msg.event === "level") {
        state.lastLevel = {
          rms: msg.rms || 0,
          peak: msg.peak || 0,
          dbfs: msg.dbfs ?? -96,
          bands: Array.isArray(msg.bands) ? msg.bands : new Array(24).fill(0)
        };
        state.speakingNow = Boolean(msg.speaking);
        broadcastVoiceEvent("level", { ...state.lastLevel, speaking: state.speakingNow, device: msg.device });
      } else if (msg.event === "wake_word") {
        const targetAgent = PRIMARY_AGENT_IDS.includes(msg.agentId) ? msg.agentId : "ULTRON";
        setSessionActiveAgent("voice", targetAgent, { source: "voice", reason: `OpenWakeWord (${msg.wakeWord || targetAgent})` });
        broadcastVoiceEvent("wake_word", { ...msg, agentId: targetAgent });
        publishVoicePipelineEvent({ requestId: `ww-${Date.now()}`, stage: "wake_ack", source: "voice", ok: true, detail: `OpenWakeWord ${msg.wakeWord || targetAgent} -> ${targetAgent}` });
      } else if (msg.event === "utterance") {
        if (msg.ok && msg.text) {
          recordVoiceTranscript({
            text: msg.text,
            language: msg.language || state.language,
            source: msg.backend || "linux-pipewire",
            confidence: msg.confidence || 0.85,
            mode: state.mode
          }).catch(() => {});
        } else {
          broadcastVoiceEvent("vad", {
            durationMs: msg.durationMs || 0,
            backend: msg.backend || "vad-only",
            note: msg.note || ""
          });
        }
      } else if (msg.event === "model_status") {
        state.modelStatus = msg.status || "idle";
        if (msg.error) state.lastError = msg.error;
        broadcastVoiceEvent("model_status", msg);
      } else if (msg.event === "status") {
        if (msg.device) state.activeDevice = msg.device;
        state.lastError = "";
        broadcastVoiceEvent("status", getVoiceStatus());
      } else if (msg.event === "error") {
        state.lastError = msg.error || "Hardware mic error";
        broadcastVoiceEvent("error", { error: state.lastError });
      }
    }
  });
  daemonProc.stdin.on("error", () => {});
  daemonProc.stderr.on("data", d => {
    const err = d.toString("utf8").trim();
    if (err) state.lastError = err.slice(-400);
  });
  daemonProc.once("error", error => {
    state.daemonRunning = false;
    state.modelStatus = "error";
    state.lastError = String(error?.message || error);
    broadcastVoiceEvent("error", { error: state.lastError });
    broadcastVoiceEvent("status", getVoiceStatus());
  });
  daemonProc.once("close", (code, signal) => {
    daemonProc = null;
    state.daemonRunning = false;
    state.speakingNow = false;
    if (state.mode === "off" || state.mode === "muted") {
      state.modelStatus = "idle";
    } else if (code !== 0) {
      state.modelStatus = "error";
      state.lastError = state.lastError || ("Voice daemon exited unexpectedly (code=" + code + ", signal=" + signal + ").");
      broadcastVoiceEvent("error", { error: state.lastError });
    }
    broadcastVoiceEvent("status", getVoiceStatus());
  });
}

function sendDaemonCommand(cmd) {
  if (daemonProc && daemonProc.stdin && !daemonProc.stdin.destroyed && !daemonProc.killed) {
    try {
      return daemonProc.stdin.write(JSON.stringify(cmd) + "\n");
    } catch (error) {
      state.lastError = String(error?.message || error);
      broadcastVoiceEvent("error", { error: state.lastError });
    }
  }
  return false;
}

export async function shutdownVoiceDaemon() {
  voiceDuckReasons.clear();
  if (unduckTimer) {
    clearTimeout(unduckTimer);
    unduckTimer = null;
  }
  if (voiceAudioDucked) {
    voiceAudioDucked = false;
    void runNativeAgentCommand("audio_unduck", {}, { timeoutMs: 1500 }).catch(() => {});
  }
  if (shutdownPromise) return shutdownPromise;
  if (!daemonProc) return;
  const proc = daemonProc;
  daemonProc = null;
  state.daemonRunning = false;
  shutdownPromise = (async () => {
    try {
      if (proc.stdin && !proc.stdin.destroyed) {
        proc.stdin.write(JSON.stringify({ cmd: "stop" }) + "\n");
      }
    } catch {}
    await new Promise(resolve => {
      const t = setTimeout(() => {
        try { proc.kill(); } catch {}
        resolve();
      }, 800);
      proc.once("close", () => { clearTimeout(t); resolve(); });
    });
  })().finally(() => {
    shutdownPromise = null;
  });
  return shutdownPromise;
}

export async function setVoiceControl({ mode, language, whisperModel, autoSend, deviceIndex, useHardwareDaemon, enableAuxiliaryStt } = {}) {
  if (mode !== undefined) {
    const m = String(mode).trim().toLowerCase();
    if (!VALID_VOICE_MODES.has(m)) {
      throw new Error("Invalid voice mode. Use off, standby, always_on, or muted.");
    }
    if (m === "always_on" || m === "standby") {
      assertKillSwitchInactive();
    }
    state.mode = m;
  }
  if (language !== undefined) {
    const lang = String(language).trim();
    if (!VALID_VOICE_LANGUAGES.has(lang)) {
      throw new Error("Invalid voice language. Use auto, bn-IN, bn-BD, en-IN, or en-US.");
    }
    state.language = lang;
  }
  if (whisperModel !== undefined) {
    const wm = String(whisperModel).trim().toLowerCase();
    if (["tiny", "base", "small"].includes(wm)) state.whisperModel = wm;
  }
  if (autoSend !== undefined) {
    state.autoSend = Boolean(autoSend);
  }
  if (deviceIndex !== undefined) {
    state.deviceIndex = deviceIndex === null ? null : Number(deviceIndex);
  }
  if (useHardwareDaemon !== undefined) {
    state.useHardwareDaemon = Boolean(useHardwareDaemon);
  }
  if (enableAuxiliaryStt !== undefined) {
    state.enableAuxiliaryStt = Boolean(enableAuxiliaryStt);
  }

  await listLinuxMicrophones({ refresh: false });

  if (state.useHardwareDaemon && state.mode !== "off") {
    assertKillSwitchInactive();
    if (shutdownPromise) await shutdownPromise;
    ensureHardwareDaemonStarted();
    sendDaemonCommand({
      cmd: "set_mode",
      mode: state.mode,
      language: state.language,
      deviceIndex: state.deviceIndex,
      whisperModel: state.whisperModel
    });
  } else if (daemonProc) {
    if (state.mode === "off" || !state.useHardwareDaemon) {
      await shutdownVoiceDaemon();
      state.modelStatus = "idle";
    } else {
      sendDaemonCommand({ cmd: "set_mode", mode: state.mode, language: state.language, whisperModel: state.whisperModel });
    }
  }

  const snapshot = getVoiceStatus();
  broadcastVoiceEvent("status", snapshot);
  appendAuditEntry({
    trustTier: "L2",
    action: "voice_control_updated",
    actor: "owner",
    detail: { mode: state.mode, language: state.language, useHardwareDaemon: state.useHardwareDaemon, rawAudioStored: false }
  });
  return snapshot;
}

export async function recordVoiceTranscript({ text, language = state.language, source = "web-speech", confidence = 0.9, mode = state.mode } = {}) {
  const normalized = normalizeVoiceTranscript(text, language);
  if (!normalized.cleanText) {
    return { ok: false, ignored: true, reason: "empty" };
  }
  const entry = {
    id: Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 6),
    at: new Date().toISOString(),
    rawText: String(text || "").trim(),
    cleanText: normalized.cleanText,
    commandText: normalized.commandText,
    wakeWordDetected: normalized.wakeWordDetected,
    wakeOnly: normalized.wakeOnly,
    addressedAgent: normalized.addressedAgent,
    matchedAlias: normalized.matchedAlias,
    explicitCall: normalized.explicitCall,
    detectedLanguage: normalized.detectedLanguage,
    switchLanguageTo: normalized.switchLanguageTo,
    source,
    confidence: Number(confidence) || 0,
    mode
  };
  state.recentTranscripts.unshift(entry);
  state.recentTranscripts = state.recentTranscripts.slice(0, 15);
  broadcastVoiceEvent("transcript", entry);
  await logEvent("voice", `Voice captured (${entry.detectedLanguage}): ${entry.cleanText.slice(0, 80)}`, {
    source,
    mode,
    rawAudioStored: false
  }).catch(() => {});
  return { ok: true, entry };
}

export async function routeVoiceCommandToAgent({
  text,
  language = state.language,
  source = "voice-pipeline",
  confidence = 0.9,
  workspace = "sample-project",
  sessionId = "voice",
  activeAgent = undefined,
  useLlmClassifier = true,
  autoSpeak = false,
  dryRun = false,
  missionRunner = null,
  probes = {}
} = {}) {
  const recorded = await recordVoiceTranscript({ text, language, source, confidence, mode: state.mode });
  if (!recorded.ok) return recorded;

  const { entry } = recorded;
  if (entry.switchLanguageTo) {
    await setVoiceControl({ language: entry.switchLanguageTo }).catch(() => {});
    publishVoicePipelineEvent({ requestId: entry.id, stage: "language_switched", source: "voice", detail: entry.switchLanguageTo });
    return { ok: true, voiceEntry: entry, languageSwitched: entry.switchLanguageTo, answer: `Voice language set to ${entry.switchLanguageTo}.` };
  }

  const priorSticky = activeAgent !== undefined
    ? (activeAgent ? String(activeAgent).toUpperCase() : null)
    : (getSessionActiveAgent(sessionId)?.agentId || null);

  if (entry.wakeOnly) {
    const wokenAgent = entry.addressedAgent || priorSticky || "ULTRON";
    setSessionActiveAgent(sessionId, wokenAgent, { source: "voice", reason: `Wake word (${entry.matchedAlias || wokenAgent})` });
    const identity = getAgentIdentity(wokenAgent);
    const vp = getAgentVoiceProfile(wokenAgent);
    const isBn = entry.detectedLanguage === "bn" || entry.detectedLanguage === "mixed (bn+en)";
    const wakeAnswer = isBn ? (identity.greetings?.bn || `${wokenAgent} শুনছে।`) : (identity.greetings?.en || `${wokenAgent} online and listening.`);
    publishVoicePipelineEvent({ requestId: entry.id, stage: "wake_ack", source: "voice", detail: `Wake word detected -> ${wokenAgent}` });

    let spoken = null;
    if (autoSpeak && !fs.existsSync(KILL_SWITCH_PATH)) {
      const { executeLinuxSystemAction } = await import("../system/linux-manager.mjs");
      spoken = await executeLinuxSystemAction({
        action: "voice_speak",
        params: { text: wakeAnswer, agentId: wokenAgent, voiceProfile: vp.voiceProfile, voice: vp.preferredVoice, voiceType: vp.voiceType, rate: vp.rate, pitch: vp.pitch, language: entry.detectedLanguage, dryRun }
      }).catch(e => ({ ok: false, error: e.message }));
    }
    return {
      ok: true,
      voiceEntry: entry,
      wakeOnly: true,
      addressedAgent: wokenAgent,
      routedAgent: wokenAgent,
      activeAgent: wokenAgent,
      decisionOwner: "ULTRON",
      activePersona: wokenAgent,
      voiceProfile: vp.voiceProfile,
      answer: wakeAnswer,
      spoken
    };
  }

  const {
    handlePreronaConversation,
    runEcosystemMission,
    classifyAgentIntentSmart
  } = await import("../../Ultrons.Brain/orchestrator/ecosystem-mission.mjs");
  const { runPrimaryAgentTurn } = await import("../../Ultrons.Brain/orchestrator/agents.mjs");
  const centralBrainMode = probes?.centralBrainMode === true;
  const centralBrain = centralBrainMode
    ? await import("../../Ultrons.Brain/orchestrator/central-brain.mjs")
    : null;

  const payloadText = entry.commandText || entry.cleanText;
  const routingDecision = centralBrainMode
    ? await centralBrain.resolveCentralPersona(payloadText, {
        explicitPersona: entry.addressedAgent || null,
        activePersona: priorSticky,
        autoSelect: true,
        classifier: classifyAgentIntentSmart,
        useLlm: useLlmClassifier !== false && probes?.useLiveLlm !== false
      })
    : (entry.addressedAgent
      ? {
          agentId: entry.addressedAgent,
          stage: "voice_explicit_address",
          confidence: 1.0,
          intent: (await classifyAgentIntentSmart(entry.cleanText, { activeAgent: priorSticky, useLlm: false })).intent
        }
      : await classifyAgentIntentSmart(payloadText, {
          activeAgent: priorSticky,
          useLlm: useLlmClassifier !== false && probes?.useLiveLlm !== false,
          classifierFn: probes?.intentClassifierFn || null
        }));

  const selectedPersona = centralBrainMode ? routingDecision.personaId : routingDecision.agentId;
  const targetAgent = PRIMARY_AGENT_IDS.includes(selectedPersona) ? selectedPersona : "ULTRON";
  setSessionActiveAgent(sessionId, targetAgent, { source: "voice", reason: routingDecision.stage });
  publishVoicePipelineEvent({ requestId: entry.id, stage: "handoff", source: "voice", detail: `${targetAgent}: ${payloadText.slice(0, 120)}` });

  let outcome;
  let routedAgent = targetAgent;
  let missionId = null;

  if (centralBrainMode) {
    outcome = await centralBrain.runCentralBrainTurn({
      text: payloadText,
      personaId: targetAgent,
      workspace,
      dryRun,
      requestId: entry.id,
      priority: "interactive"
    });
    routedAgent = targetAgent;
    missionId = outcome.missionId || null;
    recordAgentChatTurn({
      agentId: targetAgent,
      userText: payloadText,
      assistantText: String(outcome.answer || ""),
      language: entry.detectedLanguage,
      source: "voice",
      meta: { decisionOwner: "ULTRON", provider: outcome.provider, model: outcome.model }
    });
  } else if (targetAgent === "PRERONA") {
    outcome = await handlePreronaConversation({
      text: payloadText,
      source: "voice",
      missionRunner: missionRunner || runEcosystemMission,
      workspace,
      probes
    });
    routedAgent = outcome.escalatedTo || outcome.agent || "PRERONA";
    missionId = outcome.missionId || null;
  } else if (
    targetAgent === "ULTRON" &&
    (missionRunner || routingDecision.intent?.isMultiAgentMission || routingDecision.intent?.isTechnical || probes?.useLiveLlm === false)
  ) {
    const runner = missionRunner || runEcosystemMission;
    outcome = await runner({
      instruction: payloadText,
      workspace,
      probes
    });
    routedAgent = "ULTRON";
    missionId = outcome.missionId || null;
  } else if (typeof probes?.primaryTurnRunner === "function") {
    outcome = await probes.primaryTurnRunner({
      agentId: targetAgent,
      text: payloadText,
      workspace,
      source: "voice"
    });
  } else {
    let fastOutcome = null;
    if (!dryRun && !missionRunner) {
      try {
        const { resolveBuiltinFastCommand } = await import("../../Ultrons.Brain/orchestrator/fast-command-router.mjs");
        const { getNativeOsSnapshot } = await import("../desktop/native-client.mjs");
        const snap = /\b(?:window|tile|snap|focus|minimi[sz]e|maximi[sz]e)\b|উইন্ডো/iu.test(payloadText)
          ? await getNativeOsSnapshot().catch(() => null)
          : null;
        const spec = await resolveBuiltinFastCommand(payloadText, snap);
        if (spec?.steps?.length) {
          const { executeTool } = await import("../tools/tools.mjs");
          const stepResults = [];
          for (const st of spec.steps) {
            stepResults.push(await executeTool(st.tool, st.args || {}, { actorRole: `agent:${targetAgent}`, enforceModeGate: true }));
          }
          const okAll = stepResults.every(r => r && r.ok !== false && !r.blocked);
          const blocked = stepResults.find(r => r?.requiresOwnerApproval);
          fastOutcome = {
            ok: okAll,
            agent: targetAgent,
            provider: "tier1-fast-path",
            model: "deterministic",
            answer: blocked
              ? String(blocked.error || "Owner approval required.")
              : `${spec.name}: ${okAll ? "done" : String(stepResults.find(r => r?.error)?.error || "failed")}.`,
            stepResults
          };
        }
      } catch {
        fastOutcome = null;
      }
    }
    if (fastOutcome) {
      outcome = fastOutcome;
    } else {
      try {
        outcome = await runPrimaryAgentTurn({
          agentId: targetAgent,
          text: payloadText,
          workspace
        });
        outcome = { ok: true, agent: targetAgent, ...outcome };
      } catch (turnErr) {
        if (probes?.useLiveLlm === false || /No model configured|not reachable|not ready/i.test(String(turnErr?.message || ""))) {
          const identity = getAgentIdentity(targetAgent);
          const isBn = entry.detectedLanguage === "bn" || entry.detectedLanguage === "mixed (bn+en)";
          const fallbackMsg = isBn
            ? `${identity.displayName} সক্রিয় (${identity.title})। অফলাইন মোডে '${payloadText.slice(0, 80)}' রিকোয়েস্টটি গ্রহণ করা হয়েছে — কনফিগার্ড মডেল চালু হলে এটি সরাসরি রান করবে।`
            : `${identity.displayName} active (${identity.title}). Received '${payloadText.slice(0, 80)}' while no live brain model is connected.`;
          recordAgentChatTurn({ agentId: targetAgent, userText: payloadText, assistantText: fallbackMsg, language: entry.detectedLanguage, source: "voice" });
          outcome = { ok: true, agent: targetAgent, provider: "identity-offline", model: "none", answer: fallbackMsg };
        } else {
          throw turnErr;
        }
      }
    }
  }

  const vp = getAgentVoiceProfile(routedAgent);
  publishVoicePipelineEvent({ requestId: entry.id, stage: "completed", source: "voice", ok: Boolean(outcome?.ok !== false), detail: String(routedAgent) });

  let spoken = null;
  if (autoSpeak && outcome?.answer && !fs.existsSync(KILL_SWITCH_PATH)) {
    const { executeLinuxSystemAction } = await import("../system/linux-manager.mjs");
    const summaryText = sanitizeSpeechText(outcome.answer, 300);
    if (summaryText) {
      spoken = await executeLinuxSystemAction({
        action: "voice_speak",
        params: {
          text: summaryText,
          agentId: routedAgent,
          voiceProfile: vp.voiceProfile,
          voice: vp.preferredVoice,
          voiceType: vp.voiceType,
          rate: vp.rate,
          pitch: vp.pitch,
          language: entry.detectedLanguage,
          dryRun
        }
      }).catch(e => ({ ok: false, error: e.message }));
    }
  }
  return {
    ok: Boolean(outcome?.ok !== false),
    voiceEntry: entry,
    addressedAgent: entry.addressedAgent || null,
    routedAgent,
    agent: centralBrainMode ? targetAgent : routedAgent,
    decisionOwner: centralBrainMode ? "ULTRON" : routedAgent,
    activePersona: centralBrainMode ? targetAgent : routedAgent,
    activeAgent: routedAgent,
    voiceProfile: vp.voiceProfile,
    routingStage: routingDecision.stage,
    missionId,
    answer: outcome?.answer || "",
    spoken,
    outcome
  };
}

export function sanitizeSpeechText(text = "", maxLen = 300) {
  return String(text || "")
    .replace(/https?:\/\/\S+/gi, " a web link ")
    .replace(/[`*_#>\[\]|~]+/g, " ")
    .replace(/[-=]{2,}/g, " ")
    .replace(/[—–]+/g, ", ")
    .replace(/[\u2600-\u27BF\u{1F300}-\u{1FAFF}•·]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maxLen);
}

/**
 * Sentence-chunked streaming TTS queue: begins speaking the active agent's voice
 * as soon as the first complete sentence/clause is generated instead of blocking
 * for the entire completion, and stops cleanly on barge-in or abort().
 */
export function createChunkedSpeechStream({
  agentId = "ULTRON",
  language = "auto",
  dryRun = false,
  minChunkChars = 24,
  maxChunkChars = 220,
  speakFn = null
} = {}) {
  const vp = getAgentVoiceProfile(agentId);
  let buf = "";
  let aborted = false;
  let chain = Promise.resolve();
  const spokenChunks = [];

  const dispatchChunk = rawText => {
    const clean = sanitizeSpeechText(rawText, maxChunkChars);
    if (!clean || aborted || fs.existsSync(KILL_SWITCH_PATH)) return;
    chain = chain.then(async () => {
      if (aborted || fs.existsSync(KILL_SWITCH_PATH)) return;
      const runSpeak = speakFn || (async params => {
        const { executeLinuxSystemAction } = await import("../system/linux-manager.mjs");
        return executeLinuxSystemAction({ action: "voice_speak", params });
      });
      const res = await runSpeak({
        text: clean,
        agentId: String(agentId || "ULTRON").toUpperCase(),
        voiceProfile: vp.voiceProfile,
        voice: vp.preferredVoice,
        voiceType: vp.voiceType,
        rate: vp.rate,
        pitch: vp.pitch,
        language,
        dryRun
      }).catch(e => ({ ok: false, error: e.message }));
      spokenChunks.push({ text: clean, ...res });
    });
  };

  return {
    push(token) {
      if (aborted || typeof token !== "string" || !token) return;
      buf += token;
      while (buf.length >= minChunkChars) {
        const match = buf.slice(minChunkChars).match(/[।.!?](?:\s|$)|\n+/);
        if (match) {
          const cutIdx = minChunkChars + match.index + match[0].length;
          const chunk = buf.slice(0, cutIdx);
          buf = buf.slice(cutIdx);
          dispatchChunk(chunk);
        } else if (buf.length >= maxChunkChars) {
          const spaceIdx = buf.lastIndexOf(" ", maxChunkChars);
          const cutIdx = spaceIdx > minChunkChars ? spaceIdx : maxChunkChars;
          const chunk = buf.slice(0, cutIdx);
          buf = buf.slice(cutIdx);
          dispatchChunk(chunk);
        } else {
          break;
        }
      }
    },
    abort() {
      aborted = true;
      buf = "";
      triggerBargeIn({ source: "chunked_tts_abort", agentId });
    },
    async flush(fallbackFullText = "") {
      if (!aborted) {
        const tail = buf.trim() || (!spokenChunks.length ? String(fallbackFullText || "") : "");
        buf = "";
        if (tail) dispatchChunk(tail);
      }
      await chain;
      return {
        ok: spokenChunks.some(c => c.ok),
        aborted,
        chunkCount: spokenChunks.length,
        chunks: spokenChunks
      };
    },
    get queuedCount() { return spokenChunks.length; }
  };
}

export function getVoiceStatus() {
  return {
    ok: true,
    mode: state.mode,
    language: state.language,
    whisperModel: state.whisperModel,
    modelStatus: state.modelStatus,
    autoSend: state.autoSend,
    useHardwareDaemon: state.useHardwareDaemon,
    enableAuxiliaryStt: state.enableAuxiliaryStt,
    daemonRunning: state.daemonRunning,
    speakingNow: state.speakingNow,
    assistantSpeaking: state.assistantSpeaking,
    autoDucked: voiceAudioDucked,
    bargeInCount: state.bargeInCount,
    lastBargeInAt: state.lastBargeInAt,
    activeDevice: state.activeDevice,
    devices: state.devices,
    lastLevel: state.lastLevel,
    recentTranscripts: state.recentTranscripts.slice(0, 10),
    lastError: state.lastError,
    rawAudioStored: false,
    supportedLanguages: [
      { id: "auto", label: "Auto (বাংলা + English)" },
      { id: "bn-IN", label: "বাংলা (India)" },
      { id: "bn-BD", label: "বাংলা (Bangladesh)" },
      { id: "en-IN", label: "English (India)" },
      { id: "en-US", label: "English (US)" }
    ]
  };
}

export function subscribeVoiceStream(req, res) {
  res.writeHead(200, {
    "content-type": "text/event-stream; charset=utf-8",
    "cache-control": "no-cache, no-transform",
    connection: "keep-alive"
  });
  sseClients.add(res);
  res.write(`event: status\ndata: ${JSON.stringify(getVoiceStatus())}\n\n`);
  const heartbeat = setInterval(() => {
    try { res.write(": keepalive\n\n"); } catch { clearInterval(heartbeat); sseClients.delete(res); }
  }, 15000);
  req.on("close", () => {
    clearInterval(heartbeat);
    sseClients.delete(res);
  });
}

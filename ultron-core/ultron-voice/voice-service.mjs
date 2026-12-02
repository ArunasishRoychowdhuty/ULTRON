import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { APP_ROOT, DATA_ROOT, logEvent } from "../ultron-memory/store.mjs";
import { appendAuditEntry } from "../ultron-memory/memory-db.mjs";

const WORKER = path.join(APP_ROOT, "ultron-engines", "ultron-voice-engine", "win_mic_capture.py");
const PYTHON = process.env.ULTRON_PYTHON || path.join(APP_ROOT, ".venv", "Scripts", "python.exe");
const KILL_SWITCH_PATH = path.join(DATA_ROOT, "KILL_SWITCH");

export const VALID_VOICE_MODES = new Set(["off", "standby", "always_on", "muted"]);
export const VALID_VOICE_LANGUAGES = new Set(["auto", "bn-IN", "bn-BD", "en-IN", "en-US"]);

const WAKE_WORD_REGEX = /^(?:(?:hey|ok|okay|hi|hello|হ্যালো|হেলো|ওকে|এই|শুনছো|শোনো)\s+)?(?:ultron|altron|অল্ট্রন|আল্ট্রন|আলট্রন|আলট্রোন|ওল্ট্রন)(?:[,:.!?।\s]+|$)/iu;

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
  deviceIndex: null,
  activeDevice: null,
  devices: [],
  daemonRunning: false,
  speakingNow: false,
  lastLevel: { rms: 0, peak: 0, dbfs: -96, bands: new Array(24).fill(0) },
  recentTranscripts: [],
  lastError: ""
};

let daemonProc = null;
let daemonStdoutBuf = "";
let shutdownPromise = null;
const sseClients = new Set();

function assertKillSwitchInactive() {
  if (fs.existsSync(KILL_SWITCH_PATH)) {
    throw new Error("ULTRON emergency kill-switch is active; voice capture is blocked.");
  }
}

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
    if (process.platform !== "win32") {
      return resolve({ ok: false, error: "Windows built-in mic worker requires Windows.", devices: [] });
    }
    if (!fs.existsSync(PYTHON) || !fs.existsSync(WORKER)) {
      return resolve({ ok: false, error: "Voice Python worker or .venv not found.", devices: [] });
    }
    const child = spawn(PYTHON, [WORKER, ...args], {
      cwd: APP_ROOT,
      windowsHide: true,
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
      detectedLanguage: "unknown",
      switchLanguageTo: null
    };
  }

  // Clean common spacing before punctuation & normalize ULTRON name variants
  clean = clean
    .replace(/\s+([,?!।.])/g, "$1")
    .replace(/\b(?:altron|ultron|alltron)\b/gi, "ULTRON")
    .replace(/(?:অল্ট্রন|আল্ট্রন|আলট্রন|আলট্রোন|ওল্ট্রন)/gu, "ULTRON");

  // Clean minor Bengali ASR compound word splits for ULTRON desktop commands
  clean = clean
    .replace(/নোট\s+প্যাড/gu, "নোটপ্যাড")
    .replace(/ক্যালকু\s+লেটর/gu, "ক্যালকুলেটর")
    .replace(/এক্স\s+প্লোরার/gu, "এক্সপ্লোরার").replace(/ফটো\s+শপ/gu, "ফটোশপ").replace(/(?:ইন\s+স্টল|ইন্?স\s+টল|ইনস্টাল)/gu, "ইনস্টল")
    .replace(/([a-zA-Z0-9\u0980-\u09FF])([?!।])$/u, "$1$2");

  // Capitalize leading English character for cleaner UI display
  if (/^[a-z]/.test(clean)) {
    clean = clean[0].toUpperCase() + clean.slice(1);
  }

  const wakeWordDetected = WAKE_WORD_REGEX.test(clean);
  const commandText = wakeWordDetected ? clean.replace(WAKE_WORD_REGEX, "").trim() : clean;
  const wakeOnly = wakeWordDetected && !commandText;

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
    detectedLanguage: detectedLanguage === "unknown" ? languageHint : detectedLanguage,
    switchLanguageTo
  };
}

export async function listWindowsMicrophones({ refresh = false } = {}) {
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

export async function probeWindowsMicrophone({ durationSec = 0.45, deviceIndex = null } = {}) {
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

export async function listenOnceWindowsMicrophone({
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
  const res = await runWorkerJson(args, (sec + 35) * 1000);
  if (res?.device) state.activeDevice = res.device;
  if (res?.ok && res?.text) {
    await recordVoiceTranscript({
      text: res.text,
      language: res.language || language,
      source: res.backend || "winmm-hardware",
      confidence: Number(res.confidence) || 0.85,
      mode: "push_to_talk"
    }).catch(() => {});
  }
  return res;
}

function ensureHardwareDaemonStarted() {
  if (daemonProc && !daemonProc.killed) return;
  if (process.platform !== "win32" || !fs.existsSync(PYTHON) || !fs.existsSync(WORKER)) {
    throw new Error("Windows hardware mic daemon requires Windows and .venv Python.");
  }
  daemonStdoutBuf = "";
  daemonProc = spawn(PYTHON, [WORKER, "--daemon"], {
    cwd: APP_ROOT,
    windowsHide: true,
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
      if (msg.event === "level") {
        state.lastLevel = {
          rms: msg.rms || 0,
          peak: msg.peak || 0,
          dbfs: msg.dbfs ?? -96,
          bands: Array.isArray(msg.bands) ? msg.bands : new Array(24).fill(0)
        };
        state.speakingNow = Boolean(msg.speaking);
        broadcastVoiceEvent("level", { ...state.lastLevel, speaking: state.speakingNow, device: msg.device });
      } else if (msg.event === "utterance") {
        if (msg.ok && msg.text) {
          recordVoiceTranscript({
            text: msg.text,
            language: msg.language || state.language,
            source: msg.backend || "winmm-hardware",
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

export async function setVoiceControl({ mode, language, whisperModel, autoSend, deviceIndex, useHardwareDaemon } = {}) {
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

  await listWindowsMicrophones({ refresh: false });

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

export function getVoiceStatus() {
  return {
    ok: true,
    mode: state.mode,
    language: state.language,
    whisperModel: state.whisperModel,
    modelStatus: state.modelStatus,
    autoSend: state.autoSend,
    useHardwareDaemon: state.useHardwareDaemon,
    daemonRunning: state.daemonRunning,
    speakingNow: state.speakingNow,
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

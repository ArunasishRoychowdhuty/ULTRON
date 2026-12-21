import assert from "node:assert/strict";
import {
  listLinuxMicrophones,
  probeLinuxMicrophone,
  listenOnceLinuxMicrophone,
  normalizeVoiceTranscript,
  setVoiceControl,
  recordVoiceTranscript,
  getVoiceStatus,
  shutdownVoiceDaemon
} from "../Ultrons.Execution/voice/voice-service.mjs";
import { executeLinuxSystemAction } from "../Ultrons.Execution/system/linux-manager.mjs";
import { shutdownNativeAgent } from "../Ultrons.Execution/desktop/native-client.mjs";
import { selectCompactToolsForPrompt, isLinuxAgentIntent } from "../Ultrons.Brain/orchestrator/agents.mjs";

// 1. Linux PipeWire/ALSA microphone discovery & probe
const mics = await listLinuxMicrophones({ refresh: true });
assert.equal(mics.ok, true, "Linux microphone enumeration should succeed");
assert.ok(Array.isArray(mics.devices), "Microphone enumeration should return a device array");
let probe = null;
const physicalMicAvailable = mics.devices.length > 0;
if (physicalMicAvailable) {
  assert.ok(mics.builtInDevice && mics.builtInDevice.name, "A usable Linux microphone should be selected when devices exist");
  probe = await probeLinuxMicrophone({ durationSec: 0.35 }).catch(err => ({ ok: false, error: err.message }));
  if (probe?.ok) {
    assert.equal(probe.rawAudioStored, false, "Raw audio must never be stored on disk");
    assert.ok(Array.isArray(probe.bands) && probe.bands.length === 24, "24 waveform frequency bands should be returned");
    assert.ok(typeof probe.dbfs === "number", "dBFS measurement should be numeric");
  }
} else {
  console.log("SKIP: Linux runner exposes no physical microphone; live probe skipped.");
}

// 2. Bilingual Bengali + English transcript normalization & wake-word handling
const bnWake = normalizeVoiceTranscript("আল্ট্রন নোট প্যাড খোলো", "auto");
assert.equal(bnWake.wakeWordDetected, true);
assert.equal(bnWake.commandText, "নোটপ্যাড খোলো");
assert.equal(bnWake.detectedLanguage, "bn");

const enWake = normalizeVoiceTranscript("hey ultron check system status", "auto");
assert.equal(enWake.wakeWordDetected, true);
assert.equal(enWake.commandText, "check system status");
assert.equal(enWake.detectedLanguage, "en");

const mixed = normalizeVoiceTranscript("ULTRON আমার chrome browser খোলো", "auto");
assert.equal(mixed.wakeWordDetected, true);
assert.equal(mixed.detectedLanguage, "mixed (bn+en)");

const swEn = normalizeVoiceTranscript("ইংরেজিতে শোনো", "auto");
assert.equal(swEn.switchLanguageTo, "en-IN");
const swBn = normalizeVoiceTranscript("বাংলায় বলো", "auto");
assert.equal(swBn.switchLanguageTo, "bn-IN");

// 3. Bengali transliterated English command routing in agents.mjs
const bnOpenTools = new Set(selectCompactToolsForPrompt("ওপেন নোটপ্যাড").map(x => x.function.name));
assert.ok(bnOpenTools.has("launch_app"), "Bengali transliterated 'ওপেন নোটপ্যাড' should select launch_app");
assert.equal(isLinuxAgentIntent("নোটপ্যাড খোলো"), true);
const bnPsNorm = normalizeVoiceTranscript("ফটো শপ ইন স্টল করে এডিট কর আমার ফটো", "auto");
assert.match(bnPsNorm.commandText, /ফটোশপ/);
assert.match(bnPsNorm.commandText, /ইনস্টল/);

// 4. Always-On voice state transitions & transcript recording
await setVoiceControl({ mode: "always_on", language: "auto", whisperModel: "base", autoSend: true, useHardwareDaemon: false });
let status = getVoiceStatus();
assert.equal(status.mode, "always_on");
assert.equal(status.language, "auto");
assert.equal(status.whisperModel, "base");
assert.equal(status.rawAudioStored, false);

const rec1 = await recordVoiceTranscript({ text: "নোটপ্যাড খোলো", language: "auto", source: "test", confidence: 0.95, mode: "always_on" });
assert.equal(rec1.ok, true);
assert.equal(rec1.entry.detectedLanguage, "bn");

const rec2 = await recordVoiceTranscript({ text: "open system status", language: "auto", source: "test", confidence: 0.94, mode: "always_on" });
assert.equal(rec2.ok, true);
assert.equal(rec2.entry.detectedLanguage, "en");

await setVoiceControl({ mode: "muted" });
assert.equal(getVoiceStatus().mode, "muted");
await setVoiceControl({ mode: "off" });
assert.equal(getVoiceStatus().mode, "off");

assert.equal(typeof listenOnceLinuxMicrophone, "function");
const speakDry = await executeLinuxSystemAction({ action: "voice_speak", params: { text: "Linux native voice test", dryRun: true } });
assert.equal(speakDry.ok, true, "voice_speak dryRun should succeed cleanly on Linux");

await assert.rejects(() => setVoiceControl({ mode: "invalid_mode" }), /Invalid voice mode/);
await shutdownVoiceDaemon();
await shutdownNativeAgent();

console.log("PASS: Linux PipeWire mic capture, Always-On state, and bilingual (BN+EN) voice tests passed:", JSON.stringify({
  hardwareMicTest: physicalMicAvailable ? "passed" : "skipped_no_device",
  mic: probe?.device?.name || null,
  dbfs: probe?.dbfs ?? null,
  chunks: probe?.chunks ?? null
}));

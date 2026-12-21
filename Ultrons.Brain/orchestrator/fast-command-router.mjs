import { createHash } from "node:crypto";
import { compileSkillMacro } from "../../Ultrons.Agents/skill-macros/macro-compiler.mjs";
import { matchSkillMacro } from "../../Ultrons.Agents/skill-macros/macro-compiler.mjs";

const SAFE_APPS = new Set(["editor", "calculator", "files", "firefox", "edge", "chrome", "gimp", "vscode"]);
const OPEN_VERB = /(?:\bopen\b|\blaunch\b|\bstart\b|\bkholo\b|\bkhulo\b|খোলো|খুলে দাও|চালু করো?)/iu;

function normalized(text) {
  return String(text || "").normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim();
}

function findSafeApp(q) {
  const aliases = [
    ["editor", /\b(?:text\s+)?editor\b|\bgedit\b|\bkate\b|এডিটর/iu],
    ["calculator", /\bcalculator\b|\bcalc\b|ক্যালকুলেটর/iu],
    ["files", /\bfiles\b|\bnautilus\b|\bdolphin\b|ফাইল\s*ম্যানেজার/iu],
    ["firefox", /\bfirefox\b|ফায়ারফক্স|ফায়ারফক্স/iu],
    ["edge", /\bmicrosoft\s+edge\b|\bedge\b|এজ\s*ব্রাউজার/iu],
    ["chrome", /\bgoogle\s+chrome\b|\bchrome\b|\bchromium\b/iu],
    ["gimp", /\bgimp\b|জিম্প/iu],
    ["vscode", /\bvs\s*code\b|\bvisual\s+studio\s+code\b/iu]
  ];
  for (const [name, re] of aliases) if (re.test(q)) return name;
  return "";
}

function makeSpec(prompt, name, description, steps) {
  const hash = createHash("sha256").update(normalized(prompt) + JSON.stringify(steps)).digest("hex").slice(0, 16);
  return {
    id: "builtin-" + hash,
    name: "ULTRON Fast: " + name,
    description,
    triggers: [String(prompt).trim().slice(0, 180)],
    steps,
    source: "builtin-fast-path"
  };
}

/**
 * Resolve only deterministic, unambiguous desktop commands. Unknown or
 * compound requests return null and continue through the normal model path.
 */
export async function resolveBuiltinFastCommand(prompt, osSnapshot = null) {
  const raw = String(prompt || "").trim();
  const q = normalized(raw);
  if (!q || q.length > 180) return null;

  if (/(?:\b(?:pc|computer|system)\s+(?:status|health|specs?)\b|পিসির?\s+(?:অবস্থা|স্ট্যাটাস)|কম্পিউটারের?\s+(?:অবস্থা|স্ট্যাটাস))/iu.test(q)) {
    return makeSpec(raw, "PC status", "Read PC health and power using native-backed telemetry.", [
      { tool: "get_pc_status", args: {} },
      { tool: "linux_power_status", args: {} }
    ]);
  }

  const app = findSafeApp(q);
  if (app && OPEN_VERB.test(q) && !/(?:install|uninstall|remove|delete|setup|download|ইনস্টল|আনইনস্টল|ডাউনলোড)/iu.test(q)) {
    return makeSpec(raw, "Open " + app, "Launch a safe, explicitly allowlisted installed application.", [
      { tool: "launch_app", args: { app } }
    ]);
  }

  if (/(?:\b(?:mute|silence)\b|সাউন্ড\s*মিউট|শব্দ\s*বন্ধ|মিউট\s*কর)/iu.test(q)) {
    const appAudioMatch = q.match(/\b(?:chrome|google-chrome|firefox|vlc|spotify|edge|brave|music)\b/iu);
    if (appAudioMatch) {
      const appTarget = appAudioMatch[0].toLowerCase().replace("google-chrome", "chrome");
      return makeSpec(raw, `Mute ${appTarget}`, `Mute ${appTarget} audio stream directly via PipeWire.`, [
        { tool: "linux_audio_apps", args: { action: "mute", app: appTarget } }
      ]);
    }
    return makeSpec(raw, "Mute audio", "Mute the default audio endpoint through the Linux PipeWire audio channel.", [
      { tool: "linux_system_action", args: { action: "audio_volume", params: { key: "mute" } } }
    ]);
  }
  const appVolMatch = q.match(/\b(chrome|firefox|vlc|spotify|edge|brave)\b.*?(?:volume|sound|audio|ভলিউম|সাউন্ড|শব্দ).*?(?:(\d{1,3})\s*%?|down|lower|reduce|komao|কমাও|কমান|up|raise|increase|barao|বাড়াও|বাড়াও|mute|unmute|মিউট|আনমিউট)/iu)
    || q.match(/(?:lower|reduce|mute|unmute|set|adjust|কমাও|বাড়াও|মিউট).*?\b(chrome|firefox|vlc|spotify|edge|brave)\b.*?(?:(\d{1,3})\s*%?)?/iu);
  if (appVolMatch && !OPEN_VERB.test(q)) {
    const appTarget = String(appVolMatch[1] || "").toLowerCase();
    const numStr = appVolMatch[2];
    if (appTarget) {
      if (/\bunmute\b|আনমিউট/iu.test(q)) {
        return makeSpec(raw, `Unmute ${appTarget}`, `Unmute ${appTarget} audio stream directly via PipeWire.`, [
          { tool: "linux_audio_apps", args: { action: "unmute", app: appTarget } }
        ]);
      }
      if (numStr && Number.isFinite(Number(numStr))) {
        const lvl = Math.max(0, Math.min(150, Number(numStr)));
        return makeSpec(raw, `Set ${appTarget} volume to ${lvl}%`, `Set ${appTarget} audio stream volume via PipeWire.`, [
          { tool: "linux_audio_apps", args: { action: "set", app: appTarget, level: lvl } }
        ]);
      }
      if (/(?:down|lower|reduce|komao|কমাও|কমান)/iu.test(q)) {
        return makeSpec(raw, `Lower ${appTarget} volume`, `Lower ${appTarget} audio stream volume via PipeWire.`, [
          { tool: "linux_audio_apps", args: { action: "volume_down", app: appTarget, level: 20 } }
        ]);
      }
      if (/(?:up|raise|increase|barao|বাড়াও|বাড়াও)/iu.test(q)) {
        return makeSpec(raw, `Raise ${appTarget} volume`, `Raise ${appTarget} audio stream volume via PipeWire.`, [
          { tool: "linux_audio_apps", args: { action: "volume_up", app: appTarget, level: 20 } }
        ]);
      }
    }
  }
  if (/(?:\b(?:volume|sound|audio)\s*(?:down|lower|reduce)\b|\bturn\s+down\b|sound\s+komao|volume\s+komao|সাউন্ড\s*কমানো?|শব্দ\s*কমানো?|ভলিউম\s*কমানো?|আওয়াজ\s*কমানো?)/iu.test(q)) {
    return makeSpec(raw, "Volume down", "Lower system volume through the Linux PipeWire audio channel.", [
      { tool: "linux_system_action", args: { action: "audio_volume", params: { key: "volume_down" } } }
    ]);
  }
  if (/(?:\b(?:volume|sound|audio)\s*(?:up|higher|increase|raise)\b|\bturn\s+up\b|sound\s+barao|volume\s+barao|সাউন্ড\s*বাড়ানো?|শব্দ\s*বাড়ানো?|ভলিউম\s*বাড়ানো?|আওয়াজ\s*বাড়ানো?)/iu.test(q)) {
    return makeSpec(raw, "Volume up", "Raise system volume through the Linux PipeWire audio channel.", [
      { tool: "linux_system_action", args: { action: "audio_volume", params: { key: "volume_up" } } }
    ]);
  }

  // Tier 1 MPRIS D-Bus fast media controls (0-15ms, zero CLI spawning)
  if (/(?:\b(?:pause|stop)\s+(?:music|song|media|video|playback|youtube|spotify|vlc)\b|\b(?:pause|resume|play)\s+(?:the\s+)?(?:song|music|track|video)\b|\bplay[\s-]*pause\b|গান\s*(?:পজ|থামাও|বন্ধ|চালাও|প্লে)|মিউজিক\s*(?:পজ|থামাও|চালাও))/iu.test(q)) {
    const mAction = /pause|থামাও|পজ/iu.test(q) ? "pause" : (/stop|বন্ধ/iu.test(q) ? "stop" : (/resume|play|চালাও|প্লে/iu.test(q) && !/play[\s-]*pause/i.test(q) ? "play" : "play_pause"));
    return makeSpec(raw, "MPRIS " + mAction, "Control media playback directly over MPRIS2 D-Bus.", [
      { tool: "linux_mpris", args: { action: mAction } }
    ]);
  }
  if (/(?:\b(?:next|skip)\s+(?:song|track|music|video)\b|পরের\s*গান)/iu.test(q)) {
    return makeSpec(raw, "MPRIS next track", "Skip to next track directly over MPRIS2 D-Bus.", [
      { tool: "linux_mpris", args: { action: "next" } }
    ]);
  }
  if (/(?:\b(?:previous|prev)\s+(?:song|track|music|video)\b|আগের\s*গান)/iu.test(q)) {
    return makeSpec(raw, "MPRIS previous track", "Go to previous track directly over MPRIS2 D-Bus.", [
      { tool: "linux_mpris", args: { action: "previous" } }
    ]);
  }
  if (/(?:\b(?:what\s+song|current\s+song|now\s+playing|song\s+info|track\s+info)\b|কোন\s*গান\s*চলছে|কী\s*গান\s*বাজছে)/iu.test(q)) {
    return makeSpec(raw, "MPRIS song info", "Read active track metadata directly over MPRIS2 D-Bus.", [
      { tool: "linux_mpris", args: { action: "song_info" } }
    ]);
  }

  // Tier 1 D-Bus Screen Brightness
  const brightSetMatch = q.match(/(?:brightness|ব্রাইটনেস|আলো).*?(\d{1,3})\s*%?/iu);
  if (brightSetMatch) {
    const pct = Math.max(5, Math.min(100, Number(brightSetMatch[1])));
    return makeSpec(raw, `Set brightness ${pct}%`, "Adjust display brightness directly over GNOME D-Bus.", [
      { tool: "linux_dbus_native", args: { action: "brightness_set", percent: pct } }
    ]);
  }
  if (/(?:\b(?:get|check|what\s+is)\s+brightness\b|ব্রাইটনেস\s*কত)/iu.test(q)) {
    return makeSpec(raw, "Get brightness", "Read display brightness directly over GNOME D-Bus.", [
      { tool: "linux_dbus_native", args: { action: "brightness_get" } }
    ]);
  }

  // Tier 1 GNOME Shell Compositor tiling & workspace switching (<2ms)
  const tileMatch = q.match(/(?:\b(?:tile|snap)\s+(?:window\s+|this\s+window\s+)?(?:to\s+(?:the\s+)?)?(left|right|top-left|top-right|bottom-left|bottom-right|top|bottom|center)\b|(?:বাম|ডান)\s*(?:দিকে|পাশে)\s*(?:টাইল|স্ন্যাপ))/iu);
  if (tileMatch) {
    const rawSide = (tileMatch[1] || "").toLowerCase();
    const mode = rawSide || (/বাম/.test(q) ? "left" : "right");
    return makeSpec(raw, `Tile window ${mode}`, "Snap/tile active window directly via org.ultron.Compositor.", [
      { tool: "linux_compositor", args: { action: "tile", mode, purpose: "Split-screen tile the active window" } }
    ]);
  }
  const wsMatch = q.match(/(?:\bswitch\s+(?:to\s+)?workspace\s+(\d+)\b|ওয়ার্কস্পেস\s*(\d+)|ওয়ার্কস্পেস\s*(\d+))/iu);
  if (wsMatch) {
    const idx = Math.max(0, Number(wsMatch[1] || wsMatch[2] || wsMatch[3] || 1) - 1);
    return makeSpec(raw, `Switch workspace ${idx + 1}`, "Switch Wayland workspace via org.ultron.Compositor.", [
      { tool: "linux_compositor", args: { action: "switch_workspace", index: idx, purpose: "Switch active Wayland workspace" } }
    ]);
  }

  // Tier 1 kernel inotify recent file/download check
  if (/(?:\b(?:recent\s+downloads|inotify\s+(?:events|status)|new\s+downloads)\b|নতুন\s*(?:কী|কি)\s*ডাউনলোড)/iu.test(q)) {
    return makeSpec(raw, "Recent downloads (inotify)", "Read zero-polling kernel inotify download events.", [
      { tool: "linux_inotify", args: { action: "events", scope: "downloads", limit: 15 } }
    ]);
  }

  if (/(?:\bminimi[sz]e\b.*\b(?:active|current|this)\s+window\b|\bminimi[sz]e\s+window\b|এই\s*উইন্ডো\s*মিনিমাইজ|সক্রিয়\s*উইন্ডো\s*মিনিমাইজ)/iu.test(q)) {
    const active = osSnapshot?.windows?.find(w => w.foreground === true && Number(w.hwnd) > 0);
    if (!active) return null;
    return makeSpec(raw, "Minimize active window", "Minimize the exact foreground window from the fresh native context snapshot.", [
      { tool: "linux_manage_window", args: { action: "minimize", hwnd: Number(active.hwnd), purpose: "Minimize the current foreground application window" } }
    ]);
  }

  if (/(?:\bmaximize\b.*\b(?:active|current|this)\s+window\b|\bmaximize\s+window\b|এই\s*উইন্ডো\s*ম্যাক্সিমাইজ)/iu.test(q)) {
    const active = osSnapshot?.windows?.find(w => w.foreground === true && Number(w.hwnd) > 0);
    if (!active) return null;
    return makeSpec(raw, "Maximize active window", "Maximize the exact foreground window from the fresh native context snapshot.", [
      { tool: "linux_manage_window", args: { action: "maximize", hwnd: Number(active.hwnd), purpose: "Maximize the current foreground application window" } }
    ]);
  }

  const focusMatch = q.match(/(?:\bfocus\s+(?:the\s+)?|switch\s+to\s+)([^.!?]{2,70})$/iu);
  if (focusMatch) {
    const needle = focusMatch[1].trim();
    const rows = Array.isArray(osSnapshot?.windows) ? osSnapshot.windows : [];
    const found = rows.find(w => Number(w.hwnd) > 0 &&
      (String(w.title || "").toLowerCase().includes(needle) ||
       String(w.processPath || "").toLowerCase().includes(needle)));
    if (found) {
      return makeSpec(raw, "Focus window", "Focus an exact window matched from the fresh native context snapshot.", [
        { tool: "linux_focus", args: { hwnd: Number(found.hwnd), purpose: "Focus the user-requested window from the current desktop snapshot" } }
      ]);
    }
  }

  const matchedMacro = await matchSkillMacro(raw).catch(() => null);
  return matchedMacro || null;
}

export async function runBuiltinFastCommand(prompt, osSnapshot, executor) {
  if (typeof executor !== "function") throw new TypeError("A macro executor is required.");
  const spec = await resolveBuiltinFastCommand(prompt, osSnapshot);
  if (!spec) return null;
  const existing = await matchSkillMacro(spec.triggers[0]).catch(() => null);
  const compiled = existing || await compileSkillMacro(spec);
  return await executor(compiled.id);
}

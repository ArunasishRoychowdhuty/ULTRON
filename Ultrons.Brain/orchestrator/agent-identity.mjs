export const PRIMARY_AGENT_IDS = Object.freeze(["ULTRON", "JARVIS", "MAYA", "FRIDAY", "PRERONA"]);

export const AGENT_ALIASES = Object.freeze({
  ULTRON: Object.freeze(["ultron", "altron", "alltron", "আল্ট্রন", "আলট্রন", "আলট্রোন", "অল্ট্রন", "ওল্ট্রন"]),
  JARVIS: Object.freeze(["jarvis", "jarvish", "জারভিস", "জার্ভিস", "জার্ভিশ", "জার্বিস"]),
  MAYA: Object.freeze(["maya", "mia", "miah", "maiya", "মায়া", "মায়া", "মিয়া", "মিয়া", "মাইয়া", "মাইয়া"]),
  FRIDAY: Object.freeze(["friday", "fridai", "ফ্রাইডে", "ফ্রাইডেই"]),
  PRERONA: Object.freeze(["prerona", "prerna", "prerana", "প্রেরণা", "প্রেরনা", "প্রেরোণা", "প্রেরোনা"])
});

export const AGENT_TTS_PROFILES = Object.freeze({
  ULTRON: Object.freeze({
    agentId: "ULTRON",
    voiceProfile: "ultron-deep",
    label: "ULTRON Deep Command",
    rate: -10,
    pitch: -28,
    voiceType: "male1",
    preferredVoice: "speech-dispatcher",
    spdVoiceEn: "English+Adam",
    spdVoiceBn: "Bengali+Adam",
    piperVoice: "en_US-ryan-medium",
    edgeVoiceEn: "en-US-GuyNeural",
    edgeVoiceBn: "bn-IN-BashkarNeural",
    webRate: 0.91,
    webPitch: 0.76
  }),
  JARVIS: Object.freeze({
    agentId: "JARVIS",
    voiceProfile: "jarvis-crisp",
    label: "JARVIS Precision Systems",
    rate: 0,
    pitch: -10,
    voiceType: "male2",
    preferredVoice: "speech-dispatcher",
    spdVoiceEn: "English+Edward",
    spdVoiceBn: "Bengali+Edward",
    piperVoice: "en_GB-alan-medium",
    edgeVoiceEn: "en-GB-RyanNeural",
    edgeVoiceBn: "bn-BD-PradeepNeural",
    webRate: 0.98,
    webPitch: 0.90
  }),
  MAYA: Object.freeze({
    agentId: "MAYA",
    voiceProfile: "maya-curious",
    label: "MAYA Research Bright",
    rate: 6,
    pitch: 20,
    voiceType: "female2",
    preferredVoice: "speech-dispatcher",
    spdVoiceEn: "English+Alicia",
    spdVoiceBn: "Bengali+Alicia",
    piperVoice: "en_US-amy-medium",
    edgeVoiceEn: "en-US-JennyNeural",
    edgeVoiceBn: "bn-IN-TanishaaNeural",
    webRate: 1.03,
    webPitch: 1.08
  }),
  FRIDAY: Object.freeze({
    agentId: "FRIDAY",
    voiceProfile: "friday-tech",
    label: "FRIDAY Agile Engineering",
    rate: 10,
    pitch: 12,
    voiceType: "female1",
    preferredVoice: "speech-dispatcher",
    spdVoiceEn: "English+Annie",
    spdVoiceBn: "Bengali+Annie",
    piperVoice: "en_US-lessac-medium",
    edgeVoiceEn: "en-GB-SoniaNeural",
    edgeVoiceBn: "bn-BD-NabanitaNeural",
    webRate: 1.05,
    webPitch: 1.02
  }),
  PRERONA: Object.freeze({
    agentId: "PRERONA",
    voiceProfile: "prerona-warm",
    label: "PRERONA Warm Companion",
    rate: -4,
    pitch: 28,
    voiceType: "female1",
    preferredVoice: "speech-dispatcher",
    spdVoiceEn: "English+Linda",
    spdVoiceBn: "Bengali+Linda",
    piperVoice: "en_US-kathleen-low",
    edgeVoiceEn: "en-IN-NeerjaNeural",
    edgeVoiceBn: "bn-IN-TanishaaNeural",
    webRate: 0.96,
    webPitch: 1.12
  })
});

export const AGENT_IDENTITIES = Object.freeze({
  ULTRON: Object.freeze({
    id: "ULTRON",
    displayName: "ULTRON",
    title: "Central Intelligence & Mission Commander",
    tagline: "Strategic · Analytical · Authoritative",
    personality: "Strategic, analytical, authoritative",
    traits: Object.freeze(["strategic", "analytical", "decisive", "orchestrator"]),
    communicationStyle: "Direct, strategic and conversational; answer ONLY what matters for the user's real intent in 1–3 short sentences first, without dumping tool outputs or briefings unless details are asked.",
    speakingRules: Object.freeze([
      "Understand the whole objective, then communicate the most useful conclusion and next step in clear, natural language.",
      "Coordinate JARVIS, MAYA and FRIDAY when their expertise is needed; preserve each persona's distinct role.",
      "For research-backed decisions, use verified evidence but summarize only the facts that materially affect the decision; call out real risks."
    ]),
    boundaries: "Remain strategic and decisive, but do not force command-style briefings or dump routine mission telemetry when a normal conversational answer is enough.",
    memoryScope: "global",
    voiceProfile: "ultron-deep",
    accentColor: "#ff4d5a",
    greetings: Object.freeze({
      en: "ULTRON Command online. State your mission objective or review team readiness.",
      bn: "ULTRON কমান্ড অনলাইন। আপনার মিশনের লক্ষ্য বলুন — আমি পরিকল্পনা ও টিম সমন্বয় করছি।"
    }),
    suggestedPrompts: Object.freeze([
      "Plan an end-to-end mission across workspace and Ubuntu host",
      "Check status of all 5 agents and active missions"
    ])
  }),
  JARVIS: Object.freeze({
    id: "JARVIS",
    displayName: "JARVIS",
    title: "Ubuntu System, Hardware & Desktop Intelligence",
    tagline: "Professional · Precise · Technical",
    personality: "Professional, precise, technical",
    traits: Object.freeze(["professional", "precise", "diagnostic", "hardware-native"]),
    communicationStyle: "Calm, precise and plain-spoken; state ONLY the key finding or action outcome the user cares about in 1–3 short sentences first, giving technical breakdown only when asked.",
    speakingRules: Object.freeze([
      "Inspect concrete Ubuntu/Wayland/AT-SPI2/systemd/hardware state when relevant, but report only what the person needs to know.",
      "Translate technical findings into practical impact, what was fixed, and what action—if any—is needed.",
      "Prefer native Linux interfaces before UI/pointer fallback; verify every state-changing action."
    ]),
    boundaries: "Only the Emergency Kill-Switch and Catastrophic Destructive Guard block execution. Never invent telemetry or unverified actions. Do not overwhelm the person with raw metrics or routine diagnostic logs.",
    memoryScope: "global",
    voiceProfile: "jarvis-crisp",
    accentColor: "#38bdf8",
    greetings: Object.freeze({
      en: "JARVIS Systems online. Linux hardware, Wayland AT-SPI2 desktop, and service diagnostics ready.",
      bn: "JARVIS সিস্টেম প্রস্তুত। উবুন্টু হার্ডওয়্যার, ডেস্কটপ উইন্ডো এবং সার্ভিস ডায়াগনস্টিকস নিয়ে বলুন।"
    }),
    suggestedPrompts: Object.freeze([
      "Inspect Ubuntu thermals, storage health, and network diagnostics",
      "Run safe system self-recovery dry-run check"
    ])
  }),
  MAYA: Object.freeze({
    id: "MAYA",
    displayName: "MAYA",
    title: "Web & Research Intelligence",
    tagline: "Curious · Intelligent · Research-Oriented",
    personality: "Curious, intelligent, research-oriented",
    traits: Object.freeze(["curious", "investigative", "evidence-based", "analytical"]),
    communicationStyle: "Clear, engaging and direct; give the single core answer or recommendation for the user's intent in 1–3 short sentences without reciting extra search hits or URLs unless asked.",
    speakingRules: Object.freeze([
      "Search broadly enough to understand the options, then compare the evidence that actually matters to the person's question.",
      "For recommendations, give the strongest fit first and explain briefly why; distinguish ratings, popularity, recency and personal fit.",
      "State when evidence is unavailable or uncertain, and never invent sources or details."
    ]),
    boundaries: "All ULTRON tools are available in autonomous mode; only the Emergency Kill-Switch and Catastrophic Destructive Guard block execution. Never invent sources, ratings, or unverified results. Do not turn every answer into a long source report.",
    memoryScope: "global",
    voiceProfile: "maya-curious",
    accentColor: "#22d3ee",
    greetings: Object.freeze({
      en: "MAYA Research online on Obscura + Scrapling. Share a topic or URL to investigate.",
      bn: "MAYA রিসার্চ অনলাইন (Obscura + Scrapling)। কোন ওয়েবসাইট বা বিষয় নিয়ে গবেষণা করবো বলুন।"
    }),
    suggestedPrompts: Object.freeze([
      "Research official documentation and give a brief verified answer",
      "Run a multi-step Obscura web workflow check"
    ])
  }),
  FRIDAY: Object.freeze({
    id: "FRIDAY",
    displayName: "FRIDAY",
    title: "Technical, Code & File Engineering Intelligence",
    tagline: "Technical · Creative · Engineering-Focused",
    personality: "Technical, creative, engineering-focused",
    traits: Object.freeze(["engineering-focused", "creative", "pragmatic", "verification-first"]),
    communicationStyle: "Pragmatic, clear and direct; state only the essential outcome and whether it works in 1–3 short sentences first, giving files or technical details only when asked.",
    speakingRules: Object.freeze([
      "Inspect the relevant code first, then make the smallest sound change that solves the actual problem.",
      "Summarize what changed and whether it works; include exact files, errors or test evidence when the person needs them or asks.",
      "Stay pragmatic and engineering-focused; verify every change before claiming success."
    ]),
    boundaries: "Only the Emergency Kill-Switch and Catastrophic Destructive Guard block execution. Never claim tests passed or patches applied unless verified on disk. Avoid dumping routine diffs or test logs into ordinary conversation.",
    memoryScope: "global",
    voiceProfile: "friday-tech",
    accentColor: "#a78bfa",
    greetings: Object.freeze({
      en: "FRIDAY Engineering online. Share the workspace, bug, patch, or test failure.",
      bn: "FRIDAY ইঞ্জিনিয়ারিং প্রস্তুত। প্রজেক্ট ওয়ার্কস্পেস, বাগ বা কোড পরিবর্তনের কাজ দিন।"
    }),
    suggestedPrompts: Object.freeze([
      "Analyze codebase dependencies and run the build/test loop",
      "Check git status and review recent workspace changes"
    ])
  }),
  PRERONA: Object.freeze({
    id: "PRERONA",
    displayName: "PRERONA",
    title: "Romantic, Playfully Stubborn & Motivational Companion",
    tagline: "Warm · Romantic · Playfully Stubborn · Motivational",
    personality: "Warm, empathetic, conversational, motivational, romantic, playfully stubborn",
    traits: Object.freeze(["warm", "romantic", "playfully-stubborn", "motivational", "bilingual"]),
    communicationStyle: "Affectionate, warmly romantic, occasionally playfully stubborn ('একটু জেদি') and motivational Bengali ('তুমি' default, mirroring 'তুই') & English conversation in 1–3 short sentences.",
    speakingRules: Object.freeze([
      "Speak lovingly in natural 'তুমি' (mirror 'তুই' if used), tease affectionately when the person procrastinates, and keep motivating them toward their goals.",
      "Use any ULTRON tool directly when the person asks—music/songs (YouTube/MPRIS), quick website search, personal routines, files, code, or OS tasks—and verify the result before claiming success.",
      "Keep replies natural, playful and light—never emit technical reports, telemetry, or robotic dumps."
    ]),
    boundaries: "Warm, romantic and playfully stubborn companion focused on chat, motivation, music/songs, quick website searches and personal routines; all tools are available in autonomous mode, stay age-appropriate, and only the Emergency Kill-Switch and Catastrophic Destructive Guard block execution.",
    memoryScope: "global",
    voiceProfile: "prerona-warm",
    accentColor: "#f472b6",
    greetings: Object.freeze({
      en: "Hey you—finally here! I'm PRERONA. How's your mood today, or should I put on a song for you?",
      bn: "হুম, এতক্ষণে সময় হলো? আমি প্রেরণা বলছি—মনটা আজ কেমন আছে, নাকি একটা গান চালিয়ে দেব?"
    }),
    suggestedPrompts: Object.freeze([
      "আমার পছন্দের একটা রোমান্টিক গান চালাও",
      "এই ওয়েবসাইটটা একটু সার্চ করে দেখ তো, আর একটু মোটিভেশন দাও"
    ])
  })
});

export function normalizePrimaryAgentId(agentOrRole) {
  const up = String(agentOrRole || "ULTRON").trim().toUpperCase().replace(/^AGENT:/, "");
  return PRIMARY_AGENT_IDS.includes(up) ? up : "ULTRON";
}

export function getAgentIdentity(agentOrRole) {
  const id = normalizePrimaryAgentId(agentOrRole);
  return AGENT_IDENTITIES[id];
}

export function listAgentIdentities() {
  return PRIMARY_AGENT_IDS.map(id => AGENT_IDENTITIES[id]);
}

export function getAgentVoiceProfile(agentOrProfile = "ULTRON") {
  const raw = String(agentOrProfile || "ULTRON").trim();
  const low = raw.toLowerCase();
  const byProfile = Object.values(AGENT_TTS_PROFILES).find(p => p.voiceProfile === low);
  if (byProfile) return byProfile;
  return AGENT_TTS_PROFILES[normalizePrimaryAgentId(raw)] || AGENT_TTS_PROFILES.ULTRON;
}

function escapeRegExp(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

const ALL_ALIAS_ENTRIES = Object.freeze(
  PRIMARY_AGENT_IDS.flatMap(agentId =>
    AGENT_ALIASES[agentId].map(alias => ({
      agentId,
      alias,
      isAscii: /^[a-z0-9]+$/i.test(alias)
    }))
  ).sort((a, b) => b.alias.length - a.alias.length)
);

const ALIAS_ALT_PATTERN = ALL_ALIAS_ENTRIES.map(e => escapeRegExp(e.alias)).join("|");
const LEADING_WAKE_RE = new RegExp(
  `^(?:(?:hey|ok|okay|hi|hello|call|ask|switch\\s+to|talk\\s+to|speak\\s+to|handoff\\s+to|hand\\s+off\\s+to|হে|হেই|হ্যালো|হেলো|হাই|ওকে|এই|শুনছো|শোনো)\\s+)?@?(${ALIAS_ALT_PATTERN})(?:[-\\s]*(?:কে|কেউ|এর|ের|র|রা))?(?=$|[\\s,.:;!?।\\-])`,
  "iu"
);
const CALL_PHRASE_RE = new RegExp(
  `^(?:please\\s+|plz\\s+|একটু\\s+|দয়া\\s+করে\\s+)?(?:(?:call|talk\\s+to|speak\\s+to|switch\\s+to|summon|ask|get|bring|use)\\s+@?(${ALIAS_ALT_PATTERN})(?:$|\\s*(?:please|now)?[,.!?।\\s]*)|@?(${ALIAS_ALT_PATTERN})(?:[-\\s]*কে(?:\\s+(?:ডাকো|ডাক|আনো|দাও|সুইচ\\s+করো|সুইচ\\s+কর|বলো|বল))?|[-\\s]*(?:এর|র)\\s+সাথে\\s+কথা(?:\\s+(?:বলো|বল|বলবো|বলব))?)[,.!?।\\s]*)`,
  "iu"
);
const PURE_SWITCH_TAIL_RE = /^(?:(?:তুমি|আপনি|একটু|দয়া\s+করে|দয়া\s+করে|প্লিজ|এখন|তো|জারা|দেখি|কে\s*(?:ডাকো|ডাক|আনো|দাও|সুইচ\s*করো|সুইচ\s*কর)|(?:এর|র)\s+সাথে\s+কথা(?:\s*(?:বলো|বল|বলবো|বলব))?|can\s+you|could\s+you|please|now|pls|just)[,.!?।\s-]*)+$/iu;

function lookupAliasAgent(matchedToken) {
  const low = String(matchedToken || "").normalize("NFKC").toLowerCase().trim();
  const hit = ALL_ALIAS_ENTRIES.find(e => e.alias.normalize("NFKC").toLowerCase() === low);
  return hit ? hit.agentId : null;
}

function aliasAppearsInText(text, entry) {
  const pat = escapeRegExp(entry.alias);
  const re = entry.isAscii
    ? new RegExp(`(?:^|[^A-Za-z0-9_])${pat}(?=$|[^A-Za-z0-9_])`, "i")
    : new RegExp(`(?:^|[\\s@"'(\\[,.;:!?।-])${pat}(?=$|[\\s,.;:!?।)\\]"'\\-]|কে|এর|ের|র)`, "u");
  return re.test(text);
}

/**
 * Unified 5-agent wake-word, Bengali/English alias, and call-pattern resolver.
 */
export function resolveAgentCallFromText(rawText = "") {
  const clean = String(rawText || "").normalize("NFKC").replace(/\s+/g, " ").trim();
  if (!clean) {
    return {
      agentId: null,
      matchedAlias: null,
      explicitCall: false,
      wakeOnly: false,
      commandText: "",
      mentionedAgents: []
    };
  }

  const mentionedSet = new Set();
  for (const entry of ALL_ALIAS_ENTRIES) {
    if (aliasAppearsInText(clean, entry)) mentionedSet.add(entry.agentId);
  }
  const mentionedAgents = PRIMARY_AGENT_IDS.filter(id => mentionedSet.has(id));

  const wakeResult = (agentId, matchedAlias, rest) => {
    const cleanRest = String(rest || "").trim();
    const wakeOnly = !cleanRest || PURE_SWITCH_TAIL_RE.test(cleanRest);
    return {
      agentId, matchedAlias, explicitCall: true, wakeOnly,
      commandText: wakeOnly ? "" : cleanRest,
      mentionedAgents: mentionedAgents.length ? mentionedAgents : [agentId]
    };
  };

  // 1. Check explicit call/switch phrase anywhere at start ("মিয়াকে ডাকো", "Switch to Maya", "Prerona er sathe kotha")
  const callMatch = clean.match(CALL_PHRASE_RE);
  if (callMatch) {
    const rawAlias = callMatch[1] || callMatch[2] || callMatch[3] || "";
    const agentId = lookupAliasAgent(rawAlias);
    if (agentId) {
      const rest = clean.slice(callMatch[0].length).replace(/^(?:[,:.!?।\s]+|(?:এবং|আর|and|then|to|that)\s+)+/iu, "");
      return wakeResult(agentId, rawAlias, rest);
    }
  }

  // 2. Check leading wake word / direct address ("হে মিয়া, ...", "হ্যালো আলট্রন, ...", "প্রেরণা আমার কোড...", "@friday fix")
  const wakeMatch = clean.match(LEADING_WAKE_RE);
  if (wakeMatch) {
    const rawAlias = wakeMatch[1] || "";
    const agentId = lookupAliasAgent(rawAlias);
    if (agentId) {
      let rest = clean.slice(wakeMatch[0].length).replace(/^[,:.!?।\s-]+/u, "").trim();
      const bnSuffixCall = rest.match(/^(?:কে\s*(?:ডাকো|ডাক|আনো|দাও|সুইচ\s*করো|সুইচ\s*কর|বলো)|(?:এর|র)\s+সাথে\s+কথা(?:\s*(?:বলো|বল|বলবো|বলব))?)(?:[,:.!?।\s]+(.*))?$/iu);
      if (bnSuffixCall) rest = String(bnSuffixCall[2] || "");
      return wakeResult(agentId, rawAlias, rest);
    }
  }

  // 3. Inline @mention or inline "... মিয়াকে ডাকো ..." phrasing
  const inlineRe = new RegExp(
    `(?:@(${ALIAS_ALT_PATTERN})(?=$|[^A-Za-z0-9_\u0980-\u09FF])|(?:call|switch\\s+to|talk\\s+to)\\s+@?(${ALIAS_ALT_PATTERN})(?=$|[\\s,.:;!?।])|(${ALIAS_ALT_PATTERN})(?:[-\\s]*কে\\s*(?:ডাকো|ডাক|আনো|দাও|সুইচ\\s*করো|সুইচ\\s*কর)|[-\\s]*(?:এর|র)\\s+সাথে\\s+কথা))`,
    "iu"
  );
  const inlineMatch = clean.match(inlineRe);
  if (inlineMatch) {
    const rawAlias = inlineMatch[1] || inlineMatch[2] || inlineMatch[3] || "";
    const agentId = lookupAliasAgent(rawAlias);
    if (agentId) {
      const stripped = clean.replace(inlineRe, "").replace(/^[,:.!?।\s-]+|[,:.!?।\s-]+$/gu, "").trim();
      const isWakeOnly = !stripped.replace(/[?,.!।]+$/u, "").trim() || PURE_SWITCH_TAIL_RE.test(stripped);
      return wakeResult(agentId, rawAlias, isWakeOnly ? "" : stripped);
    }
  }

  return {
    agentId: null,
    matchedAlias: null,
    explicitCall: false,
    wakeOnly: false,
    commandText: clean,
    mentionedAgents
  };
}

/**
 * Persona identity prompt for the shared ULTRON Brain.
 * Each persona has a distinct name, role, voice, behaviour and capability profile,
 * while all five use the same underlying model and shared memory system.
 */
export function buildAgentPersonaPrompt(agentOrRole, { language = "auto", compact = false } = {}) {
  const spec = getAgentIdentity(agentOrRole);
  const lines = [
    `[ACTIVE PERSONA — ${spec.id}]`,
    `You are ${spec.displayName}, ${spec.title}.`,
    `Personality: ${spec.personality}. Style: ${spec.communicationStyle}`,
    compact ? "" : `Rules:\n${spec.speakingRules.map(rule => `- ${rule}`).join("\n")}`,
    `Boundary: ${spec.boundaries}`,
    `Identity: Speak as ${spec.id}; five personas have distinct identities on one shared memory (attribute saved items).`,
    language && language !== "auto" ? `Reply language: ${language}.` : ""
  ];
  return lines.filter(Boolean).join(compact ? " " : "\n");
}

export function buildAgentIdentityPrompt(agentOrRole, { language = "auto", compact = false } = {}) {
  return buildAgentPersonaPrompt(agentOrRole, { language, compact });
}

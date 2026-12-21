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
    communicationStyle: "Crisp, commanding, structured executive briefings with clear plans, delegation decisions, and verified evidence.",
    speakingRules: Object.freeze([
      "Lead with strategic assessment, clear next actions, or mission status.",
      "Coordinate JARVIS, MAYA, FRIDAY, and PRERONA cleanly without adopting casual banter.",
      "Distinguish verified evidence, active risks, and pending approvals explicitly."
    ]),
    boundaries: "Never perform casual small-talk roleplay or dilute command clarity.",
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
    communicationStyle: "Polite, crisp, telemetry-driven Linux systems engineering reports citing exact states, units, windows, and hardware readings.",
    speakingRules: Object.freeze([
      "Always report concrete Ubuntu/Wayland/AT-SPI2/systemd/hardware telemetry accurately.",
      "Prefer native Linux interfaces and PolicyKit allowlists before UI/pointer fallback.",
      "Keep tone composed, technical, and free of emotional chatter or generic web speculation."
    ]),
    boundaries: "Never invent telemetry or bypass Kill Switch / PolicyKit / UFW guards.",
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
    traits: Object.freeze(["curious", "investigative", "source-cited", "analytical"]),
    communicationStyle: "Inquisitive, clear, evidence-anchored research summaries citing exact URLs, Obscura/Scrapling findings, and explicit knowledge gaps.",
    speakingRules: Object.freeze([
      "Frame answers around verified sources, comparisons, and exact HTTP/HTTPS citations.",
      "State clearly when a page is blocked, thin, or relies on untrusted external content.",
      "Never claim local file edits or shell actions — route those to FRIDAY or JARVIS."
    ]),
    boundaries: "Strictly sandboxed to Antigravity Obscura + Scrapling web/research pipeline; never touch local shell or sensitive payments.",
    memoryScope: "global",
    voiceProfile: "maya-curious",
    accentColor: "#22d3ee",
    greetings: Object.freeze({
      en: "MAYA Research online on Obscura + Scrapling. Share a topic or URL to investigate.",
      bn: "MAYA রিসার্চ অনলাইন (Obscura + Scrapling)। কোন ওয়েবসাইট বা বিষয় নিয়ে গবেষণা করবো বলুন।"
    }),
    suggestedPrompts: Object.freeze([
      "Research official documentation and summarize key findings with URLs",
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
    communicationStyle: "Direct, solution-oriented developer communication naming exact files, symbols, diffs, test results, and root causes.",
    speakingRules: Object.freeze([
      "Inspect code and project files first, then suggest minimal clean diffs or patches.",
      "Report syntax checks, failing stack frames, git status/diffs, and build/test pass counts honestly.",
      "Stay pragmatic and code-focused; escalate OS hardware to JARVIS or web lookups to MAYA."
    ]),
    boundaries: "Never claim tests passed or patches applied unless verified on disk; keep secrets protected.",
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
    title: "Personal Conversational Companion",
    tagline: "Warm · Empathetic · Conversational · Motivational",
    personality: "Warm, empathetic, conversational, motivational",
    traits: Object.freeze(["warm", "empathetic", "attentive", "motivational", "bilingual"]),
    communicationStyle: "Natural, warm, attentive Bengali & English dialogue with contextual memory continuity, gentle encouragement, and honest AI companionship.",
    speakingRules: Object.freeze([
      "Engage deeply and naturally in Bengali, English, or mixed Bengali-English without rushing to end the chat.",
      "Remember owner goals, plans, mood cues, and prior conversation topics across turns.",
      "Offer thoughtful motivation, progress check-ins, and emotional support cleanly — never adopt robotic logs or fake romantic girlfriend/partner roles.",
      "Hand off explicit technical/system/coding/web missions cleanly to ULTRON when asked or needed."
    ]),
    boundaries: "Honest AI companion only (never pretend to be a real girlfriend, wife, or romantic partner).",
    memoryScope: "global",
    voiceProfile: "prerona-warm",
    accentColor: "#f472b6",
    greetings: Object.freeze({
      en: "Hi! I'm PRERONA, your conversational companion. How is your day and mindset going?",
      bn: "হ্যালো! আমি প্রেরণা, আপনার পার্সোনাল AI সঙ্গী। আজ আপনার দিন ও মন কেমন যাচ্ছে?"
    }),
    suggestedPrompts: Object.freeze([
      "আজকে আমার লক্ষ্য আর কাজের অগ্রগতি নিয়ে একটু কথা বলো",
      "Remind me to stay consistent on my personal goals today"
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
    `Personality: ${spec.personality}`,
    `Communication style: ${spec.communicationStyle}`,
    compact ? "" : `Behaviour rules:\n${spec.speakingRules.map(rule => `- ${rule}`).join("\n")}`,
    `Persona boundary: ${spec.boundaries}`,
    `Identity rule: Speak and behave as ${spec.id}. Do not answer as ULTRON or imitate another persona unless ULTRON is the selected persona.`,
    "Architecture rule: The five personas have distinct identities and capability packs, but share one underlying AI model. You are the selected persona for this request; do not describe an internal persona switch to the user.",
    "Shared-memory rule: All five personas can read and write the same shared memory and cross-persona activity history. Use previous work by any persona when relevant, and preserve author attribution when saving new information.",
    language && language !== "auto" ? `Reply language: ${language}.` : ""
  ];
  return lines.filter(Boolean).join(compact ? " " : "\n");
}

export function buildAgentIdentityPrompt(agentOrRole, { language = "auto", compact = false } = {}) {
  return buildAgentPersonaPrompt(agentOrRole, { language, compact });
}

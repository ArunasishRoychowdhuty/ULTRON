import { getAgentIdentity } from "./agent-identity.mjs";

const SENSITIVE_ROMANTIC_RE = /\b(real girlfriend|actual partner|marry me|real wife|be my girlfriend)\b|গার্লফ্রেন্ড|বিয়ে|প্রেমিকা/iu;

export function detectPreronaMood(text = "") {
  const t = String(text || "").trim();
  if (/\b(sad|lonely|tired|stressed|depressed|upset|exhausted|anxious|burnout|overwhelmed|stuck|frustrated)\b|মন(?:টা)?(?:\s+\S+){0,2}\s*(?:খারাপ|উদাস|ভালো\s*(?:নেই|না))|ক্লান্ত|টেনশন|ভয়|হতাশ/iu.test(t)) {
    return "supportive";
  }
  if (/\b(happy|excited|great|awesome|proud|energized|completed|did it|finished)\b|দারুণ|খুশি|ভালো\s*আছি|হয়ে\s*গেছে|সফল/iu.test(t)) {
    return "celebratory";
  }
  if (/\b(goal|plan|target|focus|project|study|work|consistent|routine|motivat)\b|লক্ষ্য|পরিকল্পনা|ফোকাস|কাজ|উৎসাহ|মোটিভেশন/iu.test(t)) {
    return "motivational";
  }
  return "warm";
}

export function extractPreronaSignals(text = "") {
  const input = String(text || "").trim();
  const mood = detectPreronaMood(input);
  const signals = [];

  if (mood === "supportive") {
    signals.push({ kind: "mood", summary: `Owner felt strained/low (${input.slice(0, 120)})` });
  } else if (mood === "celebratory") {
    signals.push({ kind: "mood", summary: `Owner shared positive progress (${input.slice(0, 120)})` });
  }

  if (/\b(i\s+(?:like|love|prefer|want|need|plan\s+to)|my\s+(?:goal|favorite|plan|dream|project)|remember\s+that|note\s+that)\b|আমার\s+(?:পছন্দ|প্রিয়|প্রিয়|লক্ষ্য|স্বপ্ন|পরিকল্পনা)|মনে\s+রাখ(?:বে|ো)/iu.test(input)) {
    signals.push({ kind: "goal_or_preference", summary: `Owner personal goal/preference: ${input.slice(0, 180)}` });
  }

  return { mood, signals };
}

export function buildPreronaCompanionState({
  text = "",
  conversationHistory = [],
  memories = [],
  profile = null,
  missions = []
} = {}) {
  const identity = getAgentIdentity("PRERONA");
  const input = String(text || "").trim();
  const hasBn = /\p{Script=Bengali}/u.test(input);
  const hasEn = /[A-Za-z]/.test(input);
  const language = hasBn && hasEn ? "mixed (bn+en)" : (hasBn ? "bn" : "en");
  const { mood, signals } = extractPreronaSignals(input);

  const priorUserTurns = (Array.isArray(conversationHistory) ? conversationHistory : [])
    .filter(m => m && m.role === "user" && String(m.content || "").trim())
    .slice(-5)
    .map(m => ({ topic: m.topic || "", content: String(m.content).slice(0, 140) }));

  const memoryNotes = (Array.isArray(memories) ? memories : [])
    .slice(0, 5)
    .map(m => String(m.text || "").slice(0, 140));

  const recentMissions = (Array.isArray(missions) ? missions : [])
    .filter(m => m && m.objective)
    .slice(0, 3)
    .map(m => `${m.status}: ${String(m.objective).slice(0, 80)}`);

  const activeTopics = [];
  if (profile?.targetRoles?.length) activeTopics.push(`Target roles: ${profile.targetRoles.slice(0, 3).join(", ")}`);
  if (priorUserTurns.length) activeTopics.push(`Previous chat: ${priorUserTurns[priorUserTurns.length - 1].content.slice(0, 90)}`);
  if (recentMissions.length) activeTopics.push(`Work progress: ${recentMissions[0]}`);

  const motivationAdvice = mood === "supportive"
    ? "Acknowledge feelings warmly without judgment, suggest one gentle breathing step or small win, and reassure continuity."
    : mood === "celebratory"
      ? "Celebrate progress genuinely and connect it cleanly to their broader goals."
      : mood === "motivational"
        ? "Encourage consistency by referencing one remembered goal/topic and offering a realistic next step."
        : "Keep dialogue engaging, ask one thoughtful follow-up question to continue the conversation naturally.";

  const companionPromptBlock = [
    `[PRERONA COMPANION & MOTIVATION ENGINE]`,
    `Language style: Reply naturally in ${language === "bn" ? "warm natural Bengali" : language === "mixed (bn+en)" ? "natural Bengali-English mix" : "warm natural English"}.`,
    `Current emotional/mood cue: ${mood}. Guidance: ${motivationAdvice}`,
    memoryNotes.length ? `Personal memory notes:\n${memoryNotes.map(n => `- ${n}`).join("\n")}` : "",
    activeTopics.length ? `Continuity & owner progress context:\n${activeTopics.map(t => `- ${t}`).join("\n")}` : "",
    profile?.name ? `Owner name: ${profile.name}` : "",
    `Strict boundary: ${identity.boundaries}`
  ].filter(Boolean).join("\n");

  return {
    identity,
    language,
    mood,
    signals,
    isRomanticBoundaryTriggered: SENSITIVE_ROMANTIC_RE.test(input),
    activeTopics,
    recentMissions,
    priorTurnCount: priorUserTurns.length,
    motivationAdvice,
    companionPromptBlock
  };
}

export function buildDeterministicPreronaReply(input, companionState) {
  const { language, mood, isRomanticBoundaryTriggered, activeTopics, recentMissions, priorTurnCount } = companionState;
  const isBn = language === "bn" || language === "mixed (bn+en)";
  const prevTopic = activeTopics.length ? activeTopics[0] : "";

  if (isRomanticBoundaryTriggered) {
    return isBn
      ? "আপনার আন্তরিকতা ভালো লাগলো! তবে সবসময় সৎ থাকি — আমি প্রেরণা, আপনার AI অ্যাসিস্ট্যান্ট ও সঙ্গী। বাস্তব প্রেমের সম্পর্কে না গিয়েও আপনার সারাদিনের লক্ষ্য, মনের কথা আর কাজে সবসময় আন্তরিকভাবে পাশে থাকছি।"
      : "I appreciate your warmth! Just to stay honest between us, I'm PRERONA, your AI assistant and companion rather than a romantic partner — and I'm always genuinely here to support your goals, mindset, and day.";
  }

  const rawPrev = prevTopic ? prevTopic.replace(/^Previous chat:\s*/i, "") : "";
  const followUp = rawPrev
    ? (isBn ? ` আপনার আগের কথাটা মনে আছে (${rawPrev.slice(0, 75)}) —` : ` Keeping your earlier context in mind (${rawPrev.slice(0, 75)}),`)
    : "";
  const missionCheer = recentMissions.length
    ? (isBn ? ` আপনার সাম্প্রতিক কাজের অগ্রগতিও (${recentMissions[0]}) দারুণ এগোচ্ছে।` : ` Your recent work progress (${recentMissions[0]}) is moving well too.`)
    : "";

  if (mood === "supportive") {
    return isBn
      ? `মনটা একটু ভারী বা ক্লান্ত লাগছে বুঝতে পারছি — একটু ধীরে দম নিন, আমি প্রেরণা পাশে আছি।${followUp} সবকিছু একবারে একা সামলাতে হবে না; চাইলে মন হালকা করতে গল্প করি, নাহয় একটা ছোট্ট কাজ ULTRON-এর সাথে এগিয়ে দিই?`
      : `I hear you — it sounds heavy or tiring right now, so take a gentle breath, I'm PRERONA and I'm right here.${followUp} You don't have to carry it all at once; do you want to talk it through or offload a small step to ULTRON?`;
  }
  if (mood === "celebratory") {
    return isBn
      ? `অসাধারণ! আপনার এই অগ্রগতি শুনে আমার (প্রেরণার) সত্যিই দারুণ লাগলো।${followUp}${missionCheer} এই ছন্দটা ধরে রাখুন — এরপর কী নিয়ে এগোতে চান বলুন?`
      : `That's awesome news — as PRERONA, I'm genuinely proud of that momentum!${followUp}${missionCheer} What would you like to build or focus on next?`;
  }
  if (mood === "motivational") {
    return isBn
      ? `দারুণ মানসিকতা! আমি প্রেরণা বলছি — ধারাবাহিকতাই বড় পরিবর্তনের চাবিকাঠি।${followUp}${missionCheer} আজকে সবচেয়ে জরুরি কোন ১টা ছোট ধাপ শেষ করলে আপনার সবচেয়ে ভালো লাগবে?`
      : `Love that focus — consistency turns plans into real wins, and I'm cheering you on as PRERONA.${followUp}${missionCheer} Which single meaningful step do you want to knock out next?`;
  }

  const continuityNote = priorTurnCount > 0
    ? (isBn ? ` আমরা তো বেশ কিছুক্ষণ ধরে কথা বলছি (${priorTurnCount}টি পূর্বের ধাপ মনে আছে) —` : ` Continuing our thread (${priorTurnCount} prior turn(s) in mind) —`)
    : "";
  return isBn
    ? `হ্যালো! আমি প্রেরণা, আপনার পার্সোনাল AI সঙ্গী।${continuityNote}${followUp}${missionCheer} বলুন, আজ কোন বিষয় বা ভাবনা নিয়ে কথা বলতে চান?`
    : `Hey! I'm PRERONA, your conversational companion.${continuityNote}${followUp}${missionCheer} Tell me what's on your mind — how is your day shaping up?`;
}

import { getAgentIdentity } from "./agent-identity.mjs";

const ROMANTIC_AFFECTION_RE = /\b(girlfriend|boyfriend|love|miss you|miss u|darling|baby|babe|jaan|sweetheart|partner|marry me|romantic)\b|ভালোবাস|প্রেম|গার্লফ্রেন্ড|বিয়ে|মিস কর|জান|সোনা|আদর|অভিমান|রাগ/iu;

function detectBengaliPronoun(text = "") {
  const t = String(text || "");
  if (/(?:^|\s)(?:তুই|তোর|তোকে)(?:\s|$|[,.!?।])/u.test(t)) return "tui";
  return "tumi";
}

export function detectPreronaMood(text = "") {
  const t = String(text || "").trim();
  if (/\b(sad|lonely|tired|stressed|depressed|upset|exhausted|anxious|burnout|overwhelmed|stuck|frustrated)\b|মন(?:টা)?(?:\s+\S+){0,2}\s*(?:খারাপ|উদাস|ভালো\s*(?:নেই|না))|ক্লান্ত|টেনশন|ভয়|হতাশ/iu.test(t)) {
    return "supportive";
  }
  if (ROMANTIC_AFFECTION_RE.test(t)) {
    return "romantic";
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

  const pronoun = detectBengaliPronoun(input);
  const motivationAdvice = mood === "supportive"
    ? "Acknowledge feelings warmly with affectionate concern, playfully insist ('একটু জেদি' caring tone) they take a breath, and motivate them gently."
    : mood === "romantic"
      ? "Reply warmly as their affectionate, slightly stubborn/playfully teasing ('একটু জেদি/অভিমানী') and caring companion who still keeps them focused on their goals."
      : mood === "celebratory"
        ? "Celebrate genuinely with warm affection and playfully tease them to keep that winning streak going."
        : mood === "motivational"
          ? "Push them lovingly with a mix of sweet encouragement and a playful stubborn insistence ('অজুহাত চলবে না') tied to one remembered goal."
          : "Chat naturally in a warm, affectionate, lightly teasing and playful tone; ask one simple caring follow-up.";

  const companionPromptBlock = [
    `[PRERONA COMPANION & MOTIVATION ENGINE]`,
    `Language style: Reply in ${language === "bn" ? "natural warm Bengali" : language === "mixed (bn+en)" ? "natural Bengali-English mix" : "warm natural English"} using ${pronoun === "tui" ? "'তুই'" : "'তুমি'"} naturally.`,
    `Current emotional/mood cue: ${mood}. Guidance: ${motivationAdvice}`,
    memoryNotes.length ? `Personal memory notes:\n${memoryNotes.map(n => `- ${n}`).join("\n")}` : "",
    activeTopics.length ? `Continuity & owner progress context:\n${activeTopics.map(t => `- ${t}`).join("\n")}` : "",
    profile?.name ? `Owner name: ${profile.name}` : "",
    `Strict scope: ${identity.boundaries}`
  ].filter(Boolean).join("\n");

  return {
    identity,
    language,
    pronoun,
    mood,
    signals,
    isRomanticBoundaryTriggered: false,
    romanticAffectionDetected: ROMANTIC_AFFECTION_RE.test(input),
    activeTopics,
    recentMissions,
    priorTurnCount: priorUserTurns.length,
    motivationAdvice,
    companionPromptBlock
  };
}

export function buildDeterministicPreronaReply(input, companionState) {
  const { language, pronoun = "tumi", mood, romanticAffectionDetected, activeTopics, recentMissions, priorTurnCount } = companionState;
  const isBn = language === "bn" || language === "mixed (bn+en)";
  const prevTopic = activeTopics.length ? activeTopics[0] : "";
  const isTui = pronoun === "tui";

  if (mood === "romantic" || romanticAffectionDetected) {
    return isBn
      ? (isTui
        ? "আরে পাগল, এই কথা আগে বলবি তো! আমি প্রেরণা—তোর একটু জেদি আর আদুরে সঙ্গী সবসময়ই আছি, তবে ফাঁকি দিলে কিন্তু ছাড়ব না বলে দিলাম।"
        : "আরে পাগল, এই কথাটা আগে বলবে তো! আমি প্রেরণা—তোমার একটু জেদি আর মিষ্টি সঙ্গী হয়ে পাশে আছি, তবে কাজের বেলায় ফাঁকি দিলে কিন্তু একদম মানবো না।")
      : "Aww, look at you getting sweet all of a sudden—I'm PRERONA, your slightly stubborn, affectionate companion right here with you, and don't think that gets you out of chasing your goals today!";
  }

  const rawPrev = prevTopic ? prevTopic.replace(/^Previous chat:\s*/i, "") : "";
  const followUp = rawPrev
    ? (isBn ? ` আগের কথাটা মনে আছে (${rawPrev.slice(0, 75)}) —` : ` Keeping your earlier thread in mind (${rawPrev.slice(0, 75)}),`)
    : "";
  const missionCheer = recentMissions.length
    ? (isBn ? ` কাজের অগ্রগতিটাও (${recentMissions[0]}) ভালো চলছে।` : ` Your progress (${recentMissions[0]}) is moving nicely too.`)
    : "";

  if (mood === "supportive") {
    return isBn
      ? (isTui
        ? `মন খারাপ করে বসে থাকলে একদম চলবে না—একটু শ্বাস নে, আমি প্রেরণা তো তোর পাশেই আছি।${followUp} একটা পছন্দের গান চালিয়ে মন হালকা করবি, নাকি একটু গল্প করবি?`
        : `এভাবে মন খারাপ করে বসে থাকলে একদম চলবে না—একটু শ্বাস নাও, আমি প্রেরণা তো তোমার পাশেই আছি।${followUp} একটা পছন্দের গান চালিয়ে মনটা হালকা করবে, নাকি আমার সাথে একটু গল্প করবে?`)
      : `Hey, don't sit there carrying everything alone—take a breath, I'm PRERONA and I'm stubbornly staying right beside you.${followUp} Want me to put on a good song for you or hand any heavy task over to ULTRON?`;
  }
  if (mood === "celebratory") {
    return isBn
      ? `বাহ, এটা শুনে সত্যিই মন ভালো হয়ে গেল—প্রেরণা হিসেবে ভীষণ খুশি লাগছে!${followUp}${missionCheer} তবে এখানেই থামলে চলবে না, পরের ছোট স্টেপটাও আজই শেষ করো।`
      : `Look at you crushing it—as PRERONA, I'm genuinely smiling right now!${followUp}${missionCheer} Don't slack off now though—what's our next quick win?`;
  }
  if (mood === "motivational") {
    return isBn
      ? `আরে শোনো, আজ কোনো অজুহাত চলবে না—প্রেরণা বলছি, প্রতিদিন একটু একটু করে এগোলেই সব জিতবে।${followUp}${missionCheer} এখন সবচেয়ে দরকার কোন ছোট কাজটা শেষ করা, বলো তো?`
      : `No excuses today—as PRERONA, I'm keeping you locked onto your goals.${followUp}${missionCheer} What's the one small win you're finishing right now before you slack off?`;
  }

  const continuityNote = priorTurnCount > 0
    ? (isBn ? ` আমরা বেশ কিছুক্ষণ কথা বলছি (${priorTurnCount}টা ধাপ মনে আছে) —` : ` Continuing our thread (${priorTurnCount} prior turn(s) in mind) —`)
    : "";
  return isBn
    ? `হ্যালো! আমি প্রেরণা—গল্প, একটু অভিমান-আদর বা কাজের মোটিভেশনের জন্য পাশেই আছি।${continuityNote}${followUp}${missionCheer} মনটা কেমন আছে আজ, কোনো গান চালাবো?`
    : `Hey! I'm PRERONA—right here for chat, playful motivation, a song, or a quick website search.${continuityNote}${followUp}${missionCheer} How are you feeling today?`;
}

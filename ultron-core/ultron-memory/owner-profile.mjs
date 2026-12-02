import { readJson, updateJson, logEvent } from "./store.mjs";
import { appendAuditEntry } from "./memory-db.mjs";

const PROFILE_FILE = "owner-profile.json";

export const DEFAULT_OWNER_PROFILE = Object.freeze({
  name: "",
  headline: "",
  location: "",
  summary: "",
  experienceYears: 0,
  skills: [],
  targetRoles: [],
  preferredLocations: [],
  workMode: "any",
  languages: [],
  education: "",
  projects: [],
  resumeHighlights: [],
  preferences: {},
  updatedAt: null
});

function cleanStr(val, max = 500) {
  return String(val ?? "").trim().slice(0, max);
}

function cleanStringList(arr, maxItems = 40, maxLen = 160) {
  if (!Array.isArray(arr)) return [];
  const seen = new Set();
  const out = [];
  for (const item of arr) {
    const clean = cleanStr(item, maxLen);
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(clean);
    if (out.length >= maxItems) break;
  }
  return out;
}

function normalizeProfile(raw = {}) {
  const src = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  const workMode = ["remote", "hybrid", "onsite", "any"].includes(String(src.workMode || "").toLowerCase())
    ? String(src.workMode).toLowerCase()
    : "any";
  const exp = Number(src.experienceYears);
  return {
    name: cleanStr(src.name, 120),
    headline: cleanStr(src.headline, 240),
    location: cleanStr(src.location, 160),
    summary: cleanStr(src.summary, 2000),
    experienceYears: Number.isFinite(exp) && exp >= 0 && exp <= 70 ? +exp.toFixed(1) : 0,
    skills: cleanStringList(src.skills, 60, 80),
    targetRoles: cleanStringList(src.targetRoles, 20, 120),
    preferredLocations: cleanStringList(src.preferredLocations, 20, 120),
    workMode,
    languages: cleanStringList(src.languages, 15, 60),
    education: cleanStr(src.education, 400),
    projects: cleanStringList(src.projects, 30, 240),
    resumeHighlights: cleanStringList(src.resumeHighlights, 30, 300),
    preferences: src.preferences && typeof src.preferences === "object" && !Array.isArray(src.preferences)
      ? Object.fromEntries(
        Object.entries(src.preferences)
          .slice(0, 30)
          .map(([k, v]) => [cleanStr(k, 60), cleanStr(v, 300)])
          .filter(([k]) => Boolean(k))
      )
      : {},
    updatedAt: src.updatedAt || null
  };
}

export async function getOwnerProfile() {
  const stored = await readJson(PROFILE_FILE, DEFAULT_OWNER_PROFILE);
  return normalizeProfile(stored);
}

export async function saveOwnerProfile(patch = {}, { replace = false, source = "owner" } = {}) {
  if (!patch || typeof patch !== "object" || Array.isArray(patch)) {
    throw new Error("Profile update must be a JSON object.");
  }
  let saved = null;
  await updateJson(PROFILE_FILE, DEFAULT_OWNER_PROFILE, current => {
    const base = replace ? normalizeProfile(DEFAULT_OWNER_PROFILE) : normalizeProfile(current);
    const merged = { ...base };
    for (const key of ["name", "headline", "location", "summary", "education", "workMode", "experienceYears"]) {
      if (Object.hasOwn(patch, key)) merged[key] = patch[key];
    }
    for (const listKey of ["skills", "targetRoles", "preferredLocations", "languages", "projects", "resumeHighlights"]) {
      if (Object.hasOwn(patch, listKey)) {
        merged[listKey] = replace
          ? patch[listKey]
          : [...(base[listKey] || []), ...(Array.isArray(patch[listKey]) ? patch[listKey] : [])];
      }
    }
    if (Object.hasOwn(patch, "preferences") && patch.preferences && typeof patch.preferences === "object" && !Array.isArray(patch.preferences)) {
      merged.preferences = replace ? patch.preferences : { ...(base.preferences || {}), ...patch.preferences };
    }
    merged.updatedAt = new Date().toISOString();
    saved = normalizeProfile(merged);
    return saved;
  });

  appendAuditEntry({
    trustTier: "L1",
    action: "owner_profile_updated",
    actor: String(source || "owner"),
    detail: {
      skillsCount: saved.skills.length,
      targetRolesCount: saved.targetRoles.length,
      workMode: saved.workMode
    }
  });
  await logEvent("profile", "Owner profile updated", {
    source,
    skills: saved.skills.length,
    targetRoles: saved.targetRoles.length
  }).catch(() => {});
  return saved;
}

export function formatOwnerProfileContext(profile) {
  const p = normalizeProfile(profile);
  const lines = [];
  if (p.name || p.headline || p.location) {
    lines.push([p.name, p.headline, p.location].filter(Boolean).join(" · "));
  }
  if (p.targetRoles.length) lines.push("Target roles: " + p.targetRoles.join(", "));
  if (p.skills.length) lines.push("Skills: " + p.skills.slice(0, 20).join(", "));
  if (p.experienceYears > 0) lines.push("Experience: " + p.experienceYears + " yrs");
  if (p.preferredLocations.length || p.workMode !== "any") {
    lines.push("Work preference: " + [p.workMode, ...p.preferredLocations].filter(Boolean).join(", "));
  }
  if (p.summary) lines.push("Summary: " + p.summary.slice(0, 300));
  return lines.join("\n");
}

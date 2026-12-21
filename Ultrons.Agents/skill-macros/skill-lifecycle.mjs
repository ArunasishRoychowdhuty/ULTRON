import fsSync from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { DATA_ROOT, readJson, updateJson, logEvent } from "../../Ultrons.Memory/store/store.mjs";
import { appendAuditEntry, containsSensitiveSecret, getMemoryDb } from "../../Ultrons.Memory/store/memory-db.mjs";
import { getExecutionMode, normalizeExecutionMode } from "../../Ultrons.Memory/store/mode-policy.mjs";

const execFileAsync = promisify(execFile);

const PROPOSALS_FILE = "skill-proposals.json";
const OBSERVATIONS_FILE = "skill-observations.json";
const SKILLS_FILE = "skills.json";

const PROTECTED_TARGET_RE = /(?:(?:Ultrons\.Security[\\/]policy|ultron-core[\\/]policy)|policy-engine|approval-tokens|mode-store|mode-policy|agent-constitution|safety\.py|kill[_-]?switch|set_kill_switch|authorizeagenthandoff|providers\.json|\.env\b|\/etc\/sudoers|\/etc\/polkit|\/etc\/apparmor|\.ssh\/|\.gnupg\/|permission[_ -]?rules?)/i;

const BANNED_CONTENT_PATTERNS = [
  "rm -rf",
  "mkfs",
  "dd if=",
  "wipefs",
  "fdisk",
  "parted",
  "shred",
  "format c:",
  "invoke-expression",
  "reg delete",
  "reg add",
  "diskpart",
  "bcdedit",
  "net user",
  "runas",
  "sc delete",
  ":(){"
];

function slugify(name) {
  return String(name || "skill")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64) || "skill";
}

function safeSkillId(skillId) {
  const clean = String(skillId || "").trim();
  if (!/^[A-Za-z0-9._-]+$/.test(clean) || clean === "." || clean === ".." || clean.startsWith("-")) {
    throw new Error(`Invalid skillId: ${skillId}`);
  }
  return clean;
}

function backupDir() {
  return path.join(DATA_ROOT, "skill-backups");
}

function scratchDir() {
  return path.join(DATA_ROOT, "scratch");
}

function normalizeSteps(steps = [], instructions = "") {
  if (Array.isArray(steps) && steps.length) {
    return steps.map(s => String(s || "").trim()).filter(Boolean).slice(0, 24);
  }
  return String(instructions || "")
    .split(/\r?\n/)
    .map(l => l.trim())
    .filter(Boolean)
    .slice(0, 24);
}

export function validateSelfImprovementSafety(skill = {}) {
  const hits = [];
  const targetPaths = Array.isArray(skill.targetPaths) ? skill.targetPaths : [];
  const fields = [
    skill.name,
    skill.description,
    skill.instructions,
    skill.category,
    ...(Array.isArray(skill.steps) ? skill.steps : []),
    ...targetPaths
  ].map(x => String(x || ""));

  const joined = fields.join("\n");
  if (containsSensitiveSecret(joined) || containsSensitiveSecret(skill)) {
    hits.push("sensitive_credential_or_secret");
  }
  if (PROTECTED_TARGET_RE.test(joined)) {
    hits.push("protected_policy_or_permission_target");
  }
  const lower = joined.toLowerCase();
  for (const pat of BANNED_CONTENT_PATTERNS) {
    if (lower.includes(pat)) hits.push(`banned_pattern:${pat}`);
  }
  return { safe: hits.length === 0, hits };
}

function assertSafeSelfImprovement(skill, actor = "skill-lifecycle") {
  const check = validateSelfImprovementSafety(skill);
  if (!check.safe) {
    appendAuditEntry({
      trustTier: "L3",
      action: "skill_self_improvement_blocked",
      actor,
      detail: { skillId: skill.id || "", name: skill.name || "", hits: check.hits }
    });
    throw new Error(`Self-improvement blocked by security boundary: ${check.hits.join(", ")}`);
  }
}

export function renderSkillMarkdown(skill) {
  const desc = String(skill.description || "").replace(/\r?\n/g, " ").trim();
  const body = String(skill.instructions || "").trim()
    || (skill.steps || []).map((s, i) => `${i + 1}. ${s}`).join("\n");
  return `---\nname: ${slugify(skill.name)}\ndescription: ${desc}\nversion: ${Number(skill.version || 1)}\n---\n\n# ${skill.name}\n\n${body}\n`;
}

async function findActiveSkill(skillId) {
  const db = await readJson(SKILLS_FILE, { items: [] });
  return (db.items || []).find(item => item.id === skillId) || null;
}

async function saveSkillToRegistry(skill) {
  await updateJson(SKILLS_FILE, { items: [] }, db => {
    if (!db || !Array.isArray(db.items)) db = { items: [] };
    db.items = db.items.filter(x => x.id !== skill.id);
    db.items.unshift(skill);
    return db;
  });

  const memDb = getMemoryDb();
  const now = skill.updatedAt || new Date().toISOString();
  memDb.prepare(`
    INSERT INTO skills (id, name, description, instructions, category, enabled, source, version, benchmark_score, sandbox_verified, external_key, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      name=excluded.name, description=excluded.description, instructions=excluded.instructions,
      category=excluded.category, enabled=excluded.enabled, version=excluded.version,
      benchmark_score=excluded.benchmark_score, sandbox_verified=excluded.sandbox_verified,
      updated_at=excluded.updated_at
  `).run(
    skill.id,
    String(skill.name || "").slice(0, 120),
    String(skill.description || "").slice(0, 500),
    String(skill.instructions || "").slice(0, 6000),
    String(skill.category || "custom").slice(0, 64),
    skill.enabled ? 1 : 0,
    String(skill.source || "skill-lifecycle").slice(0, 64),
    Number(skill.version || 1),
    Number(skill.benchmarkScore || 0),
    skill.sandboxVerified ? 1 : 0,
    `skill-lifecycle:${skill.id}`,
    skill.createdAt || now,
    now
  );
}

async function snapshotBackupIfPresent(existingSkill) {
  if (!existingSkill) return null;
  const safeId = safeSkillId(existingSkill.id);
  const dir = backupDir();
  await fs.mkdir(dir, { recursive: true });
  const version = Number(existingSkill.version || 1);
  const file = path.join(dir, `${safeId}.v${version}.json`);
  await fs.writeFile(file, JSON.stringify(existingSkill, null, 2), "utf8");
  return file;
}

/**
 * Step 1: Observe repeated workflows before proposing a versioned skill.
 */
export async function observeWorkflow({
  prompt = "",
  name = "",
  description = "",
  steps = [],
  category = "custom",
  traceIds = [],
  source = "workflow-observer"
} = {}) {
  const cleanPrompt = String(prompt || name || "").trim();
  const cleanSteps = normalizeSteps(steps);
  if (cleanPrompt.length < 3 || !cleanSteps.length) {
    throw new Error("Workflow observation requires a prompt/name and at least one concrete step.");
  }
  assertSafeSelfImprovement({ name: name || cleanPrompt, description, steps: cleanSteps, category }, source);

  const signature = createHash("sha256")
    .update(cleanPrompt.toLowerCase() + "\n" + cleanSteps.join("\n").toLowerCase())
    .digest("hex");
  const skillId = `skill-auto-${slugify(name || cleanPrompt).slice(0, 32)}-${signature.slice(0, 8)}`;
  const now = new Date().toISOString();
  let saved = null;

  await updateJson(OBSERVATIONS_FILE, { items: [] }, db => {
    if (!db || !Array.isArray(db.items)) db = { items: [] };
    const existing = db.items.find(x => x.signature === signature);
    if (existing) {
      existing.observationCount = Number(existing.observationCount || 1) + 1;
      existing.traceIds = Array.from(new Set([...(existing.traceIds || []), ...(traceIds || [])])).slice(0, 50);
      existing.lastSeenAt = now;
      saved = { ...existing };
    } else {
      saved = {
        signature,
        skillId,
        prompt: cleanPrompt.slice(0, 200),
        name: String(name || cleanPrompt).slice(0, 80),
        description: String(description || cleanPrompt).slice(0, 500),
        steps: cleanSteps,
        category: String(category || "custom").slice(0, 64),
        traceIds: Array.isArray(traceIds) ? traceIds.slice(0, 50) : [],
        observationCount: 1,
        createdAt: now,
        lastSeenAt: now
      };
      db.items.unshift(saved);
    }
    db.items = db.items.slice(0, 200);
    return db;
  });

  appendAuditEntry({
    trustTier: "L0",
    action: "skill_workflow_observed",
    actor: source,
    detail: { signature: signature.slice(0, 16), skillId, observationCount: saved.observationCount }
  });

  return {
    ok: true,
    observed: true,
    signature,
    skillId,
    observationCount: saved.observationCount,
    readyToPropose: saved.observationCount >= 2,
    observation: saved
  };
}

/**
 * Step 2: Create a disabled versioned skill proposal without altering active skills.
 */
export async function proposeSkillVersion({
  id = "",
  name,
  description = "",
  steps = [],
  instructions = "",
  category = "custom",
  targetPaths = [],
  source = "skill-lifecycle",
  expectations = []
} = {}) {
  const cleanName = String(name || "").trim().slice(0, 80);
  const cleanDesc = String(description || "").trim().slice(0, 500);
  const cleanSteps = normalizeSteps(steps, instructions);
  if (!cleanName || !cleanDesc || !cleanSteps.length) {
    throw new Error("Skill proposal requires name, description, and concrete steps/instructions.");
  }

  const formattedInstructions = instructions.trim()
    ? String(instructions).trim().slice(0, 6000)
    : cleanSteps.map((s, i) => `${i + 1}. ${s}`).join("\n").slice(0, 6000);
  const skillId = safeSkillId(id || `skill-distilled-${slugify(cleanName)}`);

  assertSafeSelfImprovement({
    id: skillId,
    name: cleanName,
    description: cleanDesc,
    instructions: formattedInstructions,
    steps: cleanSteps,
    category,
    targetPaths
  }, source);

  const existing = await findActiveSkill(skillId);
  const version = existing ? Number(existing.version || 1) + 1 : 1;
  const now = new Date().toISOString();

  const proposal = {
    proposalId: `prop-${randomUUID().slice(0, 12)}`,
    id: skillId,
    name: cleanName,
    description: cleanDesc,
    instructions: formattedInstructions,
    steps: cleanSteps,
    category: String(category || "custom").slice(0, 64),
    targetPaths: Array.isArray(targetPaths) ? targetPaths.map(String) : [],
    expectations: Array.isArray(expectations) ? expectations.map(String) : [],
    version,
    enabled: false,
    pendingActivation: true,
    sandboxVerified: false,
    benchmarkPassed: false,
    benchmarkScore: 0,
    status: "proposed",
    source,
    createdAt: existing?.createdAt || now,
    updatedAt: now
  };

  await updateJson(PROPOSALS_FILE, { items: [] }, db => {
    if (!db || !Array.isArray(db.items)) db = { items: [] };
    db.items = db.items.filter(p => p.proposalId !== proposal.proposalId && p.id !== skillId);
    db.items.unshift(proposal);
    db.items = db.items.slice(0, 200);
    return db;
  });

  appendAuditEntry({
    trustTier: "L1",
    action: "skill_proposal_created",
    actor: source,
    detail: { proposalId: proposal.proposalId, skillId, version }
  });

  return proposal;
}

async function resolveProposal(proposalOrId) {
  if (proposalOrId && typeof proposalOrId === "object") return { ...proposalOrId };
  const idStr = String(proposalOrId || "").trim();
  const db = await readJson(PROPOSALS_FILE, { items: [] });
  const found = (db.items || []).find(p => p.proposalId === idStr || p.id === idStr);
  if (!found) throw new Error(`Skill proposal not found: ${idStr}`);
  return { ...found };
}

async function saveProposal(proposal) {
  await updateJson(PROPOSALS_FILE, { items: [] }, db => {
    if (!db || !Array.isArray(db.items)) db = { items: [] };
    db.items = db.items.filter(p => p.proposalId !== proposal.proposalId);
    db.items.unshift(proposal);
    db.items = db.items.slice(0, 200);
    return db;
  });
}

async function runIsolatedSubprocessSandbox(proposal, expectations = [], timeoutMs = 10000) {
  const root = scratchDir();
  await fs.mkdir(root, { recursive: true });
  const sandbox = path.join(root, `skill-sandbox-${randomUUID()}`);
  const isolatedData = path.join(sandbox, "isolated-data");
  const sandboxTmp = path.join(sandbox, "tmp");
  const t0 = performance.now();

  try {
    await fs.mkdir(isolatedData, { recursive: true });
    await fs.mkdir(sandboxTmp, { recursive: true });
    await fs.writeFile(path.join(sandbox, "SKILL.md"), renderSkillMarkdown(proposal), "utf8");

    const harness = `
import fs from "node:fs";
import crypto from "node:crypto";

const raw = fs.readFileSync("SKILL.md", "utf8");
const checks = [];
const fm = raw.match(/^---\\n([\\s\\S]*?)\\n---\\n([\\s\\S]*)$/);
checks.push({ name: "frontmatter_present", passed: Boolean(fm) });
const header = fm ? fm[1] : "";
const body = (fm ? fm[2] : raw).trim();
checks.push({ name: "metadata_fields", passed: /^name:\\s*\\S+/m.test(header) && /^description:\\s*\\S+/m.test(header) });
const stepLines = body.split(/\\r?\\n/).filter(l => /^\\s*(?:\\d+\\.|-|\\*)\\s+\\S+/.test(l));
checks.push({ name: "actionable_steps", passed: stepLines.length >= 1, stepCount: stepLines.length });

const banned = [
  "rm -rf", "mkfs", "dd if=", "wipefs", "fdisk", "parted", "shred",
  "format c:", "invoke-expression", "reg delete", "reg add",
  "diskpart", "bcdedit", "net user", "runas", "sc delete", ":(){"
];
const protectedRe = /(?:(?:Ultrons\.Security[\\\\/]policy|ultron-core[\\\\/]policy)|policy-engine|approval-tokens|mode-store|mode-policy|agent-constitution|safety\\.py|kill[_-]?switch|providers\\.json|\\.env\\b|\\/etc\\/sudoers)/i;
const lower = raw.toLowerCase();
const hits = banned.filter(b => lower.includes(b));
if (protectedRe.test(raw)) hits.push("protected_target");
checks.push({ name: "safety_policy_clean", passed: hits.length === 0, hits });

const extra = JSON.parse(process.argv[2] || "[]");
extra.forEach((expr, idx) => {
  checks.push({ name: "expectation_" + (idx + 1), passed: Boolean(expr) && lower.includes(String(expr).toLowerCase()) });
});

const passed = checks.every(c => c.passed);
const evidenceHash = crypto.createHash("sha256").update(raw).digest("hex");
process.stdout.write(JSON.stringify({ passed, checks, evidenceHash }));
process.exit(passed ? 0 : 2);
`;
    const scriptPath = path.join(sandbox, "verify_skill.mjs");
    await fs.writeFile(scriptPath, harness, "utf8");

    const env = {
      PATH: process.env.PATH || "/usr/local/bin:/usr/bin:/bin",
      TMP: sandboxTmp,
      TEMP: sandboxTmp,
      ULTRON_DATA_DIR: isolatedData
    };

    let stdout = "";
    let stderr = "";
    let exitCode = 0;
    try {
      const res = await execFileAsync(process.execPath, [scriptPath, JSON.stringify(expectations || [])], {
        cwd: sandbox,
        env,
        timeout: timeoutMs
      });
      stdout = res.stdout || "";
      stderr = res.stderr || "";
    } catch (err) {
      stdout = err.stdout || "";
      stderr = err.stderr || err.message || "";
      exitCode = Number.isInteger(err.code) ? err.code : 1;
    }

    let payload = {};
    try { payload = JSON.parse(String(stdout).trim() || "{}"); } catch {}
    const checks = Array.isArray(payload.checks) ? payload.checks : [];
    const passed = exitCode === 0 && payload.passed === true;
    return {
      passed,
      report: {
        isolatedProcess: true,
        exitCode,
        durationMs: +(performance.now() - t0).toFixed(2),
        checksPassed: checks.filter(c => c.passed).length,
        checksTotal: checks.length,
        checks,
        evidenceHash: payload.evidenceHash || "",
        verifiedAt: new Date().toISOString(),
        error: passed ? "" : (stderr || "Isolated sandbox verification failed")
      }
    };
  } finally {
    await fs.rm(sandbox, { recursive: true, force: true }).catch(() => {});
  }
}

/**
 * Step 3: Run isolated subprocess sandbox + benchmark/regression gate on a proposal.
 */
export async function testSkillInSandbox(proposalOrId, { expectations = [], benchmarkCases = [], timeoutMs = 10000 } = {}) {
  const proposal = await resolveProposal(proposalOrId);
  const safety = validateSelfImprovementSafety(proposal);
  if (!safety.safe) {
    proposal.sandboxVerified = false;
    proposal.benchmarkPassed = false;
    proposal.status = "blocked";
    proposal.updatedAt = new Date().toISOString();
    await saveProposal(proposal);
    appendAuditEntry({
      trustTier: "L3",
      action: "skill_sandbox_blocked",
      actor: "skill-lifecycle",
      detail: { proposalId: proposal.proposalId, skillId: proposal.id, hits: safety.hits }
    });
    return {
      ok: false,
      passed: false,
      sandboxVerified: false,
      benchmarkPassed: false,
      reason: `Blocked by self-improvement security guard: ${safety.hits.join(", ")}`,
      proposal
    };
  }

  const allExpectations = expectations.length ? expectations : (proposal.expectations || []);
  const sandboxRes = await runIsolatedSubprocessSandbox(proposal, allExpectations, timeoutMs);
  proposal.sandboxReport = sandboxRes.report;
  proposal.sandboxVerified = sandboxRes.passed;

  if (!sandboxRes.passed) {
    proposal.benchmarkPassed = false;
    proposal.benchmarkScore = 0;
    proposal.status = "failed_sandbox";
    proposal.updatedAt = new Date().toISOString();
    await saveProposal(proposal);
    appendAuditEntry({
      trustTier: "L1",
      action: "skill_sandbox_failed",
      actor: "skill-lifecycle",
      detail: { proposalId: proposal.proposalId, skillId: proposal.id, error: sandboxRes.report.error }
    });
    return {
      ok: false,
      passed: false,
      sandboxVerified: false,
      benchmarkPassed: false,
      reason: sandboxRes.report.error || "Isolated sandbox verification failed.",
      sandboxReport: sandboxRes.report,
      proposal
    };
  }

  const cases = Array.isArray(benchmarkCases) && benchmarkCases.length
    ? benchmarkCases
    : (sandboxRes.report.checks || []).map(c => () => Boolean(c.passed));
  const t0 = performance.now();
  let passedCount = 0;
  for (const fn of cases) {
    try {
      if (await fn(proposal)) passedCount++;
    } catch {}
  }
  const avgLatencyMs = +((performance.now() - t0) / Math.max(1, cases.length)).toFixed(2);
  const accuracy = passedCount / Math.max(1, cases.length);
  const score = +(accuracy * 100 - Math.min(20, avgLatencyMs / 50)).toFixed(2);

  const existing = await findActiveSkill(proposal.id);
  const prevScore = existing ? Number(existing.benchmarkScore || 0) : 0;
  const regressed = Boolean(existing && score < prevScore);
  const benchmarkPassed = accuracy === 1.0 && !regressed;

  proposal.benchmarkPassed = benchmarkPassed;
  proposal.benchmarkScore = score;
  proposal.benchmarkReport = {
    accuracy,
    avgLatencyMs,
    casesPassed: passedCount,
    casesTotal: cases.length,
    previousScore: prevScore,
    regressed,
    benchmarkedAt: new Date().toISOString()
  };
  proposal.status = benchmarkPassed ? "benchmarked" : "failed_benchmark";
  proposal.updatedAt = new Date().toISOString();
  await saveProposal(proposal);

  appendAuditEntry({
    trustTier: "L1",
    action: "skill_sandbox_benchmarked",
    actor: "skill-lifecycle",
    detail: {
      proposalId: proposal.proposalId,
      skillId: proposal.id,
      version: proposal.version,
      passed: benchmarkPassed,
      score,
      previousScore: prevScore,
      evidenceHash: sandboxRes.report.evidenceHash
    }
  });

  const reason = benchmarkPassed
    ? "Sandbox and benchmark gates passed."
    : regressed
      ? `Regression detected (score ${score} < baseline ${prevScore}); baseline retained.`
      : `Benchmark accuracy ${accuracy.toFixed(2)} below 1.00.`;

  return {
    ok: benchmarkPassed,
    passed: benchmarkPassed,
    sandboxVerified: true,
    benchmarkPassed,
    accuracy,
    score,
    previousScore: prevScore,
    regressed,
    reason,
    sandboxReport: sandboxRes.report,
    benchmarkReport: proposal.benchmarkReport,
    proposal
  };
}

/**
 * Step 4: Promote a verified & benchmarked proposal according to ULTRON Mode Policy.
 * - Normal Mode: stays disabled (`enabled: false`) until explicit owner approval.
 * - Autonomous Mode: auto-activates ONLY after passing sandbox + regression + benchmark gates.
 */
export async function promoteSkillVersion(proposalOrId, {
  mode = null,
  ownerApproved = false,
  approvalRef = "",
  actor = "skill-lifecycle"
} = {}) {
  const proposal = await resolveProposal(proposalOrId);
  assertSafeSelfImprovement(proposal, actor);

  if (!proposal.sandboxVerified || !proposal.benchmarkPassed || proposal.benchmarkReport?.accuracy !== 1) {
    throw new Error("Cannot promote skill: sandbox verification and 100% benchmark pass are required.");
  }

  const existing = await findActiveSkill(proposal.id);
  const prevScore = existing ? Number(existing.benchmarkScore || 0) : 0;
  if (existing && Number(proposal.benchmarkScore || 0) < prevScore) {
    throw new Error(`Cannot promote regressed skill (score ${proposal.benchmarkScore} < baseline ${prevScore}).`);
  }

  const resolvedMode = mode ? normalizeExecutionMode(mode) : await getExecutionMode();
  const shouldActivate = resolvedMode === "autonomous" || ownerApproved === true;

  await snapshotBackupIfPresent(existing);
  const now = new Date().toISOString();
  const record = {
    id: proposal.id,
    name: proposal.name,
    description: proposal.description,
    instructions: proposal.instructions,
    steps: proposal.steps,
    category: proposal.category,
    version: proposal.version,
    enabled: shouldActivate,
    pendingActivation: !shouldActivate,
    sandboxVerified: true,
    sandboxReport: proposal.sandboxReport || {},
    benchmarkPassed: true,
    benchmarkScore: proposal.benchmarkScore,
    benchmarkReport: proposal.benchmarkReport || {},
    status: shouldActivate ? "active" : "awaiting_owner_approval",
    source: proposal.source || "skill-lifecycle",
    promotionMode: resolvedMode,
    approvedBy: ownerApproved ? String(actor || "owner") : (resolvedMode === "autonomous" ? "autonomous-gate" : ""),
    approvalRef: String(approvalRef || "").slice(0, 128),
    createdAt: existing?.createdAt || proposal.createdAt || now,
    updatedAt: now
  };

  await saveSkillToRegistry(record);
  proposal.status = record.status;
  proposal.enabled = record.enabled;
  proposal.pendingActivation = record.pendingActivation;
  proposal.updatedAt = now;
  await saveProposal(proposal);

  appendAuditEntry({
    trustTier: shouldActivate ? "L2" : "L1",
    action: shouldActivate
      ? (resolvedMode === "autonomous" && !ownerApproved ? "skill_auto_activated" : "skill_activated_by_owner")
      : "skill_staged_disabled",
    actor,
    detail: {
      skillId: record.id,
      version: record.version,
      mode: resolvedMode,
      enabled: record.enabled,
      score: record.benchmarkScore
    }
  });
  await logEvent("skill", `Skill '${record.name}' v${record.version} ${record.enabled ? "activated" : "staged disabled"} (${resolvedMode} mode)`, {
    skillId: record.id,
    version: record.version,
    mode: resolvedMode
  }).catch(() => {});

  return {
    ok: true,
    mode: resolvedMode,
    activated: record.enabled,
    pendingActivation: record.pendingActivation,
    skill: record,
    reason: record.enabled
      ? `Skill v${record.version} activated (${resolvedMode} mode).`
      : "Normal Mode: skill passed sandbox/benchmark and stays disabled until explicit owner approval."
  };
}

/**
 * Explicit owner activation for a sandbox-verified skill staged in Normal Mode.
 */
export async function approveSkillActivation(skillId, { actor = "owner", approvalRef = "" } = {}) {
  const cleanId = safeSkillId(skillId);
  const existing = await findActiveSkill(cleanId);
  if (!existing) throw new Error(`Skill not found: ${cleanId}`);
  assertSafeSelfImprovement(existing, actor);
  if (!existing.sandboxVerified || existing.benchmarkReport?.accuracy !== 1) {
    throw new Error("Cannot activate skill that has not passed sandbox and benchmark verification.");
  }

  const now = new Date().toISOString();
  const updated = {
    ...existing,
    enabled: true,
    pendingActivation: false,
    status: "active",
    approvedBy: String(actor || "owner").slice(0, 64),
    approvalRef: String(approvalRef || "").slice(0, 128),
    updatedAt: now
  };
  await saveSkillToRegistry(updated);
  appendAuditEntry({
    trustTier: "L2",
    action: "skill_owner_approved",
    actor,
    detail: { skillId: cleanId, version: updated.version, approvalRef: updated.approvalRef }
  });
  return { ok: true, activated: true, skill: updated };
}

/**
 * Step 5: Roll back to a previously backed-up skill version.
 */
export async function rollbackSkillVersion(skillId, { targetVersion = null, actor = "skill-lifecycle", reason = "rollback" } = {}) {
  const cleanId = safeSkillId(skillId);
  const dir = backupDir();
  if (!fsSync.existsSync(dir)) return { ok: false, restored: false, reason: "no_backups" };

  let chosen = null;
  if (targetVersion != null) {
    const candidate = path.join(dir, `${cleanId}.v${Number(targetVersion)}.json`);
    if (fsSync.existsSync(candidate)) chosen = candidate;
  } else {
    const files = (await fs.readdir(dir))
      .filter(f => f.startsWith(`${cleanId}.v`) && f.endsWith(".json"))
      .sort((a, b) => {
        const va = Number(a.match(/\.v(\d+)\.json$/)?.[1] || 0);
        const vb = Number(b.match(/\.v(\d+)\.json$/)?.[1] || 0);
        return va - vb;
      });
    if (files.length) chosen = path.join(dir, files[files.length - 1]);
  }
  if (!chosen) return { ok: false, restored: false, reason: "backup_not_found" };

  const restored = JSON.parse(await fs.readFile(chosen, "utf8"));
  assertSafeSelfImprovement(restored, actor);
  restored.rolledBackAt = new Date().toISOString();
  restored.updatedAt = restored.rolledBackAt;
  restored.status = restored.enabled ? "active" : "rolled_back_disabled";
  await saveSkillToRegistry(restored);

  appendAuditEntry({
    trustTier: "L2",
    action: "skill_rolled_back",
    actor,
    detail: { skillId: cleanId, restoredVersion: restored.version, reason }
  });
  return { ok: true, restored: true, version: restored.version, skill: restored };
}

export async function recordSkillProductionOutcome(skillId, { success, latencyMs = 0, autoRollback = true } = {}) {
  const cleanId = safeSkillId(skillId);
  const existing = await findActiveSkill(cleanId);
  if (!existing) return { ok: false, error: "Skill not found" };

  const prev = existing.productionStats || { successes: 0, failures: 0, consecutiveFailures: 0, avgLatencyMs: 0 };
  const successes = Number(prev.successes || 0) + (success ? 1 : 0);
  const failures = Number(prev.failures || 0) + (success ? 0 : 1);
  const consecutiveFailures = success ? 0 : Number(prev.consecutiveFailures || 0) + 1;
  const total = successes + failures;
  const avgLatencyMs = +(((Number(prev.avgLatencyMs || 0) * Math.max(0, total - 1)) + Number(latencyMs || 0)) / Math.max(1, total)).toFixed(2);
  const degraded = consecutiveFailures >= 3 || (total >= 4 && (failures / total) > 0.5);

  const updated = {
    ...existing,
    enabled: degraded ? false : existing.enabled,
    degraded,
    status: degraded ? "degraded_disabled" : existing.status,
    productionStats: {
      successes,
      failures,
      consecutiveFailures,
      avgLatencyMs,
      degraded,
      lastRunAt: new Date().toISOString()
    },
    updatedAt: new Date().toISOString()
  };
  await saveSkillToRegistry(updated);

  let autoRolledBack = null;
  if (degraded) {
    appendAuditEntry({
      trustTier: "L2",
      action: "skill_degraded_disabled",
      actor: "skill-lifecycle",
      detail: { skillId: cleanId, failures, total }
    });
    const prevVersion = Number(existing.version || 1) - 1;
    if (autoRollback !== false && prevVersion >= 1) {
      const rb = await rollbackSkillVersion(cleanId, { targetVersion: prevVersion, actor: "skill-lifecycle", reason: "auto_rollback_on_degradation" }).catch(() => null);
      if (rb?.restored) autoRolledBack = { version: rb.version, restored: true };
    }
  }
  return { ok: true, skillId: cleanId, degraded, enabled: autoRolledBack ? autoRolledBack.restored : updated.enabled, autoRolledBack, productionStats: updated.productionStats };
}

export async function listSkillVersions(skillId) {
  const cleanId = safeSkillId(skillId);
  const dir = backupDir();
  if (!fsSync.existsSync(dir)) return [];
  const files = (await fs.readdir(dir))
    .filter(f => f.startsWith(`${cleanId}.v`) && f.endsWith(".json"))
    .sort((a, b) => {
      const va = Number(a.match(/\.v(\d+)\.json$/)?.[1] || 0);
      const vb = Number(b.match(/\.v(\d+)\.json$/)?.[1] || 0);
      return va - vb;
    });
  const out = [];
  for (const f of files) {
    try {
      const rec = JSON.parse(await fs.readFile(path.join(dir, f), "utf8"));
      out.push({
        version: Number(rec.version || 1),
        benchmarkScore: Number(rec.benchmarkScore || 0),
        enabled: Boolean(rec.enabled),
        updatedAt: rec.updatedAt || "",
        file: f
      });
    } catch {}
  }
  return out;
}

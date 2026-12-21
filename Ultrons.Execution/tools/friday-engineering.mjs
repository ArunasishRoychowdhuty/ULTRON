import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import fsSync from "node:fs";
import path from "node:path";
import { walkDirectoryEntries } from "../system/directory-walker.mjs";
import {
  CHANGE_BACKUPS_ROOT,
  atomicRename,
  appendChangeRecords,
  updateJson,
  logEvent,
  assertNoSymlinkPath,
  assertSafeProjectPath
} from "../../Ultrons.Memory/store/store.mjs";
import { getExecutionModeSync } from "../../Ultrons.Security/policy/mode-store.mjs";
import { appendAuditEntry } from "../../Ultrons.Memory/store/memory-db.mjs";
import { proposeSkillVersion, testSkillInSandbox, promoteSkillVersion } from "../../Ultrons.Agents/skill-macros/skill-lifecycle.mjs";

const ALLOWED_TEXT_EXTS = new Set([".md", ".txt", ".json", ".js", ".mjs", ".cjs", ".ts", ".tsx", ".css", ".html", ".py", ".yaml", ".yml", ".sh", ".sql"]);
const SECRET_FILE_RE = /(?:^|[\\/])(?:\.env(?:\..+)?|id_rsa.*|id_ed25519.*|.*\.(?:pem|key|p12|pfx)|\.ssh|\.gnupg)(?:$|[\\/])/i;

function runExec(exe, args = [], { cwd, timeoutMs = 25000 } = {}) {
  return new Promise(resolve => {
    execFile(exe, args, { cwd, timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024 }, (err, stdout, stderr) => {
      resolve({
        ok: !err,
        code: typeof err?.code === "number" ? err.code : (err ? 1 : 0),
        stdout: String(stdout || ""),
        stderr: String(stderr || (err ? err.message : ""))
      });
    });
  });
}

export async function patchWorkspaceFile({
  workspace,
  file,
  edits = null,
  target = "",
  replacement = "",
  reason = "Targeted source patch"
} = {}) {
  const { target: fullPath } = await assertSafeProjectPath(workspace, file);
  const ext = path.extname(fullPath).toLowerCase();
  if (!ALLOWED_TEXT_EXTS.has(ext)) {
    throw new Error(`File extension '${ext}' is not allowed for workspace patching.`);
  }
  const existing = await fs.readFile(fullPath, "utf8");
  const originalHash = createHash("sha256").update(existing).digest("hex");

  const patchList = Array.isArray(edits) && edits.length
    ? edits
    : [{ target, replacement }];

  let updated = existing;
  const appliedHunks = [];
  for (let i = 0; i < patchList.length; i++) {
    const hunk = patchList[i] || {};
    const findStr = String(hunk.target ?? "");
    const repStr = String(hunk.replacement ?? "");
    if (!findStr) throw new Error(`Patch hunk ${i + 1} requires non-empty target text.`);
    const idx = updated.indexOf(findStr);
    if (idx === -1) {
      throw new Error(`Patch hunk ${i + 1} failed: target snippet not found in '${file}'.`);
    }
    updated = updated.slice(0, idx) + repStr + updated.slice(idx + findStr.length);
    appliedHunks.push({ hunk: i + 1, targetLength: findStr.length, replacementLength: repStr.length });
  }

  if (updated.length > 200000) throw new Error("Patched file content exceeds 200 KB safety limit.");
  const autonomous = getExecutionModeSync() === "autonomous";
  const id = randomUUID();

  if (autonomous) {
    await fs.mkdir(CHANGE_BACKUPS_ROOT, { recursive: true });
    const backupFile = `${id}.bak`;
    await fs.writeFile(path.join(CHANGE_BACKUPS_ROOT, backupFile), existing, "utf8");
    const temp = `${fullPath}.${randomUUID()}.ultron-tmp`;
    try {
      await fs.writeFile(temp, updated, "utf8");
      await atomicRename(temp, fullPath);
    } catch (err) {
      await fs.rm(temp, { force: true }).catch(() => {});
      throw err;
    }
    const appliedHash = createHash("sha256").update(updated).digest("hex");
    await appendChangeRecords({
      id,
      workspace,
      file,
      content: updated,
      reason: String(reason || "Targeted patch").slice(0, 1000),
      status: "approved",
      autoApplied: true,
      patchHunks: appliedHunks.length,
      createdAt: new Date().toISOString(),
      reviewedAt: new Date().toISOString(),
      originalHash,
      backupFile,
      appliedHash
    });
    appendAuditEntry({ trustTier: "L2", action: "friday_patch_applied", actor: "friday-autonomous", detail: { id, workspace, file, hunks: appliedHunks.length } });
    return { ok: true, staged: false, applied: true, autoApplied: true, id, workspace, file, hunks: appliedHunks, originalHash, appliedHash };
  }

  await appendChangeRecords({
    id,
    workspace,
    file,
    content: updated,
    reason: String(reason || "Targeted patch").slice(0, 1000),
    status: "pending",
    patchHunks: appliedHunks.length,
    createdAt: new Date().toISOString(),
    originalHash
  });
  await logEvent("approval", "FRIDAY staged a targeted workspace patch for owner review", { workspace, file, id });
  return { ok: true, staged: true, applied: false, id, workspace, file, hunks: appliedHunks, requiresOwnerApproval: true };
}

export async function gitIntelligence({
  workspace,
  action = "status",
  branch = "",
  message = "",
  files = [],
  diffTarget = "HEAD",
  limit = 15,
  dryRun = false
} = {}) {
  const { root } = await assertSafeProjectPath(workspace, "");
  await assertNoSymlinkPath(root, root);
  const act = String(action || "status").trim().toLowerCase();
  const validActions = new Set(["status", "diff", "log", "branches", "create_branch", "checkout", "stage", "commit"]);
  if (!validActions.has(act)) {
    throw new Error(`Unsupported git action '${act}'. Allowed: ${Array.from(validActions).join(", ")}`);
  }

  if (act === "status") {
    const res = await runExec("git", ["status", "--short", "--branch"], { cwd: root });
    return { ...res, action: act, workspace, branchLines: res.stdout.split(/\r?\n/).filter(Boolean) };
  }
  if (act === "diff") {
    const safeTarget = /^[A-Za-z0-9_.\-/~^]{1,80}$/.test(String(diffTarget || "HEAD")) ? String(diffTarget || "HEAD") : "HEAD";
    const res = await runExec("git", ["diff", safeTarget], { cwd: root });
    return { ...res, action: act, workspace, diff: res.stdout.slice(0, 40000), truncated: res.stdout.length > 40000 };
  }
  if (act === "log") {
    const n = Math.max(1, Math.min(50, Math.round(Number(limit) || 15)));
    const res = await runExec("git", ["log", `-n`, String(n), "--oneline"], { cwd: root });
    return { ...res, action: act, workspace, commits: res.stdout.split(/\r?\n/).filter(Boolean) };
  }
  if (act === "branches") {
    const res = await runExec("git", ["branch", "--list", "-v"], { cwd: root });
    return { ...res, action: act, workspace, branches: res.stdout.split(/\r?\n/).filter(Boolean) };
  }
  if (act === "create_branch" || act === "checkout") {
    const cleanBranch = String(branch || "").trim();
    if (!/^[A-Za-z0-9][A-Za-z0-9._\/-]{0,79}$/.test(cleanBranch) || cleanBranch.startsWith("-")) {
      throw new Error("Invalid git branch name.");
    }
    if (dryRun) return { ok: true, dryRun: true, action: act, branch: cleanBranch };
    const args = act === "create_branch" ? ["checkout", "-b", cleanBranch] : ["checkout", cleanBranch];
    const res = await runExec("git", args, { cwd: root });
    appendAuditEntry({ trustTier: "L2", action: `friday_git_${act}`, actor: "friday", detail: { workspace, branch: cleanBranch, ok: res.ok } });
    return { ...res, action: act, workspace, branch: cleanBranch };
  }
  if (act === "stage") {
    const candidates = (Array.isArray(files) && files.length ? files : ["."]).map(f => String(f || "").trim()).filter(Boolean);
    for (const f of candidates) {
      if (f.startsWith("-") || SECRET_FILE_RE.test(f)) {
        throw new Error(`Refusing to stage sensitive or invalid path '${f}'.`);
      }
    }
    if (dryRun) return { ok: true, dryRun: true, action: act, files: candidates };
    const res = await runExec("git", ["add", "--", ...candidates], { cwd: root });
    return { ...res, action: act, workspace, staged: candidates };
  }
  if (act === "commit") {
    const msg = String(message || "").trim().slice(0, 400);
    if (msg.length < 3) throw new Error("Commit message must be at least 3 characters.");
    if (dryRun) return { ok: true, dryRun: true, action: act, message: msg };
    const res = await runExec("git", ["commit", "-m", msg], { cwd: root });
    appendAuditEntry({ trustTier: "L2", action: "friday_git_commit", actor: "friday", detail: { workspace, message: msg, ok: res.ok } });
    return { ...res, action: act, workspace, message: msg };
  }
  return { ok: false };
}

function parseFailureDiagnostics(outputText = "") {
  const lines = String(outputText || "").split(/\r?\n/);
  const diagnostics = [];
  for (const line of lines) {
    if (/\b(?:Error|SyntaxError|TypeError|ReferenceError|AssertionError|FAIL|FAILED)\b/.test(line) || /:\d+:\d+/.test(line)) {
      diagnostics.push(line.trim().slice(0, 240));
      if (diagnostics.length >= 20) break;
    }
  }
  return diagnostics;
}

export async function runBuildTestLoop({ workspace, file = "", timeoutMs = 30000 } = {}) {
  const { root } = await assertSafeProjectPath(workspace, "");
  await assertNoSymlinkPath(root, root);
  const boundMs = Math.max(2000, Math.min(Number(timeoutMs) || 30000, 60000));

  const syntaxChecks = [];
  const targets = [];
  if (file) {
    const { target } = await assertSafeProjectPath(workspace, file);
    targets.push({ rel: file, full: target });
  } else {
    const entries = await fs.readdir(root, { withFileTypes: true }).catch(() => []);
    for (const ent of entries) {
      if (ent.isFile() && /\.(mjs|js|cjs)$/i.test(ent.name)) {
        targets.push({ rel: ent.name, full: path.join(root, ent.name) });
      }
      if (targets.length >= 20) break;
    }
  }

  for (const t of targets) {
    if (/\.(mjs|js|cjs)$/i.test(t.rel)) {
      const check = await runExec(process.execPath, ["--check", t.full], { cwd: root, timeoutMs: 8000 });
      syntaxChecks.push({ file: t.rel, ok: check.ok, error: check.ok ? "" : check.stderr.slice(0, 400) });
    }
  }

  let testResult = { ran: false, ok: true, runner: "none", stdout: "", stderr: "" };
  const pkgPath = path.join(root, "package.json");
  if (fsSync.existsSync(pkgPath)) {
    const pkg = JSON.parse(await fs.readFile(pkgPath, "utf8").catch(() => "{}"));
    if (pkg?.scripts?.test && !/no test specified/i.test(pkg.scripts.test)) {
      const res = await runExec("npm", ["test"], { cwd: root, timeoutMs: boundMs });
      testResult = { ran: true, runner: "npm-test", ...res };
    }
  }
  if (!testResult.ran && fsSync.existsSync(path.join(root, "pyproject.toml"))) {
    const res = await runExec("python3", ["-m", "pytest", "-q"], { cwd: root, timeoutMs: boundMs });
    testResult = { ran: true, runner: "pytest", ...res };
  }

  const allSyntaxOk = syntaxChecks.every(s => s.ok);
  const ok = allSyntaxOk && testResult.ok;
  const combinedOut = [
    ...syntaxChecks.filter(s => !s.ok).map(s => `${s.file}: ${s.error}`),
    testResult.stderr,
    testResult.stdout
  ].filter(Boolean).join("\n");

  return {
    ok,
    workspace,
    syntaxChecks,
    testResult: {
      ran: testResult.ran,
      ok: testResult.ok,
      runner: testResult.runner,
      output: `${testResult.stdout}\n${testResult.stderr}`.trim().slice(0, 6000)
    },
    diagnostics: ok ? [] : parseFailureDiagnostics(combinedOut)
  };
}

export async function analyzeCodeAndDeps({ workspace, maxFiles = 100 } = {}) {
  const { root } = await assertSafeProjectPath(workspace, "");
  await assertNoSymlinkPath(root, root);
  const cap = Math.max(10, Math.min(250, Math.round(Number(maxFiles) || 100)));

  let dependencies = {};
  const pkgPath = path.join(root, "package.json");
  if (fsSync.existsSync(pkgPath)) {
    const pkg = JSON.parse(await fs.readFile(pkgPath, "utf8").catch(() => "{}"));
    dependencies = { ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) };
  }

  const sourceFiles = (await walkDirectoryEntries(root, {
    maxDepth: 4,
    maxEntries: cap,
    skipDirectoryNames: new Set(["node_modules", ".git", ".venv"]),
    readErrors: "ignore",
    fileFilter: entry => /\\.(mjs|js|cjs|ts|tsx|py)$/i.test(entry.name)
  })).map(entry => ({ rel: entry.relativePath, full: entry.fullPath }));

  const missingImports = [];
  const securityFindings = [];
  const importRe = /(?:from\s+["'](\.[^"']+)["']|require\(\s*["'](\.[^"']+)["']\s*\))/g;
  const dangerRe = /\b(eval\s*\(|new\s+Function\s*\(|child_process.*shell\s*:\s*true)\b|(?:api_?key|secret|password)\s*[:=]\s*["'][A-Za-z0-9_\-]{12,}["']/i;

  for (const sf of sourceFiles) {
    const content = await fs.readFile(sf.full, "utf8").catch(() => "");
    let match;
    while ((match = importRe.exec(content)) !== null) {
      const relTarget = match[1] || match[2];
      const base = path.resolve(path.dirname(sf.full), relTarget);
      const candidates = [base, `${base}.mjs`, `${base}.js`, path.join(base, "index.mjs"), path.join(base, "index.js")];
      if (!candidates.some(c => fsSync.existsSync(c))) {
        missingImports.push({ file: sf.rel, importPath: relTarget });
      }
    }
    if (dangerRe.test(content)) {
      securityFindings.push({ file: sf.rel, issue: "Potentially unsafe dynamic evaluation, shell:true, or hardcoded secret literal" });
    }
  }

  return {
    ok: missingImports.length === 0 && securityFindings.length === 0,
    workspace,
    scannedFiles: sourceFiles.length,
    dependencyCount: Object.keys(dependencies).length,
    dependencies,
    missingImports,
    securityFindings
  };
}

export async function distillAutonomousSkill({
  name,
  description,
  instructions,
  steps = [],
  category = "coding",
  agentId = "FRIDAY",
  preferredTools = [],
  triggers = [],
  source = "autonomous-distillation"
} = {}) {
  const mode = getExecutionModeSync();
  const formattedSteps = Array.isArray(steps) && steps.length
    ? steps.map(s => String(s).trim()).filter(Boolean)
    : String(instructions || "")
        .split(/\r?\n/)
        .map(s => s.trim())
        .filter(Boolean);
  const rawInstructions = formattedSteps
    .map((line, i) => (/^\s*(?:\d+\.|-|\*)\s+/.test(line) ? line : `${i + 1}. ${line}`))
    .join("\n");
  const proposal = await proposeSkillVersion({
    name,
    description,
    instructions: rawInstructions,
    steps: formattedSteps,
    category,
    source
  });
  const verification = await testSkillInSandbox(proposal);
  if (!verification.passed) {
    return { ok: false, proposed: true, enabled: false, reason: verification.reason, proposalId: proposal.proposalId };
  }
  const promoted = await promoteSkillVersion(verification.proposal, {
    mode,
    ownerApproved: false,
    actor: mode === "autonomous" ? "friday-autonomous" : "friday-distill"
  });
  await updateJson("skills.json", { items: [] }, db => {
    const items = Array.isArray(db?.items) ? db.items : [];
    const target = items.find(s => s.id === promoted.skill.id);
    if (target) {
      target.agentId = String(agentId || "FRIDAY").toUpperCase();
      target.preferredTools = Array.isArray(preferredTools) ? preferredTools : [];
      target.triggers = Array.isArray(triggers) ? triggers : [];
      target.source = source;
    }
    return { items };
  }).catch(() => {});
  return {
    ok: true,
    proposed: true,
    enabled: promoted.activated,
    id: promoted.skill.id,
    agentId: String(agentId || "FRIDAY").toUpperCase(),
    version: promoted.skill.version
  };
}

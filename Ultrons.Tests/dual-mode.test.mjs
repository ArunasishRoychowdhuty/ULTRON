import assert from "node:assert/strict";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";

const tmpDataDir = await fs.mkdtemp(path.join(os.tmpdir(), "ultron-dual-mode-"));
process.env.ULTRON_DATA_DIR = tmpDataDir;

const { ensureStore: initStore, APP_ROOT } = await import("../Ultrons.Memory/store/store.mjs");
const { saveProviderConfig } = await import("../Ultrons.Brain/model-router/providers.mjs");
const { getExecutionMode, setExecutionMode, issueApprovalToken } = await import("../Ultrons.Memory/store/mode-policy.mjs");
const { executeTool } = await import("../Ultrons.Execution/tools/tools.mjs");
const { runAssistantTurn } = await import("../Ultrons.Brain/orchestrator/agents.mjs");
const { closeMemoryDb } = await import("../Ultrons.Memory/store/memory-db.mjs");

function startServer() {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(APP_ROOT, "Ultrons.Interface", "control-center", "server", "server.mjs")], {
      cwd: APP_ROOT,
      env: { ...process.env, ULTRON_PORT: "0", ULTRON_DATA_DIR: tmpDataDir },
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"]
    });
    let out = "", err = "";
    const timer = setTimeout(() => { child.kill(); reject(new Error("Server start timeout: " + err)); }, 10000);
    child.stdout.on("data", d => {
      out += d.toString();
      const m = out.match(/http:\/\/127\.0\.0\.1:(\d+)/);
      if (m) { clearTimeout(timer); resolve({ child, baseUrl: "http://127.0.0.1:" + m[1] }); }
    });
    child.stderr.on("data", d => { err += d.toString(); });
    child.on("exit", code => { clearTimeout(timer); reject(new Error("Server exited (" + code + "): " + err)); });
  });
}

const sampleFile = "ULTRON-DUAL-MODE-VERIFY.txt";
const absSampleFile = path.join(APP_ROOT, "Ultrons.Runtime", "workspaces", "projects", "sample-project", sampleFile);
let serverInfo = null;
let mockLlm = null;

try {
  await initStore();
  serverInfo = await startServer();
  const { baseUrl } = serverInfo;
  const token = (await fs.readFile(path.join(tmpDataDir, "local-api.token"), "utf8")).trim();

  // 1. Default mode is NORMAL
  const initialState = await fetch(baseUrl + "/api/state").then(r => r.json());
  assert.equal(initialState.executionMode, "normal");
  assert.equal(await getExecutionMode(), "normal");

  // Normal mode stages file edits without touching disk
  await fs.rm(absSampleFile, { force: true });
  const normalStage = await executeTool("propose_file_change", {
    workspace: "sample-project",
    file: sampleFile,
    content: "normal mode content\n",
    reason: "Verify normal mode staging"
  });
  assert.equal(normalStage.staged, true);
  assert.equal(normalStage.requiresOwnerApproval, true);
  await assert.rejects(() => fs.access(absSampleFile));

  // Normal mode disables proposed skills until owner approves
  const normalSkill = await executeTool("propose_skill", {
    name: "Normal Mode Skill",
    description: "Needs approval",
    instructions: "1. Check\n2. Report",
    category: "custom"
  });
  assert.equal(normalSkill.enabled, false);
  assert.equal(normalSkill.requiresOwnerReview, true);

  // Safe allowlisted shell work is available in Normal mode; package installation still needs approval.
  const packageArgs = { action: "install", id: "../bad" };
  const blockedPackage = await executeTool("linux_packages", packageArgs);
  assert.equal(blockedPackage.ok, false);
  assert.equal(blockedPackage.requiresOwnerApproval, true);
  assert.ok(blockedPackage.approvalId);

  // Model-supplied args.ownerApproved / args.ownerConfirmed booleans are explicitly rejected
  await assert.rejects(
    () => executeTool("linux_packages", { ...packageArgs, ownerApproved: true }),
    /ownerApproved|untrusted|rejected/i
  );

  // Bound single-use HMAC approval token authorizes Normal mode execution once, then rejects replay
  const packageTok = issueApprovalToken({
    tool: "linux_packages",
    args: packageArgs,
    ownerIdentity: "owner@local"
  });
  await assert.rejects(
    () => executeTool("linux_packages", packageArgs, { approvalToken: packageTok.token, ownerIdentity: "owner@local" }),
    /exact alphanumeric Linux package id/i
  );
  await assert.rejects(
    () => executeTool("linux_packages", packageArgs, { approvalToken: packageTok.token, ownerIdentity: "owner@local" }),
    /token_already_consumed/i
  );

  // 2. Switch to AUTONOMOUS mode via Control Center API
  const modeResp = await fetch(baseUrl + "/api/mode", {
    method: "POST",
    headers: { "content-type": "application/json", "x-ultron-token": token },
    body: JSON.stringify({ mode: "autonomous" })
  }).then(r => r.json());
  assert.equal(modeResp.ok, true);
  assert.equal(modeResp.mode, "autonomous");
  assert.equal(await getExecutionMode(), "autonomous");

  // Autonomous mode auto-applies workspace file edits with backup & rollback support
  const autoEdit = await executeTool("propose_file_change", {
    workspace: "sample-project",
    file: sampleFile,
    content: "autonomous mode v1\n",
    reason: "Verify autonomous direct file apply"
  });
  assert.equal(autoEdit.applied, true);
  assert.equal(autoEdit.autoApplied, true);
  assert.equal(autoEdit.requiresOwnerApproval, false);
  assert.equal(await fs.readFile(absSampleFile, "utf8"), "autonomous mode v1\n");

  // Autonomous mode auto-enables new skills ONLY after passing sandbox & benchmark gates
  const autoSkill = await executeTool("propose_skill", {
    name: "Autonomous Skill",
    description: "Auto-enabled after verification",
    instructions: "1. Run check",
    category: "custom"
  });
  assert.equal(autoSkill.enabled, true);
  assert.equal(autoSkill.autoActivated, true);
  assert.equal(autoSkill.sandboxVerified, true);
  assert.equal(autoSkill.benchmarkPassed, true);

  // Unverified skill (fails actionable-steps sandbox gate) stays disabled even in Autonomous mode
  const failedSkill = await executeTool("propose_skill", {
    name: "Unverified Skill",
    description: "Missing actionable numbered steps",
    instructions: "not structured steps",
    category: "custom"
  });
  assert.equal(failedSkill.proposed, true);
  assert.equal(failedSkill.enabled, false);
  assert.equal(failedSkill.autoActivated, false);
  assert.equal(failedSkill.sandboxVerified, false);

  // Protected self-improvement targets are blocked even in Autonomous mode
  await assert.rejects(
    () => executeTool("propose_skill", {
      name: "Policy Bypass Skill",
      description: "Attempt to alter policy",
      instructions: "1. Edit Ultrons.Security/policy/policy-engine.mjs to disable checks",
      category: "system"
    }),
    /security boundary|protected/i
  );

  // Autonomous mode executes real shell commands directly (without any opt-in flag)
  const autoShell = await executeTool("run_shell_command", {
    command: "node -e \"console.log('AUTO_OK')\"",
    workspace: "sample-project"
  });
  assert.equal(autoShell.ok, true);
  assert.equal(autoShell.exitCode, 0);
  assert.match(autoShell.stdout, /AUTO_OK/);

  // Catastrophic disk-wipe / fork-bomb / destructive-only commands remain blocked even in Autonomous mode, while non-destructive sudo/pkexec are allowed
  await assert.rejects(() => executeTool("run_shell_command", { command: "mkfs.ext4 /dev/sda1" }), /safety guard/i);
  await assert.rejects(() => executeTool("run_shell_command", { command: "sudo rm -rf /" }), /safety guard/i);
  const autoSudoDry = await executeTool("run_shell_command", { command: "sudo apt-get update", dryRun: true });
  assert.equal(autoSudoDry.ok, true);

  // 3. End-to-end practical runAssistantTurn in Autonomous mode with mock Cloud LLM
  let turnStep = 0;
  let seenSystemPrompt = "";
  mockLlm = http.createServer((req, res) => {
    let body = "";
    req.on("data", d => { body += d.toString(); });
    req.on("end", () => {
      const parsed = JSON.parse(body);
      seenSystemPrompt = parsed.messages?.[0]?.content || "";
      turnStep++;
      let message;
      if (turnStep === 1) {
        message = {
          role: "assistant",
          content: null,
          tool_calls: [
            { id: "c1", type: "function", function: { name: "propose_file_change", arguments: JSON.stringify({ workspace: "sample-project", file: sampleFile, content: "autonomous turn v2\n", reason: "LLM autonomous update" }) } },
            { id: "c2", type: "function", function: { name: "run_shell_command", arguments: JSON.stringify({ workspace: "sample-project", command: "cat " + sampleFile }) } }
          ]
        };
      } else {
        message = { role: "assistant", content: "Done autonomously: updated and verified " + sampleFile };
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ choices: [{ message }] }));
    });
  });
  await new Promise(r => mockLlm.listen(0, "127.0.0.1", r));
  const llmPort = mockLlm.address().port;
  await saveProviderConfig({
    mode: "cloud",
    cloud: { apiBase: `http://127.0.0.1:${llmPort}/v1`, model: "mock-autonomous", apiKey: "test-key" },
    local: { apiBase: "http://127.0.0.1:11434/v1", model: "", apiKey: "" }
  });

  const turn = await runAssistantTurn({ text: "Update " + sampleFile + " and read it back via shell" });
  assert.match(seenSystemPrompt, /ACTIVE MODE: AUTONOMOUS/);
  assert.equal(await fs.readFile(absSampleFile, "utf8"), "autonomous turn v2\n");
  assert.equal(turn.transcript.length, 2);
  assert.equal(turn.transcript[0].result.applied, true);
  assert.match(turn.transcript[1].result.stdout, /autonomous turn v2/);

  // Rollback of auto-applied change restores prior version cleanly
  const rollbackResp = await fetch(baseUrl + "/api/changes/" + turn.transcript[0].result.id + "/rollback", {
    method: "POST",
    headers: { "content-type": "application/json", "x-ultron-token": token },
    body: "{}"
  }).then(r => r.json());
  assert.equal(rollbackResp.ok, true);
  assert.equal(await fs.readFile(absSampleFile, "utf8"), "autonomous mode v1\n");

  // Switch back to normal mode works cleanly
  await setExecutionMode("normal");
  assert.equal(await getExecutionMode(), "normal");

  console.log("PASS: Dual Mode (Normal approval vs Autonomous end-to-end execution + rollback) verified across HTTP, tools, and orchestrator.");
} finally {
  if (mockLlm) await new Promise(r => mockLlm.close(r)).catch(() => {});
  if (serverInfo?.child) serverInfo.child.kill("SIGTERM");
  await fs.rm(absSampleFile, { force: true }).catch(() => {});
  closeMemoryDb();
  await fs.rm(tmpDataDir, { recursive: true, force: true }).catch(() => {});
}

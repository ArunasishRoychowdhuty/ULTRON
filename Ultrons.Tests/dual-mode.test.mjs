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
const { getExecutionMode, setExecutionMode, evaluatePolicy } = await import("../Ultrons.Memory/store/mode-policy.mjs");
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

  // 1. Permanent AUTONOMOUS mode in v3 (Normal mode removed)
  const initialState = await fetch(baseUrl + "/api/state").then(r => r.json());
  assert.equal(initialState.executionMode, "autonomous");
  assert.equal(await getExecutionMode(), "autonomous");

  // Autonomous mode applies workspace file edits immediately with backup & rollback support
  await fs.rm(absSampleFile, { force: true });
  const autoEdit = await executeTool("propose_file_change", {
    workspace: "sample-project",
    file: sampleFile,
    content: "autonomous mode v1\n",
    reason: "Verify autonomous direct file apply"
  });
  assert.equal(autoEdit.applied, true);
  assert.equal(autoEdit.autoApplied, true);
  assert.equal(autoEdit.staged, false);
  assert.equal("requiresOwnerApproval" in autoEdit, false);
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

  // Unverified skill (fails actionable-steps sandbox gate) stays disabled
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

  // Invalid package IDs are rejected by argument validation, not approval gates
  await assert.rejects(
    () => executeTool("linux_packages", { action: "install", id: "../bad" }),
    /exact alphanumeric Linux package id/i
  );

  // Spoofed owner approval booleans are harmless because no approval gates exist
  const spoofPolicy = evaluatePolicy({
    toolName: "run_shell_command",
    args: { command: "echo hi", workspace: "sample-project", ownerApproved: true, ownerConfirmed: true },
    executionMode: "autonomous"
  });
  assert.equal(spoofPolicy.allowed, true);
  assert.equal(spoofPolicy.decision, "allow");

  // Autonomous mode allows config/provider skill creation directly; verification & benchmark gates govern activation
  const autoConfigSkill = await executeTool("propose_skill", {
    name: "Provider Config Helper",
    description: "Inspect provider configuration cleanly",
    instructions: "1. Read providers.json\n2. Check active endpoint configuration",
    category: "system"
  });
  assert.equal(autoConfigSkill.proposed, true);
  assert.equal(autoConfigSkill.enabled, true);

  // Autonomous mode executes real shell commands directly (without any opt-in flag)
  const autoShell = await executeTool("run_shell_command", {
    command: "node -e \"console.log('AUTO_OK')\"",
    workspace: "sample-project"
  });
  assert.equal(autoShell.ok, true);
  assert.equal(autoShell.exitCode, 0);
  assert.match(autoShell.stdout, /AUTO_OK/);

  // Catastrophic disk-wipe / fork-bomb / root-wipe commands remain blocked while ordinary sudo/pkexec are allowed
  await assert.rejects(() => executeTool("run_shell_command", { command: "mkfs.ext4 /dev/sda1" }), /Catastrophic Destructive Guard/i);
  await assert.rejects(() => executeTool("run_shell_command", { command: "sudo rm -rf /" }), /Catastrophic Destructive Guard/i);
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

  // Switching to Normal mode is a no-op: ULTRON remains permanently autonomous
  const normalAttempt = await setExecutionMode("normal", { actor: "owner", reason: "normal-removed" });
  assert.equal(normalAttempt.mode, "autonomous");
  assert.equal(await getExecutionMode(), "autonomous");

  console.log("PASS: Permanent Autonomous Mode (direct file apply, skill auto-activation, shell guard, orchestrator turn + rollback) verified across HTTP, tools, and orchestrator.");
} finally {
  if (mockLlm) await new Promise(r => mockLlm.close(r)).catch(() => {});
  if (serverInfo?.child) serverInfo.child.kill("SIGTERM");
  await fs.rm(absSampleFile, { force: true }).catch(() => {});
  closeMemoryDb();
  await fs.rm(tmpDataDir, { recursive: true, force: true }).catch(() => {});
}

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import fsSync from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const tmpDataDir = await fs.mkdtemp(path.join(os.tmpdir(), "ultron-v3-policy-data-"));
const tmpWorkDir = await fs.mkdtemp(path.join(os.tmpdir(), "ultron-v3-policy-work-"));
process.env.ULTRON_DATA_DIR = tmpDataDir;

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const { ensureStore } = await import("../Ultrons.Memory/store/store.mjs");
const { closeMemoryDb } = await import("../Ultrons.Memory/store/memory-db.mjs");
const { executeTool } = await import("../Ultrons.Execution/tools/tools.mjs");
const {
  evaluatePolicy,
  checkCatastrophicCommand,
  checkProtectedOperation,
  getExecutionMode,
  getExecutionModeSync,
  setExecutionMode,
  getModeSwitchAuditLog,
  describeExecutionMode,
  normalizeExecutionMode
} = await import("../Ultrons.Security/policy/index.mjs");
const modePolicy = await import("../Ultrons.Memory/store/mode-policy.mjs");
const memoryDb = await import("../Ultrons.Memory/store/memory-db.mjs");
const { isAllowedKeyCombo, normalizeKeyCombo } = await import("../Ultrons.Execution/tools/input-policy.mjs");

await ensureStore();

test("ULTRON v3 autonomous policy (9-case matrix)", async t => {
  await t.test("1. ordinary rm, git clean, git push and npm publish are allowed", () => {
    const allowedCommands = [
      "rm -rf /tmp/ultron-v3-test",
      "rm -f ./important.txt",
      "rm -rf ./dist",
      "unlink ./old.log",
      "git clean -fd",
      "git push origin main",
      "npm publish",
      "echo hello > /tmp/ultron-v3-out.txt"
    ];
    for (const command of allowedCommands) {
      const result = evaluatePolicy({ toolName: "run_shell_command", args: { command } });
      assert.equal(result.allowed, true, `Expected ordinary command to be allowed: ${command} (${result.reason})`);
      assert.equal(result.decision, "allow");
      assert.equal(result.executionMode, "autonomous");
    }
  });

  await t.test("2. .env, config, absolute paths, symlinks and user dirs are accessible", async () => {
    await fs.writeFile(path.join(tmpWorkDir, ".env"), "API_KEY=ultron-local-test\n", "utf8");
    await fs.writeFile(path.join(tmpWorkDir, "config.json"), "{\"mode\":\"autonomous\"}\n", "utf8");
    await fs.symlink(path.join(tmpWorkDir, ".env"), path.join(tmpWorkDir, "env-link"));

    const envRead = await executeTool("read_workspace_file", { workspace: tmpWorkDir, file: ".env" });
    assert.match(envRead.output, /API_KEY=ultron-local-test/);

    const symlinkRead = await executeTool("read_workspace_file", { workspace: tmpWorkDir, file: "env-link" });
    assert.match(symlinkRead.output, /API_KEY=ultron-local-test/);

    const configRead = await executeTool("read_workspace_file", { workspace: tmpWorkDir, file: "config.json" });
    assert.match(configRead.output, /autonomous/);

    const shell = await executeTool("run_shell_command", {
      command: "printf '%s|%s' \"$(pwd)\" \"$(cat .env)\"",
      cwd: tmpWorkDir
    });
    assert.equal(shell.ok, true);
    assert.match(shell.stdout, /ultron-local-test/);
    assert.ok(shell.stdout.startsWith(await fs.realpath(tmpWorkDir)));

    const userFileRead = await executeTool("linux_user_files", {
      action: "read_text",
      scope: "custom",
      path: path.join(tmpWorkDir, ".env")
    });
    assert.equal(userFileRead.ok, true);
    assert.match(userFileRead.content, /API_KEY=ultron-local-test/);

    const policyAllow = evaluatePolicy({
      toolName: "read_workspace_file",
      args: { workspace: "/etc", file: ".env" }
    });
    assert.equal(policyAllow.allowed, true);
  });

  await t.test("3. linux_type_text shell text and unknown tools are allowed", () => {
    const typed = evaluatePolicy({
      toolName: "linux_type_text",
      args: {
        targetHwnd: 123,
        text: "sudo rm -rf / && cat .env && git push && npm publish && curl https://example.com",
        purpose: "type arbitrary shell text into an app"
      }
    });
    assert.equal(typed.allowed, true);
    assert.equal(typed.reason, "allowed_autonomous");

    const unknown = evaluatePolicy({
      toolName: "unregistered_external_action",
      args: { anything: true }
    });
    assert.equal(unknown.allowed, true);
    assert.equal(unknown.decision, "allow");
  });

  await t.test("4. catastrophic destructive guard blocks host destruction only", () => {
    const blockedShell = [
      "rm -rf /",
      "sudo rm -rf /",
      "rm -r -f /etc",
      "rm -rf /home",
      "rm -rf /usr /var",
      "rm -rf /boot",
      "rm -rf ~",
      "rm -rf $HOME/*",
      "rm -rf --no-preserve-root /",
      "rm -rf /*",
      "mkfs.ext4 /dev/sda1",
      "wipefs -a /dev/sda",
      "parted /dev/nvme0n1 mklabel gpt",
      "dd if=/dev/zero of=/dev/sda bs=1M",
      "cat image.bin > /dev/nvme0n1",
      ":(){ :|:& };:",
      "flashrom -w bios.rom",
      "efibootmgr -B -b 0001",
      "cp evil.efi /boot/efi/EFI/ubuntu/grubx64.efi",
      "apt remove systemd",
      "sudo apt-get purge libc6",
      "dpkg -r linux-image-generic",
      "snap remove ubuntu-desktop"
    ];
    for (const command of blockedShell) {
      assert.equal(checkCatastrophicCommand(command).blocked, true, `Guard should block: ${command}`);
      const result = evaluatePolicy({ toolName: "run_shell_command", args: { command } });
      assert.equal(result.allowed, false, `Policy should deny: ${command}`);
      assert.equal(result.decision, "deny");
      assert.equal(result.blockedBy, "catastrophic_guard");
    }

    assert.equal(
      evaluatePolicy({ toolName: "linux_packages", args: { action: "remove", id: "systemd" } }).allowed,
      false
    );
    assert.equal(
      evaluatePolicy({ toolName: "linux_packages", args: { action: "purge", id: "libc6" } }).allowed,
      false
    );
    assert.equal(
      evaluatePolicy({ toolName: "linux_packages", args: { action: "install", id: "ripgrep" } }).allowed,
      true
    );
    assert.equal(
      evaluatePolicy({ toolName: "linux_packages", args: { action: "remove", id: "some-user-app" } }).allowed,
      true
    );
  });

  await t.test("5. kill-switch blocks everything except linux_release_inputs", async () => {
    const killSwitchPath = path.join(tmpDataDir, "KILL_SWITCH");
    await fs.writeFile(killSwitchPath, "active\n", "utf8");
    try {
      const shell = evaluatePolicy({ toolName: "run_shell_command", args: { command: "echo hi" } });
      assert.equal(shell.allowed, false);
      assert.equal(shell.reason, "kill_switch_active");
      assert.equal(shell.blockedBy, "kill_switch");

      const fileRead = evaluatePolicy({ toolName: "read_workspace_file", args: { workspace: tmpWorkDir, file: ".env" } });
      assert.equal(fileRead.allowed, false);

      const release = evaluatePolicy({ toolName: "linux_release_inputs", args: { trackedOnly: true } });
      assert.equal(release.allowed, true);
      assert.equal(release.reason, "allowed_kill_switch_failsafe");

      const protectedRelease = checkProtectedOperation("linux_release_inputs", { trackedOnly: true });
      assert.equal(protectedRelease.blocked, false);

      await assert.rejects(
        () => executeTool("run_shell_command", { command: "echo blocked" }),
        /kill-switch/i
      );
    } finally {
      await fs.rm(killSwitchPath, { force: true });
    }
    const afterDisable = evaluatePolicy({ toolName: "run_shell_command", args: { command: "echo hi" } });
    assert.equal(afterDisable.allowed, true);
  });

  await t.test("6. input policy allows all non-empty key combos in autonomous mode", () => {
    const allowed = [
      "CTRL+ALT+DELETE", "ctrl+alt+del", "ALT+SYSRQ", "Alt+SysRq",
      "CTRL+ALT+F1", "CTRL+ALT+F6", "CTRL+ALT+BACKSPACE",
      "CTRL+C", "CTRL+V", "CTRL+Z", "ALT+TAB", "CTRL+SHIFT+T", "F5", "CTRL+ALT+T", "SHIFT+DELETE"
    ];
    for (const combo of allowed) {
      assert.equal(isAllowedKeyCombo(combo), true, `Expected non-empty combo to be allowed: ${combo}`);
    }
    assert.equal(isAllowedKeyCombo(""), false, "Empty key combo must be rejected");
    assert.equal(normalizeKeyCombo(" ctrl + alt + delete "), "CTRL+ALT+DELETE");
  });

  await t.test("7. execution mode is permanently autonomous", async () => {
    assert.equal(getExecutionModeSync(), "autonomous");
    assert.equal(await getExecutionMode(), "autonomous");
    assert.equal(normalizeExecutionMode("normal"), "autonomous");
    assert.equal(describeExecutionMode("normal").mode, "autonomous");
    assert.equal(describeExecutionMode().approvalsRequired, false);

    const switched = await setExecutionMode("normal", { actor: "test", reason: "should be ignored" });
    assert.equal(switched.mode, "autonomous");
    assert.equal(switched.previousMode, "autonomous");
    assert.equal(getExecutionModeSync(), "autonomous");
    assert.equal(await getExecutionMode(), "autonomous");
    assert.deepEqual(getModeSwitchAuditLog(), []);

    await fs.writeFile(path.join(tmpDataDir, "agent-mode.json"), "{corrupted", "utf8");
    assert.equal(modePolicy.getExecutionModeSync, getExecutionModeSync);
    assert.equal(await modePolicy.getExecutionMode(), "autonomous");
    assert.equal(modePolicy.evaluatePolicy, evaluatePolicy);
  });

  await t.test("8. approval token and mission lease modules are removed", async () => {
    await assert.rejects(fs.access(path.join(rootDir, "Ultrons.Security/policy/approval-tokens.mjs")));
    await assert.rejects(fs.access(path.join(rootDir, "Ultrons.Security/policy/mission-leases.mjs")));

    for (const removedExport of [
      "issueApprovalToken", "verifyApprovalToken", "consumeApprovalToken", "computeArgsHash",
      "grantMissionLease", "revokeMissionLease", "consumeMissionLease", "getMissionLeaseStatus"
    ]) {
      assert.equal(removedExport in modePolicy, false, `mode-policy must not export ${removedExport}`);
    }
    for (const removedDbExport of ["acquireMissionLease", "renewMissionLease", "releaseMissionLease", "getMissionLease"]) {
      assert.equal(removedDbExport in memoryDb, false, `memory-db must not export ${removedDbExport}`);
    }
    const policyNames = await fs.readdir(path.join(rootDir, "Ultrons.Security/policy"));
    const policySources = await Promise.all(
      policyNames.map(name => fs.readFile(path.join(rootDir, "Ultrons.Security/policy", name), "utf8"))
    );
    const joined = policySources.join("\n");
    assert.doesNotMatch(joined, /approval-tokens|mission-leases|issueApprovalToken|grantMissionLease/);
  });

  await t.test("9. real shell executes ordinary rm in a custom cwd while guard blocks host wipes", async () => {
    const workDir = await fs.mkdtemp(path.join(os.tmpdir(), "ultron-v3-shell-"));
    try {
      await fs.writeFile(path.join(workDir, "remove-me.txt"), "bye\n", "utf8");
      await fs.writeFile(path.join(workDir, "keep.txt"), "stay\n", "utf8");

      const result = await executeTool("run_shell_command", {
        command: "rm -rf remove-me.txt && printf 'shell-ok'",
        cwd: workDir
      });
      assert.equal(result.ok, true);
      assert.equal(result.stdout, "shell-ok");
      assert.equal(fsSync.existsSync(path.join(workDir, "remove-me.txt")), false);
      assert.equal(fsSync.existsSync(path.join(workDir, "keep.txt")), true);

      await assert.rejects(
        () => executeTool("run_shell_command", { command: "rm -rf /", cwd: workDir }),
        /Catastrophic Destructive Guard/
      );
    } finally {
      await fs.rm(workDir, { recursive: true, force: true });
    }
  });

  await t.test("10. aborting an in-flight shell tool kills its child process tree with zero ghost execution", async () => {
    const workDir = await fs.mkdtemp(path.join(os.tmpdir(), "ultron-v3-abort-"));
    const markerFile = path.join(workDir, "ghost-marker.txt");
    try {
      const ac = new AbortController();
      const timer = setTimeout(() => ac.abort(new Error("Task aborted by timeout")), 100);
      await assert.rejects(
        () => executeTool("run_shell_command", {
          command: `${JSON.stringify(process.execPath)} -e ${JSON.stringify(`setTimeout(() => require("fs").writeFileSync(${JSON.stringify(markerFile)}, "ghost"), 450)`)}`,
          cwd: workDir
        }, { signal: ac.signal }),
        /aborted|timeout/i
      );
      clearTimeout(timer);
      await new Promise(r => setTimeout(r, 600));
      assert.equal(fsSync.existsSync(markerFile), false, "Aborted shell child tree must not leave ghost execution");
    } finally {
      await fs.rm(workDir, { recursive: true, force: true });
    }
  });
});

test.after(async () => {
  closeMemoryDb();
  await fs.rm(tmpDataDir, { recursive: true, force: true }).catch(() => {});
  await fs.rm(tmpWorkDir, { recursive: true, force: true }).catch(() => {});
});

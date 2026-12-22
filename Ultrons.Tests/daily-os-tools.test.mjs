import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const tmpDataDir = await fs.mkdtemp(path.join(os.tmpdir(), "ultron-daily-os-data-"));
const prevDataDir = process.env.ULTRON_DATA_DIR;
process.env.ULTRON_DATA_DIR = tmpDataDir;

const { ensureStore } = await import("../Ultrons.Memory/store/store.mjs");
const { closeMemoryDb } = await import("../Ultrons.Memory/store/memory-db.mjs");
const { toolDefinitions, executeTool } = await import("../Ultrons.Execution/tools/tools.mjs");
const { LINUX_AGENT_TOOL_NAMES, selectCompactToolsForPrompt, isLinuxAgentIntent } = await import("../Ultrons.Brain/orchestrator/agents.mjs");
const { resolveCoreToolCall } = await import("../Ultrons.Brain/orchestrator/core-tools.mjs");
const {
  getUserFolderRoots,
  manageUserFiles,
  discoverInstalledApps,
  launchInstalledApp,
  manageLinuxProcesses,
  manageLinuxPackages,
  manageCliAnythingHub
} = await import("../Ultrons.Execution/system/daily-os-tools.mjs");

await ensureStore();

const liveRoots = await getUserFolderRoots();
assert.ok(liveRoots.desktop && liveRoots.downloads && liveRoots.documents, "Linux XDG user folder roots must resolve");

const tmpFolders = await fs.mkdtemp(path.join(os.tmpdir(), "ultron-user-folders-"));
const rootsOverride = {
  desktop: path.join(tmpFolders, "Desktop"),
  downloads: path.join(tmpFolders, "Downloads"),
  documents: path.join(tmpFolders, "Documents")
};
await Promise.all(Object.values(rootsOverride).map(p => fs.mkdir(p, { recursive: true })));

let childProc = null;
try {
  // 1. Registry + flexible launch_app + Bengali/English routing
  const toolNames = new Set(toolDefinitions.map(t => t.function?.name));
  for (const name of ["linux_user_files", "linux_installed_apps", "linux_processes", "linux_process_monitor", "linux_packages", "launch_app"]) {
    assert.ok(toolNames.has(name), "Missing registered tool: " + name);
    assert.ok(LINUX_AGENT_TOOL_NAMES.includes(name), "Missing Linux Agent tool: " + name);
  }
  const launchDef = toolDefinitions.find(t => t.function?.name === "launch_app");
  assert.equal(launchDef.function.parameters.properties.app.enum, undefined, "launch_app must not be locked to a 6-app enum");

  const fileTools = new Set(selectCompactToolsForPrompt("Downloads ফোল্ডারের ফাইল দেখাও").map(t => t.function.name));
  assert.ok(fileTools.has("linux_user_files"), "Bengali Downloads query must expose linux_user_files");
  const procTools = new Set(selectCompactToolsForPrompt("কোন প্রসেস বেশি র‍্যাম খাচ্ছে দেখাও").map(t => t.function.name));
  assert.ok(procTools.has("linux_processes"), "Bengali process monitor query must expose linux_processes");
  const backgroundTools = new Set(selectCompactToolsForPrompt("Watch duplicate OpenTTD and Photoshop processes in background every 15 seconds").map(t => t.function.name));
  assert.ok(backgroundTools.has("linux_process_monitor"), "Background duplicate monitoring intent must expose linux_process_monitor");
  const pkgTools = new Set(selectCompactToolsForPrompt("apt দিয়ে VLC ইনস্টল করো").map(t => t.function.name));
  assert.ok(pkgTools.has("linux_packages"), "Package query must expose linux_packages");
  assert.equal(isLinuxAgentIntent("show running processes and check downloads folder"), true);

  // 2. Desktop / Downloads / Documents file management + containment
  const realRoots = await getUserFolderRoots();
  assert.ok(realRoots.desktop && realRoots.downloads && realRoots.documents, "Known user folders must resolve");
  const realDesk = await executeTool("linux_user_files", { action: "list", scope: "desktop", limit: 3 });
  assert.equal(realDesk.ok, true, "Live Desktop listing must succeed cleanly");

  await manageUserFiles({ action: "mkdir", scope: "downloads", path: "reports" }, { rootsOverride });
  await fs.writeFile(path.join(rootsOverride.downloads, "reports", "draft.txt"), "ULTRON daily report", "utf8");
  const listRes = await manageUserFiles({ action: "list", scope: "downloads", path: "reports" }, { rootsOverride });
  assert.equal(listRes.count, 1);
  assert.equal(listRes.items[0].name, "draft.txt");

  const readRes = await manageUserFiles({ action: "read_text", scope: "downloads", path: "reports/draft.txt" }, { rootsOverride });
  assert.equal(readRes.content, "ULTRON daily report");

  await manageUserFiles({ action: "copy", scope: "downloads", path: "reports/draft.txt", destScope: "documents", destPath: "archive/draft-copy.txt" }, { rootsOverride });
  await manageUserFiles({ action: "rename", scope: "documents", path: "archive/draft-copy.txt", destPath: "final.txt" }, { rootsOverride });
  const docList = await manageUserFiles({ action: "list", scope: "documents", path: "archive" }, { rootsOverride });
  assert.deepEqual(docList.items.map(x => x.name), ["final.txt"]);

  await assert.rejects(
    () => manageUserFiles({ action: "copy", scope: "downloads", path: "reports/draft.txt", destScope: "documents", destPath: "archive/final.txt" }, { rootsOverride }),
    /already exists/i
  );
  await manageUserFiles({ action: "move", scope: "downloads", path: "reports/draft.txt", destScope: "desktop", destPath: "moved.txt" }, { rootsOverride });
  const desktopInfo = await manageUserFiles({ action: "info", scope: "desktop", path: "moved.txt" }, { rootsOverride });
  assert.equal(desktopInfo.type, "file");

  const trashDry = await manageUserFiles({ action: "trash", scope: "desktop", path: "moved.txt", dryRun: true }, { rootsOverride });
  assert.equal(trashDry.ok, true);
  assert.equal(trashDry.recycleBin, true);

  await assert.rejects(() => manageUserFiles({ action: "list", scope: "desktop", path: "../../Windows" }, { rootsOverride }), /escapes|'\.\.'|\.\./i);
  await fs.writeFile(path.join(rootsOverride.desktop, ".env"), "DAILY_OS_TEST=1\n", "utf8");
  const envRead = await manageUserFiles({ action: "read_text", scope: "desktop", path: ".env" }, { rootsOverride });
  assert.equal(envRead.content, "DAILY_OS_TEST=1\n", "Autonomous mode permits reading dotfiles and config files.");
  await assert.rejects(() => manageUserFiles({ action: "trash", scope: "desktop", path: "" }, { rootsOverride }), /required/i);

  // 3. Any installed Linux app discovery & safe dry-run launch beyond presets
  const discovered = await executeTool("linux_installed_apps", { limit: 60 });
  assert.equal(discovered.ok, true);
  assert.ok(!discovered.apps.some(a => /\buninstall\b/i.test(a.name)), "Uninstall shortcuts must be filtered out");
  if (discovered.totalDiscovered > 0) {
    const sampleApp = discovered.apps[0];
    const dryLaunch = await executeTool("launch_app", { app: sampleApp.name, dryRun: true });
    assert.equal(dryLaunch.ok, true);
    assert.equal(dryLaunch.dryRun, true);
  }
  const gimpDry = await launchInstalledApp({ app: "gimp", dryRun: true });
  assert.equal(gimpDry.ok, true);
  assert.equal(gimpDry.executable, "gimp");
  await assert.rejects(() => launchInstalledApp({ app: "https://example.com/evil.desktop" }), /No installed application/i);
  await assert.rejects(() => launchInstalledApp({ app: "x" }), /at least 2 characters/i);
  await assert.rejects(() => launchInstalledApp({ app: "zzzz-not-installed-app" }), /No installed application/i);

  // 4. Linux process monitoring + protection + safe stop
  const procList = await executeTool("linux_processes", { action: "list", sortBy: "memory", limit: 20 });
  assert.equal(procList.ok, true);
  assert.ok(procList.processes.length > 0);
  await assert.rejects(() => manageLinuxProcesses({ action: "stop", pid: process.pid, purpose: "Self test" }), /protected/i);
  await assert.rejects(() => manageLinuxProcesses({ action: "stop", pid: 1, purpose: "Init protection test" }), /protected/i);

  childProc = spawn(process.execPath, ["-e", "setTimeout(() => {}, 30000)"], { stdio: "ignore" });
  await new Promise(resolve => childProc.once("spawn", resolve));
  const dryStop = await executeTool("linux_processes", { action: "stop", pid: childProc.pid, purpose: "Verify dry-run process stop", dryRun: true });
  assert.equal(dryStop.ok, true);
  assert.equal(dryStop.dryRun, true);
  const stopArgs = { action: "stop", pid: childProc.pid, force: true, purpose: "Clean up test worker" };
  const stopped = await executeTool("linux_processes", stopArgs);
  assert.equal(stopped.ok, true, "Autonomous mode stops processes without approval gates.");
  assert.equal(stopped.exited, true);

  // 5. Linux APT / dpkg-query / Snap package manager + L5 uninstall block + dry-run install
  const mappedPkgSearch = resolveCoreToolCall("linux_app", { action: "pkg_search", query: "vlc" });
  assert.equal(mappedPkgSearch.toolName, "linux_packages");
  assert.equal(mappedPkgSearch.args.action, "search");
  assert.equal(mappedPkgSearch.args.query, "vlc");
  const mappedPkgInstall = resolveCoreToolCall("linux_app", { action: "pkg_install", id: "vlc", manager: "snap" });
  assert.equal(mappedPkgInstall.toolName, "linux_packages");
  assert.equal(mappedPkgInstall.args.action, "install");
  assert.equal(mappedPkgInstall.args.manager, "snap");
  assert.equal(mappedPkgInstall.args.id, "vlc");

  const pkgStatus = await executeTool("linux_packages", { action: "status" });
  assert.equal(pkgStatus.ok, true, "APT status should succeed on Ubuntu/Debian");
  assert.equal(pkgStatus.installed, true);
  const livePkgList = await executeTool("linux_packages", { action: "list", query: "bash", limit: 5 });
  assert.equal(livePkgList.ok, true, "dpkg-query package list should succeed cleanly");
  assert.ok(livePkgList.count >= 1);

  const pkgInstallDry = await executeTool("linux_packages", { action: "install", id: "vlc", dryRun: true });
  assert.equal(pkgInstallDry.ok, true);
  assert.equal(pkgInstallDry.backend, "linux-pkexec-apt");
  const snapInstallDry = await executeTool("linux_packages", { action: "install", manager: "snap", id: "vlc", dryRun: true });
  assert.equal(snapInstallDry.ok, true);
  assert.equal(snapInstallDry.backend, "linux-pkexec-snap");
  const openStoreDry = await executeTool("linux_packages", { action: "open_store", id: "vlc", dryRun: true });
  assert.equal(openStoreDry.ok, true);
  assert.equal(openStoreDry.backend, "snap-store");
  const uninstallDry = await manageLinuxPackages({ action: "uninstall", id: "vlc", dryRun: true });
  assert.equal(uninstallDry.ok, true, "Autonomous mode permits ordinary package removal.");
  assert.equal(uninstallDry.dryRun, true);
  await assert.rejects(
    () => executeTool("linux_packages", { action: "uninstall", id: "libc6", dryRun: true }),
    /Catastrophic Destructive Guard/i
  );
  await assert.rejects(() => manageLinuxPackages({ action: "install", id: "foo && bash" }), /package id/i);

  // 6. CLI-Anything / cli-hub integration + safe local harness discovery & install guard
  assert.ok(toolNames.has("linux_cli_hub"), "linux_cli_hub must be registered");
  assert.ok(LINUX_AGENT_TOOL_NAMES.includes("linux_cli_hub"), "linux_cli_hub must be offered to Linux Agent");
  const cliTools = new Set(selectCompactToolsForPrompt("CLI-Anything দিয়ে shotcut খোঁজো").map(t => t.function.name));
  assert.ok(cliTools.has("linux_cli_hub"), "CLI-Anything query must expose linux_cli_hub");

  const cliStatus = await executeTool("linux_cli_hub", { action: "status" });
  assert.equal(typeof cliStatus.ok, "boolean");
  assert.equal(typeof cliStatus.repoExists, "boolean");
  assert.equal(typeof cliStatus.cliHubInstalled, "boolean");
  assert.equal(typeof cliStatus.localHarnessCount, "number");

  // Use a deterministic temporary CLI-Anything fixture instead of assuming the
  // GitHub-hosted runner already has the owner's cloned repository and cli-hub.
  const cliFixtureRoot = path.join(tmpFolders, "cli-anything-fixture");
  const cliFixtureExe = path.join(tmpFolders, "cli-hub-fixture.exe");
  const cliFixturePython = path.join(tmpFolders, "python-fixture.exe");
  const harnessNames = ["shotcut", "gimp", ...Array.from({ length: 19 }, (_, i) => "fixture-tool-" + String(i + 1).padStart(2, "0"))];
  await fs.mkdir(cliFixtureRoot, { recursive: true });
  await fs.writeFile(cliFixtureExe, "test-only executable placeholder", "utf8");
  await fs.writeFile(cliFixturePython, "test-only executable placeholder", "utf8");
  for (const harnessName of harnessNames) {
    const harnessDir = path.join(cliFixtureRoot, harnessName, "agent-harness");
    await fs.mkdir(harnessDir, { recursive: true });
    await fs.writeFile(path.join(harnessDir, "pyproject.toml"), "[project]\nname = \"" + harnessName + "\"\nversion = \"0.0.1\"\n", "utf8");
  }
  await fs.writeFile(path.join(cliFixtureRoot, "registry.json"), JSON.stringify({
    clis: [
      { name: "shotcut", display_name: "Shotcut", description: "video editor" },
      { name: "gimp", display_name: "GIMP", description: "image editor" },
      { name: "fixture-video", display_name: "Fixture Video", description: "video processing tool" }
    ]
  }), "utf8");
  const cliPaths = { integrationRoot: cliFixtureRoot, cliHubExe: cliFixtureExe, cliHubPython: cliFixturePython };
  const fixtureStatus = await manageCliAnythingHub({ action: "status" }, cliPaths);
  assert.equal(fixtureStatus.ok, true);
  assert.equal(fixtureStatus.repoExists, true);
  assert.equal(fixtureStatus.cliHubInstalled, true);
  assert.ok(fixtureStatus.localHarnessCount > 20);
  const localHarnesses = await manageCliAnythingHub({ action: "local_harnesses", limit: 100 }, cliPaths);
  assert.ok(localHarnesses.harnesses.some(h => h.name === "shotcut"));
  assert.ok(localHarnesses.harnesses.some(h => h.name === "gimp"));
  const cliSearch = await manageCliAnythingHub({ action: "search", query: "video", limit: 5 }, cliPaths);
  assert.equal(cliSearch.ok, true);
  assert.ok(cliSearch.count >= 1);
  const cliInfo = await manageCliAnythingHub({ action: "info", name: "shotcut" }, cliPaths);
  assert.equal(cliInfo.ok, true);
  assert.equal(cliInfo.hasLocalHarness, true);
  const cliInstallDry = await manageCliAnythingHub({ action: "install", name: "shotcut", dryRun: true }, cliPaths);
  assert.equal(cliInstallDry.ok, true);
  assert.equal(cliInstallDry.dryRun, true);
  await assert.rejects(() => executeTool("linux_cli_hub", { action: "install", name: "../bad", dryRun: true }), /alphanumeric harness name/i);

  // 7. Kill-switch halts mutating actions
  await fs.writeFile(path.join(tmpDataDir, "KILL_SWITCH"), "ACTIVE", "utf8");
  await assert.rejects(() => manageUserFiles({ action: "mkdir", scope: "desktop", path: "ks" }, { rootsOverride }), /kill-switch/i);
  await assert.rejects(() => launchInstalledApp({ app: "editor", dryRun: true }), /kill-switch/i);
  await assert.rejects(() => manageLinuxPackages({ action: "install", id: "vlc", dryRun: true }), /kill-switch/i);
  await assert.rejects(() => executeTool("linux_cli_hub", { action: "install", name: "shotcut", dryRun: true }), /kill-switch/i);

  console.log("PASS: user folders (Desktop/Downloads/Documents), installed apps + safe launch, process monitor/stop, apt/snap packages, and CLI-Anything verified.");
} finally {
  if (childProc && childProc.exitCode === null) {
    try { childProc.kill(); } catch {}
  }
  closeMemoryDb();
  if (prevDataDir === undefined) delete process.env.ULTRON_DATA_DIR;
  else process.env.ULTRON_DATA_DIR = prevDataDir;
  await fs.rm(tmpFolders, { recursive: true, force: true }).catch(() => {});
  await fs.rm(tmpDataDir, { recursive: true, force: true }).catch(() => {});
}

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const tmpDataDir = await fs.mkdtemp(path.join(os.tmpdir(), "ultron-daily-os-data-"));
const prevDataDir = process.env.ULTRON_DATA_DIR;
process.env.ULTRON_DATA_DIR = tmpDataDir;

const { ensureStore } = await import("../ultron-core/ultron-memory/store.mjs");
const { closeMemoryDb } = await import("../ultron-core/ultron-memory/memory-db.mjs");
const { toolDefinitions, executeTool } = await import("../ultron-core/ultron-tools/tools.mjs");
const { WINDOWS_AGENT_TOOL_NAMES, selectCompactToolsForPrompt, isWindowsAgentIntent } = await import("../ultron-core/ultron-orchestrator/agents.mjs");
const { resolveCoreToolCall } = await import("../ultron-core/ultron-orchestrator/core-tools.mjs");
const {
  getUserFolderRoots,
  manageUserFiles,
  discoverInstalledApps,
  launchInstalledApp,
  manageWindowsProcesses,
  parseWingetTable,
  parseWingetShowDetails,
  describeWingetExitCode,
  manageWingetApps,
  manageCliAnythingHub
} = await import("../ultron-core/ultron-system/daily-os-tools.mjs");

await ensureStore();

assert.match(
  describeWingetExitCode(2316632080),
  /no installer is applicable.*requested install scope/i,
  "WinGet 0x8A150010 must be translated into a useful scope/applicability reason"
);
assert.match(
  describeWingetExitCode(0x8A150106),
  /insufficient memory/i,
  "WinGet insufficient-memory errors must be actionable"
);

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
  for (const name of ["windows_user_files", "windows_installed_apps", "windows_processes", "windows_process_monitor", "windows_winget", "launch_app"]) {
    assert.ok(toolNames.has(name), "Missing registered tool: " + name);
    assert.ok(WINDOWS_AGENT_TOOL_NAMES.includes(name), "Missing Windows Agent tool: " + name);
  }
  const launchDef = toolDefinitions.find(t => t.function?.name === "launch_app");
  assert.equal(launchDef.function.parameters.properties.app.enum, undefined, "launch_app must not be locked to a 6-app enum");

  const fileTools = new Set(selectCompactToolsForPrompt("Downloads ফোল্ডারের ফাইল দেখাও").map(t => t.function.name));
  assert.ok(fileTools.has("windows_user_files"), "Bengali Downloads query must expose windows_user_files");
  const procTools = new Set(selectCompactToolsForPrompt("কোন প্রসেস বেশি র‍্যাম খাচ্ছে দেখাও").map(t => t.function.name));
  assert.ok(procTools.has("windows_processes"), "Bengali process monitor query must expose windows_processes");
  const backgroundTools = new Set(selectCompactToolsForPrompt("Watch duplicate OpenTTD and Photoshop processes in background every 15 seconds").map(t => t.function.name));
  assert.ok(backgroundTools.has("windows_process_monitor"), "Background duplicate monitoring intent must expose windows_process_monitor");
  const wingetTools = new Set(selectCompactToolsForPrompt("winget দিয়ে VLC ইনস্টল করো").map(t => t.function.name));
  assert.ok(wingetTools.has("windows_winget"), "winget query must expose windows_winget");
  assert.equal(isWindowsAgentIntent("show running processes and check downloads folder"), true);

  // 2. Desktop / Downloads / Documents file management + containment
  const realRoots = await getUserFolderRoots();
  assert.ok(realRoots.desktop && realRoots.downloads && realRoots.documents, "Known user folders must resolve");
  const realDesk = await executeTool("windows_user_files", { action: "list", scope: "desktop", limit: 3 });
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
  await assert.rejects(() => manageUserFiles({ action: "read_text", scope: "desktop", path: ".env" }, { rootsOverride }), /secret|blocked/i);
  await assert.rejects(() => manageUserFiles({ action: "trash", scope: "desktop", path: "" }, { rootsOverride }), /required/i);

  // 3. Any installed app discovery & safe dry-run launch beyond 6 presets
  const discovered = await executeTool("windows_installed_apps", { limit: 60 });
  assert.equal(discovered.ok, true);
  if (process.platform === "win32") {
    assert.ok(discovered.totalDiscovered > 6, `Expected >6 installed Windows apps, got ${discovered.totalDiscovered}`);
    assert.ok(!discovered.apps.some(a => /\buninstall\b/i.test(a.name)), "Uninstall shortcuts must be filtered out");
    const nonPreset = discovered.apps.find(a => !["notepad", "notepad++", "calculator", "explorer", "edge", "chrome", "vscode"].includes(a.name.toLowerCase()));
    if (nonPreset) {
      const dryLaunch = await executeTool("launch_app", { app: nonPreset.name, dryRun: true });
      assert.equal(dryLaunch.ok, true);
      assert.equal(dryLaunch.dryRun, true);
    }
  }
  const paintDry = await launchInstalledApp({ app: "paint", dryRun: true });
  assert.equal(paintDry.ok, true);
  assert.equal(paintDry.executable, "mspaint.exe");
  await assert.rejects(() => launchInstalledApp({ app: "cmd" }), /blocked/i);
  await assert.rejects(() => launchInstalledApp({ app: "powershell" }), /blocked/i);
  await assert.rejects(() => launchInstalledApp({ app: "Uninstall Node.js" }), /blocked/i);

  // 4. Process monitoring + protection + safe stop
  if (process.platform === "win32") {
    const procList = await executeTool("windows_processes", { action: "list", sortBy: "memory", limit: 20 });
    assert.equal(procList.ok, true);
    assert.ok(procList.processes.length > 0);
    await assert.rejects(() => manageWindowsProcesses({ action: "stop", pid: process.pid, purpose: "Self test" }), /protected/i);
    await assert.rejects(() => manageWindowsProcesses({ action: "stop", name: "explorer", purpose: "Self test" }), /protected/i);

    childProc = spawn(process.execPath, ["-e", "setTimeout(() => {}, 30000)"], { stdio: "ignore", windowsHide: true });
    await new Promise(resolve => childProc.once("spawn", resolve));
    const dryStop = await executeTool("windows_processes", { action: "stop", pid: childProc.pid, purpose: "Verify dry-run process stop", dryRun: true });
    assert.equal(dryStop.ok, true);
    assert.equal(dryStop.dryRun, true);
    const stopped = await executeTool("windows_processes", { action: "stop", pid: childProc.pid, force: true, purpose: "Clean up test worker" });
    assert.equal(stopped.ok, true);
    assert.equal(stopped.exited, true);
  }

  // 5. Winget parser + status + L5 uninstall block + dry-run install
  const sampleTable = [
    "   - \r   \\ \rName              Id                  Version Source",
    "--------------------------------------------------------------",
    "Node.js           OpenJS.NodeJS.LTS   26.13.1 winget",
    "Notepad++ (x64)   Notepad++.Notepad++ 8.9.9.1 winget",
    "1 upgrades available."
  ].join("\n");
  const parsedTable = parseWingetTable(sampleTable);
  assert.equal(parsedTable.length, 2);
  assert.equal(parsedTable[0].id, "OpenJS.NodeJS.LTS");

  const cjkTable = [
    "Name                        Id                             Version    Match          Source",
    "--------------------------------------------------------------------------------------------",
    "蓝湖                        JinweiZhiguang.Lanhu.Photoshop 2.417.0    Tag: photoshop winget",
    "Adobe Photoshop             XPFD4T9N395QN6                 Unknown                   msstore"
  ].join("\n");
  const parsedCjk = parseWingetTable(cjkTable);
  assert.equal(parsedCjk.length, 2);
  assert.equal(parsedCjk[0].name, "蓝湖");
  assert.equal(parsedCjk[0].id, "JinweiZhiguang.Lanhu.Photoshop");
  assert.equal(parsedCjk[0].source, "winget");
  assert.equal(parsedCjk[1].id, "XPFD4T9N395QN6");

  const showSample = [
    "Found Adobe Photoshop [XPFD4T9N395QN6]",
    "Version: 6.10.0.252.3",
    "Publisher: ADOBE INC.",
    "  Successful installation requires Administrator access.",
    "  Pricing: Subscription",
    "Installer:",
    "  No applicable installer found; see logs for more details."
  ].join("\n");
  const parsedShow = parseWingetShowDetails(showSample);
  assert.equal(parsedShow.id, "XPFD4T9N395QN6");
  assert.equal(parsedShow.requiresAdmin, true);
  assert.equal(parsedShow.subscriptionRequired, true);
  assert.equal(parsedShow.noApplicableInstaller, true);

  const mappedWgSearch = resolveCoreToolCall("win_app", { action: "winget_search", query: "Photoshop" });
  assert.equal(mappedWgSearch.toolName, "windows_winget");
  assert.equal(mappedWgSearch.args.action, "search");
  assert.equal(mappedWgSearch.args.query, "Photoshop");
  const mappedWgInstall = resolveCoreToolCall("win_app", { action: "winget_install", id: "XPFD4T9N395QN6" });
  assert.equal(mappedWgInstall.toolName, "windows_winget");
  assert.equal(mappedWgInstall.args.action, "install");
  assert.equal(mappedWgInstall.args.id, "XPFD4T9N395QN6");
  assert.equal(mappedWgInstall.args.scope, "user");

  const wgStatus = await executeTool("windows_winget", { action: "status" });
  assert.equal(typeof wgStatus.installed, "boolean");
  if (wgStatus.installed) {
    const liveWgList = await executeTool("windows_winget", { action: "list", query: "Node", limit: 5 });
    assert.equal(liveWgList.ok, true, "Live winget list should succeed cleanly");
  }
  const wgInstallDry = await executeTool("windows_winget", { action: "install", id: "VideoLAN.VLC", dryRun: true });
  assert.equal(wgInstallDry.ok, true);
  assert.equal(wgInstallDry.scope, "user");
  const mappedOpenStore = resolveCoreToolCall("win_app", { action: "winget_open_store", id: "XPFD4T9N395QN6" });
  assert.equal(mappedOpenStore.toolName, "windows_winget");
  assert.equal(mappedOpenStore.args.action, "open_store");
  assert.equal(mappedOpenStore.args.id, "XPFD4T9N395QN6");
  const openStoreDry = await executeTool("windows_winget", { action: "open_store", id: "XPFD4T9N395QN6", dryRun: true });
  assert.equal(openStoreDry.ok, true);
  assert.equal(openStoreDry.uri, "ms-windows-store://pdp/?productid=XPFD4T9N395QN6");
  await assert.rejects(() => manageWingetApps({ action: "uninstall", id: "VideoLAN.VLC" }), /blocked|L5/i);
  await assert.rejects(() => manageWingetApps({ action: "install", id: "foo && calc" }), /package id/i);

  // 6. CLI-Anything / cli-hub integration + safe local harness discovery & install guard
  assert.ok(toolNames.has("windows_cli_hub"), "windows_cli_hub must be registered");
  assert.ok(WINDOWS_AGENT_TOOL_NAMES.includes("windows_cli_hub"), "windows_cli_hub must be offered to Windows Agent");
  const cliTools = new Set(selectCompactToolsForPrompt("CLI-Anything দিয়ে shotcut খোঁজো").map(t => t.function.name));
  assert.ok(cliTools.has("windows_cli_hub"), "CLI-Anything query must expose windows_cli_hub");

  const cliStatus = await executeTool("windows_cli_hub", { action: "status" });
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
  await assert.rejects(() => executeTool("windows_cli_hub", { action: "install", name: "../bad", dryRun: true }), /alphanumeric harness name/i);

  // 7. Kill-switch halts mutating actions
  await fs.writeFile(path.join(tmpDataDir, "KILL_SWITCH"), "ACTIVE", "utf8");
  await assert.rejects(() => manageUserFiles({ action: "mkdir", scope: "desktop", path: "ks" }, { rootsOverride }), /kill-switch/i);
  await assert.rejects(() => launchInstalledApp({ app: "notepad", dryRun: true }), /kill-switch/i);
  await assert.rejects(() => manageWingetApps({ action: "install", id: "VideoLAN.VLC", dryRun: true }), /kill-switch/i);
  await assert.rejects(() => executeTool("windows_cli_hub", { action: "install", name: "shotcut", dryRun: true }), /kill-switch/i);

  console.log("PASS: user folders (Desktop/Downloads/Documents), installed apps + safe launch, process monitor/stop, winget, and CLI-Anything verified.");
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

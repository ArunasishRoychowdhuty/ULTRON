import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs/promises";
import fsSync from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  WIN_AGENT_EXE,
  runNativeAgentCommand,
  releaseNativeInputs,
  shutdownNativeAgent
} from "../ultron-core/ultron-desktop/native-client.mjs";
import { runWindowsDesktopCommand } from "../ultron-core/ultron-tools/native-and-agy.mjs";

const cscExe = "C:\\Windows\\Microsoft.NET\\Framework64\\v4.0.30319\\csc.exe";
if (process.platform !== "win32" || !fsSync.existsSync(cscExe) || !fsSync.existsSync(WIN_AGENT_EXE)) {
  console.error("Requires Windows, csc.exe, and built ultron_win_agent.exe");
  process.exit(1);
}

const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "ultron-live-audit-"));
const auditCs = path.join(tmpDir, "audit_windows.cs");
const auditExe = path.join(tmpDir, "audit_windows.exe");
const logFile = path.join(tmpDir, "events.jsonl");

await fs.writeFile(
  auditCs,
  `using System;
using System.Drawing;
using System.IO;
using System.Runtime.InteropServices;
using System.Windows.Forms;

public class ProbeForm : Form {
  public readonly string Tag;
  private readonly string LogPath;
  public ProbeForm(string tag, string logPath, int x, int y) {
    Tag = tag;
    LogPath = logPath;
    Text = "ULTRON Audit " + tag;
    StartPosition = FormStartPosition.Manual;
    Location = new Point(x, y);
    ClientSize = new Size(340, 220);
    KeyPreview = true;
    KeyDown += (s, e) => Record("keydown:" + e.KeyCode);
    KeyUp += (s, e) => Record("keyup:" + e.KeyCode);
    MouseDown += (s, e) => Record("mousedown:" + e.Button);
    MouseUp += (s, e) => Record("mouseup:" + e.Button);
  }
  private void Record(string ev) {
    lock (typeof(ProbeForm)) {
      File.AppendAllText(LogPath, Tag + "|" + ev + Environment.NewLine);
    }
  }
}

public class Harness {
  [DllImport("user32.dll")] static extern short GetAsyncKeyState(int vKey);
  [STAThread]
  public static void Main(string[] args) {
    Application.EnableVisualStyles();
    string logPath = args[0];
    var fA = new ProbeForm("WinA", logPath, 80, 80);
    var fB = new ProbeForm("WinB", logPath, 460, 80);
    fA.Show();
    fB.Show();
    Console.Out.WriteLine("READY:" + fA.Handle.ToInt64() + ":" + fB.Handle.ToInt64());
    Console.Out.Flush();

    var stdinThread = new System.Threading.Thread(() => {
      string line;
      while ((line = Console.In.ReadLine()) != null) {
        var cmd = line.Trim();
        if (cmd == "quit") {
          fA.BeginInvoke((Action)(() => Application.ExitThread()));
          break;
        } else if (cmd == "focusA") {
          fA.BeginInvoke((Action)(() => { fA.WindowState = FormWindowState.Normal; fA.Show(); fA.Activate(); }));
        } else if (cmd == "focusB") {
          fB.BeginInvoke((Action)(() => { fB.WindowState = FormWindowState.Normal; fB.Show(); fB.Activate(); }));
        } else if (cmd == "minA") {
          fA.BeginInvoke((Action)(() => { fA.WindowState = FormWindowState.Minimized; }));
        } else if (cmd == "hideA") {
          fA.BeginInvoke((Action)(() => { fA.Hide(); }));
        } else if (cmd == "closeA") {
          fA.BeginInvoke((Action)(() => { fA.Close(); }));
        } else if (cmd == "keystate") {
          bool rightDown = (GetAsyncKeyState(0x27) & 0x8000) != 0;
          bool leftMouse = (GetAsyncKeyState(0x01) & 0x8000) != 0;
          Console.Out.WriteLine("KEYSTATE:right=" + rightDown + ":lmb=" + leftMouse);
          Console.Out.Flush();
        }
      }
    });
    stdinThread.IsBackground = true;
    stdinThread.Start();
    Application.Run();
  }
}
`,
  "utf8"
);

execFileSync(cscExe, ["/nologo", "/target:winexe", `/out:${auditExe}`, auditCs], { windowsHide: true });

let child = null;
try {
  child = spawn(auditExe, [logFile], { windowsHide: false, stdio: ["pipe", "pipe", "pipe"] });
  const { hwndA, hwndB } = await new Promise((resolve, reject) => {
    let out = "", err = "";
    const timer = setTimeout(() => reject(new Error("Harness launch timeout: " + err)), 10000);
    child.stderr.on("data", d => { err += d.toString(); });
    child.stdout.on("data", chunk => {
      out += chunk.toString();
      const m = out.match(/READY:(\d+):(\d+)/);
      if (m) {
        clearTimeout(timer);
        resolve({ hwndA: Number(m[1]), hwndB: Number(m[2]) });
      }
    });
  });

  async function readKeyState() {
    return await new Promise((resolve, reject) => {
      let buf = "";
      const onData = chunk => {
        buf += chunk.toString();
        const m = buf.match(/KEYSTATE:right=(True|False):lmb=(True|False)/i);
        if (m) {
          child.stdout.off("data", onData);
          resolve({ rightDown: m[1].toLowerCase() === "true", leftMouseDown: m[2].toLowerCase() === "true" });
        }
      };
      child.stdout.on("data", onData);
      child.stdin.write("keystate\n");
      setTimeout(() => {
        child.stdout.off("data", onData);
        reject(new Error("Timed out reading GetAsyncKeyState"));
      }, 4000);
    });
  }

  async function readEvents() {
    try {
      const txt = await fs.readFile(logFile, "utf8");
      return txt.trim().split(/\r?\n/).filter(Boolean);
    } catch {
      return [];
    }
  }

  await new Promise(r => setTimeout(r, 250));
  const focusRes = await runWindowsDesktopCommand("focus", { hwnd: hwndA });
  const interactive = Boolean(focusRes.ok);
  const report = { interactiveDesktop: interactive, hwndA, hwndB, checks: {} };

  // 1. Wrong window when non-foreground
  child.stdin.write("focusB\n");
  await new Promise(r => setTimeout(r, 150));
  const wrongWin = await runNativeAgentCommand("key_combo", { combo: "RIGHT", durationMs: 120, expectedHwnd: hwndA, dryRun: false }, { timeoutMs: 4000 });
  assert.equal(wrongWin.ok, false);
  assert.equal(wrongWin.eventsSent, 0);
  report.checks.wrongWindowRejected = wrongWin.error;

  // 2. Minimized & Hidden
  child.stdin.write("minA\n");
  await new Promise(r => setTimeout(r, 180));
  const minRes = await runNativeAgentCommand("key_combo", { combo: "RIGHT", durationMs: 120, expectedHwnd: hwndA, dryRun: false }, { timeoutMs: 4000 });
  assert.equal(minRes.ok, false);
  assert.equal(minRes.eventsSent, 0);
  report.checks.minimizedRejected = minRes.error;

  child.stdin.write("hideA\n");
  await new Promise(r => setTimeout(r, 180));
  const hideRes = await runNativeAgentCommand("key_combo", { combo: "RIGHT", durationMs: 120, expectedHwnd: hwndA, dryRun: false }, { timeoutMs: 4000 });
  assert.equal(hideRes.ok, false);
  assert.equal(hideRes.eventsSent, 0);
  report.checks.hiddenRejected = hideRes.error;

  if (interactive) {
    // Live WinSta0\Default checks: focus-switch mid-hold, close mid-hold, and timeout/kill emergency key release!
    await fs.writeFile(logFile, "", "utf8");
    await runWindowsDesktopCommand("focus", { hwnd: hwndA });
    await new Promise(r => setTimeout(r, 150));

    // A) Mid-hold focus steal WinA -> WinB
    const holdP = runWindowsDesktopCommand("key_combo", {
      targetHwnd: hwndA,
      combo: "RIGHT",
      durationMs: 2000,
      purpose: "Live mid-hold focus-steal audit"
    });
    await new Promise(r => setTimeout(r, 160));
    await runWindowsDesktopCommand("focus", { hwnd: hwndB });
    const holdRes = await holdP;
    assert.equal(holdRes.ok, false);
    assert.equal(holdRes.aborted, true);
    assert.equal(holdRes.released, true);
    const ksAfterFocusSteal = await readKeyState();
    assert.equal(ksAfterFocusSteal.rightDown, false, "VK_RIGHT must NOT remain stuck after focus change");
    const evsFocusSteal = await readEvents();
    assert.ok(!evsFocusSteal.some(l => l.startsWith("WinB|")), "Wrong foreground WinB must not receive WinA input");
    report.checks.liveFocusStealAbort = { aborted: holdRes.aborted, released: holdRes.released, keyStuck: ksAfterFocusSteal.rightDown, error: holdRes.error };

    // B) Mid-hold minimize
    await runWindowsDesktopCommand("focus", { hwnd: hwndA });
    await new Promise(r => setTimeout(r, 150));
    const minP = runWindowsDesktopCommand("key_combo", { targetHwnd: hwndA, combo: "RIGHT", durationMs: 2000, purpose: "Live mid-hold minimize audit" });
    await new Promise(r => setTimeout(r, 150));
    await runWindowsDesktopCommand("manage_window", { hwnd: hwndA, action: "minimize", purpose: "Minimize target mid-hold" });
    const minHoldRes = await minP;
    assert.equal(minHoldRes.ok, false);
    assert.equal(minHoldRes.aborted, true);
    assert.equal(minHoldRes.released, true);
    assert.equal((await readKeyState()).rightDown, false);
    report.checks.liveMinimizeMidHoldAbort = { aborted: minHoldRes.aborted, released: minHoldRes.released, error: minHoldRes.error };

    // C) Mid-hold timeout kill -> automatic emergency key release
    await runWindowsDesktopCommand("manage_window", { hwnd: hwndA, action: "restore", purpose: "Restore before timeout-kill audit" });
    await runWindowsDesktopCommand("focus", { hwnd: hwndA });
    await new Promise(r => setTimeout(r, 150));
    await assert.rejects(
      () => runNativeAgentCommand("key_combo", { combo: "RIGHT", durationMs: 3000, expectedHwnd: hwndA, dryRun: false }, { timeoutMs: 600 }),
      /timed out/i
    );
    await new Promise(r => setTimeout(r, 80));
    const ksAfterKill = await readKeyState();
    assert.equal(ksAfterKill.rightDown, false, "Emergency release-inputs must prevent stuck VK_RIGHT after TerminateProcess");
    report.checks.liveTimeoutKillKeyReleased = true;

    // D) Mid-hold window close
    await runWindowsDesktopCommand("focus", { hwnd: hwndA });
    await new Promise(r => setTimeout(r, 150));
    const closeP = runWindowsDesktopCommand("key_combo", { targetHwnd: hwndA, combo: "RIGHT", durationMs: 2000, purpose: "Live mid-hold close audit" });
    await new Promise(r => setTimeout(r, 150));
    child.stdin.write("closeA\n");
    const closeHoldRes = await closeP;
    assert.equal(closeHoldRes.ok, false);
    assert.equal(closeHoldRes.aborted, true);
    assert.equal(closeHoldRes.released, true);
    assert.equal((await readKeyState()).rightDown, false);
    report.checks.liveWindowCloseAbort = { aborted: closeHoldRes.aborted, released: closeHoldRes.released, error: closeHoldRes.error };
  } else {
    report.checks.liveInteractiveNote = "Running inside non-interactive desktop (exebox); live SendInput & focus stealing skipped cleanly without false pass.";
    await releaseNativeInputs({ trackedOnly: true, target: "RIGHT" });
  }

  console.log("LIVE_DESKTOP_AUDIT:", JSON.stringify(report, null, 2));
} finally {
  try { child?.stdin?.write("quit\n"); } catch {}
  await new Promise(r => setTimeout(r, 120));
  if (child && child.exitCode === null) try { child.kill(); } catch {}
  await shutdownNativeAgent().catch(() => {});
  await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
}

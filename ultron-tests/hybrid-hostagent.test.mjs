import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import fsSync from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const tmpDataDir = await fs.mkdtemp(path.join(os.tmpdir(), "ultron-hostagent-data-"));
const prevDataDir = process.env.ULTRON_DATA_DIR;
process.env.ULTRON_DATA_DIR = tmpDataDir;

const { ensureStore } = await import("../ultron-core/ultron-memory/store.mjs");
const { closeMemoryDb } = await import("../ultron-core/ultron-memory/memory-db.mjs");
const { executeTool, toolDefinitions } = await import("../ultron-core/ultron-tools/tools.mjs");
const { ROLE_PROMPTS, selectCompactToolsForPrompt } = await import("../ultron-core/ultron-orchestrator/agents.mjs");
const { shutdownNativeAgent } = await import("../ultron-core/ultron-desktop/native-client.mjs");

await ensureStore();

const cscExe = "C:\\Windows\\Microsoft.NET\\Framework64\\v4.0.30319\\csc.exe";
const tmpGameDir = await fs.mkdtemp(path.join(os.tmpdir(), "ultron-minigame-"));
const stateFile = path.join(tmpGameDir, "game_state.json");
const gameCs = path.join(tmpGameDir, "mini_game.cs");
const gameExe = path.join(tmpGameDir, "mini_game.exe");

await fs.writeFile(
  gameCs,
  `using System;
using System.Drawing;
using System.IO;
using System.Windows.Forms;
using System.Runtime.InteropServices;

public class MiniGameForm : Form {
  [DllImport("user32.dll")]
  private static extern bool SetProcessDPIAware();
  private readonly string statePath;
  private readonly Label lblScore = new Label();
  private readonly Button btnRound = new Button();
  private readonly Panel canvas = new Panel();
  private Rectangle tokenRect = new Rectangle(35, 82, 50, 50);
  private readonly Rectangle goalRect = new Rectangle(245, 72, 76, 76);
  private bool dragging = false;
  private Point lastPt = Point.Empty;
  private int score = 0, clicks = 0, dragMoves = 0, resets = 0;

  public MiniGameForm(string statePath) {
    this.statePath = statePath;
    this.Text = "ULTRON Canvas Mini-Game";
    this.StartPosition = FormStartPosition.Manual;
    this.Location = new Point(120, 100);
    this.ClientSize = new Size(380, 290);
    this.FormBorderStyle = FormBorderStyle.FixedDialog;
    this.MaximizeBox = false;

    lblScore.Text = "Score: 0";
    lblScore.Location = new Point(16, 12);
    lblScore.Size = new Size(160, 24);
    lblScore.Font = new Font("Segoe UI", 11f, FontStyle.Bold);
    Controls.Add(lblScore);

    btnRound.Text = "New Round";
    btnRound.Location = new Point(240, 10);
    btnRound.Size = new Size(120, 28);
    btnRound.Click += (s, e) => {
      score = 0;
      resets++;
      lblScore.Text = "Score: 0";
      SaveState();
    };
    Controls.Add(btnRound);

    canvas.Location = new Point(16, 48);
    canvas.Size = new Size(348, 224);
    canvas.BackColor = Color.FromArgb(16, 32, 48);
    canvas.Paint += (s, e) => {
      using (var goalBrush = new SolidBrush(Color.FromArgb(31, 143, 78)))
      using (var tokenBrush = new SolidBrush(Color.FromArgb(56, 189, 248))) {
        e.Graphics.FillRectangle(goalBrush, goalRect);
        e.Graphics.DrawRectangle(Pens.LightGreen, goalRect);
        e.Graphics.FillRectangle(tokenBrush, tokenRect);
        e.Graphics.DrawRectangle(Pens.White, tokenRect);
      }
    };
    canvas.MouseDown += (s, e) => {
      clicks++;
      if (tokenRect.Contains(e.Location)) {
        dragging = true;
        lastPt = e.Location;
      }
      SaveState();
    };
    canvas.MouseMove += (s, e) => {
      if (!dragging) return;
      tokenRect.Offset(e.X - lastPt.X, e.Y - lastPt.Y);
      lastPt = e.Location;
      dragMoves++;
      canvas.Invalidate();
    };
    canvas.MouseUp += (s, e) => {
      if (!dragging) return;
      dragging = false;
      int cx = tokenRect.X + tokenRect.Width / 2;
      int cy = tokenRect.Y + tokenRect.Height / 2;
      if (goalRect.Contains(cx, cy)) {
        score += 10;
        lblScore.Text = "Score: " + score;
      }
      SaveState();
    };
    Controls.Add(canvas);

    Shown += (s, e) => {
      SaveState();
      Point pt = canvas.PointToScreen(new Point(0, 0));
      Console.Out.WriteLine("{\\"ready\\":true,\\"canvasScreenX\\":" + pt.X + ",\\"canvasScreenY\\":" + pt.Y + "}");
      Console.Out.Flush();
    };
  }

  private void SaveState() {
    File.WriteAllText(statePath, "{\\"score\\":" + score + ",\\"clicks\\":" + clicks + ",\\"dragMoves\\":" + dragMoves + ",\\"resets\\":" + resets + "}");
  }

  [STAThread]
  public static void Main(string[] args) {
    // Keep WinForms PointToScreen coordinates aligned with native GetWindowRect/SendInput physical pixels.
    SetProcessDPIAware();
    Application.EnableVisualStyles();
    Application.Run(new MiniGameForm(args[0]));
  }
}
`,
  "utf8"
);

let gameProc = null;
try {
  // 1. Verify ULTRON itself acts as HostAgent + Hybrid Cascade (no external UFO agent)
  assert.match(ROLE_PROMPTS.orchestrator, /HostAgent/i, "ULTRON orchestrator prompt must declare ULTRON as the unified HostAgent");
  assert.match(ROLE_PROMPTS.windows_agent, /Windows operator specialist/i);
  const mouseSchema = toolDefinitions.find(t => t.function?.name === "windows_mouse")?.function?.parameters;
  assert.ok(mouseSchema.properties.action.enum.includes("drag"), "windows_mouse schema must expose drag");

  const gameTools = new Set(selectCompactToolsForPrompt("Play game and drag token on canvas").map(t => t.function.name));
  assert.ok(gameTools.has("windows_mouse") && gameTools.has("windows_uia_action") && gameTools.has("windows_screen_capture") && gameTools.has("windows_release_inputs"));

  if (process.platform !== "win32" || !fsSync.existsSync(cscExe)) {
    console.log("SKIP: hybrid HostAgent live GUI test requires Windows and .NET Framework csc.exe.");
  } else {
    execFileSync(cscExe, ["/nologo", "/target:winexe", `/out:${gameExe}`, gameCs], { windowsHide: true });
    gameProc = spawn(gameExe, [stateFile], { windowsHide: false, stdio: ["ignore", "pipe", "pipe"] });
    const readyInfo = await new Promise((resolve, reject) => {
      let buf = "";
      let err = "";
      const timer = setTimeout(() => reject(new Error("Mini-game failed to start within 10s: " + err)), 10000);
      gameProc.stderr.on("data", d => { err += d.toString(); });
      gameProc.stdout.on("data", chunk => {
        buf += chunk.toString();
        const line = buf.trim().split(/\r?\n/)[0];
        if (line && line.startsWith("{")) {
          clearTimeout(timer);
          resolve(JSON.parse(line));
        }
      });
      gameProc.once("exit", code => {
        clearTimeout(timer);
        reject(new Error("Mini-game exited unexpectedly with code " + code + ": " + err));
      });
    });

    // 2. HostAgent discovers game window via windows_list
    let gameWin = null;
    for (let i = 0; i < 20; i++) {
      const wins = await executeTool("windows_list");
      gameWin = (wins.windows || []).find(w => String(w.title || "").includes("ULTRON Canvas Mini-Game"));
      if (gameWin) break;
      await new Promise(r => setTimeout(r, 150));
    }
    assert.ok(gameWin && gameWin.hwnd > 0, "windows_list must detect the live mini-game window");

    // 3. Hybrid Tier 2 (UIA): inspect tree, verify risky UIA label blocked, and invoke safe native Button
    const uiaTree = await executeTool("windows_uia_tree", { hwnd: gameWin.hwnd, maxDepth: 4, maxNodes: 80 });
    assert.equal(uiaTree.ok, true);
    assert.ok(uiaTree.nodes.some(n => n.name === "New Round"), "UIA tree must expose native New Round button");
    const genericInspect = await executeTool("desktop_app_control", {
      targetHwnd: gameWin.hwnd, action: "inspect", maxDepth: 4, maxNodes: 80
    });
    assert.equal(genericInspect.ok, true, "universal desktop_app_control must inspect an arbitrary HWND");
    assert.ok(genericInspect.uiaTree.nodes.some(n => n.name === "New Round"));

    await assert.rejects(
      () => executeTool("windows_uia_action", {
        targetHwnd: gameWin.hwnd,
        target: "Reset Score",
        action: "invoke",
        purpose: "Verify safety block on risky label"
      }),
      /destructive, external-submit, or security-sensitive/i
    );

    const uiaInvoke = await executeTool("desktop_app_control", {
      targetHwnd: gameWin.hwnd,
      action: "uia_action",
      element: "New Round",
      uiaAction: "invoke",
      purpose: "Test universal UIA button invoke on mini-game"
    });
    assert.equal(uiaInvoke.ok, true, "Universal app-control UIA invoke on New Round should succeed");
    assert.equal(uiaInvoke.commandAccepted, true);
    assert.equal(uiaInvoke.postcheckSampled, true);
    await new Promise(r => setTimeout(r, 250));
    const afterReset = JSON.parse(await fs.readFile(stateFile, "utf8").then(s => s.replace(/^\uFEFF/, "")));
    assert.ok(afterReset.resets >= 1, "Mini-game New Round callback must execute via UIA");

    // 4. Hybrid Tier 3 (Visual Capture + Foreground Bounded Hardware Drag via SendInput)
    const shot = await executeTool("windows_screen_capture", { hwnd: gameWin.hwnd });
    assert.equal(shot.ok, true);
    assert.equal(shot.captureSaved, true);
    assert.ok(shot.outputPath && fsSync.existsSync(shot.outputPath), "Captured game BMP must exist");
    const hdr = await fs.readFile(shot.outputPath);
    assert.equal(hdr.slice(0, 2).toString("ascii"), "BM", "Screen capture must produce valid BMP pixels");

    // 4. Hardware SendInput verification (drag + hold + KEYEVENTF_SCANCODE key hold)
    const dryDrag = await executeTool("windows_mouse", {
      targetHwnd: gameWin.hwnd,
      action: "drag",
      x: readyInfo.canvasScreenX + 60,
      y: readyInfo.canvasScreenY + 107,
      endX: readyInfo.canvasScreenX + 283,
      endY: readyInfo.canvasScreenY + 110,
      steps: 10,
      purpose: "Verify hardware SendInput drag event construction",
      dryRun: true
    });
    assert.equal(dryDrag.ok, true);
    assert.ok(dryDrag.eventsSent >= 12);

    const dryHold = await executeTool("windows_mouse", {
      targetHwnd: gameWin.hwnd,
      action: "hold",
      x: readyInfo.canvasScreenX + 280,
      y: readyInfo.canvasScreenY + 180,
      durationMs: 300,
      purpose: "Verify hardware SendInput mouse pedal hold",
      dryRun: true
    });
    assert.equal(dryHold.ok, true);
    assert.equal(dryHold.eventsSent, 3);

    const dryKeyHold = await executeTool("windows_key_combo", {
      targetHwnd: gameWin.hwnd,
      combo: "RIGHT",
      durationMs: 350,
      purpose: "Verify hardware KEYEVENTF_SCANCODE hold for accelerator key",
      dryRun: true
    });
    assert.equal(dryKeyHold.ok, true);
    assert.equal(dryKeyHold.eventsSent, 2);

    // Verify visibility validation rejects minimized windows cleanly, then restore
    const minWin = await executeTool("windows_manage_window", {
      hwnd: gameWin.hwnd,
      action: "minimize",
      purpose: "Test minimized visibility guard"
    });
    assert.equal(minWin.ok, true);
    await new Promise(r => setTimeout(r, 150));
    await assert.rejects(
      () => executeTool("windows_uia_action", {
        targetHwnd: gameWin.hwnd,
        target: "New Round",
        action: "invoke",
        purpose: "Confirm minimized window is blocked"
      }),
      /minimized/i
    );
    await assert.rejects(
      () => executeTool("windows_key_combo", {
        targetHwnd: gameWin.hwnd,
        combo: "RIGHT",
        durationMs: 120,
        purpose: "Confirm minimized window blocks keyboard hold"
      }),
      /minimized|Foreground window changed/i
    );
    const restWin = await executeTool("windows_manage_window", {
      hwnd: gameWin.hwnd,
      action: "restore",
      purpose: "Restore validation mini-game window"
    });
    assert.equal(restWin.ok, true);
    await new Promise(r => setTimeout(r, 150));

    // Verify emergency key release succeeds even when KILL_SWITCH is active
    const killSwitchPath = path.join(tmpDataDir, "KILL_SWITCH");
    await fs.writeFile(killSwitchPath, "ACTIVE", "utf8");
    try {
      await assert.rejects(
        () => executeTool("windows_key_combo", {
          targetHwnd: gameWin.hwnd,
          combo: "RIGHT",
          durationMs: 100,
          purpose: "Confirm kill-switch blocks normal key input",
          dryRun: true
        }),
        /kill-switch/i
      );
      const emergRel = await executeTool("windows_release_inputs", { trackedOnly: true });
      assert.equal(emergRel.ok, true, "Emergency release must stay enabled even when KILL_SWITCH is active");
    } finally {
      await fs.rm(killSwitchPath, { force: true }).catch(() => {});
    }

    // Try focusing for live foreground interaction (succeeds on active interactive WinSta0\Default desktop;
    // safely blocked by OS desktop isolation when running inside a non-input exebox/locked desktop).
    const focusRes = await executeTool("windows_focus", { hwnd: gameWin.hwnd });
    await new Promise(r => setTimeout(r, 250));
    const focusMetrics = await executeTool("windows_metrics");
    const focusActuallyVerified = Number(focusMetrics.foregroundHwnd) === Number(gameWin.hwnd);
    assert.equal(Boolean(focusRes.ok), focusActuallyVerified,
      "windows_focus must only report success when the target is the actual foreground HWND");
    console.log("[HYBRID_FOCUS_DIAGNOSTIC]", JSON.stringify({ focusRes, foregroundHwnd: focusMetrics.foregroundHwnd, targetHwnd: gameWin.hwnd, readyInfo, bounds: gameWin.bounds }));
    let liveDragScore = null;
    if (focusRes.ok) {
      const b = gameWin.bounds;
      await assert.rejects(
        () => executeTool("windows_mouse", {
          targetHwnd: gameWin.hwnd,
          action: "drag",
          x: b.left + 60,
          y: b.top + 80,
          endX: b.left + b.width + 80,
          endY: b.top + 80,
          purpose: "Reject out-of-bounds drag endpoint"
        }),
        /outside verified foreground window bounds/i
      );

      const dragRes = await executeTool("windows_mouse", {
        targetHwnd: gameWin.hwnd,
        action: "drag",
        x: readyInfo.canvasScreenX + 60,
        y: readyInfo.canvasScreenY + 107,
        endX: readyInfo.canvasScreenX + 283,
        endY: readyInfo.canvasScreenY + 110,
        steps: 10,
        purpose: "Drag canvas token into goal zone"
      });
      assert.equal(dragRes.ok, true, "Bounded foreground mouse drag must succeed");
      await new Promise(r => setTimeout(r, 300));
      const afterDrag = JSON.parse(await fs.readFile(stateFile, "utf8").then(s => s.replace(/^\uFEFF/, "")));
      const dragMetrics = await executeTool("windows_metrics");
      console.log("[HYBRID_DRAG_DIAGNOSTIC]", JSON.stringify({ readyInfo, bounds: gameWin.bounds, focusRes, dragRes, afterDrag, foregroundHwnd: dragMetrics.foregroundHwnd, targetHwnd: gameWin.hwnd }));
      assert.ok(afterDrag.dragMoves >= 1, `Expected real canvas dragMoves >= 1, got ${afterDrag.dragMoves}`);
      assert.equal(afterDrag.score, 10, `Expected token drop into goal to score 10, got ${afterDrag.score}`);
      liveDragScore = afterDrag.score;

      const readScore = await executeTool("windows_uia_read_text", { hwnd: gameWin.hwnd, target: "Score: 10", maxChars: 200 });
      assert.equal(readScore.ok, true);
    } else {
      // Confirm ULTRON refuses blind foreground mouse input when desktop focus could not be verified
      await assert.rejects(
        () => executeTool("windows_mouse", {
          targetHwnd: gameWin.hwnd,
          action: "drag",
          x: readyInfo.canvasScreenX + 60,
          y: readyInfo.canvasScreenY + 107,
          endX: readyInfo.canvasScreenX + 283,
          endY: readyInfo.canvasScreenY + 110,
          purpose: "Refuse unverified non-foreground drag"
        }),
        /Foreground window changed|not currently visible/i
      );
    }

    // 5. Clean safe process stop via windows_processes (graceful first, force fallback if non-interactive desktop)
    let stopRes = await executeTool("windows_processes", {
      action: "stop",
      pid: gameProc.pid,
      force: false,
      purpose: "Close validation mini-game window cleanly"
    });
    if (!stopRes.ok) {
      stopRes = await executeTool("windows_processes", {
        action: "stop",
        pid: gameProc.pid,
        force: true,
        purpose: "Force close validation mini-game window"
      });
    }
    assert.equal(stopRes.ok, true, "windows_processes stop should close the game window");
    console.log("PASS: ULTRON unified HostAgent + Hybrid UIA/Screen/SendInput validation succeeded:", JSON.stringify({
      hwnd: gameWin.hwnd,
      uiaNodes: uiaTree.nodeCount,
      captureBytes: hdr.length,
      interactiveForeground: Boolean(focusRes.ok),
      liveDragScore
    }));
  }
} finally {
  if (gameProc && gameProc.exitCode === null) {
    try { gameProc.kill(); } catch {}
  }
  await shutdownNativeAgent().catch(() => {});
  closeMemoryDb();
  if (prevDataDir === undefined) delete process.env.ULTRON_DATA_DIR;
  else process.env.ULTRON_DATA_DIR = prevDataDir;
  await fs.rm(tmpGameDir, { recursive: true, force: true }).catch(() => {});
  await fs.rm(tmpDataDir, { recursive: true, force: true }).catch(() => {});
}

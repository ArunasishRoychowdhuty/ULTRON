import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { WIN_AGENT_EXE, runNativeAgentCommand, getNativeAgentStatus, releaseNativeInputs, shutdownNativeAgent } from "../ultron-core/ultron-desktop/native-client.mjs";

if (process.platform !== "win32" || !fs.existsSync(WIN_AGENT_EXE)) {
  console.log("SKIP: native-client integration test requires the Windows native agent executable.");
} else {
  try {
    // Concurrent callers must be serialized over the same native --stdio process.
    const [metricsA, windows, metricsB] = await Promise.all([
      runNativeAgentCommand("metrics", {}, { timeoutMs: 7000 }),
      runNativeAgentCommand("windows", {}, { timeoutMs: 9000 }),
      runNativeAgentCommand("metrics", {}, { timeoutMs: 7000 })
    ]);

    assert.ok(metricsA.totalRamGB > 0, "metrics must report installed RAM");
    assert.ok(metricsB.totalRamGB > 0, "second metrics request must complete");
    assert.equal(typeof metricsA.foregroundHwnd, "number");
    assert.equal(windows.ok, true);
    assert.ok(Array.isArray(windows.windows), "window enumeration must return an array");
    assert.equal(getNativeAgentStatus().processRunning, true, "native process should remain alive between requests");
    assert.equal(getNativeAgentStatus().queuedOrRunning, false, "no request should remain pending");

    // Verify expectedHwnd guard rejects invalid live target + explicit emergency release works cleanly
    const badKey = await runNativeAgentCommand("key_combo", { combo: "RIGHT", durationMs: 120, expectedHwnd: 999999, dryRun: false }, { timeoutMs: 4000 });
    assert.equal(badKey.ok, false, "C++ expectedHwnd guard must reject invalid HWND on live key_combo");
    assert.equal(badKey.eventsSent, 0);

    const rel = await releaseNativeInputs({ trackedOnly: false, target: "RIGHT" });
    assert.equal(rel.ok, true, "releaseNativeInputs must succeed cleanly");
    assert.equal(rel.released, true, "explicit target RIGHT must construct a release event");

    // Verify BOTH Node timeout AND abrupt native child crash (nonzero exit mid-hold) auto-run `release-inputs RIGHT`
    const cscExe = "C:\\Windows\\Microsoft.NET\\Framework64\\v4.0.30319\\csc.exe";
    if (fs.existsSync(cscExe)) {
      const stubDir = await fsp.mkdtemp(path.join(os.tmpdir(), "ultron-native-timeout-stub-"));
      try {
        const logFile = path.join(stubDir, "release.log");
        const stubCs = path.join(stubDir, "stub_agent.cs");
        const stubExe = path.join(stubDir, "stub_agent.exe");
        const escapedLog = logFile.replace(/\\/g, "\\\\");
        await fsp.writeFile(
          stubCs,
          `using System;
using System.IO;
using System.Threading;
public class StubAgent {
  public static int Main(string[] args) {
    if (args.Length >= 1 && args[0] == "release-inputs") {
      string tgt = args.Length >= 2 ? args[1] : "";
      File.AppendAllText("${escapedLog}", "RELEASE:" + tgt + Environment.NewLine);
      Console.WriteLine("{\\"ok\\":true,\\"dryRun\\":false,\\"aborted\\":false,\\"released\\":true,\\"eventsSent\\":1,\\"dispatchLatencyMs\\":0.1,\\"error\\":\\"\\"}");
      return 0;
    }
    string line = Console.In.ReadLine();
    if (line != null && line.Contains("\\"CRASH\\"")) {
      Thread.Sleep(60);
      return 42;
    }
    Thread.Sleep(10000);
    return 0;
  }
}
`,
          "utf8"
        );
        execFileSync(cscExe, ["/nologo", `/out:${stubExe}`, stubCs], { windowsHide: true });
        await new Promise((resolve, reject) => {
          const script = [
            "import assert from 'node:assert/strict';",
            "const m = await import('./ultron-core/ultron-desktop/native-client.mjs');",
            "await assert.rejects(() => m.runNativeAgentCommand('key_combo', { combo: 'RIGHT', durationMs: 2500, dryRun: false }, { timeoutMs: 550 }), /timed out/i);",
            "await assert.rejects(() => m.runNativeAgentCommand('key_combo', { combo: 'CRASH', durationMs: 2500, dryRun: false }, { timeoutMs: 5000 }), /Native agent exited \\(code=42/i);",
            "process.exit(0);"
          ].join(" ");
          execFile(process.execPath, ["--input-type=module", "-e", script], {
            cwd: process.cwd(),
            env: { ...process.env, ULTRON_WIN_AGENT_EXE: stubExe },
            windowsHide: true,
            timeout: 15000
          }, (err, stdout, stderr) => {
            if (err) reject(new Error(stderr || stdout || err.message));
            else resolve({ stdout, stderr });
          });
        });
        const recorded = await fsp.readFile(logFile, "utf8");
        assert.match(recorded, /RELEASE:RIGHT/, "Timeout mid-key_combo must auto-dispatch emergency release-inputs with exact key target");
        assert.match(recorded, /RELEASE:CRASH/, "Unexpected nonzero child exit mid-input must auto-dispatch emergency release-inputs before rejecting");
      } finally {
        await fsp.rm(stubDir, { recursive: true, force: true }).catch(() => {});
      }
    }

    const stopped = await shutdownNativeAgent();
    assert.equal(stopped.stopped, true);
    assert.equal(getNativeAgentStatus().processRunning, false, "explicit shutdown should close the native process");
    console.log("PASS: persistent native JSON-line client, serialized concurrent requests, expectedHwnd guard, timeout auto-release, emergency release, and graceful shutdown.");
  } finally {
    await shutdownNativeAgent();
  }
}

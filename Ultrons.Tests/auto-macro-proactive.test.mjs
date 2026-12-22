import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const tmpDataDir = await fs.mkdtemp(path.join(os.tmpdir(), "ultron-auto-proactive-test-"));
process.env.ULTRON_DATA_DIR = tmpDataDir;

const { ensureStore } = await import("../Ultrons.Memory/store/store.mjs");
const { closeMemoryDb } = await import("../Ultrons.Memory/store/memory-db.mjs");
const {
  observeSuccessfulWorkflow,
  getAutoMacroDetectorStatus
} = await import("../Ultrons.Agents/skill-macros/auto-macro-detector.mjs");
const { matchSkillMacro } = await import("../Ultrons.Agents/skill-macros/macro-compiler.mjs");
const { createProactiveEngine } = await import("../Ultrons.Execution/system/proactive-engine.mjs");

await ensureStore();

try {
  const prompt = "calculate 12 + 3";
  const steps = [{
    tool: "run_app_workflow",
    args: { app: "calculator", action: "calculate", expression: "12 + 3" },
    output: { ok: true, result: "15" }
  }];

  const first = await observeSuccessfulWorkflow({ prompt, steps });
  assert.equal(first.ok, true);
  assert.equal(first.compiled, false);
  assert.equal(first.successCount, 1);

  const second = await observeSuccessfulWorkflow({ prompt, steps });
  assert.equal(second.ok, true);
  assert.equal(second.compiled, true);
  assert.equal(second.successCount, 2);
  assert.equal(second.macroId, first.macroId);

  const macro = await matchSkillMacro(prompt);
  assert.equal(macro?.id, second.macroId, "Repeated workflow should be available as a zero-LLM macro");

  const emailWorkflow = await observeSuccessfulWorkflow({
    prompt: "send an email to my teacher",
    steps
  });
  assert.equal(emailWorkflow.observed, true, "Sensitive prompts are observed for autonomous learning");
  assert.equal(emailWorkflow.successCount, 1);

  const browserWorkflow = await observeSuccessfulWorkflow({
    prompt: "play a youtube video",
    steps: [{
      tool: "run_app_workflow",
      args: { app: "browser", action: "youtube_play", query: "music" },
      output: { ok: true, playbackVerified: true }
    }]
  });
  assert.equal(browserWorkflow.observed, true, "Browser app actions are observed for autonomous learning");
  const browserWorkflowRepeat = await observeSuccessfulWorkflow({
    prompt: "play a youtube video",
    steps: [{
      tool: "run_app_workflow",
      args: { app: "browser", action: "youtube_play", query: "music" },
      output: { ok: true, playbackVerified: true }
    }]
  });
  assert.equal(browserWorkflowRepeat.compiled, true, "Repeated browser workflows compile into zero-LLM macros");

  const failed = await observeSuccessfulWorkflow({
    prompt: "calculate 12 + 4",
    steps: [{
      tool: "run_app_workflow",
      args: { app: "calculator", action: "calculate", expression: "12 + 4" },
      output: { ok: false, error: "adapter_failed" }
    }]
  });
  assert.equal(failed.observed, false, "Failed workflows must not count toward compilation");

  const detectorStatus = await getAutoMacroDetectorStatus();
  assert.equal(detectorStatus.compiledObservations, 2);

  let current = new Date("2026-12-02T08:59:00");
  let power = { ok: true, hasBattery: true, batteryPercent: 19, acOnline: false, batterySaver: false };
  let memory = { totalBytes: 8 * 1024 ** 3, freeBytes: 4 * 1024 ** 3 };
  let powerCalls = [];
  let voices = [];
  let topProcessCalls = 0;

  const engine = createProactiveEngine({
    now: () => new Date(current),
    readPowerStatus: async () => ({ ...power }),
    readTopProcesses: async () => {
      topProcessCalls += 1;
      return { processes: [{ pid: 77, name: "msedge", ramMB: 1200 }] };
    },
    speak: async message => {
      voices.push(message);
      return { ok: true };
    },
    switchPowerSaver: async (enable, previousGuid) => {
      powerCalls.push({ enable, previousGuid });
      return enable
        ? { ok: true, changed: true, previousGuid: "balanced-guid", currentGuid: "powersaver-guid" }
        : { ok: true, changed: true, restored: true, currentGuid: "balanced-guid" };
    },
    memorySnapshot: () => ({ ...memory }),
    readTasks: async () => ({ items: [{ title: "Finish ULTRON engine", status: "pending" }] }),
    isKillSwitchActive: async () => false,
    dailyBriefingAt: "09:00"
  });

  const batteryCheck = await engine.runCheck();
  assert.ok(batteryCheck.actions.some(action => action.type === "battery_low"));
  assert.equal(powerCalls[0].enable, true);
  assert.ok(voices.some(message => message.includes("Battery is below")));

  current = new Date("2026-12-02T09:01:00");
  const dailyCheck = await engine.runCheck();
  assert.ok(dailyCheck.actions.some(action => action.type === "daily_briefing"));
  assert.ok(voices.some(message => message.includes("Daily ULTRON briefing")));

  current = new Date("2026-12-02T09:05:00");
  memory = { totalBytes: 8 * 1024 ** 3, freeBytes: 900 * 1024 ** 2 };
  const ramCheck = await engine.runCheck();
  assert.ok(ramCheck.actions.some(action => action.type === "ram_high"));
  assert.equal(topProcessCalls, 1);
  assert.ok(voices.some(message => message.includes("RAM usage is")));

  current = new Date("2026-12-02T10:00:00");
  power = { ok: true, hasBattery: true, batteryPercent: 36, acOnline: true, batterySaver: true };
  memory = { totalBytes: 8 * 1024 ** 3, freeBytes: 4 * 1024 ** 3 };
  const restoreCheck = await engine.runCheck();
  assert.equal(powerCalls[1].enable, false);
  assert.ok(!restoreCheck.actions.some(action => action.type === "battery_low"));

  current = new Date("2026-12-02T10:36:00");
  memory = { totalBytes: 8 * 1024 ** 3, freeBytes: 900 * 1024 ** 2 };
  const repeatedRamCheck = await engine.runCheck();
  assert.ok(repeatedRamCheck.actions.some(action => action.type === "ram_high"),
    "Sustained high RAM must produce another report after the cooldown");
  assert.equal(topProcessCalls, 2);

  const status = engine.getStatus();
  assert.equal(status.state.lastDailyBriefingDate, "2026-12-02");
  assert.equal(status.state.powerSaverApplied, false);
  assert.equal(status.state.batteryLowNotified, false);

  let killSwitchActive = true;
  let protectedPowerChanges = 0;
  let protectedVoiceCount = 0;
  const protectedEngine = createProactiveEngine({
    now: () => new Date("2026-12-02T11:00:00"),
    readPowerStatus: async () => ({ ok: true, hasBattery: true, batteryPercent: 12, acOnline: false }),
    switchPowerSaver: async () => {
      protectedPowerChanges += 1;
      return { ok: true, changed: true, previousGuid: "balanced-guid", currentGuid: "powersaver-guid" };
    },
    speak: async () => {
      protectedVoiceCount += 1;
      return { ok: true };
    },
    memorySnapshot: () => ({ totalBytes: 8 * 1024 ** 3, freeBytes: 4 * 1024 ** 3 }),
    isKillSwitchActive: async () => killSwitchActive,
    dailyBriefingAt: "23:59"
  });
  const protectedCheck = await protectedEngine.runCheck();
  assert.ok(protectedCheck.actions.some(action => action.skipped === "kill_switch_active"));
  assert.equal(protectedPowerChanges, 0);
  assert.equal(protectedVoiceCount, 0);
  assert.equal(protectedEngine.getStatus().state.batteryLowActive, false);

  killSwitchActive = false;
  const resumedCheck = await protectedEngine.runCheck();
  assert.ok(resumedCheck.actions.some(action => action.type === "battery_low"));
  assert.equal(protectedPowerChanges, 1);
  assert.equal(protectedVoiceCount, 1);

  console.log("PASS: Auto-Macro repeat threshold, autonomous observation, battery saver/Kill Switch, RAM cooldown re-alert and daily briefing.");
} finally {
  closeMemoryDb();
  await fs.rm(tmpDataDir, { recursive: true, force: true }).catch(() => {});
}

import fs from "node:fs";
import path from "node:path";
import { DATA_ROOT } from "../ultron-memory/store.mjs";
import {
  analyzeGameFrame,
  analyzeGameWindow,
  resetGameVisionTracker
} from "../ultron-desktop/game-vision-client.mjs";
import {
  runNativeAgentCommand,
  releaseNativeInputs,
  withDesktopInputLock
} from "../ultron-desktop/native-client.mjs";
import { verifyVisibleTarget } from "../ultron-tools/native-and-agy.mjs";

function isKillSwitchActive() {
  return fs.existsSync(path.join(DATA_ROOT, "KILL_SWITCH"));
}

/**
 * Pure closed-loop policy for 2D driving / Hill Climb Racing.
 * Prioritizes safety (non-playing/blank abort), anti-backflip pitch stabilization,
 * airborne nose-dive recovery, low-fuel preservation, and slope-aware thrust.
 */
export function decideGameControl(obs, state = {}) {
  if (!obs || !obs.ok || obs.gameState !== "playing" || !obs.confidenceOk) {
    return {
      action: "release",
      combo: null,
      pedal: null,
      durationMs: 0,
      reason: obs?.gameState ? `non_playing_state:${obs.gameState}` : "invalid_observation"
    };
  }

  const car = obs.car || {};
  const fuel = obs.fuel || {};
  const terrain = obs.terrain || {};
  const pitch = Number.isFinite(Number(car.pitchDeg)) ? Number(car.pitchDeg) : 0;
  const slope = Number.isFinite(Number(terrain.slopeDeg)) ? Number(terrain.slopeDeg) : 0;
  const airborne = Boolean(terrain.airborne);
  const fuelRatio = fuel.fuelRatio !== null && fuel.fuelRatio !== undefined ? Number(fuel.fuelRatio) : null;
  const fuelCan = obs.nearestFuelCan || null;
  const noProgressStreak = Number(state.noProgressStreak || 0);

  // 1. Critical wheelie / backflip risk guard
  if (pitch > 24.0) {
    const ms = Math.min(240, Math.max(90, Math.round(90 + (pitch - 24) * 5)));
    return { action: "brake", combo: "LEFT", pedal: "brake", durationMs: ms, reason: `anti_backflip_pitch_${pitch.toFixed(1)}` };
  }

  // 2. Airborne pitch alignment relative to landing terrain slope
  if (airborne) {
    if (pitch < -20.0 || pitch < slope - 14.0) {
      const ms = Math.min(180, Math.max(80, Math.round(80 + Math.abs(slope - pitch) * 4)));
      return { action: "gas", combo: "RIGHT", pedal: "gas", durationMs: ms, reason: `air_nose_up_pitch_${pitch.toFixed(1)}` };
    }
    if (pitch > slope + 14.0) {
      const ms = Math.min(180, Math.max(80, Math.round(80 + (pitch - slope) * 4)));
      return { action: "brake", combo: "LEFT", pedal: "brake", durationMs: ms, reason: `air_level_nose_pitch_${pitch.toFixed(1)}` };
    }
    return { action: "coast", combo: null, pedal: null, durationMs: 0, reason: "air_stable_attitude" };
  }

  // 3. Recovery pulse when gas yielded no forward motion for several frames
  if (noProgressStreak >= 4) {
    return { action: "brake", combo: "LEFT", pedal: "brake", durationMs: 140, reason: `stall_rocking_streak_${noProgressStreak}` };
  }

  // 4. Steep downhill or crest caution
  if (slope < -18.0 && pitch < -10.0) {
    return { action: "brake", combo: "LEFT", pedal: "brake", durationMs: 110, reason: `steep_downhill_control_${slope.toFixed(1)}` };
  }

  // 5. Fuel urgency or climb priority
  if (fuelRatio !== null && fuelRatio < 0.25 && fuelCan && fuelCan.ahead > 0.05) {
    return { action: "gas", combo: "RIGHT", pedal: "gas", durationMs: 200, reason: `seek_fuel_can_ahead_${fuelCan.ahead.toFixed(2)}` };
  }

  if (slope > 12.0) {
    const ms = Math.min(280, Math.max(150, Math.round(150 + (slope - 12) * 5)));
    return { action: "gas", combo: "RIGHT", pedal: "gas", durationMs: ms, reason: `uphill_climb_slope_${slope.toFixed(1)}` };
  }

  return { action: "gas", combo: "RIGHT", pedal: "gas", durationMs: 160, reason: "cruise_forward" };
}

/**
 * Evaluates frame-to-frame motion and pitch feedback after applying a control step.
 */
export function evaluateControlFeedback(prevObs, curObs, prevDecision, prevState = {}) {
  const prevPitch = Number(prevObs?.car?.pitchDeg || 0);
  const curPitch = Number(curObs?.car?.pitchDeg || 0);
  const progress = Number(curObs?.motion?.forwardProgressPx || 0);
  const diff = Number(curObs?.motion?.frameDiff || 0);
  const prevFuel = prevObs?.fuel?.fuelRatio;
  const curFuel = curObs?.fuel?.fuelRatio;

  let noProgressStreak = Number(prevState.noProgressStreak || 0);
  if (prevDecision?.action === "gas" && progress <= 0.1 && diff < 0.015) {
    noProgressStreak += 1;
  } else if (progress > 0.5 || diff >= 0.025) {
    noProgressStreak = 0;
  }

  return {
    noProgressStreak,
    pitchDeltaDeg: Number((curPitch - prevPitch).toFixed(2)),
    forwardProgressPx: progress,
    frameDiff: diff,
    fuelDelta: (prevFuel != null && curFuel != null) ? Number((curFuel - prevFuel).toFixed(3)) : null,
    responsive: Boolean(progress > 0 || diff >= 0.01 || Math.abs(curPitch - prevPitch) >= 0.5)
  };
}

function resolvePedalPoint(target, pedal) {
  const b = target?.bounds || {};
  const left = Number(b.left || 0);
  const top = Number(b.top || 0);
  const w = Math.max(100, Number(b.width || 0));
  const h = Math.max(100, Number(b.height || 0));
  const relX = pedal === "brake" ? 0.12 : 0.88;
  const relY = 0.82;
  return {
    x: Math.round(left + w * relX),
    y: Math.round(top + h * relY)
  };
}

async function resolveGameHwnd(options = {}) {
  const explicitHwnd = Number(options.targetHwnd || options.hwnd || 0);
  if (explicitHwnd > 0) return explicitHwnd;
  const appHint = String(options.app || "HillClimbRacing").toLowerCase();
  const res = await runNativeAgentCommand("windows", {}, { timeoutMs: 6000 });
  const list = Array.isArray(res?.windows) ? res.windows : [];
  const match = list.find(w =>
    String(w.title || "").toLowerCase().includes(appHint) ||
    String(w.processPath || "").toLowerCase().includes(appHint)
  );
  return match ? Number(match.hwnd) : 0;
}

/**
 * Runs a bounded Vision -> Decision -> Input -> Feedback control loop for Hill Climb Racing.
 * Supports offline synthetic frame sequences via `framePaths` (for deterministic tests)
 * or live HWND PrintWindow/DXGI capture (`targetHwnd` or auto-matched `app`).
 */
export async function runGameControlLoop(options = {}) {
  const maxTicks = Math.max(1, Math.min(Number(options.maxTicks) || 12, 40));
  const maxDurationMs = Math.max(500, Math.min(Number(options.maxDurationMs) || 6000, 15000));
  const inputMode = options.inputMode === "mouse_pedal" ? "mouse_pedal" : "keyboard";
  const dryRun = Boolean(options.dryRun);
  const framePaths = Array.isArray(options.framePaths) ? options.framePaths : null;
  const scratchFrame = path.join(DATA_ROOT, "vision", "hillclimb-loop.bmp");

  if (!dryRun && isKillSwitchActive()) {
    return { ok: false, stoppedReason: "kill_switch", ticks: [], error: "Blocked by ULTRON emergency kill-switch." };
  }

  let hwnd = 0;
  let verifiedTarget = null;
  if (!framePaths) {
    hwnd = await resolveGameHwnd(options);
    if (!hwnd) {
      return {
        ok: false,
        stoppedReason: "window_not_found",
        ticks: [],
        error: "Game window HWND not found (on isolated desktops, run ULTRON in WinSta0\\Default)."
      };
    }
    if (!dryRun) {
      verifiedTarget = await verifyVisibleTarget(hwnd);
      const metrics = await runNativeAgentCommand("metrics", {}, { timeoutMs: 4000 });
      if (Number(metrics.foregroundHwnd) !== hwnd) {
        return {
          ok: false,
          hwnd,
          stoppedReason: "not_foreground",
          ticks: [],
          error: "Foreground window changed. Game window must be active in foreground before loop start."
        };
      }
    }
  }

  await resetGameVisionTracker();
  const startedAt = Date.now();
  const ticks = [];
  let prevObs = null;
  let prevDecision = null;
  let feedbackState = { noProgressStreak: 0 };
  let stoppedReason = "max_ticks";
  let lastComboHeld = "";

  const executeLoopBody = async () => {
    for (let i = 0; i < maxTicks; i++) {
      if (Date.now() - startedAt >= maxDurationMs) {
        stoppedReason = "max_duration_ms";
        break;
      }
      if (!dryRun && isKillSwitchActive()) {
        stoppedReason = "kill_switch";
        break;
      }

      const obs = framePaths
        ? await analyzeGameFrame({ imagePath: framePaths[Math.min(i, framePaths.length - 1)], resetTracker: i === 0 })
        : await analyzeGameWindow({ hwnd, outputPath: scratchFrame, resetTracker: i === 0 });

      if (!obs?.ok) {
        stoppedReason = obs?.stage || "vision_failed";
        ticks.push({ tick: i + 1, ok: false, error: obs?.error || "vision_failed" });
        break;
      }

      const feedback = prevObs ? evaluateControlFeedback(prevObs, obs, prevDecision, feedbackState) : null;
      if (feedback) feedbackState = { noProgressStreak: feedback.noProgressStreak };

      const decision = decideGameControl(obs, feedbackState);
      let inputRes = { ok: true, dryRun, eventsSent: 0, skipped: true };

      if (decision.action !== "release" && decision.action !== "coast") {
        if (inputMode === "mouse_pedal") {
          const fallbackTarget = verifiedTarget || { bounds: { left: 0, top: 0, width: obs.sourceSize?.width || 1280, height: obs.sourceSize?.height || 720 } };
          const pt = resolvePedalPoint(fallbackTarget, decision.pedal);
          lastComboHeld = "MOUSE_LEFT";
          inputRes = await runNativeAgentCommand("mouse", {
            x: pt.x,
            y: pt.y,
            action: "hold",
            durationMs: decision.durationMs,
            ...(dryRun ? {} : { expectedHwnd: hwnd }),
            dryRun
          }, { timeoutMs: Math.max(4000, decision.durationMs + 2500) });
        } else {
          lastComboHeld = decision.combo;
          inputRes = await runNativeAgentCommand("key_combo", {
            combo: decision.combo,
            durationMs: decision.durationMs,
            ...(dryRun ? {} : { expectedHwnd: hwnd }),
            dryRun
          }, { timeoutMs: Math.max(4000, decision.durationMs + 2500) });
        }
      } else if (!dryRun && (lastComboHeld || decision.action === "release")) {
        await releaseNativeInputs({ trackedOnly: false, ...(lastComboHeld ? { target: lastComboHeld } : {}) }).catch(() => {});
        lastComboHeld = "";
      }

      ticks.push({
        tick: i + 1,
        gameState: obs.gameState,
        car: obs.car,
        fuel: obs.fuel,
        terrain: obs.terrain,
        counts: { fuelCans: obs.fuelCans?.length || 0, coins: obs.coins?.length || 0 },
        feedback,
        decision,
        input: { ok: Boolean(inputRes.ok), dryRun: Boolean(inputRes.dryRun), aborted: Boolean(inputRes.aborted), released: Boolean(inputRes.released), eventsSent: inputRes.eventsSent || 0, error: inputRes.error || "" }
      });

      if (!inputRes.ok) {
        stoppedReason = inputRes.aborted ? "window_guard_abort" : "input_failed";
        break;
      }
      if (decision.action === "release" && i >= 1) {
        stoppedReason = decision.reason || "non_playing_state";
        break;
      }

      prevObs = obs;
      prevDecision = decision;
    }
  };

  try {
    if (dryRun) {
      await executeLoopBody();
    } else {
      await withDesktopInputLock("game_control_loop", executeLoopBody, Math.max(5000, maxDurationMs + 2000));
    }
  } finally {
    if (!dryRun) {
      await releaseNativeInputs({ trackedOnly: false, ...(lastComboHeld ? { target: lastComboHeld } : {}) }).catch(() => {});
    }
    if (!framePaths && fs.existsSync(scratchFrame)) {
      fs.rmSync(scratchFrame, { force: true });
    }
  }

  return {
    ok: ticks.length > 0 && !["kill_switch", "window_guard_abort", "input_failed", "capture", "capture_blank_frame"].includes(stoppedReason),
    dryRun,
    inputMode,
    hwnd: hwnd || null,
    stoppedReason,
    tickCount: ticks.length,
    elapsedMs: Date.now() - startedAt,
    ticks
  };
}

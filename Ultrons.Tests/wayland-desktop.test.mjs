import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  LINUX_AGENT_EXE,
  runNativeAgentCommand,
  getWaylandPortalStatus,
  pollDesktopEvents,
  shutdownNativeAgent
} from "../Ultrons.Execution/desktop/native-client.mjs";

assert.ok(fs.existsSync(LINUX_AGENT_EXE), "ultron_agent binary must exist");

try {
  // 1. Compositor & xdg-desktop-portal capability probe
  const portal = await getWaylandPortalStatus({ timeoutMs: 6000 });
  assert.equal(portal.ok, true);
  assert.equal(portal.backend, "linux_xdg_portal");
  assert.ok(Array.isArray(portal.limitations) && portal.limitations.length > 0, "must report honest compositor limitations");
  assert.equal(typeof portal.atspi2?.available, "boolean");
  assert.equal(typeof portal.pipewire?.gstPipewireSrc, "boolean");
  assert.ok(portal.portal && typeof portal.portal.available === "boolean");

  // 2. Documented ScreenCast & RemoteDesktop portal session setup (non-interactive prepare + dryRun)
  const scDry = await runNativeAgentCommand("portal_screencast_session", { dryRun: true }, { timeoutMs: 5000 });
  assert.equal(scDry.dryRun, true);
  assert.equal(scDry.userConsentRequired, true);
  if (portal.portal?.screenCast?.available) {
    assert.equal(scDry.ok, true);
    const scPrep = await runNativeAgentCommand("portal_screencast_session", { action: "prepare" }, { timeoutMs: 7000 });
    assert.equal(scPrep.ok, true);
    assert.equal(scPrep.sessionCreated, true);
    assert.equal(scPrep.started, false);
    assert.equal(scPrep.userConsentRequired, true);
    assert.equal(scPrep.permissionState, "awaiting_user_consent");
    assert.match(String(scPrep.sessionHandle || ""), /^\/org\/freedesktop\/portal\/desktop\/session\//);
  }

  const rdDry = await runNativeAgentCommand("portal_remotedesktop_session", { dryRun: true }, { timeoutMs: 5000 });
  assert.equal(rdDry.dryRun, true);
  assert.equal(rdDry.userConsentRequired, true);
  if (portal.portal?.remoteDesktop?.available) {
    assert.equal(rdDry.ok, true);
    const rdPrep = await runNativeAgentCommand("portal_remotedesktop_session", { action: "prepare" }, { timeoutMs: 7000 });
    if (rdPrep.ok) {
      assert.equal(rdPrep.sessionCreated, true);
      assert.equal(rdPrep.started, false);
      assert.equal(rdPrep.userConsentRequired, true);
      assert.equal(rdPrep.permissionState, "awaiting_user_consent");
    } else {
      assert.equal(rdPrep.responseCode, 2, "Only compositor session inhibition (responseCode=2) is expected when screen is locked/inhibited");
    }
  }

  // 3. AT-SPI2 bounded window & tree perception (excluding private unrelated apps)
  const winRes = await runNativeAgentCommand("windows", { max: 20 }, { timeoutMs: 8000 });
  assert.equal(winRes.ok, true);
  assert.ok(Array.isArray(winRes.windows));
  for (const w of winRes.windows) {
    assert.ok(!/keepass|1password|bitwarden|gnome-keyring|seahorse|pinentry|polkit/i.test(`${w.app} ${w.processPath}`), "private apps must be excluded");
    assert.equal(typeof w.foreground, "boolean");
    assert.equal(typeof w.role, "string");
    assert.equal(typeof w.accessibleId, "string");
  }
  const inspectWin = winRes.windows.find(w => w.app && !["gnome-shell", "gjs", "antigravity"].includes(w.app))
    || winRes.windows.find(w => w.app && !["gnome-shell", "gjs"].includes(w.app));
  if (inspectWin) {
    const tree = await runNativeAgentCommand("uia_tree", { hwnd: inspectWin.hwnd, maxDepth: 2, maxNodes: 12 }, { timeoutMs: 8000 });
    assert.equal(tree.ok, true);
    assert.ok(tree.nodeCount >= 1 && tree.nodeCount <= 12, "uia_tree must honor maxNodes bound");
    assert.ok(tree.window && Number(tree.window.hwnd) === Number(inspectWin.hwnd));
    const root = tree.nodes[0];
    assert.equal(root.path, "0");
    assert.equal(typeof root.role, "string");
    assert.equal(typeof root.accessibleId, "string");
    assert.ok(root.states && typeof root.states.enabled === "boolean" && typeof root.states.focused === "boolean" && typeof root.states.selected === "boolean");
    assert.ok(Array.isArray(root.actions));
  }

  // 4. Bounded AT-SPI2 live event subscription/poll without continuous recording
  const evDry = await pollDesktopEvents({ durationMs: 120, maxEvents: 10, dryRun: true });
  assert.equal(evDry.ok, true);
  assert.equal(evDry.dryRun, true);
  assert.equal(evDry.continuousRecording, false);
  assert.deepEqual(evDry.subscribedTypes, [
    "window:create", "window:destroy", "window:activate", "object:state-changed", "object:children-changed"
  ]);

  if (portal.atspi2?.available) {
    const evLive = await pollDesktopEvents({ durationMs: 120, maxEvents: 15 });
    assert.equal(evLive.ok, true);
    assert.equal(evLive.continuousRecording, false);
    assert.deepEqual(evLive.registeredTypes, evLive.subscribedTypes);
    assert.ok(Array.isArray(evLive.events) && evLive.events.length <= 15);
  }

  // 5. Screenshot pipeline verification
  const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), "ultron-wayland-test-"));
  try {
    const grabPath = path.join(tmpDir, "probe.bmp");
    const grab = await runNativeAgentCommand("screen_grab", { output: grabPath }, { timeoutMs: 8000 });
    assert.equal(grab.visionPolicy?.multimodalEnabled, true);
    assert.equal(grab.visionPolicy?.ocrForbidden, false);
    if (!grab.ok) {
      assert.equal(grab.contentVerified, false, "unpermitted Wayland capture must honestly report unverified/error");
    }

    // 6. Verify Rust native unit suite (AT-SPI, PNG crop/BMP verification, split /dev/uinput clamping & release)
    const manifest = path.resolve("Ultrons.Execution/engines/native-fast/Cargo.toml");
    const cargoBin = fs.existsSync(`${os.homedir()}/.cargo/bin/cargo`) ? `${os.homedir()}/.cargo/bin/cargo` : "cargo";
    const rustOut = execFileSync(cargoBin, ["test", "--manifest-path", manifest, "--lib"], {
      cwd: process.cwd(),
      encoding: "utf8",
      timeout: 30000
    });
    assert.match(rustOut, /test result: ok\./);

    const badUia = await runNativeAgentCommand("uia_action", { hwnd: 9999999, target: "btn", action: "invoke" }, { timeoutMs: 4000 });
    assert.equal(badUia.ok, false);
    const badEvents = await runNativeAgentCommand("desktop_events", { eventTypes: ["keyboard:keystroke"] }, { timeoutMs: 4000 });
    assert.equal(badEvents.ok, false);
  } finally {
    await fsp.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }

  console.log("PASS: Wayland Linux Desktop AT-SPI2 perception, semantic uia_action, bounded events, xdg-desktop-portal, and Vision!=OCR screenshot pipeline verified.");
} finally {
  await shutdownNativeAgent().catch(() => {});
}

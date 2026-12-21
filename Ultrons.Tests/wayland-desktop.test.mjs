import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  LINUX_AGENT_SCRIPT,
  resolveLinuxAgentPython,
  runNativeAgentCommand,
  getWaylandPortalStatus,
  pollDesktopEvents,
  shutdownNativeAgent
} from "../Ultrons.Execution/desktop/native-client.mjs";

assert.ok(fs.existsSync(LINUX_AGENT_SCRIPT), "linux_agent.py must exist");
if (!process.env.ULTRON_LINUX_AGENT_PYTHON && fs.existsSync("/usr/bin/python3")) {
  assert.equal(resolveLinuxAgentPython(), "/usr/bin/python3", "native-client must preserve /usr/bin/python3 for GI bindings");
}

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

    // 6. Comprehensive Python unit tests via /usr/bin/python3 -m unittest
    const pyTestPath = path.join(tmpDir, "test_linux_agent_wayland.py");
    await fsp.writeFile(pyTestPath, `
import importlib.util
import sys
import types
import unittest
from pathlib import Path
from unittest import mock

spec = importlib.util.spec_from_file_location("linux_agent", ${JSON.stringify(LINUX_AGENT_SCRIPT)})
la = importlib.util.module_from_spec(spec)
spec.loader.exec_module(la)

class FakeStateSet:
    def __init__(self, states):
        self._states = set(states)
    def contains(self, st):
        return st in self._states

class FakeExt:
    def __init__(self, x, y, w, h):
        self.x, self.y, self.width, self.height = x, y, w, h

class FakeComp:
    def __init__(self, bounds=(10, 20, 100, 30)):
        self._b = bounds
    def get_extents(self, _coord):
        return FakeExt(*self._b)

class FakeActionIface:
    def __init__(self, actions, on_do=None):
        self._actions = list(actions)
        self._on_do = on_do
        self.called = []
    def get_n_actions(self):
        return len(self._actions)
    def get_action_name(self, idx):
        return self._actions[idx]
    def do_action(self, idx):
        self.called.append((idx, self._actions[idx]))
        if self._on_do:
            return self._on_do(self._actions[idx])
        return True

class FakeTextIface:
    def __init__(self, text=""):
        self.text = text
    def get_character_count(self):
        return len(self.text)
    def get_text(self, start, end):
        return self.text[start:end]

class FakeEditableTextIface:
    def __init__(self, text_iface, accept=True):
        self._ti = text_iface
        self._accept = accept
    def set_text_contents(self, val):
        if not self._accept:
            return False
        self._ti.text = val
        return True

class FakeValueIface:
    def __init__(self, cur=50.0, mn=0.0, mx=100.0):
        self._cur, self._mn, self._mx = cur, mn, mx
    def get_current_value(self): return self._cur
    def get_minimum_value(self): return self._mn
    def get_maximum_value(self): return self._mx

class FakeSelectionIface:
    def __init__(self, children):
        self._children = children
    def select_child(self, idx):
        for i, ch in enumerate(self._children):
            st = la.Atspi.StateType.SELECTED
            if i == idx:
                ch._states.add(st)
            else:
                ch._states.discard(st)
        return True

class FakeNode:
    def __init__(self, role, name="", aid="", states=None, actions=None, text="", editable=False, accept_edit=True, value=None, bounds=(0, 0, 80, 24), on_do=None):
        self._role = role
        self._name = name
        self._aid = aid
        self._states = set(states or [la.Atspi.StateType.ENABLED, la.Atspi.StateType.SENSITIVE, la.Atspi.StateType.SHOWING, la.Atspi.StateType.VISIBLE])
        self._children = []
        self._parent = None
        self._idx = 0
        self._act = FakeActionIface(actions, on_do=on_do) if actions is not None else None
        self._txt = FakeTextIface(text) if (text or editable) else None
        self._edit = FakeEditableTextIface(self._txt, accept=accept_edit) if editable else None
        self._val = FakeValueIface(*value) if value is not None else None
        self._comp = FakeComp(bounds) if bounds else None
        self._sel = None
    def add_child(self, child):
        child._parent = self
        child._idx = len(self._children)
        self._children.append(child)
        return child
    def get_role_name(self): return self._role
    def get_name(self): return self._name
    def get_accessible_id(self): return self._aid
    def get_state_set(self): return FakeStateSet(self._states)
    def get_child_count(self): return len(self._children)
    def get_child_at_index(self, i): return self._children[i]
    def get_parent(self): return self._parent
    def get_index_in_parent(self): return self._idx
    def get_action_iface(self): return self._act
    def get_text_iface(self): return self._txt
    def get_editable_text_iface(self): return self._edit
    def get_value_iface(self): return self._val
    def get_component_iface(self): return self._comp
    def get_selection_iface(self): return self._sel

class WaylandAgentTests(unittest.TestCase):
    def setUp(self):
        S = la.Atspi.StateType
        self.win = FakeNode("frame", "Demo App", "demo-win", bounds=(10, 20, 800, 600))
        self.pw = self.win.add_child(FakeNode("password text", "Master Secret", "pw-1", text="s3cr3t", editable=True))
        self.entry = self.win.add_child(FakeNode("text", "Search Box", "search-id", text="old", editable=True, states=[S.ENABLED, S.SENSITIVE, S.EDITABLE, S.SHOWING, S.VISIBLE]))
        def on_btn(act_name):
            return act_name == "click"
        self.btn = self.win.add_child(FakeNode("push button", "Save", "save-btn", actions=["context-menu", "click"], on_do=on_btn))
        self.disabled_btn = self.win.add_child(FakeNode("push button", "DisabledBtn", "dis-btn", states=[S.VISIBLE], actions=["click"]))
        def on_chk(_):
            if S.CHECKED in self.chk._states:
                self.chk._states.discard(S.CHECKED)
            else:
                self.chk._states.add(S.CHECKED)
            return True
        self.chk = self.win.add_child(FakeNode("check box", "Enable Sync", "chk-sync", states=[S.ENABLED, S.SENSITIVE, S.CHECKABLE, S.SHOWING, S.VISIBLE], actions=["toggle"], on_do=on_chk))
        def on_exp(act_name):
            if act_name == "expand":
                self.exp._states.add(S.EXPANDED); self.exp._states.discard(S.COLLAPSED)
            elif act_name == "collapse":
                self.exp._states.discard(S.EXPANDED); self.exp._states.add(S.COLLAPSED)
            return True
        self.exp = self.win.add_child(FakeNode("tree item", "Advanced", "exp-1", states=[S.ENABLED, S.SENSITIVE, S.EXPANDABLE, S.COLLAPSED, S.SHOWING, S.VISIBLE], actions=["expand", "collapse"], on_do=on_exp))
        self.listbox = self.win.add_child(FakeNode("list", "Items", "list-1"))
        self.item = self.listbox.add_child(FakeNode("list item", "Option B", "opt-b", states=[S.ENABLED, S.SENSITIVE, S.SELECTABLE, S.SHOWING, S.VISIBLE]))
        self.listbox._sel = FakeSelectionIface([self.item])
        self.slider = self.win.add_child(FakeNode("slider", "Gain", "gain-slider", value=(72.0, 0.0, 100.0)))
        self.row = {"hwnd": 12345, "pid": 4242, "app": "demo", "title": "Demo App", "role": "frame", "accessibleId": "demo-win", "processPath": "/usr/bin/demo", "bounds": {"left": 10, "top": 20, "width": 800, "height": 600}}

    def test_private_app_filter(self):
        self.assertTrue(la._is_private_app("KeePassXC", "/usr/bin/keepassxc"))
        self.assertTrue(la._is_private_app("gcr-prompter", "/usr/libexec/gcr-prompter"))
        self.assertFalse(la._is_private_app("org.gnome.Calculator", "/usr/bin/gnome-calculator"))

    def test_uia_tree_and_password_redaction(self):
        with mock.patch.object(la, "_find_window_acc", return_value=(self.row, self.win)):
            res = la.cmd_uia_tree({"hwnd": 12345, "maxDepth": 3, "maxNodes": 50})
        self.assertTrue(res["ok"])
        self.assertEqual(res["window"]["title"], "Demo App")
        pw_node = next(n for n in res["nodes"] if n["accessibleId"] == "pw-1")
        self.assertTrue(pw_node["isPassword"])
        self.assertEqual(pw_node["text"], "")
        self.assertEqual(pw_node["name"], "")
        btn_node = next(n for n in res["nodes"] if n["accessibleId"] == "save-btn")
        self.assertEqual(btn_node["actions"], ["context-menu", "click"])
        self.assertEqual(btn_node["bounds"], {"left": 0, "top": 0, "width": 80, "height": 24})
        slider_node = next(n for n in res["nodes"] if n["accessibleId"] == "gain-slider")
        self.assertEqual(slider_node["value"]["current"], 72.0)

    def test_uia_read_text_refuses_password(self):
        with mock.patch.object(la, "_find_window_acc", return_value=(self.row, self.win)):
            denied = la.cmd_uia_read_text({"hwnd": 12345, "target": "pw-1"})
            self.assertFalse(denied["ok"])
            ok_txt = la.cmd_uia_read_text({"hwnd": 12345, "target": "search-id"})
            self.assertTrue(ok_txt["ok"])
            self.assertIn("old", ok_txt["text"])

    def test_uia_actions_named_discovery_and_postconditions(self):
        with mock.patch.object(la, "_find_window_acc", return_value=(self.row, self.win)):
            # invoke discovers 'click' at index 1 (not hardcoded index 0)
            inv = la.cmd_uia_action({"hwnd": 12345, "target": "save-btn", "action": "invoke"})
            self.assertTrue(inv["ok"])
            self.assertEqual(inv["matchedAction"], "click")
            self.assertEqual(self.btn._act.called, [(1, "click")])

            # disabled button rejected before running
            dis = la.cmd_uia_action({"hwnd": 12345, "target": "dis-btn", "action": "invoke"})
            self.assertFalse(dis["ok"])
            self.assertEqual(self.disabled_btn._act.called, [])

            # toggle verifies checked state changed False -> True
            tog = la.cmd_uia_action({"hwnd": 12345, "target": "chk-sync", "action": "toggle"})
            self.assertTrue(tog["ok"])
            self.assertTrue(tog["postcondition"]["verified"])
            self.assertFalse(tog["beforeState"]["states"]["checked"])
            self.assertTrue(tog["afterState"]["states"]["checked"])

            # non-toggleable button rejects toggle
            bad_tog = la.cmd_uia_action({"hwnd": 12345, "target": "save-btn", "action": "toggle"})
            self.assertFalse(bad_tog["ok"])

            # select via parent Selection interface verifies selected == True
            sel = la.cmd_uia_action({"hwnd": 12345, "target": "opt-b", "action": "select"})
            self.assertTrue(sel["ok"])
            self.assertEqual(sel["matchedAction"], "select_child")
            self.assertTrue(sel["afterState"]["states"]["selected"])

            # expand + collapse verify expanded/collapsed postconditions
            exp = la.cmd_uia_action({"hwnd": 12345, "target": "exp-1", "action": "expand"})
            self.assertTrue(exp["ok"])
            self.assertTrue(exp["afterState"]["states"]["expanded"])
            col = la.cmd_uia_action({"hwnd": 12345, "target": "exp-1", "action": "collapse"})
            self.assertTrue(col["ok"])
            self.assertTrue(col["afterState"]["states"]["collapsed"])

            # set_text verifies readback
            st = la.cmd_uia_action({"hwnd": 12345, "target": "search-id", "action": "set_text", "value": "Wayland 26.04"})
            self.assertTrue(st["ok"])
            self.assertEqual(st["afterState"]["text"], "Wayland 26.04")

            # dryRun validates without mutating
            dr = la.cmd_uia_action({"hwnd": 12345, "target": "search-id", "action": "set_text", "value": "Changed", "dryRun": True})
            self.assertTrue(dr["ok"])
            self.assertTrue(dr["dryRun"])
            self.assertEqual(self.entry._txt.text, "Wayland 26.04")

    def test_desktop_events_rejects_disallowed_types(self):
        res = la.cmd_desktop_events({"eventTypes": ["keyboard:keystroke"]})
        self.assertFalse(res["ok"])

    def test_portal_denied_reported_honestly(self):
        fake_bus = mock.MagicMock()
        with mock.patch.object(la, "_dbus_session_bus", return_value=fake_bus), \\
             mock.patch.object(la, "_dbus_has_name", return_value=True), \\
             mock.patch.object(la, "_portal_close", create=True), \\
             mock.patch.object(la, "_close_portal_session"), \\
             mock.patch.object(la, "_portal_request_call", side_effect=[
                 (True, 0, {"session_handle": "/org/freedesktop/portal/desktop/session/1/s1"}, ""),
                 (True, 0, {}, ""),
                 (True, 1, {}, ""),
             ]):
            res = la.cmd_portal_screencast_session({"action": "start"})
        self.assertFalse(res["ok"])
        self.assertTrue(res["permissionDenied"])
        self.assertEqual(res["responseCode"], 1)

    def test_screenshot_blank_vs_verified_bmp_conversion(self):
        from PIL import Image, ImageDraw
        tmp = Path(${JSON.stringify(tmpDir)})
        blank_png = tmp / "blank.png"
        out_bmp = tmp / "out.bmp"
        Image.new("RGB", (200, 200), (0, 0, 0)).save(blank_png, format="PNG")
        saved, verified, _ = la._verify_and_save_image(blank_png, out_bmp)
        self.assertTrue(saved)
        self.assertFalse(verified)

        rich_png = tmp / "rich.png"
        im = Image.new("RGB", (300, 200), (20, 40, 80))
        ImageDraw.Draw(im).rectangle([40, 40, 220, 150], fill=(240, 180, 60))
        im.save(rich_png, format="PNG")
        saved2, verified2, meta = la._verify_and_save_image(rich_png, out_bmp, {"left": 20, "top": 20, "width": 200, "height": 140})
        self.assertTrue(saved2)
        self.assertTrue(verified2)
        self.assertEqual(meta["format"], "BMP")
        self.assertEqual((meta["width"], meta["height"]), (200, 140))

    def test_remotedesktop_session_dispatch_vs_unpermitted_wayland(self):
        with mock.patch.dict(la.os.environ, {"WAYLAND_DISPLAY": "wayland-0", "XDG_SESSION_TYPE": "wayland"}, clear=False):
            la._PORTAL_SESSIONS.clear()
            with mock.patch.object(la, "_dispatch_uinput_or_ydotool", return_value=None), \\
                 mock.patch.object(la, "_load_portal_tokens", return_value={}):
                denied = la.cmd_window_or_input_action("type_text", {"text": "abc"})
            self.assertFalse(denied["ok"])
            self.assertEqual(denied["eventsSent"], 0)
            self.assertTrue(denied["permissionRequired"])

            la._PORTAL_SESSIONS["/org/freedesktop/portal/desktop/session/1/rd1"] = {
                "interface": "org.freedesktop.portal.RemoteDesktop",
                "started": True,
                "streams": []
            }
            fake_proxy = mock.MagicMock()
            with mock.patch.object(la, "_dbus_session_bus", return_value=mock.MagicMock()), \\
                 mock.patch.object(la.Gio.DBusProxy, "new_sync", return_value=fake_proxy):
                ok_res = la.cmd_window_or_input_action("type_text", {"text": "hi"})
            self.assertTrue(ok_res["ok"])
            self.assertEqual(ok_res["backend"], "xdg_portal_remotedesktop")
            self.assertEqual(ok_res["eventsSent"], 4)
            la._PORTAL_SESSIONS.clear()

if __name__ == "__main__":
    suite = unittest.defaultTestLoader.loadTestsFromTestCase(WaylandAgentTests)
    res = unittest.TextTestRunner(verbosity=2).run(suite)
    sys.exit(0 if res.wasSuccessful() else 1)
`, "utf8");
    const pyOut = execFileSync(resolveLinuxAgentPython(), [pyTestPath], {
      cwd: process.cwd(),
      encoding: "utf8",
      timeout: 20000
    });
    process.stdout.write(pyOut);
  } finally {
    await fsp.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }

  console.log("PASS: Wayland Linux Desktop AT-SPI2 perception, semantic uia_action, bounded events, xdg-desktop-portal, and Vision!=OCR screenshot pipeline verified.");
} finally {
  await shutdownNativeAgent().catch(() => {});
}

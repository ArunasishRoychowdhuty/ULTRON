import assert from "node:assert/strict";
import { APP_ADAPTERS, listAppAdapters } from "../Ultrons.Execution/app-adapters/adapters.mjs";
import {
  validateDesktopAppControlRequest,
  listDesktopAppControlProfiles
} from "../Ultrons.Execution/app-adapters/desktop-control.mjs";

const profiles = listDesktopAppControlProfiles();
for (const id of ["editor", "files", "edge", "chrome", "firefox", "vscode", "writer", "calc", "impress", "gimp", "calculator"]) {
  assert.ok(APP_ADAPTERS[id], "app profile must exist: " + id);
}
assert.ok(profiles.length >= 12, "desktop control should expose common app profiles");
assert.ok(profiles.every(x => x.genericActions.includes("uia_action")), "each profile must expose the generic UIA control path");

const listed = listAppAdapters();
assert.ok(listed.every(x => x.genericControl?.enabled === true), "all app profiles must advertise generic window control");

const appInspect = validateDesktopAppControlRequest({ app: "chrome", action: "inspect" });
assert.equal(appInspect.app, "chrome");
assert.equal(appInspect.action, "inspect");
assert.equal(appInspect.includeCapture, false);

const appTabSwitch = validateDesktopAppControlRequest({ app: "chrome", action: "key_combo", combo: "CTRL+TAB", purpose: "Move to the next browser tab" });
assert.equal(appTabSwitch.combo, "CTRL+TAB");
const genericTextVerification = validateDesktopAppControlRequest({
  targetHwnd: 123456, action: "type_text", text: "hello", verifyElement: "Search field",
  purpose: "Enter ordinary local text"
});
assert.equal(genericTextVerification.verifyElement, "Search field");

const hwndInspect = validateDesktopAppControlRequest({ targetHwnd: 123456, action: "uia_tree", maxDepth: 99, maxNodes: 500 });
assert.equal(hwndInspect.targetHwnd, 123456);
assert.equal(hwndInspect.maxDepth, 4);
assert.equal(hwndInspect.maxNodes, 120);

const uiaSetText = validateDesktopAppControlRequest({
  targetHwnd: 123456,
  action: "uia_action",
  element: "Search box",
  uiaAction: "set_text",
  value: "hello",
  purpose: "Fill a local search field"
});
assert.equal(uiaSetText.uiaAction, "set_text");

assert.throws(() => validateDesktopAppControlRequest({ action: "inspect" }), /targetHwnd, app name, or titleContains/i);
const dynamicAppReq = validateDesktopAppControlRequest({ app: "spotify", action: "inspect" });
assert.equal(dynamicAppReq.app, "spotify");
assert.throws(() => validateDesktopAppControlRequest({ app: "chrome", action: "uia_action", element: "", purpose: "Inspect app controls" }), /element is required/i);
assert.throws(() => validateDesktopAppControlRequest({ app: "chrome", action: "uia_action", element: "Search", uiaAction: "delete", purpose: "Change app state safely" }), /Unsupported UIA action/i);
assert.throws(() => validateDesktopAppControlRequest({ app: "chrome", action: "type_text", text: "x".repeat(4001), purpose: "Enter ordinary text" }), /1-4000/i);
const pasteReq = validateDesktopAppControlRequest({ app: "chrome", action: "key_combo", combo: "CTRL+V", purpose: "Paste clipboard contents" });
assert.equal(pasteReq.combo, "CTRL+V");
const emergencyReq = validateDesktopAppControlRequest({ app: "chrome", action: "key_combo", combo: "CTRL+ALT+DELETE", purpose: "Send emergency combo" });
assert.equal(emergencyReq.combo, "CTRL+ALT+DELETE");
assert.throws(() => validateDesktopAppControlRequest({ app: "chrome", action: "key_combo", combo: "", purpose: "Empty combo" }), /combo is required/i);
assert.throws(() => validateDesktopAppControlRequest({ app: "chrome", action: "mouse", mouseAction: "click", x: 12.5, y: 40 }), /Integer x and y/i);
assert.throws(() => validateDesktopAppControlRequest({ app: "chrome", action: "focus", purpose: "short" }), /purpose/i);

console.log("PASS: universal 2D desktop app-control profiles, request validation, UIA/input normalization, and bounds.");

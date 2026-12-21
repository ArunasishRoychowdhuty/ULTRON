// ULTRON CDP Browser Automation Test Suite
// Verifies zero-dependency CDP browser engine against an ephemeral local HTTP test server.

import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import {
  browser_open,
  browser_navigate,
  browser_snapshot,
  browser_click,
  browser_type,
  browser_screenshot,
  browser_eval,
  browser_close,
  validateUrl,
  findBrowserExecutable,
  isBrowserOpen
} from "../Ultrons.Execution/tools/browser-automation.mjs";

console.log("Starting Browser Automation E2E Test Suite...");

// 1. Verify Browser Executable Discovery
let executable = null;
try {
  executable = findBrowserExecutable();
  assert.ok(executable, "Should find a viable browser executable");
  assert.ok(fs.existsSync(executable), `Browser executable must exist on disk: ${executable}`);
  console.log(`PASS: Found browser executable: ${executable}`);
} catch (err) {
  if (process.platform === "win32") throw err;
  console.log("SKIP: No Chromium/Chrome/Edge CDP binary installed on this Linux host (" + err.message + ")");
}

// 2. Verify Strict URL Scheme Guards (Security Testing)
console.log("Testing strict URL scheme guards...");
assert.throws(
  () => validateUrl("file:///etc/passwd"),
  /Strict URL security guard/i,
  "Must block file:// scheme"
);
assert.throws(
  () => validateUrl("javascript:alert(document.cookie)"),
  /Strict URL security guard/i,
  "Must block javascript: scheme"
);
assert.throws(
  () => validateUrl("data:text/html,<h1>XSS</h1>"),
  /Strict URL security guard/i,
  "Must block data: scheme"
);
assert.throws(
  () => validateUrl("vbscript:msgbox(1)"),
  /Strict URL security guard/i,
  "Must block vbscript: scheme"
);
assert.throws(
  () => validateUrl("ftp://example.com/files"),
  /Strict URL security guard/i,
  "Must block ftp: scheme"
);
assert.throws(
  () => validateUrl(""),
  /non-empty string/i,
  "Must block empty URL string"
);

// Allowed schemes
assert.equal(validateUrl("http://127.0.0.1:8080/test"), "http://127.0.0.1:8080/test");
assert.equal(validateUrl("https://example.com/path?q=1"), "https://example.com/path?q=1");
assert.equal(validateUrl("about:blank", { allowBlank: true }), "about:blank");
console.log("PASS: Strict URL scheme guards block unauthorized protocols.");

if (!executable) {
  console.log("PASS: Browser URL security guards verified; live CDP E2E skipped because no Chrome/Chromium/Edge binary is installed.");
  process.exit(0);
}

// 3. Spin Up Ephemeral Local HTTP Test Server
const server = http.createServer((req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || "127.0.0.1"}`);
  if (url.pathname === "/") {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(`<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <title>ULTRON Browser Automation Test Page</title>
  <style>
    body { font-family: sans-serif; padding: 20px; }
    .box { margin-bottom: 12px; }
    .wide-container { width: 800px; padding: 40px; background: #eee; }
  </style>
</head>
<body>
  <h1>ULTRON Automation</h1>
  <p id="intro">CDP headless browser testing for ULTRON personal AI.</p>
  
  <div class="box">
    <a id="page2-link" href="/page2">Go to Page 2</a>
    <a id="ext-link" href="https://example.com/docs" title="Documentation">External Docs</a>
    <!-- Malicious and non-http links that MUST be filtered out -->
    <a id="js-link1" href="javascript:alert(1)">JS Link 1</a>
    <a id="js-link2" href="  JAVASCRIPT:void(0)">JS Link 2</a>
    <a id="data-link" href="data:text/html,<h1>bad</h1>">Data Link</a>
    <a id="vbs-link" href="vbscript:msgbox(1)">VBS Link</a>
    <a id="file-link" href="file:///C:/test.txt">File Link</a>
  </div>

  <form id="test-form" onsubmit="event.preventDefault(); window.formSubmitted = true;">
    <div class="box">
      <label for="username">Username:</label>
      <input id="username" name="user" type="text" placeholder="Enter username" />
    </div>
    <div class="box">
      <label for="pwd">Password:</label>
      <input id="pwd" name="pass" type="password" value="secret123" />
    </div>
    <div class="box">
      <label><input id="remember" name="remember_me" type="checkbox" checked /> Remember Me</label>
    </div>
    <div class="box">
      <select id="role" name="role">
        <option value="admin">Administrator</option>
        <option value="guest">Guest</option>
      </select>
    </div>
    <div class="box">
      <textarea id="notes" name="notes">Initial notes</textarea>
    </div>
    <div class="box">
      <button id="action-btn" type="button" onclick="window.btnClicked = true; document.getElementById('btn-result').innerText = 'Clicked Successfully!';">Click Me</button>
      <span id="btn-result">Waiting</span>
    </div>

    <!-- Nested container trap for click({ text }) testing -->
    <div id="nested-parent" class="wide-container" onclick="window.parentDivClicked = true;">
      <button id="nested-btn" type="button" style="width: 120px;" onclick="window.nestedBtnClicked = true; event.stopPropagation();">Submit Order</button>
    </div>
  </form>

  <script>
    window.appReady = true;
    window.btnClicked = false;
    window.formSubmitted = false;
    window.nestedBtnClicked = false;
    window.parentDivClicked = false;
  </script>
</body>
</html>`);
    return;
  }

  if (url.pathname === "/page2") {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(`<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <title>ULTRON Test Page 2</title>
</head>
<body>
  <h1>Page Two Loaded</h1>
  <p id="page2-desc">Successfully navigated to secondary route.</p>
  <a href="/">Back to Home</a>
</body>
</html>`);
    return;
  }

  res.writeHead(404, { "content-type": "text/plain" });
  res.end("Not Found");
});

await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const port = server.address().port;
const baseUrl = `http://127.0.0.1:${port}`;
console.log(`Ephemeral test HTTP server listening on ${baseUrl}`);

let browserPid = null;

try {
  // 4. Test browser_open scheme guard on invalid url
  await assert.rejects(
    async () => {
      await browser_open({ url: "file:///C:/secret.txt" });
    },
    /Strict URL security guard/i,
    "browser_open must reject file:// URLs"
  );

  // 5. Test browser_open with local test page
  console.log("Opening browser to test page...");
  const openRes = await browser_open({ url: `${baseUrl}/` });
  assert.equal(openRes.ok, true, "browser_open should return ok: true");
  assert.ok(openRes.pid > 0, "Browser process must have a valid PID");
  browserPid = openRes.pid;
  assert.equal(openRes.url, `${baseUrl}/`, "URL should match destination");
  assert.equal(openRes.title, "ULTRON Browser Automation Test Page", "Title should match page title");
  assert.ok(isBrowserOpen(), "isBrowserOpen() must return true");
  console.log(`PASS: browser_open launched ${openRes.browser} (PID ${openRes.pid}) and navigated to ${openRes.url}`);

  // 6. Test browser_snapshot (Text, Links, Form Fields, and strict link protocol filtering)
  console.log("Testing browser_snapshot and link protocol filtering...");
  const snapshot = await browser_snapshot();
  assert.equal(snapshot.ok, true);
  assert.equal(snapshot.title, "ULTRON Browser Automation Test Page");
  assert.ok(snapshot.text.includes("ULTRON Automation"), "Snapshot text must contain page heading");
  assert.ok(snapshot.text.includes("CDP headless browser testing"), "Snapshot text must contain intro text");

  // Verify only http: and https: links are extracted (Finding 4 audit check)
  assert.ok(snapshot.links.length >= 2, "Should extract valid http/https links");
  for (const l of snapshot.links) {
    const u = new URL(l.href);
    assert.ok(u.protocol === "http:" || u.protocol === "https:", `Link ${l.href} must be http or https`);
    assert.ok(!l.href.includes("javascript:"), "Must not include javascript: links");
    assert.ok(!l.href.includes("data:"), "Must not include data: links");
    assert.ok(!l.href.includes("vbscript:"), "Must not include vbscript: links");
    assert.ok(!l.href.includes("file:"), "Must not include file: links");
  }
  const page2Link = snapshot.links.find((l) => l.href.includes("/page2"));
  assert.ok(page2Link, "Should find link to /page2");
  assert.equal(page2Link.text, "Go to Page 2");

  // Verify form fields extracted
  const userField = snapshot.fields.find((f) => f.name === "user");
  assert.ok(userField, "Should extract username input field");
  assert.equal(userField.placeholder, "Enter username");

  const pwdField = snapshot.fields.find((f) => f.name === "pass");
  assert.ok(pwdField, "Should extract password field");
  assert.equal(pwdField.value, "***", "Password fields must have masked value");

  const checkField = snapshot.fields.find((f) => f.name === "remember_me");
  assert.ok(checkField, "Should extract checkbox field");
  assert.equal(checkField.checked, true, "Checkbox state should be checked");

  const btnField = snapshot.fields.find((f) => f.id === "action-btn");
  assert.ok(btnField, "Should extract button");
  assert.equal(btnField.text, "Click Me");

  // Test bounded limits
  const boundedSnapshot = await browser_snapshot({
    maxTextLength: 30,
    maxLinks: 1,
    maxFields: 2
  });
  assert.ok(boundedSnapshot.text.length <= 60, "Bounded text length should respect maxTextLength limit");
  assert.equal(boundedSnapshot.links.length, 1, "Bounded links should respect maxLinks limit");
  assert.equal(boundedSnapshot.fields.length, 2, "Bounded fields should respect maxFields limit");
  console.log("PASS: browser_snapshot extracted text, links, masked fields, and enforced bounded limits & link scheme guards.");

  // 7. Test browser_type
  console.log("Testing browser_type...");
  const typeRes = await browser_type({
    selector: "#username",
    text: "ultron_admin_user",
    clear: true
  });
  assert.equal(typeRes.ok, true);
  assert.equal(typeRes.typed, true);
  assert.equal(typeRes.selector, "#username");

  // Verify typed value in DOM via eval
  const typedVal = await browser_eval("document.querySelector('#username').value");
  assert.equal(typedVal.value, "ultron_admin_user", "Typed value must be present in DOM");

  // Test clear and re-type
  await browser_type({
    selector: "#username",
    text: "replaced_user",
    clear: true
  });
  const replacedVal = await browser_eval("document.querySelector('#username').value");
  assert.equal(replacedVal.value, "replaced_user", "Clear flag must replace existing input value");
  console.log("PASS: browser_type successfully typed into input element and verified value.");

  // 8. Test browser_click (including nested container DOM-order trap from Finding 1)
  console.log("Testing browser_click by selector and text...");
  const clickRes = await browser_click({ selector: "#action-btn" });
  assert.equal(clickRes.ok, true);
  assert.equal(clickRes.clicked, true);
  assert.ok(clickRes.target.x > 0 && clickRes.target.y > 0, "Should target computed element center");

  const btnState = await browser_eval("window.btnClicked");
  assert.equal(btnState.value, true, "Button click must fire onclick event in browser");

  const btnResultText = await browser_eval("document.getElementById('btn-result').innerText");
  assert.equal(btnResultText.value, "Clicked Successfully!", "DOM update from button click must be visible");

  // Finding 1 regression test: Clicking text "Submit Order" inside 800px wide parent <div>
  console.log("Testing nested container DOM-order trap fix: click by text 'Submit Order'...");
  await browser_eval("window.nestedBtnClicked = false; window.parentDivClicked = false;");
  const nestedClickRes = await browser_click({ text: "Submit Order" });
  assert.equal(nestedClickRes.ok, true);

  const nestedBtnState = await browser_eval("window.nestedBtnClicked");
  assert.equal(nestedBtnState.value, true, "Button inside parent container must receive the click!");
  console.log("PASS: browser_click prioritized interactive button over parent container correctly.");

  // 9. Test browser_eval (including Finding 2 non-serializable object check)
  console.log("Testing browser_eval and circular/non-serializable object handling...");
  const mathRes = await browser_eval("100 * 42");
  assert.equal(mathRes.ok, true);
  assert.equal(mathRes.value, 4200);

  const asyncRes = await browser_eval("new Promise(r => setTimeout(() => r('async_result_123'), 50))");
  assert.equal(asyncRes.ok, true);
  assert.equal(asyncRes.value, "async_result_123");

  const errRes = await browser_eval("null.undefinedProperty()");
  assert.equal(errRes.ok, false);
  assert.ok(errRes.error, "Evaluation errors should be caught and returned safely");

  // Finding 2 audit check: evaluating non-JSON-serializable window object must return { ok: false, error: ... }
  console.log("Testing browser_eval('window') non-serializable object handling...");
  const windowEvalRes = await browser_eval("window");
  assert.equal(windowEvalRes.ok, false, "Evaluating window object should not throw; returns ok: false");
  assert.ok(windowEvalRes.error, "Should contain descriptive error message");

  // Test bounded output serialization limit
  const bigRes = await browser_eval({
    expression: "'A'.repeat(80000)",
    maxOutputLength: 200
  });
  assert.equal(bigRes.ok, true);
  assert.ok(bigRes.value.length <= 250, "Eval output must be bounded by maxOutputLength");
  console.log("PASS: browser_eval evaluated expressions, promises, circular window objects, and bounded outputs.");

  // 10. Test browser_screenshot
  console.log("Testing browser_screenshot...");
  const ssRes = await browser_screenshot({ format: "png" });
  assert.equal(ssRes.ok, true);
  assert.equal(ssRes.format, "png");
  assert.ok(ssRes.data && ssRes.data.length > 500, "Screenshot should return valid base64 string");
  assert.ok(ssRes.sizeBytes > 500, "Screenshot size in bytes should be positive");

  // Verify PNG signature (iVBORw0KGgo is base64 for 0x89 0x50 0x4E 0x47 0x0D 0x0A 0x1A 0x0A)
  assert.ok(ssRes.data.startsWith("iVBORw0KGgo"), "Screenshot must be a valid PNG base64 stream");
  console.log(`PASS: browser_screenshot captured PNG (${ssRes.sizeBytes} bytes).`);

  // 11. Test browser_navigate & failed navigation timer cleanup (Finding 3)
  console.log("Testing browser_navigate to secondary page...");
  // Guard check: navigate rejecting dangerous scheme
  await assert.rejects(
    async () => {
      await browser_navigate("javascript:void(0)");
    },
    /Strict URL security guard/i,
    "browser_navigate must reject javascript: URLs"
  );

  // Finding 3 check: failed navigation to unreachable address must reject without leaking timers
  console.log("Testing failed navigation cancellation...");
  await assert.rejects(
    async () => {
      // Port 1 is blocked/unreachable
      await browser_navigate("http://127.0.0.1:1/unreachable", 1500);
    },
    /Navigation failed|timed out/i,
    "Unreachable navigation must fail cleanly"
  );

  const navRes = await browser_navigate(`${baseUrl}/page2`);
  assert.equal(navRes.ok, true);
  assert.equal(navRes.url, `${baseUrl}/page2`);
  assert.equal(navRes.title, "ULTRON Test Page 2");

  const page2Snapshot = await browser_snapshot();
  assert.ok(page2Snapshot.text.includes("Page Two Loaded"), "Navigated page content should be visible in snapshot");
  console.log("PASS: browser_navigate transitioned to /page2 with title, error cancellation, and DOM verification.");

  // 12. Test browser_close and child-process teardown
  console.log("Testing browser_close and teardown...");
  const closeRes = await browser_close();
  assert.equal(closeRes.ok, true);
  assert.equal(closeRes.closed, true);
  assert.equal(isBrowserOpen(), false, "isBrowserOpen() must return false after browser_close()");

  // Ensure commands fail cleanly when browser is closed
  await assert.rejects(
    async () => {
      await browser_snapshot();
    },
    /Browser is not open/i,
    "Tools must reject calls when browser is not open"
  );

  // Give OS a moment to finish process cleanup
  await new Promise((r) => setTimeout(r, 600));

  // Verify process has exited
  if (browserPid) {
    let alive = false;
    try {
      process.kill(browserPid, 0);
      alive = true;
    } catch (e) {
      alive = false;
    }
    assert.equal(alive, false, `Browser process PID ${browserPid} must be terminated`);
  }
  console.log("PASS: browser_close cleanly shut down CDP session and terminated child process.");

} finally {
  // Always close server and ensure browser session cleanup
  await browser_close().catch(() => {});
  await new Promise((resolve) => server.close(resolve));
  console.log("Ephemeral test HTTP server closed.");
}

console.log("\n=======================================================");
console.log("ALL BROWSER AUTOMATION CDP TESTS PASSED SUCCESSFULLY!");
console.log("=======================================================\n");

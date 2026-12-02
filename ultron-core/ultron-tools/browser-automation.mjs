// ULTRON CDP Browser Automation Engine
// Zero-dependency Node.js browser automation using Node v26 native WebSocket + Chrome DevTools Protocol (CDP)
// Connects to local headless Chrome/Edge or Chrome Headless Shell.

import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";

// Security Limits & Defaults
export const DEFAULT_VIEWPORT = { width: 1280, height: 800 };
export const DEFAULT_TIMEOUT_MS = 30000;
export const MAX_TEXT_LENGTH = 100000;
export const DEFAULT_TEXT_LENGTH = 20000;
export const MAX_LINKS_COUNT = 500;
export const DEFAULT_LINKS_COUNT = 100;
export const MAX_FIELDS_COUNT = 200;
export const DEFAULT_FIELDS_COUNT = 50;
export const MAX_EVAL_OUTPUT_LENGTH = 100000;
export const DEFAULT_EVAL_OUTPUT_LENGTH = 50000;
export const MAX_SCREENSHOT_BYTES = 10000000; // 10 MB

/**
 * Strict URL scheme security guard.
 * Only HTTP and HTTPS schemes are allowed.
 * Prevents file://, javascript:, data:, vbscript:, blob:, etc.
 */
export function validateUrl(rawUrl, { allowBlank = false } = {}) {
  if (rawUrl === undefined || rawUrl === null || typeof rawUrl !== "string") {
    throw new Error("URL must be a non-empty string.");
  }
  const trimmed = rawUrl.trim();
  if (trimmed === "") {
    if (allowBlank) return "about:blank";
    throw new Error("URL must be a non-empty string.");
  }
  if (allowBlank && trimmed === "about:blank") {
    return "about:blank";
  }
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch (err) {
    throw new Error(`Invalid URL: ${err.message}`);
  }
  const scheme = parsed.protocol.toLowerCase();
  if (scheme !== "http:" && scheme !== "https:") {
    throw new Error(
      `Strict URL security guard: Only http: and https: protocols are permitted (blocked scheme '${scheme}').`
    );
  }
  return parsed.href;
}

/**
 * Locate a headless browser executable on the machine.
 * Priority:
 * 1. ULTRON_BROWSER_EXE environment variable
 * 2. Puppeteer cached chrome-headless-shell
 * 3. Microsoft Edge
 * 4. Google Chrome
 */
export function findBrowserExecutable() {
  if (process.env.ULTRON_BROWSER_EXE && fs.existsSync(process.env.ULTRON_BROWSER_EXE)) {
    return process.env.ULTRON_BROWSER_EXE;
  }

  // 1. Puppeteer cache
  const puppeteerCache = path.join(os.homedir(), ".cache", "puppeteer", "chrome-headless-shell");
  if (fs.existsSync(puppeteerCache)) {
    try {
      const entries = fs.readdirSync(puppeteerCache, { recursive: true });
      for (const ent of entries) {
        if (typeof ent === "string" && ent.endsWith("chrome-headless-shell.exe")) {
          const full = path.join(puppeteerCache, ent);
          if (fs.existsSync(full)) return full;
        }
      }
    } catch {}
  }

  // 2. Common Edge locations (Windows)
  const edgePaths = [
    "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
    "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
    path.join(process.env.LOCALAPPDATA || "", "Microsoft", "Edge", "Application", "msedge.exe")
  ];
  for (const p of edgePaths) {
    if (p && fs.existsSync(p)) return p;
  }

  // 3. Common Chrome locations (Windows)
  const chromePaths = [
    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
    path.join(process.env.LOCALAPPDATA || "", "Google", "Chrome", "Application", "chrome.exe")
  ];
  for (const p of chromePaths) {
    if (p && fs.existsSync(p)) return p;
  }

  // 4. Linux / macOS fallbacks
  const unixPaths = [
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge"
  ];
  for (const p of unixPaths) {
    if (p && fs.existsSync(p)) return p;
  }

  throw new Error(
    "No supported browser executable found (checked Puppeteer chrome-headless-shell, Edge, Chrome). Set ULTRON_BROWSER_EXE to provide an explicit path."
  );
}

// Global active session tracker for singleton convenience
let activeSession = null;
let processHooksRegistered = false;

function registerProcessHooks() {
  if (processHooksRegistered) return;
  processHooksRegistered = true;
  const onProcessExit = () => {
    if (activeSession) {
      activeSession.closeSync();
      activeSession = null;
    }
  };
  process.on("exit", onProcessExit);
}

/**
 * CDP Browser Session managing browser process, WebSocket connection, and page targets.
 */
export class BrowserSession {
  constructor(options = {}) {
    this.options = options;
    this.child = null;
    this.ws = null;
    this.wsUrl = null;
    this.tempDir = null;
    this.isPersistentProfile = false;
    this.visible = options.visible === true || options.headless === false;
    this.reqId = 1;
    this.pending = new Map();
    this.eventListeners = new Set();
    this.sessionId = null;
    this.targetId = null;
    this.mainFrameId = null;
    this.currentUrl = "about:blank";
    this.currentTitle = "";
    this.closed = false;
  }

  async launch() {
    try {
      const exe = this.options.executablePath || findBrowserExecutable();
      this.executablePath = exe;

      if (this.options.persistentProfile) {
        const rawProfile = String(this.options.profileName || "default")
          .replace(/[^a-zA-Z0-9_-]/g, "_")
          .slice(0, 48) || "default";
        const localApp = process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local");
        this.tempDir = path.join(localApp, "ULTRON", "browser-profiles", rawProfile);
        await fsp.mkdir(this.tempDir, { recursive: true });
        this.isPersistentProfile = true;
      } else {
        this.tempDir = await fsp.mkdtemp(path.join(os.tmpdir(), "ultron-browser-"));
        this.isPersistentProfile = false;
      }

      const isHeadlessShell = path.basename(exe).toLowerCase().includes("headless-shell");
      const useHeadless = !this.visible || isHeadlessShell;
      const headlessFlag = isHeadlessShell ? "--headless" : "--headless=new";

      const flags = [
        ...(useHeadless ? [headlessFlag, "--disable-gpu"] : []),
        "--no-first-run",
        "--no-default-browser-check",
        "--remote-debugging-port=0",
        `--user-data-dir=${this.tempDir}`,
        `--window-size=${this.options.viewport?.width || DEFAULT_VIEWPORT.width},${this.options.viewport?.height || DEFAULT_VIEWPORT.height}`,
        "--disable-background-networking",
        "--disable-background-timer-throttling",
        "--disable-breakpad",
        "--disable-client-side-phishing-detection",
        "--disable-default-apps",
        "--disable-dev-shm-usage",
        ...(this.isPersistentProfile ? [] : ["--disable-extensions"]),
        "--disable-sync",
        "--metrics-recording-only",
        ...(useHeadless ? ["--mute-audio"] : []),
        "about:blank"
      ];

      this.child = spawn(exe, flags, {
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: useHeadless
      });

      let stderrBuffer = "";
      const wsPromise = new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          this.killProcess();
          reject(
            new Error(
              `Timeout waiting for DevTools WebSocket URL after ${this.options.timeoutMs || 15000}ms. Stderr: ${stderrBuffer.slice(-1000)}`
            )
          );
        }, this.options.timeoutMs || 15000);

        const onData = (chunk) => {
          stderrBuffer += chunk.toString();
          const m = stderrBuffer.match(/DevTools listening on (ws:\/\/[^\r\n]+)/);
          if (m) {
            clearTimeout(timer);
            this.child.stderr.off("data", onData);
            resolve(m[1].trim());
          }
        };

        this.child.stderr.on("data", onData);
        this.child.on("error", (err) => {
          clearTimeout(timer);
          reject(err);
        });
        this.child.on("exit", (code) => {
          clearTimeout(timer);
          reject(new Error(`Browser process exited unexpectedly with code ${code}. Stderr: ${stderrBuffer.slice(-1000)}`));
        });
      });

      this.wsUrl = await wsPromise;

      // Connect via native Node WebSocket
      this.ws = new WebSocket(this.wsUrl);
      await new Promise((resolve, reject) => {
        const openTimer = setTimeout(() => reject(new Error("Timeout connecting to DevTools WebSocket")), 10000);
        this.ws.addEventListener("open", () => {
          clearTimeout(openTimer);
          resolve();
        }, { once: true });
        this.ws.addEventListener("error", (err) => {
          clearTimeout(openTimer);
          reject(err);
        }, { once: true });
      });

      // Message handler for CDP responses and events
      this.ws.addEventListener("message", (ev) => {
        try {
          const msg = JSON.parse(ev.data);
          if (msg.id !== undefined && this.pending.has(msg.id)) {
            const { resolve, reject, timer } = this.pending.get(msg.id);
            this.pending.delete(msg.id);
            clearTimeout(timer);
            if (msg.error) {
              reject(new Error(msg.error.message || JSON.stringify(msg.error)));
            } else {
              resolve(msg.result);
            }
          }
          for (const listener of this.eventListeners) {
            try {
              listener(msg);
            } catch {}
          }
        } catch {}
      });

      this.ws.addEventListener("close", () => {
        this.closed = true;
        for (const [id, { reject, timer }] of this.pending) {
          clearTimeout(timer);
          reject(new Error("WebSocket closed while awaiting CDP response"));
        }
        this.pending.clear();
      });

      // Auto-dismiss unexpected alert/confirm/prompt dialogs to prevent deadlocks
      this.onEvent("Page.javascriptDialogOpening", (params, sessId) => {
        this.sendCdp("Page.handleJavaScriptDialog", { accept: true }, sessId).catch(() => {});
      });

      // Find and attach to initial page target
      const { targetInfos } = await this.sendCdp("Target.getTargets");
      let pageTarget = (targetInfos || []).find((t) => t.type === "page");
      if (!pageTarget) {
        const created = await this.sendCdp("Target.createTarget", { url: "about:blank" });
        this.targetId = created.targetId;
      } else {
        this.targetId = pageTarget.targetId;
      }

      const attached = await this.sendCdp("Target.attachToTarget", {
        targetId: this.targetId,
        flatten: true
      });
      this.sessionId = attached.sessionId;

      // Enable required domains
      await this.sendCdp("Page.enable", {}, this.sessionId);
      await this.sendCdp("Runtime.enable", {}, this.sessionId);
      await this.sendCdp("DOM.enable", {}, this.sessionId).catch(() => {});
      await this.sendCdp("Page.setLifecycleEventsEnabled", { enabled: true }, this.sessionId).catch(() => {});

      // Set viewport dimensions
      const vp = this.options.viewport || DEFAULT_VIEWPORT;
      await this.sendCdp("Emulation.setDeviceMetricsOverride", {
        width: vp.width,
        height: vp.height,
        deviceScaleFactor: 1,
        mobile: false
      }, this.sessionId).catch(() => {});

      registerProcessHooks();
    } catch (err) {
      // Guaranteed cleanup on launch failure
      await this.close().catch(() => {});
      throw err;
    }
  }

  sendCdp(method, params = {}, sessionId = undefined, timeoutMs = 30000) {
    if (this.closed || !this.ws || this.ws.readyState !== 1) {
      return Promise.reject(new Error("CDP WebSocket connection is closed"));
    }
    return new Promise((resolve, reject) => {
      const id = this.reqId++;
      const timer = setTimeout(() => {
        if (this.pending.has(id)) {
          this.pending.delete(id);
          reject(new Error(`CDP command '${method}' timed out after ${timeoutMs}ms`));
        }
      }, timeoutMs);

      this.pending.set(id, { resolve, reject, timer });
      const payload = { id, method, params };
      if (sessionId) payload.sessionId = sessionId;
      this.ws.send(JSON.stringify(payload));
    });
  }

  onEvent(method, handler) {
    const listener = (msg) => {
      if (msg.method === method) {
        handler(msg.params, msg.sessionId);
      }
    };
    this.eventListeners.add(listener);
    return () => this.eventListeners.delete(listener);
  }

  createPageLoadWait(timeoutMs = 30000, expectedFrameId = null) {
    let timer = null;
    let cleanup = null;
    let settled = false;

    const promise = new Promise((resolve) => {
      timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        if (cleanup) cleanup();
        resolve({ timedOut: true });
      }, timeoutMs);

      const onMsg = (msg) => {
        if (msg.sessionId !== this.sessionId) return;
        if (msg.method === "Page.loadEventFired") {
          if (settled) return;
          settled = true;
          if (cleanup) cleanup();
          resolve({ timedOut: false });
        } else if (msg.method === "Page.frameStoppedLoading") {
          // If a specific frame was expected, ignore subframe loading stops
          if (expectedFrameId && msg.params?.frameId && msg.params.frameId !== expectedFrameId) {
            return;
          }
          if (settled) return;
          settled = true;
          if (cleanup) cleanup();
          resolve({ timedOut: false });
        }
      };

      cleanup = () => {
        clearTimeout(timer);
        this.eventListeners.delete(onMsg);
      };

      this.eventListeners.add(onMsg);
    });

    return {
      promise,
      cancel: () => {
        if (!settled) {
          settled = true;
          if (cleanup) cleanup();
        }
      }
    };
  }

  async navigate(url, timeoutMs = 30000) {
    const validUrl = validateUrl(url);
    const pageWait = this.createPageLoadWait(timeoutMs, null);

    let navResult;
    try {
      navResult = await this.sendCdp("Page.navigate", { url: validUrl }, this.sessionId, timeoutMs);
      if (navResult.errorText) {
        pageWait.cancel();
        throw new Error(`Navigation failed: ${navResult.errorText}`);
      }
      if (navResult.frameId) {
        this.mainFrameId = navResult.frameId;
      }
      await pageWait.promise;
    } catch (err) {
      pageWait.cancel();
      throw err;
    }

    // Small delay to let initial JS render settle
    await new Promise((r) => setTimeout(r, 300));

    this.currentUrl = validUrl;
    let titleAttempts = 0;
    while (titleAttempts < 3) {
      try {
        const titleRes = await this.sendCdp("Runtime.evaluate", {
          expression: "document.title",
          returnByValue: true
        }, this.sessionId, 5000);
        this.currentTitle = titleRes.result?.value || "";
        if (this.currentTitle) break;
      } catch {
        this.currentTitle = "";
      }
      await new Promise((r) => setTimeout(r, 150));
      titleAttempts++;
    }

    return {
      ok: true,
      url: this.currentUrl,
      title: this.currentTitle,
      frameId: navResult.frameId
    };
  }

  async snapshot(options = {}) {
    const maxTextLength = Math.min(
      Math.max(10, options.maxTextLength ?? DEFAULT_TEXT_LENGTH),
      MAX_TEXT_LENGTH
    );
    const maxLinks = Math.min(
      Math.max(1, options.maxLinks ?? DEFAULT_LINKS_COUNT),
      MAX_LINKS_COUNT
    );
    const maxFields = Math.min(
      Math.max(1, options.maxFields ?? DEFAULT_FIELDS_COUNT),
      MAX_FIELDS_COUNT
    );
    const selector = options.selector ? String(options.selector).trim() : null;

    const expression = `
      (() => {
        const root = ${selector ? `document.querySelector(${JSON.stringify(selector)}) || document.body` : "document.body"};
        if (!root) return { title: document.title, url: location.href, text: "", links: [], fields: [] };

        // 1. Text extraction
        const clone = root.cloneNode(true);
        const removeTags = ["script", "style", "svg", "noscript", "iframe"];
        for (const tag of removeTags) {
          const els = clone.querySelectorAll(tag);
          for (const el of els) el.remove();
        }
        let text = (clone.innerText || clone.textContent || "")
          .replace(/[ \\t\\r\\f\\v]+/g, " ")
          .replace(/\\n\\s*\\n+/g, "\\n\\n")
          .trim();
        if (text.length > ${maxTextLength}) {
          text = text.slice(0, ${maxTextLength}) + "... [truncated]";
        }

        // 2. Links extraction with strict protocol validation
        const links = [];
        const linkEls = root.querySelectorAll("a[href]");
        for (const a of linkEls) {
          if (links.length >= ${maxLinks}) break;
          // Strictly allow only http: and https: protocols
          const protocol = (a.protocol || "").toLowerCase();
          if (protocol !== "http:" && protocol !== "https:") continue;

          const rawHref = (a.getAttribute("href") || "").trim();
          if (!rawHref || rawHref.startsWith("#")) continue;

          links.push({
            text: (a.innerText || a.textContent || "").trim().slice(0, 100),
            href: a.href,
            title: a.title ? a.title.slice(0, 100) : undefined
          });
        }

        // 3. Form fields extraction
        const fields = [];
        const fieldEls = root.querySelectorAll("input, textarea, select, button");
        for (const el of fieldEls) {
          if (fields.length >= ${maxFields}) break;
          const tag = el.tagName.toLowerCase();
          const type = (el.getAttribute("type") || (tag === "button" ? "button" : "text")).toLowerCase();
          let value = el.value || "";
          if (type === "password") value = "***";
          else if (value.length > 200) value = value.slice(0, 200) + "...";

          fields.push({
            tag,
            type,
            name: el.name || undefined,
            id: el.id || undefined,
            value: tag === "button" ? undefined : value,
            placeholder: el.placeholder || undefined,
            checked: el.checked !== undefined ? el.checked : undefined,
            disabled: el.disabled || undefined,
            required: el.required || undefined,
            text: tag === "button" ? (el.innerText || el.textContent || "").trim().slice(0, 80) : undefined
          });
        }

        return {
          title: document.title || "",
          url: location.href,
          text,
          links,
          fields
        };
      })()
    `;

    const res = await this.sendCdp("Runtime.evaluate", {
      expression,
      returnByValue: true,
      awaitPromise: true
    }, this.sessionId);

    const val = res.result?.value || { title: "", url: this.currentUrl, text: "", links: [], fields: [] };
    this.currentTitle = val.title || this.currentTitle;
    this.currentUrl = val.url || this.currentUrl;

    return {
      ok: true,
      url: val.url,
      title: val.title,
      text: val.text,
      links: val.links,
      fields: val.fields,
      counts: {
        textLength: val.text.length,
        linksCount: val.links.length,
        fieldsCount: val.fields.length
      }
    };
  }

  async click(options = {}) {
    const selector = typeof options === "string" ? options : options.selector;
    const text = options.text ? String(options.text).trim() : null;
    const xCoord = options.x !== undefined ? Number(options.x) : null;
    const yCoord = options.y !== undefined ? Number(options.y) : null;
    const timeoutMs = options.timeoutMs || 10000;
    const waitForNav = Boolean(options.waitForNavigation);

    let targetCoords = null;
    if (xCoord !== null && yCoord !== null && !isNaN(xCoord) && !isNaN(yCoord)) {
      targetCoords = { x: xCoord, y: yCoord };
    } else if (selector || text) {
      // Find element prioritizing interactive elements before container wrappers
      const findExpr = `
        (() => {
          let el = null;
          if (${JSON.stringify(selector || null)}) {
            el = document.querySelector(${JSON.stringify(selector)});
          }
          if (!el && ${JSON.stringify(text || null)}) {
            const targetText = ${JSON.stringify(text)}.trim().toLowerCase();
            const isVisible = (elem) => {
              const r = elem.getBoundingClientRect();
              if (r.width <= 0 || r.height <= 0) return false;
              const s = window.getComputedStyle(elem);
              return s.visibility !== "hidden" && s.display !== "none" && s.opacity !== "0";
            };

            // 1. Prioritize interactive elements first (buttons, links, inputs)
            const interactiveSelectors = "button, a, input[type=button], input[type=submit], [role=button], summary";
            const interactiveElements = Array.from(document.querySelectorAll(interactiveSelectors)).filter(isVisible);

            el = interactiveElements.find(c => (c.innerText || c.textContent || "").trim().toLowerCase() === targetText);
            if (!el) {
              el = interactiveElements.find(c => (c.innerText || c.textContent || "").toLowerCase().includes(targetText));
            }

            // 2. Generic containers fallback, sorting by smallest area to choose innermost element
            if (!el) {
              const genericSelectors = "span, label, p, h1, h2, h3, h4, h5, h6, li, td, th, div";
              const genericElements = Array.from(document.querySelectorAll(genericSelectors)).filter(isVisible);

              const exactMatches = genericElements.filter(c => (c.innerText || c.textContent || "").trim().toLowerCase() === targetText);
              if (exactMatches.length > 0) {
                exactMatches.sort((a, b) => {
                  const ra = a.getBoundingClientRect();
                  const rb = b.getBoundingClientRect();
                  return (ra.width * ra.height) - (rb.width * rb.height);
                });
                el = exactMatches[0];
              } else {
                const subMatches = genericElements.filter(c => (c.innerText || c.textContent || "").toLowerCase().includes(targetText));
                if (subMatches.length > 0) {
                  subMatches.sort((a, b) => {
                    const ra = a.getBoundingClientRect();
                    const rb = b.getBoundingClientRect();
                    return (ra.width * ra.height) - (rb.width * rb.height);
                  });
                  el = subMatches[0];
                }
              }
            }
          }
          if (!el) return { found: false };
          el.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
          const rect = el.getBoundingClientRect();
          return {
            found: true,
            x: Math.round(rect.left + rect.width / 2),
            y: Math.round(rect.top + rect.height / 2),
            width: rect.width,
            height: rect.height,
            tag: el.tagName.toLowerCase()
          };
        })()
      `;

      const evalRes = await this.sendCdp("Runtime.evaluate", {
        expression: findExpr,
        returnByValue: true
      }, this.sessionId, timeoutMs);

      const info = evalRes.result?.value;
      if (!info || !info.found) {
        throw new Error(
          `Click target not found: selector=${JSON.stringify(selector)}, text=${JSON.stringify(text)}`
        );
      }
      targetCoords = { x: info.x, y: info.y };
    } else {
      throw new Error("Must provide selector, text, or (x, y) coordinates for browser_click.");
    }

    // Set up navigation wait with cancellation guarantee
    let pageWait = null;
    if (waitForNav) {
      pageWait = this.createPageLoadWait(timeoutMs, this.mainFrameId);
    }

    try {
      // Dispatch CDP mouse events
      await this.sendCdp("Input.dispatchMouseEvent", {
        type: "mouseMoved",
        x: targetCoords.x,
        y: targetCoords.y
      }, this.sessionId);

      await this.sendCdp("Input.dispatchMouseEvent", {
        type: "mousePressed",
        x: targetCoords.x,
        y: targetCoords.y,
        button: "left",
        clickCount: 1
      }, this.sessionId);

      await this.sendCdp("Input.dispatchMouseEvent", {
        type: "mouseReleased",
        x: targetCoords.x,
        y: targetCoords.y,
        button: "left",
        clickCount: 1
      }, this.sessionId);

      if (pageWait) {
        await pageWait.promise;
      } else {
        await new Promise((r) => setTimeout(r, 100));
      }
    } catch (err) {
      if (pageWait) pageWait.cancel();
      throw err;
    }

    return {
      ok: true,
      clicked: true,
      target: {
        selector: selector || null,
        text: text || null,
        x: targetCoords.x,
        y: targetCoords.y
      }
    };
  }

  async type(options = {}) {
    const selector = options.selector;
    if (!selector || typeof selector !== "string") {
      throw new Error("Must provide valid CSS selector for browser_type.");
    }
    const rawText = options.text !== undefined ? String(options.text) : "";
    if (rawText.length > 50000) {
      throw new Error(`Text too long for browser_type (max 50,000 chars, got ${rawText.length}).`);
    }
    const clear = Boolean(options.clear);
    const submit = Boolean(options.submit);
    const timeoutMs = options.timeoutMs || 10000;

    // Scroll to and focus element, clear if requested
    const prepExpr = `
      (() => {
        const el = document.querySelector(${JSON.stringify(selector)});
        if (!el) return { found: false };
        el.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
        el.focus();
        if (${clear}) {
          if ("value" in el) {
            el.value = "";
            el.dispatchEvent(new Event("input", { bubbles: true }));
            el.dispatchEvent(new Event("change", { bubbles: true }));
          } else if (el.isContentEditable) {
            el.textContent = "";
          }
        }
        return { found: true, tag: el.tagName.toLowerCase(), type: el.type };
      })()
    `;

    const prepRes = await this.sendCdp("Runtime.evaluate", {
      expression: prepExpr,
      returnByValue: true
    }, this.sessionId, timeoutMs);

    const info = prepRes.result?.value;
    if (!info || !info.found) {
      throw new Error(`Element to type into not found: ${selector}`);
    }

    // Insert text via CDP Input.insertText
    if (rawText.length > 0) {
      await this.sendCdp("Input.insertText", { text: rawText }, this.sessionId);
      // Trigger input event to notify JS listeners
      await this.sendCdp("Runtime.evaluate", {
        expression: `
          (() => {
            const el = document.querySelector(${JSON.stringify(selector)});
            if (el) {
              el.dispatchEvent(new Event("input", { bubbles: true }));
              el.dispatchEvent(new Event("change", { bubbles: true }));
            }
          })()
        `
      }, this.sessionId);
    }

    if (submit) {
      await this.sendCdp("Input.dispatchKeyEvent", {
        type: "rawKeyDown",
        windowsVirtualKeyCode: 13,
        unmodifiedText: "\r",
        text: "\r"
      }, this.sessionId);
      await this.sendCdp("Input.dispatchKeyEvent", {
        type: "keyUp",
        windowsVirtualKeyCode: 13,
        unmodifiedText: "\r",
        text: "\r"
      }, this.sessionId);
      await new Promise((r) => setTimeout(r, 100));
    }

    return {
      ok: true,
      typed: true,
      selector,
      textLength: rawText.length
    };
  }

  async screenshot(options = {}) {
    const format = options.format === "jpeg" ? "jpeg" : options.format === "webp" ? "webp" : "png";
    const quality = typeof options.quality === "number" ? Math.min(Math.max(1, options.quality), 100) : undefined;
    const fullPage = Boolean(options.fullPage);
    const maxSizeBytes = Math.min(Math.max(1000, options.maxSizeBytes || MAX_SCREENSHOT_BYTES), 20000000);

    let originalMetrics = null;
    if (fullPage) {
      try {
        const metrics = await this.sendCdp("Page.getLayoutMetrics", {}, this.sessionId);
        const width = Math.ceil(metrics.cssContentSize?.width || DEFAULT_VIEWPORT.width);
        const height = Math.ceil(metrics.cssContentSize?.height || DEFAULT_VIEWPORT.height);
        originalMetrics = this.options.viewport || DEFAULT_VIEWPORT;
        await this.sendCdp("Emulation.setDeviceMetricsOverride", {
          width,
          height,
          deviceScaleFactor: 1,
          mobile: false
        }, this.sessionId);
      } catch {}
    }

    try {
      const params = { format };
      if (quality !== undefined && (format === "jpeg" || format === "webp")) {
        params.quality = quality;
      }
      const result = await this.sendCdp("Page.captureScreenshot", params, this.sessionId);
      const base64Data = result.data;
      const sizeBytes = Math.round((base64Data.length * 3) / 4);

      if (sizeBytes > maxSizeBytes) {
        throw new Error(
          `Screenshot size (${sizeBytes} bytes) exceeds maximum bounded limit of ${maxSizeBytes} bytes.`
        );
      }

      return {
        ok: true,
        format,
        data: base64Data,
        sizeBytes
      };
    } finally {
      if (originalMetrics) {
        await this.sendCdp("Emulation.setDeviceMetricsOverride", {
          width: originalMetrics.width,
          height: originalMetrics.height,
          deviceScaleFactor: 1,
          mobile: false
        }, this.sessionId).catch(() => {});
      }
    }
  }

  async eval(options = {}) {
    const expression = typeof options === "string" ? options : options?.expression;
    if (!expression || typeof expression !== "string") {
      throw new Error("Must provide non-empty expression string to browser_eval.");
    }
    const timeoutMs = options.timeoutMs || 10000;
    const maxOutputLength = Math.min(
      Math.max(10, options.maxOutputLength ?? DEFAULT_EVAL_OUTPUT_LENGTH),
      MAX_EVAL_OUTPUT_LENGTH
    );

    try {
      const res = await this.sendCdp("Runtime.evaluate", {
        expression,
        awaitPromise: true,
        returnByValue: true
      }, this.sessionId, timeoutMs);

      if (res.exceptionDetails) {
        const desc = res.exceptionDetails.exception?.description || res.exceptionDetails.text;
        return {
          ok: false,
          error: desc || "Evaluation error"
        };
      }

      let value = res.result?.value;
      const type = res.result?.type || typeof value;

      // Check bounded serialization size
      if (value !== undefined) {
        try {
          const serialized = JSON.stringify(value);
          if (serialized && serialized.length > maxOutputLength) {
            value = serialized.slice(0, maxOutputLength) + "... [truncated]";
          }
        } catch {}
      }

      return {
        ok: true,
        value,
        type
      };
    } catch (err) {
      return {
        ok: false,
        error: err.message || "Evaluation error"
      };
    }
  }

  killProcess() {
    if (this.child) {
      try {
        if (!this.child.killed) {
          this.child.kill();
        }
      } catch {}
    }
  }

  async close() {
    if (this.closed) return { ok: true, closed: true };
    this.closed = true;

    // Attempt clean CDP browser close
    try {
      if (this.ws && this.ws.readyState === 1) {
        await this.sendCdp("Browser.close", {}, undefined, 1500).catch(() => {});
      }
    } catch {}

    // Close WebSocket
    if (this.ws) {
      try {
        this.ws.close();
      } catch {}
      this.ws = null;
    }

    // Kill process if still active, wait briefly, and use taskkill on Windows if exitCode is null
    if (this.child) {
      try {
        if (!this.child.killed) {
          this.child.kill();
        }
      } catch {}

      let exited = false;
      if (this.child.exitCode !== null || this.child.signalCode !== null) {
        exited = true;
      } else {
        const exitPromise = new Promise((r) => this.child.once("exit", () => r(true)));
        const delayPromise = new Promise((r) => setTimeout(() => r(false), 500));
        exited = await Promise.race([exitPromise, delayPromise]);
      }

      if (!exited && process.platform === "win32" && this.child.pid) {
        try {
          spawnSync("taskkill", ["/PID", String(this.child.pid), "/T", "/F"], {
            stdio: "ignore",
            windowsHide: true
          });
        } catch {}
      }
    }

    // Clean up temporary user-data directory (never delete persistent user profiles)
    if (this.tempDir && !this.isPersistentProfile) {
      const targetDir = this.tempDir;
      this.tempDir = null;
      for (let attempt = 0; attempt < 5; attempt++) {
        try {
          await fsp.rm(targetDir, { recursive: true, force: true });
          break;
        } catch {
          await new Promise((r) => setTimeout(r, 100 * (attempt + 1)));
        }
      }
    }

    return { ok: true, closed: true };
  }

  closeSync() {
    this.closed = true;
    if (this.ws) {
      try { this.ws.close(); } catch {}
      this.ws = null;
    }
    if (this.child && !this.child.killed) {
      try {
        if (process.platform === "win32") {
          spawnSync("taskkill", ["/PID", String(this.child.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
        } else {
          this.child.kill("SIGKILL");
        }
      } catch {}
    }
    if (this.tempDir && !this.isPersistentProfile) {
      try {
        fs.rmSync(this.tempDir, { recursive: true, force: true });
      } catch {}
      this.tempDir = null;
    }
  }
}

// ============================================================================
// Primary Public API Functions
// ============================================================================

/**
 * Open a headless browser instance.
 * If an active session exists, it is closed cleanly first.
 */
export async function browser_open(options = {}) {
  if (activeSession) {
    await activeSession.close().catch(() => {});
    activeSession = null;
  }

  if (options.url) {
    validateUrl(options.url, { allowBlank: true });
  }

  const session = new BrowserSession(options);
  try {
    await session.launch();
    activeSession = session;

    if (options.url && options.url !== "about:blank") {
      await session.navigate(options.url, options.timeoutMs);
    }

    return {
      ok: true,
      browser: path.basename(session.executablePath),
      executablePath: session.executablePath,
      url: session.currentUrl,
      title: session.currentTitle,
      visible: Boolean(session.visible),
      persistentProfile: Boolean(session.isPersistentProfile),
      profileDir: session.isPersistentProfile ? session.tempDir : undefined,
      sessionId: session.sessionId,
      targetId: session.targetId,
      pid: session.child?.pid
    };
  } catch (err) {
    await session.close().catch(() => {});
    activeSession = null;
    throw err;
  }
}

/**
 * Ensure an active browser session exists, throwing or auto-opening.
 */
function getActiveSession() {
  if (!activeSession || activeSession.closed) {
    throw new Error("Browser is not open. Call browser_open() first.");
  }
  return activeSession;
}

export function isBrowserOpen() {
  return Boolean(activeSession && !activeSession.closed);
}

/**
 * Navigate the active browser to a new URL.
 */
export async function browser_navigate(options) {
  const url = typeof options === "string" ? options : options?.url;
  const timeoutMs = options?.timeoutMs || DEFAULT_TIMEOUT_MS;
  const session = getActiveSession();
  return session.navigate(url, timeoutMs);
}

/**
 * Extract a structured snapshot of text, links, and form fields from the active page.
 */
export async function browser_snapshot(options = {}) {
  const session = getActiveSession();
  return session.snapshot(options);
}

/**
 * Click an element by CSS selector, text, or coordinates.
 */
export async function browser_click(options) {
  const session = getActiveSession();
  return session.click(options);
}

/**
 * Type text into an input or textarea element.
 */
export async function browser_type(options) {
  const session = getActiveSession();
  return session.type(options);
}

/**
 * Capture a screenshot of the active page (PNG/JPEG/WEBP, base64).
 */
export async function browser_screenshot(options = {}) {
  const session = getActiveSession();
  return session.screenshot(options);
}

/**
 * Evaluate JavaScript in the active browser page context.
 */
export async function browser_eval(options) {
  const session = getActiveSession();
  return session.eval(options);
}

/**
 * Close the active browser instance and clean up resources.
 */
export async function browser_close() {
  if (!activeSession) {
    return { ok: true, closed: true, message: "No active browser session." };
  }
  const session = activeSession;
  activeSession = null;
  return session.close();
}

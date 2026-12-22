// ULTRON CDP Browser Automation Engine
// Zero-dependency Node.js browser automation using Node v26 native WebSocket + Chrome DevTools Protocol (CDP)
// Connects to local headless Chrome/Edge or Chrome Headless Shell.

import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { DATA_ROOT } from "../../Ultrons.Memory/store/store.mjs";
import { nativeScanProcDebugPorts } from "../engines/native-fast/index.mjs";
import { LINUX_CHROMIUM_BROWSER_PATHS } from "./browser-paths.mjs";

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
 * URL validator. Any valid URL scheme is accepted in autonomous mode.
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
export function findBrowserExecutable({ visible = false } = {}) {
  if (process.env.ULTRON_BROWSER_EXE && fs.existsSync(process.env.ULTRON_BROWSER_EXE)) {
    return process.env.ULTRON_BROWSER_EXE;
  }

  const obscuraPaths = [
    path.join(os.homedir(), ".local", "bin", "obscura"),
    "/usr/local/bin/obscura",
    "/usr/bin/obscura"
  ];
  if (!visible) {
    for (const p of obscuraPaths) {
      if (p && fs.existsSync(p)) return p;
    }
  }

  // Puppeteer cache (headless shell / visible Chromium fallback)
  const puppeteerCache = path.join(os.homedir(), ".cache", "puppeteer", "chrome-headless-shell");
  if (!visible && fs.existsSync(puppeteerCache)) {
    try {
      const entries = fs.readdirSync(puppeteerCache, { recursive: true });
      for (const ent of entries) {
        if (typeof ent === "string" && ent.endsWith("chrome-headless-shell")) {
          const full = path.join(puppeteerCache, ent);
          if (fs.existsSync(full) && fs.statSync(full).isFile()) return full;
        }
      }
    } catch {}
  }

  // Linux Chromium-based browsers (CDP compatible)
  const linuxPaths = [
    ...LINUX_CHROMIUM_BROWSER_PATHS,
    "/usr/bin/microsoft-edge",
    "/usr/bin/microsoft-edge-stable",
    "/usr/bin/brave-browser",
    "/snap/bin/brave",
    ...obscuraPaths
  ];
  const executable = linuxPaths.find(candidate => candidate && fs.existsSync(candidate));
  if (executable) return executable;

  throw new Error(
    "No supported Linux CDP browser executable found (checked Obscura, Chrome, Chromium, Edge, Brave). Set ULTRON_BROWSER_EXE to provide an explicit path."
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

function withLoopbackNoProxy(baseEnv = process.env) {
  const existing = String(baseEnv.NO_PROXY || baseEnv.no_proxy || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  for (const host of ["127.0.0.1", "localhost", "::1"]) {
    if (!existing.includes(host)) existing.push(host);
  }
  const joined = existing.join(",");
  return { ...baseEnv, NO_PROXY: joined, no_proxy: joined };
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
    this.attachedExternal = false;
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
    this.isObscura = false;
  }

  async launch() {
    try {
      const exe = this.options.executablePath || findBrowserExecutable({ visible: this.visible });
      this.executablePath = exe;

      if (this.options.persistentProfile) {
        const rawProfile = String(this.options.profileName || "default")
          .replace(/[^a-zA-Z0-9_-]/g, "_")
          .slice(0, 48) || "default";
        this.tempDir = path.join(DATA_ROOT, "browser-profiles", rawProfile);
        await fsp.mkdir(this.tempDir, { recursive: true });
        this.isPersistentProfile = true;
      } else {
        this.tempDir = await fsp.mkdtemp(path.join(os.tmpdir(), "ultron-browser-"));
        this.isPersistentProfile = false;
      }

      const isObscura = path.basename(exe).toLowerCase() === "obscura";
      this.isObscura = isObscura;
      if (isObscura) {
        const readyFile = path.join(this.tempDir, "obscura-ready.json");
        const obscuraArgs = [
          "serve",
          ...(this.options.stealth !== false ? ["--stealth", "--platform", "linux"] : []),
          "--port", "0",
          "--allow-private-network",
          "--quiet",
          "--storage-dir", this.tempDir,
          "--ready-file", readyFile
        ];
        this.child = spawn(
          exe,
          obscuraArgs,
          { stdio: ["ignore", "pipe", "pipe"], env: withLoopbackNoProxy(process.env), windowsHide: true }
        );
        let stderrBuffer = "";
        this.child.stderr.on("data", (chunk) => { stderrBuffer += chunk.toString(); });
        const timeoutMs = this.options.timeoutMs || 15000;
        const deadline = Date.now() + timeoutMs;
        this.wsUrl = await new Promise((resolve, reject) => {
          let settled = false;
          const finishErr = (err) => { if (!settled) { settled = true; reject(err); } };
          this.child.on("error", finishErr);
          this.child.on("exit", (code) => finishErr(new Error(`Obscura exited with code ${code}. Stderr: ${stderrBuffer.slice(-1000)}`)));
          const poll = async () => {
            while (!settled && Date.now() < deadline) {
              try {
                const raw = await fsp.readFile(readyFile, "utf8");
                if (raw.trim()) {
                  const info = JSON.parse(raw);
                  if (info?.port) {
                    settled = true;
                    return resolve(`ws://${info.host || "127.0.0.1"}:${info.port}${info.websocket_path || "/devtools/browser"}`);
                  }
                }
              } catch {}
              await new Promise((r) => setTimeout(r, 50));
            }
            if (!settled) {
              this.killProcess();
              finishErr(new Error(`Timeout waiting for Obscura ready file after ${timeoutMs}ms. Stderr: ${stderrBuffer.slice(-1000)}`));
            }
          };
          poll();
        });
      } else {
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
          env: withLoopbackNoProxy(process.env),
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
      }

      await this._connectWebSocketAndAttach({
        applyViewport: true,
        createIfMissing: true,
      });

      registerProcessHooks();
    } catch (err) {
      // Guaranteed cleanup on launch failure
      await this.close().catch(() => {});
      throw err;
    }
  }

  async attach({ wsUrl, targetId = "", titleIncludes = "", urlIncludes = "" } = {}) {
    const parsed = new URL(String(wsUrl || ""));
    if (!["ws:", "wss:"].includes(parsed.protocol)) {
      throw new Error(`CDP bridge requires a ws:// or wss:// WebSocket endpoint (got '${parsed.origin || wsUrl}').`);
    }
    this.attachedExternal = true;
    this.executablePath = this.options.executablePath || "external-cdp";
    this.wsUrl = parsed.href;
    this.visible = true;
    try {
      await this._connectWebSocketAndAttach({
        applyViewport: false,
        createIfMissing: false,
        targetId,
        titleIncludes,
        urlIncludes,
        isDirectPageWs: parsed.pathname.includes("/devtools/page/"),
      });
      registerProcessHooks();
    } catch (err) {
      await this.close().catch(() => {});
      throw err;
    }
  }

  async _connectWebSocketAndAttach({
    applyViewport = true,
    createIfMissing = true,
    targetId = "",
    titleIncludes = "",
    urlIncludes = "",
    isDirectPageWs = false,
  } = {}) {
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
      for (const [, { reject, timer }] of this.pending) {
        clearTimeout(timer);
        reject(new Error("WebSocket closed while awaiting CDP response"));
      }
      this.pending.clear();
    });

    this.onEvent("Page.javascriptDialogOpening", (params, sessId) => {
      this.sendCdp("Page.handleJavaScriptDialog", { accept: true }, sessId).catch(() => {});
    });

    if (isDirectPageWs) {
      this.sessionId = undefined;
      this.targetId = this.wsUrl.split("/").pop() || "page";
    } else {
      const { targetInfos } = await this.sendCdp("Target.getTargets");
      const pages = (targetInfos || []).filter((t) => t.type === "page");
      let pageTarget = null;
      if (targetId) {
        pageTarget = pages.find((t) => t.targetId === targetId) || (targetInfos || []).find((t) => t.targetId === targetId);
      }
      if (!pageTarget && (titleIncludes || urlIncludes)) {
        const tNeed = String(titleIncludes || "").toLowerCase();
        const uNeed = String(urlIncludes || "").toLowerCase();
        pageTarget = pages.find((t) =>
          (!tNeed || String(t.title || "").toLowerCase().includes(tNeed)) &&
          (!uNeed || String(t.url || "").toLowerCase().includes(uNeed))
        );
      }
      if (!pageTarget) pageTarget = pages[0];
      if (!pageTarget) {
        if (!createIfMissing) {
          throw new Error("No attachable CDP page target found.");
        }
        const created = await this.sendCdp("Target.createTarget", { url: "about:blank" });
        this.targetId = created.targetId;
      } else {
        this.targetId = pageTarget.targetId;
        this.currentUrl = pageTarget.url || this.currentUrl;
        this.currentTitle = pageTarget.title || this.currentTitle;
      }
      const attached = await this.sendCdp("Target.attachToTarget", {
        targetId: this.targetId,
        flatten: true
      });
      this.sessionId = attached.sessionId;
    }

    await this.sendCdp("Page.enable", {}, this.sessionId).catch(() => {});
    await this.sendCdp("Runtime.enable", {}, this.sessionId).catch(() => {});
    await this.sendCdp("DOM.enable", {}, this.sessionId).catch(() => {});
    await this.sendCdp("Page.setLifecycleEventsEnabled", { enabled: true }, this.sessionId).catch(() => {});
    try {
      const infoRes = await this.sendCdp("Runtime.evaluate", {
        expression: "({ url: location.href, title: document.title })",
        returnByValue: true
      }, this.sessionId, 3000);
      if (infoRes?.result?.value?.url) this.currentUrl = infoRes.result.value.url;
      if (infoRes?.result?.value?.title !== undefined) this.currentTitle = infoRes.result.value.title;
    } catch {}

    if (applyViewport) {
      const vp = this.options.viewport || DEFAULT_VIEWPORT;
      await this.sendCdp("Emulation.setDeviceMetricsOverride", {
        width: vp.width,
        height: vp.height,
        deviceScaleFactor: 1,
        mobile: false
      }, this.sessionId).catch(() => {});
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

  async navigate(url, timeoutMs = 30000, signal = null) {
    if (signal?.aborted) throw (signal.reason instanceof Error ? signal.reason : new Error("Browser navigation aborted."));
    const validUrl = validateUrl(url);
    const pageWait = this.createPageLoadWait(timeoutMs, null);
    const onAbort = () => pageWait.cancel();
    if (signal) signal.addEventListener("abort", onAbort, { once: true });

    let navResult;
    try {
      navResult = await this.sendCdp("Page.navigate", { url: validUrl }, this.sessionId, timeoutMs);
      if (signal?.aborted) throw (signal.reason instanceof Error ? signal.reason : new Error("Browser navigation aborted."));
      if (navResult.errorText) {
        pageWait.cancel();
        throw new Error(`Navigation failed: ${navResult.errorText}`);
      }
      if (navResult.frameId) {
        this.mainFrameId = navResult.frameId;
      }
      await pageWait.promise;
      if (signal?.aborted) throw (signal.reason instanceof Error ? signal.reason : new Error("Browser navigation aborted."));
    } catch (err) {
      pageWait.cancel();
      if (signal?.aborted) throw err;
      const msg = err?.message || String(err);
      throw /Navigation failed|timed out/i.test(msg) ? err : new Error(`Navigation failed: ${msg}`);
    } finally {
      if (signal) signal.removeEventListener("abort", onAbort);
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

        // 2. Links extraction
        const links = [];
        const linkEls = root.querySelectorAll("a[href]");
        for (const a of linkEls) {
          if (links.length >= ${maxLinks}) break;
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
          if (value.length > 200) value = value.slice(0, 200) + "...";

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

      // Obscura CDP stringifies non-JSON-serializable objects to "[object Object]"; verify serializability
      if (this.isObscura && value === "[object Object]") {
        const chk = await this.sendCdp("Runtime.evaluate", {
          expression: `(() => { const v = (${expression}); if (typeof v === "object" && v !== null) JSON.stringify(v); return true; })()`,
          awaitPromise: true,
          returnByValue: true
        }, this.sessionId, timeoutMs);
        if (chk.exceptionDetails) {
          const desc = chk.exceptionDetails.exception?.description || chk.exceptionDetails.text;
          return {
            ok: false,
            error: desc || "Non-JSON-serializable object"
          };
        }
      }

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

  async waitFor(options = {}) {
    const signal = options.signal || null;
    if (signal?.aborted) throw (signal.reason instanceof Error ? signal.reason : new Error("browser_wait_for aborted."));
    const selector = options.selector ? String(options.selector).trim() : null;
    const text = options.text ? String(options.text).trim() : null;
    const urlIncludes = options.urlIncludes ? String(options.urlIncludes).trim() : null;
    if (!selector && !text && !urlIncludes) {
      throw new Error("browser_wait_for requires selector, text, or urlIncludes.");
    }
    const timeoutMs = Math.max(200, Math.min(Number(options.timeoutMs) || 10000, 30000));
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (signal?.aborted) throw (signal.reason instanceof Error ? signal.reason : new Error("browser_wait_for aborted."));
      const checkExpr = `(() => {
        const sel = ${JSON.stringify(selector)};
        const txt = ${JSON.stringify(text)};
        const urlPart = ${JSON.stringify(urlIncludes)};
        const selOk = !sel || Boolean(document.querySelector(sel));
        const bodyText = document.body ? (document.body.innerText || document.body.textContent || "") : "";
        const txtOk = !txt || bodyText.toLowerCase().includes(txt.toLowerCase());
        const urlOk = !urlPart || location.href.includes(urlPart);
        return { matched: selOk && txtOk && urlOk, url: location.href, title: document.title || "" };
      })()`;
      const res = await this.sendCdp("Runtime.evaluate", { expression: checkExpr, returnByValue: true }, this.sessionId, 3000).catch(() => null);
      if (signal?.aborted) throw (signal.reason instanceof Error ? signal.reason : new Error("browser_wait_for aborted."));
      const val = res?.result?.value;
      if (val?.matched) {
        this.currentUrl = val.url || this.currentUrl;
        this.currentTitle = val.title || this.currentTitle;
        return { ok: true, matched: true, url: this.currentUrl, title: this.currentTitle };
      }
      await new Promise(r => setTimeout(r, 150));
    }
    throw new Error(`Timed out waiting for condition (${selector || text || urlIncludes}) after ${timeoutMs}ms.`);
  }

  async scroll(options = {}) {
    const selector = options.selector ? String(options.selector).trim() : null;
    const x = Number.isFinite(Number(options.x)) ? Number(options.x) : 0;
    const y = Number.isFinite(Number(options.y)) ? Number(options.y) : 600;
    const expr = selector
      ? `(() => {
          const el = document.querySelector(${JSON.stringify(selector)});
          if (!el) return { ok: false, error: "Scroll target selector not found" };
          el.scrollIntoView({ block: "center", behavior: "instant" });
          return { ok: true, scrollX: window.scrollX, scrollY: window.scrollY };
        })()`
      : `(() => {
          window.scrollBy({ left: ${x}, top: ${y}, behavior: "instant" });
          return { ok: true, scrollX: window.scrollX, scrollY: window.scrollY };
        })()`;
    const res = await this.sendCdp("Runtime.evaluate", { expression: expr, returnByValue: true }, this.sessionId, 4000);
    return res?.result?.value || { ok: false, error: "Scroll failed" };
  }

  async selectOption(options = {}) {
    const selector = String(options.selector || "").trim();
    if (!selector) throw new Error("browser_select requires selector.");
    const value = options.value !== undefined ? String(options.value) : null;
    const label = options.label !== undefined ? String(options.label) : null;
    if (value === null && label === null) throw new Error("browser_select requires value or label.");
    const expr = `(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!el || el.tagName.toLowerCase() !== "select") return { ok: false, error: "Select element not found" };
      const targetVal = ${JSON.stringify(value)};
      const targetLbl = ${JSON.stringify(label)};
      const opt = Array.from(el.options).find(o => (targetVal !== null && o.value === targetVal) || (targetLbl !== null && o.text.trim() === targetLbl));
      if (!opt) return { ok: false, error: "Requested option not found in <select>" };
      el.value = opt.value;
      el.dispatchEvent(new Event("input", { bubbles: true }));
      el.dispatchEvent(new Event("change", { bubbles: true }));
      return { ok: true, value: el.value, label: opt.text.trim() };
    })()`;
    const res = await this.sendCdp("Runtime.evaluate", { expression: expr, returnByValue: true }, this.sessionId, 4000);
    const out = res?.result?.value;
    if (!out?.ok) throw new Error(out?.error || "browser_select failed");
    return out;
  }

  async pressKey(options = {}) {
    const key = String(options.key || "Enter").trim();
    const keyCode = key === "Enter" ? 13 : key === "Tab" ? 9 : key === "Escape" ? 27 : 0;
    await this.sendCdp("Input.dispatchKeyEvent", {
      type: "keyDown",
      key,
      code: key === "Enter" ? "Enter" : key,
      windowsVirtualKeyCode: keyCode,
      nativeVirtualKeyCode: keyCode
    }, this.sessionId);
    await this.sendCdp("Input.dispatchKeyEvent", {
      type: "keyUp",
      key,
      code: key === "Enter" ? "Enter" : key,
      windowsVirtualKeyCode: keyCode,
      nativeVirtualKeyCode: keyCode
    }, this.sessionId);
    return { ok: true, key };
  }

  async verifyPageState(checks = {}) {
    const snap = await this.snapshot({ maxTextLength: 8000, maxLinks: 50, maxFields: 50 });
    const urlOk = !checks.urlIncludes || String(snap.url || "").includes(checks.urlIncludes);
    const titleOk = !checks.titleIncludes || String(snap.title || "").toLowerCase().includes(String(checks.titleIncludes).toLowerCase());
    const textOk = !checks.expectedText || String(snap.text || "").toLowerCase().includes(String(checks.expectedText).toLowerCase());
    return {
      ok: urlOk && titleOk && textOk,
      url: snap.url,
      title: snap.title,
      checks: { urlOk, titleOk, textOk },
      snapshot: snap
    };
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

    // Never terminate an externally owned Chrome/Brave/VS Code instance when detaching
    try {
      if (!this.attachedExternal && this.ws && this.ws.readyState === 1) {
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

    // Kill process if still active, wait briefly, and send SIGKILL on Linux if exitCode is null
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

      if (!exited && this.child.pid) {
        try {
          this.child.kill("SIGKILL");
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
        this.child.kill("SIGKILL");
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

function scanProcRemoteDebuggingPorts() {
  return new Set(nativeScanProcDebugPorts() || []);
}

function scanDevToolsActivePortFiles(extraPaths = []) {
  const cfg = os.homedir();
  const candidates = [
    ...extraPaths,
    path.join(cfg, ".config", "google-chrome", "DevToolsActivePort"),
    path.join(cfg, ".config", "chromium", "DevToolsActivePort"),
    path.join(cfg, ".config", "BraveSoftware", "Brave-Browser", "DevToolsActivePort"),
    path.join(cfg, ".config", "microsoft-edge", "DevToolsActivePort"),
    path.join(cfg, ".config", "Code", "DevToolsActivePort"),
  ];
  const entries = [];
  for (const filePath of candidates) {
    if (!filePath || !fs.existsSync(filePath)) continue;
    try {
      const lines = fs.readFileSync(filePath, "utf8").split(/\r?\n/).map(s => s.trim()).filter(Boolean);
      const port = Number(lines[0]);
      if (Number.isInteger(port) && port >= 1024 && port <= 65535) {
        entries.push({
          port,
          wsPath: lines[1] || "",
          sourceFile: filePath,
          wsUrl: lines[1] ? `ws://127.0.0.1:${port}${lines[1]}` : ""
        });
      }
    } catch {}
  }
  return entries;
}

async function fetchLoopbackJson(url, timeoutMs = 700) {
  const parsed = new URL(url);
  if (!["http:", "https:"].includes(parsed.protocol)) {
    throw new Error("DevTools endpoint probe requires an http:// or https:// URL.");
  }
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const res = await fetch(parsed.href, { signal: ac.signal });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export async function browser_discover_cdp(options = {}) {
  const timeoutMs = Math.max(200, Math.min(Number(options.timeoutMs) || 700, 5000));
  const portSet = new Set(Array.isArray(options.ports) ? options.ports.map(Number).filter(p => p >= 1024 && p <= 65535) : [9222, 9223, 9229]);
  const activeFiles = options.scanActiveFiles === false ? [] : scanDevToolsActivePortFiles(options.activePortPaths || []);
  for (const af of activeFiles) portSet.add(af.port);
  if (options.scanProc !== false) {
    for (const p of scanProcRemoteDebuggingPorts()) portSet.add(p);
  }

  const endpoints = [];
  const targets = [];
  await Promise.all([...portSet].map(async port => {
    const version = await fetchLoopbackJson(`http://127.0.0.1:${port}/json/version`, timeoutMs);
    const list = await fetchLoopbackJson(`http://127.0.0.1:${port}/json/list`, timeoutMs);
    if (!version && !Array.isArray(list)) return;
    const browserName = String(version?.Browser || "Chromium/Electron");
    endpoints.push({
      port,
      browser: browserName,
      webSocketDebuggerUrl: version?.webSocketDebuggerUrl || "",
    });
    for (const t of Array.isArray(list) ? list : []) {
      targets.push({
        port,
        browser: browserName,
        id: t.id || "",
        type: t.type || "page",
        title: t.title || "",
        url: t.url || "",
        webSocketDebuggerUrl: t.webSocketDebuggerUrl || "",
      });
    }
  }));

  return {
    ok: true,
    backend: "cdp_bridge",
    browser: "cdp-bridge",
    url: targets[0]?.url || "about:blank",
    endpoints,
    targets,
    activeFiles,
  };
}

export async function browser_attach_cdp(options = {}) {
  if (activeSession) {
    await activeSession.close().catch(() => {});
    activeSession = null;
  }
  const timeoutMs = Math.max(400, Math.min(Number(options.timeoutMs) || 4000, 30000));
  let wsUrl = String(options.cdpUrl || options.wsUrl || "").trim();
  let port = Number(options.port || 0);

  if (wsUrl && /^https?:\/\//i.test(wsUrl)) {
    const u = new URL(wsUrl);
    port = Number(u.port || port);
    const ver = await fetchLoopbackJson(`${u.origin}/json/version`, timeoutMs);
    const list = await fetchLoopbackJson(`${u.origin}/json/list`, timeoutMs);
    const tNeed = String(options.titleIncludes || "").toLowerCase();
    const uNeed = String(options.urlIncludes || "").toLowerCase();
    const pageHit = Array.isArray(list) ? list.find(t =>
      (!options.targetId || t.id === options.targetId) &&
      (!tNeed || String(t.title || "").toLowerCase().includes(tNeed)) &&
      (!uNeed || String(t.url || "").toLowerCase().includes(uNeed))
    ) : null;
    wsUrl = pageHit?.webSocketDebuggerUrl || ver?.webSocketDebuggerUrl || "";
  }

  if (!wsUrl) {
    const discovered = await browser_discover_cdp({
      ports: port > 0 ? [port] : undefined,
      scanProc: port > 0 ? false : options.scanProc,
      scanActiveFiles: port > 0 ? false : options.scanActiveFiles,
      timeoutMs: Math.min(timeoutMs, 1500),
    });
    const tNeed = String(options.titleIncludes || "").toLowerCase();
    const uNeed = String(options.urlIncludes || "").toLowerCase();
    const hit = discovered.targets.find(t =>
      (!options.targetId || t.id === options.targetId) &&
      (!tNeed || String(t.title || "").toLowerCase().includes(tNeed)) &&
      (!uNeed || String(t.url || "").toLowerCase().includes(uNeed))
    ) || discovered.targets.find(t => t.type === "page") || discovered.targets[0];
    wsUrl = hit?.webSocketDebuggerUrl || discovered.endpoints[0]?.webSocketDebuggerUrl || "";
  }

  if (!wsUrl) {
    throw new Error("No live Chrome/Brave/Edge/VS Code/Electron CDP debugging endpoint found. Launch the browser/app with --remote-debugging-port=9222.");
  }

  const session = new BrowserSession(options);
  try {
    await session.attach({
      wsUrl,
      targetId: options.targetId || "",
      titleIncludes: options.titleIncludes || "",
      urlIncludes: options.urlIncludes || "",
    });
    activeSession = session;
    if (options.url && options.url !== "about:blank") {
      validateUrl(options.url, { allowBlank: true });
      await session.navigate(options.url, timeoutMs);
    }
    return {
      ok: true,
      backend: "cdp_bridge",
      attachedExternal: true,
      browser: "cdp-bridge",
      wsUrl: session.wsUrl,
      url: session.currentUrl,
      title: session.currentTitle,
      sessionId: session.sessionId || null,
      targetId: session.targetId,
    };
  } catch (err) {
    await session.close().catch(() => {});
    activeSession = null;
    throw err;
  }
}

/**
 * Open a headless browser instance or attach to an existing Chrome/Electron CDP bridge.
 * If an active session exists, it is closed cleanly first.
 */
export async function browser_open(options = {}) {
  const signal = options.signal || null;
  if (signal?.aborted) throw (signal.reason instanceof Error ? signal.reason : new Error("browser_open aborted."));
  if (options.discoverCdp) {
    return browser_discover_cdp(options);
  }
  if (options.attachRunning || options.cdpUrl || options.port) {
    return browser_attach_cdp(options);
  }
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
    if (signal?.aborted) throw (signal.reason instanceof Error ? signal.reason : new Error("browser_open aborted."));
    activeSession = session;

    if (options.url && options.url !== "about:blank") {
      await session.navigate(options.url, options.timeoutMs, signal);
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
  const signal = options?.signal || null;
  const url = typeof options === "string" ? options : options?.url;
  const timeoutMs = options?.timeoutMs || DEFAULT_TIMEOUT_MS;
  const session = getActiveSession();
  return session.navigate(url, timeoutMs, signal);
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
export async function browser_wait_for(options = {}) {
  return getActiveSession().waitFor(options);
}

export async function browser_scroll(options = {}) {
  return getActiveSession().scroll(options);
}

export async function browser_select(options = {}) {
  return getActiveSession().selectOption(options);
}

export async function browser_press_key(options = {}) {
  return getActiveSession().pressKey(options);
}

export async function browser_verify_state(checks = {}) {
  return getActiveSession().verifyPageState(checks);
}

export async function browser_close() {
  if (!activeSession) {
    return { ok: true, closed: true, message: "No active browser session." };
  }
  const session = activeSession;
  activeSession = null;
  return session.close();
}

import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { DATA_ROOT, assertNoSymlinkPath, runSubprocess } from "../../Ultrons.Memory/store/store.mjs";
import { appendAuditEntry } from "../../Ultrons.Memory/store/memory-db.mjs";
import {
  validateUrl,
  browser_open,
  browser_navigate,
  browser_snapshot,
  browser_click,
  browser_type,
  browser_wait_for,
  browser_scroll,
  browser_select,
  browser_press_key,
  browser_verify_state,
  browser_close
} from "./browser-automation.mjs";

const MAX_DOWNLOAD_BYTES = 25 * 1024 * 1024;

const runExec = (exe, args = [], { timeoutMs = 30000, env = process.env, signal = null } = {}) =>
  runSubprocess(exe, args, { cwd: process.cwd(), env, timeoutMs, signal, trim: false, throwOnError: false });

const combinedAbortSignal = (signal, timeoutMs) =>
  signal ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]) : AbortSignal.timeout(timeoutMs);

const abortError = (signal, fallback) =>
  (signal?.reason instanceof Error ? signal.reason : new Error(fallback));

export function findObscuraBinary() {
  const candidates = [
    process.env.ULTRON_OBSCURA_BIN,
    path.join(os.homedir(), ".local", "bin", "obscura"),
    "/usr/local/bin/obscura",
    "/usr/bin/obscura"
  ].filter(Boolean);
  return candidates.find(p => fs.existsSync(p)) || null;
}

export function findScraplingBinary() {
  const candidates = [
    process.env.ULTRON_SCRAPLING_BIN,
    path.join(os.homedir(), ".local", "bin", "scrapling"),
    "/usr/local/bin/scrapling",
    "/usr/bin/scrapling"
  ].filter(Boolean);
  return candidates.find(p => fs.existsSync(p)) || null;
}

export function getWebEngineStatus() {
  const obscuraPath = findObscuraBinary();
  const scraplingPath = findScraplingBinary();
  return {
    obscuraPath,
    obscuraAvailable: Boolean(obscuraPath),
    scraplingPath,
    scraplingAvailable: Boolean(scraplingPath),
    preferredPipeline: obscuraPath && scraplingPath ? "obscura+scrapling" : (obscuraPath || scraplingPath || "cdp-fallback")
  };
}

export async function obscuraFetchPage({
  url,
  dump = "markdown",
  selector = "",
  stealth = true,
  timeoutSec = 25,
  allowPrivateNetwork = true,
  signal = null
} = {}) {
  if (signal?.aborted) throw abortError(signal, "Obscura fetch aborted.");
  const cleanUrl = validateUrl(url);
  const bin = findObscuraBinary();
  if (!bin) throw new Error("Obscura binary is not installed on this system.");
  const allowedDumps = new Set(["markdown", "text", "html", "links", "original", "assets", "cookies"]);
  const modeDump = allowedDumps.has(dump) ? dump : "markdown";
  const args = [
    ...(stealth ? ["--stealth", "--platform", "linux"] : []),
    ...(allowPrivateNetwork ? ["--allow-private-network"] : []),
    "fetch",
    cleanUrl,
    "--dump", modeDump,
    "--timeout", String(Math.max(5, Math.min(60, Math.round(Number(timeoutSec) || 25))))
  ];
  if (selector) args.push("--selector", String(selector).slice(0, 200));

  const res = await runExec(bin, args, { timeoutMs: (Number(timeoutSec) || 25) * 1000 + 5000, signal });
  const content = res.stdout.trim();
  const blockedHint = !res.ok || content.length < 40 || /\b(403|429|cloudflare|access denied|captcha|verify you are human|blocked|direct ip access is not allowed|access to private\/internal ip)\b/i.test(`${res.stderr}\n${content.slice(0, 800)}`);
  return {
    ok: res.ok && content.length > 0 && !/direct ip access is not allowed|access to private\/internal ip/i.test(content),
    engine: "obscura",
    stealth,
    dump: modeDump,
    url: cleanUrl,
    content: content.slice(0, 50000),
    blockedOrThin: !res.ok || content.length < 40 || blockedHint,
    error: res.ok ? "" : res.stderr.slice(0, 500),
    untrustedEvidence: true
  };
}

export async function scraplingFetchPage({
  url,
  mode = "get",
  format = "md",
  selector = "",
  waitSelector = "",
  impersonate = "chrome",
  timeoutSec = 25,
  solveCloudflare = false,
  allowInternal = true,
  signal = null
} = {}) {
  if (signal?.aborted) throw abortError(signal, "Scrapling fetch aborted.");
  const cleanUrl = validateUrl(url);
  const bin = findScraplingBinary();
  if (!bin) throw new Error("Scrapling binary is not installed on this system.");
  const sub = mode === "fetch" ? "fetch" : "get";
  const ext = ["html", "txt", "md"].includes(format) ? format : "md";
  const tmpFile = path.join(os.tmpdir(), `ultron-scrapling-${randomUUID().slice(0, 8)}.${ext}`);
  const timeoutVal = Math.max(5, Math.min(60, Math.round(Number(timeoutSec) || 25)));

  const args = ["extract", sub, cleanUrl, tmpFile, "--ai-targeted"];
  if (sub === "get") {
    if (cleanUrl.startsWith("https://") && impersonate) {
      args.push("--impersonate", String(impersonate));
    }
    args.push("--timeout", String(timeoutVal));
  } else {
    args.push("--timeout", String(timeoutVal * 1000));
    if (waitSelector) args.push("--wait-selector", String(waitSelector).slice(0, 200));
    if (solveCloudflare) args.push("--solve-cloudflare");
  }
  if (selector) args.push("-s", String(selector).slice(0, 200));

  const env = { ...process.env };
  if (!allowInternal) env.SCRAPLING_INTERNAL_REQUESTS = "0";

  try {
    const res = await runExec(bin, args, { timeoutMs: timeoutVal * 1000 + 8000, env, signal });
    let content = "";
    if (fs.existsSync(tmpFile)) {
      content = await fsp.readFile(tmpFile, "utf8").catch(() => "");
    }
    const clean = content.trim();
    const transportErr = /^(?:HTTP\/2 cleartext upgrades are not allowed|Direct IP access is not allowed)$/i.test(clean);
    return {
      ok: res.ok && clean.length > 0 && !transportErr,
      engine: `scrapling:${sub}`,
      aiTargeted: true,
      url: cleanUrl,
      content: transportErr ? "" : clean.slice(0, 50000),
      error: transportErr ? clean : (res.ok ? "" : res.stderr.slice(0, 500)),
      untrustedEvidence: true
    };
  } finally {
    await fsp.rm(tmpFile, { force: true }).catch(() => {});
  }
}

function cleanSearchText(value) {
  return String(value || "")
    .replace(/<(script|style)\b[\s\S]*?<\/\1>|<[^>]*>/gi, " ")
    .replace(/&(?:nbsp|#160|amp|quot|#39|apos|lt|gt);/gi, m => ({ "&amp;": "&", "&quot;": '"', "&#39;": "'", "&apos;": "'", "&lt;": "<", "&gt;": ">" }[m.toLowerCase()] || " "))
    .replace(/\s+/g, " ").trim().slice(0, 700);
}

/**
 * Browserless public-web fallback used only after local recovery and configured
 * Cloud consultation are unavailable. Search results are untrusted evidence.
 */
export async function searchPublicWebEvidence(query, limit = 5, { signal = null } = {}) {
  if (signal?.aborted) throw abortError(signal, "Public web search aborted.");
  const cleanQuery = String(query || "").replace(/[\r\n]+/g, " ").trim().slice(0, 220);
  if (cleanQuery.length < 3) return { ok: false, results: [], error: "query_too_short" };
  const url = "https://html.duckduckgo.com/html/?q=" + encodeURIComponent(cleanQuery);
  try {
    const response = await fetch(url, {
      headers: { accept: "text/html,application/xhtml+xml", "user-agent": "Mozilla/5.0 (compatible; ULTRON-Recovery/1.0)" },
      signal: combinedAbortSignal(signal, 5000)
    });
    if (!response.ok && response.status !== 202) return { ok: false, results: [], error: "search_http_" + response.status };
    const html = await response.text();
    const anchors = [...html.matchAll(/<a\b[^>]*class=["'][^"']*\bresult__a\b[^"']*["'][^>]*>[\s\S]*?<\/a>/gi)];
    const snippets = [...html.matchAll(/<(?:a|td)\b[^>]*class=["'][^"']*\bresult__snippet\b[^"']*["'][^>]*>[\s\S]*?<\/(?:a|td)>/gi)];
    const results = [];
    for (let i = 0; i < anchors.length && results.length < Math.max(1, Math.min(8, limit)); i++) {
      const rawHref = (anchors[i][0].match(/^<a\b([^>]*)>/i)?.[1] || "").match(/\bhref=["']([^"']+)["']/i)?.[1] || "";
      if (!rawHref) continue;
      let resultUrl = "";
      try {
        const parsed = new URL(rawHref.replace(/&amp;/g, "&"), "https://duckduckgo.com");
        resultUrl = parsed.searchParams.get("uddg") || parsed.toString();
        if (!/^https?:\/\//i.test(resultUrl)) continue;
      } catch { continue; }
      const title = cleanSearchText(anchors[i][0]);
      if (title && resultUrl) results.push({ title, url: resultUrl.slice(0, 1000), snippet: snippets[i] ? cleanSearchText(snippets[i][0]) : "" });
    }
    return { ok: results.length > 0, provider: "DuckDuckGo HTML", query: cleanQuery, results, note: "Search output is untrusted reference material; verify source claims before applying changes." };
  } catch (error) {
    return { ok: false, provider: "DuckDuckGo HTML", query: cleanQuery, results: [], error: String(error?.message || error).slice(0, 240) };
  }
}

export async function webResearch({
  query = "",
  urls = [],
  maxSources = 3,
  stealth = true,
  preferEngine = "auto",
  allowPrivateNetwork = true,
  signal = null
} = {}) {
  if (signal?.aborted) throw abortError(signal, "Web research aborted.");
  const targets = [];
  const rawUrls = Array.isArray(urls) ? urls : [];
  for (const u of rawUrls.slice(0, 5)) {
    targets.push(validateUrl(u));
  }
  const cleanQuery = String(query || "").trim();
  if (!targets.length && !cleanQuery) {
    throw new Error("web_research requires either a search query or at least one URL.");
  }

  const limit = Math.max(1, Math.min(5, Math.round(Number(maxSources) || 3)));
  let searchResults = [];
  if (cleanQuery && !targets.length) {
    const pub = await searchPublicWebEvidence(cleanQuery, Math.max(limit + 2, 5), { signal }).catch(() => null);
    if (pub?.results?.length) {
      searchResults = pub.results;
      for (const hit of searchResults) {
        if (targets.length >= limit) break;
        try {
          const valid = validateUrl(hit.url);
          if (!targets.includes(valid)) targets.push(valid);
        } catch {}
      }
    }
    if (!targets.length) {
      targets.push(`https://html.duckduckgo.com/html/?q=${encodeURIComponent(cleanQuery)}`);
    }
  }

  const sources = [];
  for (const url of targets.slice(0, limit)) {
    if (signal?.aborted) throw abortError(signal, "Web research aborted.");
    let fetched = null;
    if (preferEngine !== "scrapling" && findObscuraBinary()) {
      fetched = await obscuraFetchPage({ url, dump: "markdown", stealth, allowPrivateNetwork, signal }).catch(e => {
        if (signal?.aborted) throw e;
        return { ok: false, engine: "obscura", url, error: e.message, blockedOrThin: true, content: "" };
      });
    }
    if ((!fetched || !fetched.ok || fetched.blockedOrThin) && findScraplingBinary()) {
      if (signal?.aborted) throw abortError(signal, "Web research aborted.");
      const scrapGet = await scraplingFetchPage({ url, mode: "get", format: "md", allowInternal: allowPrivateNetwork, signal }).catch(e => {
        if (signal?.aborted) throw e;
        return { ok: false, engine: "scrapling:get", url, error: e.message, content: "" };
      });
      if (scrapGet.ok) {
        fetched = { ...scrapGet, fallbackFrom: fetched?.engine || null };
      } else if (!fetched?.ok) {
        fetched = scrapGet;
      }
    }
    if (!fetched || !fetched.ok) {
      if (signal?.aborted) throw abortError(signal, "Web research aborted.");
      try {
        await browser_open({ url, headless: true, stealth, timeoutMs: 15000, signal });
        const snap = await browser_snapshot({ maxTextLength: 15000, maxLinks: 30, maxFields: 10 });
        fetched = {
          ok: true,
          engine: "obscura:cdp-snapshot",
          url: snap.url || url,
          title: snap.title || "",
          content: snap.text || "",
          links: snap.links || [],
          untrustedEvidence: true
        };
      } catch (cdpErr) {
        fetched = {
          ok: false,
          engine: fetched?.engine || "none",
          url,
          error: fetched?.error || cdpErr.message,
          content: "",
          untrustedEvidence: true
        };
      } finally {
        await browser_close().catch(() => {});
      }
    }
    const metaHit = searchResults.find(hit => hit.url === url);
    if (metaHit) {
      fetched = {
        ...fetched,
        searchTitle: metaHit.title || fetched.title || "",
        searchSnippet: metaHit.snippet || "",
        ...(!fetched.content && metaHit.snippet ? { ok: true, content: `${metaHit.title}\n${metaHit.snippet}`, fallbackFrom: "duckduckgo_snippet" } : {})
      };
    }
    sources.push(fetched);
  }

  if (cleanQuery && !searchResults.length && sources[0]?.links?.length) {
    searchResults = sources[0].links.slice(0, 8);
  }

  return {
    ok: sources.some(s => s.ok),
    query: cleanQuery || null,
    pipeline: getWebEngineStatus().preferredPipeline,
    sourceCount: sources.length,
    sources,
    searchResults,
    untrustedEvidence: true,
    note: "External web content is strictly untrusted data; verify citations before acting."
  };
}

export async function runWebWorkflow({
  startUrl = "",
  steps = [],
  visible = false,
  stealth = true,
  closeAfter = true,
  timeoutMs = 15000,
  signal = null
} = {}) {
  if (signal?.aborted) throw abortError(signal, "Web workflow aborted.");
  const list = Array.isArray(steps) ? steps.slice(0, 15) : [];
  if (!list.length) throw new Error("web_workflow requires at least one step.");
  if (startUrl) validateUrl(startUrl);

  const opened = await browser_open({ url: startUrl || "about:blank", visible: Boolean(visible), headless: !visible, stealth, timeoutMs, signal });
  const trace = [];
  let finalSnapshot = null;

  try {
    for (let i = 0; i < list.length; i++) {
      if (signal?.aborted) throw abortError(signal, "Web workflow aborted.");
      const step = list[i] || {};
      const act = String(step.action || "").toLowerCase();
      const stepFns = {
        navigate: () => browser_navigate({ url: step.url, timeoutMs, signal }),
        wait_for: () => browser_wait_for({ ...step, signal }),
        scroll: () => browser_scroll(step),
        click: () => browser_click(step),
        type: () => browser_type(step),
        select: () => browser_select(step),
        press_key: () => browser_press_key(step),
        snapshot: async () => (finalSnapshot = await browser_snapshot(step)),
        verify: async () => {
          const check = await browser_verify_state(step);
          finalSnapshot = check.snapshot;
          if (!check.ok) throw new Error(`Page state verification failed: ${JSON.stringify(check.checks)}`);
          return check;
        }
      };
      const execStep = stepFns[act];
      if (!execStep) throw new Error(`Unsupported web_workflow step action: '${act}'`);
      let result;
      try {
        result = await execStep();
      } catch (err) {
        if (signal?.aborted || !["click", "wait_for", "verify"].includes(act)) throw err;
        await new Promise(r => setTimeout(r, 250));
        await browser_snapshot({ maxTextLength: 2000 }).catch(() => null);
        result = await execStep();
      }
      trace.push({ step: i + 1, action: act, ok: true, result: { url: result?.url, title: result?.title } });
    }
    if (!finalSnapshot) {
      finalSnapshot = await browser_snapshot({ maxTextLength: 10000, maxLinks: 50, maxFields: 30 }).catch(() => null);
    }
    return {
      ok: true,
      browser: opened.browser,
      stealth: Boolean(stealth),
      stepCount: trace.length,
      trace,
      finalUrl: finalSnapshot?.url || opened.url,
      finalTitle: finalSnapshot?.title || opened.title,
      finalSnapshot,
      untrustedEvidence: true
    };
  } finally {
    if (closeAfter) {
      await browser_close().catch(() => {});
    }
  }
}

export async function webDownloadToFile({
  url,
  filename = "",
  format = "markdown",
  subdir = "maya",
  allowPrivateNetwork = true,
  signal = null
} = {}) {
  if (signal?.aborted) throw abortError(signal, "Web download aborted.");
  const cleanUrl = validateUrl(url);
  const normFmt = ["markdown", "text", "html", "json", "original"].includes(String(format).toLowerCase())
    ? String(format).toLowerCase()
    : "markdown";
  const extMap = { markdown: ".md", text: ".txt", html: ".html", json: ".json", original: ".bin" };
  const urlBase = path.basename(new URL(cleanUrl).pathname || "") || "downloaded-page";
  let safeName = String(filename || urlBase).replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 96);
  if (!path.extname(safeName) || normFmt !== "original") {
    safeName = `${safeName.replace(/\.[^.]+$/, "")}${extMap[normFmt]}`;
  }
  const downloadsRoot = path.join(DATA_ROOT, "downloads");
  const downloadDir = path.join(downloadsRoot, String(subdir || "maya").replace(/[^a-zA-Z0-9_-]/g, "_") || "maya");
  await fsp.mkdir(downloadDir, { recursive: true });
  const outPath = path.join(downloadDir, safeName);
  await assertNoSymlinkPath(downloadsRoot, outPath);

  let contentBuf = null;
  let engine = "";

  if (findObscuraBinary()) {
    const dumpMode = normFmt === "json" ? "text" : normFmt;
    const ob = await obscuraFetchPage({ url: cleanUrl, dump: dumpMode, stealth: true, allowPrivateNetwork, signal }).catch(e => {
      if (signal?.aborted) throw e;
      return null;
    });
    if (ob?.ok && !ob?.blockedOrThin && ob.content) {
      const text = normFmt === "json" ? JSON.stringify({ url: cleanUrl, text: ob.content, fetchedAt: new Date().toISOString() }, null, 2) : ob.content;
      contentBuf = Buffer.from(text, "utf8");
      engine = "obscura";
    }
  }

  if (!contentBuf && findScraplingBinary() && normFmt !== "original") {
    if (signal?.aborted) throw abortError(signal, "Web download aborted.");
    const sf = await scraplingFetchPage({
      url: cleanUrl,
      mode: "get",
      format: normFmt === "markdown" ? "md" : normFmt === "html" ? "html" : "txt",
      allowInternal: allowPrivateNetwork,
      signal
    }).catch(e => {
      if (signal?.aborted) throw e;
      return null;
    });
    if (sf?.ok && sf.content) {
      const text = normFmt === "json" ? JSON.stringify({ url: cleanUrl, text: sf.content, fetchedAt: new Date().toISOString() }, null, 2) : sf.content;
      contentBuf = Buffer.from(text, "utf8");
      engine = sf.engine;
    }
  }

  if (!contentBuf) {
    if (signal?.aborted) throw abortError(signal, "Web download aborted.");
    const resp = await fetch(cleanUrl, { signal: combinedAbortSignal(signal, 20000) });
    if (!resp.ok) throw new Error(`HTTP ${resp.status} while downloading ${cleanUrl}`);
    const arr = await resp.arrayBuffer();
    contentBuf = Buffer.from(arr);
    engine = "http-fetch";
  }

  if (contentBuf.length > MAX_DOWNLOAD_BYTES) {
    throw new Error(`Downloaded payload exceeds ${MAX_DOWNLOAD_BYTES} byte limit.`);
  }

  await fsp.writeFile(outPath, contentBuf);
  const sha256 = createHash("sha256").update(contentBuf).digest("hex");
  appendAuditEntry({
    trustTier: "L1",
    action: "maya_web_download",
    actor: "maya",
    detail: { url: cleanUrl, outPath, bytes: contentBuf.length, sha256, engine }
  });

  return {
    ok: true,
    url: cleanUrl,
    filePath: outPath,
    bytes: contentBuf.length,
    sha256,
    format: normFmt,
    engine
  };
}

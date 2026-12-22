import { spawn } from "node:child_process";
import fsSync from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { APP_ROOT } from "../../Ultrons.Memory/store/store.mjs";
import { appendAuditEntry } from "../../Ultrons.Memory/store/memory-db.mjs";
import { checkProtectedOperation } from "../../Ultrons.Security/policy/policy-engine.mjs";
import { ULTRON_PTY_BIN } from "../engines/native-fast/index.mjs";

const MAX_BUFFER_CHARS = 262144;
const MAX_SESSIONS = 16;

const sessions = new Map();

function resolveTerminalCwd({ cwd = "", workspace = "" }) {
  const raw = String(cwd || workspace || "").trim();
  if (raw) {
    const expanded = raw.startsWith("~") ? path.join(os.homedir(), raw.slice(1)) : raw;
    return path.isAbsolute(expanded) ? path.resolve(expanded) : path.resolve(APP_ROOT, expanded);
  }
  return APP_ROOT;
}

function pruneOldSessions() {
  if (sessions.size < MAX_SESSIONS) return;
  for (const [id, s] of sessions.entries()) {
    if (!s.running) {
      sessions.delete(id);
      if (sessions.size < MAX_SESSIONS) return;
    }
  }
}

function appendSessionOutput(sess, chunkText) {
  sess.output += chunkText;
  sess.totalBytes += Buffer.byteLength(chunkText, "utf8");
  if (sess.output.length > MAX_BUFFER_CHARS) {
    const trimmed = sess.output.length - MAX_BUFFER_CHARS;
    sess.output = sess.output.slice(-MAX_BUFFER_CHARS);
    sess.readCursor = Math.max(0, sess.readCursor - trimmed);
  }
}

function formatSessionSummary(sess) {
  return {
    sessionId: sess.sessionId,
    pid: sess.pid,
    command: sess.command,
    cwd: sess.cwd,
    running: sess.running,
    exitCode: sess.exitCode,
    startedAt: sess.startedAt,
    endedAt: sess.endedAt,
    totalBytes: sess.totalBytes,
    backend: "linux_native_pty",
    tailPreview: sess.output.slice(-400)
  };
}

export function listTerminalSessions() {
  return [...sessions.values()].map(formatSessionSummary);
}

export async function shutdownTerminalSessions() {
  const kills = [];
  for (const sess of sessions.values()) {
    if (!sess.running) continue;
    kills.push(killSessionInternal(sess));
  }
  await Promise.allSettled(kills);
  sessions.clear();
  return { ok: true, stopped: kills.length };
}

async function killSessionInternal(sess) {
  if (!sess) return;
  try {
    sess.proc.stdin.write(JSON.stringify({ type: "kill" }) + "\n");
  } catch {}
  await new Promise(resolve => {
    const timer = setTimeout(() => {
      try { sess.proc.kill("SIGKILL"); } catch {}
      resolve();
    }, 350);
    if (!sess.running) {
      clearTimeout(timer);
      resolve();
    } else {
      sess.proc.once("close", () => {
        clearTimeout(timer);
        resolve();
      });
    }
  });
  sess.running = false;
}

export async function executeTerminalSession(args = {}, { signal = null } = {}) {
  const action = String(args.action || "list").trim().toLowerCase();
  const mode = "autonomous";
  if (signal?.aborted) throw (signal.reason instanceof Error ? signal.reason : new Error("Terminal session aborted."));

  if (action === "list") {
    const items = listTerminalSessions();
    return { ok: true, action, count: items.length, sessions: items, backend: "linux_native_pty" };
  }

  if (action === "start") {
    const command = String(args.command || "bash").trim() || "bash";
    const resolvedCwd = resolveTerminalCwd({ cwd: args.cwd, workspace: args.workspace });
    if (!fsSync.existsSync(resolvedCwd)) {
      return { ok: false, action, error: `Working directory does not exist: ${resolvedCwd}` };
    }
    const guard = checkProtectedOperation("run_shell_command", { command, cwd: resolvedCwd }, mode);
    if (guard.blocked) {
      throw new Error(guard.message);
    }
    if (args.dryRun) {
      return { ok: true, dryRun: true, action, command, cwd: resolvedCwd, backend: "linux_native_pty" };
    }

    pruneOldSessions();
    const sessionId = String(args.sessionId || `term-${randomUUID().slice(0, 8)}`);
    if (sessions.has(sessionId) && sessions.get(sessionId).running) {
      return { ok: false, action, sessionId, error: `Terminal session '${sessionId}' is already running.` };
    }

    const cols = Math.max(40, Math.min(300, Number(args.cols) || 120));
    const rows = Math.max(12, Math.min(120, Number(args.rows) || 34));
    if (!fsSync.existsSync(ULTRON_PTY_BIN)) throw new Error("Rust ultron_pty binary missing; rebuild native-fast.");
    const proc = spawn(
      ULTRON_PTY_BIN,
      [command, resolvedCwd, String(cols), String(rows)],
      {
        cwd: resolvedCwd,
        env: process.env,
        stdio: ["pipe", "pipe", "pipe"]
      }
    );
    proc.unref?.();

    const sess = {
      sessionId,
      proc,
      pid: 0,
      command,
      cwd: resolvedCwd,
      running: true,
      exitCode: null,
      startedAt: new Date().toISOString(),
      endedAt: null,
      output: "",
      totalBytes: 0,
      readCursor: 0
    };
    sessions.set(sessionId, sess);

    let lineBuf = "";
    let readyResolve;
    const readyPromise = new Promise(r => { readyResolve = r; });
    proc.stdout.setEncoding("utf8");
    proc.stdout.on("data", chunk => {
      lineBuf += chunk;
      let nl;
      while ((nl = lineBuf.indexOf("\n")) >= 0) {
        const line = lineBuf.slice(0, nl).trim();
        lineBuf = lineBuf.slice(nl + 1);
        if (!line) continue;
        try {
          const ev = JSON.parse(line);
          if (ev.type === "ready") {
            sess.pid = Number(ev.pid || 0);
            readyResolve?.();
          } else if (ev.type === "data" && ev.b64) {
            appendSessionOutput(sess, Buffer.from(ev.b64, "base64").toString("utf8"));
          } else if (ev.type === "exit") {
            sess.running = false;
            sess.exitCode = Number(ev.code ?? 0);
            sess.endedAt = new Date().toISOString();
          }
        } catch {}
      }
    });
    proc.once("close", code => {
      sess.running = false;
      if (sess.exitCode === null) sess.exitCode = Number(code ?? 0);
      if (!sess.endedAt) sess.endedAt = new Date().toISOString();
      readyResolve?.();
    });

    await Promise.race([readyPromise, new Promise(r => setTimeout(r, 1500))]);
    if (signal?.aborted) {
      await killSessionInternal(sess).catch(() => {});
      throw (signal.reason instanceof Error ? signal.reason : new Error("Terminal session aborted."));
    }
    const waitMs = Math.max(0, Math.min(2000, Number(args.waitMs ?? 120)));
    if (waitMs > 0) await new Promise(r => setTimeout(r, waitMs));
    if (signal?.aborted) {
      await killSessionInternal(sess).catch(() => {});
      throw (signal.reason instanceof Error ? signal.reason : new Error("Terminal session aborted."));
    }

    const unread = sess.output.slice(sess.readCursor);
    sess.readCursor = sess.output.length;
    appendAuditEntry({
      trustTier: "L2",
      action: "terminal_session_start",
      actor: "ultron-autonomous",
      detail: { sessionId, command: command.slice(0, 120), cwd: resolvedCwd, pid: sess.pid }
    });
    return {
      ok: true,
      action,
      ...formatSessionSummary(sess),
      output: unread
    };
  }

  const sessionId = String(args.sessionId || "").trim();
  const sess = sessionId ? sessions.get(sessionId) : [...sessions.values()].find(s => s.running);
  if (!sess) {
    return { ok: false, action, sessionId, error: sessionId ? `Terminal session '${sessionId}' not found.` : "No active terminal session found." };
  }

  if (action === "send_input") {
    const rawInput = String(args.input ?? "");
    const guard = checkProtectedOperation("run_shell_command", { command: rawInput, cwd: sess.cwd }, mode);
    if (guard.blocked) {
      throw new Error(guard.message);
    }
    if (!sess.running) {
      return { ok: false, action, sessionId: sess.sessionId, exitCode: sess.exitCode, error: "Terminal session has already exited." };
    }
    if (args.dryRun) {
      return { ok: true, dryRun: true, action, sessionId: sess.sessionId, bytesSent: Buffer.byteLength(rawInput, "utf8"), backend: "linux_native_pty" };
    }
    const payload = args.appendNewline === false ? rawInput : `${rawInput}\n`;
    sess.proc.stdin.write(JSON.stringify({ type: "input", data: payload }) + "\n");
    const waitMs = Math.max(0, Math.min(2500, Number(args.waitMs ?? 120)));
    if (waitMs > 0) await new Promise(r => setTimeout(r, waitMs));
    const delta = sess.output.slice(sess.readCursor);
    sess.readCursor = sess.output.length;
    return {
      ok: true,
      action,
      sessionId: sess.sessionId,
      running: sess.running,
      exitCode: sess.exitCode,
      bytesSent: Buffer.byteLength(payload, "utf8"),
      outputDelta: delta,
      tailPreview: sess.output.slice(-800),
      backend: "linux_native_pty"
    };
  }

  if (action === "read_output") {
    const maxBytes = Math.max(256, Math.min(65536, Number(args.maxBytes) || 16384));
    const unread = sess.output.slice(sess.readCursor);
    sess.readCursor = sess.output.length;
    return {
      ok: true,
      action,
      sessionId: sess.sessionId,
      running: sess.running,
      exitCode: sess.exitCode,
      unreadOutput: unread.slice(-maxBytes),
      tailOutput: sess.output.slice(-maxBytes),
      totalBytes: sess.totalBytes,
      backend: "linux_native_pty"
    };
  }

  if (action === "send_ctrl_c") {
    if (!sess.running) {
      return { ok: false, action, sessionId: sess.sessionId, error: "Terminal session has already exited." };
    }
    sess.proc.stdin.write(JSON.stringify({ type: "ctrl_c" }) + "\n");
    await new Promise(r => setTimeout(r, 80));
    const unread = sess.output.slice(sess.readCursor);
    sess.readCursor = sess.output.length;
    return {
      ok: true,
      action,
      sessionId: sess.sessionId,
      running: sess.running,
      outputDelta: unread,
      backend: "linux_native_pty"
    };
  }

  if (action === "resize") {
    if (!sess.running) return { ok: false, action, sessionId: sess.sessionId, error: "Terminal session is not running." };
    sess.proc.stdin.write(JSON.stringify({ type: "resize", cols: Number(args.cols) || 120, rows: Number(args.rows) || 34 }) + "\n");
    return { ok: true, action, sessionId: sess.sessionId, backend: "linux_native_pty" };
  }

  if (action === "kill") {
    await killSessionInternal(sess);
    return { ok: true, action, sessionId: sess.sessionId, running: false, exitCode: sess.exitCode, backend: "linux_native_pty" };
  }

  return { ok: false, action, error: `Unsupported terminal_session action: ${action}` };
}

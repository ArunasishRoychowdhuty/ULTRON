import readline from "node:readline";
import { getEngineeringStatus, runEngineeringInspect, runEngineeringPropose } from "./bridge.mjs";

const tools = [
  {
    name: "engineering_status",
    description: "Check whether the local Code engine CLI is installed and report its version. Does not start an AI task.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false }
  },
  {
    name: "engineering_inspect",
    description: "Inspect a project using Code engine on a temporary copy. Changes are discarded after the task; the source project is not edited by this tool.",
    inputSchema: {
      type: "object", required: ["objective", "workspace"],
      properties: {
        objective: { type: "string", minLength: 10, maxLength: 8000 },
        workspace: { type: "string", description: "Relative folder under ultron-workspaces/projects." },
        maxRuntimeSeconds: { type: "integer", minimum: 30, maximum: 900 }
      }, additionalProperties: false
    }
  },
  {
    name: "engineering_propose_changes",
    description: "Run Code engine on a disposable sandbox copy of a workspace, diff all changed files, and stage them into ULTRON Control Center's Pending Approvals queue (changes.json) for owner review.",
    inputSchema: {
      type: "object", required: ["objective", "workspace"],
      properties: {
        objective: { type: "string", minLength: 10, maxLength: 8000 },
        workspace: { type: "string", description: "Relative folder under ultron-workspaces/projects." },
        reason: { type: "string", maxLength: 1000 },
        maxRuntimeSeconds: { type: "integer", minimum: 30, maximum: 900 }
      }, additionalProperties: false
    }
  }
];

function textResult(text, isError = false) {
  return { content: [{ type: "text", text: String(text) }], ...(isError ? { isError: true } : {}) };
}

async function callTool(name, args = {}) {
  try {
    if (name === "engineering_status") {
      const st = await getEngineeringStatus();
      if (!st.installed) return textResult(st.error, true);
      return textResult("Code engine installed. Version: " + st.version);
    }
    if (name === "engineering_inspect") {
      const res = await runEngineeringInspect(args);
      return textResult(res.output + (res.diagnostics ? "\nDiagnostics:\n" + res.diagnostics : "") + "\n" + res.note);
    }
    if (name === "engineering_propose_changes") {
      const res = await runEngineeringPropose(args);
      const summary = res.proposals.length
        ? "\nStaged proposals for owner approval:\n" + res.proposals.map(p => `- ${p.file} (+${p.added}/-${p.removed}) [id: ${p.id}]`).join("\n")
        : "\nNo file changes were staged.";
      return textResult(res.output + summary + (res.diagnostics ? "\nDiagnostics:\n" + res.diagnostics : "") + "\n" + res.note);
    }
    throw new Error("Unknown tool: " + name);
  } catch (err) {
    return textResult(err.message || String(err), true);
  }
}

function reply(id, result, error) {
  const body = error
    ? { jsonrpc: "2.0", id, error: { code: -32603, message: error.message || String(error) } }
    : { jsonrpc: "2.0", id, result };
  process.stdout.write(JSON.stringify(body) + "\n");
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on("line", async line => {
  if (!line.trim()) return;
  let req;
  try { req = JSON.parse(line); } catch { return; }
  if (!req || typeof req.method !== "string") return;
  if (req.method.startsWith("notifications/")) return;
  try {
    if (req.method === "initialize") {
      reply(req.id, {
        protocolVersion: req.params?.protocolVersion || "2024-11-05",
        capabilities: { tools: {} },
        serverInfo: { name: "ultron-engine-bridge", version: "1.0.0" }
      });
    } else if (req.method === "ping") {
      reply(req.id, {});
    } else if (req.method === "tools/list") {
      reply(req.id, { tools });
    } else if (req.method === "tools/call") {
      reply(req.id, await callTool(req.params?.name, req.params?.arguments || {}));
    } else {
      reply(req.id, undefined, new Error("Method not found: " + req.method));
    }
  } catch (err) {
    reply(req.id, undefined, err);
  }
});
process.on("uncaughtException", err => {
  process.stderr.write("ULTRON MCP ERROR: " + err.stack + "\n");
});

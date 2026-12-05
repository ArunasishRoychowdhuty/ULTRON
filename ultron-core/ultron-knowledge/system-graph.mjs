import fs from "node:fs/promises";
import path from "node:path";
import { createHash } from "node:crypto";
import { APP_ROOT, DATA_ROOT } from "../ultron-memory/store.mjs";

const GRAPH_DIR = path.join(DATA_ROOT, "knowledge");
const GRAPH_FILE = path.join(GRAPH_DIR, "system-graph.json");
const SVG_FILE = path.join(GRAPH_DIR, "system-graph.svg");
const NOTES_FILE = path.join(GRAPH_DIR, "system-notes.md");
const GRAPH_RUNTIME_FILE = path.join(GRAPH_DIR, "system-graph-runtime.json");
const ROOTS = ["ultron-apps", "ultron-core", "ultron-engines", "ultron-integrations", "ultron-scripts", "ultron-skills", "ultron-tests", "ultron-docs", "ultron-config"];
const ROOT_FILES = ["README.md", "ARCHITECTURE.md", "MEMORY.md", "AGENT_MEMORY.md", "CHANGELOG.md", "package.json", "requirements.txt"];
const SKIP_DIRS = new Set([".git", ".venv", "node_modules", "build", "dist", "ultron-storage", "ultron-logs", "ultron-backups", "ultron-workspaces", ".pytest_cache", ".mypy_cache", "__pycache__", "coverage", "CLI-Anything"]);
const ALLOWED_EXT = new Set([".mjs", ".js", ".cjs", ".py", ".cpp", ".hpp", ".h", ".md", ".json", ".toml", ".yml", ".yaml", ".ps1", ".txt"]);
const MAX_FILES = 2500;
const MAX_FILE_BYTES = 1_500_000;
const STOP = new Set(["the","and","for","with","from","this","that","are","was","use","using","into","has","have","will","can","not","all","one","when","then","you","your","ultron","file","files","system","core"]);
const JS_IMPORT = /\bfrom\s*["']([^"']+)["']|\bimport\s*["']([^"']+)["']|\bimport\s*\(\s*["']([^"']+)["']\s*\)/g;
const PY_IMPORT = /^\s*from\s+([.\w]+)\s+import|^\s*import\s+([\w.]+)/gm;
const CPP_IMPORT = /^\s*#include\s+"([^"]+)"/gm;
let graphCache = null;
let manifestCheckedAt = 0;
let refreshPromise = null;

const MODULE_DESCRIPTIONS = {
  "project": "ULTRON product metadata, top-level instructions and repository entry documentation.",
  "ultron-apps/ultron-control-center": "Local Control Center dashboard, HTTP API and user-facing management interface.",
  "ultron-core/ultron-desktop": "User-session Desktop Companion, native Windows agent lifecycle, UI Automation, screen capture and input coordination.",
  "ultron-core/ultron-tools": "Agent capability registry, tool validation, dispatch and execution boundaries.",
  "ultron-core/ultron-memory": "Persistent ULTRON memory, SQLite search, audit records and storage adapters.",
  "ultron-core/ultron-orchestrator": "Assistant turns, agent role flow, task routing and specialist coordination.",
  "ultron-core/ultron-missions": "Persistent mission DAG, checkpoints, retries, recovery and postcondition verification.",
  "ultron-core/ultron-model-router": "Model provider selection, endpoint configuration and credential-safe routing.",
  "ultron-core/ultron-runtime": "Startup lifecycle, health snapshots, assistant gateway and runtime watchdog.",
  "ultron-core/ultron-system": "Typed Windows system inspection, allowlisted user-session actions and the ACL-protected Privileged OS Broker client.",
  "ultron-core/ultron-app-adapters": "Typed integrations and workflows for desktop applications.",
  "ultron-engines/ultron-windows-native": "Native Windows C++ engine for windows, UI Automation, input, metrics and display capture.",
  "ultron-engines/ultron-vision": "Local visual-perception workers and image-model adapters such as Mirage.",
  "ultron-engines/ultron-antigravity-engine": "Specialist council, safety policy, recovery, memory and skill-factory components.",
  "ultron-engines/ultron-local-llm": "Local model server discovery, configuration helpers and constrained-RAM profiles.",
  "ultron-engines/ultron-code-engine": "Engineering CLI bridge, inspection and staged code-change workflows.",
  "ultron-integrations/ultron-mcp": "Model Context Protocol integration configuration and adapters.",
  "ultron-integrations/ultron-messaging": "Optional messaging connectors; availability depends on owner setup and credentials.",
  "ultron-scripts": "Windows startup, shutdown, watchdog, backup, health and preflight scripts.",
  "ultron-skills": "Reusable procedural skill definitions for ULTRON agents.",
  "ultron-tests": "Automated regression, integration and native-engine tests.",
  "ultron-docs": "Human-readable product, operation, security and architecture documentation.",
  "ultron-config": "Non-secret model and application configuration templates."
};

function terms(value) {
  return [...new Set(String(value || "").toLowerCase().match(/[a-z][a-z0-9_-]{2,}/g) || [])].filter(x => !STOP.has(x));
}
function sha(value) {
  return createHash("sha256").update(value).digest("hex");
}
function safeRel(p) {
  return p.split(path.sep).join("/");
}
function groupFor(rel) {
  const parts = rel.split("/");
  if (parts.length === 1) return "project";
  if (parts[0] === "ultron-apps" && parts[1] === "ultron-control-center") return "ultron-apps/ultron-control-center";
  if (parts.length >= 2 && ["ultron-core","ultron-engines","ultron-integrations"].includes(parts[0])) return parts.slice(0, 2).join("/");
  return parts[0] || "project";
}
function languageFor(ext) {
  return ({".mjs":"JavaScript",".js":"JavaScript",".cjs":"JavaScript",".py":"Python",".cpp":"C++",".hpp":"C++",".h":"C/C++",".ps1":"PowerShell",".json":"JSON",".toml":"TOML",".yaml":"YAML",".yml":"YAML",".md":"Markdown",".txt":"Text"})[ext] || "Other";
}
function isSensitiveName(name) {
  return /(^\.env($|\.)|secret|credential|token|private|id_rsa|\.pem$|\.key$)/i.test(name);
}
async function walk(dir, relBase = "", out = []) {
  if (out.length >= MAX_FILES) return out;
  let entries = [];
  try { entries = await fs.readdir(dir, { withFileTypes: true }); } catch { return out; }
  for (const entry of entries) {
    if (out.length >= MAX_FILES) break;
    if (entry.isSymbolicLink()) continue;
    const rel = relBase ? relBase + "/" + entry.name : entry.name;
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name) && !entry.name.startsWith(".")) await walk(path.join(dir, entry.name), rel, out);
      continue;
    }
    if (!entry.isFile() || isSensitiveName(entry.name)) continue;
    const ext = path.extname(entry.name).toLowerCase();
    if (!ALLOWED_EXT.has(ext)) continue;
    const full = path.join(dir, entry.name);
    try {
      const st = await fs.stat(full);
      if (st.size <= MAX_FILE_BYTES) out.push({ full, rel: safeRel(rel), size: st.size, mtimeMs: st.mtimeMs, ext });
    } catch {}
  }
  return out;
}
async function discoverFiles() {
  const out = [];
  for (const root of ROOTS) await walk(path.join(APP_ROOT, root), root, out);
  for (const name of ROOT_FILES) {
    const full = path.join(APP_ROOT, name);
    try {
      const st = await fs.stat(full);
      if (st.isFile() && st.size <= MAX_FILE_BYTES) out.push({ full, rel: name, size: st.size, mtimeMs: st.mtimeMs, ext: path.extname(name).toLowerCase() });
    } catch {}
  }
  return out.sort((a,b) => a.rel.localeCompare(b.rel));
}
function resolveLocalImport(source, specifier, byAbsPath) {
  if (!specifier || (!specifier.startsWith(".") && !specifier.startsWith("/"))) return null;
  const base = path.resolve(path.dirname(source.full), specifier);
  const candidates = [base, base + ".mjs", base + ".js", base + ".cjs", base + ".py", base + ".cpp", base + ".hpp", base + ".h", path.join(base, "index.mjs"), path.join(base, "__init__.py")];
  for (const candidate of candidates) {
    const hit = byAbsPath.get(path.resolve(candidate));
    if (hit) return hit.rel;
  }
  return null;
}
function importSpecifiers(source, body) {
  const out = [];
  if ([".mjs",".js",".cjs"].includes(source.ext)) {
    for (const m of body.matchAll(JS_IMPORT)) out.push(m[1] || m[2] || m[3]);
  } else if (source.ext === ".py") {
    for (const m of body.matchAll(PY_IMPORT)) {
      const dotted = m[1] || m[2] || "";
      if (dotted.startsWith(".")) out.push(dotted.replaceAll(".", path.sep));
    }
  } else if ([".cpp",".hpp",".h"].includes(source.ext)) {
    for (const m of body.matchAll(CPP_IMPORT)) out.push(m[1]);
  }
  return [...new Set(out)];
}
function capabilityNames(toolSource) {
  if (!toolSource) return [];
  const found = [];
  const re = /function:\s*\{\s*name:\s*"([^"]+)"/g;
  for (const m of toolSource.matchAll(re)) found.push(m[1]);
  return [...new Set(found)].sort();
}
function xml(value) {
  return String(value).replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll(">","&gt;").replaceAll('"',"&quot;");
}
function makeSvg(groups, dependencies, generatedAt) {
  const cols = 4, cellW = 238, cellH = 112, left = 28, top = 150;
  const rows = Math.max(1, Math.ceil(groups.length / cols));
  const width = left * 2 + cols * cellW, height = top + rows * cellH + 40;
  const positions = new Map();
  groups.forEach((g,i) => positions.set(g.id, { x: left + (i % cols) * cellW + 8, y: top + Math.floor(i / cols) * cellH }));
  const mid = width / 2;
  const lines = [];
  for (const g of groups) {
    const p = positions.get(g.id);
    lines.push('<path d="M ' + mid + ' 100 L ' + (p.x + 98) + " " + p.y + '" stroke="#718096" stroke-opacity=".38" stroke-width="1.3" fill="none"/>');
  }
  for (const d of dependencies) {
    const a = positions.get(d.from), b = positions.get(d.to);
    if (!a || !b || d.from === d.to) continue;
    lines.push('<path d="M ' + (a.x + 190) + " " + (a.y + 48) + " Q " + mid + " " + ((a.y+b.y)/2) + " " + (b.x+12) + " " + (b.y+48) + '" stroke="#159A78" stroke-opacity=".55" stroke-width="1.8" fill="none"/>');
  }
  const cards = groups.map(g => {
    const p = positions.get(g.id);
    const color = g.id.startsWith("ultron-engines/") ? "#7659B5" : g.id.startsWith("ultron-apps/") ? "#2B79B9" : g.id.startsWith("ultron-core/") ? "#159A78" : "#8A6B35";
    return '<g><rect x="' + p.x + '" y="' + p.y + '" width="202" height="80" rx="11" fill="#182433" stroke="' + color + '" stroke-width="1.5"/><text x="' + (p.x+12) + '" y="' + (p.y+23) + '" fill="#F5F7FA" font-size="12" font-weight="700">' + xml(g.name) + '</text><text x="' + (p.x+12) + '" y="' + (p.y+43) + '" fill="#BAC7D5" font-size="10">' + g.fileCount + ' files · ' + xml(g.languages.slice(0,3).join(", ")) + '</text><text x="' + (p.x+12) + '" y="' + (p.y+62) + '" fill="#91A4B8" font-size="9">' + xml(g.entryPoints.slice(0,2).join(", ") || "Subsystem") + '</text></g>';
  }).join("");
  return '<svg xmlns="http://www.w3.org/2000/svg" width="' + width + '" height="' + height + '" viewBox="0 0 ' + width + ' ' + height + '"><rect width="100%" height="100%" fill="#0B1220"/><text x="28" y="38" fill="#F7FAFC" font-size="22" font-weight="700">ULTRON · SYSTEM BRAIN GRAPH</text><text x="28" y="62" fill="#9FB0C3" font-size="11">Auto-indexed source architecture · generated ' + xml(generatedAt) + '</text><rect x="' + (mid-108) + '" y="78" width="216" height="38" rx="18" fill="#1D3650" stroke="#6BA5D7"/><text x="' + mid + '" y="102" text-anchor="middle" fill="#F7FAFC" font-size="14" font-weight="700">ULTRON BRAIN</text>' + lines.join("") + cards + '<text x="28" y="' + (height-16) + '" fill="#8192A7" font-size="9">Root-to-subsystem and inferred cross-subsystem dependency connections. Validate source before execution.</text></svg>';
}
function makeNotesMarkdown(graph) {
  const lines = ["# ULTRON System Brain Notes", "", "Auto-generated structural notes. Source files remain the implementation truth.", "", "- Indexed files: " + graph.stats.fileCount, "- Subsystems: " + graph.stats.groupCount, "- Dependency edges: " + graph.stats.dependencyCount, "- Generated: " + graph.generatedAt, ""];
  for (const n of graph.notes) {
    lines.push("## " + n.title, "", n.summary, "", "- Path: " + n.path, "- Files: " + n.fileCount, "- Entry points: " + (n.entryPoints.join(", ") || "Not detected"), "- Languages: " + n.languages.join(", "), "- Related systems: " + (n.dependencies.join(", ") || "None detected"));
    if (n.capabilities.length) lines.push("- Capabilities: " + n.capabilities.slice(0,30).join(", "));
    lines.push("", "Key files:");
    for (const f of n.keyFiles.slice(0,12)) lines.push("- " + f);
    lines.push("");
  }
  lines.push("> This graph is an index, not permission to act. Refresh live OS state and inspect the referenced source before execution.");
  return lines.join("\n");
}
async function writeAtomic(file, content) {
  const { randomUUID } = await import("node:crypto");
  const { atomicRename } = await import("../ultron-memory/store.mjs");
  const tmp = `${file}.${process.pid}.${randomUUID()}.tmp`;
  try {
    await fs.writeFile(tmp, content, "utf8");
    await atomicRename(tmp, file);
  } catch (err) {
    await fs.rm(tmp, { force: true }).catch(() => {});
    throw err;
  }
}

function defaultOperationalState() {
  const components = [
    { id: "runtime:privileged-broker", name: "Privileged OS Broker", status: "unknown", subsystem: "ultron-core/ultron-system", dependencies: ["system:ultron-core/ultron-system", "system:ultron-engines/ultron-windows-native"] },
    { id: "runtime:action-audit-log", name: "Action Audit Log", status: "ready", subsystem: "ultron-core/ultron-memory", dependencies: ["system:ultron-core/ultron-memory"] },
    { id: "runtime:recovery-engine", name: "Recovery Engine", status: "ready", subsystem: "ultron-core/ultron-system", dependencies: ["runtime:privileged-broker", "runtime:action-audit-log"] },
    { id: "runtime:brain-graph-sync", name: "Brain Graph Operational Sync", status: "ready", subsystem: "ultron-core/ultron-knowledge", dependencies: ["system:ultron-core/ultron-knowledge", "runtime:action-audit-log"] }
  ];
  return {
    schemaVersion: 1,
    updatedAt: new Date(0).toISOString(),
    components,
    edges: [
      { from: "runtime:privileged-broker", to: "system:ultron-core/ultron-system", type: "operational_depends_on" },
      { from: "runtime:privileged-broker", to: "system:ultron-engines/ultron-windows-native", type: "operational_depends_on" },
      { from: "runtime:action-audit-log", to: "system:ultron-core/ultron-memory", type: "operational_depends_on" },
      { from: "runtime:recovery-engine", to: "runtime:privileged-broker", type: "operational_depends_on" },
      { from: "runtime:recovery-engine", to: "runtime:action-audit-log", type: "operational_depends_on" },
      { from: "runtime:brain-graph-sync", to: "system:ultron-core/ultron-knowledge", type: "operational_depends_on" },
      { from: "runtime:brain-graph-sync", to: "runtime:action-audit-log", type: "operational_depends_on" }
    ],
    recentOperations: []
  };
}

async function readOperationalState() {
  try {
    const saved = JSON.parse(await fs.readFile(GRAPH_RUNTIME_FILE, "utf8"));
    const base = defaultOperationalState();
    return {
      ...base,
      ...saved,
      components: Array.isArray(saved.components) ? saved.components : base.components,
      edges: Array.isArray(saved.edges) ? saved.edges : base.edges,
      recentOperations: Array.isArray(saved.recentOperations) ? saved.recentOperations.slice(0, 100) : []
    };
  } catch {
    return defaultOperationalState();
  }
}

let operationalWriteQueue = Promise.resolve();

export function updateSystemGraphOperationalState(opts = {}) {
  const run = () => _updateSystemGraphOperationalStateImpl(opts);
  const next = operationalWriteQueue.then(run, run);
  operationalWriteQueue = next.catch(() => {});
  return next;
}

async function _updateSystemGraphOperationalStateImpl({ componentUpdates = [], operation = null } = {}) {
  const state = await readOperationalState();
  const byId = new Map(state.components.map(item => [item.id, item]));
  let changed = false;
  for (const update of componentUpdates) {
    if (!update?.id || typeof update.id !== "string") continue;
    const current = byId.get(update.id);
    const merged = { ...(current || { id: update.id, name: update.name || update.id, status: "unknown", dependencies: [] }), ...update };
    const { updatedAt: _prevTs, ...prevRest } = current || {};
    const { updatedAt: _nextTs, ...nextRest } = merged;
    if (!current || JSON.stringify(prevRest) !== JSON.stringify(nextRest)) {
      changed = true;
      byId.set(update.id, { ...merged, updatedAt: new Date().toISOString() });
    }
  }
  state.components = [...byId.values()];
  const edgeKeys = new Set(state.edges.map(edge => edge.from + "->" + edge.to + ":" + edge.type));
  for (const component of state.components) {
    for (const dependency of component.dependencies || []) {
      const key = component.id + "->" + dependency + ":operational_depends_on";
      if (edgeKeys.has(key)) continue;
      state.edges.push({ from: component.id, to: dependency, type: "operational_depends_on" });
      edgeKeys.add(key);
      changed = true;
    }
  }
  if (operation && typeof operation === "object") {
    state.recentOperations.unshift({
      operationId: String(operation.operationId || ""),
      traceId: String(operation.traceId || "").slice(0, 128),
      missionId: operation.missionId ? String(operation.missionId).slice(0, 128) : null,
      toolName: String(operation.toolName || operation.action || "").slice(0, 120),
      action: String(operation.action || "").slice(0, 120),
      status: String(operation.status || "unknown").slice(0, 32),
      idempotency: String(operation.idempotency || "unknown").slice(0, 32),
      verification: operation.verification || null,
      recovery: operation.recovery || null,
      startedAt: operation.startedAt || null,
      finishedAt: operation.finishedAt || null,
      durationMs: operation.durationMs == null ? null : (Number.isFinite(Number(operation.durationMs)) ? Number(operation.durationMs) : null),
      errorCode: /^[A-Za-z0-9_.-]{1,48}$/.test(String(operation.errorCode || "")) ? String(operation.errorCode) : "",
      at: operation.at || new Date().toISOString()
    });
    state.recentOperations = state.recentOperations.slice(0, 100);
    changed = true;
  }
  if (changed) {
    state.updatedAt = new Date().toISOString();
    await fs.mkdir(GRAPH_DIR, { recursive: true });
    await writeAtomic(GRAPH_RUNTIME_FILE, JSON.stringify(state, null, 2));
  }
  if (graphCache) {
    graphCache.operationalState = state;
  }
  return state;
}

async function loadGraph() {
  if (graphCache) return graphCache;
  try {
    graphCache = JSON.parse(await fs.readFile(GRAPH_FILE, "utf8"));
    graphCache.operationalState = await readOperationalState();
    return graphCache;
  } catch { return null; }
}

export async function refreshSystemGraphIfChanged({ force = false } = {}) {
  if (refreshPromise) return refreshPromise;
  refreshPromise = (async () => {
    const files = await discoverFiles();
    const manifest = files.map(f => f.rel + "|" + f.size + "|" + Math.round(f.mtimeMs)).join("\n");
    const manifestHash = sha(manifest);
    const existing = await loadGraph();
    if (!force && existing?.manifestHash === manifestHash) {
      graphCache = existing;
      graphCache.operationalState = await readOperationalState();
      manifestCheckedAt = Date.now();
      return { refreshed: false, graph: existing };
    }
    const bodies = new Map();
    for (const f of files) bodies.set(f.rel, await fs.readFile(f.full, "utf8").catch(() => ""));
    const byAbs = new Map(files.map(f => [path.resolve(f.full), f]));
    const groupMap = new Map();
    const fileNodes = [];
    const edges = [];
    const crossDeps = new Map();
    for (const f of files) {
      const body = bodies.get(f.rel) || "";
      const group = groupFor(f.rel);
      if (!groupMap.has(group)) groupMap.set(group, { id: "system:" + group, path: group, name: group, files: [], languages: new Set(), entryPoints: [], capabilities: new Set(), dependencies: new Set(), tags: new Set() });
      const g = groupMap.get(group);
      g.files.push(f.rel); g.languages.add(languageFor(f.ext));
      const base = path.basename(f.rel).toLowerCase();
      const isEntry = ["server.mjs","main.cpp","cli.py","start-ultron.ps1","index.mjs","index.js"].includes(base);
      if (isEntry) g.entryPoints.push(f.rel);
      for (const t of terms(f.rel)) g.tags.add(t);
      fileNodes.push({ id: "file:" + f.rel, type: "file", path: f.rel, name: path.basename(f.rel), group, language: languageFor(f.ext), size: f.size, modifiedAt: new Date(f.mtimeMs).toISOString(), entryPoint: isEntry, tags: terms(f.rel) });
      edges.push({ from: "system:" + group, to: "file:" + f.rel, type: "contains" });
      for (const spec of importSpecifiers(f, body)) {
        const target = resolveLocalImport(f, spec, byAbs);
        if (!target || target === f.rel) continue;
        edges.push({ from: "file:" + f.rel, to: "file:" + target, type: "imports" });
        const targetGroup = groupFor(target);
        if (targetGroup !== group) {
          g.dependencies.add(targetGroup);
          const key = group + "->" + targetGroup;
          crossDeps.set(key, { from: "system:" + group, to: "system:" + targetGroup, type: "depends_on" });
        }
      }
    }
    const capabilities = capabilityNames(bodies.get("ultron-core/ultron-tools/tools.mjs") || "");
    const toolOwner = groupMap.get("ultron-core/ultron-tools");
    if (toolOwner) capabilities.forEach(x => toolOwner.capabilities.add(x));
    const groups = [...groupMap.values()].sort((a,b) => a.path.localeCompare(b.path)).map(g => ({
      id:g.id,type:"subsystem",path:g.path,name:g.name,fileCount:g.files.length,
      files:g.files.sort(),languages:[...g.languages].sort(),entryPoints:[...new Set(g.entryPoints)].sort(),
      capabilities:[...g.capabilities].sort(),dependencies:[...g.dependencies].sort(),tags:[...g.tags].sort(),
      summary:MODULE_DESCRIPTIONS[g.path] || ("Project subsystem containing " + g.files.length + " indexed files.")
    }));
    for (const g of groups) {
      for (const dep of g.dependencies) edges.push({ from:g.id,to:"system:"+dep,type:"depends_on" });
    }
    const notes = groups.map(g => ({
      id:"note:" + g.path,title:g.path,path:g.path,summary:g.summary,fileCount:g.fileCount,
      languages:g.languages,entryPoints:g.entryPoints,capabilities:g.capabilities,
      dependencies:g.dependencies,keyFiles:g.entryPoints.length ? g.entryPoints : g.files.slice(0,8),
      tags:[...new Set([...g.tags,...terms(g.summary),...g.capabilities.flatMap(terms)])],
      confidence:"structural_index"
    }));
    const generatedAt = new Date().toISOString();
    const dependencyEdges = [...crossDeps.values()];
    const graph = {
      schemaVersion:1,product:"ULTRON",generatedAt,manifestHash,
      scope:{roots:ROOTS,excluded:[...SKIP_DIRS,"secret-like filenames"],maxFileBytes:MAX_FILE_BYTES},
      stats:{fileCount:files.length,groupCount:groups.length,dependencyCount:edges.filter(e=>e.type==="depends_on").length,importCount:edges.filter(e=>e.type==="imports").length,capabilityCount:capabilities.length},
      nodes:[{id:"ultron",type:"brain",name:"ULTRON BRAIN"},...groups,...fileNodes],
      edges:[...groups.map(g=>({from:"ultron",to:g.id,type:"contains_root"})),...edges],
      notes,
      graphDependencies:dependencyEdges,
      operationalState: await readOperationalState()
    };
    await fs.mkdir(GRAPH_DIR,{recursive:true});
    await writeAtomic(GRAPH_FILE,JSON.stringify(graph,null,2));
    await writeAtomic(SVG_FILE,makeSvg(groups,dependencyEdges,generatedAt));
    await writeAtomic(NOTES_FILE,makeNotesMarkdown(graph));
    graphCache=graph; manifestCheckedAt=Date.now();
    return {refreshed:true,graph};
  })();
  try { return await refreshPromise; } finally { refreshPromise = null; }
}

async function currentGraph() {
  if (!graphCache) await loadGraph();
  if (!graphCache) {
    const r = await refreshSystemGraphIfChanged();
    return r.graph;
  }
  if (Date.now() - manifestCheckedAt > 60_000) {
    const r = await refreshSystemGraphIfChanged();
    return r.graph;
  }
  return graphCache;
}
export async function searchSystemGraph(query,{limit=5}={}) {
  const graph = await currentGraph();
  const q = terms(query);
  if (!q.length) return [];
  const ranked = graph.notes.map(n => {
    const tags = new Set(n.tags || []);
    const pathTerms = new Set(terms(n.path));
    const titleTerms = new Set(terms(n.title));
    let score = 0;
    for (const t of q) score += (titleTerms.has(t)?8:0) + (pathTerms.has(t)?5:0) + (tags.has(t)?2:0);
    return { note:n, score };
  }).filter(x=>x.score>0).sort((a,b)=>b.score-a.score || a.note.path.localeCompare(b.note.path));
  const max = Math.max(1,Math.min(Number(limit)||5,12));
  return ranked.slice(0,max).map(({note,score})=>({
    id:note.id,title:note.title,summary:note.summary,score,
    files:note.keyFiles.slice(0,8),entryPoints:note.entryPoints,
    dependencies:note.dependencies,capabilities:note.capabilities.slice(0,16),
    confidence:note.confidence
  }));
}
export async function getSystemGraphStatus() {
  const graph = await currentGraph();
  return {
    ok:true,storage:GRAPH_DIR,graphFile:GRAPH_FILE,svgFile:SVG_FILE,notesFile:NOTES_FILE,
    generatedAt:graph.generatedAt,stats:graph.stats,
    dependencyGroups:graph.graphDependencies.length,
    operationalState: graph.operationalState || await readOperationalState(),
    staleCheckIntervalMs:60_000
  };
}
export async function readSystemGraphSvg() {
  await currentGraph();
  return fs.readFile(SVG_FILE,"utf8");
}

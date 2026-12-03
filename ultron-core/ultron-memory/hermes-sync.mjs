import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { createHash, randomUUID } from "node:crypto";
import { readJson, updateJson, logEvent } from "./store.mjs";
import { bootstrapMemoryDbFromJson, getMemoryDb, listMemories, syncMemoryJsonSnapshot } from "./memory-db.mjs";
import { writeMemory } from "./memory-gateway.mjs";

export const HERMES_ROOT = process.env.ULTRON_HERMES_ROOT ||
  path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local"), "hermes");

const ULTRON_SYNC_MEMORY_FILE = "ULTRON_SYNC.md";
const ULTRON_CUSTOM_SKILLS_DIR = "ultron-custom";
const ULTRON_EXPORT_MANIFEST = ".ultron-exported-skills.json";
const MAX_EXPORTED_MEMORIES = 200;

function slugify(name) {
  return String(name || "skill")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60) || "skill";
}

function parseSkillMarkdown(raw, fallbackName) {
  const text = String(raw || "").replace(/\r\n/g, "\n");
  let name = fallbackName;
  let description = "";
  let body = text.trim();
  const fm = text.match(/^---\n([\s\S]*?)\n---\n?([\s\S]*)$/);
  if (fm) {
    const header = fm[1];
    body = fm[2].trim();
    const nameMatch = header.match(/^name:\s*(.+)$/m);
    const descMatch = header.match(/^description:\s*(.+)$/m);
    if (nameMatch) name = nameMatch[1].trim().replace(/^["']|["']$/g, "");
    if (descMatch) description = descMatch[1].trim().replace(/^["']|["']$/g, "");
  }
  if (!description) {
    const firstLine = body.split("\n").map(l => l.replace(/^#+\s*/, "").trim()).find(Boolean) || "";
    description = firstLine.slice(0, 240) || `Synced Hermes skill (${fallbackName})`;
  }
  return { name: name.slice(0, 80), description: description.slice(0, 500), instructions: body.slice(0, 6000) };
}

export async function syncHermesMemory() {
  await bootstrapMemoryDbFromJson().catch(() => {});
  if (!fs.existsSync(HERMES_ROOT)) {
    return { available: false, imported: 0, exported: 0 };
  }
  const memoriesDir = path.join(HERMES_ROOT, "memories");
  await fsp.mkdir(memoriesDir, { recursive: true });

  // 1. Import Hermes memory files (.md / .txt) into ULTRON memory.json (deduplicated)
  let imported = 0;
  const entries = await fsp.readdir(memoriesDir, { withFileTypes: true }).catch(() => []);
  const incoming = [];
  for (const ent of entries) {
    if (!ent.isFile() || ent.name === ULTRON_SYNC_MEMORY_FILE) continue;
    const ext = path.extname(ent.name).toLowerCase();
    if (![".md", ".txt"].includes(ext)) continue;
    const full = path.join(memoriesDir, ent.name);
    const content = (await fsp.readFile(full, "utf8").catch(() => "")).trim();
    if (!content) continue;
    const chunks = content
      .split(/\n{2,}/)
      .map(c => c.trim())
      .filter(c => c.length >= 6);
    for (const chunk of chunks.slice(0, 50)) {
      const ref = createHash("sha256").update(ent.name + "::" + chunk).digest("hex").slice(0, 24);
      incoming.push({ ref, file: ent.name, text: chunk.slice(0, 3000) });
    }
  }

  const db = getMemoryDb();
  const existingKeys = new Set(
    db.prepare("SELECT external_key FROM memories WHERE external_key IS NOT NULL").all().map(r => r.external_key)
  );
  for (const item of incoming) {
    const extKey = `hermes:${item.ref}`;
    if (existingKeys.has(extKey)) continue;
    await writeMemory({
      text: item.text,
      category: item.file.toLowerCase().includes("user") ? "personal" : "semantic",
      tier: item.file.toLowerCase().includes("user") ? "personal" : "semantic",
      source: "hermes:" + item.file,
      tags: ["hermes", item.file],
      externalKey: extKey,
      syncJson: false,
      metadata: { confidence: 0.5, verificationState: "observed", sourceRef: "hermes:" + item.file }
    });
    existingKeys.add(extKey);
    imported++;
  }
  await syncMemoryJsonSnapshot();
  const allMemories = listMemories({ limit: 500 });

  const exportedMemories = allMemories.slice(0, MAX_EXPORTED_MEMORIES);

  // 2. Export ULTRON memories to Hermes memories/ULTRON_SYNC.md
  const exportLines = [
    "# ULTRON Shared Memory Snapshot",
    `_Auto-synced from ULTRON Control Center (${new Date().toISOString()})_`,
    ""
  ];
  for (const m of exportedMemories) {
    exportLines.push(`- [${m.category || "project"}] ${m.text.replace(/\r?\n/g, " ")}`);
  }
  const targetFile = path.join(memoriesDir, ULTRON_SYNC_MEMORY_FILE);
  const tmp = `${targetFile}.${process.pid}.${randomUUID()}.tmp`;
  await fsp.writeFile(tmp, exportLines.join("\n") + "\n", "utf8");
  await fsp.rename(tmp, targetFile);

  return {
    available: true,
    imported,
    exported: exportedMemories.length,
    availableTotal: allMemories.length,
    targetFile
  };
}

export async function syncHermesSkills() {
  if (!fs.existsSync(HERMES_ROOT)) {
    return { available: false, imported: 0, updated: 0, exported: 0 };
  }
  const skillsDir = path.join(HERMES_ROOT, "skills");
  await fsp.mkdir(skillsDir, { recursive: true });

  // 1. Discover Hermes SKILL.md files (excluding ultron-custom)
  const found = [];
  async function walk(dir, depth = 0) {
    if (depth > 3) return;
    const entries = await fsp.readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const ent of entries) {
      if (ent.name === ULTRON_CUSTOM_SKILLS_DIR || ent.name.startsWith(".")) continue;
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        await walk(full, depth + 1);
      } else if (ent.isFile() && ent.name === "SKILL.md") {
        const rel = path.relative(skillsDir, full).replace(/\\/g, "/");
        const parts = rel.split("/");
        const folderName = parts.length >= 2 ? parts[parts.length - 2] : "hermes-skill";
        const raw = await fsp.readFile(full, "utf8").catch(() => "");
        if (!raw.trim()) continue;
        const parsed = parseSkillMarkdown(raw, folderName);
        const category = parts.length >= 3 ? parts[0] : "hermes";
        found.push({ rel, category: category.slice(0, 30), ...parsed });
      }
    }
  }
  await walk(skillsDir);

  let imported = 0;
  let updated = 0;
  let customSkills = [];
  await updateJson("skills.json", { items: [] }, db => {
    const byPath = new Map(db.items.filter(s => s.hermesPath).map(s => [s.hermesPath, s]));
    for (const s of found) {
      const existing = byPath.get(s.rel);
      if (existing) {
        if (existing.description !== s.description || existing.instructions !== s.instructions || existing.name !== s.name) {
          existing.name = s.name;
          existing.description = s.description;
          existing.instructions = s.instructions;
          updated++;
        }
      } else {
        const isUltronBridge = s.rel.startsWith("ultron-");
        db.items.push({
          id: "hermes-" + createHash("sha256").update(s.rel).digest("hex").slice(0, 12),
          name: s.name,
          description: s.description,
          instructions: s.instructions,
          category: s.category,
          enabled: isUltronBridge,
          source: "hermes",
          hermesPath: s.rel,
          createdAt: new Date().toISOString()
        });
        imported++;
      }
    }
    customSkills = db.items.filter(s => s.source !== "hermes" && s.enabled !== false && s.instructions);
    return db;
  });

  // 2. Export ULTRON custom skills with instructions into Hermes ultron-custom/<slug>/SKILL.md
  //    and reconcile only previously ULTRON-owned exported folders via manifest.
  let exported = 0;
  let pruned = 0;
  const exportBase = path.join(skillsDir, ULTRON_CUSTOM_SKILLS_DIR);
  const manifestPath = path.join(exportBase, ULTRON_EXPORT_MANIFEST);
  const nextSlugs = new Set(customSkills.map(s => slugify(s.name)));

  if (fs.existsSync(exportBase) || customSkills.length) {
    await fsp.mkdir(exportBase, { recursive: true });
    let prevSlugs = [];
    try {
      const prevRaw = JSON.parse(await fsp.readFile(manifestPath, "utf8"));
      if (Array.isArray(prevRaw?.slugs)) {
        prevSlugs = prevRaw.slugs.map(x => String(x || "").trim()).filter(x => /^[a-z0-9-]+$/.test(x));
      }
    } catch {}

    for (const oldSlug of prevSlugs) {
      if (nextSlugs.has(oldSlug)) continue;
      const staleDir = path.join(exportBase, oldSlug);
      const st = await fsp.lstat(staleDir).catch(() => null);
      if (st && st.isDirectory() && !st.isSymbolicLink()) {
        await fsp.rm(staleDir, { recursive: true, force: true }).catch(() => {});
        pruned++;
      }
    }

    for (const s of customSkills) {
      const slug = slugify(s.name);
      const dir = path.join(exportBase, slug);
      await fsp.mkdir(dir, { recursive: true });
      const md = [
        "---",
        `name: ${s.name}`,
        `description: ${s.description.replace(/\r?\n/g, " ")}`,
        "---",
        "",
        s.instructions
      ].join("\n") + "\n";
      await fsp.writeFile(path.join(dir, "SKILL.md"), md, "utf8");
      exported++;
    }

    const tmpManifest = `${manifestPath}.${process.pid}.${randomUUID()}.tmp`;
    await fsp.writeFile(tmpManifest, JSON.stringify({ slugs: [...nextSlugs], updatedAt: new Date().toISOString() }, null, 2), "utf8");
    await fsp.rename(tmpManifest, manifestPath);
  }

  return { available: true, imported, updated, exported, pruned, totalHermesSkills: found.length };
}

export async function syncWithHermes() {
  const [memory, skills] = await Promise.all([syncHermesMemory(), syncHermesSkills()]);
  if (memory.available || skills.available) {
    await logEvent("sync", "Synced ULTRON memory and skills with Hermes", {
      memoryImported: memory.imported,
      memoryExported: memory.exported,
      skillsImported: skills.imported,
      skillsExported: skills.exported
    });
  }
  return { ok: true, hermesRoot: HERMES_ROOT, memory, skills };
}

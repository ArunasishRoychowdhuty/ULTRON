from pathlib import Path

ROOT = Path("/home/arun/ultron")

def replace_once(rel, old, new):
    p = ROOT / rel
    s = p.read_text()
    n = s.count(old)
    if n != 1:
        raise RuntimeError(f"{rel}: expected one match, found {n}")
    p.write_text(s.replace(old, new))
    print(f"EDIT {rel}")

(ROOT / "Ultrons.Execution/system/directory-walker.mjs").write_text(
'''import fs from "node:fs/promises";
import path from "node:path";

/**
 * Shared depth-first directory walker. The caller retains ownership of path
 * safety policy and file-specific inspection; this helper only enumerates
 * non-symlink directory entries with bounded traversal.
 */
export async function walkDirectoryEntries(root, {
  relativeTo = root,
  maxDepth = 8,
  maxEntries = Number.POSITIVE_INFINITY,
  includeDirectories = false,
  includeFiles = true,
  skipDirectoryNames = new Set(),
  fileFilter = () => true,
  readErrors = "throw"
} = {}) {
  const entriesOut = [];
  const skipped = skipDirectoryNames instanceof Set ? skipDirectoryNames : new Set(skipDirectoryNames);
  const visit = async (directory, depth) => {
    if (depth > maxDepth || entriesOut.length >= maxEntries) return;
    let children;
    try {
      children = await fs.readdir(directory, { withFileTypes: true });
    } catch (error) {
      if (readErrors === "ignore") return;
      throw error;
    }
    for (const entry of children) {
      if (entriesOut.length >= maxEntries) return;
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        if (skipped.has(entry.name)) continue;
        const fullPath = path.join(directory, entry.name);
        if (includeDirectories) {
          entriesOut.push({
            name: entry.name,
            fullPath,
            relativePath: path.relative(relativeTo, fullPath),
            depth,
            dirent: entry
          });
        }
        await visit(fullPath, depth + 1);
      } else if (includeFiles && entry.isFile() && fileFilter(entry, directory)) {
        const fullPath = path.join(directory, entry.name);
        entriesOut.push({
          name: entry.name,
          fullPath,
          relativePath: path.relative(relativeTo, fullPath),
          depth,
          dirent: entry
        });
      }
    }
  };
  await visit(root, 0);
  return entriesOut;
}
''')

replace_once(
    "Ultrons.Execution/tools/tools.mjs",
    'import path from "node:path";',
    'import path from "node:path";\nimport { walkDirectoryEntries } from "../system/directory-walker.mjs";'
)
old_tools = '''    async function walk(dir,depth=0){
      if(depth>3||rows.length>200)return;
      for(const ent of await fs.readdir(dir,{withFileTypes:true})){
        if(["node_modules",".git",".venv"].includes(ent.name)||ent.isSymbolicLink())continue;
        const full=path.join(dir,ent.name),rel=path.relative(root,full);rows.push({path:rel,type:ent.isDirectory()?"directory":"file"});
        if(ent.isDirectory())await walk(full,depth+1);
      }
    }
    await walk(root);return rows;'''
new_tools = '''    const entries = await walkDirectoryEntries(root, {
      maxDepth: 3,
      maxEntries: 201,
      includeDirectories: true,
      skipDirectoryNames: ["node_modules", ".git", ".venv"]
    });
    return entries.map(entry => ({
      path: entry.relativePath,
      type: entry.dirent.isDirectory() ? "directory" : "file"
    }));'''
replace_once("Ultrons.Execution/tools/tools.mjs", old_tools, new_tools)

replace_once(
    "Ultrons.Execution/engines/code-engine/bridge.mjs",
    'import path from "node:path";',
    'import path from "node:path";\nimport { walkDirectoryEntries } from "../../system/directory-walker.mjs";'
)
bridge = ROOT / "Ultrons.Execution/engines/code-engine/bridge.mjs"
bsrc = bridge.read_text()
bstart = bsrc.index("async function collectTextFiles(root, { selfOnly = false } = {}) {")
bend = bsrc.index("\n\nasync function rejectSelfSymlinks", bstart)
bnew = '''async function collectTextFiles(root, { selfOnly = false } = {}) {
  const files = new Map();
  const scanRoots = selfOnly
    ? SELF_EDITABLE_DIRS.map(rel => path.join(root, rel))
    : [root];

  for (const scanRoot of scanRoots) {
    if (!fs.existsSync(scanRoot) || !fs.statSync(scanRoot).isDirectory()) continue;
    const entries = await walkDirectoryEntries(scanRoot, {
      relativeTo: root,
      maxDepth: 8,
      skipDirectoryNames: SKIP_DIRS,
      fileFilter: entry => ALLOWED_EXTENSIONS.has(path.extname(entry.name).toLowerCase())
    });
    for (const entry of entries) {
      const rel = entry.relativePath.replace(/\\\\\\\\/g, "/");
      const stat = await fsp.stat(entry.fullPath);
      if (stat.size > MAX_PROPOSED_FILE_SIZE) continue;
      if (selfOnly && !SELF_EDITABLE_DIRS.some(base => rel === base || rel.startsWith(base + "/"))) continue;
      if (selfOnly && /(^|\\\\/)(?:\\\\.env[^/]*|secrets?|credentials?)(?:\\\\/|$)/i.test(rel)) continue;
      const content = await fsp.readFile(entry.fullPath, "utf8");
      files.set(rel, content);
    }
  }
  return files;
}'''
bridge.write_text(bsrc[:bstart] + bnew + bsrc[bend:])
print("EDIT bridge.mjs: collectTextFiles uses shared walker")

replace_once(
    "Ultrons.Execution/tools/friday-engineering.mjs",
    'import path from "node:path";',
    'import path from "node:path";\nimport { walkDirectoryEntries } from "../system/directory-walker.mjs";'
)
friday = ROOT / "Ultrons.Execution/tools/friday-engineering.mjs"
fsrc = friday.read_text()
fstart = fsrc.index("  const sourceFiles = [];\n  async function walk(dir, depth = 0) {", fsrc.index("export async function analyzeCodeAndDeps"))
fend = fsrc.index("\n\n  const missingImports = [];", fstart)
fnew = '''  const sourceFiles = (await walkDirectoryEntries(root, {
    maxDepth: 4,
    maxEntries: cap,
    skipDirectoryNames: new Set(["node_modules", ".git", ".venv"]),
    readErrors: "ignore",
    fileFilter: entry => /\\\\.(mjs|js|cjs|ts|tsx|py)$/i.test(entry.name)
  })).map(entry => ({ rel: entry.relativePath, full: entry.fullPath }));'''
friday.write_text(fsrc[:fstart] + fnew + fsrc[fend:])
print("EDIT friday-engineering.mjs: analyzeCodeAndDeps uses shared walker")
print("DONE")

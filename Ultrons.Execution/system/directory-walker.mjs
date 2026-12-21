import fs from "node:fs/promises";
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

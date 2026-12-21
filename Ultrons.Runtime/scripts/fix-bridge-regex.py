from pathlib import Path
p = Path("/home/arun/ultron/Ultrons.Execution/engines/code-engine/bridge.mjs")
lines = p.read_text().splitlines()
fixed_rel = r'      const rel = entry.relativePath.replace(/\\/g, "/");'
fixed_secret = r'      if (selfOnly && /(^|\/)(?:\.env[^/]*|secrets?|credentials?)(?:\/|$)/i.test(rel)) continue;'
count_rel = count_secret = 0
for i, line in enumerate(lines):
    if line.strip().startswith("const rel = entry.relativePath.replace("):
        lines[i] = fixed_rel
        count_rel += 1
    elif "if (selfOnly && /" in line and "credentials?" in line:
        lines[i] = fixed_secret
        count_secret += 1
if count_rel != 1 or count_secret != 1:
    raise RuntimeError("Expected one rel/secret regex line, got " + str((count_rel, count_secret)))
p.write_text("\n".join(lines) + "\n")
print("Fixed two over-escaped path regexes.")

from pathlib import Path
p = Path("/home/arun/ultron/Ultrons.Security/policy/policy-engine.mjs")
s = p.read_text()
old = "File deletion commands (rm/unlink/rmdir/shred/find -delete/git clean --force) are blocked by ULTRON safety policy."
new = "File deletion commands (rm/unlink/rmdir/shred/find -delete/git clean --force) are blocked by ULTRON destructive-file safety guard."
if s.count(old) != 1:
    raise RuntimeError("destructive deletion message not unique")
p.write_text(s.replace(old, new))
print("Updated deletion error message for consistent safety-guard reporting.")

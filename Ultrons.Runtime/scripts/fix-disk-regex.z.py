from pathlib import Path
p=Path("/home/arun/ultron/Ultrons.Security/policy/policy-engine.mjs")
s=p.read_text()
lines=s.splitlines()
prefix='  { category: "disk_raw_write",'
matches=[i for i,line in enumerate(lines) if line.startswith(prefix)]
if len(matches)!=1: raise RuntimeError("disk raw write regex line match count "+str(len(matches)))
lines[matches[0]]=r'  { category: "disk_raw_write", re: /(?:\\bdd\\b[^;&|\\n]*\\bof\\s*=\\s*\\/dev\\/(?:sd[a-z0-9]*|nvme[0-9a-z]*|vd[a-z0-9]*|hd[a-z0-9]*|loop[0-9]*|mmcblk[0-9a-z]*|dm-[0-9]+|md[0-9]+)|(?:>|\\btee\\s+(?:-a\\s+)?|\\bcat\\s+[^;&|\\n]*>)\\s*\\/dev\\/(?:sd[a-z0-9]*|nvme[0-9a-z]*|vd[a-z0-9]*|hd[a-z0-9]*|loop[0-9]*|mmcblk[0-9a-z]*|dm-[0-9]+|md[0-9]+))/i },'
p.write_text("\\n".join(lines)+"\\n")
print("fixed raw disk regex")

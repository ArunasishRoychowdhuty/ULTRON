---
trigger: always_on
description: Require brief Why/How/Past-Lesson logging in edit.md for every codebase modification.
---

## ULTRON Edit Log (`edit.md`)

Rules:
- Before editing Rust N-API/FFI boundaries, Python Tier-1 IPC, PTY processes, or agent/memory routing schemas, skim `edit.md` at the repo root so solved bugs are not reintroduced.
- Whenever you modify codebase files in `/home/arun/ultron`, append a brief, accurate entry to `edit.md` covering **Files**, **Why**, **How**, and **Past Bug / Lesson Prevented** (only citing directly observed paths, symbols, and behavior).
- Keep entries concise (2–4 short bullets) so `edit.md` stays quick to scan without context bloat.

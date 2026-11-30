# Engineering Engine

This module adapts a specialist coding/research CLI to ULTRON through a local stdio MCP server.

## Exposed tools

- `engineering_status` — returns the installed CLI version.
- `engineering_inspect` — validates a workspace under `workspaces/projects`, copies it to a unique `workspaces/scratch/inspect-*` directory, runs read-only inspection and removes the copy.

## Safety properties

- Relative workspace paths only; no traversal or absolute paths.
- Symlinks in inspected projects are rejected.
- One task at a time on this PC.
- Timeouts terminate the child process tree.
- The child process gets a restricted environment allowlist.
- Original source workspace is not used as the process working directory.
- No edit/write/delete/shell tool is exposed.

This is a process-level guard, not an OS sandbox. The external CLI has the current Windows user's permissions. Use a VM or separate Windows account for untrusted code.

## External executable

The vendor-managed executable remains in its original user-profile installation path. See `docs/THIRD_PARTY_RUNTIMES.md`; do not rename it. ULTRON's internal interface and folder names stay product-owned.

# ULTRON Engineering Engine

This module adapts a specialist coding/research CLI to ULTRON through a local stdio MCP server.

## Exposed tools

- `engineering_status` — reports whether the ULTRON Engineering Engine runtime is installed and its version.
- `engineering_inspect` — validates a workspace, inspects a disposable copy and removes the copy.
- `engineering_propose_changes` — edits a disposable copy, verifies it, then applies changed files to the workspace with rollback backups and audit records.
- `self_improvement_propose` — proposes changes to ULTRON source from a disposable sandbox copy, requires internal review and trusted checks, then auto-applies them with rollback backups. Model-generated calls cannot initiate external ChatGPT handoff; the review packet can be opened for manual external review.

## Reliability properties

- Relative workspace paths only; no traversal or absolute paths.
- Symlinks in inspected projects are rejected.
- One task at a time on this PC.
- Timeouts terminate the child process tree.
- The child process receives a curated environment.
- Original source workspace is never used as the proposal process working directory.
- Self-improvement source scope covers ULTRON source directories and leaves user data outside the source tree unchanged.
- Production changes are applied automatically in v3 permanent Autonomous Mode and preserve a backup for rollback.

This is a process-level guard, not an OS sandbox. The external CLI has the current Windows user's permissions. Use a VM or separate Windows account for untrusted code.

## External executable

The vendor-managed executable remains in its original user-profile installation path. See `Ultrons.Architecture/docs/third-party-runtimes.md`; do not rename it. ULTRON's internal interface and folder names stay product-owned.

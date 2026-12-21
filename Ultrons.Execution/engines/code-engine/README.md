# ULTRON Engineering Engine

This module adapts a specialist coding/research CLI to ULTRON through a local stdio MCP server.

## Exposed tools

- `engineering_status` — reports whether the ULTRON Engineering Engine runtime is installed and its version.
- `engineering_inspect` — validates a workspace, inspects a disposable copy and removes the copy.
- `engineering_propose_changes` — edits a disposable copy, verifies it, then stages changed files for owner approval.
- `self_improvement_propose` — proposes changes to ULTRON source from a restricted disposable copy, requires internal review and trusted checks, and stages diffs for owner approval. Model-generated calls cannot initiate external ChatGPT handoff; the owner may manually submit a sanitized packet.

## Safety properties

- Relative workspace paths only; no traversal or absolute paths.
- Symlinks in inspected projects are rejected.
- One task at a time on this PC.
- Timeouts terminate the child process tree.
- The child process gets a restricted environment allowlist.
- Original source workspace is never used as the proposal process working directory.
- Self-improvement source scope excludes user data, credentials, provider settings and runtime storage.
- Production changes require owner approval and preserve a backup for rollback.
- No unrestricted shell, deployment or direct production write path is exposed.

This is a process-level guard, not an OS sandbox. The external CLI has the current Windows user's permissions. Use a VM or separate Windows account for untrusted code.

## External executable

The vendor-managed executable remains in its original user-profile installation path. See `Ultrons.Architecture/docs/third-party-runtimes.md`; do not rename it. ULTRON's internal interface and folder names stay product-owned.

# ULTRON Security Model

## Local dashboard
- The Control Center binds to `127.0.0.1` only.
- Do not expose port 8765 to the LAN or internet without authentication, CSRF protection, rate limiting and a reviewed threat model.
- API keys are stored outside the repository and protected with Windows DPAPI for the current Windows user.
- The model receives prompts and context according to the Local/Cloud provider configuration. Do not submit secrets to a model.

## Project workspaces
- Workspace paths are relative and constrained to `ultron-workspaces/projects`.
- Symlink paths are rejected by project tools.
- Project changes from the dashboard are staged, shown in the UI and require explicit owner approval.
- Approval verifies the file's original hash before applying the proposal.

## ULTRON Engineering Engine adapter
- Exposed operations include status, read-only inspection, sandboxed change proposals and ULTRON self-improvement proposals.
- Proposal work is performed on a disposable copy. A separate read-only review must pass; one repair/re-review cycle is allowed; trusted syntax/tests run before diffs enter Pending Approvals.
- Original files are not changed until the owner approves. Approval re-checks the original file hash, stores a backup and supports rollback with an applied-hash guard.
- Path traversal, absolute workspace paths and symbolic links are rejected for the approved project workspace. Self-improvement scope is limited to `ultron-core/`, `ultron-apps/ultron-control-center/`, `ultron-engines/` and `ultron-tests/`.
- The child process receives a limited environment, has a bounded timeout and is terminated as a process tree on timeout.
- This is **not** a Windows OS sandbox. The engine still runs with the current Windows user's permissions. Use a dedicated Windows account or VM for untrusted repositories. The self-edit runtime requires an authenticated model/provider; the last live attempt stopped before editing because none was authenticated.

## Messaging
- Messaging connectors are not configured. Do not add bot tokens or session secrets to this repository.
- Before enabling any channel, require owner approval for outbound messages and define contact, data-retention and rate-limit rules.

## Operational rule

No agent may claim a task, approval, test, provider, gateway or external action succeeded without tool-confirmed evidence. Keep logs and runtime data private. Review `MEMORY.md` and append every meaningful project edit to `CHANGELOG.md`.

# ULTRON v3 — Full Autonomous Linux Operator Architecture

**Target:** Ubuntu / Debian Linux workstation (verified on Ubuntu 26.04 LTS, GNOME Wayland).
**Operating model:** Private local-first, single-owner autonomous agent. ULTRON runs permanently in `autonomous` mode and blocks only catastrophic host destruction or actions while the Emergency Kill-Switch is active.

> This document describes the current v3 operating contract. A capability is implemented only when the corresponding source and automated tests exist.

## 1. Core model

ULTRON is one local control plane over a single shared Brain Model, five user-facing personalities (`ULTRON`, `JARVIS`, `MAYA`, `FRIDAY`, `PRERONA`), and twelve specialist focus roles (`orchestrator`, `planner`, `verifier`, `recovery`, `system`, `computer`, `web`, `research`, `coding`, `daily`, `vision`, `memory`).

The owner states a goal. ULTRON resolves agent identity and memory scope, plans a mission when complex or routes a bounded quick action, executes through typed native Linux/app/browser/engineering tools, verifies postconditions, recovers with a materially different strategy when needed, and records evidence and audit entries.

## 2. Layer map

- **Identity and conversation:** per-agent prompts, five independent personalities, isolated conversation threads (`agent_conversations`), shared local owner memory with persona authorship tags.
- **Orchestration:** task router, central Brain inference queue (`maxConcurrent=1`), dynamic DAG planner, task dispatcher, ecosystem mission runner, persistent mission supervisor, agent event bus and message store.
- **Policy engine (`Ultrons.Security/policy/`):** permanent Autonomous Mode, Emergency Kill-Switch check, and compact Catastrophic Destructive Guard. No Normal mode, approval tokens, mission leases, RBAC/role ceilings, workspace boundaries, or sensitive-file extraction blocks.
- **Execution:** typed tool registry (`Ultrons.Execution/tools/`), Linux native engine (`linux_agent.py`), desktop/app adapters, persistent terminal sessions, package/system managers, browser automation (Obscura + Scrapling), engineering bridge and skill lifecycle.
- **Memory:** SQLite + FTS5 + vector storage under `$XDG_DATA_HOME/ultron`, SHA-256 hash-chained `audit_trail`, five-tier memory taxonomy, purpose-scoped verification views.
- **Interface:** Control Center on `127.0.0.1:8765`, web dashboards, per-agent workspaces, Recent Changes/rollback view, permanent `AUTONOMOUS` status, Emergency Kill-Switch control, plus optional Tkinter overlay.

## 3. Security contract (v3)

1. **Permanent Autonomous Mode:** `getExecutionMode()` and `getExecutionModeSync()` always return `"autonomous"`. `setExecutionMode()` is a no-op returning the autonomous descriptor. Corrupted or legacy persisted mode values normalize to `autonomous`.
2. **Emergency Kill-Switch:** presence of `DATA_ROOT/KILL_SWITCH` denies every policy action and tool execution except `linux_release_inputs`.
3. **Catastrophic Destructive Guard:** blocks only catastrophic shell/package operations (`blockedBy: "catastrophic_guard"`):
   - recursive root/home/system wipes (`rm -rf /`, `~`, `/etc`, `--no-preserve-root`, etc.);
   - disk/partition destruction (`mkfs*`, `wipefs`, `fdisk`, `parted`, `shred`, `blkdiscard`, etc.);
   - raw block-device writes (`dd if=...`, redirects to `/dev/sd*`, `/dev/nvme*`, `/dev/mmcblk*`, `/dev/vd*`);
   - fork bombs and firmware/bootloader destruction (`flashrom`, `fwupdmgr`, EFI deletion/writes);
   - removal/purge of core OS packages (`systemd`, kernel images, `libc6`, `bash`, `sudo`, etc.).
4. **Allowed by design:** ordinary `rm`, `git clean`, `git push --force`, `npm publish`, `.env`/credential/config access, arbitrary absolute paths/cwds/symlinks, user directories, all roles/tools (unknown tools allowed), and all desktop key combinations except emergency combos (`CTRL+ALT+DELETE/DEL`, `ALT+SYSRQ`, `CTRL+ALT+F1..F6`, `CTRL+ALT+BACKSPACE`).
5. **Privileged broker:** allowlisted systemd service operations through PolicyKit (`pkexec`) or the optional sudo drop-in, with kill-switch check, postcondition verification, and hash-chained audit logging. Approval tokens/leases are not used.
6. **Application-level guard:** MAYA retains its financial account-mutation workflow block and blocked risky binary download extensions.
7. **Audit:** SHA-256 hash-chained SQLite `audit_trail` records tool/privileged operations without storing secret values.

## 4. Mission and recovery contracts

- Missions persist DAG nodes, checkpoints, dependencies, budgets, idempotency classes, evidence, and status in SQLite.
- One in-process mission runner per mission ID rejects concurrent runs (`status: "already_running"`).
- Non-idempotent interrupted nodes require explicit reconciliation before replay.
- Recovery selects a materially different strategy, caps retries, respects the kill-switch/catastrophic guard, and records learned strategy outcomes.
- Verification uses independent postconditions where available; a tool response alone is not proof of success.

## 5. Self-improvement and skills

1. Propose a skill from a verified workflow or explicit objective.
2. Validate against the self-improvement security boundary (no credential leakage).
3. Run isolated sandbox verification and benchmark gates.
4. In permanent Autonomous Mode, a passing skill auto-promotes (`activated: true`, `enabled: true`) with versioned rollback available.
5. Engineering patches edit a disposable copy, run syntax/tests, then auto-apply with backups and rollback records. External ChatGPT review remains opt-in only.

## 6. Boot, runtime, and privacy

- Control Center binds only to `127.0.0.1:8765` with local-token/origin checks.
- systemd user unit preserves `ULTRON_AUTONOMOUS_MESSAGES=1`; `PrivateTmp=no` so portal/desktop integration works reliably.
- Provider API keys are encrypted at rest with AES-256-GCM using a `0600` key file.
- Live state lives under `$XDG_DATA_HOME/ultron` (`~/.local/share/ultron`), never inside the repository.
- Startup reconciles persisted missions safely and tracks runtime health.

## 7. Verification

- `npm run check` — syntax checks across current modules and tests.
- `npm test` — full Node.js suite (69 tests including `v3-autonomous-policy.test.mjs`, `policy-mode.test.mjs`, `autonomy-envelope.test.mjs`, `approval-flow.test.mjs`, `privileged-operations.test.mjs`, `full-30-upgrades-e2e.test.mjs`).
- `npm run test:python` — Python pytest suites.
- `npm run test:linux` — combined Linux verification.

**Honesty rule:** never mark a capability complete because files exist; mark it complete only with observed tests and runtime evidence.

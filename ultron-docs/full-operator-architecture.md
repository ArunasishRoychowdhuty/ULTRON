# ULTRON — Full Autonomous Windows Operator
## Target Architecture and Implementation Specification

**Version:** 1.0  
**Date:** 2026-11-30  
**Target:** Existing ULTRON repository and Windows 11 laptop  
**Operating model:** Full Autonomous Operator for ordinary desktop work, with mandatory approval for privileged, destructive, external, and security-sensitive operations.

> This document defines the target design. A capability is implemented only when the corresponding source, tests, and real-device acceptance evidence exist.

## 1. Executive goal

ULTRON is a local-first, Windows-native personal AI operator. The owner communicates a goal. ULTRON perceives the machine, plans a mission, selects application adapters and tools, executes permitted actions in the logged-in user desktop, verifies outcomes, recovers from known failure classes, checkpoints work, and learns reusable skills from successful workflows.

Windows remains the operating system and security authority. ULTRON does not replace Windows, bypass UAC/UIPI, run hidden privileged automation, or gain unrestricted system access.

### Target user experience

- Natural-language command by text or optional voice.
- One central Control Center and one shared mission view.
- Autonomous normal desktop interaction for routine L2 actions.
- Explicit consent/UAC for L3-L5 actions as defined by policy.
- Persistent mission state and restart recovery.
- Evidence-based completion reports.
- Continuous skill improvement through tested, versioned proposals.

## 2. Existing implementation to preserve

| Existing path | Current responsibility | Target treatment |
|---|---|---|
| `ultron-apps/ultron-control-center/server/server.mjs` | Local Control Center HTTP server | Extend with mission/desktop APIs; keep loopback and CSRF protections |
| `ultron-apps/ultron-control-center/web/` | Dashboard UI | Add desktop status, mission timeline, approvals, evidence |
| `ultron-core/ultron-orchestrator/agents.mjs` | LLM chat and sequential specialist task flow | Evolve into mission coordinator; retain specialist separation |
| `ultron-core/ultron-orchestrator/task-router.mjs` | Task type/mode validation | Extend with mission/task contracts and risk-aware routing |
| `ultron-core/ultron-memory/store.mjs` | Atomic JSON state, paths and event log | Preserve as compatibility store; avoid duplicating canonical state |
| `ultron-core/ultron-memory/memory-db.mjs` | SQLite + FTS5, five tiers and audit | Canonical long-term memory and audit foundation |
| `ultron-core/ultron-memory/hermes-sync.mjs` | Bidirectional Hermes memory/skill sync | Keep as adapter, not a competing memory store |
| `ultron-core/ultron-model-router/providers.mjs` | Hybrid provider routing and DPAPI secrets | Add readiness checks and provider health; owner supplies credentials |
| `ultron-core/ultron-tools/tools.mjs` | Unified model tool registry | Keep as the only model-to-action boundary |
| `ultron-core/ultron-tools/native-and-agy.mjs` | Native/Antigravity process bridge | Extend into native agent client and engine adapter |
| `ultron-engines/ultron-windows-native/` | C++20 Win32, UIA, DXGI, input, window/perception | Keep lightweight; expose typed commands over persistent stdio |
| `ultron-engines/ultron-antigravity-engine/` | Council, recovery, skill factory, safety, task supervision | Integrate through adapter interfaces |
| `ultron-engines/ultron-code-engine/` | Bounded engineering bridge and staged changes | Retain sandbox diff → owner approval workflow |
| `ultron-skills/` | Reusable operating and engineering instructions | Add tested app/system skills with versions |
| `ultron-scripts/` | Startup, health, backup, lifecycle | Extend limited interactive startup and recovery |
| `ultron-tests/` | Node, native and Python tests | Add protocol, policy, mission, recovery, app adapter tests |

Do not create a replacement project or move vendor-managed runtime files.

## 3. Logical architecture

### 3.1 Control plane
- Control Center server and browser dashboard.
- Mission creation, status, history, task evidence, approvals, rollback, settings and logs.
- Local loopback binding; no public exposure by default.

### 3.2 Intelligence plane — single Brain Model
- One canonical local Brain Model is configured and used for every local reasoning role. Do not download or route to separate fast, planner, vision, coding or analysis models.
- `fast`, `planner`, `deep`, `vision` and `engineer` are logical cognitive modes: distinct prompts, tool permissions, context budgets and reasoning effort over the same model weights.
- Tier 0 deterministic macros handle eligible tasks without invoking the model. Tier 1 and Tier 2 differ in reasoning depth, not model identity.
- On the 8 GB host, keep one local model resident and one generation slot. Serialize model inference and mission role turns; do not build a parallel LLM worker swarm.
- An explicitly configured Cloud provider may be used as a separate service, but it is not another downloaded local brain and must follow the selected privacy/provider mode.
- All model output is untrusted until validated by schemas and policy.

### 3.3 Mission plane
- Goal parser and acceptance criteria.
- Task DAG scheduler with dependencies and safe remaining-plan re-planning.
- One sequential reasoning/mission executor; the DAG expresses dependency and recovery order, not a requirement for parallel LLM agents.
- Idempotency and retry metadata.
- Persistent state transitions and checkpoints.
- Deadline, token, memory, single-inference and retry budgets.
- Resume after app crash or Windows restart.
- Independent read-only I/O may be batched only when it does not create concurrent local model inference or competing desktop input.

### 3.4 Policy plane
- L0-L5 tier classifier.
- Risk classifier for action semantics and scope.
- Workspace/path policy.
- Foreground-window identity policy.
- Approval queue and UAC handoff.
- Kill-switch and audit trail.
- Policy must run outside the LLM and cannot be overridden by prompts.

### 3.5 Execution plane
- Typed Windows native agent commands.
- Application adapters (API/CLI → UIA → Win32 → vision).
- File/project adapter.
- Windows settings/system adapter.
- Browser adapter.
- One desktop input lock and one action queue.

### 3.7 Agent operating constitution (“mentality”)
- Maintain one versioned, owner-approved operating constitution: identity, mission, priorities, privacy rules, permission tiers, uncertainty policy, recovery style and learning limits.
- Maintain explicit runtime state: active goal, current plan, observed Windows/app state, confidence, constraints, pending approvals and checkpoint.
- The model proposes interpretations and plans; deterministic policy, mission state and verification govern what ULTRON may execute.
- “Mentality” means stable decision policy and persistent working state; it is not a claim of consciousness or human-like feelings.

### 3.6 Learning plane
- Personal, episodic, semantic, procedural, failure memory.
- Workflow distillation.
- Sandboxed skill proposal and benchmark.
- Versioned prompt/skill registry.
- Regression checks and safe rollback.

## 4. Desktop agent and protocol

The existing native executable supports a line-oriented `--stdio` command mode. The target protocol is one JSON request per line and one JSON response per line. A Node client should:
- Maintain one supervised child process.
- Serialize all input requests.
- Validate command schemas before writing.
- Enforce per-command timeouts and output-size limits.
- Detect child exit, malformed responses, and partial lines.
- Restart only after the outstanding request is failed and the action state is reconciled.
- Keep stderr separate from stdout.
- Stop actions immediately when the kill-switch is active.

### Native command groups

**Observation**
- `metrics`
- `windows`
- `uia_tree`
- `screen_grab` (store captures under the ULTRON data directory)
- bounded filesystem observation in approved paths

**Window management**
- `focus`
- window restore/move/resize (future typed extensions)

**Desktop input**
- `type_text`
- `key_combo`
- `mouse`
- every input action checks target identity, kill-switch, input lock, and risk policy

**UIA interaction**
- `uia_invoke` only with a verified control identity and a policy decision
- destructive or external-submit controls require an approval token issued by the Control Center, not a model-supplied boolean

**Privacy-sensitive observation**
- Clipboard access is disabled for automatic agent use by default; enable only in a specific owner-authorized task and do not persist contents.

### Target-window identity

Before typing/clicking:
1. Enumerate current windows.
2. Resolve target HWND/PID/process path/title.
3. Compare against the mission's declared target window.
4. Confirm it is still foreground and not a secure/UAC desktop.
5. Acquire the single desktop input lock.
6. Execute a bounded action.
7. Re-observe and verify the expected state.
8. Release the lock in a finally block.

## 5. Application adapter registry

Each adapter contains:
- Stable ID and display name.
- Executable/process matching.
- Window identity rules.
- Official API/CLI capability (if present).
- UIA support and known control patterns.
- Keyboard shortcuts.
- Visual fallback and confidence thresholds.
- Risk annotations for actions (open, edit, save, delete, send, purchase, install, etc.).
- Verification strategy.
- Version and regression tests.

### Rollout order

1. Notepad (typing, save, reopen, verify).
2. File Explorer (navigate, create folder, copy, move; no bulk deletion by default).
3. Windows Settings (inspect and reversible settings).
4. Edge/Chrome (navigation/research; no autonomous send/purchase/submit).
5. VS Code (open project, edit workspace, run allowlisted tests).
6. Office applications.
7. Generic UIA/vision adapter for unknown applications.

No claim of universal compatibility: custom UI rendering, elevation boundaries, protected dialogs, and app-specific restrictions may prevent full control.

## 6. Windows System Manager

Provide typed, allowlisted operations rather than a generic PowerShell tool.

| Manager | Read operations | Change operations |
|---|---|---|
| Display | monitors, resolution, scaling | supported display settings with rollback plan |
| Audio | devices, levels, default device | volume/default device |
| Network | adapters, connection, DNS diagnostics | reconnect/reset only with clear risk gate |
| Bluetooth | adapters and paired devices | pair/remove with owner consent where needed |
| Power | active power mode, battery | supported user power preferences |
| Storage | volume capacity and usage | cleanup only with preview and confirmation |
| Applications | installed app inventory | install/update/uninstall only via approved package source and consent |
| Startup | startup entries | add/remove only with explicit owner approval |
| Services | status and startup type | machine service changes require L5 |
| Security | Defender/firewall status | never disable protective controls; hardening changes require owner approval |
| Updates | update state/history | install/reboot requires owner scheduling and approval |
| Devices | device inventory/status | driver install/update requires L5/UAC |

## 7. Mission and recovery contracts

Each mission stores:
- mission ID, owner objective, normalized intent, risk tier, deadline and budgets.
- ordered DAG nodes with dependency IDs.
- action inputs and schema version.
- idempotency classification.
- preconditions and postconditions.
- approval state and approval evidence.
- attempt count and fallback strategy.
- output/evidence references and checkpoint ID.
- timestamps and final state.

### State machine
`queued → planning → waiting_approval / ready → running → verifying → completed`
Alternative states: `blocked`, `failed`, `paused`, `cancelled`, `recovering`.

### Retry/recovery rules
- No blind retries for non-idempotent actions.
- Timeout: inspect actual state before retry.
- Missing UI element: refresh UIA tree, then vision fallback.
- Focus lost: reacquire target and revalidate before input.
- Permission denied: stop and request the correct consent; never attempt escalation.
- Network failure: bounded backoff and alternate approved endpoint if configured.
- App crash: capture diagnostic state, restart only if allowed, then re-verify.
- Repeated failure: circuit breaker, save evidence, request owner intervention.

## 8. Self-improvement protocol

1. Detect repeated successful workflow.
2. Distill a skill proposal from verified action trace, excluding secrets and private page content.
3. Generate metadata, preconditions, allowed tools, risk tier, steps, postconditions and rollback.
4. Run in a disposable sandbox or synthetic test harness.
5. Compare against baseline accuracy, completion time, resource use and regression count.
6. Keep proposal disabled until it passes required checks and receives owner activation.
7. Version the skill and retain a rollback version.
8. Track actual production performance and retire degraded versions.

The skill factory may tune skills and orchestration prompts. It may not silently modify security policy, credentials, kill-switch logic, native binaries, or OS privilege controls.

## 9. Boot and supervision

Use two distinct contexts:
- **Optional background monitor:** non-interactive service/task for limited health checks only; no desktop input.
- **Interactive operator:** limited-privilege task triggered at the owner's logon. It starts the Control Center and native desktop agent in the logged-in session.

After login:
1. Load configuration and protected provider status.
2. Start Control Center.
3. Start native agent and verify its health.
4. Open/enable the dashboard only according to owner preference.
5. Load mission/checkpoint state.
6. Reconcile any action that was in progress at shutdown.
7. Resume only after revalidation.

Do not claim the laptop is fully controlled at the Windows sign-in screen or on the UAC secure desktop.

## 10. Security and privacy

- No unrestricted shell tool for LLMs.
- No arbitrary elevated commands.
- No UAC/UIPI bypass.
- No disabling Defender, Firewall, security agents, audit, or kill-switch.
- No credential extraction or browser profile scraping.
- No unattended account submission, messaging, publishing, purchasing, or payment.
- No broad filesystem watch or clipboard capture by default.
- Strong path validation and symlink rejection.
- Hash-checked approval and backups for project writes.
- Audit critical actions without storing secret values.
- Model-generated instructions cannot mint approvals.

## 11. Hardware/resource budget

Target laptop: Ryzen 5 5500U, 8 GB RAM, integrated Radeon graphics (per current project memory; verify if hardware changes).

- Native C++ agent should stay lightweight.
- Keep only one active desktop input task.
- Limit heavy agent concurrency.
- Cloud model for deep reasoning.
- Use local model only if measured RAM/latency leaves headroom.
- Bound screenshots, OCR text, histories, logs, and mission outputs.
- Monitor memory pressure and pause nonessential tasks under pressure.

## 12. Phased implementation and exit criteria

| Phase | Deliverables | Exit criteria |
|---|---|---|
| 0. Stabilize | backup, toolchains, Git, provider health, Control Center, tests | all current checks pass and server health is verified |
| 1. Native integration | persistent JSON-line client, command registry, timeout/restart, kill-switch and input queue | native metrics/windows/UIA/capture round-trips validated |
| 2. Perception/action | target-window checks, UIA/vision, bounded desktop actions | Notepad/Explorer/settings real desktop tests pass |
| 3. Apps/system | adapter registry and typed system manager | app/settings test matrix and rollback tests pass |
| 4. Missions | persistent DAG, checkpoints, budgets, reboot recovery | multi-app mission safely resumes after interruption |
| 5. Learning | skill distillation, sandbox, benchmark, version, rollback | new skill passes regression and controlled activation |
| 6. Operations | logon startup, watchdog, voice, diagnostics, hardening | reboot, security, privacy, crash, resource tests pass |

## 13. Definition of Done

The system is complete only when all phases have real-device evidence:
- Boot/logon and supervisor lifecycle.
- Screen capture returning a real readable image.
- Window/process identity and UIA tree.
- Safe desktop input with verified foreground target and input lock.
- Real workflows in Notepad, Explorer, browser, VS Code, and Settings.
- Typed Windows inventory/settings actions.
- Staged file diffs, approval, backups and rollback.
- Persistent multi-step mission and reboot recovery.
- Failure classification and alternative strategy success.
- Skill sandbox, regression, versioning and rollback.
- L0-L5 enforcement, UAC boundaries, kill-switch and audit.
- Provider-backed real-model workflows (when owner credentials are configured).
- Stable operation within actual laptop resources.

**Never mark a phase complete because its files exist. Mark it complete only after its tests and acceptance checks pass.**

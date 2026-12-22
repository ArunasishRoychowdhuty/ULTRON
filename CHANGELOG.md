## 2026-12-22 — ULTRON v3 Lean Permanent Autonomous Mode

- **Policy engine (`Ultrons.Security/policy/`)**: Rewrote `policy-engine.mjs` (144 lines) with only the Emergency Kill-Switch and a compact Catastrophic Destructive Guard (`blockedBy: "catastrophic_guard"` categories: root wipes, disk/partition destruction, raw block-device writes, fork bombs, firmware/bootloader destruction, core OS package removal). `getExecutionMode()` / `getExecutionModeSync()` always return `"autonomous"`; `setExecutionMode()` is a no-op; corrupted/legacy mode state normalizes to autonomous.
- **Removed frameworks**: Deleted `approval-tokens.mjs` and `mission-leases.mjs`; removed Normal mode, `mode_gate`, `requires_owner_approval`, `approvalToken`, `missionLease`, RBAC/role ceilings, unknown-tool denial, workspace boundary enforcement, sensitive-file/credential extraction blocks, and shell-regex checks on `linux_type_text`. `Ultrons.Security` shrunk from 2,340 lines to 390 total; `policy/` from 1,729 to 196 lines.
- **Desktop/input policy**: `input-policy.mjs` denies only `CTRL+ALT+DELETE/DEL`, `ALT+SYSRQ`, `CTRL+ALT+F1..F6`, and `CTRL+ALT+BACKSPACE`; combo/text validation relaxed across native/AGY and desktop-control. `linux_type_text` runs uninspected.
- **Autonomous apply + rollback**: `propose_file_change` and engineering/self-improvement proposals auto-apply with backups and rollback records (`staged:false, applied:true, autoApplied:true, status:"approved"`); changes approve/reject routes removed; `/api/state` returns `recentChanges` plus empty legacy arrays. Skill proposals auto-promote after sandbox/benchmark gates (`activated:true, enabled:true`); pending-activation fields removed.
- **Privileged broker**: Token/lease-free allowlisted systemd operations with kill-switch checks, postcondition verification, recovery, and SHA-256 audit hash chain. Legacy confirmation fields are accepted/ignored compatibility inputs. Mission concurrency now guarded in-process (`already_running`).
- **Control Center & systemd**: Permanent `AUTONOMOUS` status shown next to Emergency Kill-Switch; mode toggle/approval walls and pending-actions UI removed. systemd unit sets `PrivateTmp=no` and preserves `ULTRON_AUTONOMOUS_MESSAGES=1`.
- **Docs**: Updated README, ULTRON_GOAL, ARCHITECTURE, workflow HTML, roadmaps, AGENT_MEMORY, profiles, skills, and supporting docs for v3 permanent autonomous operation.
- **Tests**: Added `Ultrons.Tests/v3-autonomous-policy.test.mjs` (9-case policy matrix); rewrote/updated `task-execution-modes`, `autonomy-envelope`, `policy-mode`, `approval-flow`, `dual-mode`, `autonomous-5agent-team`, `privileged-operations`, `system-mission-runtime`, `full-30-upgrades-e2e`, and `v2-upgrade-integration`. Wired new test into `package.json` `check`/`test`/`test:v2`.
- **Verification**: `npm run check` passed (node --check on all checked modules), `Ultrons.Security` all files pass `node --check`, `v3-autonomous-policy.test.mjs` 9/9, full Node suite 69/69 passing, `npm run test:python` 1/1 passing.

## 2026-12-21 — Shared Local Owner Memory & Retrieval Upgrade

- Replaced first-party persona memory silos with one shared owner-memory view in the local SQLite Memory Gateway. ULTRON, JARVIS, MAYA, FRIDAY and PRERONA can recall owner memories without manual persona handoffs; author persona is retained in tags/provenance.
- Updated the assistant context builder so primary personas use the shared memory view while special-purpose data scopes (such as execution evidence and host diagnostics) remain available for narrowly scoped verification.
- Retrieval now unions recent records with SQLite FTS5 matches and dense-vector candidates instead of searching only the latest 400 records. This prevents older relevant memories being excluded before ranking.
- Upgraded vector storage to a composite `(memory_id, model)` key, preserving multiple embedding models per memory. Added legacy-table migration, vector validation, stale-vector cleanup, deletion/content-update triggers and per-model cache invalidation.
- Added indexes for scope/state/validity filtering and tests for historical recall, cross-persona memory, vector coexistence and cleanup.
- Local user database backup created before live schema migration at `~/.local/share/ultron/backups/memory-pre-upgrade-20261221.sqlite`.
- Provider configuration inspected: local mode is selected with a loopback model endpoint; cloud model is not configured in the provider settings. This verifies configuration state, not every possible outbound network path.

## 2026-12-14 — ULTRON V2 Living 5-Agent Ecosystem, Explicit Memory Handoff Governance & 12 GB Target Calibration

- **Primary Agents + 12-Role Specialist Contracts (`ultron-agents/ecosystem.json`, `agent-event-bus.mjs`, `agent-runtime-manager.mjs`, `ecosystem-mission.mjs`):** Added live runtime state management (`agent_runtime_states` table), persistent structured inter-agent messaging (`agent_messages` table + `/api/ecosystem/stream` SSE), 15-stage genuine startup lifecycle (`gateway.mjs`), and `systemd --user` service unit (`ultron-scripts/ultron-v2.service`, verified clean via `systemd-analyze --user verify`).
- **Historical persona memory isolation (superseded 2026-12-21):** Earlier versions stored five primary-agent memory namespaces and required `authorizeMemoryHandoff()` for cross-persona reads. The 2026-12-21 Shared Local Owner Memory upgrade replaced persona silos with owner-shared recall; purpose-specific verification scopes remain.
- **12 GB RAM Target Profile & Auxiliary Model Guards (`server-helper.mjs`, `server.mjs`, `tools.mjs`):** Added `get12GBRamProfile()` (`maxModelSizeMB` up to `4800 MB` on 12+ GB hosts while preserving `minFreeRamMB=1100` headroom and keeping `get8GBRamProfile` backward-compatible), while preserving single-slot `centralBrainQueue` (`maxConcurrent=1`) and opt-in defaults for auxiliary Mirage/Whisper/embedding models.
- **One Foreground Desktop Actor & AT-SPI2 Zombie-Peer Timeout Fix (`native-client.mjs`, `linux_agent.py`):** Added `getDesktopActorStatus()` exposing live `withDesktopInputLock` ownership across ecosystem/V2 telemetry, and added `Atspi.set_timeout(350, 700)`, `child_count <= 0` early-skip, and a 4.5s traversal bound in `linux_agent.py` to prevent defunct desktop D-Bus peers from stalling AT-SPI2 enumeration.
- **Control Center Live HUD & Security Audit Fixes (`server.mjs`, `web/{index.html,style.css,app.js,ecosystem-ui.js}`):** Upgraded Command Center with real-time neural particle canvas, 5-agent dock, 5-sensor calibration matrix, 15-stage startup indicator, live comms log, HTTP `410` expiry rejection on `/api/actions/:id/approve`, and `toolOpts` forwarding in `/api/chat`.
- **Per-Task Sandboxed Regression Suites (`ultron-tests/ecosystem-v5.test.mjs`, `ultron-tests/task-*.test.mjs`):** Expanded isolated `$ULTRON_DATA_DIR` test coverage with 13 new Node.js test suites alongside existing Linux and Python test suites.

## 2026-12-13 — Full Linux-Only Migration & Windows Removal

- Removed all Windows-only launchers, PowerShell lifecycle scripts, native C++20/Win32 source and binaries, WinGet/DPAPI/WMI/COM code paths, Windows desktop UI Win32 hooks, and Windows CI/test suites (`ULTRON.bat`, `ultron-scripts/*.ps1`, `ultron-engines/ultron-windows-native/`, `ultron-engines/ultron-voice-engine/win_mic_capture.py`, `ultron-docs/install-windows.md`, `.github/workflows/ultron-windows-ci.yml`, `admin-startup-policy.test.mjs`, `hybrid-hostagent.test.mjs`, `dpapi.test.mjs`).
- Replaced native Windows engines with full Linux control:
  - Created `ultron-engines/ultron-linux-native/linux_agent.py` (AT-SPI2 via PyGObject, PipeWire `wpctl`/`pw-record`, V4L2/GStreamer, `sysfs`, `lspci`/`lsusb`, `powerprofilesctl`) and `ultron-engines/ultron-voice-engine/linux_mic_capture.py` (PipeWire/ALSA probe, streaming `LinuxMicStream`, `--list-devices`/`--probe-level`/`--listen-once`, Single-Brain opt-in STT guard).
  - Converted `ultron-memory` (`$XDG_DATA_HOME/ultron`, `.venv/bin/python`), `ultron-model-router/providers.mjs` (`AES-256-GCM` with `0600` key file), `ultron-system/{windows-manager.mjs,daily-os-tools.mjs,privileged-broker.mjs,privileged-operations.mjs,proactive-engine.mjs,process-monitor.mjs}` (`drm`, `wpctl`, `bluetoothctl`, `powerprofilesctl`, `statfs`, `.desktop`, `systemctl` + `pkexec`, `dpkg-query`/`apt-cache`/`apt`/`snap-store`, `xdg-user-dir`, `gio trash`, `spd-say`), `ultron-app-adapters/adapters.mjs` (Linux app adapters `editor`, `files`, `settings` via `gnome-control-center`, `firefox`, `chrome`, `edge`, `vscode`, `calculator` via `gnome-calculator`, `vlc`, `gimp`, LibreOffice, `xdg-settings`), `ultron-code-engine/bridge.mjs`, `ultron-runtime/gateway.mjs`, `ultron-local-llm/{hybrid-streamer.mjs,probe.mjs}`, `ultron-mujoco-engine/renderer.py`, `ultron_agy/*` (`fcntl.flock`, `/usr/bin/python3` AT-SPI2 agent, `linux_agent` council role), `ultron-apps/ultron-desktop-ui/`, and `ultron-apps/ultron-control-center/` (UI + routes + System Brain Graph).
  - Updated `package.json` (`test`, `test:python`, `test:linux`, `test:v2`), `ultron-tests/*`, `.github/workflows/ultron-linux-ci.yml`, `README.md`, and `ultron-docs/README.md` for Linux-only operation.
- Validation: `npm run test:linux` passed cleanly (`npm run check`, 32 JS test suites, and 31 Python pytest tests with 0 failures).

## 2026-12-13 — Linux configuration and cross-platform runtime support

- Configured ULTRON storage, runtime paths, secret encryption, tools, and lifecycle scripts for Linux while preserving existing Windows behavior:
  - Added `getDefaultDataRoot()`, `resolveVenvPython()`, and `resolveVenvBin()` in `ultron-core/ultron-memory/store.mjs` (`$XDG_DATA_HOME/ultron` / `~/.local/share/ultron` and `.venv/bin/python` on Linux; `%LOCALAPPDATA%\ULTRON` and `.venv\Scripts\python.exe` on Windows). Updated `hermes-sync.mjs`, `gateway.mjs`, `native-and-agy.mjs`, `game-vision-client.mjs`, `mirage-client.mjs`, `voice-service.mjs`, `daily-os-tools.mjs`, `ultron_desktop.py`, `ultron_minimal.py`, and `ultron_agy/paths.py` to use cross-platform paths.
  - Added Linux AES-256-GCM secret encryption/decryption in `ultron-core/ultron-model-router/providers.mjs` backed by a `0600` key file in `DATA_ROOT`, with round-trip verification in `ultron-tests/dpapi.test.mjs`.
  - Fixed `safeUltronEngineEnvironment()` and `CODE_ENGINE_EXE` in `ultron-engines/ultron-code-engine/bridge.mjs` for Linux `HOME`, `XDG_*`, and `PATH` (preserving `path.dirname(process.execPath)`).
  - Fixed `ultron_agy/cli.py` (`doctor` exit code & `winNativeAgentRequired` on Linux), `ultron_agy/council.py` (`node` discovery fallback), `ultron_agy/supervisor.py` (Linux `/proc/self/status` RSS measurement), and `ultron_agy/tools.py` (mode validation before native exe existence check).
  - Added Linux support for `xdg-open` URLs (`tools.mjs`), Linux browser discovery and lightweight editor lookup (`adapters.mjs`, `browser-automation.mjs`), Linux `statfs` storage and `session_health` inspection plus pure-Node file search (`windows-manager.mjs`), Linux `ps` monitoring (`process-monitor.mjs`), and Linux `.desktop` app discovery and `ps` process list/stop (`daily-os-tools.mjs`).
  - Added Linux launcher and lifecycle scripts (`ultron.sh`, `ultron-scripts/preflight.sh`, `start-ultron.sh`, `stop-ultron.sh`, `restart-ultron.sh`, `check-health.sh`, `launch-desktop-ui.sh`, `run-python-tests.mjs`), cross-platform `package.json` scripts (`test:python`, `test:linux`), and `ultron-docs/install-linux.md`.
- Validation: `npm run check`, `npm test` (34 JS suites), `npm run test:python` (26 passed, 5 Windows-only skipped), and live `./ultron-scripts/start-ultron.sh` + `check-health.sh` + `stop-ultron.sh` verification on Ubuntu 26.04.

## 2026-12-05 — Idempotent legacy memory migration and immutable backup

- The first SQLite bootstrap/snapshot now preserves the pre-migration `memory.json` as `memory.json.pre-sqlite-backup` using a temporary copy, SHA-256 equality check and atomic no-overwrite publication. Existing backup files are never replaced automatically.
- Legacy records missing IDs now receive deterministic SHA-256-derived IDs based on their normalized content and timestamps. Repeated startup imports no longer create duplicate rows for the same id-less record.
- Added regression coverage for stable-ID preservation, id-less-row idempotence, exact backup bytes, snapshot refresh and backup immutability.
- The legacy JSON remains a compatibility snapshot; this change does not delete or disable it and does not claim a full backup/restore procedure for the entire ULTRON data directory.

## 2026-12-05 — Process-stop postcondition verification

- Added an independent PID-existence probe after `windows_processes action=stop`. The verifier uses signal 0 solely as an existence check; it never sends a termination signal. A process still present, invalid PID or permission/other probe error remains unverified/failed.
- Dry-run stop operations remain not-applicable.
- Added regression coverage that starts a disposable test child, confirms the PID exists, terminates the child, and independently confirms the PID is absent.

## 2026-12-05 — WinGet install postcondition verification

- Added a separate postcondition query after a WinGet install. The verifier re-queries the exact package ID using `winget list --exact --id` and records only the package ID, version/source and query success in evidence.
- A successful installer exit code alone is no longer sufficient for the execution contract to mark an install verified; a missing exact package record or failed inventory query produces a failed postcondition.
- Dry-run installs remain not-applicable/unverified and never claim a package was installed.
- Tests cover exact package match, missing package, inventory command failure, dry-run and unsafe package ID rejection.

## 2026-12-05 — Mission trace correlation and telemetry privacy hardening

- Persisted-mission node turns now pass the mission ID through `runAssistantTurn` to each `executeTool` invocation, allowing operation records to be grouped by mission as well as assistant-turn trace.
- Operational telemetry records a bounded `tool:action` label where applicable and stores only a safe error code. Raw error messages, precondition detail strings and tool arguments are not copied into the graph record, avoiding accidental storage of paths or user-provided argument content.
- Corrected absent duration handling to preserve `null` rather than coerce it to zero. Regression tests verify mission correlation, unverified status, elapsed duration and absence of raw argument/error text.

## 2026-12-05 — Operational trace telemetry

- The shared execution contract now writes a privacy-minimized operation record to the System Brain Graph for precondition failures, execution failures, interrupted dispatched actions, verification errors, verified results and unverified results.
- Records include a unique operation ID, shared trace ID, mission ID when supplied by the caller, tool name, status, idempotency classification, verification summary and elapsed duration. Raw tool arguments and file contents are not written to this telemetry record.
- Graph operational history keeps the latest 100 records. Persistence failures are fail-open for tool execution and do not turn a successful tool into an execution failure; the telemetry gap is silently non-fatal.
- Added regression coverage that a regular `executeTool` call exposes a trace ID and persists the matching trace/status in the operational graph. Full mission propagation and live native component heartbeat coverage remain incomplete.

## 2026-12-05 — Filesystem postcondition verification and Ollama fixture correction

- Added a tool-specific postcondition verifier for bounded Windows user-file mutations (mkdir, copy, move, rename and Recycle Bin trash) in Desktop/Downloads/Documents. The verifier independently checks observable filesystem state and emits evidence through the shared execution contract.
- Copy verification checks source/destination presence, top-level object type and file size; it explicitly does not claim byte-for-byte/hash equality. Recycle Bin verification confirms the original path is absent and the adapter reported a Recycle Bin action; it does not enumerate Recycle Bin contents. Dry-run and read-only operations remain unverified/not-applicable rather than being called completed mutations.
- Added focused temporary-filesystem tests for success, mismatch, move/rename, trash source absence, dry-run and read-only handling. Integrated the tests into `npm test`, `npm run test:v2` and syntax checks.
- Fixed the warm-model reuse test fixture to mimic an Ollama-native endpoint accurately: `/v1/models` returns 404 and `/api/tags` identifies Ollama, activating the model lifecycle branch. The previous fixture looked like a generic OpenAI-compatible API, so `modelLifecycle` correctly remained null and the test's direct `.unloaded` read failed. This change does not add another local model; it verifies stale-resident unloading while preserving one canonical Brain Model.
- CI validation for these new changes is pending; current hosted Windows runner and Linux OSMesa jobs must pass before this can be marked validated.

## 2026-12-05 — Native Fast Path policy, CI hardware isolation and scope correction

- **Windows voice CI:** Updated `ultron-tests/voice-capture.test.mjs` so the physical WinMM microphone probe runs only when the hosted Windows runner enumerates a real input device. A runner with zero physical devices reports an explicit hardware-probe skip while still executing Bengali/English transcript normalization, wake-word routing, voice state, transcript recording and dry-run speech checks. This avoids treating missing CI hardware as a product regression; owner-host microphone acceptance remains required.
- **Native execution strategy:** Documented the existing C++20 Windows Native Engine as ULTRON's typed low-level fast path. Prefer native Win32/COM/UIA/WASAPI/SetupAPI/Media Foundation APIs over shell subprocesses for supported OS operations. Assembly/SIMD is restricted to measured CPU-bound hot loops with runtime feature detection, portable C++ fallback and equivalence tests; it is not a hardware-access or privilege shortcut.
- **Single-Brain documentation:** Corrected architecture wording so Tier 1/Tier 2 are fast/deep reasoning modes over one local Brain Model, not separate local model downloads. An explicitly configured cloud provider remains a separate hybrid-mode option.
- **Owner scope:** Telegram/WhatsApp full integration and remote messaging approvals are explicitly deferred. All other V2 roadmap work remains in scope.
- **Validation status at edit time:** The previous Windows CI run failed at the physical-microphone-presence assertion because the hosted runner enumerated zero devices. Re-run CI is required to validate this test correction. Linux MuJoCo, Windows native C++20 tests, Python voice/vision/Antigravity tests and PowerShell parsing passed in that run; Windows JavaScript suite had not passed yet.

## 2026-12-03 — ULTRON V2 foundation upgrade (branch: ultron-v2)

- Added a unified Memory Gateway facade over the existing five-tier SQLite/FTS5 store, with confidence, verification-state and provenance metadata plus local entity-relation triples. Existing Ollama-embedding JSON vectors remain optional; no `sqlite-vec` dependency was added.
- Routed assistant context retrieval, mission/assistant failure and episodic experience writes, owner profile updates, learned cloud guidance and memory tools through the gateway facade.
- Added configurable `fast`, `planner`, `deep`, `vision` and `engineer` specialist model profiles. Profiles reuse configured local/cloud endpoints and preserve provider readiness/model-fit checks; no model weights were downloaded or hardcoded.
- Added a schema-constrained Goal DAG validator (bounded node count, allowed roles/kinds/risk tiers, dependency validation and cycle rejection), with opt-in model planning via `ULTRON_DYNAMIC_DAG_PLANNER=1` and deterministic fallback.
- Added a shared tool execution contract with trace IDs, conservative idempotency classification, optional pre/postcondition callbacks, evidence fields and cancellation-after-dispatch reconciliation errors. Existing array tool return shapes are preserved.
- Propagated assistant-turn trace IDs into tool execution. Full mission/native/worker telemetry correlation is still pending.
- Added focused V2 tests and `npm run test:v2`; included the new checks in the main test pipeline.
- Updated README and architecture docs to correct the live Tier 0/1/2 `/api/chat` route and added a 14-item V2 implementation/status roadmap.
- Validation: `npm run check` passed; `npm run test:v2` passed in the local working environment. Full `npm test` on this Linux environment is blocked by the existing `self-test.mjs` SetupAPI Windows hardware-driver assertion (other tests also require Windows DPAPI, native Windows binaries or a configured local model/browser). Windows CI must verify those paths.
- Not yet implemented: independent parallel agent processes, OmniParser/UI-TARS runtime, background virtual desktop, speculative UI batching, script skill synthesis, OS-level sandbox, LoRA/GRPO training, complete trace/heartbeat telemetry, Telegram/WhatsApp connectors, full-duplex voice and real interactive desktop acceptance. See the V2 roadmap for details.

# ULTRON Change Log

All dates use Asia/Kolkata unless noted. Entries record the reason and result, not just the file names.

## 2026-11-30 — Self-Improvement External Review Privacy Gate
- **Change:** Corrected `self_improvement_propose` so ChatGPT handoff is strictly opt-in (`externalReview === true`); omitted/false values never open ChatGPT. Updated the tool description to say default OFF.
- **Why:** The previous dispatcher treated an omitted value as consent, contrary to the owner-approval requirement.
- **Result:** Added strict-boolean helper `isExternalReviewExplicitlyRequested` and regression assertions for omitted, false, and true values. `node --check`, `node tests/self-test.mjs`, `node tests/adaptive-recovery.test.mjs`, and the full `npm run test` suite all passed (exit code 0) after the changes.
- **Live-cycle blocker:** ULTRON Engineering Engine's vendor-managed runtime (`0.10.5`) is installed, but the attempted sandbox self-edit returned `No authenticated models available`; no model/provider settings were changed and no source proposal was staged.

## 2026-11-30 — Lightweight Optimization, Zero-LLM Macro JIT & Vision/Watchdog Hardening (task-739)

### Zero-Token Skill Macro JIT (`core/skills/macro-compiler.mjs`, `core/tools/tools.mjs`)
- **Change:** Added deterministic macro compiler/runner allowing safe allowlisted tool sequences (`SAFE_MACRO_TOOLS`) to run with `llmCalls: 0`, plus `list_skill_macros`, `compile_skill_macro`, and `run_skill_macro` tools.
- **Result:** Verified in `tests/macro-optimizer.test.mjs` (`macroDurationMs: 19`, unsafe L4/L5 steps rejected).

### Focused Compact Tool Router (`core/orchestrator/agents.mjs`)
- **Change:** Split `WINDOWS_AGENT_TOOL_NAMES` into focused intent buckets inside `selectCompactToolsForPrompt` and added Bengali/English aliases for Mirage vision, peripherals, and macros.
- **Result:** Slashed local 2048-ctx schema payload from `5,317` tokens to `3` Mirage tools / `8` hardware tools while keeping all Bengali/Banglish tests green.

### Windows System Fast Path & Cache (`core/system/windows-manager.mjs`)
- **Change:** Replaced default `storage` PowerShell CIM spawn with parallel `fsp.statfs` (`node_statfs`) and added 15 s TTL cache (`fresh: true` bypass) for slow hardware categories (`power` and `session_health` remain uncached).

### Mirage, Ollama, Watchdog & Test Fixes
- **Mirage (`core/desktop/mirage-client.mjs`):** Automatic `PrintWindow` foreground-HWND fallback when DXGI returns an unverified black frame (`contentVerified: false`).
- **Ollama (`scripts/start-ollama.ps1`):** Reduced `OLLAMA_KEEP_ALIVE` from `60m` to `2m` to release RAM promptly on 7.33 GB hosts.
- **Watchdog/Startup (`scripts/start-ultron.ps1`):** Added `Get-NetTCPConnection` port-listener guard before spawning duplicate `server.mjs` (prevents `EADDRINUSE`).
- **Cleanup & Tests:** Deleted `scripts/install-privileged-broker.ps1.pre-scfix.bak`; updated `tests/system-mission-runtime.test.mjs` for fail-fast `reconciliation_required` + crashed-mission startup reconciliation; added `tests/macro-optimizer.test.mjs`.
- **Verification:** `npm test` (13/13 Node suites), `pytest` (27/27 Python tests), PowerShell AST (`PS_AST_ERRORS=0`) passed exit code 0.

## 2026-11-30 — Full-system integration completion (task-389, task-454, task-467, task-471, task-494, task-509)

### Desktop Input Lock fix (`core/desktop/native-client.mjs`)
- **Change:** Replaced `inProcessLockQueue` promise-chain with `inProcessLockOwner` boolean checked inside `while(true)` with `timeoutMs`.
- **Why:** Re-entrant callers (e.g. `test-owner-b` waiting inside `test-owner-a`'s callback) caused the queue to deadlock permanently with an unsettled await.
- **Result:** `assert.rejects` on nested lock contention passes correctly within 150 ms timeout. Task-454 integration test passed.

### C++20 Native Engine rebuild
- **Change:** Stopped live server (port 8765, PID 6744) and rebuilt `ultron_win_agent.exe` with LLVM-MinGW.
- **Result:** Exit code 0; `ultron_win_test.exe` → ALL NATIVE C++20 TESTS PASSED. DXGI/GDI honestly `[BLOCKED]` in exebox (not a regression).

### System integration test (`tests/system-mission-runtime.test.mjs`)
- **Change:** Replaced PowerShell STA `startWinFormsGuiFixture` with Python ctypes Win32 fixture (avoids `EPERM spawn` in exebox). Fixed UIA targets to use control IDs (`101` / `UltronTestButton`). Fixed `reconcileInterruptedMissionsOnStartup` to also query missions in `'interrupted'` status.
- **Result:** Exit code 0: `PASS: Desktop UIA/PrintWindow, Notepad/Explorer/Edge/Settings adapters, Windows System Manager, Persistent Mission DAG crash recovery, Skill Factory isolated verification/rollback, and Runtime Watchdog.`

### Git repository initialization
- **Change:** `git init -b main` at project root; repo-local user config; `git add -A`; initial commit `2ea4fcb`.
- **Result:** 116 files committed; zero secrets/DBs/logs/binaries leaked; `.gitignore` audit passed.

### Backup post-implementation
- **Result:** `backups/ULTRON-20261130-141903.zip` — 2.5 MB, 175 entries, `node_modules` excluded.

### Control Center live verification
- **Result:** PID 4408, port 8765; `/api/health ok:true`; `/api/engine/status nativeBuilt:true, git:2ea4fcb@main, auditChain.valid:true`; `/api/runtime/health status:healthy, freeMemGB:1.3`; peripherals (cam=1,audio=2,kbd=1,ptr=1); skill verify/rollback; watchdog PID 3880 confirmed.

### Script fixes
- `stop-ultron.ps1`: kill-by-port fallback when PID file stale.
- `start-ultron.ps1`: removed `-RedirectStandard*` from watchdog Start-Process to prevent blocking.
- `preflight.ps1`: WinGet package path Git detection; now shows `[OK] Git available`.
- `backup-ultron.ps1`: excludes `node_modules` from ZIP.
- 10/10 PowerShell AST syntax checks passed.

## 2026-11-30 — Project identity and structure migration

### Backup and baseline
- **Target:** `backups/ULTRON-before-restructure-20261130-100523.zip`
- **Previous state:** Project used a mixed root layout with vendor-named empty folders, an old A2A/MCP experiment archive and a bridge under `integrations/prime`.
- **Change:** Created and validated a pre-change ZIP containing 70 entries.
- **Why:** Provide a rollback point before moving source files or removing obsolete scaffold.
- **Result:** Backup created (71,370 bytes); archive listing validation passed.

### Source-code layout
- **Targets:** `src/`, `public/`, `tests/`, `scripts/`, `package.json`.
- **Previous state:** Server, web assets, core logic and model routing were placed in generic root folders; scripts and tests referenced those paths directly.
- **Change:** Moved dashboard server/web assets to `apps/control-center/`; memory, model router, orchestrator and tools to dedicated `core/` subfolders; moved self-test to `tests/`; updated imports, package scripts and Windows lifecycle paths.
- **Why:** Make UI, core services, skills and external engine adapters understandable as one maintained product.
- **Result:** New source layout created. Syntax and runtime validation are pending in this entry until the checks below complete.

### Engine naming and bridge
- **Targets:** `engines/code-engine/mcp-server.mjs`, `skills/engineering/SKILL.md`, assistant MCP registration.
- **Previous state:** Bridge and skill used vendor names in project paths and exposed `prime_status` / `prime_inspect`.
- **Change:** Moved bridge to `engines/code-engine/`; renamed its tools to `engineering_status` and `engineering_inspect`; changed internal server identity to `ultron-engine-bridge`; rewrote the skill with ULTRON terminology.
- **Why:** Internal integration should be named by its ULTRON role, while keeping the vendor-managed executable untouched.
- **Result:** Source-level rename applied. Assistant MCP registration and tool discovery still require verification.

### Cleanup
- **Targets:** `archive/old-integration-scaffold/`, empty `agents/`, `shared/`, `data/`, and old empty integration/skill folders.
- **Previous state:** Deprecated experiments and unused empty directories obscured the active layout.
- **Change:** Removed the old scaffold after the backup was verified; removed empty legacy directories.
- **Why:** Reduce duplicate and misleading project structure without losing rollback material.
- **Result:** Old archive remains available inside the baseline ZIP; active project is smaller and clearer.

### Documentation
- **Targets:** `README.md`, `MEMORY.md`, `ARCHITECTURE.md`, `docs/`, component README files.
- **Previous state:** Documentation described a single in-process assistant and did not match the separately installed assistant and engineering runtimes.
- **Change:** Documented the Control Center, core, assistant runtime, engineering engine, integrations, data policy, verified state and known limitations.
- **Why:** Keep project instructions factual and aligned with the real system.
- **Result:** Documentation updated; final tests and service checks will be appended after validation.

## Entry template for every future edit

### YYYY-MM-DD — Short change title
- **Target:**
- **Previous state:**
- **Change:**
- **Why:**
- **Result:**
- **Validation:**
- **Rollback:**


## 2026-11-30 — Integration and final verification

### Refactor correction
- **Target:** `core/model-router/providers.mjs`.
- **Previous state:** After moving the model router into `core/model-router`, its store import still pointed to the old same-folder location.
- **Change:** Updated the import to `../memory/store.mjs`.
- **Why:** The model router now lives in a separate core module from the memory store.
- **Result:** Self-test and all subsequent checks passed.

### Test isolation
- **Targets:** `tests/dpapi.test.mjs`, `tests/approval-flow.test.mjs`, `tests/agent-pipeline.test.mjs`.
- **Previous state:** Some tests could replace the user's saved provider config with defaults or leave test proposals/events in live application data.
- **Change:** Snapshot and restore provider/event state; remove temporary proposals and sample files during cleanup.
- **Why:** Tests must not erase user configuration or leave test-only application records behind.
- **Result:** Full `npm test` passed, including DPAPI encrypt/decrypt, owner approval and sequential specialist pipeline.

### Runtime bridge registration
- **Targets:** `engines/code-engine/mcp-server.mjs`, `integrations/mcp/README.md`, assistant runtime's local MCP config.
- **Previous state:** The assistant runtime had no MCP servers configured; the bridge used vendor-named tools and project path.
- **Change:** Registered `ultron_engineering`; enabled both `engineering_status` and `engineering_inspect`; copied the ULTRON skill to the assistant runtime's user skill folder.
- **Why:** Give the primary assistant a single ULTRON-owned route to the Engineering Engine.
- **Result:** `hermes mcp test ultron_engineering` connected over stdio and discovered both tools. Direct bridge test returned Engineering CLI version 0.10.5 and rejected a parent-traversal workspace. Skill source and installed copy SHA-256 matched.

### Runtime and script verification
- **Targets:** Control Center entry point, `scripts/*.ps1`, package scripts and project documentation.
- **Change:** Started the Control Center from `apps/control-center/server/server.mjs`; updated preflight and startup-task naming; documented actual runtime/integration state.
- **Why:** Verify the new structure operates as a project, not only as a folder tree.
- **Result:** `/api/health` returned `ok: true`; web root returned HTTP 200; all eight PowerShell scripts parsed successfully; old empty/legacy directories were absent.

### Remaining work
- Dashboard model provider credentials are not configured.
- Telegram and WhatsApp are placeholders only.
- The Engineering Engine bridge remains read-only; write-back requires a separate diff/approval design.
- 24/7 assistant gateway and its Windows startup are not verified.
- A new assistant session or MCP reload is required to use the newly installed skill in an already-open session.


## File-level change index — 2026-11-30

| File / path | Edit made | Why / result |
|---|---|---|
| `apps/control-center/server/server.mjs` | Moved from `src/server.mjs`; imports point to the new Core modules; static web path points to `apps/control-center/web`. | Keeps the dashboard under `apps` while preserving its server behavior. Health endpoint verified. |
| `apps/control-center/web/app.js` | Moved from `public/app.js`. | Groups browser UI assets with the Control Center. |
| `apps/control-center/web/index.html` | Moved from `public/index.html`. | Keeps the dashboard page with its application. |
| `apps/control-center/web/style.css` | Moved from `public/style.css`. | Keeps dashboard styling with its application. |
| `core/memory/store.mjs` | Moved from `src/store.mjs`; root path calculation now resolves to the repository root from `core/memory`. | Live data and project workspaces continue resolving correctly after the move. |
| `core/model-router/providers.mjs` | Moved from `src/providers.mjs`; store import updated to `../memory/store.mjs`. | Separates model routing from memory storage; import issue found by self-test was fixed. |
| `core/orchestrator/agents.mjs` | Moved from `src/agents.mjs`; imports now target model-router, tools and memory modules. | Keeps assistant and sequential specialist orchestration in one Core module. |
| `core/orchestrator/task-router.mjs` | Moved from `src/task-router.mjs`. | Places task validation/routing beside orchestration. |
| `core/tools/tools.mjs` | Moved from `src/tools.mjs`; store import updated. | Separates bounded tool definitions and implementations from the UI server. |
| `tests/self-test.mjs` | Moved from `src/self-test.mjs`; imports updated. | Test code now lives together under `tests`. |
| `engines/code-engine/mcp-server.mjs` | Moved from `integrations/prime`; server ID and tool names changed to ULTRON naming. | The assistant discovers `engineering_status` and `engineering_inspect` under one ULTRON MCP server. |
| `skills/engineering/SKILL.md` | Replaced the vendor-branded skill with the portable ULTRON engineering delegation policy. | Keeps delegation rules and safety limits in one product-owned skill; synced to the assistant runtime and SHA-256 verified. |
| `package.json` | Name/version changed to `ultron-ai@1.0.0`; start, check, self-test and test paths updated. | Developer commands now follow the new structure. Full `npm test` passed. |
| `tests/dpapi.test.mjs` | Import updated; previous provider config restored after test. | Prevents the encryption test from wiping the user's saved model settings. |
| `tests/approval-flow.test.mjs` | Import updated; temporary file, proposal and test event cleaned up. | Tests approval behavior without leaving test artifacts in live data. |
| `tests/agent-pipeline.test.mjs` | Imports updated; prior provider config and event log restored; temporary task/proposal removed. | Prevents mock model configuration and test events from contaminating live data. |
| `scripts/start-ultron.ps1` | Server entry point updated to the new server path. | Start command launches the relocated Control Center. |
| `scripts/run-ultron.ps1` | Server entry point updated. | Foreground mode uses the same canonical entry point. |
| `scripts/check-health.ps1` | Source existence check updated. | Health diagnostics no longer look for the removed `src` folder. |
| `scripts/preflight.ps1` | Source path and status text updated. | Preflight checks the new Control Center location. |
| `scripts/stop-ultron.ps1` | PID command-line match updated for the new server entry point. | Prevents the stop script from targeting a process based on the obsolete path. |
| `scripts/register-startup.ps1` | Scheduled task label changed to `ULTRON-AI`; description scoped to Control Center. | Avoids claiming that dashboard startup also starts the assistant gateway. |
| `scripts/unregister-startup.ps1` | Default task name aligned to `ULTRON-AI`. | Register/unregister names remain consistent. |
| `workspaces/projects/sample-project/README.md` | Updated first-inspection instructions to the ULTRON MCP server/tool names. | Sample project instructions no longer refer to removed names. |
| `.gitignore` | Updated local data, storage, logs, backup, scratch and secret rules. | Prevents private runtime state and local backups from being committed. |
| `README.md` | Rewritten as the ULTRON project entry point with run/setup/structure/limitations. | Documents the actual product rather than the old single-runtime claim. |
| `MEMORY.md` | Added present goal, architecture, runtime status, verified test state, constraints and next priorities. | Provides durable project context for the next development session. |
| `ARCHITECTURE.md` | Rewritten for Control Center + Core + Assistant Runtime + Engineering Engine + integrations. | Aligns design documentation with the current implementation. |
| `CHANGELOG.md` | Added change rationale, outcomes, validation and this per-file index. | Makes future maintenance auditable. |
| `docs/FEATURE_MERGE.md` | Replaced old feature-merge claims with the actual ULTRON module map and current statuses. | Prevents stale architecture descriptions. |
| `docs/INSTALL_WINDOWS.md` | Updated run path, MCP registration, skill installation and 24/7 caveat. | Gives the operator accurate Windows setup steps. |
| `docs/SECURITY.md` | Documented approval, read-only inspection, path validation and OS sandbox limitation. | Makes the real trust boundary explicit. |
| `docs/THIRD_PARTY_RUNTIMES.md` | Added exact external-runtime installation boundary. | Explains why vendor-managed external executable paths are intentionally unchanged. |
| `engines/assistant-runtime/README.md` | Added runtime responsibilities, installation boundary and verified MCP state. | Explains how the primary assistant fits into ULTRON. |
| `engines/code-engine/README.md` | Added tool behavior, read-only restrictions and process-level limits. | Explains the specialist engine adapter and its current capability. |
| `integrations/mcp/README.md` | Added canonical server registration and verification steps. | Makes MCP setup reproducible. |
| `integrations/messaging/telegram/README.md` | Added disconnected status and safety prerequisites. | Reserves a clean connector boundary without pretending it is connected. |
| `integrations/messaging/whatsapp/README.md` | Added disconnected status and safety prerequisites. | Same as Telegram; no tokens or sessions are stored. |
| `config/README.md` | Added non-secret configuration policy. | Separates project guidance from local/private runtime configuration. |
| `storage/README.md` | Documented LocalAppData storage and disposable scratch behavior. | Clarifies which data stays out of the Git project. |
| `skills/core/README.md` | Added the purpose of shared system-level skills. | Gives the skills tree a clear responsibility boundary. |
| `skills/coding/README.md` | Added coding workflow scope. | Prevents coding skills from being used to grant execution permissions. |
| `skills/research/README.md` | Added research workflow scope. | Makes source verification and uncertainty tracking a dedicated skill area. |
| `skills/system/README.md` | Added safe local PC operations scope. | Keeps PC procedures bounded by actual runtime permissions. |
| `START_HERE_BN.md` | Rewritten in Bengali with the new structure and setup path. | Gives the operator a short, local-language start guide. |
| `engines/assistant-runtime/README.md`, `skills/engineering/SKILL.md` | Synced the final MCP/skill status and made the workspace rule portable. | New assistant sessions receive the same policy as the project source. |


## 2026-11-30 — Pre-Evolution Remediation, C++20 Native Substrate, 5-Tier FTS5 Memory & Google Antigravity SDK Council

### Pre-Evolution Fix Phases 1 & 2 + Toolchain (Blocker A2)
- **Targets:** `core/memory/store.mjs`, `core/memory/memory-db.mjs`, `core/memory/hermes-sync.mjs`, `core/orchestrator/agents.mjs`, `core/tools/tools.mjs`, `core/tools/native-and-agy.mjs`, `engines/code-engine/bridge.mjs`, `engines/code-engine/mcp-server.mjs`, `apps/control-center/server/server.mjs`, `apps/control-center/web/index.html`, `apps/control-center/web/app.js`, `tests/*`.
- **Previous state:** Fix Phase 1 left chat history only in browser `localStorage`, `agents.mjs` still used separate `readJson`/`writeJson` without `task-router.mjs`, memory was flat `.includes()` JSON search without SQLite FTS5 or Hermes sync wired into core, and no C++20 native engine or Google Antigravity SDK runtime existed. `git` and C++ compilers were absent.
- **Change:**
  - Installed `Git.MinGit` (2.56.1), `MartinStorsjo.LLVM-MinGW.UCRT` (`clang++` 23.1.6), `cmake==4.4.5`, `ninja==1.13.2`, and `google-antigravity==0.1.24` (in `.venv`).
  - Added 5-tier SQLite WAL + FTS5 memory engine (`core/memory/memory-db.mjs`) with sub-15ms BM25 lookup, automatic failure-trap vs pattern classification, strategy outcome ranking, and SHA-256 hash-chained audit trail (`audit_trail`).
  - Added server-side chat persistence (`chats.json`, `/api/chat/history`), pre-apply change backups & `/api/changes/:id/rollback`, `/api/safety/kill-switch`, `/api/memory/search`, `/api/engine/status`, and wired `task-router.mjs` + `updateJson` into `agents.mjs` and `server.mjs`.
  - Built native C++20 Windows Perception & Action Engine (`engines/windows-native/`) with Win32 `SendInput`, UI Automation (`IUIAutomation`), DXGI Desktop Duplication + GDI fallback, Window Manager, Clipboard, and `ReadDirectoryChangesW`.
  - Built Google Antigravity SDK Engine (`engines/antigravity-engine/ultron_agy/`) with 8-subagent Multi-Agent Council, 6-tier safety policies + global hardware input lock + kill-switch hook, Adaptive Strategy & Self-Recovery Engine (`AntiLoopBreakerHook`, `RecoveryToolErrorHook`), Self-Improving Skill Factory (sandbox, benchmark, Git versioning, regression rollback), Disk-backed Task DAG Supervisor with crash resume, and Self-Diagnostics monitor.
- **Why:** Fulfill the ULTRON Master Goal Roadmap Pre-Evolution Remediation (S1–S5, M1–M4, A2) and Phase 1–5 architectural foundations on top of the Google Antigravity SDK.
- **Result:** All 5 Node.js test suites (`npm test`), 7 Google Antigravity SDK pytest tests, and 6 C++20 native tests passed.
- **Remaining blocker:** Blocker A1 (external LLM credentials: `GEMINI_API_KEY` / Cloud or Local model settings / Hermes & ULTRON Engineering Engine provider logins) requires owner-supplied credentials before live cloud E2E execution.


## 2026-11-30 — Phase 2 Integration: Local LLM, CDP Browser Automation, MuJoCo Renderer & Control Center UI/API

### Unified Tools, Control Center APIs & Desktop/Settings UI
- **Targets:** `core/tools/tools.mjs`, `apps/control-center/server/server.mjs`, `apps/control-center/web/index.html`, `apps/control-center/web/app.js`, `package.json`, `tests/self-test.mjs`, `tests/approval-flow.test.mjs`, `MEMORY.md`, `CHANGELOG.md`.
- **Previous state:** `tools.mjs` exposed 25 tools without `browser_*`, `local_llm_status`, or `mujoco_render`; Control Center lacked `/api/providers/probe`, `/api/computer/windows`, `/api/computer/window`, `/api/computer/browser`, and UI panels for local model probing, power/window management, and MuJoCo/browser readiness.
- **Change:**
  - Wired all 8 CDP browser tools (`browser_open`, `browser_navigate`, `browser_snapshot`, `browser_click`, `browser_type`, `browser_screenshot`, `browser_eval`, `browser_close`) with kill-switch guards and audit logging, plus `local_llm_status` and `mujoco_render` (argument-array Python spawn, no shell interpolation) into `core/tools/tools.mjs` (35 tools total).
  - Added `GET /api/providers/probe`, `GET /api/computer/windows`, `POST /api/computer/window`, and `POST /api/computer/browser` (with `verifySameOriginAndJson` and kill-switch enforcement) and extended `GET /api/engine/status` with `localLlm` and `mujoco` in `apps/control-center/server/server.mjs`.
  - Updated `apps/control-center/web/index.html` and `apps/control-center/web/app.js` with "Auto-Detect Local Models" in Settings, Local LLM & MuJoCo rows in Engine Status, and power/battery, window quick-actions, browser status, and MuJoCo readiness in Desktop Control using `esc()`/`textContent`.
  - Updated `package.json` (`check` and `test` scripts), `tests/self-test.mjs`, and `tests/approval-flow.test.mjs`; pulled and smoke-tested `smollm2:135m` on live Ollama `0.40.19`.
- **Why:** Complete end-to-end integration of all four Phase 1 specialist engines into ULTRON's unified tool registry, Control Center API, and web UI.
- **Result:** Verified via `npm.cmd test`, `pytest -v`, `ultron_win_test.exe`, PowerShell AST checks, and live `127.0.0.1:8765` HTTP checks.


## 2026-11-30 — Remote audit, skill approval hardening, and desktop safety

- Audited the live Windows 11 installation against `AGENT_MEMORY.md`, `MEMORY.md`, and the full-operator roadmap.
- Hardened Skill Factory: a successful benchmark now creates a disabled candidate with `pendingActivation=true`; it no longer enables or writes generated instructions into the active skill tree automatically.
- Skill verification now requires an explicit caller-supplied sandbox verification callback. Metadata checks alone are no longer treated as proof that a skill passed validation.
- Updated the Skill Engine UI to label pending candidates and offer explicit owner activation. The activation route requires sandbox and benchmark evidence, records owner activation, and syncs the approved registry with Hermes.
- Removed clipboard capture from the Antigravity automatic perception toolset, consistent with the privacy contract.
- Added a native-window target guard to Antigravity input actions: live typing/key/mouse requires a visible identified foreground HWND; mouse coordinates must stay inside that window; UIA/window actions require a visible identified target. Blocked attempts are audit logged.
- Added/updated regression tests for disabled skill proposals, required sandbox callbacks, blocked clipboard reads, and required target HWNDs.

### Verification and remaining blockers

- Control Center `/api/health` and dashboard root both returned HTTP 200 during the audit.
- Node `npm test` completed with exit code 0, including approval/rollback, agent pipeline, native client, local LLM, and browser CDP suites.
- Antigravity Python tests previously returned 13 passed before the final mandatory-sandbox-callback and target-HWND guard edits. Those last Python edits were not re-run because available system RAM fell to approximately 0.08 GB; re-test them after freeing memory.
- Native C++20 binary is built and its prior native test suite passed, but real desktop capture is still blocked in this session: DXGI returned access denied (0x80070005), GDI BitBlt returned errors 5/6, and the live inventory currently reports foreground HWND 0 with no visible windows.
- The logon task `ULTRON-AI` is Ready and starts the Control Center only. Assistant gateway/24x7 startup is not verified.
- Eight Antigravity council roles are configured, but the selected Local OpenAI config disables runtime subagents. Provider readiness is false because the saved local endpoint `http://127.0.0.1:62621/v1` is unreachable. Ollama was discovered separately at `http://127.0.0.1:11434/v1`; provider/model settings were intentionally left unchanged for owner selection.
- MinGit 2.56.1 is installed, but the ULTRON project root is not a Git repository; no root-level commit/rollback history exists yet.
- Hermes reports `ultron_engineering` MCP enabled. Telegram/WhatsApp remain unconfigured. Persistent Python task-DAG code exists and has tests, but is not yet the Control Center's unified mission scheduler.

No provider credentials, model choice, Windows privilege level, kill-switch state, or external messaging settings were changed.


### Late audit amendment — final local safety edits

- Skill candidates now expose their complete instructions in the dashboard before activation; pending activation requires a browser confirmation after the user reviews them. The UI disables activation if sandbox/benchmark evidence is missing, and the server requires an actual finite numeric benchmark score.
- Antigravity live typing/key/mouse actions now require an active, visible target window; mouse coordinates are constrained to that window. UIA/window actions require a visible target HWND.
- Important limitation: Skill Factory's callback is in-process artifact validation, not an isolated Windows OS sandbox. Its current tests use file inspection and synthetic benchmark callbacks; they do not execute the generated natural-language procedure.
- The Node suite and 13 Python tests passed before these final late edits. Re-run the final Python changes and the final JS changes after freeing memory; latest free-RAM sample was approximately 0.08 GB. Re-test them after freeing memory.


## 2026-11-30 — Ollama Setup & huihui_ai/Qwen3.8-abliterated:27b-q6_K_L Local Brain Integration

### Targets
- `config/qwen38-ultron.Modelfile` (new)
- `scripts/start-ollama.ps1` (new)
- `scripts/start-ultron.ps1`
- `core/orchestrator/agents.mjs`
- `apps/control-center/server/server.mjs`
- `tests/local-llm.test.mjs`
- Local runtime configs outside Git: `%USERPROFILE%\qwen38-ultron.Modelfile`, `%LOCALAPPDATA%\ULTRON\providers.json`, `%LOCALAPPDATA%\hermes\config.yaml`

### Previous state
- `providers.json` pointed to an unreachable test port (`http://127.0.0.1:62621/v1`, model `qwen2.5:1.5b`), Hermes pointed to OpenRouter Claude (`anthropic/claude-opus-4.6`), `agents.mjs` used `fetch()` (subject to Undici's 300s `headersTimeout`) and sent all 35 tool schemas on every local turn, and Ollama v0.40.19 disabled `mmap` on CPU-only loads (`--load-mode none`), causing 24.9 GB CPU allocation failure on the 8 GB RAM host.

### Change
- Installed/verified Ollama v0.40.19 (`127.0.0.1:11434`) with CPU-only, 8 GB RAM user env vars (`OLLAMA_VULKAN=0`, `OLLAMA_IGPU_ENABLE=0`, `GGML_VK_VISIBLE_DEVICES=-1`, `HIP_VISIBLE_DEVICES=-1`, `ROCR_VISIBLE_DEVICES=-1`, `CUDA_VISIBLE_DEVICES=-1`, `OLLAMA_FLASH_ATTENTION=1`, `OLLAMA_KV_CACHE_TYPE=q4_0`, `OLLAMA_CONTEXT_LENGTH=2048`, `OLLAMA_MAX_LOADED_MODELS=1`, `OLLAMA_NUM_PARALLEL=1`, `OLLAMA_LOAD_TIMEOUT=15m`, `OLLAMA_KEEP_ALIVE=60m`, `OLLAMA_HOST=127.0.0.1:11434`).
- Pulled `huihui_ai/Qwen3.8-abliterated:27b-q6_K_L` (25 GB) and created optimized alias `qwen3.8-ultron:latest` using `config/qwen38-ultron.Modelfile` (`num_ctx 2048`, `num_gpu 0`, `num_thread 6`, `use_mmap true`), overriding Ollama's default `--load-mode none` so weights stream via SSD mmap.
- Configured `%LOCALAPPDATA%\ULTRON\providers.json` (`mode: "local"`, `local.apiBase: "http://127.0.0.1:11434/v1"`, `local.model: "qwen3.8-ultron:latest"`) and `%LOCALAPPDATA%\hermes\config.yaml` (`provider: ollama-launch`, `default: qwen3.8-ultron:latest`, `ollama_num_ctx: 2048`, `context_length: 2048`, `request_timeout_seconds: 900`, `reasoning_effort: "none"`, retaining `mcp_servers.ultron_engineering`).
- Updated `core/orchestrator/agents.mjs` to replace `fetch()` with `node:http`/`node:https` `requestJsonPost` (eliminating Undici's 300s headers timeout), raise default `ULTRON_LOCAL_TIMEOUT_MS` to 900s, pass `reasoning_effort: "none"` for local mode (with automatic retry if rejected), and selectively include compacted domain tools only when matched by prompt intent (`selectCompactToolsForPrompt`) alongside concise context (`buildContext`), cutting pure-chat prompt size to ~369 tokens inside `num_ctx 2048`.
- Set `server.requestTimeout` in `apps/control-center/server/server.mjs` (default 1,200,000 ms), added `scripts/start-ollama.ps1`, and wired `scripts/start-ultron.ps1` to ensure Ollama CPU-only startup before launching Control Center.
- Added regression test in `tests/local-llm.test.mjs` covering plain compact local chat without tool bloat and `reasoning_effort` rejection recovery.

### Result & Verification
- `npm.cmd test` (JS syntax check + all 8 Node suites), `pytest` (14/14 Antigravity tests), and PowerShell AST checks across all 9 scripts passed.
- `ultron_agy.cli doctor` reported `operationalReady: true` with `qwen3.8-ultron:latest`.
- `hermes mcp test ultron_engineering` connected and discovered 3 tools (`engineering_status`, `engineering_inspect`, `engineering_propose_changes`).
- Live end-to-end `POST http://127.0.0.1:8765/api/chat` through ULTRON Control Center -> Ollama `qwen3.8-ultron:latest` succeeded with HTTP 200 in 331.2s (`"ULTRON Qwen3.8 brain is online."`).
- Hardware reality note: running the 27B Q6_K_L model (25 GB) on 8 GB RAM via NVMe mmap is inherently slow (~2.8–3.0 tok/s prompt eval, ~7–14s/tok decode); smaller 1.5B–3B models remain recommended when interactive speed is required.


## 2026-11-30 — Optional Mirage vision integration
- Added local Cactus Mirage worker and Node desktop adapter, reusing the existing C++ native screen capture command.
- Added installation and safety documentation. Vision output is non-authoritative and cannot trigger UI actions by itself.
- Validation: `node --check core/desktop/mirage-client.mjs` passed; `python -m py_compile engines/vision/mirage_worker.py` passed. Cactus package installation and live screenshot inference remain pending because the project virtual environment initially reported `No module named pip`.

- Installed `cactus-compute` 4.3.1 in ULTRON's `.venv`; verified a real Mirage inference on the saved desktop image (4.82 s, structured object result). Registered `mirage_analyze_desktop` as an agent tool. Tool-level test confirms registration but reports capture-stage failure in the remote shell due DXGI access denied (0x80070005) and GDI errors 5/6.


## 2026-11-30 — Privileged Operation Audit, Recovery & Brain Graph Overlay

### Change
- Added `core/system/privileged-operations.mjs` to coordinate the allowlisted `restart_spooler` action. It records request and terminal outcome as separate SQLite hash-chain events, captures Broker result and postcondition verification, assigns an operation ID, and stores bounded failure memory.
- Extended the native Broker's Print Spooler flow to capture initial/final state and, on failure after an initially running service, attempt to restore RUNNING and verify that recovery. No blind retry or arbitrary recovery command is permitted.
- Added a separate operational-state overlay to `core/knowledge/system-graph.mjs`, with runtime capability nodes, dependency edges, current component states and a bounded recent-operation history.
- Added `GET /api/bridges/operations`; expanded `GET /api/bridges/status` to refresh live Broker, Companion, audit, recovery and graph-sync status.
- Added Control Center fields for audit-chain integrity, recovery state, Brain Graph runtime statuses and recent privileged operations.
- Added `tests/privileged-operations.test.mjs` and registered it in `npm test`.
- Updated `docs/ULTRON_PRIVILEGED_DESKTOP_BRIDGES.md` with the audit, recovery, graph overlay and deployment model.

### Verification
- `node tests/privileged-operations.test.mjs`: PASS (request/success audit, simulated failure audit, simulated restoration, hash-chain integrity and graph dependency/status persistence).
- `node tests/system-graph.test.mjs`: PASS (112 indexed files, 26 groups, 57 dependency groups/edges, 126 imports, 50 capabilities).
- `node tests/system-bridge.test.mjs`: PASS for structural integration; live Broker state was disconnected during the secure rebuild window.
- PowerShell installer parser: PASS.
- Native Broker C++ rebuild: PASS after stopping the running service so the linker could replace the executable.

### Deployment/security status
- Identified that the previous LocalSystem image was under the user-writable project build folder. Updated installer to copy the image into Program Files, verify SHA-256, and apply an ACL granting SYSTEM/Administrators full control and BUILTIN\\Users read/execute only.
- **Pending owner UAC approval:** the current Remote Desktop Commander shell is Medium Integrity; the updated installer cannot be run from it. The old service was stopped for the native rebuild and has not yet been reinstalled from the protected Program Files path. Do not report the live Broker as running until the owner runs the installer elevated and a pipe/status check passes.


### Final deployment amendment — 2026-11-30
- Corrected the installer after the first elevated attempt exposed an `icacls` syntax error: `/setowner` must be invoked separately from `/grant` and `/inheritance`. The installer now removes any explicit client-user grant, validates directory and executable ACLs/owner, verifies SHA-256, then updates and starts the service.
- Successfully installed the Broker image at `C:\\Program Files\\ULTRON\\PrivilegedBroker\\ultron_privileged_broker.exe`. Verified hash matches the build output; owner is BUILTIN\\Administrators; directory and executable ACLs grant SYSTEM/Administrators full control and BUILTIN\\Users read/execute only.
- Windows service verified `Running`, `Auto`, `LocalSystem`; Named Pipe status reports `clientAuthorized:true`.
- Restarted Control Center and watchdog. Live `GET /api/bridges/status` now reports Broker connected, companion running, graph operational nodes for Broker/Audit/Recovery/Graph Sync/Companion, and dependency edges. Audit hash-chain validity is true.
- Recovery hardening: a lost pipe response after dispatch is treated as an unknown outcome and marks `manual_review_required`; a later verified success clears stale recovery state. The UI shows manual-review warnings.
- Test verification after these changes: privileged-operation regression (8 audit records across success/failure/unknown/recovery-clear; valid hash chain), System Brain Graph test, System Bridge integration test, and syntax checks passed. The test run confirmed the Bridge reports Broker connected after deployment.
- Current privileged-operation history has no new action entries yet because no further mutating action has been issued through the new coordinator after deployment. The global audit chain remains valid.


### Recovery and maintenance hardening amendment — 2026-11-30
- Recovery coordinator now treats a lost Broker pipe response after dispatch as an unknown outcome and marks `manual_review_required`; it never blindly retries. A subsequent verified success clears the stale recovery warning and updates the Brain Graph.
- Expanded regression test now covers success, a failed restart with successful restoration, an unknown outcome requiring manual review, and a later verified success clearing that warning. It verifies the SHA-256 audit chain and runtime dependency edges.
- Updated the uninstall script to stop/delete the service, wait for Service Control Manager deletion, then remove the protected Program Files binary and registry SID key.
- Rechecked PowerShell AST parsing for install and uninstall scripts; both passed.
- Latest verification: privileged operation, System Brain Graph, System Bridge and System Mission Runtime suites passed individually. Live Control Center health, Broker pipe identity/SID, audit integrity, component statuses and UI feature markers were verified after the final server restart.


### Windows orchestration and typed Broker update — 2026-11-30
- Local tool routing now expands Bengali/Banglish desktop, app launch, audio, browser, file, memory, mission and service vocabulary. Regression coverage includes “নোটপ্যাড খোলো”, “পিসির সাউন্ড কমাও”, “pc er sound komao”, and “সার্ভিসের অবস্থা দেখাও”.
- Added a dedicated `windows_agent` DAG node to detected Windows/desktop tasks. It is wired into the persistent mission pipeline between research and execute, captures tool evidence in checkpoints, and is included in review/verification/synthesis.
- Replaced placeholder mission resume with `resumePersistedMission`: standard persisted multi-agent tasks re-enter the original run pipeline using saved checkpoints; supported custom DAG roles execute with their role-specific tool allowlists. Unsupported roles and non-idempotent interrupted steps are not blindly replayed.
- Broker now supports allowlisted read-only service queries for Spooler, BITS, W32Time, Dnscache, EventLog, MpsSvc and WinDefend; owner-confirmed restart is limited to Spooler, BITS and W32Time. Added API `POST /api/bridges/service` and Control Center service selector/actions. Arbitrary service names, shell, registry writes, Defender/Firewall mutations, UAC bypass and unrestricted file writes remain unavailable.
- Rebuilt and reinstalled protected LocalSystem Broker. Service is Running/Automatic/LocalSystem, build and Program Files SHA-256 hashes match, and live pipe reports status/query/restart typed actions. Direct pipe queries returned BITS STOPPED and WinDefend RUNNING with verified postconditions.
- Control Center restarted. Live API health passed; Broker connected and SID-authorized, Desktop Companion running, Brain Graph reports five operational components; service query through the API generated verified audit records and the hash chain remained valid. Restart without owner confirmation was rejected with HTTP 400.
- Startup task `ULTRON-AI` re-registered with interactive/limited user token, valid `-NoBrowser -WithWatchdog` arguments and project-root WorkingDirectory. This intentionally remains non-elevated; the Broker service holds the separate privilege boundary.
- Targeted test results: Bengali/Banglish + Windows Agent + persisted resume pipeline passed; privileged operation tests passed with query/restart allowlist, explicit confirmation, manual-review and audit-chain assertions. Full `npm test` is still running at the time of this note; its final result is not yet recorded.


### Final validation — 2026-11-30
- Full `npm test` log completed through every configured stage: self-test, memory, DPAPI, approval, Bengali/Banglish + Windows Agent + mission resume, native client, local LLM, browser automation, system mission runtime, system graph, system bridge and privileged operations. Every stage emitted its PASS result.
- Final live UI/API check: service selector/query/restart elements are served; `executeTool('privileged_service_query')` returned WinDefend RUNNING with verified postcondition; audit chain remained valid.
- Final runtime state: Control Center health OK; Companion running; Broker Running/Automatic/LocalSystem; client SID authorized; installed binary hash matches build.


## 2026-11-30 — Adaptive Recovery and Self-Improvement
- Expanded mission recovery from 4 to 8 bounded retries (runtime-limited, idempotent actions only); the loop chooses untried strategies based on persisted success rates.
- Added persistent learned recovery strategies with basic security-boundary validation; learned strategies return to the candidate catalog and their outcomes are measured like built-in strategies.
- Extended Bengali/Banglish local tool routing for natural-language self-edit and never-give-up requests.
- Added an adaptive recovery unit/integration test that exhausts the built-in methods, learns a new method, and verifies the mission completes with a recorded success rate.
- Added a separate read-only review pass for ULTRON self-improvement, one repair/re-review cycle, reviewer mutation detection, and memory gates for code/review execution.
- Self-improvement remains sandbox-only and stages changes for owner approval. ChatGPT handoff opens a sanitized packet in Notepad and ChatGPT; automatic submission/reply parsing is not implemented.
- Added docs/ULTRON_ADAPTIVE_RECOVERY_SELF_IMPROVEMENT.md. Full self-edit runtime not exercised because free RAM was below the 1 GB launch threshold.


## 2026-11-30 — ULTRON identity, Brain dispatch security, and runtime audit

- Identity: unified the Control Center engine label, Engineering Engine docs, tool descriptions, orchestration prompts, source tags, roadmap and project guidance under ULTRON / ULTRON Engineering Engine. The upstream executable remains in its vendor-managed user-profile path; it was not renamed or moved because that would break the installed runtime.
- Tool-dispatch security: enforced the current turn/role's offered-tool allowlist for native tool_calls, XML tool_call/function tags, fenced JSON and bare-JSON fallback parsing. Regression assertions prove an unoffered Windows system action is rejected while an offered tool remains callable.
- External review boundary: removed externalReview from the model-facing self_improvement_propose schema. The helper requires separate owner-consent state, and the model tool dispatcher never supplies that consent. A model cannot authorize sending source code outside ULTRON.
- Prompt correctness: repaired double-escaped newline sequences in orchestration/review/repair prompts and CR/LF normalization in adaptive recovery.
- Engineering runtime path: corrected the child-process PATH entry for the Node.js installation directory; added a regression assertion that the actual Node installation directory survives environment sanitization.
- Verification: npm.cmd test completed with exit code 0 across all 15 configured Node test stages (self-test, memory, DPAPI, approval/rollback, adaptive recovery, agent pipeline, native client, local LLM, browser CDP, mission runtime, System Brain Graph, bridges, privileged operations, macro optimizer and hybrid streamer). After the final PATH correction, node --check passed for the bridge and self-test, and a focused runtime assertion confirmed the Node.js PATH entry.
- Live runtime: Control Center /api/health returned ok:true; kill-switch is inactive; the complete SQLite audit chain is valid (36 entries at final live check). Earlier bridge snapshot showed the privileged Broker connected/authorized and Desktop Companion running. The Git working tree has 18 modified tracked files; git diff --check was clean at the final check after trailing whitespace cleanup. No commit was created during this audit.
- Limitations: a fresh large-local-model diagnostic produced no persisted assistant response; Ollama's active-model list was empty at the time. Do not claim fresh model inference is verified. Free RAM fell to roughly 0.15 GB after tests, so no second large-model inference or full benchmark was attempted. The last Engineering Engine self-edit attempt remains blocked by missing provider authentication.
- Reload: source changes are saved, but the existing Control Center Node process was not restarted. The UI is served from disk, but server-side parser changes require a safe normal-user restart before they are live. No elevated restart or provider change was attempted.


## 2026-11-30 — Lifecycle and runtime verification follow-up
- Safely reloaded the Control Center as the normal user after confirming the expected process identity and an idle operation queue. Broker, Desktop Companion, native agent, audit chain and kill-switch were rechecked after restart.
- Hardened scripts/stop-ultron.ps1 with same-user/process-identity verification, cooperative watchdog shutdown and explicit exit verification. Added scripts/restart-ultron.ps1 with no-active-work preflight and post-restart health checks.
- Refreshed the System Brain Graph to 132 files, 30 groups, 66 subsystem dependencies, 185 imports and 56 capabilities. Graph, agent-pipeline, self-test, syntax and PowerShell parser checks passed; the full test suite was not rerun after these final lifecycle changes.
- Verified direct Ollama generation with the small installed smollm2:135m model only. The configured 24.1 GB model and the complete ULTRON chat path remain unverified on this 7.33 GB RAM machine. Engineering Engine self-improvement still requires owner-selected/authenticated provider credentials. No model/provider settings were changed.
- Working tree remains intentionally uncommitted; unrelated untracked voice work was not modified.


### Restart wrapper end-to-end verification — 2026-11-30
- Executed scripts/restart-ultron.ps1 successfully. It stopped old PID 11428 and launched PID 21140; watchdog PID 20452 is running.
- Live verification: runtime healthy, Broker connected/authorized, Desktop Companion running, native agent running, zero reconciliation items, audit valid (47 entries), kill-switch inactive.
- Live Brain Graph: 132 files, 30 subsystem groups, 66 dependencies, 185 imports, 56 capabilities. Saved model/provider settings were unchanged.


### Host memory-pressure finding — 2026-11-30
- Final runtime health later reported degraded with only ~0.12–0.42 GB free RAM. Read-only inspection identified an idle ULTRON-managed llama-server.exe PID 9892 on 127.0.0.1:8080 (~2.81 GB working set); saved provider uses Ollama 11434 and no clients were connected.
- Normal same-user Stop-Process returned Access Denied. Process and PID file were preserved; no UAC bypass or forced termination was used. Other live runtime components remained connected/healthy, but overall health must remain reported as degraded until RAM pressure clears.


## 2026-12-01 — Universal 2D Desktop App Control
- **Change:** Added `ultron-core/ultron-app-adapters/desktop-control.mjs` and registered the `desktop_app_control` tool in the unified tool registry. A caller can inspect UIA, read text, capture a target window, invoke/toggle/select/expand/set text, focus/restore/minimize/maximize, type, send allowlisted shortcuts or use bounded mouse input against one verified HWND.
- **Application coverage:** Extended the shared app profile registry with Chrome, Firefox, Word, Excel, PowerPoint, Paint, Calculator and VLC. Other visible apps can use the same generic controller by supplying a unique `targetHwnd`; ambiguous matches are rejected.
- **Reliability:** Added strict target/app identity matching, minimized-window rejection, explicit action-purpose validation, common navigation shortcuts, post-action window/foreground sampling and optional text readback. `verified` is true only when a requested text/value postcondition is actually read back; a click is not treated as proof of an effect.
- **Tests:** Added `ultron-tests/desktop-app-control.test.mjs` and included it in `npm test` and `npm run check`. Full `npm.cmd test` completed with exit code 0, including existing UIA/PrintWindow, Notepad/Explorer/Edge/Settings adapter, HostAgent/Hybrid UIA/Screen/SendInput and all configured Node regression tests.
- **Live smoke test:** Read-only inspection of `ULTRON - File Explorer` (HWND 592676) succeeded; UIA returned 23 nodes. No live click, typing or mouse action was sent during the smoke test.
- **Backup:** Pre-edit copies of `adapters.mjs`, `tools.mjs`, `package.json` and `self-test.mjs` are stored under `ultron-backups/before-2d-app-control-20261201/`.
- **Limitations:** This enables broad 2D GUI control but does not guarantee every app exposes a usable UIA tree. Custom canvas surfaces still require screenshot-based visual fallback or app-specific APIs. 3D perception/game intelligence remains out of scope for this phase.



## 2026-12-01 — 2D App Control hardening and native capture verification
- Added universal `desktop_app_control` request validation and run path to the unified tool registry. The live tool registry now reports 14 registered app profiles with generic control enabled; arbitrary visible applications can also be targeted by exact HWND.
- Added an end-to-end HostAgent test for generic HWND inspection and UIA invoke, in addition to the request-validation test. Updated the WinForms test fixture to call `SetProcessDPIAware()`: its prior `PointToScreen()` values were DPI-virtualized and did not match physical `GetWindowRect`/SendInput coordinates. The corrected isolated test delivered 10 drag moves and reached score 10.
- Fixed native capture semantics in `dxgi_capture.cpp`: DXGI, GDI and PrintWindow must pass pixel-content validation before returning `ok=true`; blank/flat frames now fail explicitly rather than being sent downstream as valid screenshots. Mirage desktop capture now retries foreground HWND PrintWindow when the desktop frame is unverified.
- Rebuilt `ultron_win_agent.exe` and `ultron_win_test.exe` from the existing C++20 CMake build. Native build exit 0; native C++ test exit 0. Full `npm.cmd test` exit 0 after the DPI-aware test fixture update. The final full-suite Hybrid HostAgent run safely skipped live drag when foreground could not be established; the isolated interactive test verified actual drag and score.
- After restart, Control Center health endpoint returned `ok=true`; watchdog was running. Direct registry check found `desktop_app_control` registered; app list returned 14 profiles; live Explorer inspection at HWND 592676 returned 23 UIA nodes.
- Logs: `ultron-logs/archive/2d-app-control-capture-build.log`, `2d-app-control-native-test-final.log`, `2d-app-control-npm-test-final.log`, `hybrid-hostagent-final.log`.
- No model/provider configuration was changed. No 3D/game-specific intelligence was added in this phase.


## 2026-12-05 — ULTRON V2 single-brain alignment and CI repair

- Fixed the malformed specialist-provider object closure in `providers.mjs` that caused the Windows Node syntax check to fail.
- Made the MuJoCo Windows-only backend guard test skip on non-Windows runners; the latest Linux MuJoCo CI job passed after this change.
- Corrected the Memory Gateway duplicate export detected by the next Windows CI run.
- Removed the provisional async worker-actor implementation and restored the single sequential Mission Supervisor budget (`maxSubagents: 1`). Parallel local LLM worker execution is intentionally not part of the 8 GB single-brain target.
- Standardized local specialist roles to one canonical Brain Model. Fast/deep are prompt/reasoning modes over the same model. Removed separate fast/analysis model inputs from Control Center settings, removed per-role local model overrides from the persisted provider configuration, and disabled automatic switching/download fallback when the selected model does not fit.
- Reused Ollama's existing `OLLAMA_MAX_LOADED_MODELS=1` and `OLLAMA_NUM_PARALLEL=1` startup limits; added stale resident model reconciliation before local inference.
- Added a validated live remaining-DAG re-planning hook for safe idempotent L0/L1 analysis work. It remains a prototype until failure-injection tests and real acceptance pass.
- Excluded background PiP/virtual desktop by owner decision. ULTRON continues to operate in the logged-in interactive Windows session through one Desktop Actor.
- Updated README, local LLM guide, full operator architecture, owner agent contract and V2 roadmap to reflect the single-brain design.
- Validation status at commit time: CI caught and led to fixes for the provider syntax issue and duplicate export; final integrated test suite is still pending. Do not report V2 as complete until the Windows build, JavaScript/Python/native suites and real desktop acceptance pass.


## 2026-12-05 — Windows native build and DPAPI CI diagnosis

- The Windows CI run after the WASAPI UUID change compiled all native C++20 targets and passed the native C++ test executable. The Linux OSMesa MuJoCo suite also passed.
- The Windows run passed Python compile and Antigravity integration tests. The JavaScript suite passed the single-brain specialist and live re-planner tests, then stopped in the DPAPI integration test because the hosted runner could not load `Microsoft.PowerShell.Security`.
- Updated the DPAPI integration test to report an explicit SKIP when that PowerShell security module is unavailable. Production secret storage remains Windows DPAPI-only; no plaintext fallback was added. The owner's actual Windows installation must still run and pass the DPAPI round-trip test.
- Next validation must rerun the full Windows CI after this test adjustment; do not mark the suite green until the new run completes.


## 2026-12-05 — Single-Brain operating constitution and modality policy

- Added a versioned ULTRON Operating Constitution and applied it to the primary assistant and sequential specialist mission turns. It defines stable identity, decision priorities, observe-plan-act-verify checkpoints, permission boundaries, evidence handling, recovery and verified learning. It describes an engineering policy/state model, not consciousness.
- Updated assistant memory context to expose memory verification state and confidence, filter rejected/superseded records, and include related memory triples as context rather than authorization.
- Disabled default Ollama embedding-model selection. FTS5 plus bilingual lexical/character n-gram retrieval and SQLite relationship triples remain the default; vector embeddings require an explicitly configured embedding model.
- Disabled default Mirage auxiliary vision inference/download. Cached auxiliary use and first-time download require separate explicit environment opt-ins.
- Disabled default faster-whisper STT model loading/download. Windows SAPI fallback remains for supported English modes; Bengali/mixed-language local Whisper STT requires explicit `ULTRON_ENABLE_AUXILIARY_STT_MODEL=1`.
- Updated Control Center and native desktop UI messaging so all local roles clearly share one Brain Model and optional modality-specific model downloads are identified as auxiliary.
- Added Windows CI regression coverage for Mirage and Whisper no-download defaults. CI results are pending; real interactive Windows acceptance and owner-host DPAPI round-trip remain required.

## 2026-12-05 — Persistent Highest-privilege startup policy

- Replaced the optional startup privilege selector with a single owner-session policy: the `ULTRON-AI` and `ULTRON-AI-Restart` scheduled tasks are registered for the same interactive Windows user at `RunLevel Highest`.
- Startup registration requests standard Windows UAC consent when it is not already elevated, preserves the original caller SID, and refuses to register ULTRON under a different administrator account.
- Registration and launch both require the same owner account to belong to the local Administrators group; Highest alone cannot elevate a standard account. The launcher validates both startup and restart tasks for the same user SID, `Interactive` logon type and `Highest` run level before using them.
- Guarded restart now validates the same-user SID and Highest restart task, verifies that the restarted API becomes freshly healthy, and uses a same-SID UAC fallback when the persistent restart task is invalid.
- Added `launch-ultron.ps1`: it verifies task identity, `Highest` run level and start action; repairs a missing/misconfigured task through the normal UAC flow; then launches ULTRON through the elevated scheduled task or current elevated owner session.
- Updated `ULTRON.bat` to use the verified launcher and added `verify-admin-startup.ps1` to inspect both tasks and the separate LocalSystem Broker service.
- Added `admin-startup-policy.test.mjs` and integrated it into `npm run check`, `npm test` and `npm run test:v2`. The regression test also asserts the privileged Broker allowlist and owner-confirmation gate remain present.
- UAC, secure desktop and explicit owner confirmation remain enabled. A standard Windows account is not promoted; the same owner account must already be a member of Administrators. The separate LocalSystem Broker remains independently installed and narrowly allowlisted.
- Updated README, Windows install guide and Bengali quick-start guide. Hosted CI and live owner-PC verification are pending; no claim is made that the user's scheduled tasks or Broker have already been changed.
- Fixed live Linux bridge route's missing `executeLinuxSystemAction` import. Corrected Normal-mode custom `cwd` confinement to require a path inside the selected project workspace; dry-run app/process/package/CLI actions are classified as L0 so they return without launching or installing. Updated policy and integration tests whose shell-approval expectations no longer matched the safe-shell policy. Validation: full `npm test` passed on the Linux host; no packages or models were installed.

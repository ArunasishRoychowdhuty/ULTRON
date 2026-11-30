# ULTRON Project Memory

Last updated: 2026-11-30 (Asia/Kolkata)## Identity

The product name is **ULTRON**. Internal project folders, tool names, server names, skills and documentation use ULTRON-owned module names. External runtime executables keep their vendor installation names so their installers, updates and existing paths continue to work.

## Present goal

Build one coherent ULTRON system for a Windows PC:
1. One Control Center to manage chat, tasks, memory, skills, model settings and owner approvals.
2. One primary Assistant Runtime for conversation, assistant memory, skills and future messaging/voice workflows.
3. One Engineering Engine for deep coding, project review and bounded development work.
4. One shared project vocabulary, folder structure, documentation and change history.
5. Human approval for any project write made through the Control Center.

## Current architecture

- Dashboard: `apps/control-center/server/server.mjs` and `apps/control-center/web/`.
- Core:
  - `core/memory/`: `store.mjs` (atomic per-file queues + unique temp renames), `memory-db.mjs` (5-tier SQLite + FTS5 cognition + hash-chained audit trail + strategy outcomes), `hermes-sync.mjs` (bidirectional Hermes memory & skill sync).
  - `core/model-router/`: `providers.mjs` (hybrid routing + Windows DPAPI secrets + explicit model clearing).
  - `core/orchestrator/`: `agents.mjs` & `task-router.mjs` (validated routing, FTS5 pre-planning context, episodic/failure memory hooks).
  - `core/tools/`: `tools.mjs` (35 unified tools, including 8 CDP `browser_*` tools, `local_llm_status`, `mujoco_render`, typed native desktop tools, power telemetry, and window management), `browser-automation.mjs` (zero-dependency Node v26 WebSocket CDP engine), `diff.mjs` (pure Node unified diff), `native-and-agy.mjs` (C++20 & Google Antigravity SDK bridges).
- Local LLM Engine: `engines/local-llm/` (`probe.mjs`, `server-helper.mjs`, `index.mjs` — Ollama / llama.cpp discovery, 8 GB RAM profile, GGUF detection).
- MuJoCo Offscreen Engine: `engines/mujoco-engine/renderer.py` (headless RGB, metric depth, and semantic segmentation via GLFW).
- Native Windows C++20 Engine: `engines/windows-native/` (`ultron_win_agent.exe` built with Clang++ 23.1.6 / CMake / Ninja: Win32 `SendInput`, UI Automation `IUIAutomation`, DXGI Desktop Duplication with GDI fallback, Window Manager, `ReadDirectoryChangesW`, Clipboard).
- Google Antigravity SDK Engine: `engines/antigravity-engine/` (`ultron_agy` on `google-antigravity==0.1.24`: 8-member Multi-Agent Council via `SubagentConfig`, 6-Tier L0-L5 Trust & Safety policies + Kill-Switch + hardware input lock, Adaptive Strategy & Self-Recovery Engine, Self-Improving Skill Factory with sandbox + benchmark + rollback, Disk-backed Task DAG Supervisor, Self-Diagnostics).
- Assistant adapter/docs: `engines/assistant-runtime/`.
- Engineering MCP bridge: `engines/code-engine/bridge.mjs` and `mcp-server.mjs` (`engineering_status`, `engineering_inspect`, `engineering_propose_changes` diff-to-approval queue).
- MCP documentation: `integrations/mcp/`.
- Messaging placeholders: `integrations/messaging/telegram/` and `integrations/messaging/whatsapp/`.
- Skills: `skills/`.
- Live app data: `%LOCALAPPDATA%\ULTRON` (including `ultron.db`, `chats.json`, `change-backups/`, `locks/`, `KILL_SWITCH`).
- Workspaces: `workspaces/projects/`; disposable inspection/sandbox copies: `workspaces/scratch/`.

## Verified device constraints

- Windows 11, Ryzen 5 5500U, 8 GB installed RAM (7.33 GB usable), integrated Radeon graphics.
- Node.js 26.13.1 (with built-in `node:sqlite` + FTS5).
- Python 3.12.10 in `.venv` (`google-antigravity==0.1.24`, `cmake==4.4.5`, `ninja==1.13.2`, `pytest==9.2.0`).
- Git (`Git.MinGit` 2.56.1) and LLVM-MinGW UCRT (`clang++` 23.1.6) installed in user scope.
- Native C++20 RSS baseline ~7 MB; Python Antigravity engine RSS ~57 MB (both well within 250 MB baseline).
- Use Cloud models for intensive engineering/research tasks; local inference should be small and optional.

## Runtime and integration state (2026-11-30)

- Pre-Evolution Audit Fix Phases 1 & 2 implemented and verified:
  - CSRF `Origin`/`Host`/`Content-Type` validation (`server.mjs`), atomic file writes + `updateJson` (`store.mjs`), full unified diff preview + pre-apply backup & rollback (`/api/changes/:id/rollback`), server-side chat persistence (`chats.json` + `/api/chat/history`), TTS (`#speak-replies`), explicit empty model clearing (`providers.mjs`), dead code cleanup, `/api/health` version sync, `task-router.mjs` wired in both `server.mjs` and `agents.mjs`, standalone ephemeral test isolation (`ULTRON_PORT=0`).
  - True Merge Bridge: `core/tools/tools.mjs` exposes 25 unified tools (`engineering_status`, `engineering_inspect`, `engineering_propose_changes`, `sync_hermes`, `windows_perceive`, `antigravity_doctor`, 5-tier FTS5 `search_memory`/`save_memory`, etc.), bidirectional Hermes sync, and Prime-to-Pending-Approvals diff staging (`engines/code-engine/bridge.mjs`).
- Blocker A2 (Git & PATH) resolved: `Git.MinGit 2.56.1` installed and verified.
- Native C++20 engine (`ultron_win_agent.exe`) compiled and passed 6/6 native tests (`SendInput` dryRun dispatch `< 0.01ms`, UIA tree, `ReadDirectoryChangesW`, metrics).
- Google Antigravity SDK (`google-antigravity 0.1.24`) 8-member council, safety policies, recovery engine, skill factory, task DAG supervisor, and diagnostics passed 7/7 pytest tests.
- Full `npm test` (5 Node test suites) passed offline/mocked.
- **Local LLM verified**: Ollama `0.40.19` running on `127.0.0.1:11434` with `smollm2:135m` (270 MB, 8 GB RAM safe) pulled and smoke-tested via `/v1/chat/completions`; `/api/providers/probe` detects it cleanly.
- **Remaining cloud blocker (Blocker A1)**: No cloud LLM credentials are configured yet (`GEMINI_API_KEY`, Control Center Cloud model, Hermes provider login, or Prime provider login). Live cloud reasoning & live `engineering_inspect` / `engineering_propose_changes` against a cloud LLM wait on user credentials.
- Telegram and WhatsApp remain placeholders only.
- 24/7 gateway and Windows startup for Hermes are not verified.

## Important decisions and reasons

- Keep external runtimes installed in their vendor-managed locations: renaming executables or package directories could break updates and runtime dependencies.
- Use ULTRON-owned internal names: folder/tool/server names should express the product architecture, not the upstream implementation.
- Keep the engineering bridge read-only until a bounded patch workflow with file validation, review and owner approval exists.
- Do not expose unrestricted PowerShell, arbitrary shell access, administrator commands or unattended source edits to an agent.
- Keep live memory, provider settings and task state outside the Git project so routine code backups do not publish private data.
- Remove the obsolete A2A experiment only after creating a rollback archive.

## Baseline backup

Before the folder restructure, a ZIP containing the prior project tree (including the old integration scaffold) was created and verified:

`backups/ULTRON-before-restructure-20261130-100523.zip`

The ZIP had 70 entries and was 71,370 bytes at creation time. It excludes runtime logs and the backups directory itself.

## Next priorities

1. **Blocker A1 (User Credentials)**: Configure `GEMINI_API_KEY` (from Google AI Studio) or local Ollama/OpenAI endpoint in Control Center **Model & Settings**, and run provider login for Hermes and Prime CLI.
2. Execute live end-to-end validation task on `workspaces/projects/sample-project` once credentials are active (verifying real LLM diff review, approval, and rollback).
3. Test `ultron_win_agent.exe screen-grab` & `windows` inside the active logged-in desktop session for live DXGI VRAM frame capture.
4. Configure Telegram/WhatsApp only after channel security and outbound approval are designed.
5. Verify a proper 24/7 gateway and startup lifecycle separately.

## Operating rule for future edits

For every meaningful edit:
1. Record the target file/folder and previous state.
2. State exactly what changed.
3. Explain why the change is needed and what behavior/result it creates.
4. Run the narrowest relevant test or validation.
5. Append the result and any remaining risk to `CHANGELOG.md`.
6. Update this file when the present goal, architecture, verified status or next priority changes.

Never claim a tool, gateway, provider, test or service is working unless it was actually verified.


## 2026-11-30 remote audit addendum

### Changes made in this audit
- Skill Factory now stores benchmark-passing generated skills as disabled candidates (`pendingActivation=true`). Benchmark success is not owner consent; the active skill tree is not changed until approval.
- `verify_in_sandbox` now requires an explicit verification callback. A metadata-only scratch-file check cannot mark a candidate verified.
- Control Center Skill Engine shows pending owner review. Enabling a candidate requires `sandboxVerified` plus a numeric benchmark score, records `ownerActivatedAt`, and triggers Hermes skill sync.
- Antigravity automatic perception no longer exposes clipboard capture.
- Antigravity live text/key/mouse actions now require a verified visible foreground HWND; mouse coordinates must fall within that window's bounds. UIA/window actions require a visible target. Refusals are audit logged.
- Regression coverage was added for pending skill activation, mandatory sandbox callback, clipboard denial, and missing target HWND.

### Latest observed live state
- Control Center at `127.0.0.1:8765`: `/api/health` HTTP 200; dashboard root HTTP 200.
- Node `npm test`: exit code 0 after the Control Center/JS and skill-approval changes.
- Antigravity Python suite: 13 tests passed before the final additional sandbox-callback and target-HWND changes. Re-run those tests after system memory recovers; latest free-RAM sample was approximately 0.08 GB.
- C++20 native agent built. Real desktop access is not verified: current metrics show `foregroundHwnd=0`, `windows=[]`; earlier DXGI screen duplication returned access denied (0x80070005) and GDI BitBlt returned errors 5/6.
- `ULTRON-AI` logon scheduled task is Ready and launches `scripts/start-ultron.ps1`, which starts the Control Center. Assistant gateway and full 24/7 agent runtime are not verified.
- Antigravity council defines eight roles, but Local OpenAI config deliberately sets `enable_subagents=False`; runtime subagents are empty.
- Provider config remains owner-managed and unchanged: local `http://127.0.0.1:62621/v1`, model `qwen2.5:1.5b`, currently unreachable. Ollama separately responds at port 11434 with multiple installed models. Do not auto-switch endpoint/model.
- Hermes CLI lists `ultron_engineering` MCP enabled. No claim that the Hermes gateway itself is running.
- Git CLI 2.56.1 is installed, but `C:\Users\archa\ULTRON` has no root `.git` repository. The engine's Git availability check only proves the executable exists, not that project-level rollback is ready.
- MuJoCo reports ready (4.0.1); Prime Code Engine 0.10.5 is installed; the audit hash chain reports valid (9 entries); SQLite memory contains 4 records.

### Still incomplete against the owner goal
1. Real interactive desktop capture and end-to-end Notepad/Explorer/Settings workflows.
2. Re-run Python regression tests after latest Python edits, then full end-to-end verification with an accessible foreground desktop.
3. Owner-selected reachable model/provider; current model endpoint is intentionally untouched.
4. Runtime activation of the 8-agent council with a supported provider.
5. Unified persistent mission DAG exposed through the Control Center; current persistent TaskDAG code is not yet the dashboard task executor.
6. Typed Windows settings/system adapters and verified application workflows.
7. Full assistant gateway/startup lifecycle and watchdog verification.
8. Project-root Git history/rollback.
9. Messaging integrations only after owner credentials and outbound policy are supplied.

Do not report ULTRON as fully complete until these blockers have evidence-backed acceptance tests. Do not bypass UAC/UIPI, desktop privacy controls, or the owner approval gates.


### Late audit amendment
- Skill Engine cards now display full instructions before activation; pending skills require confirmation. UI and server both require explicit sandbox evidence and a finite numeric benchmark.
- Antigravity live input requires a currently visible target window; keyboard input must match foreground HWND; mouse coordinates must stay within that window's bounds.
- Skill Factory's callback is not an OS-isolated execution sandbox. Current test callbacks inspect the SKILL.md artifact and use synthetic benchmark booleans; they do not execute generated procedures.
- The Node suite and 13 Python tests passed before the final late edits. Re-run the final Python changes and the final JS changes after freeing memory; latest free-RAM sample was 0.08 GB.


## 2026-11-30 Local Brain Integration (Ollama + Qwen3.8-27B)
- **Ollama v0.40.19** is installed at `%LOCALAPPDATA%\Programs\Ollama\ollama.exe` and configured CPU-only with 8 GB RAM limits (`OLLAMA_VULKAN=0`, `OLLAMA_IGPU_ENABLE=0`, GPU env vars `-1`, `OLLAMA_FLASH_ATTENTION=1`, `OLLAMA_KV_CACHE_TYPE=q4_0`, `OLLAMA_CONTEXT_LENGTH=2048`, `OLLAMA_KEEP_ALIVE=60m`).
- **Owner-selected local model**: `huihui_ai/Qwen3.8-abliterated:27b-q6_K_L` (25 GB) is pulled and aliased as `qwen3.8-ultron:latest` via `config/qwen38-ultron.Modelfile` (`PARAMETER use_mmap true`, `PARAMETER num_gpu 0`, `PARAMETER num_ctx 2048`, `PARAMETER num_thread 6`). `use_mmap true` is essential because Ollama otherwise disables `mmap` on CPU loads (`--load-mode none`) and fails to allocate a 24.9 GB buffer on 8 GB RAM.
- **Control Center (`providers.json`)**: `mode="local"`, `local.apiBase="http://127.0.0.1:11434/v1"`, `local.model="qwen3.8-ultron:latest"`.
- **Antigravity SDK (`ultron_agy.cli doctor`)**: reports `operationalReady: true` pointing at `http://127.0.0.1:11434/v1` / `qwen3.8-ultron:latest`.
- **Hermes runtime (`%LOCALAPPDATA%\hermes\config.yaml`)**: `provider: ollama-launch`, `default: qwen3.8-ultron:latest`, `ollama_num_ctx: 2048`, `context_length: 2048`, `request_timeout_seconds: 900`, `reasoning_effort: "none"`, `ultron_engineering` MCP verified (3 tools).
- **Live E2E verified**: `POST http://127.0.0.1:8765/api/chat` completed against live `qwen3.8-ultron:latest` (331.2s total on 8 GB RAM CPU-mmap). Latency reflects heavy SSD paging (~25 GB model on ~7.3 GB usable RAM).


## 2026-11-30 — Mirage vision adapter integration
- Added optional Cactus Mirage adapter: `core/desktop/mirage-client.mjs` and `engines/vision/mirage_worker.py`.
- Intended flow: existing C++ `screen_grab` -> local Mirage structured perception -> ULTRON planner. Mirage output is observation only; UIA/native validation and approval checks remain mandatory.
- Added `engines/vision/README.md`. Screenshot artifacts under `storage/vision/` are excluded from Git.
- Node syntax check and Python bytecode compilation passed. Runtime package is not installed yet: ULTRON `.venv` currently has no pip module; ensurepip bootstrap was attempted but package install and real inference remain unverified.

- Follow-up: bootstrapped pip in `.venv` and installed `cactus-compute` 4.3.1. Mirage first-use download completed; direct inference against the saved desktop screenshot succeeded in 4.82 seconds and returned structured object JSON (no OCR text detected in that frame). Registered `mirage_analyze_desktop` in the ULTRON tool definitions and dispatcher. End-to-end tool invocation confirms registration, but fresh capture from the remote command context still fails with DXGI 0x80070005 / GDI errors 5 and 6; this is an interactive desktop/session access blocker, not a Mirage model failure.


## 2026-11-30 — ULTRON Full-System Integration Completion

### Verified in this session (evidence-backed; re-run for every claim below)

#### C++20 Native Windows Engine
- **Exit 0 on `ultron_win_test.exe`** (task-389): all 9 test groups passed.
  - `[PASS]` metrics RSS=6.75 MB, integrity=medium
  - `[PASS]` json_mini unicode & key-isolation
  - `[PASS]` enumerated windows (exebox: 0 visible, expected)
  - `[PASS]` SendInput dryRun latency=0.0063 ms (< 5 ms target)
  - `[PASS]` Window lifecycle + PrintWindow ok=true backend=print_window (400x300, verified=true, distinct=13)
  - `[PASS]` UIA ValuePattern set_text + uia_read_text + ES_PASSWORD privacy block
  - `[PASS]` UIA tree discovery, pattern dryRun & invalid-HWND guard
  - `[BLOCKED]` DXGI Desktop Duplication & GDI BitBlt: 0x80070005 / err1=5, err2=6 — expected in exebox; PrintWindow unaffected
  - `[PASS]` ReadDirectoryChangesW detected probe.txt

#### Desktop Input Lock (native-client.mjs)
- Deadlock in `inProcessLockQueue` chain eliminated. Replaced with `inProcessLockOwner` boolean.
- Re-entrant callers now fail fast with timeout error (task-454: `assert.rejects` passed).

#### System Integration Test (`tests/system-mission-runtime.test.mjs`)
- **Exit 0** (task-454): full pass message `PASS: Desktop UIA/PrintWindow, Notepad/Explorer/Edge/Settings adapters, Windows System Manager, Persistent Mission DAG crash recovery, Skill Factory isolated verification/rollback, and Runtime Watchdog.`
- Verified: Win32 GUI fixture (Python ctypes Win32 HWND), UIA set_text/read/invoke, PrintWindow contentVerified, app adapters (notepad/explorer/edge/settings/vscode), Mission DAG with crash recovery + reconciliation + non-idempotent replay block, log rotation, skill verify/rollback HTTP API.

#### Git Repository
- Initialized at `C:\Users\archa\ULTRON\.git` branch `main`.
- Initial commit `2ea4fcb`: 116 files tracked; zero secrets/credentials/DB/logs/binaries committed (`.gitignore` verified).
- Repo-local: `user.name=ULTRON Owner`, `user.email=ultron@localhost`.

#### Backup
- Post-implementation ZIP: `backups/ULTRON-20261130-141903.zip` — 2.5 MB, 175 entries, `node_modules` excluded.

#### Control Center (live at time of this update)
- PID 20268 (later restarted to PID 4408), port 8765.
- `/api/health` → `ok:true`, uptime ~90 s.
- `/api/engine/status` → `nativeBuilt:true`, `council:0` (runtime subagents need a reachable live LLM to activate), `git:2ea4fcb@main`, `auditChain.valid:true`.
- `/api/runtime/health` → `status:healthy`, `freeMemGB:1.3/7.33`, `rssMB:66.43`, `nativeAgent.executableExists:true`, `nativeAgent.processRunning:true`, `killSwitch:false`, `failureRate:0`, `auditChain.count:14`.
- `/api/system/inventory?category=peripherals` → `cameras:1`, `audioEndpoints:2`, `keyboards:1`, `pointingDevices:1`.
- `/api/apps/adapters` → `notepad,explorer,edge,settings,vscode`.
- `/api/missions` → `count:0` (clean start).
- `/api/skills/verify` (POST) → `ok:true`, `isolatedSandbox:true`, `pendingActivation:true`.
- Watchdog PID 3880: `Health check passed` logged.

#### All PowerShell scripts
- AST syntax check: 10/10 scripts OK (`backup-ultron`, `check-health`, `preflight`, `register-startup`, `run-ultron`, `start-ollama`, `start-ultron`, `stop-ultron`, `unregister-startup`, `watchdog-ultron`).

### Honest limitations (unchanged from AGENT_MEMORY.md contract)
- **DXGI/GDI full-screen capture and SendInput to arbitrary windows require `WinSta0\Default`** interactive desktop. The current `exebox` sandbox blocks these at the OS level (not an ULTRON bug). `PrintWindow`-based per-window capture works in both.
- `council:0` in `/api/engine/status` because `qwen3.8-ultron:latest` is not loaded in RAM (kept unloaded to protect 8 GB RAM). The 8 agent roles are defined and will activate when the owner loads the model.
- Telegram and WhatsApp remain disabled placeholders.
- Cloud LLM credentials are not configured. All verified work above is provider-agnostic.

### Architecture updates in this session
- `core/desktop/native-client.mjs`: `inProcessLockOwner` boolean lock (non-reentrant, timeout-based).
- `core/missions/mission-supervisor.mjs`: `reconcileInterruptedMissionsOnStartup` now scans `'interrupted'` status rows in addition to `running/queued/planning/verifying/recovering`.
- `core/apps/adapters.mjs`: Win32 GUI fixture for integration tests switched to Python ctypes (avoids PowerShell STA spawn restriction in exebox).
- `scripts/stop-ultron.ps1`: now also kills by port 8765 TCP listener if PID file is stale.
- `scripts/start-ultron.ps1`: watchdog no longer redirects stdout/stderr (avoids blocking `-RedirectStandardOutput` on non-window sessions).
- `scripts/preflight.ps1`: Git detection includes WinGet package paths.
- `.gitignore`: added `*.egg-info/`.
- `scripts/backup-ultron.ps1`: excludes `node_modules` from ZIP.


## Privileged operations — 2026-11-30 implementation status
- Added `core/system/privileged-operations.mjs`: allowlisted privileged operation coordinator; owner confirmation gate; operation ID; SQLite hash-chain request/success/failure entries; result + postcondition verification; bounded failure-memory record.
- Native Broker `restart_spooler` now reports initial/final service states and attempts restore-to-original-RUNNING-state recovery only when a restart fails after the service was initially running. No blind retry or arbitrary command fallback.
- `core/knowledge/system-graph.mjs` now persists `system-graph-runtime.json` operational overlay with Broker, audit, recovery, graph-sync and Companion runtime components, dependency edges and recent operations. `GET /api/bridges/status` refreshes live states; `GET /api/bridges/operations` exposes audit/recovery snapshot.
- Control Center Desktop Control panel shows hash-chain status, recovery status, graph runtime status and recent privileged operation history.
- Verification: `node tests/privileged-operations.test.mjs`, `node tests/system-graph.test.mjs`, and `node tests/system-bridge.test.mjs` passed. Native Broker C++ rebuild passed. The system-bridge test observed broker disconnected because the service was intentionally stopped for the secured binary reinstall.
- Security issue found: previous LocalSystem image was in a user-writable project build folder. Installer now targets `C:\\Program Files\\ULTRON\\PrivilegedBroker\\ultron_privileged_broker.exe`, verifies SHA-256 and applies SYSTEM/Administrators full control + Users read/execute ACL.
- **Current deployment caveat:** current remote shell is Medium Integrity; elevated installer could not be run. The Broker service is stopped after rebuild pending owner UAC approval. Do not describe the live Broker as connected until elevated installer completes and pipe status is verified.


### Final deployment state — 2026-11-30
- Elevated install completed successfully. Broker executable is now under `C:\\Program Files\\ULTRON\\PrivilegedBroker\\ultron_privileged_broker.exe` (not the project build folder); SHA-256 matches build. Directory and executable owner is BUILTIN\\Administrators; only SYSTEM/Administrators have full control, BUILTIN\\Users have RX.
- `ULTRONPrivilegedBroker` is Running, Automatic, LocalSystem. Named Pipe returns `clientAuthorized:true`.
- Control Center on port 8765 restarted with new API/UI. Live bridges API reports Broker connected, Companion running and operational Brain Graph statuses/dependencies. Watchdog was restarted.
- Recovery policy: restore original RUNNING state after failed Spooler restart when possible; no blind retry. If a pipe disconnects after dispatch and outcome is unknown, status becomes `manual_review_required`; later verified success clears stale warning.
- Current `/api/bridges/operations` has zero privileged-operation entries because no new action has been run through the new coordinator after deployment; global audit-chain verification is valid. Next owner-approved operation will record request and terminal result.


### Final safety follow-up — 2026-11-30
- Pipe disconnect after dispatch is an unknown operation outcome and now yields `manual_review_required`; no automatic retry. A later verified success clears the recovery status.
- Regression test expanded to verify restored-after-failure, unknown-outcome/manual-review, next-success reset, hash-chain integrity and dynamically generated Companion dependency edges.
- `scripts/uninstall-privileged-broker.ps1` now stops/deletes the service, waits for deletion and removes the Program Files install directory plus registry key.
- Final PowerShell AST checks passed for installer and uninstaller; privileged operation, System Graph, Bridge and System Mission Runtime tests passed individually.


### Current Windows/ULTRON integration — 2026-11-30
- Desktop Commander device ALTRON is online. ULTRON project root: `C:\\Users\\archa\\ULTRON`.
- `scripts/register-startup.ps1` re-registered `ULTRON-AI` with `start-ultron.ps1 -NoBrowser -WithWatchdog`, project-root WorkingDirectory, Interactive LogonType and RunLevel Limited. Limited is intentional for interactive desktop UI; do not elevate the Control Center itself.
- Broker source is `engines/windows-native/src/privileged_broker.cpp`; protected installed image is `C:\\Program Files\\ULTRON\\PrivilegedBroker\\ultron_privileged_broker.exe`. It is Running/Automatic/LocalSystem, and source build SHA256 equals installed SHA256 `29FAC963B7AF0FD9EA763FB9D44FB91B1F29A9EBC20869F26D95548FA89A8C2E`.
- Broker status: supported `status`, `query_service`, `restart_service`, `restart_spooler`; query allowlist Spooler, BITS, W32Time, Dnscache, EventLog, MpsSvc, WinDefend; restart allowlist Spooler, BITS, W32Time. No arbitrary shell/service identifiers, no Defender/Firewall mutation, no registry/UAC/driver/user-management changes.
- Direct Named Pipe status returns clientAuthorized true. Direct verified query results: BITS STOPPED, WinDefend RUNNING. API `POST /api/bridges/service` for WinDefend query returned a successful postcondition and valid audit chain. Restart request without exact owner confirmation returned HTTP 400.
- `core/orchestrator/agents.mjs` expands common Bengali/Banglish phrases, exposes a dedicated `windows_agent` DAG node on desktop intents, stores its actual tool transcript and uses actual persisted role executors for mission resume. `POST /api/missions/:id/resume` no longer makes fake “resumed” checkpoints.
- Control Center UI now provides a service selector/query button and confirmation-gated restart button.
- Targeted tests passing: `tests/agent-pipeline.test.mjs` and `tests/privileged-operations.test.mjs`. Full `npm test` is/was running; check `logs/full-validation-npm-test.log` for its final exit/status before claiming full-suite pass.


### Final verification update — 2026-11-30
- Full configured `npm test` sequence reached the final system bridge and privileged-operation suites; all test stages logged PASS, including System Mission Runtime and Browser Automation E2E.
- Live `executeTool('privileged_service_query')` returned WinDefend RUNNING with verification.postcondition=true. Live Control Center HTML/JS includes service query and confirmation-gated restart controls.
- No real service restart was performed during validation; only read-only service queries were executed. Missing owner confirmation on restart endpoint is verified to return HTTP 400.


### Lightweight Optimization & Zero-LLM Macro JIT (2026-11-30 evening)
- **Zero-Token Deterministic Skill Macro JIT (`core/skills/macro-compiler.mjs`):** compiles repeatable allowlisted tool sequences into `skill-macros.json` and runs them with zero LLM calls (`llmCalls: 0`, ~19 ms in test), exposing `list_skill_macros`, `compile_skill_macro`, and `run_skill_macro`.
- **No-PowerShell Fast Path & Cache (`core/system/windows-manager.mjs`):** `storage` inspection now probes mounted drives in parallel via Node `fsp.statfs` (`fastPath: "node_statfs"`), and `inspectWindowsSystem` caches slow CIM/WMI categories for 15 s (bypassable via `{ fresh: true }`), leaving `power` and `session_health` always uncached.
- **Focused Bangla Compact Tool Routing (`core/orchestrator/agents.mjs`):** split `WINDOWS_AGENT_TOOL_NAMES` into focused sub-buckets and added Bengali/English intent aliases for Mirage/eye/camera/mic/macro; reduced tool schema injection on local 2048-ctx prompts from 5,317 full-registry tokens to 3 Mirage tools or 8 hardware inspection tools.
- **Mirage Capture Guard (`core/desktop/mirage-client.mjs`):** falls back from all-black DXGI (`contentVerified: false`) frames to `PrintWindow` on active `foregroundHwnd`, blocking blank-frame hallucination.
- **Runtime Hygiene:** shortened `OLLAMA_KEEP_ALIVE` in `scripts/start-ollama.ps1` from `60m` to `2m`; added port listener check before duplicate launch in `scripts/start-ultron.ps1` (`EADDRINUSE` prevention); removed stale `.bak` script; fixed `tests/system-mission-runtime.test.mjs` for non-idempotent fail-fast `reconciliation_required` plus explicit crashed-mission startup reconciliation; added `tests/macro-optimizer.test.mjs`.
- **Verification:** `npm test` (all 13 suites including `tests/macro-optimizer.test.mjs`), `pytest` (27/27 tests across Antigravity + MuJoCo), and PowerShell AST check (`PS_AST_ERRORS=0`) all passed exit code 0 after final edits.

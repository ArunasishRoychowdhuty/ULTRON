# ULTRON Change Log

All dates use Asia/Kolkata unless noted. Entries record the reason and result, not just the file names.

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
- **Remaining blocker:** Blocker A1 (external LLM credentials: `GEMINI_API_KEY` / Cloud or Local model settings / Hermes & Prime provider logins) requires owner-supplied credentials before live cloud E2E execution.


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

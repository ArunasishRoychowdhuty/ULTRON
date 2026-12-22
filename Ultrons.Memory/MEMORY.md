# ULTRON Memory Checkpoints

## 2026-12-22 — ULTRON v3 permanent Autonomous Mode

- Removed Normal mode, approval tokens, mission leases, RBAC/role ceilings, workspace boundaries, and sensitive-file/credential extraction policy blocks.
- `getExecutionMode()` / `getExecutionModeSync()` always return `"autonomous"`; `setExecutionMode()` is a no-op and corrupted persisted mode values normalize to `"autonomous"`.
- `policy-engine.mjs` now enforces only the Emergency Kill-Switch (`DATA_ROOT/KILL_SWITCH`, allows `linux_release_inputs`) and a compact Catastrophic Destructive Guard for catastrophic shell/package commands (`blockedBy: "catastrophic_guard"`).
- Desktop input policy accepts any non-empty key combo; no key-combo denylist. `linux_type_text` is not shell-inspected; arbitrary absolute paths/cwds/symlinks are allowed.
- Engineering/self-improvement proposals auto-apply with backups/rollback; skill promotions auto-activate after sandbox+benchmark gates; privileged broker operates without service allowlists, tokens, leases, or owner confirmation, retaining kill-switch, unit validation, postcondition verification, and audit hash chain.
- Control Center shows permanent `AUTONOMOUS` status next to the Emergency Kill-Switch; mode toggle, approval queue/pending actions, and changes approve/reject routes removed. `/api/state` exposes `recentChanges` and empty legacy arrays.
- systemd unit sets `PrivateTmp=no` and preserves `ULTRON_AUTONOMOUS_MESSAGES=1`.
- Verification: `Ultrons.Security` total 390 lines (`policy/` 196), `node --check` on modified `.mjs`, `v3-autonomous-policy.test.mjs` 9/9, full Node suite 69/69 passing.

## 2026-12-13 — Full Linux-Only Migration Checkpoint

- Working branch: `ultron-v2` on Ubuntu 26.04 LTS (`x86_64`), Node.js `v22.24.0`, Python `3.12.16` (`.venv`) + system `/usr/bin/python3` (`gi`/AT-SPI2/GStreamer).
- All Windows-only components, Win32/COM/WMI/WinGet/DPAPI code, `.bat`/`.ps1` scripts, and `ultron-windows-native` were permanently removed per owner instruction.
- ULTRON now runs 100% natively on Linux using `ultron_linux_native` (`linux_agent.py`), `linux_mic_capture.py` (PipeWire/ALSA), pure-Node GGUF streaming, `AES-256-GCM` secret encryption, `xdg-open` / `gio trash` / `apt` / `dpkg-query` / `systemctl` + `pkexec`, and GNOME/XDG adapters.

## 2026-12-05 — ULTRON V2 continuation checkpoint

- Working branch: `ultron-v2`; latest recorded branch commit before this checkpoint update is `a1c09606aacb94ee5e514d698165dc9a7bf9022d`. Draft PR #1 remains open against `main`; `main` has not been modified or merged.
- Owner scope: Telegram/WhatsApp full integration and all messaging/remote-approval workflows are excluded from this V2 work. Continue other roadmap items. One local Brain Model, one loaded model and one generation slot remain mandatory; no local model swarm, background PiP or hidden desktop.
- Native execution design: retain C++20 typed Windows API execution as the general fast path. Assembly/SIMD is permitted only for benchmark-proven CPU-bound kernels with feature detection, portable fallback and correctness tests; it is not a hardware/privilege bypass.
- Added independent filesystem postcondition checks for `windows_user_files` mkdir/copy/move/rename/trash. Copy check compares presence/type/size but not content hashes; trash verification checks source-path absence and does not enumerate Recycle Bin contents. Other tool families still require verifiers.
- Fixed hosted Windows CI microphone test assumptions: physical mic probe runs only when a device is enumerated; deterministic voice routing/state checks continue regardless. Corrected Ollama lifecycle fixture so the mock exposes a true Ollama-native `/api/tags` fallback and activates the stale-model unload branch.
- Latest Actions run at this checkpoint: `47488960592` was in progress (Windows and Linux jobs); do not describe CI as green until both jobs finish successfully.
- Actual owner Windows desktop remains Offline through Remote Desktop Commander. Interactive app installation, image editing/gameplay/browser acceptance, device-specific microphone checks and owner-host DPAPI roundtrip remain unverified. Keep PR #1 Draft and do not merge until CI and owner-host acceptance gates pass.



## Deployment status — 2026-11-30
- Self-improvement/adaptive-recovery source changes saved and targeted tests pass. Current Control Center health was OK, but source reload did not complete: current non-elevated shell received Access Denied stopping the existing port-8765 Node listener; the old PID file is absent and process command line is unreadable. New modules may not be loaded until an owner-approved elevated stop/restart or reboot. Keep Control Center at Limited interactive integrity; do not run the full UI elevated.


## Deployment status — 2026-11-30 (continued ULTRON audit)
- Product-facing identity is ULTRON; the coding subsystem is ULTRON Engineering Engine. The vendor-managed executable path under the user profile is intentionally unchanged.
- Hardened source tool dispatch so a model call can execute only tools explicitly offered to that turn/role, including native and local-model fallback formats. Removed model-facing external-review consent; model-generated arguments cannot authorize an external source-code handoff.
- Corrected orchestration/review prompt newline formatting, adaptive-recovery CR/LF sanitization, and the Engineering Engine child PATH Node.js entry. A focused runtime assertion verifies the actual Node installation directory is present.
- Full npm.cmd test exited 0 across all 15 configured Node test stages. The final PATH correction then passed node --check for the bridge/self-test and a dedicated environment assertion; the full suite was not rerun after that last small correction.
- Current Control Center health is ok:true; kill-switch is inactive; audit hash chain is valid (36 entries at final live check). Broker and Desktop Companion were previously observed connected/running in the live bridge snapshot.
- Current project Git branch is main, HEAD 39f1522; 18 tracked files are modified; git diff --check was clean after trailing whitespace cleanup. Changes are intentionally uncommitted.
- Fresh live inference from the configured large local model is not verified in this pass: the diagnostic request returned no saved assistant reply and Ollama reported no model in its active-process list. Free RAM fell to about 0.15 GB, so no retry was attempted.
- At the time of that intermediate checkpoint, the existing Control Center process had not yet been reloaded. This was superseded by the successful normal-user reload recorded in the later lifecycle follow-up; the current process has imported the corrected parser.
- ULTRON Engineering Engine runtime version 0.10.5 is installed; the last live self-edit run failed before code generation because no authenticated model/provider was configured. No model/provider settings were changed.


## 2026-11-30 — Safe reload and lifecycle follow-up
- Control Center safely reloaded as the normal user: old PID 20180 exited; new PID 16260 returned healthy. Broker connected/authorized, Desktop Companion and native agent running, audit chain valid (38 entries), kill-switch off, no pending reconciliation.
- Ultrons.Runtime/scripts/stop-ultron.ps1 now validates the expected server command line and owner, performs non-forced stop with verified exit, and cooperates with watchdog sentinel shutdown. Added Ultrons.Runtime/scripts/restart-ultron.ps1 with idle-work preflight and post-start health checks. Both scripts passed PowerShell AST parse. The restart wrapper was subsequently exercised end-to-end; it replaced the listener and verified runtime, Broker, Companion, native agent, audit chain and kill-switch.
- README documents the safe restart/stop commands. System graph refreshed after these source/doc changes: 132 files, 30 groups, 66 dependencies, 185 imports, 56 capabilities. Graph regression passed.
- Post-final-change checks: npm syntax check, agent-pipeline test, self-test, graph test, PowerShell parser and git diff --check passed. Full 15-stage test run was not repeated after the final PATH/lifecycle changes.
- Provider settings remain Local / qwen3.8-ultron:latest at Ollama 11434; untouched. A direct Ollama completion worked with smollm2:135m, but the configured ~24.1 GB model and complete ULTRON chat path are not verified on this 7.33 GB RAM host. Engineering Engine self-edit still needs an authenticated provider. Owner must select a suitable model and configure provider auth; do not silently change the selection.
- Git branch main, HEAD 39f1522; changes remain uncommitted. Existing untracked voice-related paths were left untouched. Do not report full ULTRON completion yet.


### Final lifecycle-wrapper result — 2026-11-30
- End-to-end Ultrons.Runtime/scripts/restart-ultron.ps1 completed with exit 0. Old PID 11428 exited; new Control Center PID 21140 healthy; watchdog PID 20452 alive.
- Broker connected and client-authorized; Desktop Companion and native agent running; no reconciliation pending; audit chain valid with 47 entries; kill-switch inactive.
- Live graph: 132 files, 30 groups, 66 dependencies, 185 imports, 56 capabilities. Selected local provider/model remained unchanged. Final free RAM ~1.91 GB.


### Memory-pressure blocker discovered after final restart — 2026-11-30
- Latest health sample: runtime degraded, memoryPressure true, free RAM varied around 0.12–0.42 GB. Broker/Companion/native agent remain connected/running; audit valid with 49 entries; kill-switch off; no reconciliation required.
- Idle llama-server.exe PID 9892 consumes ~2.81 GB working set / 1.44 GB private memory and listens on 127.0.0.1:8080. Its PID matches the ULTRON sidecar PID file; saved provider uses Ollama 11434; there were no connected clients and Ollama /api/ps showed no loaded model.
- Normal Stop-Process returned Access Denied. Process/PID file left untouched; no elevated termination, force kill, UAC bypass or provider change. Owner action needed to close the optional sidecar from its elevated launch context after confirming it is no longer needed. Do not run Control Center elevated.


## 2026-12-01 — 2D desktop control phase
- Added universal `desktop_app_control` tool and UIA-first controller. It supports exact HWND targeting for any visible top-level application window, plus registered profiles for Notepad, Notepad++, Explorer, Edge, Settings, VS Code, Chrome, Firefox, Word, Excel, PowerPoint, Paint, Calculator and VLC.
- Generic actions: inspect/UIA tree, read text, capture, UIA invoke/toggle/select/expand/collapse/set_text, focus/minimize/maximize/restore, type_text, arbitrary non-empty keyboard shortcuts, and bounded mouse actions. App/HWND ambiguity is rejected; mutating operations use existing kill-switch/input-lock/foreground/bounds checks.
- Added optional text postcondition readback. The controller reports `verified=true` only when the requested text/value is read back; post-window sampling alone is not called action success.
- Validation: `npm.cmd test` exit 0. New desktop app-control request-validation test passed. Live read-only Explorer inspection at HWND 592676 returned UIA nodeCount 23. No real click/type/mouse input was sent in the smoke test.
- Documentation: `Ultrons.Architecture/docs/2d-app-control.md`. Backup: `Ultrons.Runtime/backups/before-2d-app-control-20261201/`.
- Remaining limitation: custom-rendered apps may expose little UIA information; they need screenshot/vision fallback or a dedicated app adapter. No 3D/game vision work included in this phase.



## 2026-12-01 — 2D app-control hardening complete
- Universal `desktop_app_control` is registered in the running Control Center tool registry. Direct post-restart check: 14 application profiles, all exposing generic control; arbitrary app windows can be inspected by exact HWND. File Explorer live UIA smoke test returned 23 nodes.
- Rebuilt native C++20 agent/test after capture content-verification change. DXGI/GDI/PrintWindow no longer mark blank/flat frames as successful. Mirage retries foreground HWND PrintWindow when full-desktop capture has unverified pixels. Native build and test both exit 0.
- Fixed HostAgent GUI test fixture DPI mismatch with SetProcessDPIAware. Isolated interactive canvas test confirmed 10 drag steps and score 10. Full npm.cmd test exit 0.
- ULTRON Control Center restarted normally at 127.0.0.1:8765; health endpoint returned ok=true and watchdog was started. Model/provider settings were not changed.
- Detailed instructions: `Ultrons.Architecture/docs/2d-app-control.md`. Backups: `Ultrons.Runtime/backups/before-2d-app-control-20261201/` and `Ultrons.Runtime/backups/before-capture-verification-fix-20261201/`.
- 3D/game-specific Vision Brain remains a later phase; this phase focused on general 2D Windows GUI interaction.

## 2026-12-05 — Persistent Administrator startup policy

- Owner requirement: ULTRON must retain Administrator-level capability across normal Windows logons, without requiring a manual "Run as administrator" action each time.
- V2 now registers `ULTRON-AI` and `ULTRON-AI-Restart` per-user scheduled tasks as `Interactive / Highest`. The registering owner account must already belong to the local Administrators group; Task Scheduler's Highest option does not promote a standard account.
- Registration uses the normal Windows UAC elevation flow, preserves the caller SID and refuses to register tasks under a different administrator account. UAC and secure desktop remain enabled.
- `launch-ultron.ps1` verifies the main and restart task's user SID, interactive logon type, Highest run level and start action before launching. It repairs missing/misconfigured tasks by invoking the registration flow.
- `restart-ultron.ps1` verifies the same-user Highest restart task, rejects alternate-user elevation and checks for a freshly healthy Control Center after restart.
- `verify-admin-startup.ps1` reports task identity/run level and checks whether the separate Privileged Broker is installed as LocalSystem/Automatic/Running. Broker installation remains a separate one-time Admin step after native C++20 build.
- Privileged Broker operations are typed and run without service allowlists or owner confirmation; kill-switch, unit validation, postcondition verification, and audit hash chain remain. This historical note is superseded by the v3 autonomous contract.
- Added static policy regression coverage in `Ultrons.Tests/admin-startup-policy.test.mjs`; wired into `npm run check`, `npm test` and `npm run test:v2`. Updated README, Windows install guide, Bengali quick-start and changelog.
- This supersedes the earlier Limited-startup preference: the current owner decision is persistent `Highest` startup for the same admin owner account. It does not mean the user's Windows machine has already been reconfigured.
- The user's Remote Desktop Commander device remains Offline. Actual scheduled-task registration, live elevated process token, Broker service state, UAC same-account behavior and owner-PC end-to-end acceptance remain unverified pending local installation. Keep PR #1 Draft and do not merge until CI and owner-host verification pass.

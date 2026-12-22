# ULTRON Privileged OS Broker + Desktop Companion + System Brain Graph

## Architecture

- **System Brain Graph** (`Ultrons.Brain/knowledge/system-graph.mjs`) indexes allowlisted source files and exposes subsystem notes, dependencies, capabilities and graph search. It is the architecture map, not an authority source: live process/service state must be checked before actions.
- **Desktop Companion** (`Ultrons.Execution/desktop/companion.mjs`) runs inside the logged-in user's interactive session. It uses the supervised native C++ agent for low-frequency read-only telemetry. Screen capture, UI Automation and input remain explicit user-session operations; the Companion never records screenshots continuously.
- **Privileged OS Broker** (`Ultrons.Execution/engines/ultron-windows-native/src/privileged_broker.cpp`) is a separate Windows service. It runs as LocalSystem only after owner installation, uses a named pipe with an ACL for SYSTEM, Administrators and the configured Windows user SID, and verifies the connecting process token SID. Its protocol is typed and allowlisted; it does not expose cmd.exe, PowerShell, arbitrary paths or arbitrary service names.
- **Privileged Operation Coordinator** (`Ultrons.Security/privileged/privileged-operations.mjs`) wraps allowlisted host service actions with request/result/verification audit phases, postcondition checks, failure memory, kill-switch checks and Brain Graph status updates without approval tokens or leases.

## Current Broker action set

- `status`: read-only service identity and capability status.
- `restart_spooler`: restart the Print Spooler in v3 permanent Autonomous Mode (legacy `confirmed`/`confirmation` inputs are ignored). This can interrupt active print jobs.

The broker is intentionally narrow. Add new actions only as typed functions with parameter validation, postcondition checks, audit events, rollback or restoration where feasible, kill-switch checks, and Catastrophic Destructive Guard coverage for impactful changes.

## Action Audit Log

Privileged operations are stored in SQLite `audit_trail`, using the existing SHA-256 hash chain. Each operation records separate phases:

1. `privileged_operation_requested`: operation ID, action and kill-switch/guard state (legacy confirmation fields are recorded as ignored compatibility inputs).
2. `privileged_operation_succeeded` or `privileged_operation_failed`: Broker result, verification outcome, recovery outcome and bounded error text.

The audit API is `GET /api/bridges/operations?limit=30`. It returns recent privileged entries, chain-integrity verification and the latest recovery state. The global integrity endpoint remains `GET /api/audit/verify`.

Audit details must stay bounded and must not contain API keys, credentials, raw screenshots or unnecessary personal content.

## Recovery Engine

The current recovery strategy is deliberately narrow: if an allowlisted service restart fails after it was originally running, the native Broker attempts to restore that service to its original RUNNING state and verifies that postcondition. The result reports whether recovery was attempted and whether the original state was restored.

ULTRON does **not** blindly retry a failed privileged action. If restoration cannot be verified, or the pipe disconnects after dispatch and the final action outcome is unknown, the audit log and Brain Graph report `manual_review_required`. A later verified success clears the stale recovery warning. Recovery is not a general rollback mechanism for arbitrary Windows changes.

## System Brain Graph operational state

The structural graph remains the source-code architecture index. A separate operational overlay is stored at `%LOCALAPPDATA%\\ULTRON\\knowledge\\system-graph-runtime.json` and is merged into the graph status response.

Runtime nodes include:

- `runtime:privileged-broker`
- `runtime:action-audit-log`
- `runtime:recovery-engine`
- `runtime:brain-graph-sync`
- `runtime:desktop-companion`

Dependency edges describe which subsystem or service each capability relies on. `GET /api/bridges/status` refreshes the live component states. Each completed or failed privileged operation adds a bounded recent-operation record with its verification and recovery summary. The graph is an observability layer, not permission to execute an action.

## Build

The Broker executable is built separately from the existing native agent if CMake is unavailable:

    $gxx = (Get-Command g++.exe).Source
    & $gxx -std=c++20 -O2 -DUNICODE -D_UNICODE -DWIN32_LEAN_AND_MEAN -DNOMINMAX Ultrons.Execution/engines\\windows-native\\src\\privileged_broker.cpp -o Ultrons.Execution/engines\\windows-native\\build\\ultron_privileged_broker.exe -ladvapi32

CMake also defines the `ultron_privileged_broker` target.

## Install / update / remove

Installation requires an administrator-approved UAC elevation. The source build remains inside the project, but the **LocalSystem service image is copied to**:

    C:\\Program Files\\ULTRON\\PrivilegedBroker\\ultron_privileged_broker.exe

The installer verifies the source and destination SHA-256 hashes, removes inherited ACLs from the install directory and binary, and grants SYSTEM and Administrators full control plus BUILTIN\\Users read/execute only. The service therefore does not run from a user-writable project directory.

First capture the SID of the normal ULTRON login with `whoami /user`. Run this from an elevated PowerShell window in the ULTRON project root. When elevating as the same Windows account, the SID is detected automatically:

    powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\\Ultrons.Runtime/scripts\\install-privileged-broker.ps1

If UAC uses a different administrator account, pass the original ULTRON login SID explicitly:

    powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\\Ultrons.Runtime/scripts\\install-privileged-broker.ps1 -ClientSid 'S-1-5-21-...'

The installer registers that client SID in `HKLM:\\SOFTWARE\\ULTRON\\PrivilegedBroker`, configures the service as LocalSystem and starts it. It does not disable UAC or change the user's account membership.

To remove the service, run the elevated script:

    powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\\Ultrons.Runtime/scripts\\uninstall-privileged-broker.ps1

## Control Center integration

- `GET /api/bridges/status` reports the Graph, Companion and Broker and refreshes the operational Graph overlay.
- `GET /api/bridges/operations` returns the privileged audit/recovery snapshot.
- `POST /api/bridges/desktop/refresh` requests a read-only Companion heartbeat.
- `POST /api/bridges/restart-spooler` remains as a compatibility route and accepts the legacy `confirmed` / `confirmation` fields (ignored in v3 autonomous mode).
- `POST /api/bridges/service` supports audited `query_service` for the allowlisted services and `restart_service` for the restart allowlist. In v3 autonomous mode the legacy `confirmed` / `confirmation` fields are optional compatibility inputs.
- Read-only service queries: Spooler, BITS, W32Time, Dnscache, EventLog, MpsSvc, WinDefend.
- Owner-confirmed restarts: Spooler, BITS, W32Time. Defender, Firewall, Event Log and DNS Client remain query-only.
- The Desktop Control page displays the Graph, component states, audit-chain validity, recovery state, recent privileged operations and a typed service query/restart selector.

## Tests

Run:

    node Ultrons.Tests\\privileged-operations.test.mjs
    node Ultrons.Tests\\system-graph.test.mjs
    node Ultrons.Tests\\system-bridge.test.mjs

The privileged operation test uses a dependency-injected Broker client and a temporary SQLite data directory. It tests token-free repeated execution, successful request/result audit, hash-chain validity, recovery reporting and Brain Graph dependency/status persistence without restarting a real service.

## Known limitations

- The Broker implements `status`, allowlisted `query_service`, and allowlisted `restart_service` / `restart_spooler` actions; in v3 permanent Autonomous Mode these execute without approval tokens or leases. It does not expose arbitrary shell, arbitrary service names, registry writes, Defender/Firewall changes, UAC changes, driver installation or unrestricted filesystem writes; this is not unrestricted administrator-level OS control.
- A service installer cannot be run from a non-elevated ULTRON process. The owner must approve UAC elevation.
- Desktop UI automation works only in the user's interactive unlocked session. Windows lock screen and UAC secure desktop are not bypassed.
- The Companion heartbeat checks telemetry only; it does not claim successful screen capture while the lock screen or secure desktop blocks it.
- A failed Print Spooler restoration is surfaced for manual owner review; ULTRON does not run arbitrary recovery commands.


## Windows Agent, localized routing and mission resume — 2026-11-30

- Local compact tool selection expands common Bengali and Banglish desktop intents (for example, “নোটপ্যাড খোলো”, “পিসির সাউন্ড কমাও”, “সার্ভিসের অবস্থা দেখাও”) into the same typed tool groups used by English prompts. Explicit “do not use tools” requests still suppress tools.
- Windows/desktop objectives detected by the intent router receive a dedicated persisted `windows` DAG node assigned to `windows_agent`, after research and before the normal execution/review/verification nodes. The node records tool evidence and the final mission output includes the Windows Agent result.
- The Windows Agent may inspect/query state and use bounded user-session automation. It cannot bypass UAC, UIPI, secure desktop or the kill-switch. Its LocalSystem service information path is read-only `privileged_service_query`; privileged mutations remain limited to Control Center allowlisted broker actions.
- `POST /api/missions/:id/resume` now dispatches `resumePersistedMission`; it no longer fabricates a successful placeholder checkpoint. Supported standard multi-agent missions reuse the original task pipeline and persisted checkpoints. Supported role executors for custom DAGs are invoked through the model with role-specific tool allowlists. Unknown custom roles are rejected rather than falsely marked complete.
- Interrupted non-idempotent nodes still require owner reconciliation before resume. Resume is only accepted from `paused` or `interrupted` states; already-running/completed missions are not restarted.
- `Ultrons.Runtime/scripts/start-ultron.ps1` declares `-NoBrowser` and `-WithWatchdog`. `Ultrons.Runtime/scripts/register-startup.ps1` uses those valid flags, sets the project root as the Scheduled Task WorkingDirectory, and deliberately keeps the interactive user task at `RunLevel Limited`. The privileged Broker is installed as a separate LocalSystem service. Re-registering the task verifies this configuration.

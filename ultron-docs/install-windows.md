# ULTRON — Windows Installation and Run Guide

## Requirements

- Windows 10/11.
- Node.js 22 or newer.
- Internet for Cloud model requests and runtime installation.
- The Control Center does not require Docker or an npm dependency install.

## Start the Control Center

```powershell
Set-Location "$env:USERPROFILE\ULTRON"
npm run check
npm run self-test
.\ultron-scripts\launch-ultron.ps1
```

The first launch registers two per-user scheduled tasks through the standard Windows UAC consent flow:

- `ULTRON-AI`: starts the Control Center and Desktop Companion at logon with `Interactive / Highest`.
- `ULTRON-AI-Restart`: performs the guarded restart with the same `Highest` token.

ULTRON verifies the task's Windows user SID and run level after registration. At later logons, Task Scheduler reuses the saved Highest run level; it does not prompt for UAC every time. The Windows account itself must belong to the local Administrators group. The task does not turn a standard account into an administrator.

Verify the persistent startup policy:

```powershell
.\ultron-scripts\verify-admin-startup.ps1
```

Open http://127.0.0.1:8765

Foreground diagnostic run (does not replace the persistent logon task):

```powershell
.\ultron-scripts\run-ultron.ps1
```

Health check and stop:

```powershell
.\ultron-scripts\check-health.ps1
.\ultron-scripts\stop-ultron.ps1
```

## Persistent Administrator capability

- The Control Center and Desktop Companion run in the logged-in owner's interactive session with the highest token available to that Windows account.
- The startup task is registered as `Interactive / Highest`, not as a LocalSystem desktop process. This keeps the visible UI in the logged-in user's session.
- UAC and the secure desktop remain enabled. The Windows account must be a member of Administrators; Task Scheduler cannot promote a standard account to an administrator.
- The separately installed `ULTRONPrivilegedBroker` service runs as LocalSystem with a typed, allowlisted protocol. Only its explicitly supported privileged operations are available, and state-changing operations still require owner confirmation.
- Install the native Broker binary first, then run `ultron-scripts\install-privileged-broker.ps1` from an elevated PowerShell session. Run `ultron-scripts\verify-admin-startup.ps1` to check the scheduled tasks and Broker service.
- This persistent startup policy is not a UAC bypass, unrestricted shell, or blanket SYSTEM grant.

## Configure the dashboard model

1. Open **Model & Settings** in the Control Center.
2. Select Hybrid, Cloud or Local routing.
3. Enter an OpenAI-compatible endpoint and model identifier.
4. Enter the API key locally in the settings page. Windows DPAPI protects the saved key for the current Windows account.
5. Never paste secrets into chat, MEMORY.md, documentation or source files.

## Configure the assistant runtime

Run its setup command locally and complete provider login in the terminal. This is a separately installed runtime managed by its own updater. Keep its native installation directory and executable name unchanged.

## Register the ULTRON Engineering Engine

After the project is present at `%USERPROFILE%\ULTRON`, open PowerShell:

```powershell
$node = "C:\Program Files\nodejs\node.exe"
$bridge = Join-Path $env:USERPROFILE "ULTRON\ultron-engines\ultron-code-engine\mcp-server.mjs"
hermes mcp add ultron_engineering --command $node --args $bridge
```

When prompted to enable discovered tools, enable the two ULTRON tools. Verify:

```powershell
hermes mcp list
hermes mcp test ultron_engineering
```

The server should expose `engineering_status` and `engineering_inspect`. It does not provide code-write access.

## Install the ULTRON Engineering skill

```powershell
$source = Join-Path $env:USERPROFILE "ULTRON\ultron-skills\engineering"
$target = Join-Path $env:LOCALAPPDATA "hermes\ultron-skills\ultron-engineering"
New-Item -ItemType Directory -Force -Path $target | Out-Null
Copy-Item (Join-Path $source "SKILL.md") (Join-Path $target "SKILL.md") -Force
```

Restart the assistant runtime or refresh its skills according to its CLI.

## 24/7 operation

The PC must remain powered on, connected to the internet and awake. Configure a model provider, then configure and test the assistant runtime's gateway and Windows startup independently. The existing ULTRON Control Center startup script starts the dashboard only; it does not prove the assistant gateway is running 24/7.

## Live data

The dashboard stores memory, tasks, events, changes and provider settings in `%LOCALAPPDATA%\ULTRON`. Do not copy that directory into Git or share it without reviewing its contents.

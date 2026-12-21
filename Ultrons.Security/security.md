# ULTRON Security Model (Ubuntu Linux V2)

## Local dashboard & Control Center
- The Control Center binds to `127.0.0.1:8765` only and enforces CSRF protection (`Origin`/`Host`/`Sec-Fetch-Site`), `application/json` content types, and the local bearer/`HttpOnly` API token (`local-api.token`).
- Provider API keys are encrypted at rest outside the repository using Linux AES-256-GCM bound to `/etc/machine-id` and user identity (`Ultrons.Brain/model-router/providers.mjs`). Never submit raw secrets to a model.

## Central Policy Engine & Dual Execution Modes (`Ultrons.Security/policy/`)
- **Normal Mode (default, fail-safe):** L0/L1 read-only & staging run safely; all L2/L3 mutations require an owner-initiated cryptographic single-use HMAC-SHA256 approval token (`ultok_v1`) bound to exact tool, canonical args hash, operationId, missionId, expiry, and owner identity. Model-supplied `ownerApproved`/`ownerConfirmed` booleans are rejected unconditionally.
- **Autonomous Mode:** Permits allowlisted routine workspace, browser, file, AT-SPI2, and skill-lifecycle workflows without repeated prompts while keeping protected operations hard-blocked in both modes.
- **Specialist Agent Enforcements:** All 12 registered specialists (`Ultrons.Agents/profiles/*/AGENT.md`) pass through `evaluatePolicy` with central ceiling overrides — no agent can inherit or escalate another agent's permissions.

## Owner-Authorized Scoped Privilege Elevation (`sudo` & PolicyKit Broker)
- Unrestricted root shell execution (`sudo`, `su`, `pkexec`, `doas`, `/etc/sudoers` edits, `chmod +s`) in arbitrary shell tools (`run_shell_command`) remains strictly **BLOCKED** in both Normal and Autonomous modes.
- Privileged host actions run ONLY through typed **Privileged Broker** (`Ultrons.Security/privileged/privileged-broker.mjs` + `privileged-operations.mjs`), supporting:
  1. **PolicyKit (`pkexec`)** for allowlisted systemd unit restarts (`cups`, `NetworkManager`, `systemd-resolved`, `bluetooth`, `power-profiles-daemon`, `cron`, `ollama`, `avahi-daemon`) and APT/Snap package installs.
  2. **Optional Owner-Configured Allowlisted Sudo (`/etc/sudoers.d/ultron-broker`)**: Only if explicitly installed by the host administrator outside ULTRON (`NOPASSWD` restricted strictly to allowlisted `/usr/bin/systemctl restart <unit>` binaries — never wildcards or shells), gated identically by Central Policy Engine, kill-switch off, one-time HMAC owner approval in Normal Mode, pre/postcondition verification, and SHA-256 audit hash-chain logging.

## Protected Non-Bypassable Denylist (Always Blocked)
- Disk formatting/partitioning (`mkfs`, `wipefs`, `fdisk`, `parted`, `dd` to `/dev/*`), catastrophic recursive deletes, kernel module/sysctl mutation (`insmod`, `modprobe`, `sysctl -w`), firewall/AppArmor disabling (`ufw disable`, `iptables -F`, `aa-disable`), credential extraction (`.ssh`, `.gnupg`, `.env`, keyring dumps), self-modifying `Ultrons.Security/policy/`, external payments, and external publishing.

## Project Workspaces & Wayland Boundaries
- Workspace paths resolve relatively within `Ultrons.Runtime/workspaces/projects/` with symlink escape blocking (`assertNoSymlinkSync`); XDG user files stay scoped to Desktop/Downloads/Documents.
- Desktop automation runs on Ubuntu GNOME Wayland via AT-SPI2 semantic interfaces and user-consented XDG Desktop Portals (`ScreenCast`, `RemoteDesktop`, `Screenshot`) without bypassing compositor security or clipboard isolation.
- Self-improvement runs inside disposable source copies reviewed cleanly and tested in an isolated subprocess sandbox with rollback guards (`Ultrons.Agents/skill-macros/skill-lifecycle.mjs`).

## Operational rule

No agent may claim a task, approval, permission grant, test, provider, gateway, or external action succeeded without verified tool/audit evidence. Keep secrets out of memory and logs (`task_traces` / `audit_trail`).

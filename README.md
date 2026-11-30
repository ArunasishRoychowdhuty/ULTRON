# ULTRON

**A local-first personal AI system targeting full autonomous operation of the owner's Windows desktop, applications and approved system workflows.**

ULTRON is the product and the project identity. Its dashboard, orchestration core, assistant runtime, engineering engine, skills, integrations and workspaces are maintained together under this repository.

## System modules

- **Control Center** — local browser dashboard for chat, tasks, memory, skills, model settings and owner-approved file proposals.
- **Core** — orchestration, persistent memory, model routing, bounded Windows desktop control, mission policy and typed tools.
- **Assistant Runtime** — primary conversational agent, its own memory/skills and MCP client. Its runtime is installed separately and is managed as a ULTRON subsystem.
- **Engineering Engine** — specialist coding/research CLI connected through a local stdio MCP bridge. Current bridge exposes status and read-only project inspection only.
- **Integrations** — MCP and messaging connector slots. Telegram and WhatsApp are documentation placeholders and are not connected.
- **Skills** — reusable ULTRON workflows and the engineering delegation policy.
- **Workspaces** — project folders inspected by the engineering engine or used by the Control Center's staged-change workflow.

## Quick start

Requirements: Windows 10/11 and Node.js 22 or later.

```powershell
Set-Location "$env:USERPROFILE\ULTRON"
npm run check
npm run self-test
.\scripts\start-ultron.ps1
```

Open **http://127.0.0.1:8765**. The Control Center listens on loopback only.

To run in the foreground:

```powershell
.\scripts\run-ultron.ps1
```

To check it:

```powershell
.\scripts\check-health.ps1
```

## First-time setup

1. Start the Control Center and configure a Cloud or Local OpenAI-compatible model in **Model & Settings**.
2. Configure the assistant runtime locally with its own setup/login command. Never paste API keys into chat or commit them to this repository.
3. Register the engineering bridge with the assistant runtime using the steps in [MCP integration](integrations/mcp/README.md).
4. Install the ULTRON engineering skill using [the skill guide](skills/engineering/SKILL.md).
5. Keep Telegram and WhatsApp marked disconnected until their credentials and privacy policies are configured.

## Safe engineering workflow

The Engineering MCP bridge provides:
- `engineering_status` — checks the installed engineering CLI version.
- `engineering_inspect` — inspects a disposable copy of a selected workspace.
- `engineering_propose_changes` — runs a bounded proposal workflow on a disposable copy and stages the resulting diff into Pending Approvals.

The bridge does not directly modify the original project, install software, deploy, or expose a general shell tool. Each proposed source change remains pending until the owner reviews and approves it in the dashboard.

## Main structure

```text
ULTRON/
├── apps/control-center/     # Dashboard server and web UI
├── core/                    # Memory, model router, orchestrator, desktop client and tools
├── engines/                 # Assistant runtime and engineering engine adapters
├── integrations/            # MCP and messaging connectors
├── skills/                  # Reusable ULTRON skills
├── workspaces/projects/     # User project workspaces
├── workspaces/scratch/      # Disposable inspection copies
├── storage/                 # Storage policy; live data stays outside the repo
├── config/                  # Non-secret configuration guidance
├── scripts/                 # Windows lifecycle and validation scripts
├── tests/                   # Self-tests and workflow tests
├── docs/                    # Architecture, install and security guides
├── logs/                    # Local diagnostic logs
├── backups/                 # Local rollback archives (not committed)
├── AGENT_MEMORY.md          # Canonical owner-approved agent goals and operating contract
├── MEMORY.md                # Current verified project state and operating goals
└── CHANGELOG.md             # Why each project change was made
```

## Data and privacy

The Control Center stores live memory, task history, provider configuration and approvals under `%LOCALAPPDATA%\ULTRON`, not in the source tree. Provider secrets are protected with Windows DPAPI for the current Windows account. Scratch inspection copies are disposable. Review [Security](docs/SECURITY.md) before connecting untrusted workspaces.

## Hardware profile

The target PC has a Ryzen 5 5500U, 8 GB RAM and integrated Radeon graphics. Use Cloud inference for deep engineering tasks; keep local inference small and optional.

## Honest limitations

- The assistant and engineering engine are separate upstream runtimes behind ULTRON-owned names and adapters; ULTRON does not replace their installed executables.
- The engineering MCP bridge is read-only. It does not currently implement owner-approved patch transfer from that engine.
- The messenger connectors are not configured.
- 24/7 availability requires a powered-on PC, an active Windows session, a configured model provider and a separately verified gateway/startup setup.
- This is a local single-user prototype, not a hardened public or multi-user service.

## ULTRON Full Operator architecture

- Read [AGENT_MEMORY.md](AGENT_MEMORY.md) before any agent or engineering work. It is loaded into the assistant's project context.
- Read [Full Operator Architecture](docs/ULTRON_FULL_OPERATOR_ARCHITECTURE.md) for the complete capability map, Windows layers, permissions, roadmap and Definition of Done.
- The native Windows client uses one serialized JSON-line process. The current exposed autonomous tools are limited to metrics, window listing, UIA inspection, local screen capture, window focus, bounded text input and safe shortcut input.
- Arbitrary mouse clicks, generic UIA invoke, clipboard capture, shell access, privileged settings changes and external submissions are not enabled for unattended agent use yet.
- Read [MEMORY.md](MEMORY.md) for current verified project state. Append the reason, result and validation of every meaningful edit to [CHANGELOG.md](CHANGELOG.md).

## Project memory and changes

Read [MEMORY.md](MEMORY.md) and [AGENT_MEMORY.md](AGENT_MEMORY.md) before changing system behavior. After every meaningful edit, append the reason, result and validation to [CHANGELOG.md](CHANGELOG.md).

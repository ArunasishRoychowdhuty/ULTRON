# ULTRON

**A local-first personal AI system targeting full autonomous operation of the owner's Windows desktop, applications and approved system workflows.**

ULTRON is the product and the project identity. Its dashboard, orchestration core, assistant runtime, engineering engine, skills, integrations and workspaces are maintained together under this repository.

## System modules

- **Control Center (`ultron-apps/`)** — local HTTP dashboard (`:8765`) plus native lightweight Python desktop overlay (`ultron-desktop-ui`) for chat, tasks, memory, skills, model settings and owner-approved file proposals.
- **Core Orchestrator (`ultron-core/`)** — primary live chat/tool orchestrator with five logical specialist roles backed by one shared Brain Model, persistent 5-tier SQLite+FTS5 memory, unified Memory Gateway, schema-validated goal DAG planning, mission supervisor, bounded Windows desktop control and unified tools.
- **2D Desktop App Control (`ultron-core/ultron-app-adapters/desktop-control.mjs`)** — universal HWND-targeted, UIA-first control for registered apps and other visible Windows windows; bounded keyboard/mouse fallback and post-action state checks.
- **Assistant Runtime (`ultron-engines/ultron-assistant-runtime/`)** — separately installed Hermes CLI runtime synchronized with ULTRON memory/skills and MCP; it is a separate companion runtime, not the Control Center's default `POST /api/chat` engine.
- **Local LLM Engine (`ultron-engines/ultron-local-llm/`)** — local server probe/profile helpers for one configured local Brain Model. Tier 0 deterministic macros run without an LLM; Tier 1 fast/tool and Tier 2 deep reasoning are modes of the same model, selected by role prompts and reasoning budgets. Ollama is configured for one loaded model and one generation slot (`OLLAMA_MAX_LOADED_MODELS=1`, `OLLAMA_NUM_PARALLEL=1`). The optional C++ GGUF streamer is a bounded file pre-warming/header utility, not a replacement inference engine.
- **Windows Native Engine (`ultron-engines/ultron-windows-native/`)** — C++20 user-mode fast path for Win32 window/input, UI Automation, audio, camera and hardware inventory APIs. Typed native APIs are preferred over shell spawning for low-level OS operations. Assembly is not used as a shortcut to hardware access; it is considered only for profiled CPU-bound kernels when a benchmark-backed SIMD/assembly implementation beats the portable C++ path.
- **ULTRON Engineering Engine (`ultron-engines/ultron-code-engine/`)** — specialist coding/research runtime behind a ULTRON-owned local stdio MCP bridge (`mcp-server.mjs`). It supports read-only inspection and sandboxed change proposals that are staged for owner approval.
- **Integrations** — MCP and messaging connector slots. Telegram and WhatsApp are documentation placeholders and are not connected.
- **Skills** — reusable ULTRON workflows and the engineering delegation policy.
- **Workspaces** — project folders inspected by the engineering engine or used by the Control Center's staged-change workflow.

## Quick start

Requirements: Windows 10/11 and Node.js 22 or later.

```powershell
Set-Location "$env:USERPROFILE\ULTRON"
npm run check
npm run self-test
.\ultron-scripts\launch-ultron.ps1
```

The launcher registers and verifies a per-user **Interactive / Highest** logon task through the normal Windows UAC consent flow when needed. Subsequent logons start ULTRON with the highest token available to that same Windows account, without asking for UAC consent on every logon. Open **http://127.0.0.1:8765**. The Control Center listens on loopback only.

Verify the persistent startup configuration:

```powershell
.\ultron-scripts\verify-admin-startup.ps1
```

To run in the foreground:

```powershell
.\ultron-scripts\run-ultron.ps1
```

To check it:

```powershell
.\ultron-scripts\check-health.ps1
```

To safely restart ULTRON (the script refuses to restart while a mission or system operation is active):

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\ultron-scripts\restart-ultron.ps1
```

To stop ULTRON and its watchdog with verified process checks:

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\ultron-scripts\stop-ultron.ps1
```

These commands use a process-scoped execution-policy override; they do not change the machine-wide PowerShell policy. ULTRON's Control Center and Desktop Companion run in the logged-in owner's interactive session with the **Highest available token** when the owner's Windows account is a member of Administrators. The separately installed Privileged OS Broker remains a protected LocalSystem service with a narrow typed action allowlist. UAC, secure desktop protections and explicit owner confirmation for privileged mutations remain enabled; this is not unrestricted SYSTEM access.

## First-time setup

1. Start the Control Center and configure a Cloud or Local OpenAI-compatible model in **Model & Settings**.
2. Configure the assistant runtime locally with its own setup/login command. Never paste API keys into chat or commit them to this repository.
3. Register the engineering bridge with the assistant runtime using the steps in [MCP integration](ultron-integrations/ultron-mcp/README.md).
4. Install the ULTRON engineering skill using [the skill guide](ultron-skills/engineering/SKILL.md).
5. Telegram and WhatsApp integrations are intentionally excluded from this V2 scope and remain disconnected.

## Safe engineering workflow

The ULTRON Engineering Engine bridge provides:
- `engineering_status` — checks whether the local engineering runtime is installed.
- `engineering_inspect` — inspects a disposable copy of a selected workspace without editing it.
- `engineering_propose_changes` — runs a bounded proposal workflow on a disposable copy, verifies the result and stages the diff into Pending Approvals.
- `self_improvement_propose` — runs a ULTRON source-only sandbox proposal, independent review, one bounded repair/re-review cycle and trusted checks before staging. Model-initiated external ChatGPT handoff is disabled; any external review must be manually initiated and submitted by the owner.

The bridge does not directly modify the original project, install software, deploy, or expose a general shell tool. Each proposed source change remains pending until the owner reviews and approves it in the dashboard.

## Main structure

```text
ULTRON/
├── ultron-apps/
│   ├── control-center/      # Dashboard HTTP server (:8765) and web UI
│   └── desktop-ui/          # Lightweight native Python Tkinter overlay UI
├── ultron-core/                    # Memory, model router, orchestrator, desktop client and tools
├── ultron-engines/                 # Native C++20 UIA engine, Antigravity SDK, vision, voice, local-llm
├── ultron-integrations/            # MCP and messaging connectors
├── ultron-skills/                  # Reusable ULTRON skills
├── ultron-workspaces/projects/     # User project workspaces
├── ultron-workspaces/scratch/      # Disposable inspection copies
├── ultron-storage/                 # Storage policy; live data stays under %LOCALAPPDATA%\ULTRON
├── ultron-config/                  # Non-secret configuration templates
├── ultron-scripts/                 # Windows lifecycle, health and broker scripts
├── ultron-tests/                   # Automated integration and native tests
├── ultron-docs/                    # Architecture, install, security, audits and roadmaps
├── ultron-logs/                    # Active runtime PIDs/logs (+ ultron-logs/archive/ for past diagnostics)
├── ultron-backups/                 # Local rollback archives (not committed)
├── ULTRON.bat               # Canonical safe-memory stack launcher
├── AGENT_MEMORY.md          # Canonical owner-approved agent goals and operating contract
├── MEMORY.md                # Current verified project state and operating goals
└── CHANGELOG.md             # Why each project change was made
```

## Data and privacy

The Control Center stores live memory, task history, provider configuration and approvals under `%LOCALAPPDATA%\ULTRON`, not in the source tree. Provider secrets are protected with Windows DPAPI for the current Windows account. Scratch inspection copies are disposable. Review [Security](ultron-docs/security.md) before connecting untrusted workspaces.

## Hardware profile

The target PC has a Ryzen 5 5500U, 8 GB RAM and integrated Radeon graphics. Use Cloud inference for deep engineering tasks; keep local inference small and optional.

## Honest limitations

- The assistant and engineering engine are separate upstream runtimes behind ULTRON-owned names and adapters; ULTRON does not replace their installed executables.
- The engineering MCP bridge can stage verified changes for owner approval; it does not directly overwrite source workspaces. Its child runtime runs with the current Windows user's permissions and is not an OS-level security sandbox.
- A live model-driven ULTRON self-edit cycle still requires an authenticated model/provider in the Engineering Engine runtime; this machine's last attempt stopped before editing because no model was authenticated.
- The messenger connectors are not configured.
- 24/7 availability requires a powered-on PC, an active Windows session, a configured model provider and a separately verified gateway/startup setup.
- This is a local single-user prototype, not a hardened public or multi-user service.

## ULTRON V2 upgrade foundations

The `ultron-v2` branch adds a unified Memory Gateway (metadata and relationship triples), configurable fast/planner/deep/vision/engineer model roles, schema-constrained DAG validation with deterministic fallback, and a shared tool execution/evidence contract with trace IDs. Model-generated planning is opt-in (`ULTRON_DYNAMIC_DAG_PLANNER=1`). These are foundations, not a claim that every planned V2 capability is complete.

Read [ULTRON V2 Master Upgrade Roadmap](ultron-docs/roadmaps/ULTRON-V2-MASTER-UPGRADE.md) for the per-item implementation status and acceptance gates. Run `npm run test:v2` for the focused cross-platform V2 checks.

## ULTRON Full Operator architecture

- Read [AGENT_MEMORY.md](AGENT_MEMORY.md) before any agent or engineering work. It is loaded into the assistant's project context.
- Read [Full Operator Architecture](ultron-docs/full-operator-architecture.md) and [Documentation Index](ultron-docs/README.md) (বাংলা গাইড: [start-here-bn.md](ultron-docs/start-here-bn.md)) for the complete capability map, Windows layers, permissions, roadmap and Definition of Done.
- The native Windows client uses one serialized JSON-line process. Exposed tools include metrics/window inventory, UIA inspection and target-bound actions, local screen capture, window management, bounded keyboard/mouse input, and verified app/system adapters.
- Unbounded mouse/input, clipboard capture, unrestricted shell access, direct machine-wide privileged changes and external submissions are not available to model tool calls. Privileged service actions are typed/allowlisted and require owner confirmation through the Broker. Full-screen capture can still depend on an unlocked interactive Windows session.
- Read [MEMORY.md](MEMORY.md) for current verified project state. Append the reason, result and validation of every meaningful edit to [CHANGELOG.md](CHANGELOG.md).

## Project memory and changes

Read [MEMORY.md](MEMORY.md) and [AGENT_MEMORY.md](AGENT_MEMORY.md) before changing system behavior. After every meaningful edit, append the reason, result and validation to [CHANGELOG.md](CHANGELOG.md).

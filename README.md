# ULTRON

**A local-first personal AI system for autonomous operation of the owner's Linux desktop, applications, hardware peripherals, and system workflows.**

ULTRON is the product and project identity. Its Control Center dashboard, orchestration core, assistant runtime, Linux native agent, engineering engine, skills, and workspaces are maintained together under this repository. ULTRON v3 runs in **permanent Autonomous Mode** with only an Emergency Kill-Switch and a compact Catastrophic Destructive Guard.

## System modules

- **Control Center & Desktop UI (`Ultrons.Interface/`)** — local HTTP dashboard (`:8765` in `control-center/`) plus native lightweight Python Tkinter overlay (`desktop-ui/ultron_minimal.py`) for chat, dedicated per-agent dashboards, tasks, memory, skills, model settings, hardware/audio/camera inspection, autonomous file changes with rollback, and the Emergency Kill-Switch.
- **Shared Brain & Orchestrator (`Ultrons.Brain/`)** — 5 primary logical agents (`ULTRON`, `JARVIS`, `MAYA`, `FRIDAY`, `PRERONA` in `Ultrons.Agents/profiles/ecosystem.json`) over 12 specialist roles (`Ultrons.Agents/profiles/*/AGENT.md`), one central Brain Model inference queue (`Ultrons.Brain/runtime/brain-queue.mjs`, `maxConcurrent=1` for 12 GB RAM), isolated per-agent SQLite chat threads (`conversation-store.mjs`), schema-validated goal DAG planning, and `system-graph.mjs` knowledge indexing.
- **Security & Policy (`Ultrons.Security/`)** — Permanent Autonomous Mode policy engine (`policy/`), Emergency Kill-Switch, compact Catastrophic Destructive Guard, SHA-256 audit chain, and allowlisted PolicyKit privileged operations (`privileged/`).
- **Isolated Memory (`Ultrons.Memory/`)** — 5-tier SQLite + FTS5 persistent store (`store/`), isolated per-agent Hindsight memory scopes with explicit authorized cross-scope handoffs, SHA-256 tamper-evident `audit_trail`, `MEMORY.md`, and `AGENT_MEMORY.md`.
- **2D Desktop App Control (`Ultrons.Execution/app-adapters/desktop-control.mjs`)** — AT-SPI2-primary semantic interaction for registered Linux apps (`editor`, `files`, `firefox`, `chrome`, `edge`, `calculator`, `settings`, `vscode`, `vlc`, `gimp`, `libreoffice`) and visible desktop windows under one serialized foreground Desktop Actor (`withDesktopInputLock` / `getDesktopActorStatus()`).
- **Linux Native Engine (`Ultrons.Execution/engines/linux-native/linux_agent.py`)** — serialized JSON-line + CLI Linux perception/control worker using `AT-SPI2` (`gi` with bounded `Atspi.set_timeout`), `PipeWire`/`wpctl`, `V4L2`/`GStreamer`, `sysfs`, `lspci`/`lsusb`, and `powerprofilesctl`.
- **Voice Engine (`Ultrons.Execution/engines/voice-engine/linux_mic_capture.py`)** — PipeWire/ALSA microphone capture with 24-band waveform probing and opt-in local Whisper STT (`ULTRON_ENABLE_AUXILIARY_STT_MODEL=1`, disabled by default).
- **Local LLM Engine (`Ultrons.Brain/local-llm/`)** — 12 GB RAM hardware profile (`get12GBRamProfile`), local server probe helpers, and single-slot local Brain Model enforcement (`OLLAMA_MAX_LOADED_MODELS=1`, `OLLAMA_NUM_PARALLEL=1`). Auxiliary vision (`Mirage`), STT (`Whisper`), and embedding models are disabled by default unless explicitly configured.
- **ULTRON Engineering Engine (`Ultrons.Execution/engines/code-engine/`)** — specialist coding/research runtime behind a ULTRON-owned local stdio MCP bridge (`mcp-server.mjs`) with disposable sandbox verification, autonomous patch application, and rollback backups.
- **Skills & Workspaces** — reusable ULTRON skills (`Ultrons.Agents/skills/`) and user project workspaces (`Ultrons.Runtime/workspaces/projects/`).

## Quick start (Linux)

Requirements: Ubuntu / Debian-based Linux x86_64 (verified on Ubuntu 26.04 LTS), Node.js 22+, `/usr/bin/python3` with PyGObject (`python3-gi`, `gir1.2-atspi-2.0`), and `.venv` (Python 3.12 via `uv`). See [Linux Setup Guide](Ultrons.Architecture/docs/install-linux.md).

```bash
export PATH="$HOME/.local/bin:$PATH"
npm run test:linux
./ultron.sh
```

The Control Center listens on loopback only at **http://127.0.0.1:8765**.

Lifecycle scripts in `Ultrons.Runtime/scripts/`:
- `./Ultrons.Runtime/scripts/preflight.sh` — validates Node.js, `.venv`, `linux_agent.py`, `PipeWire`, and `$XDG_DATA_HOME/ultron`.
- `./Ultrons.Runtime/scripts/start-ultron.sh [--no-ui]` — starts the Control Center daemon and waits for `/api/health`.
- `./Ultrons.Runtime/scripts/check-health.sh` — queries `/api/health`, `/api/engine/status`, `/api/bridges/status`, and `/api/system/inventory`.
- `./Ultrons.Runtime/scripts/restart-ultron.sh` — gracefully restarts the Control Center (refuses while active tasks/missions are running).
- `./Ultrons.Runtime/scripts/stop-ultron.sh` — stops Control Center and voice daemons cleanly.
- `./Ultrons.Runtime/scripts/install-systemd-service.sh [--start]` — installs/verifies the `ultron-v2.service` `systemd --user` daemon unit (`OLLAMA_MAX_LOADED_MODELS=1`, `OLLAMA_NUM_PARALLEL=1`).
- `npm run check && npm run test:v2 && npm run test:linux` — runs syntax verification, 69 isolated Node.js test suites (including per-task suites, `v3-autonomous-policy.test.mjs`, `ecosystem-v5.test.mjs`, `full-30-upgrades-e2e.test.mjs`, and `three-layer-agent-identities.test.mjs`), and Python pytest suites inside temporary `$ULTRON_DATA_DIR` sandboxes.

## First-time setup

1. Start ULTRON (`./ultron.sh`) and configure a Cloud or Local OpenAI-compatible model in **Model & Settings**.
2. Register the engineering bridge using [MCP integration](Ultrons.Execution/integrations/ultron-mcp/README.md) if using an external assistant runtime.
3. Review [Architecture Specification](Ultrons.Architecture/ARCHITECTURE.md), [Documentation Index](Ultrons.Architecture/docs/README.md), and [Ultrons.Memory/AGENT_MEMORY.md](Ultrons.Memory/AGENT_MEMORY.md).

## Main structure

```text
ultron/
├── Ultrons.Brain/          # Orchestrator, runtime, brain-queue, model-router, knowledge, local-llm, antigravity-engine, config
├── Ultrons.Security/       # Permanent autonomous policy engine, kill-switch + Catastrophic Destructive Guard, PolicyKit privileged broker
├── Ultrons.Memory/         # SQLite+FTS5 memory store, Hindsight scopes, audit chain, MEMORY.md, AGENT_MEMORY.md
├── Ultrons.Architecture/   # ARCHITECTURE.md and docs/ (Linux setup, security, roadmap)
├── Ultrons.Agents/         # Agent profiles (ecosystem.json, */AGENT.md), skills/, skill-macros/
├── Ultrons.Execution/      # Tools, missions, desktop, system, app-adapters, voice, games, engines/, integrations/
├── Ultrons.Interface/      # Control Center HTTP/web UI (:8765) and Tkinter Desktop UI
├── Ultrons.Runtime/        # Startup/health/systemd scripts, workspaces/projects & scratch, logs/, backups/, storage/
├── Ultrons.Tests/          # 69 automated Node.js integration & E2E test suites (`npm test`)
├── Containerfile           # Ubuntu 26.04 LTS container build recipe
└── ultron.sh               # Canonical Linux ULTRON launcher
```

## Data and privacy

Live SQLite memory, task history, provider configuration, and change/rollback history live under `$XDG_DATA_HOME/ultron` (`~/.local/share/ultron`), never inside the source tree. Provider API keys are encrypted at rest with `AES-256-GCM` using a `0600`-permissioned local key file (`.ultron-secret.key`). Review [Security](Ultrons.Security/security.md) for the v3 security contract.

## Honest limitations

- On Wayland compositors without explicit remote-desktop portals or screenshots (`grim`/`gnome-screenshot`), cross-window synthetic mouse/key injection and full-screen grabs are restricted by Wayland security boundaries; AT-SPI2 semantic tree inspection/actions, PipeWire audio, V4L2 camera, sysfs hardware telemetry, and APT/systemd controls operate natively.
- Privileged host systemd operations go through the allowlisted PolicyKit broker with postcondition verification and audit logging; local package install/remove/upgrade operations run through the standard package manager, protected only against removal of core OS packages by the Catastrophic Destructive Guard.
- Local single-user runtime; Control Center binds exclusively to `127.0.0.1`.

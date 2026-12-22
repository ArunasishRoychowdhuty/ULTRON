# ULTRON — Shared Brain, Five Independent Personal Agents Architecture

## 1. Core Architectural Principle ("Shared Brain, Independent Personalities")

ULTRON is a Ubuntu-first, self-hosted autonomous AI ecosystem running **five independent personal agents** (`ULTRON`, `JARVIS`, `MAYA`, `FRIDAY`, `PRERONA`) over **one Shared Local Brain Model** (preserving 12 GB RAM budgets with `OLLAMA_MAX_LOADED_MODELS=1`, `OLLAMA_NUM_PARALLEL=1`, `>=1100 MB` reserved for GNOME Wayland), organized strictly into **Three Decoupled Layers**:

```text
                           USER (Web Dashboards / Voice BN+EN / CLI)
                                               │
   ┌───────────────────────────────────────────┴───────────────────────────────────────────┐
   │  LAYER 1: AGENT IDENTITY LAYER                                                        │
   │  agent-identity.mjs + prerona-companion.mjs + ecosystem.json                           │
   │  Strict per-agent personality, communication style, tone, boundaries & zero-bleed      │
   ├───────────────────────────────────────────────────────────────────────────────────────┤
   │  LAYER 2: PERSONAL CONVERSATION LAYER                                                 │
   │  conversation-store.mjs + SQLite agent_conversations + /api/agents/:id/*               │
   │  Isolated per-agent chat history, active topics, Per-Agent Dashboards & Chat UIs       │
   │  (+ PRERONA Motivation & Topic Continuity Engine + Voice-to-Thread Continuity)         │
   ├───────────────────────────────────────────────────────────────────────────────────────┤
   │  LAYER 3: EXECUTION LAYER (Single Shared Brain Model)                                  │
   │  brain-queue.mjs (maxConcurrent=1) -> providers.mjs -> specialist-roles.mjs            │
   │  + TaskDispatcher + Central Policy Engine + Private Memory Scopes (ultron.db FTS5)     │
   └──┬──────────────────┬──────────────────┬──────────────────┬──────────────────┬────────┘
      ▼                  ▼                  ▼                  ▼                  ▼
   ULTRON             JARVIS              MAYA              FRIDAY             PRERONA
 (Strategic)      (Precision OS)     (Obscura+Scrapling)   (Engineering)     (Companion+Mood)
```

- **No Personality Bleed:** Speaking to JARVIS produces precise Linux telemetry; MAYA cites Obscura/Scrapling sources; FRIDAY focuses on code/diffs/tests; ULTRON commands multi-agent missions; PRERONA acts as a warm bilingual companion & motivator.
- **One Shared Brain Model (`brain-queue.mjs`):** Rather than downloading 5 separate heavy LLMs, one canonical local or cloud Brain Model handles generation sequentially through Priority Queue (`urgent > interactive > mission > background`, `maxConcurrent=1`) using logical cognitive profiles (`planner`, `fast`, `engineer`, `deep`, `vision`).

---

## 2. Three-Layer Breakdown

### Layer 1: Agent Identity Layer (`Ultrons.Brain/orchestrator/agent-identity.mjs`, `prerona-companion.mjs`)
| Agent | Personality Profile | Primary Domain | Communication Style |
| :--- | :--- | :--- | :--- |
| **ULTRON** | Strategic, analytical, authoritative | Mission Commander, planning, decisions, delegation | Crisp executive briefings, clear DAG delegation, evidence synthesis |
| **JARVIS** | Professional, precise, technical | Ubuntu Linux, hardware, desktop AT-SPI2/Wayland/uinput control | Composed, exact Linux/hardware telemetry and verified host states |
| **MAYA** | Curious, intelligent, research-oriented | Web browsing, research, verification (Obscura + Scrapling) | Investigative, source-cited summaries naming verified URLs and gaps |
| **FRIDAY** | Technical, creative, engineering-focused | Coding, debugging, Git, software & file engineering | Pragmatic developer style citing exact files, patches, and test results |
| **PRERONA** | Warm, empathetic, conversational, motivational | Bilingual BN/EN companion, mood & goal motivation, routines | Extended attentive Bengali/English dialogue, continuity, non-romantic AI honesty |

- **PRERONA Companion & Motivation Engine (`prerona-companion.mjs`):** Tracks mood (`supportive`, `celebratory`, `motivational`, `warm`), recalls owner goals/plans and mission milestones, continues prior conversation topics naturally across voice and chat, and rejects fake romantic/girlfriend roleplay.

### Layer 2: Personal Conversation Layer (`Ultrons.Brain/runtime/conversation-store.mjs`, `Ultrons.Memory/store/memory-db.mjs`, `Ultrons.Interface/control-center/server/server.mjs`, `web/ecosystem-ui.js`)
- **Isolated SQLite Chat Threads (`agent_conversations` table):** Each primary agent owns an isolated conversation store indexed by `(agent_id, created_at DESC)`, ensuring zero cross-agent history leakage when switching chats or clearing history.
- **Dedicated Per-Agent APIs & Control Center Workspace:**
  - `GET /api/agents/identities`: Identity catalog + per-agent conversation counts & active topics.
  - `GET /api/agents/:id/dashboard`: Independent agent dashboard bundle (identity, memory scope count, skill pack, tool permissions, active topics, isolated thread, and PRERONA companion/motivation state).
  - `GET / DELETE /api/agents/:id/chat/history` & `POST /api/agents/:id/chat(/stream)`: Direct single-agent conversation without sibling routing surprises.
  - `#agent-workspace-card` & `#agent-thread-messages` in `web/index.html` + `web/ecosystem-ui.js` render an independent dashboard and isolated live chat interface for every selected agent.

### Layer 3: Execution Layer (`Ultrons.Brain/runtime/brain-queue.mjs`, `task-dispatcher.mjs`, `Ultrons.Security/policy/policy-engine.mjs`, `Ultrons.Execution/tools/`)
- **ULTRON Orchestration (`ecosystem-mission.mjs`, `goal-dag-planner.mjs`):** `selectAgentsForObjective`, `planDynamicEcosystemDag`, `TaskDispatcher` worker loop + mission artifact sharing, `AgentEventBus`, and interrupted `eco-*` mission resume (`gateway.mjs`, `agents.mjs`).
- **JARVIS Desktop, Hardware & Broker (`linux_agent.py`, `linux-manager.mjs`, `privileged-broker.mjs`):** AT-SPI2 semantic UI trees, XDG Portal `RemoteDesktop` persistent tokens + `ydotool`/`uinput` injection serialized via Desktop Actor lock (`withDesktopInputLock`), PipeWire/nmcli/Bluetooth/thermals/storage/network diagnostics, `autonomousSystemRecover`, and PolicyKit `pkexec`/allowlisted `sudo` broker (`query_service`, `service_logs`, `start_service`, `stop_service`, `restart_service`).
- **MAYA Stealth Web Pipeline (`browser-automation.mjs`, `maya-web-intel.mjs`):** Antigravity **Obscura** (`/home/arun/.local/bin/obscura serve --stealth --platform linux`) primary CDP/V8 engine + **Scrapling** (`/home/arun/.local/bin/scrapling extract --ai-targeted`) anti-bot extraction fallback; exposes `web_research`, `web_workflow`, `browser_wait_for`, `browser_scroll`, `browser_select`, and `web_download_to_file` while keeping `MAYA` strictly isolated from local shell/files.
- **FRIDAY Engineering & Skill Distillation (`friday-engineering.mjs`, `skill-lifecycle.mjs`):** `patch_workspace_file`, `git_intelligence`, `run_build_test_loop`, `analyze_code_and_deps`, and `distillAutonomousSkill` gated by sandbox + benchmark verification.
- **PRERONA Voice & Personal Scheduler (`voice-service.mjs`, `autopilot-scheduler.mjs`):** Bilingual BN/EN ASR normalization, `routeVoiceCommandToAgent` (`POST /api/voice/mission`), and daily/interval/one-shot routines (`schedule_personal_routine`, `list_scheduled_routines`, `delete_scheduled_routine`).

---

## 3. Permanent Autonomous Governance & Catastrophic Guard

1. **Permanent Autonomous Mode:** `getExecutionMode()` / `getExecutionModeSync()` always return `"autonomous"`. There is no Normal mode, approval-token framework, mission lease, RBAC ceiling, workspace boundary, or credential/sensitive-file policy block. All tools and roles, absolute/custom paths, symlinks, `.env`/config files, shell commands, `git push`, `npm publish`, desktop shortcuts, and allowed host operations execute without approval prompts.
2. **Emergency Kill-Switch:** `DATA_ROOT/KILL_SWITCH` halts every action except `linux_release_inputs`. The Control Center shows permanent `AUTONOMOUS` status next to the kill-switch control, with no mode toggle or approval queue.
3. **Catastrophic Destructive Guard:** The central policy engine blocks only catastrophic destructive shell/package commands (result `blockedBy: "catastrophic_guard"`): recursive root/home/system wipes, disk/partition destruction, raw block-device writes, fork bombs, firmware/bootloader destruction, and removal of core OS packages. Ordinary `rm`, `git clean`, `git push`, `npm publish`, `.env` access, and arbitrary absolute paths/cwds/symlinks are allowed.
4. **Remaining Invariants:** MAYA retains its financial-workflow and blocked-binary-download guards; the Emergency Kill-Switch, policy kill-switch check, allowlisted PolicyKit broker with postcondition verification, and SHA-256 hash-chained `audit_trail` remain active.

---

## 4. Memory Namespaces, Storage & Verification

- **SQLite (`ultron.db` under `ULTRON_DATA_DIR` / `~/.local/share/ultron`):**
  - 5 isolated per-agent Hindsight memory scopes: `agent_ultron`, `agent_jarvis`, `agent_maya`, `agent_friday`, `agent_prerona` (`authorizeMemoryHandoff` required for cross-scope recall).
  - 5 isolated per-agent conversation threads (`agent_conversations`).
  - Tamper-evident SHA-256 `audit_trail`, `missions`, `task_dag`, `task_traces`, and `agent_messages`.
- **Verification Suites:** `npm run check`, `npm test` (69 JS suites including `v3-autonomous-policy.test.mjs`, `full-30-upgrades-e2e.test.mjs`, and `three-layer-agent-identities.test.mjs`), `npm run test:python` (Python `pytest` suites), and `npm run test:linux`.

---

## 5. Domain-Separated Repository Layout (`Ultrons.*`)

```text
ultron/
├── Ultrons.Brain/          # orchestrator/, runtime/, model-router/, knowledge/, local-llm/, antigravity-engine/, config/
├── Ultrons.Security/       # policy/ (policy-engine, mode-store, index), privileged/ (broker & ops), security.md
├── Ultrons.Memory/         # store/ (memory-db, memory-gateway, vector-memory, hermes-sync, owner-profile), MEMORY.md, AGENT_MEMORY.md
├── Ultrons.Architecture/   # ARCHITECTURE.md, docs/ (Linux setup, roadmap, feature guides)
├── Ultrons.Agents/         # profiles/ (ecosystem.json & 12 specialist AGENT.md specs), skills/, skill-macros/
├── Ultrons.Execution/      # tools/, missions/, desktop/, system/, app-adapters/, voice/, engines/, integrations/
├── Ultrons.Interface/      # control-center/ (:8765 HTTP API + web dashboards), desktop-ui/ (ultron_minimal.py orb)
├── Ultrons.Runtime/        # scripts/ (start, stop, preflight, health, systemd), workspaces/, backups/, logs/, storage/
└── Ultrons.Tests/          # 69 automated Node.js verification suites & self-test.mjs
```

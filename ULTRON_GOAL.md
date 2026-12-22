# ULTRON V2 — Master Goal, Architecture & Execution Blueprint

> **Core Mission:** Build a real-time, human-like **AI-Based Personal Operating System** powered by **one single multimodal LLM brain** with **five distinct agent personalities** that controls the laptop as fast and naturally as its own body.

---

## 1. Core Vision & Design Principles

1. **One Brain, Five Personalities:** A single active multimodal LLM model drives the entire system. It automatically selects the right personality based on the user's task — or switches instantaneously when called by name (e.g., *"হে মিয়া"*, *"মিয়াকে ডাকো"*, *"প্রেরনাকে ডাকো"*, *"ফ্রাইডে"*, *"জার্ভিস"*).
2. **Direct Native OS Control (Body-Like Speed):** Minimize third-party wrappers and slow GUI clicking. Talk directly to Ubuntu's native kernel, D-Bus, PipeWire, AT-SPI2, `/dev/uinput`, `sysfs`, and persistent terminal (`PTY`/`tmux`) layers for sub-second execution.
3. **Zero-Screenshot-First GUI Philosophy:** Never take repeated screenshots by default. Use direct OS/App APIs first, then the live AT-SPI2 accessibility UI tree, then kernel `/dev/uinput`. Capture a visual snapshot **only as a last-resort fallback** when the UI tree is empty (games, canvases, raw images).
4. **True Autonomous Control (Permanent, Destructive-Only Guard):** ULTRON runs permanently in `autonomous` mode and never blocks legitimate work. Everything (`sudo`, installs, updates, services, `gsettings`, `git push`, npm publish, credentials/passwords, `.env`, policy files) is allowed — **only** catastrophic system/drive/BIOS/fork-bomb destruction and core OS package removal are blocked. There is no Normal mode, approval token, mission lease, role ceiling, or workspace boundary.
5. **Human-Like Live Presence:** Always-on low-latency voice (60ms VAD + instant barge-in), real-time OS event awareness (notifications, battery, USB, downloads), and distinct natural Bengali/English voices for each agent.
6. **Self-Improvement (Deferred):** Autonomous self-modification and self-improving loops will be added only after full OS control, speed, and 5-agent reliability are 100% solid.

---

## 2. The 5-Agent Single-Brain System

All 5 agents share the same underlying LLM brain and have **1-hop direct access** to core fast OS controls (volume, brightness, media, app launch, shell/terminal) so any active persona can immediately execute quick laptop commands without slow delegation hops.

| Agent | Trigger Aliases | Core Domain & Skills | Personality & Voice |
| :--- | :--- | :--- | :--- |
| **ULTRON** | `ultron`, `আল্ট্রন` | Master Orchestrator, multi-agent DAG coordination, direct fast OS & terminal control, proactive OS triggers | Authoritative, razor-sharp, decisive (deep male voice) |
| **JARVIS** | `jarvis`, `জার্ভিস` | Ubuntu system administration, hardware (`ideapad_acpi`, PipeWire, Bluetooth, Wi-Fi), desktop/window control, services | Calm, precise, butler-like systems engineer (clear male voice) |
| **MAYA** | `maya`, `মিয়া`, `মিয়া`, `মায়া` | Live web research, CDP stealth browser automation, web workflows, downloads & online tasks | Smart, quick, expressive (natural female voice) |
| **FRIDAY** | `friday`, `ফ্রাইডে` | Software engineering, debugging, persistent `PTY`/`tmux` dev servers, Git workflows, workspace file editing | Crisp, practical, builder-focused developer (focused female voice) |
| **PRERONA** | `prerona`, `প্রেরনা`, `প্রেরণা` | Daily companion, routines, schedules, personal files, natural Bengali/English conversation & quick actions | Warm, empathetic, human-like Bengali/English companion (warm female voice) |

---

## 3. How ULTRON Works End-to-End

### A. Input & Perception Layer (Always-On Nervous System)
- **Voice Input:** 20ms-frame adaptive local VAD (`linux_mic_capture.py`, verified 60ms speech onset) + instant TTS barge-in cancellation (`spd-say` / neural TTS kill) + wake-word & live STT.
- **OS Event Bus (`agent-event-bus.mjs` + `os-event-daemon.mjs`):** Native Ubuntu `dbus-monitor` (desktop notifications, UPower battery) and `udevadm monitor` (USB devices) push deduplicated, priority-pruned events into the active brain context.
- **Zero-Wait Context:** OS desktop snapshot cached in memory (5s TTL, async background refresh) so simple chat or quick commands never block for 3.5 seconds before calling the LLM.

### B. Zero-Screenshot-First 4-Tier GUI & Execution Pipeline
1. **Tier 1 — Direct OS / App API (0–15ms):** Direct D-Bus (`org.freedesktop.*`, MPRIS media, NetworkManager, BlueZ), PipeWire (`wpctl`/native), `sysfs` (brightness, Lenovo battery/thermal), `gsettings`, `systemd`, CDP (Chrome/VS Code DOM), and Persistent Terminal (`PTY`/`tmux`).
2. **Tier 2 — Live Event-Driven AT-SPI2 UI Tree (15–50ms):** Background AT-SPI2 daemon maintains a lightweight indexed list of interactive elements in the active window (`[1] Button "Send"`, `[2] Input "Search"`). LLM acts directly via `doAction` / `setTextContents` without moving the mouse.
3. **Tier 3 — AT-SPI2 Bounds + Kernel `/dev/uinput` + Wayland Clipboard (20–40ms):** If semantic invoke fails, click exact AT-SPI2 element center via persistent `/dev/uinput` fd, or paste long text in 5ms via Wayland clipboard + `Ctrl+V`.
4. **Tier 4 — Multimodal Vision Snapshot (Fallback Only):** Triggered automatically **only** when AT-SPI2 returns an empty tree (games, Figma/Blender canvases, raw images/PDFs). Uses SHA-256 deduplication to avoid re-sending unchanged frames.

### C. Persistent Terminal Control (`terminal_session`)
- Full interactive shell lifecycle (`start`, `send_input`, `read_output`, `send_ctrl_c`, `list`, `kill`) so `ULTRON`, `FRIDAY`, and `JARVIS` can run long-lived dev servers (`npm run dev`, `python3`, `docker logs -f`, `ssh`), monitor live logs, fix errors, and restart processes seamlessly.

---

## 4. Security & Autonomous Control Contract

Enforced in `Ultrons.Security/policy/policy-engine.mjs`, `Ultrons.Security/privileged/privileged-broker.mjs`, `Ultrons.Execution/system/linux-manager.mjs`, and `Ultrons.Execution/tools/tools.mjs`:

- **Permanent Autonomous Mode (ALLOWED):**
  - All non-destructive shell & `sudo` / `pkexec` / `su` commands (including piped and chained commands).
  - Package installs, updates, upgrades, and uninstalls (`apt`, `dpkg`, `snap`) except removal of core OS packages.
  - All valid `systemd` system and user services, all GNOME `gsettings`, all `git push` (including `--force`), `npm publish`, `docker push`.
  - Full file access, credentials/passwords/`.env`/`.ssh`/`providers.json`, `passwd`/`chpasswd`, policy file access, arbitrary absolute paths/cwds/symlinks, and all browser/app workflows.
- **Permanent Autonomous Mode — BLOCKED (System-Level Catastrophic Destructive Guard):**
  - Catastrophic recursive deletion: `rm -rf /`, `sudo rm -rf /`, `rm -rf /*`, `rm -rf ~`, `rm -rf /etc`, `--no-preserve-root`.
  - Drive / partition / raw block-device destruction: `mkfs*`, `wipefs`, `fdisk`, `sfdisk`, `cfdisk`, `parted`, `gparted`, `mkswap`, `shred`, `blkdiscard`, `dd if=...`, direct writes to `/dev/sd*`, `/dev/nvme*`, `/dev/mmcblk*`, `/dev/vd*`.
  - BIOS / UEFI / firmware destructive operations: `flashrom`, `fwupdmgr`, `efibootmgr` delete (`-B`/`-O`), deleting/writing `/sys/firmware/efi`.
  - Fork bombs (`:(){ :|:& };:`).
  - Removal of core OS packages (`systemd`, `linux-image*`, `libc6`, `bash`, `sudo`, etc.).
- **Emergency Kill-Switch:** `DATA_ROOT/KILL_SWITCH` blocks every action except `linux_release_inputs`.
- **Control Center:** displays permanent `AUTONOMOUS` status next to the Emergency Kill-Switch; no mode toggle or approval walls exist.

---

## 5. Current Status & Phased Implementation Roadmap

### Completed & Verified on Live Ubuntu Laptop
- [x] Direct kernel `/dev/uinput` (`root:input`), passwordless `/etc/sudoers.d/ultron-broker`, AT-SPI2 enabled.
- [x] Persistent `_PERSISTENT_UINPUT_FD` in `linux_agent.py` + `cmd_dbus_native` + `cmd_screen_ocr`.
- [x] Asynchronous OS Event Bus (`dbus-monitor` + `udevadm monitor`) wired into Control Center startup/shutdown.
- [x] 20ms-frame Local Adaptive VAD (verified 60ms speech onset) + instant TTS barge-in cancellation.
- [x] Multimodal Vision base64 attachment with SHA-256 deduplication + live specialist DAG execution.
- [x] ULTRON v3 permanent Autonomous Mode + Emergency Kill-Switch + Catastrophic Destructive Guard verified (69 Node.js suites, `v3-autonomous-policy.test.mjs` 9-case regression matrix).

### Phase 1 — Sub-Second Direct Execution & Full Terminal Control (Next Up)
- [ ] **All-5-Agent Fast OS Access (`agent-registry.mjs`):** Unlock direct fast OS tools (`linux_dbus_native`, `linux_system_action`, `run_shell_command`, `terminal_session`, `launch_app`, `open_url`) across all 5 agents (`ULTRON`, `JARVIS`, `MAYA`, `FRIDAY`, `PRERONA`) + add missing `move_resize` to `desktop_app_control` schema.
- [ ] **Zero-Wait Execution (`agents.mjs` + `desktop-control.mjs` + `brain-queue.mjs`):** 5-second async cached OS snapshot, lightweight post-action verification (skip heavy double `uia_tree` dumps unless needed), compact role-scoped tool schemas, and parallel brain queue concurrency for cloud LLM calls.
- [ ] **Fast D-Bus Media & Audio (`linux_agent.py`):** Direct `<20ms` volume (`volume_set`, `volume_delta`, `mute`), MPRIS media (`play_pause`, `next`, `prev`), brightness, and power profile actions.
- [ ] **Persistent Terminal Controller (`terminal-manager.mjs`):** Full interactive PTY/`tmux` session management tool (`terminal_session`).

### Phase 2 — Native Wayland Compositor & Live UI Tree Power
- [ ] **Persistent Event-Driven AT-SPI2 Live Tree Daemon:** Indexed element map (`#1`, `#2`, `#3`) updated on AT-SPI2 events + automatic Tier-4 vision fallback only when tree is empty.
- [ ] **ULTRON GNOME Shell Extension (`org.ultron.Compositor`):** `<2ms` native Wayland window list, focus, move, resize, tiling, workspace switching, and live `WindowFocused` signals.
- [ ] **Wayland Clipboard Instant Paste:** 5ms text injection via `wl-copy` + `/dev/uinput` `Ctrl+V`.
- [ ] **Unix Domain Socket Daemon (`/run/user/1000/ultron.sock`):** Replace stdio pipe IPC with `<0.5ms` concurrent socket transport.

### Phase 3 — Human-Like 5-Agent Voice & Live Brain Connection
- [ ] **Neural 5-Agent TTS (`edge-tts` / `piper`):** Wire real Bengali & English neural voices per agent with PipeWire per-app audio ducking and instant barge-in.
- [ ] **Always-On Wake Word & Live STT:** Local wake-word detection (`"হে আল্ট্রন"`, `"হে মিয়া"`, `"প্রেরনা"`) + low-latency speech-to-text.
- [ ] **Active Multimodal LLM Configuration:** Configure primary multimodal model in `/home/arun/.local/share/ultron/providers.json` + install `tesseract` and `wmctrl`.

### Phase 4 — Hardware Nervous System & Proactive Autonomy
- [ ] **Lenovo IdeaPad ACPI Control:** Direct `sysfs` toggles for Battery Conservation Mode, Rapid Charge, and Fan/Thermal profiles.
- [ ] **Kernel `inotify` 5ms File Indexer:** Real-time SQLite FTS5 index across `~/Desktop`, `~/Documents`, `~/Downloads`, and projects.
- [ ] **Proactive OS Trigger Rules:** Automatic reactions to low battery, USB plug-in, downloads, and urgent notifications.

### Phase 5 — Self-Improving OS Loop (Deferred)
- [ ] Safe autonomous self-diagnostics, skill synthesis, and iterative capability expansion once Phases 1–4 are battle-tested.

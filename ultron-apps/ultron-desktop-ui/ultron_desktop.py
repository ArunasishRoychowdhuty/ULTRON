"""ULTRON OS Lightweight Native Python Desktop UI (Zero-Browser, Saves ~900+ MB RAM).

Provides full bilingual (Bengali + English) offline Always-On Voice Capture via
Windows built-in microphone, live audio waveform HUD, and complete Windows
desktop, UIA, System Manager, Broker, Mission, Memory, Skill, and Model controls.
"""
from __future__ import annotations

import argparse
import ctypes
from ctypes import wintypes
import json
import os
import queue
import sys
import threading
import time
import tkinter as tk
from tkinter import messagebox, scrolledtext, ttk
import urllib.error
import urllib.parse
import urllib.request

DEFAULT_BASE_URL = os.environ.get("ULTRON_URL", "http://127.0.0.1:8765").rstrip("/")

BG_MAIN = "#070c14"
BG_PANEL = "#0e1726"
BG_CARD = "#111d2e"
BG_INPUT = "#0a121d"
BORDER = "#1e324a"
FG_TEXT = "#e6eef8"
FG_MUTED = "#849ab4"
ACCENT = "#38bdf8"
CYAN_GLOW = "#67e8f9"
CRIMSON = "#f43f5e"
OK_GREEN = "#22c55e"
WARN_AMBER = "#f59e0b"


def _read_local_api_token() -> str:
    data_dir = os.environ.get("ULTRON_DATA_DIR") or os.path.join(
        os.environ.get("LOCALAPPDATA") or os.path.expanduser("~"), "ULTRON"
    )
    try:
        with open(os.path.join(data_dir, "local-api.token"), "r", encoding="utf-8") as fh:
            return fh.read().strip()
    except OSError:
        return os.environ.get("ULTRON_API_TOKEN", "").strip()


def api_request(base_url: str, path: str, method: str = "GET", payload: dict | None = None, timeout: float = 120.0) -> dict:
    url = base_url + path
    headers = {"Accept": "application/json"}
    token = _read_local_api_token()
    if token:
        headers["X-Ultron-Token"] = token
    data = None
    if payload is not None:
        data = json.dumps(payload).encode("utf-8")
        headers["Content-Type"] = "application/json"
        headers["Origin"] = base_url
    elif method in ("POST", "DELETE"):
        headers["Origin"] = base_url
        if method == "POST":
            headers["Content-Type"] = "application/json"
            data = b"{}"
    req = urllib.request.Request(url, data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            raw = resp.read().decode("utf-8", errors="replace")
            return json.loads(raw) if raw.strip() else {"ok": True}
    except urllib.error.HTTPError as exc:
        body = exc.read().decode("utf-8", errors="replace")
        try:
            err_json = json.loads(body)
            raise RuntimeError(err_json.get("error") or f"HTTP {exc.code}")
        except json.JSONDecodeError:
            raise RuntimeError(f"HTTP {exc.code}: {body[:240]}")


MOD_ALT = 0x0001
MOD_CONTROL = 0x0002
MOD_NOREPEAT = 0x4000
VK_U = 0x55
WM_HOTKEY = 0x0312
WM_QUIT = 0x0012
OS_HOTKEY_ID = 0x554C


def get_active_foreground_window(exclude_pid: int | None = None) -> dict:
    """Capture the current active OS window HWND, PID, and title in the active user session."""
    if os.name != "nt":
        return {"hwnd": 0, "pid": 0, "title": ""}
    try:
        user32 = ctypes.windll.user32
        hwnd = int(user32.GetForegroundWindow() or 0)
        if not hwnd:
            return {"hwnd": 0, "pid": 0, "title": ""}
        pid = wintypes.DWORD(0)
        user32.GetWindowThreadProcessId(wintypes.HWND(hwnd), ctypes.byref(pid))
        if exclude_pid is not None and int(pid.value) == int(exclude_pid):
            return {"hwnd": 0, "pid": 0, "title": ""}
        length = int(user32.GetWindowTextLengthW(wintypes.HWND(hwnd)) or 0)
        title = ""
        if length > 0:
            buf = ctypes.create_unicode_buffer(length + 1)
            user32.GetWindowTextW(wintypes.HWND(hwnd), buf, length + 1)
            title = buf.value.strip()
        return {"hwnd": hwnd, "pid": int(pid.value), "title": title}
    except Exception:
        return {"hwnd": 0, "pid": 0, "title": ""}


class _GlobalHotkeyThread(threading.Thread):
    """Dedicated Win32 message-pump thread for the user-session Ctrl+Alt+U global hotkey."""

    def __init__(self, on_trigger):
        super().__init__(daemon=True, name="ultron-os-hotkey")
        self._on_trigger = on_trigger
        self._thread_id = 0
        self.registered = False
        self.ready = threading.Event()

    def run(self) -> None:
        if os.name != "nt":
            self.ready.set()
            return
        user32 = ctypes.windll.user32
        kernel32 = ctypes.windll.kernel32
        self._thread_id = int(kernel32.GetCurrentThreadId())
        msg = wintypes.MSG()
        # Ensure this thread creates its Win32 message queue before RegisterHotKey.
        user32.PeekMessageW(ctypes.byref(msg), None, 0, 0, 0)
        self.registered = bool(
            user32.RegisterHotKey(None, OS_HOTKEY_ID, MOD_CONTROL | MOD_ALT | MOD_NOREPEAT, VK_U)
        )
        self.ready.set()
        if not self.registered:
            return
        try:
            while user32.GetMessageW(ctypes.byref(msg), None, 0, 0) > 0:
                if msg.message == WM_HOTKEY and int(msg.wParam) == OS_HOTKEY_ID:
                    self._on_trigger()
        finally:
            user32.UnregisterHotKey(None, OS_HOTKEY_ID)

    def stop(self) -> None:
        if os.name == "nt" and self._thread_id:
            try:
                ctypes.windll.user32.PostThreadMessageW(wintypes.DWORD(self._thread_id), WM_QUIT, 0, 0)
            except Exception:
                pass


class UltronDesktopApp:
    def __init__(self, root: tk.Tk, base_url: str = DEFAULT_BASE_URL, smoke_mode: bool = False):
        self.root = root
        self.base_url = base_url
        self.smoke_mode = smoke_mode
        self.history: list[dict] = []
        self.state_data: dict = {}
        self.bridges_data: dict = {}
        self.windows_list: list[dict] = []
        self.busy = False

        self.root.title("ULTRON OS · Native Desktop Command Center")
        self.root.geometry("1220x790")
        self.root.minsize(960, 620)
        self.root.configure(bg=BG_MAIN)

        self.speak_var = tk.BooleanVar(value=False)
        self.voice_mode_var = tk.StringVar(value="off")
        self.voice_lang_var = tk.StringVar(value="auto")
        self.whisper_model_var = tk.StringVar(value="base")
        self.voice_autosend_var = tk.BooleanVar(value=True)
        self.voice_hw_var = tk.StringVar(value="Win Mic: Detecting...")
        self.voice_db_var = tk.StringVar(value="OFF")
        self.voice_live_var = tk.StringVar(value="Select ON (Always) or click VOICE COMMAND to capture বাংলা + English.")

        self.workspace_var = tk.StringVar(value="sample-project")
        self.sys_cat_var = tk.StringVar(value="peripherals")
        self.broker_svc_var = tk.StringVar(value="Spooler")
        self.task_type_var = tk.StringVar(value="general")
        self.mem_cat_var = tk.StringVar(value="semantic")
        self.mem_search_var = tk.StringVar(value="")
        self.skill_cat_var = tk.StringVar(value="custom")
        self.config_file_var = tk.StringVar(value="AGENT_MEMORY.md")

        self.provider_mode_var = tk.StringVar(value="local")
        self.local_base_var = tk.StringVar(value="http://127.0.0.1:11434/v1")
        self.local_model_var = tk.StringVar(value="")
        self.cloud_base_var = tk.StringVar(value="https://api.openai.com/v1")
        self.cloud_model_var = tk.StringVar(value="")
        self.discovered_models: list[str] = []
        self.model_ram_warn_var = tk.StringVar(value="Checking local model RAM fit...")

        self.status_var = tk.StringVar(value="Connecting to ULTRON...")
        self.telemetry_var = tk.StringVar(value="Free RAM: — | Model: — | Broker: —")
        self.attach_window_var = tk.BooleanVar(value=True)
        self.target_window: dict = {"hwnd": 0, "pid": 0, "title": ""}
        self.target_window_var = tk.StringVar(value="Active OS Target: Desktop (press Ctrl+Alt+U over any window)")

        self._sse_stop = threading.Event()
        self._sse_thread: threading.Thread | None = None
        self._hotkey_thread: _GlobalHotkeyThread | None = None
        self._ui_queue: queue.SimpleQueue = queue.SimpleQueue()
        self._closing = False
        self._voice_synced = False
        self._awake_until = 0.0
        self._tts_cooldown_until = 0.0
        self._last_voice_key = ""
        self._last_voice_ts = 0.0
        self._wave_bars: list[int] = []

        self.local_model_var.trace_add("write", lambda *_: self._update_model_ram_hint())
        self.provider_mode_var.trace_add("write", lambda *_: self._update_model_ram_hint())

        self._configure_styles()
        self._build_layout()
        self.root.bind("<Control-Alt-u>", lambda _e: self._toggle_overlay_from_hotkey(self.target_window))
        self.root.bind("<Control-Alt-U>", lambda _e: self._toggle_overlay_from_hotkey(self.target_window))
        self.root.protocol("WM_DELETE_WINDOW", self._on_close)
        if not smoke_mode:
            self._start_global_hotkey()
            self.root.after(40, self._drain_ui_queue)
            self.root.after(50, self.refresh_all)
            self.root.after(750, self._poll_foreground_target)
            self.root.after(15000, self._periodic_refresh)

    def _configure_styles(self) -> None:
        style = ttk.Style(self.root)
        try:
            style.theme_use("clam")
        except tk.TclError:
            pass
        style.configure("TNotebook", background=BG_MAIN, borderwidth=0)
        style.configure("TNotebook.Tab", background=BG_PANEL, foreground=FG_MUTED, padding=(14, 7), font=("Segoe UI", 9, "bold"))
        style.map("TNotebook.Tab", background=[("selected", "#152b3d")], foreground=[("selected", CYAN_GLOW)])
        style.configure("ULTRON.TFrame", background=BG_MAIN)
        style.configure("Panel.TFrame", background=BG_PANEL)
        style.configure("Treeview", background=BG_INPUT, foreground=FG_TEXT, fieldbackground=BG_INPUT, borderwidth=0, rowheight=24, font=("Segoe UI", 9))
        style.configure("Treeview.Heading", background=BG_PANEL, foreground=ACCENT, font=("Segoe UI", 9, "bold"))
        style.map("Treeview", background=[("selected", "#1a3c52")], foreground=[("selected", "#ffffff")])

    def _btn(self, parent, text: str, cmd, bg: str = "#162d42", fg: str = FG_TEXT, **kw) -> tk.Button:
        return tk.Button(
            parent, text=text, command=cmd, bg=bg, fg=fg,
            activebackground="#1f415e", activeforeground="#ffffff",
            relief="flat", bd=0, padx=10, pady=5, cursor="hand2",
            font=kw.pop("font", ("Segoe UI", 9, "bold")), **kw
        )

    def _build_layout(self) -> None:
        header = tk.Frame(self.root, bg=BG_PANEL, padx=16, pady=10, highlightbackground=BORDER, highlightthickness=1)
        header.pack(fill="x", side="top")

        tk.Label(header, text="ULTRON OS", bg=BG_PANEL, fg=CYAN_GLOW, font=("Segoe UI", 14, "bold")).pack(side="left")
        tk.Label(header, text="NATIVE DESKTOP · ZERO BROWSER", bg=BG_PANEL, fg="#5fa4b8", font=("Consolas", 8), padx=10).pack(side="left")
        tk.Label(header, textvariable=self.telemetry_var, bg=BG_PANEL, fg=FG_MUTED, font=("Consolas", 9), padx=12).pack(side="left")

        self.kill_btn = self._btn(header, "Kill-Switch: OFF", self.toggle_kill_switch, bg="#1f2937", fg=FG_TEXT)
        self.kill_btn.pack(side="right", padx=(6, 0))
        self._btn(header, "Hide to BG (Ctrl+Alt+U)", self.hide_to_background, bg="#152b3d", fg=ACCENT).pack(side="right", padx=(6, 0))
        self._btn(header, "↻ Refresh", self.refresh_all, bg="#153549", fg=CYAN_GLOW).pack(side="right")

        self.tabs = ttk.Notebook(self.root)
        self.tabs.pack(fill="both", expand=True, padx=10, pady=(8, 4))

        self.tab_chat = ttk.Frame(self.tabs, style="ULTRON.TFrame")
        self.tab_windows = ttk.Frame(self.tabs, style="ULTRON.TFrame")
        self.tab_system = ttk.Frame(self.tabs, style="ULTRON.TFrame")
        self.tab_missions = ttk.Frame(self.tabs, style="ULTRON.TFrame")
        self.tab_memory = ttk.Frame(self.tabs, style="ULTRON.TFrame")
        self.tab_settings = ttk.Frame(self.tabs, style="ULTRON.TFrame")

        self.tabs.add(self.tab_chat, text="Command Center")
        self.tabs.add(self.tab_windows, text="Desktop & Windows")
        self.tabs.add(self.tab_system, text="System & Broker")
        self.tabs.add(self.tab_missions, text="Missions & Approvals")
        self.tabs.add(self.tab_memory, text="Memory & Skills")
        self.tabs.add(self.tab_settings, text="Model & Settings")

        self._build_chat_tab()
        self._build_windows_tab()
        self._build_system_tab()
        self._build_missions_tab()
        self._build_memory_skills_tab()
        self._build_settings_tab()

        footer = tk.Frame(self.root, bg=BG_PANEL, padx=12, pady=5)
        footer.pack(fill="x", side="bottom")
        tk.Label(footer, textvariable=self.status_var, bg=BG_PANEL, fg=FG_MUTED, font=("Segoe UI", 9)).pack(side="left")
        tk.Label(footer, text="Privacy: Zero raw audio saved on disk", bg=BG_PANEL, fg="#56738a", font=("Consolas", 8)).pack(side="right")

    def _build_chat_tab(self) -> None:
        # Futuristic Voice HUD Card
        hud = tk.Frame(self.tab_chat, bg=BG_CARD, padx=12, pady=10, highlightbackground="#234863", highlightthickness=1)
        hud.pack(fill="x", padx=4, pady=(4, 6))

        top_hud = tk.Frame(hud, bg=BG_CARD)
        top_hud.pack(fill="x")

        self.wave_canvas = tk.Canvas(top_hud, height=44, bg="#08101a", highlightthickness=1, highlightbackground="#1a3347")
        self.wave_canvas.pack(fill="x", expand=True, side="left", padx=(0, 10))
        self.wave_canvas.bind("<Configure>", lambda _e: self._draw_waveform([0.0] * 24, False))

        self.orb_btn = self._btn(
            top_hud, "🎙 VOICE COMMAND\nACTIVATE ALWAYS-ON",
            lambda: self._set_voice_mode("off" if self.voice_mode_var.get() == "always_on" else "always_on"),
            bg="#12384a", fg=CYAN_GLOW, font=("Segoe UI", 9, "bold")
        )
        self.orb_btn.pack(side="right")

        mode_row = tk.Frame(hud, bg=BG_CARD)
        mode_row.pack(fill="x", pady=(8, 4))

        self.mode_buttons: dict[str, tk.Button] = {}
        for m_id, m_lbl in [("always_on", "ON · ALWAYS"), ("standby", "STANDBY"), ("muted", "MUTE"), ("off", "OFF")]:
            b = self._btn(mode_row, m_lbl, lambda m=m_id: self._set_voice_mode(m), bg="#132234", fg=FG_MUTED, font=("Consolas", 8, "bold"))
            b.pack(side="left", padx=(0, 5))
            self.mode_buttons[m_id] = b

        tk.Label(mode_row, text="Lang:", bg=BG_CARD, fg=FG_MUTED, font=("Segoe UI", 8)).pack(side="left", padx=(10, 2))
        lang_box = ttk.Combobox(
            mode_row, textvariable=self.voice_lang_var,
            values=["auto", "bn-IN", "bn-BD", "en-IN", "en-US"], width=8, state="readonly"
        )
        lang_box.pack(side="left", padx=2)
        lang_box.bind("<<ComboboxSelected>>", lambda _e: self.apply_voice_control())

        tk.Label(mode_row, text="STT:", bg=BG_CARD, fg=FG_MUTED, font=("Segoe UI", 8)).pack(side="left", padx=(8, 2))
        wm_box = ttk.Combobox(
            mode_row, textvariable=self.whisper_model_var,
            values=["base", "small", "tiny"], width=6, state="readonly"
        )
        wm_box.pack(side="left", padx=2)
        wm_box.bind("<<ComboboxSelected>>", lambda _e: self.apply_voice_control())

        tk.Checkbutton(
            mode_row, text="Auto-send", variable=self.voice_autosend_var,
            bg=BG_CARD, fg=FG_TEXT, selectcolor=BG_INPUT, activebackground=BG_CARD, font=("Segoe UI", 8)
        ).pack(side="left", padx=(8, 2))

        tk.Label(mode_row, textvariable=self.voice_db_var, bg=BG_CARD, fg=ACCENT, font=("Consolas", 8, "bold")).pack(side="right", padx=(6, 0))
        tk.Label(mode_row, textvariable=self.voice_hw_var, bg=BG_CARD, fg="#7bc7d4", font=("Consolas", 8)).pack(side="right")

        live_strip = tk.Frame(hud, bg="#08101a", padx=10, pady=6, highlightbackground="#1a3347", highlightthickness=1)
        live_strip.pack(fill="x", pady=(2, 0))
        tk.Label(live_strip, textvariable=self.voice_live_var, bg="#08101a", fg="#a5e3f0", font=("Nirmala UI", 10), anchor="w").pack(fill="x")

        # Chat log
        self.chat_log = scrolledtext.ScrolledText(
            self.tab_chat, wrap="word", bg=BG_INPUT, fg=FG_TEXT, insertbackground=FG_TEXT,
            font=("Nirmala UI", 10), relief="flat", padx=12, pady=10, state="disabled"
        )
        self.chat_log.pack(fill="both", expand=True, padx=4, pady=(0, 6))
        self.chat_log.tag_config("user", foreground=ACCENT, font=("Nirmala UI", 10, "bold"))
        self.chat_log.tag_config("assistant", foreground=OK_GREEN, font=("Nirmala UI", 10, "bold"))

        controls = tk.Frame(self.tab_chat, bg=BG_PANEL, padx=8, pady=5)
        controls.pack(fill="x", padx=4, pady=(0, 4))

        tk.Checkbutton(
            controls, text="Speak Replies (Heavy David)", variable=self.speak_var,
            bg=BG_PANEL, fg=FG_TEXT, selectcolor=BG_INPUT, activebackground=BG_PANEL, font=("Segoe UI", 9)
        ).pack(side="left")
        self._btn(controls, "🔊 Test Voice", self.test_deep_voice, bg="#163246", fg=ACCENT).pack(side="left", padx=5)
        self._btn(controls, "🎙 Probe Built-In Mic", self.probe_builtin_mic, bg="#163246", fg=CYAN_GLOW).pack(side="left", padx=3)
        self._btn(controls, "Voice Listen (Once)", self.voice_listen_once, bg="#163246", fg=FG_TEXT).pack(side="left", padx=3)
        self._btn(controls, "⚡ PC Health (0-LLM)", self.quick_pc_health, bg="#11362e", fg="#6ee7b7").pack(side="left", padx=4)
        self._btn(controls, "📝 Notepad++", lambda: self.launch_app("notepad++"), bg="#163848", fg=CYAN_GLOW).pack(side="left", padx=2)
        tk.Checkbutton(
            controls, text="Attach Active Window", variable=self.attach_window_var,
            bg=BG_PANEL, fg=CYAN_GLOW, selectcolor=BG_INPUT, activebackground=BG_PANEL, font=("Segoe UI", 9)
        ).pack(side="left", padx=6)
        self._btn(controls, "Clear Chat", self.clear_chat, bg="#2b1920", fg="#fca5a5").pack(side="right")

        target_bar = tk.Frame(self.tab_chat, bg=BG_CARD, padx=10, pady=4, highlightbackground=BORDER, highlightthickness=1)
        target_bar.pack(fill="x", padx=4, pady=(0, 4))
        tk.Label(
            target_bar, textvariable=self.target_window_var, bg=BG_CARD, fg=ACCENT,
            font=("Consolas", 9), anchor="w"
        ).pack(side="left", fill="x", expand=True)

        compose = tk.Frame(self.tab_chat, bg=BG_MAIN)
        compose.pack(fill="x", padx=4, pady=(0, 4))
        self.chat_input = tk.Text(
            compose, height=3, bg=BG_INPUT, fg=FG_TEXT, insertbackground=FG_TEXT,
            font=("Nirmala UI", 10), relief="flat", padx=10, pady=8, highlightbackground=BORDER, highlightthickness=1
        )
        self.chat_input.pack(side="left", fill="x", expand=True)
        self.chat_input.bind("<Return>", self._on_enter_send)

        self.send_btn = self._btn(compose, "Send ↑", self.send_chat, bg=ACCENT, fg="#04111a", font=("Segoe UI", 10, "bold"))
        self.send_btn.configure(padx=18, pady=14)
        self.send_btn.pack(side="right", padx=(8, 0))

    def _build_windows_tab(self) -> None:
        top = tk.Frame(self.tab_windows, bg=BG_PANEL, padx=10, pady=8)
        top.pack(fill="x", padx=4, pady=4)

        tk.Label(top, text="Quick Launch:", bg=BG_PANEL, fg=CYAN_GLOW, font=("Segoe UI", 9, "bold")).pack(side="left", padx=(0, 6))
        for app_id, lbl in [("notepad++", "Notepad++"), ("notepad", "Notepad"), ("calculator", "Calc"), ("explorer", "Explorer"), ("edge", "Edge"), ("chrome", "Chrome"), ("vscode", "VS Code")]:
            self._btn(top, lbl, lambda a=app_id: self.launch_app(a), bg="#152b3d").pack(side="left", padx=2)

        tk.Label(top, text="Audio/Screen:", bg=BG_PANEL, fg=CYAN_GLOW, font=("Segoe UI", 9, "bold")).pack(side="left", padx=(14, 6))
        self._btn(top, "Vol -", lambda: self.win_action("audio_volume", {"key": "volume_down"}), bg="#182a3b").pack(side="left", padx=2)
        self._btn(top, "Vol +", lambda: self.win_action("audio_volume", {"key": "volume_up"}), bg="#182a3b").pack(side="left", padx=2)
        self._btn(top, "Mute", lambda: self.win_action("audio_volume", {"key": "mute"}), bg="#182a3b").pack(side="left", padx=2)
        self._btn(top, "📷 Capture Screen", self.capture_screen, bg="#183b40", fg=CYAN_GLOW).pack(side="left", padx=4)
        self._btn(top, "Voice Access", lambda: self.win_action("launch_voice_access", {}), bg="#182a3b").pack(side="left", padx=2)

        win_bar = tk.Frame(self.tab_windows, bg=BG_PANEL, padx=10, pady=6)
        win_bar.pack(fill="x", padx=4, pady=(0, 4))
        self._btn(win_bar, "↻ Refresh Windows", self.refresh_windows_list, bg=ACCENT, fg="#04111a").pack(side="left")
        for act, lbl in [("focus", "Focus"), ("minimize", "Minimize"), ("maximize", "Maximize"), ("restore", "Restore"), ("close_safe", "Close Safe")]:
            self._btn(win_bar, lbl, lambda a=act: self.window_op(a), bg="#152b3d").pack(side="left", padx=3)
        self._btn(win_bar, "UIA Tree", lambda: self.uia_op("tree"), bg="#22354a", fg=CYAN_GLOW).pack(side="left", padx=(10, 3))
        self._btn(win_bar, "Read UIA Text", lambda: self.uia_op("read_text"), bg="#22354a", fg=CYAN_GLOW).pack(side="left", padx=2)

        self.win_tree = ttk.Treeview(self.tab_windows, columns=("hwnd", "process", "title", "bounds"), show="headings", height=9)
        for col, w, title in [("hwnd", 90, "HWND"), ("process", 150, "Process"), ("title", 480, "Window Title"), ("bounds", 190, "Bounds")]:
            self.win_tree.heading(col, text=title)
            self.win_tree.column(col, width=w, anchor="w")
        self.win_tree.pack(fill="x", padx=4, pady=(0, 4))

        self.win_output = scrolledtext.ScrolledText(self.tab_windows, wrap="word", bg=BG_INPUT, fg=FG_TEXT, font=("Consolas", 9), relief="flat", padx=10, pady=8)
        self.win_output.pack(fill="both", expand=True, padx=4, pady=4)

    def _build_system_tab(self) -> None:
        bar = tk.Frame(self.tab_system, bg=BG_PANEL, padx=8, pady=8)
        bar.pack(fill="x", padx=4, pady=4)
        tk.Label(bar, text="Inventory:", bg=BG_PANEL, fg=FG_TEXT, font=("Segoe UI", 9)).pack(side="left")
        cats = ["peripherals", "summary", "storage", "power", "display", "audio", "network", "bluetooth", "applications", "startup", "services", "security", "updates", "devices", "session_health"]
        ttk.Combobox(bar, textvariable=self.sys_cat_var, values=cats, width=16, state="readonly").pack(side="left", padx=6)
        self._btn(bar, "Inspect Windows", self.inspect_system, bg=ACCENT, fg="#04111a").pack(side="left", padx=3)

        tk.Label(bar, text="Broker Service:", bg=BG_PANEL, fg=FG_TEXT, font=("Segoe UI", 9)).pack(side="left", padx=(12, 4))
        svcs = ["Spooler", "BITS", "W32Time", "Dnscache", "EventLog", "MpsSvc", "WinDefend"]
        ttk.Combobox(bar, textvariable=self.broker_svc_var, values=svcs, width=12, state="readonly").pack(side="left", padx=4)
        self._btn(bar, "Query State", lambda: self.query_broker(self.broker_svc_var.get()), bg="#163246").pack(side="left", padx=3)
        self._btn(bar, "Restart (Spooler/BITS/W32Time)", self.restart_broker_service, bg="#3b2618", fg="#fcd34d").pack(side="left", padx=3)
        self._btn(bar, "Refresh Companion", self.refresh_companion, bg="#163246").pack(side="right")

        self.system_text = scrolledtext.ScrolledText(
            self.tab_system, wrap="word", bg=BG_INPUT, fg=FG_TEXT, font=("Consolas", 9), relief="flat", padx=10, pady=10
        )
        self.system_text.pack(fill="both", expand=True, padx=4, pady=4)

    def _build_missions_tab(self) -> None:
        create = tk.Frame(self.tab_missions, bg=BG_PANEL, padx=10, pady=8)
        create.pack(fill="x", padx=4, pady=4)
        tk.Label(create, text="Workspace:", bg=BG_PANEL, fg=FG_TEXT, font=("Segoe UI", 9)).pack(side="left")
        tk.Entry(create, textvariable=self.workspace_var, bg=BG_INPUT, fg=FG_TEXT, relief="flat", width=16).pack(side="left", padx=6)
        ttk.Combobox(create, textvariable=self.task_type_var, values=["general", "coding", "research", "debugging"], width=11, state="readonly").pack(side="left", padx=4)
        self.task_obj_entry = tk.Entry(create, bg=BG_INPUT, fg=FG_TEXT, insertbackground=FG_TEXT, relief="flat")
        self.task_obj_entry.pack(side="left", fill="x", expand=True, padx=6)
        self._btn(create, "Start Agent Task", self.create_task, bg=ACCENT, fg="#04111a").pack(side="left", padx=4)

        actions = tk.Frame(self.tab_missions, bg=BG_CARD, padx=10, pady=6)
        actions.pack(fill="x", padx=4, pady=(0, 4))
        self._btn(actions, "✓ Approve First Pending", self.approve_first_pending, bg=OK_GREEN, fg="#04111a").pack(side="left")
        self._btn(actions, "✕ Reject First Pending", self.reject_first_pending, bg="#3b1d24", fg="#fca5a5").pack(side="left", padx=6)
        self._btn(actions, "↶ Rollback Last Applied", self.rollback_last_applied, bg="#352b18", fg="#fcd34d").pack(side="left", padx=4)
        self._btn(actions, "Resume Interrupted Mission", self.resume_first_mission, bg="#163246", fg=CYAN_GLOW).pack(side="right")

        self.missions_text = scrolledtext.ScrolledText(
            self.tab_missions, wrap="word", bg=BG_INPUT, fg=FG_TEXT, font=("Consolas", 9), relief="flat", padx=10, pady=10
        )
        self.missions_text.pack(fill="both", expand=True, padx=4, pady=4)

    def _build_memory_skills_tab(self) -> None:
        mem_bar = tk.Frame(self.tab_memory, bg=BG_PANEL, padx=10, pady=8)
        mem_bar.pack(fill="x", padx=4, pady=4)
        tk.Label(mem_bar, text="Memory Search:", bg=BG_PANEL, fg=CYAN_GLOW, font=("Segoe UI", 9, "bold")).pack(side="left")
        tk.Entry(mem_bar, textvariable=self.mem_search_var, bg=BG_INPUT, fg=FG_TEXT, relief="flat", width=22).pack(side="left", padx=6)
        self._btn(mem_bar, "Search", self.search_memory, bg="#163246").pack(side="left", padx=2)
        ttk.Combobox(mem_bar, textvariable=self.mem_cat_var, values=["semantic", "personal", "episodic", "procedural", "failure"], width=11, state="readonly").pack(side="left", padx=(12, 4))
        self.mem_add_entry = tk.Entry(mem_bar, bg=BG_INPUT, fg=FG_TEXT, insertbackground=FG_TEXT, relief="flat")
        self.mem_add_entry.pack(side="left", fill="x", expand=True, padx=4)
        self._btn(mem_bar, "+ Save Memory", self.save_memory, bg=ACCENT, fg="#04111a").pack(side="left", padx=4)
        self._btn(mem_bar, "Sync Hermes", self.sync_hermes, bg="#183842", fg=CYAN_GLOW).pack(side="right")

        sk_bar = tk.Frame(self.tab_memory, bg=BG_CARD, padx=10, pady=6)
        sk_bar.pack(fill="x", padx=4, pady=(0, 4))
        tk.Label(sk_bar, text="Skills & Config:", bg=BG_CARD, fg=CYAN_GLOW, font=("Segoe UI", 9, "bold")).pack(side="left")
        self._btn(sk_bar, "+ New Skill", self.new_skill_dialog, bg=ACCENT, fg="#04111a").pack(side="left", padx=(8, 2))
        self._btn(sk_bar, "Toggle Skill On/Off", self.toggle_selected_skill, bg="#163246").pack(side="left", padx=4)
        cfg_files = [
            "AGENT_MEMORY.md", "MEMORY.md", "ultron-workspaces/projects/AGENTS.md",
            "ultron-core/ultron-orchestrator/agents.mjs", "ultron-engines/ultron-code-engine/bridge.mjs",
            "ultron-core/ultron-tools/tools.mjs", "ultron-skills/core/README.md", "ultron-skills/coding/README.md", "ultron-skills/engineering/SKILL.md"
        ]
        ttk.Combobox(sk_bar, textvariable=self.config_file_var, values=cfg_files, width=28).pack(side="left", padx=(10, 4))
        self._btn(sk_bar, "Preview File", self.preview_config_file, bg="#152b3d").pack(side="left", padx=2)
        self._btn(sk_bar, "Open in Notepad++", self.open_config_in_editor, bg="#163848", fg=CYAN_GLOW).pack(side="left", padx=3)
        self._btn(sk_bar, "Escalate Gap (Cloud/ChatGPT)", self.escalate_gap_dialog, bg="#2b2242", fg="#ddd6fe").pack(side="left", padx=3)
        self._btn(sk_bar, "Reload", self.refresh_all, bg="#152b3d").pack(side="right")

        self.skill_tree = ttk.Treeview(self.tab_memory, columns=("status", "cat", "name", "desc"), show="headings", height=8)
        for col, w, title in [("status", 80, "Status"), ("cat", 90, "Category"), ("name", 220, "Skill Name"), ("desc", 520, "Description")]:
            self.skill_tree.heading(col, text=title)
            self.skill_tree.column(col, width=w, anchor="w")
        self.skill_tree.pack(fill="x", padx=4, pady=(0, 4))

        self.memory_text = scrolledtext.ScrolledText(
            self.tab_memory, wrap="word", bg=BG_INPUT, fg=FG_TEXT, font=("Nirmala UI", 9), relief="flat", padx=10, pady=8
        )
        self.memory_text.pack(fill="both", expand=True, padx=4, pady=4)

    def _build_settings_tab(self) -> None:
        cfg = tk.Frame(self.tab_settings, bg=BG_PANEL, padx=14, pady=12)
        cfg.pack(fill="x", padx=4, pady=4)

        row1 = tk.Frame(cfg, bg=BG_PANEL)
        row1.pack(fill="x", pady=4)
        tk.Label(row1, text="Routing Mode:", bg=BG_PANEL, fg=FG_TEXT, width=16, anchor="w").pack(side="left")
        ttk.Combobox(row1, textvariable=self.provider_mode_var, values=["local", "hybrid", "cloud"], width=12, state="readonly").pack(side="left", padx=4)
        self._btn(row1, "Auto-Detect Ollama / Local", self.probe_local_models, bg="#163246", fg=CYAN_GLOW).pack(side="left", padx=10)
        self._btn(row1, "Check Engine Status", self.check_engines, bg="#163246").pack(side="left", padx=4)
        self._btn(row1, "Save Settings", self.save_settings, bg=ACCENT, fg="#04111a").pack(side="right")

        row2 = tk.Frame(cfg, bg=BG_PANEL)
        row2.pack(fill="x", pady=4)
        tk.Label(row2, text="Local API Base:", bg=BG_PANEL, fg=FG_TEXT, width=16, anchor="w").pack(side="left")
        tk.Entry(row2, textvariable=self.local_base_var, bg=BG_INPUT, fg=FG_TEXT, relief="flat", width=34).pack(side="left", padx=4)
        tk.Label(row2, text="Local Model:", bg=BG_PANEL, fg=FG_TEXT, padx=8).pack(side="left")
        self.local_model_combo = ttk.Combobox(row2, textvariable=self.local_model_var, values=[], width=32)
        self.local_model_combo.pack(side="left", padx=4)

        row3 = tk.Frame(cfg, bg=BG_PANEL)
        row3.pack(fill="x", pady=4)
        tk.Label(row3, text="Cloud API Base:", bg=BG_PANEL, fg=FG_TEXT, width=16, anchor="w").pack(side="left")
        tk.Entry(row3, textvariable=self.cloud_base_var, bg=BG_INPUT, fg=FG_TEXT, relief="flat", width=34).pack(side="left", padx=4)
        tk.Label(row3, text="Cloud Model:", bg=BG_PANEL, fg=FG_TEXT, padx=8).pack(side="left")
        tk.Entry(row3, textvariable=self.cloud_model_var, bg=BG_INPUT, fg=FG_TEXT, relief="flat", width=30).pack(side="left", padx=4)

        row4 = tk.Frame(cfg, bg=BG_CARD, padx=8, pady=5)
        row4.pack(fill="x", pady=(6, 0))
        self.ram_warn_lbl = tk.Label(row4, textvariable=self.model_ram_warn_var, bg=BG_CARD, fg=WARN_AMBER, font=("Segoe UI", 9, "bold"), anchor="w")
        self.ram_warn_lbl.pack(side="left", fill="x", expand=True)
        self.pick_light_btn = self._btn(row4, "Select Lightweight Model", self._select_lightweight_model, bg="#163848", fg=CYAN_GLOW)
        self.pick_light_btn.pack(side="right", padx=(8, 0))

        self.settings_output = scrolledtext.ScrolledText(self.tab_settings, wrap="word", bg=BG_INPUT, fg=FG_TEXT, font=("Consolas", 9), relief="flat", padx=10, pady=10)
        self.settings_output.pack(fill="both", expand=True, padx=4, pady=4)

    def _draw_waveform(self, bands: list[float], active: bool) -> None:
        c = self.wave_canvas
        w = max(200, c.winfo_width())
        h = max(32, c.winfo_height())
        c.delete("all")
        count = 24
        step = w / count
        mid = h / 2.0
        for i in range(count):
            val = max(0.0, min(1.0, float(bands[i % len(bands)] if bands else 0.0)))
            bar_h = 3.0 + val * (h - 10.0) if active else 3.0
            x0 = i * step + step * 0.25
            x1 = (i + 1) * step - step * 0.25
            color = CRIMSON if (active and val > 0.45) else (CYAN_GLOW if active else "#2a435c")
            c.create_rectangle(x0, mid - bar_h / 2.0, x1, mid + bar_h / 2.0, fill=color, outline="")

    def _update_voice_buttons(self) -> None:
        mode = self.voice_mode_var.get()
        for m_id, btn in self.mode_buttons.items():
            is_cur = m_id == mode
            if is_cur and m_id == "always_on":
                btn.configure(bg="#114232", fg="#6ee7b7")
            elif is_cur and m_id == "standby":
                btn.configure(bg="#2b1e4a", fg="#c4b5fd")
            elif is_cur and m_id == "muted":
                btn.configure(bg="#3d2c14", fg="#fcd34d")
            elif is_cur:
                btn.configure(bg="#1f2d3d", fg="#ffffff")
            else:
                btn.configure(bg="#132234", fg=FG_MUTED)
        if mode == "always_on":
            self.orb_btn.configure(text=f"🎙 ALWAYS-ON ACTIVE\n{self.voice_lang_var.get().upper()} · CLICK TO STOP", bg="#3d1524", fg="#fda4af")
        elif mode == "standby":
            self.orb_btn.configure(text="🎙 STANDBY (WAKE)\nSAY \"ULTRON\" OR \"আল্ট্রন\"", bg="#241a42", fg="#ddd6fe")
        elif mode == "muted":
            self.orb_btn.configure(text="🎙 MIC MUTED\nCLICK TO RESUME", bg="#332512", fg="#fde68a")
        else:
            self.orb_btn.configure(text="🎙 VOICE COMMAND\nACTIVATE ALWAYS-ON", bg="#12384a", fg=CYAN_GLOW)

    def _ui_call(self, fn) -> None:
        """Queue a callback from any background thread for main-thread Tk execution."""
        if not self._closing:
            self._ui_queue.put(fn)

    def _drain_ui_queue(self) -> None:
        if self._closing:
            return
        while True:
            try:
                fn = self._ui_queue.get_nowait()
            except queue.Empty:
                break
            try:
                fn()
            except tk.TclError:
                pass
        if not self._closing:
            self.root.after(40, self._drain_ui_queue)

    def _run_bg(self, label: str, fn, on_done) -> None:
        self.status_var.set(label)
        def worker():
            try:
                res = fn()
                self._ui_call(lambda r=res: on_done(r, None))
            except Exception as exc:
                err_msg = str(exc)
                self._ui_call(lambda msg=err_msg: on_done(None, msg))
        threading.Thread(target=worker, daemon=True).start()

    def _start_global_hotkey(self) -> None:
        if os.name != "nt":
            return
        self._hotkey_thread = _GlobalHotkeyThread(self._handle_win32_hotkey)
        self._hotkey_thread.start()
        self._hotkey_thread.ready.wait(timeout=1.5)
        if not self._hotkey_thread.registered:
            self.status_var.set("Ctrl+Alt+U OS hotkey already reserved by another app (in-app hotkey active).")

    def _stop_global_hotkey(self) -> None:
        if self._hotkey_thread is not None:
            self._hotkey_thread.stop()
            self._hotkey_thread = None

    def _handle_win32_hotkey(self) -> None:
        if self._closing:
            return
        target = get_active_foreground_window(exclude_pid=os.getpid())
        self._ui_call(lambda t=target: self._toggle_overlay_from_hotkey(t))

    def _update_target_window(self, info: dict | None) -> None:
        if not info or not info.get("hwnd"):
            return
        self.target_window = dict(info)
        title = (info.get("title") or "Untitled Window")[:72]
        self.target_window_var.set(f"Active OS Target: [HWND {info['hwnd']} · PID {info.get('pid', 0)}] {title}")

    def _poll_foreground_target(self) -> None:
        if self._closing:
            return
        info = get_active_foreground_window(exclude_pid=os.getpid())
        if info.get("hwnd"):
            self._update_target_window(info)
        self.root.after(750, self._poll_foreground_target)

    def _toggle_overlay_from_hotkey(self, target: dict | None = None) -> None:
        if self._closing:
            return
        if target and target.get("hwnd"):
            self._update_target_window(target)
        fg_now = get_active_foreground_window()
        is_ultron_active = (
            self.root.state() not in ("withdrawn", "iconic")
            and fg_now.get("pid") == os.getpid()
        )
        if is_ultron_active:
            self.hide_to_background()
        else:
            self.summon_overlay()

    def summon_overlay(self) -> None:
        try:
            self.root.deiconify()
            if self.root.state() == "iconic":
                self.root.state("normal")
            self.root.attributes("-topmost", True)
            self.root.lift()
            self.root.focus_force()
            self.root.after(150, lambda: self.root.attributes("-topmost", False) if not self._closing else None)
            self.tabs.select(self.tab_chat)
            self.chat_input.focus_set()
            if self.target_window.get("hwnd"):
                title = (self.target_window.get("title") or "Desktop")[:48]
                self.status_var.set(f"ULTRON summoned (Target: {title})")
        except tk.TclError:
            pass

    def hide_to_background(self) -> None:
        try:
            self.root.withdraw()
        except tk.TclError:
            pass

    def _periodic_refresh(self) -> None:
        if not self.busy:
            self.refresh_all(silent=True)
        self.root.after(15000, self._periodic_refresh)

    def refresh_all(self, silent: bool = False) -> None:
        need_probe = not hasattr(self, "_models_probed")
        def fetch_all():
            state = api_request(self.base_url, "/api/state", timeout=10.0)
            bridges = api_request(self.base_url, "/api/bridges/status", timeout=10.0)
            voice = api_request(self.base_url, "/api/voice/status", timeout=10.0)
            probe = None
            if need_probe:
                try:
                    probe = api_request(self.base_url, "/api/providers/probe", timeout=4.0)
                except Exception:
                    probe = None
            return state, bridges, voice, probe

        def done(res, err):
            if err:
                if not silent:
                    self.status_var.set(f"Disconnected: {err}")
                return
            self.state_data, self.bridges_data, voice_data, probe = res
            self._models_probed = True
            if probe:
                models = ((probe.get("discovered") or {}).get("models")) or []
                if models:
                    self.discovered_models = [str(m) for m in models]
                    if hasattr(self, "local_model_combo"):
                        self.local_model_combo.configure(values=self.discovered_models)
            dev = (voice_data or {}).get("activeDevice") or {}
            if dev.get("name"):
                self.voice_hw_var.set(f"Win Mic: {dev['name']}")
            if not self._voice_synced and voice_data and voice_data.get("mode"):
                self._voice_synced = True
                self.voice_mode_var.set(str(voice_data.get("mode") or "off"))
                self._update_voice_buttons()
            self._render_state()
            if not silent:
                self.status_var.set(f"Connected to {self.base_url} (Zero-Browser Native Python UI)")

        self._run_bg("Refreshing ULTRON state..." if not silent else self.status_var.get(), fetch_all, done)

    def _render_state(self) -> None:
        d = self.state_data or {}
        pc = d.get("pc") or {}
        prov = d.get("providers") or {}
        mode = prov.get("mode", "local")
        local_cfg = prov.get("local") or {}
        cloud_cfg = prov.get("cloud") or {}
        model = (prov.get(mode) or {}).get("model") or local_cfg.get("model") or "unconfigured"
        fast_m = local_cfg.get("fastModel") or ""
        analysis_m = local_cfg.get("analysisModel") or ""
        model_label = f"{model} (+{analysis_m.split('/')[-1]})" if (mode == "local" and fast_m and analysis_m) else model
        broker_ok = bool((self.bridges_data.get("broker") or {}).get("connected"))
        ks = bool(d.get("killSwitch"))
        free_gb = pc.get("freeGB", pc.get("freeMemGB", "?"))
        total_gb = pc.get("totalGB", pc.get("totalMemGB", "?"))
        self.telemetry_var.set(f"Free RAM: {free_gb}/{total_gb} GB | Model: {model_label} ({mode}) | Broker: {'CONNECTED' if broker_ok else 'OFF'}")
        self.kill_btn.configure(text=f"Kill-Switch: {'ACTIVE' if ks else 'OFF'}", bg=CRIMSON if ks else "#1f2937")

        if not getattr(self, "_settings_hydrated", False):
            self._settings_hydrated = True
            self.provider_mode_var.set(mode)
            self.local_base_var.set(local_cfg.get("apiBase") or "http://127.0.0.1:11434/v1")
            self.local_model_var.set(local_cfg.get("model") or "")
            self.cloud_base_var.set(cloud_cfg.get("apiBase") or "https://api.openai.com/v1")
            self.cloud_model_var.set(cloud_cfg.get("model") or "")
        self._update_model_ram_hint()

        srv_hist = d.get("chatHistory") or []
        if srv_hist and not self.history:
            self.history = [{"role": m.get("role"), "content": m.get("content", "")} for m in srv_hist[-30:]]
            self._render_chat()

        missions = d.get("missions") or []
        changes = d.get("changes") or []
        recent = d.get("recentChanges") or []
        lines = [f"=== PENDING APPROVALS ({len(changes)}) ==="]
        for c in changes[:10]:
            lines.append(f"- [{c.get('id','')[:8]}] {c.get('workspace')}/{c.get('file')}: {c.get('reason','')[:120]}")
            if c.get("diff"):
                lines.append(str(c["diff"])[:600])
        lines.append(f"\n=== PERSISTENT MISSIONS ({len(missions)}) ===")
        for m in missions[:15]:
            lines.append(f"- [{m.get('status','?')}] {m.get('id','')[:8]} | {m.get('objective','')[:110]}")
        lines.append(f"\n=== RECENT APPLIED ({len(recent)}) ===")
        for rc in recent[:8]:
            lines.append(f"- [{rc.get('status','?')}] {rc.get('id','')[:8]} | {rc.get('workspace')}/{rc.get('file')}")
        self.missions_text.delete("1.0", "end")
        self.missions_text.insert("1.0", "\n".join(lines))

        self.skill_tree.delete(*self.skill_tree.get_children())
        for s in (d.get("skills") or [])[:60]:
            st = "ENABLED" if s.get("enabled", True) else "DISABLED"
            self.skill_tree.insert("", "end", iid=str(s.get("id")), values=(st, s.get("category", "custom"), s.get("name", ""), str(s.get("description", ""))[:120]))

        mems = d.get("memory") or []
        mem_lines = [f"=== MEMORY RECORDS ({len(mems)}) ==="]
        for m in mems[:40]:
            mem_lines.append(f"- [{str(m.get('tier') or m.get('category') or 'semantic').upper()}] {m.get('text','')}")
        self.memory_text.delete("1.0", "end")
        self.memory_text.insert("1.0", "\n".join(mem_lines))

    def _render_chat(self) -> None:
        self.chat_log.configure(state="normal")
        self.chat_log.delete("1.0", "end")
        if not self.history:
            self.chat_log.insert("end", "ULTRON Native Desktop Ready (Zero-Browser, Bilingual বাংলা + English).\n", "assistant")
        for m in self.history[-40:]:
            role = "You" if m.get("role") == "user" else "ULTRON"
            tag = "user" if role == "You" else "assistant"
            self.chat_log.insert("end", f"\n{role}: ", tag)
            self.chat_log.insert("end", f"{m.get('content', '')}\n")
        self.chat_log.see("end")
        self.chat_log.configure(state="disabled")

    def _on_enter_send(self, event) -> str | None:
        if event.state & 0x0001:
            return None
        self.send_chat()
        return "break"

    def send_chat(self, override_text: str | None = None) -> None:
        if self.busy:
            return
        text = (override_text if override_text is not None else self.chat_input.get("1.0", "end")).strip()
        if not text:
            return
        if override_text is None:
            self.chat_input.delete("1.0", "end")
        api_text = text
        target = self.target_window or {}
        if self.attach_window_var.get() and target.get("hwnd"):
            api_text = (
                f"[Active Target OS Window: hwnd={target['hwnd']}, pid={target.get('pid', 0)}, "
                f"title={json.dumps(target.get('title') or '')}]\n{text}"
            )
        self.history.append({"role": "user", "content": text})
        self._render_chat()
        self.busy = True
        self.send_btn.configure(state="disabled")

        def run_chat():
            return api_request(
                self.base_url, "/api/chat", method="POST",
                payload={"text": api_text, "workspace": self.workspace_var.get().strip() or "sample-project", "history": self.history[-10:]},
                timeout=360.0
            )

        def done(res, err):
            self.busy = False
            self.send_btn.configure(state="normal")
            if err:
                self.history.append({"role": "assistant", "content": f"[Error] {err}"})
                self._render_chat()
                self.status_var.set(f"Error: {err}")
                return
            reply = str((res or {}).get("answer") or (res or {}).get("reply") or (res or {}).get("message") or "")
            self.history.append({"role": "assistant", "content": reply})
            self._render_chat()
            self.status_var.set("Reply received.")
            if self.speak_var.get() and reply:
                self._speak_windows_heavy(reply[:350])

        self._run_bg("Thinking via ULTRON...", run_chat, done)

    def _speak_windows_heavy(self, text: str) -> None:
        self._tts_cooldown_until = time.monotonic() + min(9.0, max(2.0, len(text) * 0.05))
        def call():
            return api_request(
                self.base_url, "/api/system/action", method="POST",
                payload={"action": "voice_speak", "params": {"text": text, "voice": "Microsoft David Desktop", "rate": -1, "pitch": "-22%"}}
            )
        def done(_r, e):
            self._tts_cooldown_until = time.monotonic() + 0.6
            self.status_var.set("Voice playback finished." if not e else f"Voice error: {e}")
        self._run_bg("Speaking via Windows Heavy SAPI...", call, done)

    def test_deep_voice(self) -> None:
        self._speak_windows_heavy("ULTRON systems online. Deep vocal profile active.")

    def probe_builtin_mic(self) -> None:
        def call():
            return api_request(self.base_url, "/api/voice/probe", method="POST", payload={"durationSec": 0.45}, timeout=12.0)
        def done(res, err):
            if err:
                self.voice_live_var.set(f"Mic probe error: {err}")
                return
            dev = (res or {}).get("device") or {}
            self.voice_hw_var.set(f"Win Mic: {dev.get('name', 'Built-in')}")
            self.voice_live_var.set(f"Built-in Mic OK: {dev.get('name')} | RMS {res.get('rms')} ({res.get('dbfs')} dBFS) | {res.get('chunks')} chunks")
            self._draw_waveform(res.get("bands") or [], True)
        self._run_bg("Probing Windows built-in microphone...", call, done)

    def _set_voice_mode(self, mode: str) -> None:
        self.voice_mode_var.set(mode)
        self._update_voice_buttons()
        self.apply_voice_control()

    def apply_voice_control(self) -> None:
        mode = self.voice_mode_var.get()
        lang = self.voice_lang_var.get()
        wmodel = self.whisper_model_var.get()
        use_hw = mode in ("always_on", "standby")
        self._update_voice_buttons()

        def call():
            return api_request(
                self.base_url, "/api/voice/control", method="POST",
                payload={"mode": mode, "language": lang, "whisperModel": wmodel, "autoSend": bool(self.voice_autosend_var.get()), "useHardwareDaemon": use_hw},
                timeout=15.0
            )

        def done(res, err):
            if err:
                self.voice_live_var.set(f"Voice error: {err}")
                return
            dev = (res or {}).get("activeDevice") or {}
            if dev.get("name"):
                self.voice_hw_var.set(f"Win Mic: {dev['name']}")
            if mode == "off":
                self._sse_stop.set()
                self.voice_db_var.set("OFF")
                self._draw_waveform([0.0] * 24, False)
                self.voice_live_var.set("Voice OFF — Offline bilingual STT unloaded (0 MB).")
            elif mode == "muted":
                self.voice_db_var.set("MUTED")
                self._draw_waveform([0.0] * 24, False)
                self.voice_live_var.set("Windows built-in mic MUTED.")
            else:
                self._start_voice_sse()
                self.voice_live_var.set(f"Listening ({mode}, {lang}, Whisper-{wmodel}) on Windows built-in mic...")

        self._run_bg(f"Voice -> {mode}...", call, done)

    def _start_voice_sse(self) -> None:
        if self._sse_thread and self._sse_thread.is_alive():
            return
        self._sse_stop.clear()

        def worker():
            while not self._sse_stop.is_set():
                try:
                    req = urllib.request.Request(self.base_url + "/api/voice/stream", headers={"Accept": "text/event-stream"})
                    with urllib.request.urlopen(req, timeout=45) as resp:
                        ev = "message"
                        for raw in resp:
                            if self._sse_stop.is_set():
                                break
                            line = raw.decode("utf-8", errors="replace").rstrip("\r\n")
                            if not line:
                                ev = "message"
                                continue
                            if line.startswith("event:"):
                                ev = line[6:].strip() or "message"
                            elif line.startswith("data:"):
                                try:
                                    data = json.loads(line[5:].strip())
                                except json.JSONDecodeError:
                                    continue
                                self._ui_call(lambda e=ev, d=data: self._handle_voice_sse(e, d))
                except Exception:
                    if not self._sse_stop.is_set():
                        time.sleep(0.8)

        self._sse_thread = threading.Thread(target=worker, daemon=True)
        self._sse_thread.start()

    def _handle_voice_sse(self, event_name: str, data: dict) -> None:
        mode = self.voice_mode_var.get()
        if event_name == "level":
            active = mode in ("always_on", "standby")
            dbfs = float(data.get("dbfs", -96.0))
            self.voice_db_var.set(f"{dbfs:.0f} dB" if dbfs > -95 else "QUIET")
            self._draw_waveform(data.get("bands") or [], active)
        elif event_name == "model_status":
            st = data.get("status", "")
            mod = data.get("model", "base")
            if st == "loading":
                self.voice_live_var.set(f"Loading offline Whisper-{mod} (বাংলা + English)...")
            elif st == "ready":
                self.voice_live_var.set(f"Whisper-{mod} ready — speak in বাংলা or English...")
            elif st == "error":
                self.voice_live_var.set(f"STT warning: {data.get('error', 'unavailable')}")
        elif event_name == "transcript":
            if time.monotonic() < self._tts_cooldown_until or mode in ("off", "muted"):
                return
            clean = str(data.get("cleanText") or "").strip()
            cmd = str(data.get("commandText") or clean).strip()
            if not clean:
                return
            key = clean.lower()
            if key == self._last_voice_key and (time.monotonic() - self._last_voice_ts) < 1.6:
                return
            self._last_voice_key = key
            self._last_voice_ts = time.monotonic()

            if data.get("switchLanguageTo"):
                self.voice_lang_var.set(data["switchLanguageTo"])
                self.apply_voice_control()
                return

            if mode == "standby":
                if data.get("wakeOnly"):
                    self._awake_until = time.monotonic() + 12.0
                    self.voice_live_var.set("ULTRON awake — speak command in বাংলা or English...")
                    return
                if data.get("wakeWordDetected"):
                    self._awake_until = 0.0
                elif time.monotonic() < self._awake_until:
                    self._awake_until = 0.0
                    cmd = clean
                else:
                    self.voice_live_var.set(f"[Standby ignored: {clean}]")
                    return

            self.voice_live_var.set(f"[{data.get('detectedLanguage', '?')} · {int(float(data.get('confidence', 0.9))*100)}%] {clean}")
            if self.voice_autosend_var.get() and cmd and not self.busy:
                self.send_chat(cmd)
            elif cmd:
                self.chat_input.insert("end", cmd + " ")

    def voice_listen_once(self) -> None:
        def call():
            return api_request(self.base_url, "/api/system/action", method="POST", payload={"action": "voice_listen_once", "params": {"timeoutSeconds": 5}}, timeout=15.0)
        def done(res, err):
            if err:
                self.status_var.set(f"Listen failed: {err}")
                return
            txt = str((res or {}).get("text") or "").strip()
            if txt:
                self.chat_input.insert("end", txt)
                self.status_var.set(f"Recognized: {txt}")
            else:
                self.status_var.set("No speech captured (one-shot timeout).")
        self._run_bg("Listening once (Windows SAPI)...", call, done)

    def clear_chat(self) -> None:
        self.history = []
        self._render_chat()
        self._run_bg("Clearing chat history...", lambda: api_request(self.base_url, "/api/chat/history", method="DELETE"), lambda _r, e: self._after_op("Clear chat", e, refresh=False, ok_msg="Chat cleared."))

    def toggle_kill_switch(self) -> None:
        nxt = not bool((self.state_data or {}).get("killSwitch"))
        self._run_bg("Updating Kill-Switch...", lambda: api_request(self.base_url, "/api/safety/kill-switch", method="POST", payload={"active": nxt}), lambda _r, e: self._after_op("Kill-Switch update", e))

    def launch_app(self, app_id: str) -> None:
        self._run_bg(f"Launching {app_id}...", lambda: api_request(self.base_url, "/api/computer/launch", method="POST", payload={"app": app_id}), lambda r, e: self._show_win_out(r, e))

    def win_action(self, action: str, params: dict) -> None:
        self._run_bg(f"Running {action}...", lambda: api_request(self.base_url, "/api/system/action", method="POST", payload={"action": action, "params": params}), lambda r, e: self._show_win_out(r, e))

    def capture_screen(self) -> None:
        self._run_bg("Capturing screen...", lambda: api_request(self.base_url, "/api/computer/capture", method="POST", payload={}), lambda r, e: self._show_win_out(r, e))

    def refresh_windows_list(self) -> None:
        def done(res, err):
            if err:
                self._show_win_out(None, err)
                return
            self.windows_list = (res or {}).get("windows") or []
            self.win_tree.delete(*self.win_tree.get_children())
            for w in self.windows_list:
                b = w.get("bounds") or {}
                b_str = f"{b.get('left',0)},{b.get('top',0)} {b.get('width',0)}x{b.get('height',0)}"
                proc = os.path.basename(str(w.get("processPath") or w.get("processName") or ""))
                self.win_tree.insert("", "end", iid=str(w.get("hwnd")), values=(w.get("hwnd"), proc, str(w.get("title") or "")[:90], b_str))
            self.status_var.set(f"Found {len(self.windows_list)} visible windows.")
        self._run_bg("Listing Windows...", lambda: api_request(self.base_url, "/api/computer/windows", timeout=10.0), done)

    def _selected_hwnd(self) -> int:
        sel = self.win_tree.selection()
        if not sel:
            raise RuntimeError("Select a window from the list first.")
        return int(sel[0])

    def window_op(self, action: str) -> None:
        try:
            hwnd = self._selected_hwnd()
        except Exception as exc:
            self._show_win_out(None, str(exc))
            return
        self._run_bg(f"Window {action}...", lambda: api_request(self.base_url, "/api/computer/window", method="POST", payload={"action": action, "hwnd": hwnd, "purpose": f"Owner Desktop UI {action}"}), lambda r, e: (self._show_win_out(r, e), self.refresh_windows_list()))

    def uia_op(self, mode: str) -> None:
        try:
            hwnd = self._selected_hwnd()
        except Exception as exc:
            self._show_win_out(None, str(exc))
            return
        self._run_bg(f"UIA {mode}...", lambda: api_request(self.base_url, "/api/computer/uia", method="POST", payload={"mode": mode, "hwnd": hwnd}), lambda r, e: self._show_win_out(r, e))

    def _show_win_out(self, res, err) -> None:
        self.win_output.delete("1.0", "end")
        self.win_output.insert("1.0", json.dumps(res if not err else {"error": err}, indent=2, ensure_ascii=False))
        self.status_var.set("Desktop action completed." if not err else f"Error: {err}")

    def inspect_system(self) -> None:
        cat = self.sys_cat_var.get()
        def done(res, err):
            self.system_text.delete("1.0", "end")
            self.system_text.insert("1.0", json.dumps(res if not err else {"error": err}, indent=2, ensure_ascii=False))
            self.status_var.set(f"Inspected {cat}." if not err else f"Error: {err}")
        self._run_bg(f"Inspecting {cat}...", lambda: api_request(self.base_url, f"/api/system/inventory?category={cat}", timeout=20.0), done)

    def query_broker(self, service_name: str) -> None:
        def done(res, err):
            self.system_text.delete("1.0", "end")
            self.system_text.insert("1.0", json.dumps(res if not err else {"error": err}, indent=2, ensure_ascii=False))
            self.status_var.set(f"Broker queried {service_name}." if not err else f"Broker error: {err}")
        self._run_bg(f"Querying {service_name}...", lambda: api_request(self.base_url, "/api/bridges/service", method="POST", payload={"action": "query_service", "service": service_name}), done)

    def restart_broker_service(self) -> None:
        svc = self.broker_svc_var.get()
        if svc not in ("Spooler", "BITS", "W32Time"):
            messagebox.showinfo("ULTRON Broker", f"{svc} is query-only. Restart is limited to Spooler, BITS, W32Time.")
            return
        if not messagebox.askyesno("Confirm Restart", f"Restart Windows service {svc} through LocalSystem Broker?"):
            return
        self._run_bg(f"Restarting {svc}...", lambda: api_request(self.base_url, "/api/bridges/service", method="POST", payload={"action": "restart_service", "service": svc, "confirmed": True, "confirmation": f"RESTART_SERVICE:{svc}"}), lambda r, e: (self.system_text.delete("1.0", "end"), self.system_text.insert("1.0", json.dumps(r if not e else {"error": e}, indent=2))))

    def refresh_companion(self) -> None:
        self._run_bg("Refreshing Desktop Companion...", lambda: api_request(self.base_url, "/api/bridges/desktop/refresh", method="POST"), lambda r, e: (self.system_text.delete("1.0", "end"), self.system_text.insert("1.0", json.dumps(r if not e else {"error": e}, indent=2))))

    def create_task(self) -> None:
        obj = self.task_obj_entry.get().strip()
        if len(obj) < 10:
            messagebox.showwarning("ULTRON", "Enter at least 10 characters for task objective.")
            return
        self.task_obj_entry.delete(0, "end")
        self._run_bg("Starting Agent Task...", lambda: api_request(self.base_url, "/api/tasks", method="POST", payload={"objective": obj, "type": self.task_type_var.get(), "workspace": self.workspace_var.get().strip() or "sample-project"}), lambda _r, _e: self.refresh_all())

    def approve_first_pending(self) -> None:
        changes = (self.state_data or {}).get("changes") or []
        if not changes:
            messagebox.showinfo("ULTRON", "No pending file changes awaiting approval.")
            return
        cid = changes[0].get("id")
        if messagebox.askyesno("Approve Change", f"Apply pending change {cid} to {changes[0].get('workspace')}/{changes[0].get('file')}?"):
            self._run_bg("Applying approved change...", lambda: api_request(self.base_url, f"/api/changes/{cid}/approve", method="POST"), lambda _r, _e: self.refresh_all())

    def reject_first_pending(self) -> None:
        changes = (self.state_data or {}).get("changes") or []
        if not changes:
            return
        cid = changes[0].get("id")
        self._run_bg("Rejecting proposal...", lambda: api_request(self.base_url, f"/api/changes/{cid}/reject", method="POST"), lambda _r, _e: self.refresh_all())

    def rollback_last_applied(self) -> None:
        recent = [c for c in ((self.state_data or {}).get("recentChanges") or []) if c.get("status") == "approved"]
        if not recent:
            messagebox.showinfo("ULTRON", "No approved change available to rollback.")
            return
        cid = recent[0].get("id")
        if messagebox.askyesno("Rollback", f"Rollback change {cid} ({recent[0].get('file')})?"):
            self._run_bg("Rolling back...", lambda: api_request(self.base_url, f"/api/changes/{cid}/rollback", method="POST"), lambda _r, _e: self.refresh_all())

    def resume_first_mission(self) -> None:
        missions = [m for m in ((self.state_data or {}).get("missions") or []) if m.get("status") in ("paused", "interrupted")]
        if not missions:
            messagebox.showinfo("ULTRON", "No paused/interrupted mission to resume.")
            return
        mid = missions[0].get("id")
        self._run_bg(f"Resuming {mid[:8]}...", lambda: api_request(self.base_url, f"/api/missions/{mid}/resume", method="POST"), lambda _r, _e: self.refresh_all())

    def search_memory(self) -> None:
        q = urllib.parse.quote(self.mem_search_var.get().strip())
        def done(res, err):
            if err:
                self.status_var.set(f"Search error: {err}")
                return
            items = (res or {}).get("items") or []
            lines = [f"=== SEARCH RESULTS ({len(items)}) ==="]
            for m in items:
                lines.append(f"- [{str(m.get('tier') or 'semantic').upper()}] {m.get('text','')}")
            self.memory_text.delete("1.0", "end")
            self.memory_text.insert("1.0", "\n".join(lines))
        self._run_bg("Searching FTS5 memory...", lambda: api_request(self.base_url, f"/api/memory/search?q={q}"), done)

    def save_memory(self) -> None:
        txt = self.mem_add_entry.get().strip()
        if not txt:
            return
        self.mem_add_entry.delete(0, "end")
        self._run_bg("Saving memory...", lambda: api_request(self.base_url, "/api/memory", method="POST", payload={"text": txt, "category": self.mem_cat_var.get()}), lambda _r, _e: self.refresh_all())

    def sync_hermes(self) -> None:
        self._run_bg("Syncing Hermes...", lambda: api_request(self.base_url, "/api/sync/hermes", method="POST"), lambda r, e: self.status_var.set("Hermes synced." if not e else f"Sync error: {e}"))

    def toggle_selected_skill(self) -> None:
        sel = self.skill_tree.selection()
        if not sel:
            messagebox.showinfo("ULTRON", "Select a skill from the table first.")
            return
        sid = sel[0]
        skills = (self.state_data or {}).get("skills") or []
        cur = next((s for s in skills if str(s.get("id")) == sid), None)
        nxt = not bool(cur.get("enabled", True)) if cur else True
        self._run_bg("Updating skill...", lambda: api_request(self.base_url, f"/api/skills/{sid}", method="POST", payload={"enabled": nxt}), lambda _r, _e: self.refresh_all())

    def preview_config_file(self) -> None:
        rel = self.config_file_var.get().strip()
        if not rel:
            return
        q = urllib.parse.quote(rel)
        def done(res, err):
            self.memory_text.delete("1.0", "end")
            self.memory_text.insert("1.0", (res or {}).get("content", "") if not err else f"Error: {err}")
            self.status_var.set(f"Loaded {rel} in-app (0 extra RAM)." if not err else f"Error: {err}")
        self._run_bg(f"Reading {rel}...", lambda: api_request(self.base_url, f"/api/computer/read-config-file?file={q}"), done)

    def open_config_in_editor(self) -> None:
        rel = self.config_file_var.get().strip()
        if not rel:
            return
        self._run_bg(
            f"Opening {rel} in Notepad++...",
            lambda: api_request(self.base_url, "/api/computer/open-editor", method="POST", payload={"file": rel}),
            lambda r, e: self.status_var.set(f"Opened {rel} in {(r or {}).get('editorUsed', 'Notepad++')}." if not e else f"Error: {e}")
        )

    def escalate_gap_dialog(self) -> None:
        win = tk.Toplevel(self.root)
        win.title("ULTRON · Consult Cloud / ChatGPT Gap")
        win.geometry("560x320")
        win.configure(bg=BG_PANEL)
        tk.Label(win, text="Topic / Skill or Rule Gap:", bg=BG_PANEL, fg=CYAN_GLOW, font=("Segoe UI", 9, "bold")).pack(anchor="w", padx=12, pady=(10, 2))
        topic_ent = tk.Entry(win, bg=BG_INPUT, fg=FG_TEXT, relief="flat")
        topic_ent.pack(fill="x", padx=12)
        tk.Label(win, text="Question for Cloud AI / ChatGPT:", bg=BG_PANEL, fg=FG_TEXT, font=("Segoe UI", 9)).pack(anchor="w", padx=12, pady=(8, 2))
        q_txt = tk.Text(win, height=7, bg=BG_INPUT, fg=FG_TEXT, relief="flat", font=("Nirmala UI", 9))
        q_txt.pack(fill="both", expand=True, padx=12)

        def submit():
            topic = topic_ent.get().strip() or "ULTRON Skill & Rule Adaptation"
            question = q_txt.get("1.0", "end").strip()
            if len(question) < 8:
                messagebox.showwarning("ULTRON", "Enter at least 8 characters for the question.")
                return
            win.destroy()
            def done(res, err):
                self.memory_text.delete("1.0", "end")
                self.memory_text.insert("1.0", json.dumps(res if not err else {"error": err}, indent=2, ensure_ascii=False))
                self.status_var.set("Capability-gap consultation completed." if not err else f"Error: {err}")
            self._run_bg("Consulting Cloud / preparing Notepad++ packet...", lambda: api_request(self.base_url, "/api/computer/escalate", method="POST", payload={"topic": topic, "question": question, "openInEditor": True}), done)

        self._btn(win, "Consult Cloud / Prepare Notepad++ Packet", submit, bg=ACCENT, fg="#04111a").pack(pady=10)

    def quick_pc_health(self) -> None:
        def call():
            inv = api_request(self.base_url, "/api/system/inventory?category=summary", timeout=10.0)
            voice = api_request(self.base_url, "/api/voice/status", timeout=5.0)
            return inv, voice

        def done(res, err):
            if err:
                self.status_var.set(f"Health check error: {err}")
                return
            inv, voice = res
            pc = (inv or {}).get("data") or (self.state_data or {}).get("pc") or {}
            dev = ((voice or {}).get("activeDevice") or {}).get("name") or "none"
            free_gb = pc.get("freeGB", "?")
            total_gb = pc.get("totalGB", "?")
            msg = (
                f"[0-LLM Health] RAM: {free_gb}/{total_gb} GB free | "
                f"Voice: {(voice or {}).get('mode', 'off')} ({dev}) | "
                f"Installed Ollama models: {', '.join(self.discovered_models) or 'click Probe in Settings'}"
            )
            self.history.append({"role": "assistant", "content": msg})
            self._render_chat()
            self.status_var.set("Zero-LLM health check complete.")

        self._run_bg("Running Zero-LLM PC Health Check...", call, done)

    def new_skill_dialog(self) -> None:
        win = tk.Toplevel(self.root)
        win.title("ULTRON · Create Custom Skill")
        win.geometry("540x360")
        win.configure(bg=BG_PANEL)

        top = tk.Frame(win, bg=BG_PANEL)
        top.pack(fill="x", padx=12, pady=(10, 4))
        tk.Label(top, text="Skill Name:", bg=BG_PANEL, fg=CYAN_GLOW, font=("Segoe UI", 9, "bold")).pack(side="left")
        name_ent = tk.Entry(top, bg=BG_INPUT, fg=FG_TEXT, relief="flat", width=26)
        name_ent.pack(side="left", padx=(6, 12))
        tk.Label(top, text="Category:", bg=BG_PANEL, fg=FG_TEXT, font=("Segoe UI", 9)).pack(side="left")
        cat_var = tk.StringVar(value=self.skill_cat_var.get() or "custom")
        ttk.Combobox(top, textvariable=cat_var, values=["custom", "windows", "voice", "coding", "workflow"], width=12, state="readonly").pack(side="left", padx=6)

        tk.Label(win, text="Description (1 line):", bg=BG_PANEL, fg=FG_TEXT, font=("Segoe UI", 9)).pack(anchor="w", padx=12, pady=(4, 2))
        desc_ent = tk.Entry(win, bg=BG_INPUT, fg=FG_TEXT, relief="flat")
        desc_ent.pack(fill="x", padx=12)

        tk.Label(win, text="Instructions (English / বাংলা):", bg=BG_PANEL, fg=FG_TEXT, font=("Segoe UI", 9)).pack(anchor="w", padx=12, pady=(8, 2))
        inst_txt = tk.Text(win, height=8, bg=BG_INPUT, fg=FG_TEXT, relief="flat", font=("Nirmala UI", 9))
        inst_txt.pack(fill="both", expand=True, padx=12)

        def submit():
            name = name_ent.get().strip()
            desc = desc_ent.get().strip()
            inst = inst_txt.get("1.0", "end").strip()
            if not name or not desc or not inst:
                messagebox.showwarning("ULTRON", "Name, description, and instructions are required.")
                return
            win.destroy()
            self._run_bg(
                f"Creating skill {name}...",
                lambda: api_request(self.base_url, "/api/skills", method="POST", payload={"name": name, "category": cat_var.get(), "description": desc, "instructions": inst}),
                lambda _r, e: (self.status_var.set(f"Skill '{name}' added." if not e else f"Skill error: {e}"), self.refresh_all())
            )

        self._btn(win, "Save Skill", submit, bg=ACCENT, fg="#04111a").pack(pady=10)

    def _is_heavy_model(self, model_name: str) -> bool:
        m = (model_name or "").lower()
        return any(tok in m for tok in ("27b", "32b", "70b", "72b", "qwen3.8-ultron"))

    def _update_model_ram_hint(self) -> None:
        if not hasattr(self, "ram_warn_lbl"):
            return
        pc = (self.state_data or {}).get("pc") or {}
        total_gb = float(pc.get("totalGB") or 7.3)
        model = self.local_model_var.get().strip()
        mode = self.provider_mode_var.get()
        if mode == "cloud":
            self.model_ram_warn_var.set("Cloud mode active — local RAM load stays near 0 GB.")
            self.ram_warn_lbl.configure(fg=OK_GREEN)
        elif self._is_heavy_model(model) and total_gb < 16.0:
            self.model_ram_warn_var.set(f"⚠ RAM Alert: '{model}' (~24 GB) is too heavy for this {total_gb:.1f} GB PC — pick a <=3B model for smooth local chat.")
            self.ram_warn_lbl.configure(fg=WARN_AMBER)
        elif model:
            local_cfg = ((self.state_data or {}).get("providers") or {}).get("local") or {}
            fast_m = local_cfg.get("fastModel") or ""
            analysis_m = local_cfg.get("analysisModel") or ""
            if fast_m and analysis_m:
                self.model_ram_warn_var.set(f"✓ Dual auto-route: Fast tools='{fast_m}' | Bengali/Analysis='{analysis_m}' (auto-unloads idle).")
            else:
                self.model_ram_warn_var.set(f"✓ Local model '{model}' ready (Ollama unloads idle models automatically).")
            self.ram_warn_lbl.configure(fg=OK_GREEN)
        else:
            self.model_ram_warn_var.set("Click 'Auto-Detect Ollama / Local' to list installed models.")
            self.ram_warn_lbl.configure(fg=FG_MUTED)

    def _select_lightweight_model(self) -> None:
        models = self.discovered_models or list(self.local_model_combo.cget("values") or ())
        light = next((m for m in models if not self._is_heavy_model(str(m))), None)
        if not light:
            self.probe_local_models()
            self.status_var.set("No lightweight Ollama model cached yet (try: ollama pull openbmb/minicpm5-2b or qwen3.5:2b-q4_K_M).")
            return
        self.local_model_var.set(str(light))
        self.status_var.set(f"Selected '{light}' in form — click 'Save Settings' to apply.")

    def probe_local_models(self) -> None:
        def done(res, err):
            self.settings_output.delete("1.0", "end")
            self.settings_output.insert("1.0", json.dumps(res if not err else {"error": err}, indent=2))
            disc = (res or {}).get("discovered") or {}
            if disc.get("found") and disc.get("apiBase"):
                self.local_base_var.set(disc["apiBase"])
                models = [str(m) for m in (disc.get("models") or [])]
                if models:
                    self.discovered_models = models
                    if hasattr(self, "local_model_combo"):
                        self.local_model_combo.configure(values=models)
                if models and not self.local_model_var.get().strip():
                    self.local_model_var.set(models[0])
            self._update_model_ram_hint()
        self._run_bg("Probing Ollama / local LLM...", lambda: api_request(self.base_url, "/api/providers/probe"), done)

    def check_engines(self) -> None:
        self._run_bg("Checking ULTRON engines...", lambda: api_request(self.base_url, "/api/engine/status", timeout=20.0), lambda r, e: (self.settings_output.delete("1.0", "end"), self.settings_output.insert("1.0", json.dumps(r if not e else {"error": e}, indent=2))))

    def _after_op(self, label: str, err: str | None, *, refresh: bool = True, ok_msg: str | None = None) -> None:
        if err:
            self.status_var.set(f"{label} error: {err}")
            return
        if ok_msg:
            self.status_var.set(ok_msg)
        if refresh:
            self.refresh_all()

    def save_settings(self) -> None:
        payload = {
            "mode": self.provider_mode_var.get(),
            "local": {"apiBase": self.local_base_var.get().strip(), "model": self.local_model_var.get().strip()},
            "cloud": {"apiBase": self.cloud_base_var.get().strip(), "model": self.cloud_model_var.get().strip()},
        }
        def done(r, e):
            self.settings_output.delete("1.0", "end")
            self.settings_output.insert("1.0", json.dumps(r if not e else {"error": e}, indent=2))
            if not e:
                self._settings_hydrated = False
            self._after_op("Settings save", e, ok_msg="Settings saved.")

        self._run_bg("Saving settings...", lambda: api_request(self.base_url, "/api/providers", method="POST", payload=payload), done)

    def _on_close(self) -> None:
        self._closing = True
        self._sse_stop.set()
        self._stop_global_hotkey()
        try:
            if self.voice_mode_var.get() != "off":
                api_request(self.base_url, "/api/voice/control", method="POST", payload={"mode": "off", "useHardwareDaemon": False}, timeout=2.0)
        except Exception:
            pass
        self.root.destroy()


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--url", default=DEFAULT_BASE_URL)
    parser.add_argument("--smoke", action="store_true", help="Instantiate UI widgets and exit cleanly for testing.")
    args = parser.parse_args()

    root = tk.Tk()
    app = UltronDesktopApp(root, base_url=args.url, smoke_mode=args.smoke)
    if args.smoke:
        root.update_idletasks()
        print(json.dumps({
            "ok": True,
            "ui": "tkinter",
            "title": root.title(),
            "tabs": app.tabs.index("end"),
            "browserButtons": 0,
            "osHotkeySupported": os.name == "nt",
            "targetWindowTracking": bool(app.attach_window_var.get()),
        }))
        root.destroy()
        return 0
    root.mainloop()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

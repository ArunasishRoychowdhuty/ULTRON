"""ULTRON ultra-lightweight floating orb & toggleable text-box console.

Zero browser, zero WebView, zero logs/transcripts/dashboard widgets.
Shows only a draggable glowing voice orb + a small write button that toggles
a compact single-line command box. All backend work runs in the Control Center.
"""
from __future__ import annotations

import argparse
import collections
import ctypes
from ctypes import wintypes
import json
import math
import os
import re
import sys
import threading
import time
import urllib.error
import urllib.request
import tkinter as tk

_VOICE_ENGINE_DIR = os.path.abspath(
    os.path.join(os.path.dirname(__file__), "..", "..", "ultron-engines", "ultron-voice-engine")
)
if os.path.isdir(_VOICE_ENGINE_DIR) and _VOICE_ENGINE_DIR not in sys.path:
    sys.path.insert(0, _VOICE_ENGINE_DIR)

try:
    import numpy as _np
    import win_mic_capture as _win_mic
except Exception:
    _np = None
    _win_mic = None

DEFAULT_BASE_URL = "http://127.0.0.1:8765"
MOD_CONTROL = 0x0002
MOD_NOREPEAT = 0x4000
VK_U = 0x55
WM_HOTKEY = 0x0312
WM_QUIT = 0x0012
ORBIT_HOTKEY_ID = 0x554D
TRANSPARENT_KEY = "#010203"
SHELL_BG = "#08080c"
SHELL_BORDER = "#5a111a"
ORB_CORE = "#0b0b10"
RED = "#ff1b2d"
RED_GLOW = "#ff5b69"
TEXT = "#f4f4f6"
MUTED = "#909098"


def _read_local_api_token() -> str:
    data_dir = os.environ.get("ULTRON_DATA_DIR") or os.path.join(
        os.environ.get("LOCALAPPDATA") or os.path.expanduser("~"), "ULTRON"
    )
    try:
        with open(os.path.join(data_dir, "local-api.token"), "r", encoding="utf-8") as fh:
            return fh.read().strip()
    except OSError:
        return os.environ.get("ULTRON_API_TOKEN", "").strip()


def api_request(base_url: str, route: str, method: str = "GET",
                payload: dict | None = None, timeout: float = 1200.0) -> dict:
    headers = {"Accept": "application/json"}
    token = _read_local_api_token()
    if token:
        headers["X-Ultron-Token"] = token
    data = None
    if payload is not None:
        data = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        headers["Content-Type"] = "application/json"
        headers["Origin"] = base_url
    request = urllib.request.Request(base_url + route, data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(request, timeout=timeout) as response:
            raw = response.read().decode("utf-8", errors="replace")
            return json.loads(raw) if raw.strip() else {"ok": True}
    except urllib.error.HTTPError as exc:
        body = exc.read().decode("utf-8", errors="replace")
        try:
            parsed = json.loads(body)
            raise RuntimeError(parsed.get("error") or f"HTTP {exc.code}")
        except json.JSONDecodeError:
            raise RuntimeError(f"HTTP {exc.code}: {body[:240]}")


class _CtrlUHotkeyThread(threading.Thread):
    """Dedicated Win32 message-pump thread for the global Ctrl+U hotkey."""

    def __init__(self, on_trigger):
        super().__init__(daemon=True, name="ultron-ctrl-u-hotkey")
        self._on_trigger = on_trigger
        self._thread_id = 0
        self._stop_event = threading.Event()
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
        user32.PeekMessageW(ctypes.byref(msg), None, 0, 0, 0)

        # A previous/duplicate UI may be releasing Ctrl+U; retry briefly instead of failing permanently.
        for _ in range(15):
            if self._stop_event.is_set():
                break
            self.registered = bool(
                user32.RegisterHotKey(None, ORBIT_HOTKEY_ID, MOD_CONTROL | MOD_NOREPEAT, VK_U)
            )
            if self.registered:
                break
            self._stop_event.wait(0.4)
        self.ready.set()
        if not self.registered:
            return
        try:
            while not self._stop_event.is_set() and user32.GetMessageW(ctypes.byref(msg), None, 0, 0) > 0:
                if msg.message == WM_HOTKEY and int(msg.wParam) == ORBIT_HOTKEY_ID:
                    self._on_trigger()
        finally:
            user32.UnregisterHotKey(None, ORBIT_HOTKEY_ID)
            self.registered = False

    def stop(self) -> None:
        self._stop_event.set()
        if os.name == "nt" and self._thread_id:
            try:
                ctypes.windll.user32.PostThreadMessageW(wintypes.DWORD(self._thread_id), WM_QUIT, 0, 0)
            except Exception:
                pass

class FloatingOrbUltron:
    def __init__(self, root: tk.Tk, base_url: str, smoke: bool = False, start_hidden: bool = False):
        self.root = root
        self.base_url = base_url.rstrip("/")
        self.busy = False
        self.listening = False
        self.voice_active = False
        self._voice_generation = 0
        self._voice_stop_event = threading.Event()
        self._send_on_stop = False
        self._has_speech = False
        self._mic_level = 0.0
        self.text_open = False
        self.hidden = False
        self._in_tts_recovery = False
        self.voice_reply = tk.BooleanVar(value=True)
        self.state = "idle"  # idle | listening | thinking | speaking | error | offline
        self._drag_origin = (0, 0)
        self._pulse_phase = 0

        root.title("ULTRON")
        root.overrideredirect(True)
        root.attributes("-topmost", True)
        root.configure(bg=TRANSPARENT_KEY)
        try:
            root.wm_attributes("-transparentcolor", TRANSPARENT_KEY)
        except tk.TclError:
            root.configure(bg=SHELL_BG)

        # Borderless, transparent, always-on-top Windows floating component.
        self.position_file = os.path.join(
            os.environ.get("LOCALAPPDATA") or os.path.expanduser("~"),
            "ULTRON", "desktop-ui-position.json"
        )
        sw = max(640, root.winfo_screenwidth())
        sh = max(480, root.winfo_screenheight())
        position = {"x": sw - 230, "y": sh - 215}
        try:
            with open(self.position_file, "r", encoding="utf-8") as fh:
                saved = json.load(fh)
            position["x"] = int(saved.get("x", position["x"]))
            position["y"] = int(saved.get("y", position["y"]))
        except (OSError, ValueError, TypeError, AttributeError):
            pass
        position["x"] = max(0, min(sw - 200, position["x"]))
        position["y"] = max(0, min(sh - 148, position["y"]))
        root.geometry(f"200x148+{position['x']}+{position['y']}")
        root.configure(bg=TRANSPARENT_KEY)
        try:
            root.wm_attributes("-transparentcolor", TRANSPARENT_KEY)
            root.attributes("-alpha", 0.96)
            root.attributes("-toolwindow", True)
        except tk.TclError:
            pass
        root.focusmodel("passive")

        # One transparent canvas: no card, no capsule, no fixed desktop dock.
        self.orb = tk.Canvas(
            root, width=200, height=148, bg=TRANSPARENT_KEY,
            highlightthickness=0, bd=0, cursor="hand2"
        )
        self.orb.pack()

        self.orb.bind("<ButtonPress-1>", self._on_orb_press)
        self.orb.bind("<B1-Motion>", self._on_drag_motion)
        self.orb.bind("<ButtonRelease-1>", self._on_orb_release)
        self.orb.bind("<Button-3>", self._show_menu)

        # Compact text composer appears only when the small message glyph is tapped.
        self.input_frame = tk.Frame(root, bg="#7f1b2d", padx=1, pady=1)
        self.input_inner = tk.Frame(self.input_frame, bg="#10090e", padx=7, pady=5)
        self.input_inner.pack(fill="both", expand=True)
        self.entry = tk.Entry(
            self.input_inner, width=25, bg="#10090e", fg=TEXT,
            insertbackground=RED, relief="flat", bd=0, font=("Nirmala UI", 10)
        )
        self.entry.pack(side="left", fill="x", expand=True, ipady=3)
        self.entry.bind("<Return>", lambda _e: self.send_message())
        self.entry.bind("<Escape>", lambda _e: self.toggle_text_box(force=False))
        self.send_btn = tk.Button(
            self.input_inner, text="➤", command=self.send_message,
            bg="#10090e", fg=RED, activebackground="#2c1018",
            activeforeground="#ffffff", relief="flat", bd=0,
            padx=7, font=("Segoe UI", 11, "bold"), cursor="hand2"
        )
        self.send_btn.pack(side="right", padx=(4, 0))
        self.input_frame.pack_forget()

        self.menu = tk.Menu(root, tearoff=0, bg="#101016", fg=TEXT,
                            activebackground="#441019", activeforeground="#ffffff")
        self.menu.add_command(label="Start / Stop voice (click orb)", command=self.toggle_voice)
        self.menu.add_checkbutton(label="Speak replies", variable=self.voice_reply)
        self.menu.add_command(label="Toggle text box", command=self.toggle_text_box)
        self.menu.add_command(label="Show / hide ULTRON (Ctrl+U)", command=self.on_ctrl_u_hotkey)
        self.menu.add_separator()
        self.menu.add_command(label="Close ULTRON", command=self.shutdown)

        self._moved_during_drag = False
        self._press_hit_text = False
        self._fade_job = None
        self._fade_value = 0.96
        self.hotkey_thread = _CtrlUHotkeyThread(lambda: self.root.after(0, self.on_ctrl_u_hotkey))
        self.hotkey_thread.start()
        self.hotkey_thread.ready.wait(timeout=6.5)
        root.bind("<Control-u>", lambda _e: self.on_ctrl_u_hotkey())
        root.bind("<Control-U>", lambda _e: self.on_ctrl_u_hotkey())
        root.protocol("WM_DELETE_WINDOW", self.shutdown)

        self.draw_orb()
        if start_hidden:
            self.hide_orb()
        if not smoke:
            self.root.after(120, self.check_backend)
            self.root.after(220, self._tick_pulse)

    def _cancel_fade(self) -> None:
        if self._fade_job is not None:
            try:
                self.root.after_cancel(self._fade_job)
            except tk.TclError:
                pass
            self._fade_job = None

    def show_orb(self) -> None:
        self._cancel_fade()
        self.hidden = False
        self.root.deiconify()
        self.root.attributes("-topmost", True)
        self.root.lift()
        try:
            self._fade_value = 0.08
            self.root.attributes("-alpha", self._fade_value)
            self._fade_job = self.root.after(12, self._fade_in_step)
        except tk.TclError:
            self.root.attributes("-alpha", 0.96)

    def _fade_in_step(self) -> None:
        if self.hidden:
            return
        self._fade_value = min(0.96, self._fade_value + 0.14)
        try:
            self.root.attributes("-alpha", self._fade_value)
        except tk.TclError:
            self._fade_value = 0.96
        if self._fade_value < 0.96:
            self._fade_job = self.root.after(14, self._fade_in_step)
        else:
            self._fade_job = None

    def hide_orb(self) -> None:
        if self.hidden:
            return
        self.hidden = True
        self._cancel_fade()
        try:
            self._fade_value = float(self.root.attributes("-alpha") or 0.96)
            self._fade_job = self.root.after(12, self._fade_out_step)
        except (tk.TclError, ValueError):
            self.root.withdraw()

    def _fade_out_step(self) -> None:
        self._fade_value = max(0.0, self._fade_value - 0.18)
        try:
            self.root.attributes("-alpha", self._fade_value)
        except tk.TclError:
            self.root.withdraw()
            self._fade_job = None
            return
        if self._fade_value > 0.02:
            self._fade_job = self.root.after(12, self._fade_out_step)
        else:
            self.root.withdraw()
            self._fade_job = None

    def on_ctrl_u_hotkey(self) -> None:
        # Ctrl+U is a visibility toggle only; it must not start microphone capture.
        if self.hidden or str(self.root.state()) == "withdrawn":
            self.show_orb()
        else:
            self.hide_orb()
    def shutdown(self) -> None:
        try:
            self.hotkey_thread.stop()
        except Exception:
            pass
        self.root.destroy()

    def _save_position(self) -> None:
        try:
            os.makedirs(os.path.dirname(self.position_file), exist_ok=True)
            payload = {"x": int(self.root.winfo_x()), "y": int(self.root.winfo_y())}
            tmp = self.position_file + ".tmp"
            with open(tmp, "w", encoding="utf-8") as fh:
                json.dump(payload, fh)
            os.replace(tmp, self.position_file)
        except (OSError, tk.TclError):
            pass

    def _on_orb_press(self, event) -> None:
        self._drag_origin = (event.x_root - self.root.winfo_x(), event.y_root - self.root.winfo_y())
        self._press_pos = (event.x_root, event.y_root)
        self._press_hit_text = 155 <= event.x <= 191 and 109 <= event.y <= 146
        self._moved_during_drag = False

    def _on_drag_motion(self, event) -> None:
        dx = abs(event.x_root - self._press_pos[0])
        dy = abs(event.y_root - self._press_pos[1])
        if dx > 3 or dy > 3:
            self._moved_during_drag = True
            nx = max(0, event.x_root - self._drag_origin[0])
            ny = max(0, event.y_root - self._drag_origin[1])
            self.root.geometry(f"+{nx}+{ny}")

    def _on_orb_release(self, _event) -> None:
        if self._moved_during_drag:
            self._save_position()
        elif self._press_hit_text:
            self.toggle_text_box()
        else:
            self.toggle_voice()
    def _show_menu(self, event) -> None:
        try:
            self.menu.tk_popup(event.x_root, event.y_root)
        finally:
            self.menu.grab_release()

    def draw_orb(self) -> None:
        """Render the transparent, animated V2 floating component."""
        c = self.orb
        c.delete("all")
        phase = self._pulse_phase
        cx, cy = 96.0, 66.0 + (math.sin(phase * 0.055) * 1.8)
        offline = self.state == "offline"
        listening = self.state == "listening"
        speaking = self.state == "speaking"
        thinking = self.state == "thinking"
        active = listening or speaking or thinking
        core = "#777780" if offline else "#fff0f2"
        hot = "#ff6a7b" if not offline else "#45454c"

        # Animated side wave spikes: active input raises these bars.
        wave_profile = (5, 8, 12, 17, 14, 10, 7)
        for side in ("left", "right"):
            for i, base in enumerate(wave_profile):
                x = 7 + i * 5 if side == "left" else 184 - i * 5
                oscillation = abs(math.sin(phase * 0.31 + i * 0.78))
                if listening:
                    live_boost = min(1.0, max(0.0, self._mic_level))
                    strength = 0.25 + (0.28 + live_boost * 0.72) * oscillation
                elif speaking:
                    strength = 0.15 + oscillation * 0.20
                elif thinking:
                    strength = 0.20 + oscillation * 0.22
                else:
                    strength = 0.10 + oscillation * 0.08
                h = max(2.5, base * strength)
                color = "#ff6578" if listening else ("#c22b45" if active else "#64202d")
                c.create_line(x, cy - h, x, cy + h, fill=color,
                              width=2.6 if listening else 1.8, capstyle=tk.ROUND)

        # 36 independent energy spikes appear only while ULTRON is speaking.
        if speaking:
            for i in range(36):
                angle = math.radians(i * 10.0)
                flicker = 0.42 + 0.58 * abs(math.sin(phase * 0.25 + i * 0.91))
                inner = 38.0
                outer = inner + 5.0 + ((i * 7) % 10) * flicker
                c.create_line(
                    cx + math.cos(angle) * inner, cy + math.sin(angle) * inner,
                    cx + math.cos(angle) * outer, cy + math.sin(angle) * outer,
                    fill="#fff0f2" if i % 6 == 0 else ("#ff536d" if i % 2 else "#c51b39"),
                    width=2.6 if i % 3 == 0 else 1.8, capstyle=tk.ROUND
                )

        # Soft red halo and three rotating orbit paths.
        halo = 1.0 + abs(math.sin(phase * 0.075)) * (4.0 if active else 2.0)
        c.create_oval(cx - 47 - halo, cy - 43 - halo, cx + 47 + halo, cy + 43 + halo,
                      outline="#34101a" if offline else "#571322", width=2)
        c.create_oval(cx - 43, cy - 47, cx + 43, cy + 47,
                      outline="#441321", width=1)
        c.create_oval(cx - 37, cy - 48, cx + 37, cy + 48,
                      outline="#732033" if active else "#52202b", width=1)
        c.create_arc(cx - 44, cy - 44, cx + 44, cy + 44,
                     start=(phase * 2.5) % 360, extent=112, style=tk.ARC,
                     outline="#ff6578" if active else "#a32a40", width=1.5)
        c.create_arc(cx - 39, cy - 39, cx + 39, cy + 39,
                     start=(-phase * 1.8) % 360, extent=76, style=tk.ARC,
                     outline="#8b2036", width=1)

        # Glass sphere with layered reflections and a bright red gloss.
        c.create_oval(cx - 36, cy - 36, cx + 36, cy + 36,
                      fill="#040407", outline="#ff9aa5" if not offline else "#55555e", width=2)
        c.create_oval(cx - 32, cy - 32, cx + 32, cy + 32,
                      fill="#18070d", outline="#b62940" if not offline else "#36363e", width=1)
        c.create_oval(cx - 27, cy - 27, cx + 27, cy + 27,
                      fill="#310a13", outline="#7f2031", width=1)
        c.create_oval(cx - 22, cy - 22, cx + 22, cy + 22,
                      fill="#4a0d1a", outline="#681626", width=1)
        c.create_arc(cx - 30, cy - 30, cx + 30, cy + 30,
                     start=(34 + phase * 3) % 360, extent=112, style=tk.ARC,
                     outline="#ffbac2" if not offline else "#777780", width=2)
        c.create_arc(cx - 25, cy - 25, cx + 25, cy + 25,
                     start=(200 - phase * 2) % 360, extent=78, style=tk.ARC,
                     outline="#a52a40", width=1)
        c.create_oval(cx - 20, cy - 27, cx + 8, cy - 16,
                      fill="#9c3b4c", outline="")
        c.create_oval(cx - 15, cy - 25, cx + 3, cy - 19,
                      fill="#c06a78", outline="")
        c.create_oval(cx - 16, cy - 21, cx - 11, cy - 18,
                      fill="#ffe0e4", outline="")

        # Geometric ULTRON Energy Core emblem from the supplied Downloads V2 file.
        c.create_polygon(
            cx, cy - 19, cx + 17, cy - 9, cx + 17, cy + 9,
            cx, cy + 19, cx - 17, cy + 9, cx - 17, cy - 9,
            fill="", outline=core, width=2
        )
        c.create_polygon(
            cx, cy - 12, cx + 11, cy - 2, cx, cy + 6, cx - 11, cy - 2,
            fill="", outline="#ff536d" if not offline else "#55555e", width=2
        )
        c.create_line(cx - 11, cy + 8, cx, cy + 16, cx + 11, cy + 8,
                      fill=core, width=2, capstyle=tk.ROUND, joinstyle=tk.ROUND)
        c.create_line(cx, cy - 17, cx, cy - 5, fill="#ff536d", width=2)
        c.create_line(cx, cy + 7, cx, cy + 16, fill="#ff536d", width=2)
        c.create_line(cx - 16, cy - 2, cx - 7, cy - 2, fill="#ff536d", width=2)
        c.create_line(cx + 7, cy - 2, cx + 16, cy - 2, fill="#ff536d", width=2)
        c.create_oval(cx - 2.5, cy - 2.5, cx + 2.5, cy + 2.5,
                      fill="#fff4f5" if not offline else MUTED, outline="")

        # Tiny text-input glyph: this is the only secondary control on the orb.
        c.create_oval(157, 111, 189, 143, fill="#14080e", outline="#a32e46", width=1.4)
        c.create_rectangle(165, 119, 181, 132, outline="#ff8998", width=1.2)
        c.create_line(169, 123, 177, 123, fill="#ff8998", width=1)
        c.create_line(169, 126, 175, 126, fill="#ff536d", width=1)
        c.create_line(169, 131, 166, 134, fill="#ff8998", width=1)

        # Small state glint near the core; no panel or labels are drawn.
        if listening:
            c.create_oval(90, 17, 102, 29, fill="#ff7585", outline="")
        elif thinking:
            c.create_oval(90, 16, 102, 28, fill="#ffbe3b", outline="")
        elif speaking:
            c.create_oval(90, 15, 102, 27, fill="#fff0f2", outline="")
        elif self.state == "error":
            c.create_oval(90, 15, 102, 27, fill="#ff7b29", outline="")

    def _tick_pulse(self) -> None:
        if not self.hidden:
            self._pulse_phase = (self._pulse_phase + 1) % 360
            self.draw_orb()
            self.root.attributes("-topmost", True)
            self.root.after(50, self._tick_pulse)
        else:
            self.root.after(300, self._tick_pulse)
    def toggle_text_box(self, force: bool | None = None) -> None:
        target = (not self.text_open) if force is None else bool(force)
        if target == self.text_open:
            return
        self.text_open = target
        if self.text_open:
            self.input_frame.pack(fill="x", padx=8, pady=(0, 7))
            self.root.geometry(f"200x190+{self.root.winfo_x()}+{self.root.winfo_y()}")
            self.entry.focus_set()
        else:
            self.input_frame.pack_forget()
            self.root.geometry(f"200x148+{self.root.winfo_x()}+{self.root.winfo_y()}")
        self.root.attributes("-topmost", True)
        self._save_position()
    def set_state(self, state: str) -> None:
        self.state = state
        self.draw_orb()

    def send_message(self, text: str | None = None) -> None:
        if self.busy:
            return
        message = (text if text is not None else self.entry.get()).strip()
        if not message:
            return
        self.entry.delete(0, "end")
        self.busy = True
        self.send_btn.configure(state="disabled")
        self.set_state("thinking")

        def work():
            try:
                result = api_request(self.base_url, "/api/chat", "POST", {"text": message, "clientSpeaks": True})
                answer = str(result.get("answer") or result.get("reply") or "").strip()
                self.root.after(0, lambda a=answer: self._finish_reply(a))
            except Exception:
                self.root.after(0, self._finish_error)
        threading.Thread(target=work, daemon=True, name="ultron-chat-request").start()

    def _finish_reply(self, answer: str) -> None:
        self.busy = False
        self.send_btn.configure(state="normal")
        self.set_state("idle")
        if self.text_open:
            self.toggle_text_box(force=False)
        if answer and self.voice_reply.get():
            threading.Thread(target=self.speak_reply, args=(answer,), daemon=True,
                             name="ultron-tts").start()

    def _finish_error(self) -> None:
        self.busy = False
        self.send_btn.configure(state="normal")
        self.set_state("error")
        self.root.after(1500, lambda: self.set_state("idle"))

    def toggle_voice(self) -> None:
        """Click orb once to start voice listening; click again to send captured speech & turn OFF (or stop immediately)."""
        if self.voice_active or self.listening:
            self.stop_voice()
        else:
            self.start_voice()

    def _send_and_speak(self, heard: str, gen: int, allow_after_stop: bool = False) -> None:
        self.busy = True
        self.root.after(0, lambda: self.set_state("thinking"))
        answer = ""
        try:
            chat_res = api_request(
                self.base_url, "/api/chat", "POST",
                {"text": heard, "clientSpeaks": True},
                timeout=120
            )
            answer = str(chat_res.get("answer") or chat_res.get("reply") or "").strip()
        except Exception:
            self.root.after(0, lambda: self.set_state("error"))
            threading.Event().wait(0.8)
        finally:
            self.busy = False

        if not allow_after_stop and (not self.voice_active or self._voice_generation != gen):
            return
        if answer and self.voice_reply.get():
            self.speak_reply(answer)

    def start_voice(self) -> None:
        if self.voice_active:
            return
        self.voice_active = True
        self.listening = True
        self._send_on_stop = False
        self._has_speech = False
        self._mic_level = 0.0
        self._voice_stop_event.clear()
        self._voice_generation += 1
        gen = self._voice_generation
        self.set_state("listening")

        def loop_direct():
            dev = _win_mic.select_builtin_device(None)
            while self.voice_active and self._voice_generation == gen:
                if self.busy:
                    self._voice_stop_event.wait(0.12)
                    continue
                stream = _win_mic.WinMicStream(dev["index"])
                pre_roll: collections.deque[bytes] = collections.deque(maxlen=4)
                utt_chunks: list[bytes] = []
                speaking = False
                silence_chunks = 0
                noise_floor = 0.002
                self._has_speech = False
                self.root.after(0, lambda g=gen: self._set_state_if_active(g, "listening"))
                try:
                    stream.open()
                    while (self.voice_active or self._send_on_stop) and self._voice_generation == gen:
                        if self._voice_stop_event.is_set():
                            break
                        chunks = stream.read_ready_chunks()
                        if not chunks:
                            self._voice_stop_event.wait(0.03)
                            continue
                        done_utt = False
                        for pcm in chunks:
                            samples = _np.frombuffer(pcm, dtype=_np.int16).astype(_np.float32) / 32768.0
                            rms = float(_np.sqrt(_np.mean(samples * samples))) if samples.size else 0.0
                            self._mic_level = min(1.0, rms * 18.0)
                            if not speaking:
                                noise_floor = 0.92 * noise_floor + 0.08 * min(rms, 0.03)
                            threshold = max(0.003, noise_floor * 2.4)
                            if rms >= threshold:
                                if not speaking:
                                    speaking = True
                                    utt_chunks = list(pre_roll)
                                    silence_chunks = 0
                                utt_chunks.append(pcm)
                                silence_chunks = 0
                                if len(utt_chunks) >= 3:
                                    self._has_speech = True
                            else:
                                pre_roll.append(pcm)
                                if speaking:
                                    utt_chunks.append(pcm)
                                    silence_chunks += 1
                                    if silence_chunks >= 9 or len(utt_chunks) >= 150:
                                        done_utt = True
                                        break
                        if done_utt:
                            break
                except Exception:
                    self._mic_level = 0.0
                    self.root.after(0, lambda g=gen: self._set_state_if_active(g, "error"))
                    self._voice_stop_event.wait(0.8)
                    continue
                finally:
                    self._mic_level = 0.0
                    try:
                        stream.close()
                    except Exception:
                        pass

                captured = b"".join(utt_chunks) if utt_chunks else b""
                self._has_speech = False
                send_now = self._send_on_stop
                self._send_on_stop = False

                duration_ms = int(len(captured) / (_win_mic.SAMPLE_RATE * 2) * 1000) if captured else 0
                if duration_ms >= 250 and (self.voice_active or send_now):
                    self.root.after(0, lambda: self.set_state("thinking"))
                    try:
                        res = _win_mic.transcribe_pcm_in_memory(captured, language="auto", model_size=os.environ.get("ULTRON_WHISPER_MODEL", "tiny"))
                        heard = str(res.get("text") or "").strip() if res.get("ok") else ""
                        heard = re.sub(r"^(?:(?:hey|ok|okay|hi|hello|হ্যালো|ওকে|এই)\s+)?(?:ultron|altron|অল্ট্রন|আল্ট্রন|আলট্রন)[,:.!?।\s]+", "", heard, flags=re.IGNORECASE).strip()
                    except Exception:
                        heard = ""
                    if heard:
                        self._send_and_speak(heard, gen, allow_after_stop=send_now)

                if not self.voice_active or send_now or self._voice_generation != gen:
                    break

            self.root.after(0, lambda g=gen: self._finish_voice_stopped(g))

        def loop_api_fallback():
            while self.voice_active and self._voice_generation == gen:
                if self.busy:
                    self._voice_stop_event.wait(0.15)
                    continue
                try:
                    self.root.after(0, lambda g=gen: self._set_state_if_active(g, "listening"))
                    result = api_request(
                        self.base_url, "/api/voice/listen-once", "POST",
                        {"timeoutSeconds": 6, "language": "auto"},
                        timeout=22
                    )
                except Exception:
                    if not self.voice_active or self._voice_generation != gen:
                        break
                    self.root.after(0, lambda g=gen: self._set_state_if_active(g, "error"))
                    self._voice_stop_event.wait(0.8)
                    continue

                if not self.voice_active or self._voice_generation != gen:
                    break
                heard = str(result.get("text") or "").strip()
                if result.get("ok") and heard:
                    self._send_and_speak(heard, gen, allow_after_stop=False)

            self.root.after(0, lambda g=gen: self._finish_voice_stopped(g))

        target = loop_direct if (_win_mic is not None and _np is not None) else loop_api_fallback
        threading.Thread(target=target, daemon=True, name="ultron-voice-toggle-loop").start()

    def stop_voice(self) -> None:
        if self._has_speech and _win_mic is not None:
            # User spoke and clicked orb to finish & send immediately, then turn voice OFF.
            self._send_on_stop = True
            self.voice_active = False
            self.listening = False
            self._voice_stop_event.set()
            self.set_state("thinking")
            return

        self._send_on_stop = False
        self.voice_active = False
        self.listening = False
        self._has_speech = False
        self._mic_level = 0.0
        self._voice_generation += 1
        self._voice_stop_event.set()
        self.set_state("idle")

        def notify_off():
            try:
                api_request(self.base_url, "/api/voice/control", "POST", {"mode": "off"}, timeout=4)
            except Exception:
                pass
        threading.Thread(target=notify_off, daemon=True, name="ultron-voice-stop").start()

    def _set_state_if_active(self, gen: int, new_state: str) -> None:
        if self.voice_active and self._voice_generation == gen:
            self.set_state(new_state)

    def _finish_voice_stopped(self, gen: int) -> None:
        if self._voice_generation == gen:
            self.voice_active = False
            self.listening = False
            if not self.busy:
                self.set_state("idle")

    def listen_once(self) -> None:
        self.toggle_voice()

    def speak_reply(self, answer: str) -> None:
        final_state = "idle"
        try:
            clean = re.sub(r"[\x60*_#>\[\]]+", " ", str(answer or ""))
            clean = re.sub(r"\s+", " ", clean).strip()
            if not clean:
                return
            self.root.after(0, lambda: self.set_state("speaking"))
            res = api_request(self.base_url, "/api/voice/speak", "POST",
                              {"text": clean[:400]},
                              timeout=60)
            if not res.get("ok"):
                final_state = "error"
                self._recover_voice_error(str(res.get("error") or "TTS returned ok=false"))
            else:
                self._in_tts_recovery = False
        except Exception as exc:
            final_state = "error"
            self._recover_voice_error(str(exc))
        finally:
            try:
                self.root.after(0, lambda state=final_state: self.set_state(state))
                if final_state == "error":
                    self.root.after(1800, lambda: self.set_state("idle"))
            except tk.TclError:
                pass

    def _recover_voice_error(self, error_detail: str) -> None:
        if self._in_tts_recovery:
            return
        self._in_tts_recovery = True
        try:
            api_request(
                self.base_url,
                "/api/chat",
                "POST",
                {
                    "text": (
                        f"ULTRON TTS voice reply failed ({error_detail[:180]}). "
                        "Inspect audio devices or unmute if needed using a tool and summarize briefly."
                    )
                },
                timeout=90
            )
        except Exception:
            pass
        finally:
            self._in_tts_recovery = False

    def check_backend(self) -> None:
        def work():
            try:
                api_request(self.base_url, "/api/health", timeout=3)
                self.root.after(0, lambda: self.set_state("idle"))
            except Exception:
                self.root.after(0, lambda: self.set_state("offline"))
        threading.Thread(target=work, daemon=True, name="ultron-health-check").start()


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--url", default=DEFAULT_BASE_URL)
    parser.add_argument("--smoke", action="store_true")
    parser.add_argument("--hidden", action="store_true")
    args = parser.parse_args()

    root = tk.Tk()
    app = FloatingOrbUltron(root, args.url, smoke=args.smoke, start_hidden=args.hidden)
    if args.smoke:
        root.update_idletasks()
        canvas_size = (app.orb.winfo_reqwidth(), app.orb.winfo_reqheight())
        app.set_state("listening")
        root.update_idletasks()
        listening_items = len(app.orb.find_all())
        app.set_state("speaking")
        root.update_idletasks()
        speaking_items = len(app.orb.find_all())
        app.toggle_text_box(force=True)
        root.update_idletasks()
        composer_open = app.input_frame.winfo_ismapped()
        composer_height = root.winfo_height()
        app.toggle_text_box(force=False)
        root.update_idletasks()
        composer_closed = not app.input_frame.winfo_ismapped()
        if (canvas_size != (200, 148) or speaking_items - listening_items < 36
                or not composer_open or not composer_closed or composer_height < 180):
            raise RuntimeError(
                f"Floating UI smoke failed: canvas={canvas_size}, "
                f"listening_items={listening_items}, speaking_items={speaking_items}, "
                f"composer_open={composer_open}, composer_height={composer_height}, "
                f"composer_closed={composer_closed}"
            )
        print(json.dumps({
            "ok": True,
            "ui": "tkinter-transparent-floating-orb-v3",
            "browser": False,
            "logsHidden": True,
            "widgets": "transparent draggable energy core + animated side waveforms + speaking spikes + toggleable text input",
            "floating": True,
            "transparentBackground": True,
            "dragToMove": True,
            "orbCanvas": {"width": canvas_size[0], "height": canvas_size[1]},
            "energySpikes": 36,
            "listeningWaveforms": True,
            "speakingAnimation": True,
            "textComposerToggle": True,
            "hotkey": "Ctrl+U",
            "hotkeyRegistered": bool(app.hotkey_thread.registered),
            "voiceInput": True,
            "voiceReplies": True
        }))
        app.shutdown()
        return 0
    try:
        root.mainloop()
    finally:
        app.hotkey_thread.stop()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

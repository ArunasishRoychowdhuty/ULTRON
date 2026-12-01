"""ULTRON ultra-lightweight floating orb & toggleable text-box console.

Zero browser, zero WebView, zero logs/transcripts/dashboard widgets.
Shows only a draggable glowing voice orb + a small write button that toggles
a compact single-line command box. All backend work runs in the Control Center.
"""
from __future__ import annotations

import argparse
import ctypes
from ctypes import wintypes
import json
import os
import re
import threading
import urllib.error
import urllib.request
import tkinter as tk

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
        self.registered = bool(
            user32.RegisterHotKey(None, ORBIT_HOTKEY_ID, MOD_CONTROL | MOD_NOREPEAT, VK_U)
        )
        self.ready.set()
        if not self.registered:
            return
        try:
            while user32.GetMessageW(ctypes.byref(msg), None, 0, 0) > 0:
                if msg.message == WM_HOTKEY and int(msg.wParam) == ORBIT_HOTKEY_ID:
                    self._on_trigger()
        finally:
            user32.UnregisterHotKey(None, ORBIT_HOTKEY_ID)

    def stop(self) -> None:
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
        self.text_open = False
        self.hidden = False
        self._in_tts_recovery = False
        self.voice_reply = tk.BooleanVar(value=True)
        self.state = "idle"  # idle | listening | thinking | error | offline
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

        # Anchor compactly near bottom-right of primary screen
        sw = max(640, root.winfo_screenwidth())
        sh = max(480, root.winfo_screenheight())
        root.geometry(f"+{sw - 170}+{sh - 135}")

        self.capsule = tk.Frame(root, bg=SHELL_BORDER, padx=1, pady=1)
        self.capsule.pack()
        self.inner = tk.Frame(self.capsule, bg=SHELL_BG, padx=6, pady=5)
        self.inner.pack()

        top_row = tk.Frame(self.inner, bg=SHELL_BG)
        top_row.pack(fill="x")

        # Circular glowing ULTRON orb (click = voice command, drag = move widget)
        self.orb = tk.Canvas(
            top_row, width=54, height=54, bg=SHELL_BG,
            highlightthickness=0, bd=0, cursor="hand2"
        )
        self.orb.pack(side="left", padx=(0, 6))
        self.orb.bind("<ButtonPress-1>", self._on_orb_press)
        self.orb.bind("<B1-Motion>", self._on_drag_motion)
        self.orb.bind("<ButtonRelease-1>", self._on_orb_release)
        self.orb.bind("<Button-3>", self._show_menu)

        # Small write/text toggle button right next to the orb
        self.write_btn = tk.Button(
            top_row, text="✎", command=self.toggle_text_box,
            bg="#141016", fg=TEXT, activebackground="#2c1018",
            activeforeground="#ffffff", relief="flat", bd=0,
            width=3, height=2, font=("Segoe UI", 11, "bold"), cursor="hand2"
        )
        self.write_btn.pack(side="left")
        self.write_btn.bind("<Button-3>", self._show_menu)

        # Expandable compact single-line text box (hidden by default; zero logs)
        self.input_frame = tk.Frame(self.inner, bg="#14141a", padx=6, pady=5)
        self.entry = tk.Entry(
            self.input_frame, width=26, bg="#14141a", fg=TEXT,
            insertbackground=RED, relief="flat", bd=0, font=("Nirmala UI", 10)
        )
        self.entry.pack(side="left", fill="x", expand=True, ipady=3)
        self.entry.bind("<Return>", lambda _e: self.send_message())
        self.entry.bind("<Escape>", lambda _e: self.toggle_text_box(force=False))

        self.send_btn = tk.Button(
            self.input_frame, text="➤", command=self.send_message,
            bg="#14141a", fg=RED, activebackground="#2c1018",
            activeforeground="#ffffff", relief="flat", bd=0,
            padx=6, font=("Segoe UI", 11, "bold"), cursor="hand2"
        )
        self.send_btn.pack(side="right", padx=(4, 0))

        self.menu = tk.Menu(root, tearoff=0, bg="#101016", fg=TEXT,
                            activebackground="#441019", activeforeground="#ffffff")
        self.menu.add_checkbutton(label="Speak replies", variable=self.voice_reply)
        self.menu.add_command(label="Toggle text box", command=self.toggle_text_box)
        self.menu.add_command(label="Hide orb (Ctrl+U to wake)", command=self.hide_orb)
        self.menu.add_separator()
        self.menu.add_command(label="Close ULTRON", command=self.shutdown)

        self._moved_during_drag = False
        self.hotkey_thread = _CtrlUHotkeyThread(lambda: self.root.after(0, self.on_ctrl_u_hotkey))
        self.hotkey_thread.start()
        self.hotkey_thread.ready.wait(timeout=1.5)
        root.bind("<Control-u>", lambda _e: self.on_ctrl_u_hotkey())
        root.bind("<Control-U>", lambda _e: self.on_ctrl_u_hotkey())
        root.protocol("WM_DELETE_WINDOW", self.shutdown)

        self.draw_orb()
        if start_hidden:
            self.hide_orb()
        if not smoke:
            self.root.after(120, self.check_backend)
            self.root.after(220, self._tick_pulse)

    def hide_orb(self) -> None:
        self.hidden = True
        self.root.withdraw()

    def on_ctrl_u_hotkey(self) -> None:
        if self.hidden:
            self.hidden = False
            self.root.deiconify()
        self.root.lift()
        self.root.attributes("-topmost", True)
        if not self.busy and not self.listening:
            self.listen_once()

    def shutdown(self) -> None:
        try:
            self.hotkey_thread.stop()
        except Exception:
            pass
        self.root.destroy()

    def _on_orb_press(self, event) -> None:
        self._drag_origin = (event.x_root - self.root.winfo_x(), event.y_root - self.root.winfo_y())
        self._press_pos = (event.x_root, event.y_root)
        self._moved_during_drag = False

    def _on_drag_motion(self, event) -> None:
        dx = abs(event.x_root - self._press_pos[0])
        dy = abs(event.y_root - self._press_pos[1])
        if dx > 4 or dy > 4:
            self._moved_during_drag = True
            nx = event.x_root - self._drag_origin[0]
            ny = event.y_root - self._drag_origin[1]
            self.root.geometry(f"+{nx}+{ny}")

    def _on_orb_release(self, _event) -> None:
        if not self._moved_during_drag:
            self.listen_once()

    def _show_menu(self, event) -> None:
        try:
            self.menu.tk_popup(event.x_root, event.y_root)
        finally:
            self.menu.grab_release()

    def draw_orb(self) -> None:
        c = self.orb
        c.delete("all")
        cx, cy = 27.0, 27.0
        pulse = (self._pulse_phase % 6) * 0.6 if self.state in ("listening", "thinking") else 0.0
        ring_color = RED_GLOW if self.state == "listening" else (RED if self.state != "offline" else "#55555e")
        outer_color = "#991524" if self.state != "offline" else "#2a2a30"
        if self.state == "error":
            ring_color = "#ff7b29"

        c.create_oval(3 - pulse * 0.4, 3 - pulse * 0.4, 51 + pulse * 0.4, 51 + pulse * 0.4,
                      outline=outer_color, width=2)
        c.create_oval(7, 7, 47, 47, fill=ORB_CORE, outline=ring_color, width=2)
        c.create_arc(9, 9, 45, 45, start=30 + self._pulse_phase * 22, extent=110,
                     style=tk.ARC, outline=ring_color, width=2)

        # Compact angular ULTRON 'A' emblem
        pts = [cx, cy - 12, cx + 4.5, cy - 1, cx + 12, cy + 10, cx + 7, cy + 11,
               cx, cy + 2, cx - 7, cy + 11, cx - 12, cy + 10, cx - 4.5, cy - 1]
        c.create_polygon(pts, fill=ring_color, outline="")
        c.create_oval(cx - 2, cy - 15, cx + 2, cy - 11, fill="#ffb3ba" if self.state != "offline" else MUTED, outline="")

    def _tick_pulse(self) -> None:
        if self.state in ("listening", "thinking"):
            self._pulse_phase = (self._pulse_phase + 1) % 12
            self.draw_orb()
        self.root.after(140, self._tick_pulse)

    def toggle_text_box(self, force: bool | None = None) -> None:
        target = (not self.text_open) if force is None else bool(force)
        if target == self.text_open:
            return
        self.text_open = target
        if self.text_open:
            self.input_frame.pack(fill="x", pady=(6, 0))
            self.write_btn.configure(bg="#361019", fg="#ffffff")
            self.entry.focus_set()
        else:
            self.input_frame.pack_forget()
            self.write_btn.configure(bg="#141016", fg=TEXT)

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

    def listen_once(self) -> None:
        if self.busy or self.listening:
            return
        self.listening = True
        self.set_state("listening")

        def work():
            try:
                result = api_request(
                    self.base_url, "/api/voice/listen-once", "POST",
                    {"timeoutSeconds": 7, "language": "auto"},
                    timeout=24
                )
                heard = str(result.get("text") or "").strip()
                if not result.get("ok") or not heard:
                    self.root.after(0, self._finish_listen_empty)
                    return
                self.root.after(0, lambda value=heard: self._finish_listen(value))
            except Exception:
                self.root.after(0, self._finish_listen_error)
        threading.Thread(target=work, daemon=True, name="ultron-push-to-talk").start()

    def _finish_listen(self, heard: str) -> None:
        self.listening = False
        self.send_message(heard)

    def _finish_listen_empty(self) -> None:
        self.listening = False
        self.set_state("idle")

    def _finish_listen_error(self) -> None:
        self.listening = False
        self.set_state("error")
        self.root.after(1500, lambda: self.set_state("idle"))

    def speak_reply(self, answer: str) -> None:
        try:
            clean = re.sub(r"[`*_#>\[\]]+", " ", str(answer or ""))
            clean = re.sub(r"\s+", " ", clean).strip()
            if not clean:
                return
            res = api_request(self.base_url, "/api/voice/speak", "POST",
                              {"text": clean[:400]},
                              timeout=60)
            if not res.get("ok"):
                self._recover_voice_error(str(res.get("error") or "TTS returned ok=false"))
            else:
                self._in_tts_recovery = False
        except Exception as exc:
            self._recover_voice_error(str(exc))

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
        print(json.dumps({
            "ok": True,
            "ui": "tkinter-minimal-orb",
            "browser": False,
            "logsHidden": True,
            "widgets": "floating orb + toggleable text input",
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

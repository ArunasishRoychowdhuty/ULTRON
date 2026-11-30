"""ULTRON Lightweight Native Python Desktop UI (replaces heavy browser tab, saves ~900+ MB RAM)."""
from __future__ import annotations

import argparse
import json
import os
import threading
import tkinter as tk
from tkinter import messagebox, scrolledtext, ttk
import urllib.error
import urllib.request

DEFAULT_BASE_URL = os.environ.get("ULTRON_URL", "http://127.0.0.1:8765").rstrip("/")

BG_MAIN = "#0b1218"
BG_PANEL = "#111c26"
BG_INPUT = "#0f1720"
FG_TEXT = "#e6eef6"
FG_MUTED = "#8ba3b8"
ACCENT = "#38bdf8"
OK_GREEN = "#22c55e"
WARN_RED = "#ef4444"


def api_request(base_url: str, path: str, method: str = "GET", payload: dict | None = None, timeout: float = 120.0) -> dict:
    url = base_url + path
    headers = {"Accept": "application/json"}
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


class UltronDesktopApp:
    def __init__(self, root: tk.Tk, base_url: str = DEFAULT_BASE_URL, smoke_mode: bool = False):
        self.root = root
        self.base_url = base_url
        self.smoke_mode = smoke_mode
        self.history: list[dict] = []
        self.state_data: dict = {}
        self.bridges_data: dict = {}
        self.busy = False

        self.root.title("ULTRON AI · Native Desktop Command Center")
        self.root.geometry("1080x700")
        self.root.minsize(840, 540)
        self.root.configure(bg=BG_MAIN)

        self.speak_var = tk.BooleanVar(value=False)
        self.workspace_var = tk.StringVar(value="sample-project")
        self.sys_cat_var = tk.StringVar(value="peripherals")
        self.status_var = tk.StringVar(value="Connecting to ULTRON...")
        self.telemetry_var = tk.StringVar(value="RAM: — | Model: — | Broker: — | Safety: —")

        self._configure_styles()
        self._build_layout()
        if not smoke_mode:
            self.refresh_all()
            self.root.after(15000, self._periodic_refresh)

    def _configure_styles(self) -> None:
        style = ttk.Style(self.root)
        try:
            style.theme_use("clam")
        except tk.TclError:
            pass
        style.configure("TNotebook", background=BG_MAIN, borderwidth=0)
        style.configure("TNotebook.Tab", background=BG_PANEL, foreground=FG_MUTED, padding=(12, 6), font=("Segoe UI", 9, "bold"))
        style.map("TNotebook.Tab", background=[("selected", "#192a38")], foreground=[("selected", ACCENT)])
        style.configure("ULTRON.TFrame", background=BG_MAIN)
        style.configure("Panel.TFrame", background=BG_PANEL)

    def _build_layout(self) -> None:
        header = tk.Frame(self.root, bg=BG_PANEL, padx=14, pady=10)
        header.pack(fill="x", side="top")

        tk.Label(header, text="ULTRON", bg=BG_PANEL, fg=ACCENT, font=("Segoe UI", 14, "bold")).pack(side="left")
        tk.Label(header, textvariable=self.telemetry_var, bg=BG_PANEL, fg=FG_MUTED, font=("Segoe UI", 9), padx=14).pack(side="left")

        self.kill_btn = tk.Button(
            header, text="Kill-Switch: OFF", command=self.toggle_kill_switch,
            bg="#1f2937", fg=FG_TEXT, relief="flat", padx=10, pady=4, font=("Segoe UI", 9, "bold")
        )
        self.kill_btn.pack(side="right", padx=(6, 0))
        tk.Button(
            header, text="Refresh", command=self.refresh_all,
            bg="#173042", fg=ACCENT, relief="flat", padx=10, pady=4, font=("Segoe UI", 9, "bold")
        ).pack(side="right")

        self.tabs = ttk.Notebook(self.root)
        self.tabs.pack(fill="both", expand=True, padx=10, pady=(8, 4))

        self.tab_chat = ttk.Frame(self.tabs, style="ULTRON.TFrame")
        self.tab_system = ttk.Frame(self.tabs, style="ULTRON.TFrame")
        self.tab_missions = ttk.Frame(self.tabs, style="ULTRON.TFrame")
        self.tab_skills = ttk.Frame(self.tabs, style="ULTRON.TFrame")

        self.tabs.add(self.tab_chat, text="Command Center")
        self.tabs.add(self.tab_system, text="System & Broker")
        self.tabs.add(self.tab_missions, text="Missions & Approvals")
        self.tabs.add(self.tab_skills, text="Skills & Macros")

        self._build_chat_tab()
        self._build_system_tab()
        self._build_missions_tab()
        self._build_skills_tab()

        footer = tk.Frame(self.root, bg=BG_PANEL, padx=12, pady=5)
        footer.pack(fill="x", side="bottom")
        tk.Label(footer, textvariable=self.status_var, bg=BG_PANEL, fg=FG_MUTED, font=("Segoe UI", 9)).pack(side="left")

    def _build_chat_tab(self) -> None:
        self.chat_log = scrolledtext.ScrolledText(
            self.tab_chat, wrap="word", bg=BG_INPUT, fg=FG_TEXT, insertbackground=FG_TEXT,
            font=("Segoe UI", 10), relief="flat", padx=12, pady=10, state="disabled"
        )
        self.chat_log.pack(fill="both", expand=True, padx=4, pady=(4, 6))
        self.chat_log.tag_config("user", foreground=ACCENT, font=("Segoe UI", 10, "bold"))
        self.chat_log.tag_config("assistant", foreground=OK_GREEN, font=("Segoe UI", 10, "bold"))
        self.chat_log.tag_config("meta", foreground=FG_MUTED, font=("Segoe UI", 8))

        controls = tk.Frame(self.tab_chat, bg=BG_PANEL, padx=8, pady=6)
        controls.pack(fill="x", padx=4, pady=(0, 4))

        tk.Checkbutton(
            controls, text="Speak Replies (Heavy David)", variable=self.speak_var,
            bg=BG_PANEL, fg=FG_TEXT, selectcolor=BG_INPUT, activebackground=BG_PANEL, font=("Segoe UI", 9)
        ).pack(side="left")
        tk.Button(
            controls, text="Test Voice", command=self.test_deep_voice,
            bg="#173042", fg=ACCENT, relief="flat", padx=8, pady=3, font=("Segoe UI", 9)
        ).pack(side="left", padx=6)
        tk.Button(
            controls, text="Voice Listen (Once)", command=self.voice_listen_once,
            bg="#173042", fg=FG_TEXT, relief="flat", padx=8, pady=3, font=("Segoe UI", 9)
        ).pack(side="left", padx=2)
        tk.Button(
            controls, text="Clear Chat", command=self.clear_chat,
            bg="#261a1f", fg="#fca5a5", relief="flat", padx=8, pady=3, font=("Segoe UI", 9)
        ).pack(side="right")

        compose = tk.Frame(self.tab_chat, bg=BG_MAIN)
        compose.pack(fill="x", padx=4, pady=(0, 4))
        self.chat_input = tk.Text(
            compose, height=3, bg=BG_INPUT, fg=FG_TEXT, insertbackground=FG_TEXT,
            font=("Segoe UI", 10), relief="flat", padx=10, pady=8
        )
        self.chat_input.pack(side="left", fill="x", expand=True)
        self.chat_input.bind("<Return>", self._on_enter_send)

        self.send_btn = tk.Button(
            compose, text="Send ↑", command=self.send_chat,
            bg=ACCENT, fg="#04111a", relief="flat", padx=16, pady=12, font=("Segoe UI", 10, "bold")
        )
        self.send_btn.pack(side="right", padx=(8, 0))

    def _build_system_tab(self) -> None:
        bar = tk.Frame(self.tab_system, bg=BG_PANEL, padx=8, pady=8)
        bar.pack(fill="x", padx=4, pady=4)
        tk.Label(bar, text="Category:", bg=BG_PANEL, fg=FG_TEXT, font=("Segoe UI", 9)).pack(side="left")
        cats = ["peripherals", "summary", "storage", "power", "display", "audio", "network", "security", "services", "session_health"]
        ttk.Combobox(bar, textvariable=self.sys_cat_var, values=cats, width=18, state="readonly").pack(side="left", padx=6)
        tk.Button(bar, text="Inspect Windows", command=self.inspect_system, bg=ACCENT, fg="#04111a", relief="flat", padx=10, pady=3, font=("Segoe UI", 9, "bold")).pack(side="left", padx=4)
        tk.Button(bar, text="Query Broker (Spooler)", command=lambda: self.query_broker("Spooler"), bg="#173042", fg=FG_TEXT, relief="flat", padx=10, pady=3).pack(side="left", padx=4)
        tk.Button(bar, text="Query WinDefend", command=lambda: self.query_broker("WinDefend"), bg="#173042", fg=FG_TEXT, relief="flat", padx=10, pady=3).pack(side="left", padx=4)

        self.system_text = scrolledtext.ScrolledText(
            self.tab_system, wrap="word", bg=BG_INPUT, fg=FG_TEXT, font=("Consolas", 9), relief="flat", padx=10, pady=10
        )
        self.system_text.pack(fill="both", expand=True, padx=4, pady=4)

    def _build_missions_tab(self) -> None:
        top = tk.Frame(self.tab_missions, bg=BG_PANEL, padx=8, pady=8)
        top.pack(fill="x", padx=4, pady=4)
        tk.Label(top, text="Workspace:", bg=BG_PANEL, fg=FG_TEXT).pack(side="left")
        tk.Entry(top, textvariable=self.workspace_var, bg=BG_INPUT, fg=FG_TEXT, relief="flat", width=18).pack(side="left", padx=6)
        tk.Button(top, text="Approve First Pending", command=self.approve_first_pending, bg=OK_GREEN, fg="#04111a", relief="flat", padx=10, pady=3, font=("Segoe UI", 9, "bold")).pack(side="right")

        self.missions_text = scrolledtext.ScrolledText(
            self.tab_missions, wrap="word", bg=BG_INPUT, fg=FG_TEXT, font=("Consolas", 9), relief="flat", padx=10, pady=10
        )
        self.missions_text.pack(fill="both", expand=True, padx=4, pady=4)

    def _build_skills_tab(self) -> None:
        top = tk.Frame(self.tab_skills, bg=BG_PANEL, padx=8, pady=8)
        top.pack(fill="x", padx=4, pady=4)
        tk.Label(top, text="Compiled Zero-LLM Skill Macros & Registered Skills", bg=BG_PANEL, fg=FG_TEXT, font=("Segoe UI", 9, "bold")).pack(side="left")
        tk.Button(top, text="Reload Skills", command=self.refresh_all, bg="#173042", fg=ACCENT, relief="flat", padx=10, pady=3).pack(side="right")

        self.skills_text = scrolledtext.ScrolledText(
            self.tab_skills, wrap="word", bg=BG_INPUT, fg=FG_TEXT, font=("Consolas", 9), relief="flat", padx=10, pady=10
        )
        self.skills_text.pack(fill="both", expand=True, padx=4, pady=4)

    def _run_bg(self, label: str, fn, on_done) -> None:
        self.status_var.set(label)
        def worker():
            try:
                res = fn()
                self.root.after(0, lambda: on_done(res, None))
            except Exception as exc:
                self.root.after(0, lambda: on_done(None, str(exc)))
        threading.Thread(target=worker, daemon=True).start()

    def _periodic_refresh(self) -> None:
        if not self.busy:
            self.refresh_all(silent=True)
        self.root.after(15000, self._periodic_refresh)

    def refresh_all(self, silent: bool = False) -> None:
        def fetch_all():
            state = api_request(self.base_url, "/api/state", timeout=10.0)
            bridges = api_request(self.base_url, "/api/bridges/status", timeout=10.0)
            return state, bridges

        def done(res, err):
            if err:
                if not silent:
                    self.status_var.set(f"Disconnected: {err}")
                return
            self.state_data, self.bridges_data = res
            self._render_state()
            if not silent:
                self.status_var.set(f"Connected to {self.base_url} (Zero-Browser Python UI)")

        self._run_bg("Refreshing ULTRON state..." if not silent else self.status_var.get(), fetch_all, done)

    def _render_state(self) -> None:
        d = self.state_data or {}
        pc = d.get("pc") or {}
        prov = d.get("providers") or {}
        mode = prov.get("mode", "local")
        model = (prov.get(mode) or {}).get("model") or "unconfigured"
        broker_ok = bool((self.bridges_data.get("broker") or {}).get("connected"))
        ks = bool(d.get("killSwitch"))
        free_gb = pc.get("freeMemGB", "?")
        total_gb = pc.get("totalMemGB", "?")
        self.telemetry_var.set(f"RAM Free: {free_gb}/{total_gb} GB  |  Model: {model} ({mode})  |  Broker: {'CONNECTED' if broker_ok else 'OFF'}")
        self.kill_btn.configure(text=f"Kill-Switch: {'ACTIVE' if ks else 'OFF'}", bg=WARN_RED if ks else "#1f2937")

        # Update chat history once from server if present
        srv_hist = d.get("chatHistory") or []
        if srv_hist and not self.history:
            self.history = [{"role": m.get("role"), "content": m.get("content", "")} for m in srv_hist[-30:]]
            self._render_chat()

        # Missions + pending changes
        missions = d.get("missions") or []
        changes = d.get("changes") or []
        lines = [f"=== PENDING APPROVALS ({len(changes)}) ==="]
        for c in changes[:10]:
            lines.append(f"- [{c.get('id','')[:8]}] {c.get('workspace')}/{c.get('file')}: {c.get('reason','')[:120]}")
        lines.append(f"\n=== PERSISTENT MISSIONS ({len(missions)}) ===")
        for m in missions[:15]:
            lines.append(f"- [{m.get('status','?')}] {m.get('objective','')[:110]}")
        self.missions_text.delete("1.0", "end")
        self.missions_text.insert("1.0", "\n".join(lines))

        # Skills
        skills = d.get("skills") or []
        sk_lines = [f"=== REGISTERED SKILLS ({len(skills)}) ==="]
        for s in skills[:30]:
            mark = "ON " if s.get("enabled", True) else "PENDING"
            sk_lines.append(f"- [{mark}] {s.get('name')}: {str(s.get('description',''))[:100]}")
        self.skills_text.delete("1.0", "end")
        self.skills_text.insert("1.0", "\n".join(sk_lines))

    def _render_chat(self) -> None:
        self.chat_log.configure(state="normal")
        self.chat_log.delete("1.0", "end")
        if not self.history:
            self.chat_log.insert("end", "ULTRON Native Python Desktop Ready.\n", "assistant")
        for m in self.history[-40:]:
            role = "You" if m.get("role") == "user" else "ULTRON"
            tag = "user" if role == "You" else "assistant"
            self.chat_log.insert("end", f"\n{role}: ", tag)
            self.chat_log.insert("end", f"{m.get('content', '')}\n")
        self.chat_log.see("end")
        self.chat_log.configure(state="disabled")

    def _on_enter_send(self, event) -> str | None:
        if event.state & 0x0001:  # Shift+Enter
            return None
        self.send_chat()
        return "break"

    def send_chat(self) -> None:
        if self.busy:
            return
        text = self.chat_input.get("1.0", "end").strip()
        if not text:
            return
        self.chat_input.delete("1.0", "end")
        self.history.append({"role": "user", "content": text})
        self._render_chat()
        self.busy = True
        self.send_btn.configure(state="disabled")

        def run_chat():
            return api_request(
                self.base_url, "/api/chat", method="POST",
                payload={"message": text, "workspace": self.workspace_var.get().strip() or "sample-project", "history": self.history[-10:]},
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
            reply = str((res or {}).get("reply") or (res or {}).get("message") or "")
            self.history.append({"role": "assistant", "content": reply})
            self._render_chat()
            self.status_var.set("Reply received.")
            if self.speak_var.get() and reply:
                self._speak_windows_heavy(reply[:350])

        self._run_bg("Thinking via ULTRON...", run_chat, done)

    def _speak_windows_heavy(self, text: str) -> None:
        def call():
            return api_request(
                self.base_url, "/api/system/action", method="POST",
                payload={"action": "voice_speak", "params": {"text": text, "voice": "Microsoft David Desktop", "rate": -1, "pitch": "-22%"}}
            )
        self._run_bg("Speaking via Windows Heavy SAPI...", call, lambda _r, e: self.status_var.set("Voice playback finished." if not e else f"Voice error: {e}"))

    def test_deep_voice(self) -> None:
        self._speak_windows_heavy("ULTRON systems online. Deep vocal profile active.")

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
        self._run_bg("Listening once (Windows Speech)...", call, done)

    def clear_chat(self) -> None:
        self.history = []
        self._render_chat()
        self._run_bg("Clearing chat history...", lambda: api_request(self.base_url, "/api/chat/history", method="DELETE"), lambda _r, _e: self.status_var.set("Chat cleared."))

    def toggle_kill_switch(self) -> None:
        nxt = not bool((self.state_data or {}).get("killSwitch"))
        self._run_bg("Updating Kill-Switch...", lambda: api_request(self.base_url, "/api/safety/kill-switch", method="POST", payload={"active": nxt}), lambda _r, _e: self.refresh_all())

    def inspect_system(self) -> None:
        cat = self.sys_cat_var.get()
        def done(res, err):
            self.system_text.delete("1.0", "end")
            self.system_text.insert("1.0", json.dumps(res if not err else {"error": err}, indent=2))
            self.status_var.set(f"Inspected {cat}." if not err else f"Error: {err}")
        self._run_bg(f"Inspecting {cat}...", lambda: api_request(self.base_url, f"/api/system/inventory?category={cat}", timeout=20.0), done)

    def query_broker(self, service_name: str) -> None:
        def done(res, err):
            self.system_text.delete("1.0", "end")
            self.system_text.insert("1.0", json.dumps(res if not err else {"error": err}, indent=2))
            self.status_var.set(f"Broker queried {service_name}." if not err else f"Broker error: {err}")
        self._run_bg(f"Querying {service_name}...", lambda: api_request(self.base_url, "/api/bridges/service", method="POST", payload={"action": "query_service", "service": service_name}), done)

    def approve_first_pending(self) -> None:
        changes = (self.state_data or {}).get("changes") or []
        if not changes:
            messagebox.showinfo("ULTRON", "No pending file changes awaiting approval.")
            return
        cid = changes[0].get("id")
        if messagebox.askyesno("Approve Change", f"Apply pending change {cid} to {changes[0].get('workspace')}/{changes[0].get('file')}?"):
            self._run_bg("Applying approved change...", lambda: api_request(self.base_url, f"/api/changes/{cid}/approve", method="POST"), lambda _r, _e: self.refresh_all())


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--url", default=DEFAULT_BASE_URL)
    parser.add_argument("--smoke", action="store_true", help="Instantiate UI widgets and exit cleanly for testing.")
    args = parser.parse_args()

    root = tk.Tk()
    app = UltronDesktopApp(root, base_url=args.url, smoke_mode=args.smoke)
    if args.smoke:
        root.update_idletasks()
        print(json.dumps({"ok": True, "ui": "tkinter", "title": root.title(), "tabs": app.tabs.index("end")}))
        root.destroy()
        return 0
    root.mainloop()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

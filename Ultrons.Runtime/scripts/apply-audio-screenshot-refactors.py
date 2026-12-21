from pathlib import Path
import re

ROOT = Path("/home/arun/ultron")

p = ROOT / "Ultrons.Execution/engines/linux-native/pipewire_pulse.py"
s = p.read_text()
old_wait = '''    def _wait_op(self, starter: Callable[[Any], Any], timeout_s: float = 2.0) -> bool:
        lp = self._lp
        ml = self._ml
        ok_flag = [False]

        def on_ok(_c: Any, success: int, _u: Any) -> None:
            ok_flag[0] = bool(success)
            lp.pa_threaded_mainloop_signal(ml, 0)

        cb = self._OK_CB(on_ok)
        lp.pa_threaded_mainloop_lock(ml)
        try:
            op = starter(cb)
            if not op:
                return False
            deadline = time.monotonic() + timeout_s
            while lp.pa_operation_get_state(op) == PA_OPERATION_RUNNING and time.monotonic() < deadline:
                lp.pa_threaded_mainloop_wait(ml)
            lp.pa_operation_unref(op)
            return ok_flag[0]
        finally:
            lp.pa_threaded_mainloop_unlock(ml)'''
new_wait = '''    def _run_operation(self, starter: Callable[[], Any], timeout_s: float = 2.0) -> bool:
        lp, ml = self._lp, self._ml
        op = None
        lp.pa_threaded_mainloop_lock(ml)
        try:
            op = starter()
            if not op:
                return False
            deadline = time.monotonic() + timeout_s
            while lp.pa_operation_get_state(op) == PA_OPERATION_RUNNING:
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    return False
                lp.pa_threaded_mainloop_wait(ml)
            return True
        finally:
            if op:
                lp.pa_operation_unref(op)
            lp.pa_threaded_mainloop_unlock(ml)

    def _wait_op(self, starter: Callable[[Any], Any], timeout_s: float = 2.0) -> bool:
        lp, ml = self._lp, self._ml
        ok_flag = [False]

        def on_ok(_c: Any, success: int, _u: Any) -> None:
            ok_flag[0] = bool(success)
            lp.pa_threaded_mainloop_signal(ml, 0)

        cb = self._OK_CB(on_ok)
        return self._run_operation(lambda: starter(cb), timeout_s) and ok_flag[0]'''
if s.count(old_wait) != 1:
    raise RuntimeError(f"pipewire _wait_op block count {s.count(old_wait)}")
s = s.replace(old_wait, new_wait)

pat = re.compile(
    r'(?m)^([ \t]*)lp\.pa_threaded_mainloop_lock\(ml\)\n'
    r'\1try:\n'
    r'\1    op = (.+)\n'
    r'\1    if op:\n'
    r'\1        while lp\.pa_operation_get_state\(op\) == PA_OPERATION_RUNNING:\n'
    r'\1            lp\.pa_threaded_mainloop_wait\(ml\)\n'
    r'\1        lp\.pa_operation_unref\(op\)\n'
    r'\1finally:\n'
    r'\1    lp\.pa_threaded_mainloop_unlock\(ml\)'
)
s, n = pat.subn(lambda m: m.group(1) + "self._run_operation(lambda: " + m.group(2) + ")", s)
if n != 4:
    raise RuntimeError(f"pipewire expected 4 list/server operation wrappers, replaced {n}")
p.write_text(s)
print(f"EDIT pipewire_pulse.py: shared operation runner used by {n + 1} wait paths")

ext = ROOT / "Ultrons.Execution/gnome-extension/ultron-compositor@ultron.ai/extension.js"
e = ext.read_text()
anchor = '''    _openStream(filename) {
        const file = Gio.File.new_for_path(filename);
        const parent = file.get_parent();
        if (parent) {
            try {
                parent.make_directory_with_parents(null);
            } catch {
                // ignore if parent exists
            }
        }
        const stream = file.replace(null, false, Gio.FileCreateFlags.NONE, null);
        return [stream, file];
    }'''
helper = anchor + '''

    async _captureScreenshot(filename, invocation, capture, prepare = null) {
        let stream = null;
        try {
            if (prepare)
                await prepare();
            const [opened, file] = this._openStream(filename);
            stream = opened;
            await capture(new Shell.Screenshot(), stream);
            stream.close(null);
            invocation.return_value(new GLib.Variant('(bs)', [true, file.get_path()]));
        } catch (err) {
            try { stream?.close(null); } catch {}
            invocation.return_value(new GLib.Variant('(bs)', [false, String(err?.message || err)]));
        }
    }'''
if e.count(anchor) != 1:
    raise RuntimeError("extension _openStream anchor mismatch")
e = e.replace(anchor, helper)

start = e.index("    async ScreenshotScreenAsync(params, invocation) {")
end = e.index("\n\n    destroy() {", start)
methods = '''    async ScreenshotScreenAsync(params, invocation) {
        const [filename, includeCursor] = params;
        await this._captureScreenshot(
            filename,
            invocation,
            (shooter, stream) => shooter.screenshot(Boolean(includeCursor), stream)
        );
    }

    async ScreenshotWindowAsync(params, invocation) {
        const [selector, filename, includeFrame, includeCursor] = params;
        await this._captureScreenshot(
            filename,
            invocation,
            (shooter, stream) => shooter.screenshot_window(Boolean(includeFrame), Boolean(includeCursor), stream),
            async () => {
                if (!selector)
                    return;
                const win = this._resolveWindow(selector);
                if (!win)
                    throw new Error("Window not found: " + selector);
                if (!win.has_focus()) {
                    Main.activateWindow(win, global.get_current_time());
                    await new Promise(resolve => GLib.timeout_add(GLib.PRIORITY_DEFAULT, 40, () => {
                        resolve();
                        return GLib.SOURCE_REMOVE;
                    }));
                }
            }
        );
    }

    async ScreenshotAreaAsync(params, invocation) {
        const [x, y, width, height, filename] = params;
        await this._captureScreenshot(
            filename,
            invocation,
            (shooter, stream) => {
                const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor || 1;
                const sx = Math.max(0, Math.round(x * scale));
                const sy = Math.max(0, Math.round(y * scale));
                const sw = Math.max(1, Math.round(width * scale));
                const sh = Math.max(1, Math.round(height * scale));
                return shooter.screenshot_area(sx, sy, sw, sh, stream);
            }
        );
    }'''
e = e[:start] + methods + e[end:]
ext.write_text(e)
print("EDIT extension.js: centralized screenshot stream handler")
print("DONE")

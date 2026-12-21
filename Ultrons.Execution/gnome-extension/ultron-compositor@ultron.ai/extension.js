import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import St from 'gi://St';

import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import 'resource:///org/gnome/shell/ui/screenshot.js';

const BUS_NAME = 'org.ultron.Compositor';
const OBJ_PATH = '/org/ultron/Compositor';

const COMPOSITOR_IFACE = `
<node>
  <interface name="org.ultron.Compositor">
    <method name="Ping">
      <arg type="b" direction="out" name="ok"/>
      <arg type="s" direction="out" name="shellVersion"/>
    </method>
    <method name="GetWindows">
      <arg type="s" direction="out" name="windowsJson"/>
    </method>
    <method name="GetFocusedWindow">
      <arg type="s" direction="out" name="windowJson"/>
    </method>
    <method name="FocusWindow">
      <arg type="s" direction="in" name="selector"/>
      <arg type="b" direction="out" name="ok"/>
    </method>
    <method name="MoveResizeWindow">
      <arg type="s" direction="in" name="selector"/>
      <arg type="i" direction="in" name="x"/>
      <arg type="i" direction="in" name="y"/>
      <arg type="i" direction="in" name="width"/>
      <arg type="i" direction="in" name="height"/>
      <arg type="b" direction="out" name="ok"/>
    </method>
    <method name="TileWindow">
      <arg type="s" direction="in" name="selector"/>
      <arg type="s" direction="in" name="mode"/>
      <arg type="b" direction="out" name="ok"/>
    </method>
    <method name="ManageWindow">
      <arg type="s" direction="in" name="selector"/>
      <arg type="s" direction="in" name="action"/>
      <arg type="b" direction="out" name="ok"/>
    </method>
    <method name="GetWorkspaces">
      <arg type="s" direction="out" name="workspacesJson"/>
    </method>
    <method name="SwitchWorkspace">
      <arg type="i" direction="in" name="index"/>
      <arg type="b" direction="out" name="ok"/>
    </method>
    <method name="MoveWindowToWorkspace">
      <arg type="s" direction="in" name="selector"/>
      <arg type="i" direction="in" name="index"/>
      <arg type="b" direction="out" name="ok"/>
    </method>
    <method name="SetClipboard">
      <arg type="s" direction="in" name="text"/>
      <arg type="b" direction="out" name="ok"/>
    </method>
    <method name="ScreenshotScreen">
      <arg type="s" direction="in" name="filename"/>
      <arg type="b" direction="in" name="includeCursor"/>
      <arg type="b" direction="out" name="ok"/>
      <arg type="s" direction="out" name="output"/>
    </method>
    <method name="ScreenshotWindow">
      <arg type="s" direction="in" name="selector"/>
      <arg type="s" direction="in" name="filename"/>
      <arg type="b" direction="in" name="includeFrame"/>
      <arg type="b" direction="in" name="includeCursor"/>
      <arg type="b" direction="out" name="ok"/>
      <arg type="s" direction="out" name="output"/>
    </method>
    <method name="ScreenshotArea">
      <arg type="i" direction="in" name="x"/>
      <arg type="i" direction="in" name="y"/>
      <arg type="i" direction="in" name="width"/>
      <arg type="i" direction="in" name="height"/>
      <arg type="s" direction="in" name="filename"/>
      <arg type="b" direction="in" name="includeCursor"/>
      <arg type="b" direction="out" name="ok"/>
      <arg type="s" direction="out" name="output"/>
    </method>
    <signal name="WindowFocused">
      <arg type="u" name="id"/>
      <arg type="i" name="pid"/>
      <arg type="s" name="wmClass"/>
      <arg type="s" name="title"/>
      <arg type="i" name="workspace"/>
    </signal>
    <signal name="WindowChanged">
      <arg type="s" name="kind"/>
      <arg type="u" name="id"/>
      <arg type="i" name="pid"/>
      <arg type="s" name="wmClass"/>
      <arg type="s" name="title"/>
    </signal>
    <signal name="WorkspaceChanged">
      <arg type="i" name="activeIndex"/>
      <arg type="i" name="count"/>
    </signal>
  </interface>
</node>
`;

const SKIP_WINDOW_TYPES = new Set([
    Meta.WindowType.DESKTOP,
    Meta.WindowType.DOCK,
    Meta.WindowType.MENU,
    Meta.WindowType.SPLASHSCREEN,
    Meta.WindowType.DROPDOWN_MENU,
    Meta.WindowType.POPUP_MENU,
    Meta.WindowType.TOOLTIP,
    Meta.WindowType.NOTIFICATION,
    Meta.WindowType.COMBO,
    Meta.WindowType.DND,
]);

function isWindowMaximized(win) {
    if (!win)
        return false;
    if (typeof win.get_maximized === 'function')
        return win.get_maximized() !== 0;
    return Boolean(win.maximizedHorizontally || win.maximizedVertically);
}

function unmaximizeWindow(win) {
    if (!isWindowMaximized(win))
        return;
    if (typeof win.get_maximized === 'function')
        win.unmaximize(win.get_maximized());
    else
        win.unmaximize();
}

function maximizeWindow(win) {
    if (win.maximize.length === 0)
        win.maximize();
    else
        win.maximize(Meta.MaximizeFlags.BOTH);
}

function serializeWindow(win) {
    const rect = win.get_frame_rect();
    const ws = win.get_workspace();
    return {
        id: Number(win.get_id() >>> 0),
        pid: Number(win.get_pid() || 0),
        wmClass: win.get_wm_class() || '',
        title: win.get_title() || '',
        appId: win.get_gtk_application_id() || '',
        focused: Boolean(win.has_focus()),
        minimized: Boolean(win.minimized),
        maximized: isWindowMaximized(win),
        fullscreen: Boolean(win.is_fullscreen()),
        workspace: ws ? ws.index() : -1,
        monitor: Number(win.get_monitor()),
        bounds: {
            x: rect.x,
            y: rect.y,
            width: rect.width,
            height: rect.height,
        },
    };
}

class UltronCompositorService {
    constructor(shellVersion) {
        this._shellVersion = String(shellVersion || '50');
        this._dbusImpl = Gio.DBusExportedObject.wrapJSObject(COMPOSITOR_IFACE, this);
        this._dbusImpl.export(Gio.DBus.session, OBJ_PATH);
        this._nameId = Gio.DBus.session.own_name(
            BUS_NAME,
            Gio.BusNameOwnerFlags.REPLACE,
            null,
            null
        );
        this._signalHandles = [];
        this._connectSignals();
    }

    _connectSignals() {
        const display = global.display;
        const wsMgr = global.workspace_manager;

        this._signalHandles.push([
            display,
            display.connect('notify::focus-window', () => {
                const win = display.focus_window;
                if (!win)
                    return;
                const ws = win.get_workspace();
                this._dbusImpl.emit_signal(
                    'WindowFocused',
                    new GLib.Variant('(uissi)', [
                        Number(win.get_id() >>> 0),
                        Number(win.get_pid() || 0),
                        win.get_wm_class() || '',
                        win.get_title() || '',
                        ws ? ws.index() : -1,
                    ])
                );
            }),
        ]);

        this._signalHandles.push([
            display,
            display.connect('window-created', (_disp, win) => {
                if (!win)
                    return;
                this._dbusImpl.emit_signal(
                    'WindowChanged',
                    new GLib.Variant('(suiss)', [
                        'created',
                        Number(win.get_id() >>> 0),
                        Number(win.get_pid() || 0),
                        win.get_wm_class() || '',
                        win.get_title() || '',
                    ])
                );
            }),
        ]);

        this._signalHandles.push([
            wsMgr,
            wsMgr.connect('active-workspace-changed', () => {
                this._dbusImpl.emit_signal(
                    'WorkspaceChanged',
                    new GLib.Variant('(ii)', [
                        wsMgr.get_active_workspace_index(),
                        wsMgr.get_n_workspaces(),
                    ])
                );
            }),
        ]);
    }

    _listWindows() {
        const actors = global.get_window_actors();
        const out = [];
        for (const actor of actors) {
            const win = actor.meta_window;
            if (!win || win.is_override_redirect())
                continue;
            if (SKIP_WINDOW_TYPES.has(win.get_window_type()))
                continue;
            out.push(win);
        }
        return out;
    }

    _resolveWindow(selector) {
        const windows = this._listWindows();
        const raw = String(selector || '').trim();
        if (!raw)
            return global.display.focus_window || windows[0] || null;

        if (/^\d+$/.test(raw)) {
            const num = Number(raw);
            const byId = windows.find(w => Number(w.get_id() >>> 0) === num);
            if (byId)
                return byId;
            const byPid = windows.find(w => Number(w.get_pid()) === num);
            if (byPid)
                return byPid;
        }

        const needle = raw.toLowerCase();
        return (
            windows.find(w => (w.get_wm_class() || '').toLowerCase() === needle) ||
            windows.find(w => (w.get_title() || '').toLowerCase() === needle) ||
            windows.find(w => (w.get_wm_class() || '').toLowerCase().includes(needle)) ||
            windows.find(w => (w.get_title() || '').toLowerCase().includes(needle)) ||
            windows.find(w => (w.get_gtk_application_id() || '').toLowerCase().includes(needle)) ||
            null
        );
    }

    Ping() {
        return [true, this._shellVersion];
    }

    GetWindows() {
        return JSON.stringify(this._listWindows().map(serializeWindow));
    }

    GetFocusedWindow() {
        const win = global.display.focus_window;
        return JSON.stringify(win ? serializeWindow(win) : null);
    }

    FocusWindow(selector) {
        const win = this._resolveWindow(selector);
        if (!win)
            return false;
        const ts = global.get_current_time();
        const ws = win.get_workspace();
        if (ws && ws !== global.workspace_manager.get_active_workspace())
            ws.activate(ts);
        if (win.minimized)
            win.unminimize();
        Main.activateWindow(win, ts);
        return true;
    }

    MoveResizeWindow(selector, x, y, width, height) {
        const win = this._resolveWindow(selector);
        if (!win)
            return false;
        unmaximizeWindow(win);
        if (win.is_fullscreen())
            win.unmake_fullscreen();
        win.move_resize_frame(true, Math.round(x), Math.round(y), Math.max(80, Math.round(width)), Math.max(80, Math.round(height)));
        return true;
    }

    TileWindow(selector, mode) {
        const win = this._resolveWindow(selector);
        if (!win)
            return false;
        const norm = String(mode || 'left').trim().toLowerCase().replace('_', '-');
        if (norm === 'maximize') {
            maximizeWindow(win);
            return true;
        }

        unmaximizeWindow(win);
        if (win.is_fullscreen())
            win.unmake_fullscreen();

        const workArea = win.get_work_area_current_monitor();
        const halfW = Math.floor(workArea.width / 2);
        const halfH = Math.floor(workArea.height / 2);
        let x = workArea.x;
        let y = workArea.y;
        let w = halfW;
        let h = workArea.height;

        if (norm === 'right') {
            x = workArea.x + halfW;
            w = workArea.width - halfW;
        } else if (norm === 'top') {
            w = workArea.width;
            h = halfH;
        } else if (norm === 'bottom') {
            y = workArea.y + halfH;
            w = workArea.width;
            h = workArea.height - halfH;
        } else if (norm === 'top-left') {
            h = halfH;
        } else if (norm === 'top-right') {
            x = workArea.x + halfW;
            w = workArea.width - halfW;
            h = halfH;
        } else if (norm === 'bottom-left') {
            y = workArea.y + halfH;
            h = workArea.height - halfH;
        } else if (norm === 'bottom-right') {
            x = workArea.x + halfW;
            y = workArea.y + halfH;
            w = workArea.width - halfW;
            h = workArea.height - halfH;
        } else if (norm === 'center') {
            w = Math.floor(workArea.width * 0.72);
            h = Math.floor(workArea.height * 0.78);
            x = workArea.x + Math.floor((workArea.width - w) / 2);
            y = workArea.y + Math.floor((workArea.height - h) / 2);
        }

        win.move_resize_frame(true, x, y, w, h);
        return true;
    }

    ManageWindow(selector, action) {
        const win = this._resolveWindow(selector);
        if (!win)
            return false;
        const act = String(action || '').trim().toLowerCase();
        const ts = global.get_current_time();
        if (act === 'minimize') {
            win.minimize();
            return true;
        }
        if (act === 'maximize') {
            maximizeWindow(win);
            return true;
        }
        if (act === 'unmaximize' || act === 'restore') {
            if (win.minimized)
                win.unminimize();
            unmaximizeWindow(win);
            if (win.is_fullscreen())
                win.unmake_fullscreen();
            Main.activateWindow(win, ts);
            return true;
        }
        if (act === 'fullscreen') {
            win.make_fullscreen();
            return true;
        }
        if (act === 'unfullscreen') {
            win.unmake_fullscreen();
            return true;
        }
        if (act === 'above') {
            win.make_above();
            return true;
        }
        if (act === 'unabove') {
            win.unmake_above();
            return true;
        }
        if (act === 'close' || act === 'close_safe') {
            win.delete(ts);
            return true;
        }
        return false;
    }

    GetWorkspaces() {
        const wsMgr = global.workspace_manager;
        const count = wsMgr.get_n_workspaces();
        const activeIndex = wsMgr.get_active_workspace_index();
        const workspaces = [];
        for (let i = 0; i < count; i++) {
            const ws = wsMgr.get_workspace_by_index(i);
            workspaces.push({
                index: i,
                name: Meta.prefs_get_workspace_name(i) || `Workspace ${i + 1}`,
                active: i === activeIndex,
                windows: ws ? ws.list_windows().filter(w => !w.skip_taskbar).length : 0,
            });
        }
        return JSON.stringify({activeIndex, count, workspaces});
    }

    SwitchWorkspace(index) {
        const wsMgr = global.workspace_manager;
        if (index < 0 || index >= wsMgr.get_n_workspaces())
            return false;
        const ws = wsMgr.get_workspace_by_index(index);
        if (!ws)
            return false;
        ws.activate(global.get_current_time());
        return true;
    }

    MoveWindowToWorkspace(selector, index) {
        const win = this._resolveWindow(selector);
        const wsMgr = global.workspace_manager;
        if (!win || index < 0 || index >= wsMgr.get_n_workspaces())
            return false;
        win.change_workspace_by_index(index, false);
        return true;
    }

    SetClipboard(text) {
        St.Clipboard.get_default().set_text(St.ClipboardType.CLIPBOARD, String(text ?? ''));
        return true;
    }

    _openStream(filename) {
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
    }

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
    }

    async ScreenshotScreenAsync(params, invocation) {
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
    }

    destroy() {
        for (const [obj, id] of this._signalHandles) {
            try {
                obj.disconnect(id);
            } catch {
                // ignore
            }
        }
        this._signalHandles = [];
        try {
            this._dbusImpl?.unexport();
        } catch {
            // ignore
        }
        this._dbusImpl = null;
        if (this._nameId) {
            try {
                Gio.DBus.session.unown_name(this._nameId);
            } catch {
                // ignore
            }
            this._nameId = 0;
        }
    }
}

export default class UltronCompositorExtension extends Extension {
    enable() {
        this._service = new UltronCompositorService(this.metadata['shell-version']?.join(',') || '50');
    }

    disable() {
        this._service?.destroy();
        this._service = null;
    }
}

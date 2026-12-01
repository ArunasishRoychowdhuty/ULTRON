# ULTRON 2D Desktop App Control

## Purpose

This phase prioritizes reliable control of ordinary 2D Windows application interfaces. The existing C++20 Windows agent, UI Automation (UIA), window inventory, screen capture, input lock and kill-switch are reused. This is not the 3D/game vision phase.

## Current architecture

1. **Window discovery:** `windows_list` returns visible top-level windows with HWND, PID, process path, title, bounds and minimized state.
2. **Target resolution:** `desktop_app_control` accepts either an exact `targetHwnd` or a registered application profile. If multiple windows match, it refuses to guess; use `titleContains` or the exact HWND.
3. **Semantic inspection:** `inspect` / `uia_tree` return a bounded UI Automation control tree. `read_text` reads a selected UIA text/value control; password controls remain unreadable.
4. **Visual fallback:** `capture` saves a local screenshot. A frame that fails pixel-content verification is returned as a failed capture, never as a successful blank image. `mirage_analyze_desktop` can provide an additional visual description when an app exposes little or no UIA information; if the full-desktop frame is unverified, it retries against the foreground HWND with PrintWindow. Mirage is an observer, not an action authorization.
5. **Action:** `uia_action` prefers UIA Invoke/Toggle/Selection/ExpandCollapse/Value patterns. Keyboard and mouse fallback use the existing native C++20 agent.
6. **Post-action observation:** the controller rechecks window inventory and foreground state. An action is called `verified` only when a requested text/value postcondition was actually read back; a sampled window after a click is not treated as proof that the intended app state changed.

## Registered application profiles

Profiles include Notepad, Notepad++, File Explorer, Edge, Windows Settings, VS Code, Chrome, Firefox, Word, Excel, PowerPoint, Paint, Calculator and VLC.

The registry is a convenience for resolving a process to a window. It is not a hard limit: any other visible application can use the generic controller by supplying its exact `targetHwnd` from `windows_list`.

## Tool: `desktop_app_control`

### Inspect an app

```json
{
  "app": "explorer",
  "titleContains": "ULTRON",
  "action": "inspect",
  "maxDepth": 3,
  "maxNodes": 80
}
```

### Read a UIA control

```json
{
  "targetHwnd": 592676,
  "action": "read_text",
  "element": "Address"
}
```

### Set a UIA value and verify readback

```json
{
  "targetHwnd": 592676,
  "action": "uia_action",
  "element": "Search",
  "uiaAction": "set_text",
  "value": "example",
  "purpose": "Enter a local search term"
}
```

### Use a keyboard or mouse action

```json
{
  "targetHwnd": 592676,
  "action": "key_combo",
  "combo": "CTRL+L",
  "purpose": "Focus the address bar"
}
```

```json
{
  "targetHwnd": 592676,
  "action": "mouse",
  "mouseAction": "click",
  "x": 800,
  "y": 240,
  "purpose": "Select the visible target control"
}
```

## Reliability and control rules

- Resolve a single target window before acting; ambiguous process/title matches are rejected.
- When both `app` and `targetHwnd` are supplied, the HWND must also match that app's registered process profile.
- Input actions reuse the single desktop input lock, kill-switch, foreground-window check and native coordinate bounds validation.
- UIA is preferred over pixel coordinates. Pixel actions must remain inside the verified target window.
- Keyboard shortcuts are allowlisted. Navigation/editing shortcuts such as `CTRL+O`, `CTRL+TAB`, `SHIFT+TAB`, `CTRL+HOME/END` and `ALT+LEFT/RIGHT` are available; destructive or submission shortcuts are not.
- Mutating actions require a purpose. The existing Windows bridge continues to block shells, Terminal, Task Manager, Registry Editor and installers for autonomous L2 input.
- Do not claim that a click, type or shortcut changed the intended app state unless a specific postcondition was read back.
- A minimized, hidden, destroyed or no-longer-visible target must be re-resolved before further action.
- The tool uses normal Windows user-session UIA and SendInput. It does not bypass UAC, UIPI, secure desktop, application permissions or anti-cheat boundaries.

## Known limitations

- Some apps expose incomplete UIA trees, especially custom-rendered canvases, games and remote/streaming surfaces. Use a screenshot plus visual observation as a fallback, or an app-specific API where available.
- UIA action success indicates that Windows accepted the semantic operation; only explicit readback can prove a particular value changed.
- Foreground checks intentionally block keyboard/mouse actions when focus is elsewhere. The controller does not silently steal focus before every input.
- An isolated/headless desktop may not support full-screen capture. HWND-based PrintWindow can still work for some windows; test the actual interactive session.
- Universal compatibility cannot be guaranteed for every app. Each important app still needs a real workflow matrix and postcondition tests.

## Validation performed for this phase

- Added request-validation tests for application profiles, target requirements, UIA action allowlist, text limits, keyboard shortcuts and mouse coordinate types.
- Full `npm.cmd test` completed with exit code `0`; the suite includes the new generic app-control route exercised against a live WinForms test window.
- Native C++20 targets `ultron_win_agent` and `ultron_win_test` rebuilt successfully; the native test executable completed with exit code `0`.
- The isolated HostAgent GUI test completed with exit code `0`; the DPI-aware fixture received 10 drag moves and scored 10 after a real bounded drag.
- Live read-only smoke test inspected `ULTRON - File Explorer` at HWND `592676`; generic `desktop_app_control` returned a successful UIA tree with `23` nodes. No live click/type/mouse action was sent during this Explorer smoke test.
- Full-desktop capture now rejects unverified blank/flat frames. Mirage retries foreground HWND PrintWindow when desktop capture content is unverified.

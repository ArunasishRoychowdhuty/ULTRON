#include "input_engine.hpp"
#include "win_manager.hpp"
#include "json_mini.hpp"
#include <windows.h>
#include <vector>
#include <chrono>
#include <sstream>
#include <iomanip>
#include <algorithm>
#include <utility>
#include <mutex>
#include <atomic>
#include <cstdlib>

namespace ultron {

namespace {

std::mutex g_activeMutex;
std::vector<INPUT> g_activeReleases;
std::once_flag g_handlersOnce;
std::atomic<bool> g_stdioPipeWatchdog{false};

BOOL WINAPI console_ctrl_handler(DWORD ctrlType) {
  switch (ctrlType) {
    case CTRL_C_EVENT:
    case CTRL_BREAK_EVENT:
    case CTRL_CLOSE_EVENT:
    case CTRL_SHUTDOWN_EVENT:
      release_all_active_inputs(false);
      return FALSE;
    default:
      return FALSE;
  }
}

void atexit_release_inputs() {
  release_all_active_inputs(false);
}

WORD map_key_name(std::string token) {
  std::transform(token.begin(), token.end(), token.begin(), [](unsigned char c) { return static_cast<char>(std::toupper(c)); });
  if (token == "CTRL" || token == "CONTROL") return VK_CONTROL;
  if (token == "LCTRL") return VK_LCONTROL;
  if (token == "RCTRL") return VK_RCONTROL;
  if (token == "ALT" || token == "MENU") return VK_MENU;
  if (token == "LALT") return VK_LMENU;
  if (token == "RALT") return VK_RMENU;
  if (token == "SHIFT") return VK_SHIFT;
  if (token == "LSHIFT") return VK_LSHIFT;
  if (token == "RSHIFT") return VK_RSHIFT;
  if (token == "WIN" || token == "LWIN") return VK_LWIN;
  if (token == "RWIN") return VK_RWIN;
  if (token == "ENTER" || token == "RETURN") return VK_RETURN;
  if (token == "TAB") return VK_TAB;
  if (token == "ESC" || token == "ESCAPE") return VK_ESCAPE;
  if (token == "SPACE") return VK_SPACE;
  if (token == "BACKSPACE") return VK_BACK;
  if (token == "DELETE" || token == "DEL") return VK_DELETE;
  if (token == "INSERT" || token == "INS") return VK_INSERT;
  if (token == "HOME") return VK_HOME;
  if (token == "END") return VK_END;
  if (token == "PAGEUP" || token == "PGUP") return VK_PRIOR;
  if (token == "PAGEDOWN" || token == "PGDN") return VK_NEXT;
  if (token == "UP") return VK_UP;
  if (token == "DOWN") return VK_DOWN;
  if (token == "LEFT") return VK_LEFT;
  if (token == "RIGHT") return VK_RIGHT;
  if (token == "PRINTSCREEN") return VK_SNAPSHOT;
  if (token == "PAUSE") return VK_PAUSE;
  if (token == "CAPS" || token == "CAPSLOCK") return VK_CAPITAL;
  if (token == "NUMLOCK") return VK_NUMLOCK;
  if (token == "SCROLL") return VK_SCROLL;
  // Volume/media VKs (also handled in send_volume_key)
  if (token == "VOLUMEMUTE" || token == "MUTE") return VK_VOLUME_MUTE;
  if (token == "VOLUMEDOWN") return VK_VOLUME_DOWN;
  if (token == "VOLUMEUP") return VK_VOLUME_UP;
  if (token == "MEDIANEXT") return VK_MEDIA_NEXT_TRACK;
  if (token == "MEDIAPREV") return VK_MEDIA_PREV_TRACK;
  if (token == "MEDIASTOP") return VK_MEDIA_STOP;
  if (token == "MEDIAPLAY" || token == "PLAYPAUSE") return VK_MEDIA_PLAY_PAUSE;
  if (token.size() == 1 && ((token[0] >= 'A' && token[0] <= 'Z') || (token[0] >= '0' && token[0] <= '9'))) {
    return static_cast<WORD>(token[0]);
  }
  if (token.size() >= 2 && token[0] == 'F') {
    int f = std::atoi(token.c_str() + 1);
    if (f >= 1 && f <= 24) return static_cast<WORD>(VK_F1 + (f - 1));
  }
  return 0;
}

bool is_extended_vk(WORD vk) {
  return vk == VK_UP || vk == VK_DOWN || vk == VK_LEFT || vk == VK_RIGHT ||
         vk == VK_HOME || vk == VK_END || vk == VK_PRIOR || vk == VK_NEXT ||
         vk == VK_INSERT || vk == VK_DELETE || vk == VK_RCONTROL || vk == VK_RMENU;
}

INPUT make_keyboard_input(WORD vk, bool useScancode, bool keyUp) {
  INPUT ev{};
  ev.type = INPUT_KEYBOARD;
  ev.ki.wVk = vk;
  if (useScancode) {
    UINT sc = MapVirtualKeyW(vk, MAPVK_VK_TO_VSC);
    if (sc > 0) {
      ev.ki.wVk = 0;
      ev.ki.wScan = static_cast<WORD>(sc);
      ev.ki.dwFlags = KEYEVENTF_SCANCODE | (is_extended_vk(vk) ? KEYEVENTF_EXTENDEDKEY : 0);
    }
  }
  if (keyUp) ev.ki.dwFlags |= KEYEVENTF_KEYUP;
  return ev;
}

std::pair<LONG, LONG> to_abs_virtual(int x, int y) {
  int sw = std::max(1, GetSystemMetrics(SM_CXVIRTUALSCREEN));
  int sh = std::max(1, GetSystemMetrics(SM_CYVIRTUALSCREEN));
  int vx = GetSystemMetrics(SM_XVIRTUALSCREEN);
  int vy = GetSystemMetrics(SM_YVIRTUALSCREEN);
  LONG absX = static_cast<LONG>(((x - vx) * 65535.0) / std::max(1, sw - 1));
  LONG absY = static_cast<LONG>(((y - vy) * 65535.0) / std::max(1, sh - 1));
  return {absX, absY};
}

// RAII scope ensuring any held DOWN input registered during an operation is released on exit/abort.
struct ActiveInputScope {
  std::vector<INPUT> pendingUps;

  void track_up(const INPUT& upEv) {
    std::lock_guard<std::mutex> lock(g_activeMutex);
    g_activeReleases.push_back(upEv);
    pendingUps.push_back(upEv);
  }

  unsigned int release_now(bool* allOk = nullptr) {
    std::vector<INPUT> local;
    {
      std::lock_guard<std::mutex> lock(g_activeMutex);
      local = g_activeReleases;
      g_activeReleases.clear();
    }
    if (local.empty()) {
      local = pendingUps;
    }
    pendingUps.clear();
    if (local.empty()) {
      if (allOk) *allOk = true;
      return 0;
    }
    std::reverse(local.begin(), local.end());
    UINT sent = SendInput(static_cast<UINT>(local.size()), local.data(), sizeof(INPUT));
    if (allOk) *allOk = (sent == local.size());
    return sent;
  }

  ~ActiveInputScope() {
    if (!pendingUps.empty()) {
      release_now();
    }
  }
};

bool check_live_dispatch_gate(
    bool dryRun,
    unsigned long long expectedHwnd,
    InputDispatchResult& res,
    const std::vector<POINT>* mousePoints = nullptr) {
  if (dryRun) return true;
  install_input_failsafe_handlers();
  if (is_kill_switch_active()) {
    res.error = "Blocked by ULTRON emergency kill-switch.";
    return false;
  }
  if (expectedHwnd != 0) {
    if (mousePoints && !mousePoints->empty()) {
      for (const POINT& pt : *mousePoints) {
        if (!validate_mouse_target_bounds(expectedHwnd, pt.x, pt.y, res.error)) {
          return false;
        }
      }
    } else if (!validate_target_window(expectedHwnd, res.error)) {
      return false;
    }
  }
  return true;
}

}  // namespace

void set_stdio_pipe_watchdog(bool enabled) {
  g_stdioPipeWatchdog.store(enabled, std::memory_order_relaxed);
}

void install_input_failsafe_handlers() {
  std::call_once(g_handlersOnce, []() {
    SetConsoleCtrlHandler(console_ctrl_handler, TRUE);
    std::atexit(atexit_release_inputs);
  });
}

bool validate_target_window(unsigned long long expectedHwnd, std::string& error) {
  if (expectedHwnd == 0) return true;
  HWND hw = reinterpret_cast<HWND>(expectedHwnd);
  if (!IsWindow(hw)) {
    error = "Target window is closed or invalid HWND.";
    return false;
  }
  if (!IsWindowVisible(hw)) {
    error = "Target window is hidden; refusing input.";
    return false;
  }
  if (is_window_cloaked(hw)) {
    error = "Target window is cloaked (hidden background window); refusing input.";
    return false;
  }
  if (IsIconic(hw)) {
    error = "Target window is minimized (iconic); refusing input.";
    return false;
  }
  if (GetForegroundWindow() != hw) {
    error = "Foreground window changed; expectedHwnd is not active.";
    return false;
  }
  return true;
}

bool validate_mouse_target_bounds(unsigned long long expectedHwnd, int x, int y, std::string& error) {
  if (!validate_target_window(expectedHwnd, error)) return false;
  if (expectedHwnd == 0) return true;
  RECT rc{};
  if (!GetWindowRect(reinterpret_cast<HWND>(expectedHwnd), &rc)) {
    error = "Could not query target window bounds.";
    return false;
  }
  if (x < rc.left || x >= rc.right || y < rc.top || y >= rc.bottom) {
    error = "Mouse coordinates fall outside target window bounds.";
    return false;
  }
  return true;
}

bool wait_chunked_with_deadman(int totalMs, int chunkMs, unsigned long long expectedHwnd, std::string& abortReason) {
  const int safeTotal = std::max(0, std::min(totalMs, 4000));
  const int safeChunk = std::max(5, std::min(chunkMs, 50));
  const auto start = std::chrono::steady_clock::now();

  auto check_alive = [&]() -> bool {
    if (is_kill_switch_active()) {
      abortReason = "Aborted mid-hold: ULTRON emergency kill-switch active.";
      return false;
    }
    if (g_stdioPipeWatchdog.load(std::memory_order_relaxed)) {
      HANDLE hIn = GetStdHandle(STD_INPUT_HANDLE);
      if (hIn && hIn != INVALID_HANDLE_VALUE && GetFileType(hIn) == FILE_TYPE_PIPE) {
        DWORD avail = 0;
        if (!PeekNamedPipe(hIn, nullptr, 0, nullptr, &avail, nullptr) && GetLastError() == ERROR_BROKEN_PIPE) {
          abortReason = "Aborted mid-hold: parent stdio pipe disconnected; released held input.";
          return false;
        }
      }
    }
    std::string winErr;
    if (expectedHwnd != 0 && !validate_target_window(expectedHwnd, winErr)) {
      abortReason = "Aborted mid-hold: " + winErr;
      return false;
    }
    return true;
  };

  if (!check_alive()) return false;
  while (true) {
    const auto elapsed = std::chrono::duration_cast<std::chrono::milliseconds>(std::chrono::steady_clock::now() - start).count();
    const int remain = safeTotal - static_cast<int>(elapsed);
    if (remain <= 0) break;
    Sleep(static_cast<DWORD>(std::min(safeChunk, remain)));
    if (!check_alive()) return false;
  }
  return true;
}

InputDispatchResult release_all_active_inputs(bool sweepStuckGameKeys, const std::string& explicitTarget) {
  InputDispatchResult res;
  auto t0 = std::chrono::steady_clock::now();

  std::vector<INPUT> releases;
  {
    std::lock_guard<std::mutex> lock(g_activeMutex);
    releases = std::move(g_activeReleases);
    g_activeReleases.clear();
  }
  std::reverse(releases.begin(), releases.end());

  if (!explicitTarget.empty()) {
    std::string upper = explicitTarget;
    std::transform(upper.begin(), upper.end(), upper.begin(), [](unsigned char c) { return static_cast<char>(std::toupper(c)); });
    if (upper == "MOUSE_LEFT" || upper == "LEFT_MOUSE") {
      INPUT leftUp{};
      leftUp.type = INPUT_MOUSE;
      leftUp.mi.dwFlags = MOUSEEVENTF_LEFTUP;
      releases.push_back(leftUp);
    } else {
      std::stringstream ss(upper);
      std::string tok;
      while (std::getline(ss, tok, '+')) {
        while (!tok.empty() && tok.front() == ' ') tok.erase(tok.begin());
        while (!tok.empty() && tok.back() == ' ') tok.pop_back();
        WORD vk = map_key_name(tok);
        if (vk != 0) {
          releases.push_back(make_keyboard_input(vk, true, true));
        }
      }
    }
  }

  if (sweepStuckGameKeys) {
    static constexpr WORD kSafeGameVks[] = {
      VK_LEFT, VK_RIGHT, VK_UP, VK_DOWN,
      'W', 'A', 'S', 'D', VK_SPACE,
      VK_TAB, VK_ESCAPE, VK_HOME, VK_END, VK_PRIOR, VK_NEXT, VK_F5,
      VK_CONTROL, VK_MENU, VK_SHIFT
    };
    for (WORD vk : kSafeGameVks) {
      if ((GetAsyncKeyState(vk) & 0x8000) != 0) {
        releases.push_back(make_keyboard_input(vk, true, true));
      }
    }
    if ((GetAsyncKeyState(VK_LBUTTON) & 0x8000) != 0) {
      INPUT leftUp{};
      leftUp.type = INPUT_MOUSE;
      leftUp.mi.dwFlags = MOUSEEVENTF_LEFTUP;
      releases.push_back(leftUp);
    }
  }

  UINT sent = 0;
  if (!releases.empty()) {
    sent = SendInput(static_cast<UINT>(releases.size()), releases.data(), sizeof(INPUT));
  }
  res.ok = true;
  res.released = !releases.empty();
  res.eventsSent = sent;
  auto t1 = std::chrono::steady_clock::now();
  res.dispatchLatencyMs = std::chrono::duration<double, std::milli>(t1 - t0).count();
  return res;
}

InputDispatchResult send_unicode_text(const std::string& utf8Text, bool dryRun, unsigned long long expectedHwnd) {
  InputDispatchResult res;
  res.dryRun = dryRun;
  if (!check_live_dispatch_gate(dryRun, expectedHwnd, res)) return res;

  std::wstring w = utf8_to_wide(utf8Text);
  if (w.empty()) {
    res.error = "Empty text payload.";
    return res;
  }
  std::vector<INPUT> inputs;
  inputs.reserve(w.size() * 2);
  for (wchar_t ch : w) {
    INPUT down{};
    down.type = INPUT_KEYBOARD;
    down.ki.wScan = ch;
    down.ki.dwFlags = KEYEVENTF_UNICODE;
    INPUT up = down;
    up.ki.dwFlags = KEYEVENTF_UNICODE | KEYEVENTF_KEYUP;
    inputs.push_back(down);
    inputs.push_back(up);
  }
  auto t0 = std::chrono::steady_clock::now();
  UINT sent = 0;
  if (dryRun) {
    sent = SendInput(0, inputs.data(), sizeof(INPUT));
    res.ok = true;
    res.eventsSent = static_cast<unsigned int>(inputs.size());
  } else {
    sent = SendInput(static_cast<UINT>(inputs.size()), inputs.data(), sizeof(INPUT));
    res.ok = (sent == inputs.size());
    res.eventsSent = sent;
    if (!res.ok) res.error = "SendInput failed (UIPI or desktop focus block).";
  }
  auto t1 = std::chrono::steady_clock::now();
  res.dispatchLatencyMs = std::chrono::duration<double, std::milli>(t1 - t0).count();
  return res;
}

InputDispatchResult send_virtual_key_combo(const std::string& combo, bool dryRun, int durationMs, unsigned long long expectedHwnd) {
  InputDispatchResult res;
  res.dryRun = dryRun;
  if (!check_live_dispatch_gate(dryRun, expectedHwnd, res)) return res;

  std::vector<WORD> keys;
  std::stringstream ss(combo);
  std::string item;
  while (std::getline(ss, item, '+')) {
    while (!item.empty() && item.front() == ' ') item.erase(item.begin());
    while (!item.empty() && item.back() == ' ') item.pop_back();
    WORD vk = map_key_name(item);
    if (vk == 0) {
      res.error = "Unknown key token: " + item;
      return res;
    }
    keys.push_back(vk);
  }
  if (keys.empty()) {
    res.error = "No keys specified.";
    return res;
  }

  const int holdMs = durationMs > 0 ? std::max(20, std::min(durationMs, 4000)) : 0;
  const bool useScancode = holdMs > 0;
  std::vector<INPUT> downs;
  std::vector<INPUT> ups;
  downs.reserve(keys.size());
  ups.reserve(keys.size());
  for (WORD vk : keys) {
    downs.push_back(make_keyboard_input(vk, useScancode, false));
  }
  for (auto it = keys.rbegin(); it != keys.rend(); ++it) {
    ups.push_back(make_keyboard_input(*it, useScancode, true));
  }

  auto t0 = std::chrono::steady_clock::now();
  if (dryRun) {
    std::vector<INPUT> all = downs;
    all.insert(all.end(), ups.begin(), ups.end());
    SendInput(0, all.data(), sizeof(INPUT));
    res.ok = true;
    res.eventsSent = static_cast<unsigned int>(all.size());
  } else if (holdMs > 0) {
    ActiveInputScope scope;
    UINT sentDown = 0;
    for (size_t i = 0; i < downs.size(); ++i) {
      UINT s = SendInput(1, &downs[i], sizeof(INPUT));
      sentDown += s;
      if (s == 1) {
        scope.track_up(make_keyboard_input(keys[i], true, true));
      }
    }
    // Wait with chunked deadman polling; release immediately if window loses focus/minimizes or kill-switch flips.
    std::string abortReason;
    bool completedWait = (sentDown == downs.size()) && wait_chunked_with_deadman(holdMs, 20, expectedHwnd, abortReason);
    bool releaseOk = false;
    UINT sentUp = scope.release_now(&releaseOk);
    res.released = (sentUp > 0);
    res.eventsSent = sentDown + sentUp;
    if (sentDown != downs.size()) {
      res.ok = false;
      res.error = "SendInput failed while pressing hardware key hold.";
    } else if (!completedWait) {
      res.ok = false;
      res.aborted = true;
      res.error = abortReason;
    } else if (!releaseOk) {
      res.ok = false;
      res.error = "SendInput failed while releasing held keys.";
    } else {
      res.ok = true;
    }
  } else {
    std::vector<INPUT> all = downs;
    all.insert(all.end(), ups.begin(), ups.end());
    UINT sent = SendInput(static_cast<UINT>(all.size()), all.data(), sizeof(INPUT));
    res.ok = (sent == all.size());
    res.eventsSent = sent;
    if (!res.ok) res.error = "SendInput failed for key combo.";
  }
  auto t1 = std::chrono::steady_clock::now();
  res.dispatchLatencyMs = std::chrono::duration<double, std::milli>(t1 - t0).count();
  return res;
}

InputDispatchResult send_mouse_action(int x, int y, const std::string& action, bool dryRun, unsigned long long expectedHwnd) {
  InputDispatchResult res;
  res.dryRun = dryRun;
  const std::vector<POINT> pts = {POINT{x, y}};
  if (!check_live_dispatch_gate(dryRun, expectedHwnd, res, &pts)) return res;

  auto [absX, absY] = to_abs_virtual(x, y);

  std::vector<INPUT> inputs;
  INPUT move{};
  move.type = INPUT_MOUSE;
  move.mi.dx = absX;
  move.mi.dy = absY;
  move.mi.dwFlags = MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK;
  inputs.push_back(move);

  auto add_click = [&](DWORD downFlag, DWORD upFlag) {
    INPUT d{};
    d.type = INPUT_MOUSE;
    d.mi.dx = absX;
    d.mi.dy = absY;
    d.mi.dwFlags = downFlag | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK;
    INPUT u = d;
    u.mi.dwFlags = upFlag | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK;
    inputs.push_back(d);
    inputs.push_back(u);
  };

  if (action == "click" || action == "left_click") {
    add_click(MOUSEEVENTF_LEFTDOWN, MOUSEEVENTF_LEFTUP);
  } else if (action == "double_click") {
    add_click(MOUSEEVENTF_LEFTDOWN, MOUSEEVENTF_LEFTUP);
    add_click(MOUSEEVENTF_LEFTDOWN, MOUSEEVENTF_LEFTUP);
  } else if (action == "right_click") {
    add_click(MOUSEEVENTF_RIGHTDOWN, MOUSEEVENTF_RIGHTUP);
  } else if (action == "middle_click") {
    add_click(MOUSEEVENTF_MIDDLEDOWN, MOUSEEVENTF_MIDDLEUP);
  } else if (action == "scroll_up" || action == "scroll_down") {
    INPUT wheel{};
    wheel.type = INPUT_MOUSE;
    wheel.mi.dx = absX;
    wheel.mi.dy = absY;
    wheel.mi.dwFlags = MOUSEEVENTF_WHEEL | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK;
    wheel.mi.mouseData = static_cast<DWORD>(action == "scroll_up" ? WHEEL_DELTA * 2 : -WHEEL_DELTA * 2);
    inputs.push_back(wheel);
  } else if (action != "move") {
    res.error = "Unsupported mouse action: " + action;
    return res;
  }

  auto t0 = std::chrono::steady_clock::now();
  if (dryRun) {
    SendInput(0, inputs.data(), sizeof(INPUT));
    res.ok = true;
    res.eventsSent = static_cast<unsigned int>(inputs.size());
  } else {
    UINT sent = SendInput(static_cast<UINT>(inputs.size()), inputs.data(), sizeof(INPUT));
    res.ok = (sent == inputs.size());
    res.eventsSent = sent;
    if (!res.ok) res.error = "SendInput failed for mouse action.";
  }
  auto t1 = std::chrono::steady_clock::now();
  res.dispatchLatencyMs = std::chrono::duration<double, std::milli>(t1 - t0).count();
  return res;
}

InputDispatchResult send_mouse_drag(int x1, int y1, int x2, int y2, int steps, bool dryRun, unsigned long long expectedHwnd) {
  InputDispatchResult res;
  res.dryRun = dryRun;
  const std::vector<POINT> pts = {POINT{x1, y1}, POINT{x2, y2}};
  if (!check_live_dispatch_gate(dryRun, expectedHwnd, res, &pts)) return res;

  const int safeSteps = std::max(2, std::min(steps, 20));
  const DWORD flags = MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK;
  auto make_ev = [&](int px, int py, DWORD extraFlags) {
    auto [ax, ay] = to_abs_virtual(px, py);
    INPUT ev{};
    ev.type = INPUT_MOUSE;
    ev.mi.dx = ax;
    ev.mi.dy = ay;
    ev.mi.dwFlags = flags | extraFlags;
    return ev;
  };

  auto t0 = std::chrono::steady_clock::now();
  if (dryRun) {
    std::vector<INPUT> inputs;
    inputs.reserve(static_cast<size_t>(safeSteps) + 3);
    inputs.push_back(make_ev(x1, y1, 0));
    inputs.push_back(make_ev(x1, y1, MOUSEEVENTF_LEFTDOWN));
    for (int i = 1; i <= safeSteps; ++i) {
      int cx = x1 + ((x2 - x1) * i) / safeSteps;
      int cy = y1 + ((y2 - y1) * i) / safeSteps;
      inputs.push_back(make_ev(cx, cy, 0));
    }
    inputs.push_back(make_ev(x2, y2, MOUSEEVENTF_LEFTUP));
    SendInput(0, inputs.data(), sizeof(INPUT));
    res.ok = true;
    res.eventsSent = static_cast<unsigned int>(inputs.size());
  } else {
    ActiveInputScope scope;
    INPUT move0 = make_ev(x1, y1, 0);
    INPUT down0 = make_ev(x1, y1, MOUSEEVENTF_LEFTDOWN);
    INPUT safeUp{};
    safeUp.type = INPUT_MOUSE;
    safeUp.mi.dwFlags = MOUSEEVENTF_LEFTUP;

    UINT sent = SendInput(1, &move0, sizeof(INPUT));
    UINT sDown = SendInput(1, &down0, sizeof(INPUT));
    sent += sDown;
    if (sDown == 1) {
      scope.track_up(safeUp);
    }

    std::string abortReason;
    bool aborted = false;
    bool stepFailed = (sent != 2);
    for (int i = 1; i <= safeSteps && !stepFailed; ++i) {
      if (!wait_chunked_with_deadman(8, 8, expectedHwnd, abortReason)) {
        aborted = true;
        break;
      }
      int cx = x1 + ((x2 - x1) * i) / safeSteps;
      int cy = y1 + ((y2 - y1) * i) / safeSteps;
      if (expectedHwnd != 0 && !validate_mouse_target_bounds(expectedHwnd, cx, cy, abortReason)) {
        abortReason = "Aborted mid-drag: " + abortReason;
        aborted = true;
        break;
      }
      INPUT stepMv = make_ev(cx, cy, 0);
      UINT s = SendInput(1, &stepMv, sizeof(INPUT));
      sent += s;
      if (s != 1) stepFailed = true;
    }

    bool releaseOk = false;
    UINT sUp = scope.release_now(&releaseOk);
    sent += sUp;
    res.released = (sUp > 0);
    res.aborted = aborted;
    res.eventsSent = sent;
    if (aborted) {
      res.ok = false;
      res.error = abortReason;
    } else if (stepFailed || !releaseOk) {
      res.ok = false;
      res.error = "SendInput failed for mouse drag.";
    } else {
      res.ok = true;
    }
  }
  auto t1 = std::chrono::steady_clock::now();
  res.dispatchLatencyMs = std::chrono::duration<double, std::milli>(t1 - t0).count();
  return res;
}

InputDispatchResult send_mouse_hold(int x, int y, int durationMs, bool dryRun, unsigned long long expectedHwnd) {
  InputDispatchResult res;
  res.dryRun = dryRun;
  const std::vector<POINT> pts = {POINT{x, y}};
  if (!check_live_dispatch_gate(dryRun, expectedHwnd, res, &pts)) return res;

  const int holdMs = std::max(50, std::min(durationMs, 4000));
  auto [absX, absY] = to_abs_virtual(x, y);
  const DWORD flags = MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK;

  INPUT move{};
  move.type = INPUT_MOUSE;
  move.mi.dx = absX;
  move.mi.dy = absY;
  move.mi.dwFlags = flags;
  INPUT down = move;
  down.mi.dwFlags = flags | MOUSEEVENTF_LEFTDOWN;
  INPUT up = move;
  up.mi.dwFlags = flags | MOUSEEVENTF_LEFTUP;

  auto t0 = std::chrono::steady_clock::now();
  if (dryRun) {
    INPUT seq[3] = {move, down, up};
    SendInput(0, seq, sizeof(INPUT));
    res.ok = true;
    res.eventsSent = 3;
  } else {
    ActiveInputScope scope;
    INPUT safeUp{};
    safeUp.type = INPUT_MOUSE;
    safeUp.mi.dwFlags = MOUSEEVENTF_LEFTUP;

    UINT s1 = SendInput(1, &move, sizeof(INPUT));
    UINT s2 = SendInput(1, &down, sizeof(INPUT));
    if (s2 == 1) {
      scope.track_up(safeUp);
    }
    std::string abortReason;
    bool completedWait = (s1 + s2 == 2) && wait_chunked_with_deadman(holdMs, 20, expectedHwnd, abortReason);
    bool releaseOk = false;
    UINT s3 = scope.release_now(&releaseOk);
    res.released = (s3 > 0);
    res.eventsSent = s1 + s2 + s3;
    if (s1 + s2 != 2) {
      res.ok = false;
      res.error = "SendInput failed while pressing mouse hold.";
    } else if (!completedWait) {
      res.ok = false;
      res.aborted = true;
      res.error = abortReason;
    } else if (!releaseOk) {
      res.ok = false;
      res.error = "SendInput failed while releasing mouse hold.";
    } else {
      res.ok = true;
    }
  }
  auto t1 = std::chrono::steady_clock::now();
  res.dispatchLatencyMs = std::chrono::duration<double, std::milli>(t1 - t0).count();
  return res;
}

InputDispatchResult send_volume_key(const std::string& key, bool dryRun) {
  InputDispatchResult res;
  res.dryRun = dryRun;
  if (!dryRun && is_kill_switch_active()) {
    res.error = "Blocked by ULTRON emergency kill-switch.";
    return res;
  }

  WORD vk = 0;
  std::string k = key;
  std::transform(k.begin(), k.end(), k.begin(), [](unsigned char c) { return static_cast<char>(std::tolower(c)); });
  if (k == "mute" || k == "volume_mute") vk = VK_VOLUME_MUTE;
  else if (k == "volume_down") vk = VK_VOLUME_DOWN;
  else if (k == "volume_up") vk = VK_VOLUME_UP;
  else if (k == "media_next" || k == "next_track") vk = VK_MEDIA_NEXT_TRACK;
  else if (k == "media_prev" || k == "prev_track") vk = VK_MEDIA_PREV_TRACK;
  else if (k == "media_stop") vk = VK_MEDIA_STOP;
  else if (k == "media_play" || k == "play_pause") vk = VK_MEDIA_PLAY_PAUSE;
  else {
    res.error = "Unknown volume/media key: " + key + ". Valid: mute, volume_down, volume_up, media_next, media_prev, media_stop, media_play";
    return res;
  }

  INPUT inputs[2]{};
  inputs[0].type = INPUT_KEYBOARD;
  inputs[0].ki.wVk = vk;
  inputs[1].type = INPUT_KEYBOARD;
  inputs[1].ki.wVk = vk;
  inputs[1].ki.dwFlags = KEYEVENTF_KEYUP;

  auto t0 = std::chrono::steady_clock::now();
  if (dryRun) {
    res.ok = true;
    res.eventsSent = 2;
  } else {
    UINT sent = SendInput(2, inputs, sizeof(INPUT));
    res.ok = (sent == 2);
    res.eventsSent = sent;
    if (!res.ok) res.error = "SendInput failed for volume/media key.";
  }
  auto t1 = std::chrono::steady_clock::now();
  res.dispatchLatencyMs = std::chrono::duration<double, std::milli>(t1 - t0).count();
  return res;
}

std::string input_result_to_json(const InputDispatchResult& res) {
  std::ostringstream o;
  o << std::fixed << std::setprecision(3)
    << "{\"ok\":" << (res.ok ? "true" : "false")
    << ",\"dryRun\":" << (res.dryRun ? "true" : "false")
    << ",\"aborted\":" << (res.aborted ? "true" : "false")
    << ",\"released\":" << (res.released ? "true" : "false")
    << ",\"eventsSent\":" << res.eventsSent
    << ",\"dispatchLatencyMs\":" << res.dispatchLatencyMs
    << ",\"error\":" << json_escape(res.error)
    << "}";
  return o.str();
}

}  // namespace ultron

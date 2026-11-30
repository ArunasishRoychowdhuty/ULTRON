#include "input_engine.hpp"
#include "json_mini.hpp"
#include <windows.h>
#include <vector>
#include <chrono>
#include <sstream>
#include <iomanip>
#include <algorithm>

namespace ultron {

namespace {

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

}  // namespace

InputDispatchResult send_unicode_text(const std::string& utf8Text, bool dryRun) {
  InputDispatchResult res;
  res.dryRun = dryRun;
  if (!dryRun && is_kill_switch_active()) {
    res.error = "Blocked by ULTRON emergency kill-switch.";
    return res;
  }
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

InputDispatchResult send_virtual_key_combo(const std::string& combo, bool dryRun) {
  InputDispatchResult res;
  res.dryRun = dryRun;
  if (!dryRun && is_kill_switch_active()) {
    res.error = "Blocked by ULTRON emergency kill-switch.";
    return res;
  }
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

  std::vector<INPUT> inputs;
  for (WORD vk : keys) {
    INPUT in{};
    in.type = INPUT_KEYBOARD;
    in.ki.wVk = vk;
    inputs.push_back(in);
  }
  for (auto it = keys.rbegin(); it != keys.rend(); ++it) {
    INPUT in{};
    in.type = INPUT_KEYBOARD;
    in.ki.wVk = *it;
    in.ki.dwFlags = KEYEVENTF_KEYUP;
    inputs.push_back(in);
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
    if (!res.ok) res.error = "SendInput failed for key combo.";
  }
  auto t1 = std::chrono::steady_clock::now();
  res.dispatchLatencyMs = std::chrono::duration<double, std::milli>(t1 - t0).count();
  return res;
}

InputDispatchResult send_mouse_action(int x, int y, const std::string& action, bool dryRun) {
  InputDispatchResult res;
  res.dryRun = dryRun;
  if (!dryRun && is_kill_switch_active()) {
    res.error = "Blocked by ULTRON emergency kill-switch.";
    return res;
  }
  int sw = std::max(1, GetSystemMetrics(SM_CXVIRTUALSCREEN));
  int sh = std::max(1, GetSystemMetrics(SM_CYVIRTUALSCREEN));
  int vx = GetSystemMetrics(SM_XVIRTUALSCREEN);
  int vy = GetSystemMetrics(SM_YVIRTUALSCREEN);

  LONG absX = static_cast<LONG>(((x - vx) * 65535.0) / std::max(1, sw - 1));
  LONG absY = static_cast<LONG>(((y - vy) * 65535.0) / std::max(1, sh - 1));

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
    << ",\"eventsSent\":" << res.eventsSent
    << ",\"dispatchLatencyMs\":" << res.dispatchLatencyMs
    << ",\"error\":" << json_escape(res.error)
    << "}";
  return o.str();
}

}  // namespace ultron

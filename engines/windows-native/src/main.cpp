#include "json_mini.hpp"
#include "win_manager.hpp"
#include "input_engine.hpp"
#include "uia_engine.hpp"
#include "dxgi_capture.hpp"
#include "os_perception.hpp"
#include <iostream>
#include <string>

namespace {

std::string handle_stdio_command(const std::string& line) {
  std::string cmd = ultron::extract_json_string(line, "cmd", "");
  if (cmd == "ping" || cmd == "metrics") {
    return ultron::metrics_to_json(ultron::get_system_metrics());
  }
  if (cmd == "power") {
    return ultron::power_status_to_json(ultron::get_power_status());
  }
  if (cmd == "windows") {
    return "{\"ok\":true,\"windows\":" + ultron::windows_to_json(ultron::list_windows()) + "}";
  }
  if (cmd == "focus") {
    bool dryRun = ultron::extract_json_bool(line, "dryRun", false);
    if (!dryRun && ultron::is_kill_switch_active()) {
      return "{\"ok\":false,\"error\":\"Blocked by ULTRON emergency kill-switch.\"}";
    }
    unsigned long long hwnd = ultron::extract_json_uint64(line, "hwnd", 0);
    std::string title = ultron::extract_json_string(line, "title", "");
    unsigned long long focused = 0;
    bool ok = ultron::focus_window_by_hwnd_or_title(hwnd, title, &focused, dryRun);
    return std::string("{\"ok\":") + (ok ? "true" : "false")
           + ",\"dryRun\":" + (dryRun ? "true" : "false")
           + ",\"focusedHwnd\":" + std::to_string(focused) + "}";
  }
  if (cmd == "window_minimize") {
    unsigned long long hwnd = ultron::extract_json_uint64(line, "hwnd", 0);
    std::string title = ultron::extract_json_string(line, "title", "");
    bool dryRun = ultron::extract_json_bool(line, "dryRun", false);
    return ultron::window_op_to_json(ultron::window_minimize(hwnd, title, dryRun));
  }
  if (cmd == "window_maximize") {
    unsigned long long hwnd = ultron::extract_json_uint64(line, "hwnd", 0);
    std::string title = ultron::extract_json_string(line, "title", "");
    bool dryRun = ultron::extract_json_bool(line, "dryRun", false);
    return ultron::window_op_to_json(ultron::window_maximize(hwnd, title, dryRun));
  }
  if (cmd == "window_restore") {
    unsigned long long hwnd = ultron::extract_json_uint64(line, "hwnd", 0);
    std::string title = ultron::extract_json_string(line, "title", "");
    bool dryRun = ultron::extract_json_bool(line, "dryRun", false);
    return ultron::window_op_to_json(ultron::window_restore(hwnd, title, dryRun));
  }
  if (cmd == "window_move_resize") {
    unsigned long long hwnd = ultron::extract_json_uint64(line, "hwnd", 0);
    std::string title = ultron::extract_json_string(line, "title", "");
    int x = static_cast<int>(ultron::extract_json_int(line, "x", 0));
    int y = static_cast<int>(ultron::extract_json_int(line, "y", 0));
    int w = static_cast<int>(ultron::extract_json_int(line, "width", 0));
    int h = static_cast<int>(ultron::extract_json_int(line, "height", 0));
    bool dryRun = ultron::extract_json_bool(line, "dryRun", false);
    return ultron::window_op_to_json(ultron::window_move_resize(hwnd, x, y, w, h, title, dryRun));
  }
  if (cmd == "window_close_safe") {
    unsigned long long hwnd = ultron::extract_json_uint64(line, "hwnd", 0);
    std::string title = ultron::extract_json_string(line, "title", "");
    bool force = ultron::extract_json_bool(line, "force", false);
    bool dryRun = ultron::extract_json_bool(line, "dryRun", false);
    return ultron::window_op_to_json(ultron::window_close_safe(hwnd, force, title, dryRun));
  }
  if (cmd == "uia_tree") {
    unsigned long long hwnd = ultron::extract_json_uint64(line, "hwnd", 0);
    int depth = static_cast<int>(ultron::extract_json_int(line, "maxDepth", 3));
    int nodes = static_cast<int>(ultron::extract_json_int(line, "maxNodes", 60));
    return ultron::inspect_uia_tree_json(hwnd, depth, nodes);
  }
  if (cmd == "uia_read_text") {
    unsigned long long hwnd = ultron::extract_json_uint64(line, "hwnd", 0);
    std::string target = ultron::extract_json_string(line, "target", "");
    int maxChars = static_cast<int>(ultron::extract_json_int(line, "maxChars", 4000));
    return ultron::uia_read_text_json(hwnd, target, maxChars);
  }
  if (cmd == "uia_invoke" || cmd == "uia_action") {
    unsigned long long hwnd = ultron::extract_json_uint64(line, "hwnd", 0);
    std::string target = ultron::extract_json_string(line, "target", "");
    std::string action = ultron::extract_json_string(line, "action", "auto");
    std::string value = ultron::extract_json_string(line, "value", "");
    bool dryRun = ultron::extract_json_bool(line, "dryRun", false);
    return ultron::uia_action_json(hwnd, target, action, value, dryRun);
  }
  if (cmd == "screen_grab") {
    std::string out = ultron::extract_json_string(line, "output", "");
    int timeoutMs = static_cast<int>(ultron::extract_json_int(line, "timeoutMs", 150));
    unsigned long long hwnd = ultron::extract_json_uint64(line, "hwnd", 0);
    return ultron::capture_result_to_json(ultron::capture_screen_frame(out, timeoutMs, hwnd));
  }
  if (cmd == "type_text") {
    std::string text = ultron::extract_json_string(line, "text", "");
    bool dryRun = ultron::extract_json_bool(line, "dryRun", false);
    return ultron::input_result_to_json(ultron::send_unicode_text(text, dryRun));
  }
  if (cmd == "key_combo") {
    std::string combo = ultron::extract_json_string(line, "combo", "");
    bool dryRun = ultron::extract_json_bool(line, "dryRun", false);
    return ultron::input_result_to_json(ultron::send_virtual_key_combo(combo, dryRun));
  }
  if (cmd == "volume_key" || cmd == "media_key") {
    std::string key = ultron::extract_json_string(line, "key", "");
    bool dryRun = ultron::extract_json_bool(line, "dryRun", false);
    return ultron::input_result_to_json(ultron::send_volume_key(key, dryRun));
  }
  if (cmd == "mouse") {
    int x = static_cast<int>(ultron::extract_json_int(line, "x", 0));
    int y = static_cast<int>(ultron::extract_json_int(line, "y", 0));
    std::string action = ultron::extract_json_string(line, "action", "move");
    bool dryRun = ultron::extract_json_bool(line, "dryRun", false);
    return ultron::input_result_to_json(ultron::send_mouse_action(x, y, action, dryRun));
  }
  if (cmd == "clipboard") {
    return ultron::read_clipboard_json();
  }
  if (cmd == "watch_fs") {
    std::string dir = ultron::extract_json_string(line, "path", ".");
    int ms = static_cast<int>(ultron::extract_json_int(line, "durationMs", 400));
    return ultron::watch_directory_json(dir, ms);
  }
  return "{\"ok\":false,\"error\":\"Unknown command\"}";
}

}  // namespace

int main(int argc, char** argv) {
  SetProcessDPIAware();
  if (argc >= 2) {
    std::string sub = argv[1];
    if (sub == "--stdio") {
      std::string line;
      while (std::getline(std::cin, line)) {
        if (line.empty()) continue;
        std::cout << handle_stdio_command(line) << "\n" << std::flush;
      }
      return 0;
    }
    if (sub == "metrics") {
      std::cout << ultron::metrics_to_json(ultron::get_system_metrics()) << "\n";
      return 0;
    }
    if (sub == "power") {
      std::cout << ultron::power_status_to_json(ultron::get_power_status()) << "\n";
      return 0;
    }
    if (sub == "windows") {
      std::cout << ultron::windows_to_json(ultron::list_windows()) << "\n";
      return 0;
    }
    if (sub == "uia-tree") {
      unsigned long long hwnd = argc >= 3 ? std::strtoull(argv[2], nullptr, 10) : 0;
      std::cout << ultron::inspect_uia_tree_json(hwnd, 3, 60) << "\n";
      return 0;
    }
    if (sub == "uia-read-text") {
      unsigned long long hwnd = argc >= 3 ? std::strtoull(argv[2], nullptr, 10) : 0;
      std::string target = argc >= 4 ? argv[3] : "";
      std::cout << ultron::uia_read_text_json(hwnd, target, 4000) << "\n";
      return 0;
    }
    if (sub == "screen-grab") {
      std::string out = argc >= 3 ? argv[2] : "";
      unsigned long long hwnd = argc >= 4 ? std::strtoull(argv[3], nullptr, 10) : 0;
      std::cout << ultron::capture_result_to_json(ultron::capture_screen_frame(out, 150, hwnd)) << "\n";
      return 0;
    }
    if (sub == "clipboard") {
      std::cout << ultron::read_clipboard_json() << "\n";
      return 0;
    }
    if (sub == "watch-fs") {
      std::string dir = argc >= 3 ? argv[2] : ".";
      int ms = argc >= 4 ? std::atoi(argv[3]) : 400;
      std::cout << ultron::watch_directory_json(dir, ms) << "\n";
      return 0;
    }
    if (sub == "benchmark-input") {
      auto res = ultron::send_unicode_text("ULTRON benchmark", true);
      std::cout << ultron::input_result_to_json(res) << "\n";
      return res.ok ? 0 : 1;
    }
  }
  std::cout << ultron::metrics_to_json(ultron::get_system_metrics()) << "\n";
  return 0;
}

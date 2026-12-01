#include "json_mini.hpp"
#include "win_manager.hpp"
#include "input_engine.hpp"
#include "uia_engine.hpp"
#include "dxgi_capture.hpp"
#include "os_perception.hpp"
#include "hardware_engine.hpp"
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
    const auto foreground = reinterpret_cast<unsigned long long>(GetForegroundWindow());
    const std::string error = ok ? "" :
        "Focus was not verified: target must be a visible application window and become the actual foreground HWND.";
    return std::string("{\"ok\":") + (ok ? "true" : "false")
           + ",\"dryRun\":" + (dryRun ? "true" : "false")
           + ",\"focusedHwnd\":" + std::to_string(focused)
           + ",\"foregroundHwnd\":" + std::to_string(foreground)
           + ",\"error\":" + ultron::json_escape(error) + "}";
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
    unsigned long long expectedHwnd = ultron::extract_json_uint64(line, "expectedHwnd", 0);
    bool dryRun = ultron::extract_json_bool(line, "dryRun", false);
    return ultron::input_result_to_json(ultron::send_unicode_text(text, dryRun, expectedHwnd));
  }
  if (cmd == "key_combo") {
    std::string combo = ultron::extract_json_string(line, "combo", "");
    int durationMs = static_cast<int>(ultron::extract_json_int(line, "durationMs", 0));
    unsigned long long expectedHwnd = ultron::extract_json_uint64(line, "expectedHwnd", 0);
    bool dryRun = ultron::extract_json_bool(line, "dryRun", false);
    return ultron::input_result_to_json(ultron::send_virtual_key_combo(combo, dryRun, durationMs, expectedHwnd));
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
    unsigned long long expectedHwnd = ultron::extract_json_uint64(line, "expectedHwnd", 0);
    bool dryRun = ultron::extract_json_bool(line, "dryRun", false);
    if (action == "drag") {
      int endX = static_cast<int>(ultron::extract_json_int(line, "endX", x));
      int endY = static_cast<int>(ultron::extract_json_int(line, "endY", y));
      int steps = static_cast<int>(ultron::extract_json_int(line, "steps", 8));
      return ultron::input_result_to_json(ultron::send_mouse_drag(x, y, endX, endY, steps, dryRun, expectedHwnd));
    }
    if (action == "hold") {
      int durationMs = static_cast<int>(ultron::extract_json_int(line, "durationMs", 300));
      return ultron::input_result_to_json(ultron::send_mouse_hold(x, y, durationMs, dryRun, expectedHwnd));
    }
    return ultron::input_result_to_json(ultron::send_mouse_action(x, y, action, dryRun, expectedHwnd));
  }
  if (cmd == "release_all") {
    bool trackedOnly = ultron::extract_json_bool(line, "trackedOnly", false);
    std::string target = ultron::extract_json_string(line, "target", "");
    return ultron::input_result_to_json(ultron::release_all_active_inputs(!trackedOnly, target));
  }
  if (cmd == "clipboard") {
    return ultron::read_clipboard_json();
  }
  if (cmd == "watch_fs") {
    std::string dir = ultron::extract_json_string(line, "path", ".");
    int ms = static_cast<int>(ultron::extract_json_int(line, "durationMs", 400));
    return ultron::watch_directory_json(dir, ms);
  }
  if (cmd == "hardware_drivers") {
    std::string filter = ultron::extract_json_string(line, "filter", "");
    int maxDevices = static_cast<int>(ultron::extract_json_int(line, "maxDevices", 120));
    return ultron::list_hardware_drivers_json(filter, maxDevices);
  }
  if (cmd == "serial_ports") {
    int maxPorts = static_cast<int>(ultron::extract_json_int(line, "maxPorts", 64));
    return ultron::list_serial_ports_json(maxPorts);
  }
  if (cmd == "audio_devices") {
    std::string flow = ultron::extract_json_string(line, "flow", "all");
    return ultron::list_audio_endpoints_json(flow);
  }
  if (cmd == "audio_capture") {
    int deviceIndex = static_cast<int>(ultron::extract_json_int(line, "deviceIndex", -1));
    int durationMs = static_cast<int>(ultron::extract_json_int(line, "durationMs", 300));
    std::string wavPath = ultron::extract_json_string(line, "wavPath", "");
    bool dryRun = ultron::extract_json_bool(line, "dryRun", false);
    return ultron::capture_wasapi_mic_json(deviceIndex, durationMs, wavPath, dryRun);
  }
  if (cmd == "audio_volume") {
    std::string action = ultron::extract_json_string(line, "action", "get");
    int levelPct = static_cast<int>(ultron::extract_json_int(line, "level", -1));
    bool mute = ultron::extract_json_bool(line, "mute", false);
    bool dryRun = ultron::extract_json_bool(line, "dryRun", false);
    return ultron::control_wasapi_volume_json(action, levelPct >= 0 ? static_cast<double>(levelPct) : -1.0, mute, dryRun);
  }
  if (cmd == "camera_devices") {
    return ultron::list_camera_devices_json();
  }
  if (cmd == "camera_capture") {
    if (ultron::is_kill_switch_active() && !ultron::extract_json_bool(line, "dryRun", false)) {
      return "{\"ok\":false,\"error\":\"Blocked by ULTRON emergency kill-switch.\"}";
    }
    int deviceIndex = static_cast<int>(ultron::extract_json_int(line, "deviceIndex", 0));
    std::string output = ultron::extract_json_string(line, "output", "");
    int timeoutMs = static_cast<int>(ultron::extract_json_int(line, "timeoutMs", 4000));
    bool dryRun = ultron::extract_json_bool(line, "dryRun", false);
    return ultron::capture_camera_frame_json(deviceIndex, output, timeoutMs, dryRun);
  }
  if (cmd == "voice_speak") {
    if (ultron::is_kill_switch_active() && !ultron::extract_json_bool(line, "dryRun", false)) {
      return "{\"ok\":false,\"error\":\"Blocked by ULTRON emergency kill-switch.\"}";
    }
    std::string text = ultron::extract_json_string(line, "text", "");
    int rate = static_cast<int>(ultron::extract_json_int(line, "rate", -1));
    int volume = static_cast<int>(ultron::extract_json_int(line, "volume", 100));
    bool dryRun = ultron::extract_json_bool(line, "dryRun", false);
    return ultron::speak_sapi_json(text, rate, volume, dryRun);
  }
  return "{\"ok\":false,\"error\":\"Unknown command\"}";
}

}  // namespace

int main(int argc, char** argv) {
  SetProcessDPIAware();
  ultron::install_input_failsafe_handlers();
  if (argc >= 2) {
    std::string sub = argv[1];
    if (sub == "--stdio") {
      HANDLE hIn = GetStdHandle(STD_INPUT_HANDLE);
      ultron::set_stdio_pipe_watchdog(hIn && hIn != INVALID_HANDLE_VALUE && GetFileType(hIn) == FILE_TYPE_PIPE);
      std::string line;
      while (std::getline(std::cin, line)) {
        if (line.empty()) continue;
        std::cout << handle_stdio_command(line) << "\n" << std::flush;
      }
      ultron::release_all_active_inputs(false);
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
    if (sub == "release-inputs") {
      std::string target = argc >= 3 ? argv[2] : "";
      auto res = ultron::release_all_active_inputs(true, target);
      std::cout << ultron::input_result_to_json(res) << "\n";
      return res.ok ? 0 : 1;
    }
    if (sub == "hardware-drivers") {
      std::string filter = argc >= 3 ? argv[2] : "";
      std::cout << ultron::list_hardware_drivers_json(filter, 120) << "\n";
      return 0;
    }
    if (sub == "serial-ports") {
      int maxPorts = argc >= 3 ? std::atoi(argv[2]) : 64;
      std::cout << ultron::list_serial_ports_json(maxPorts) << "\n";
      return 0;
    }
    if (sub == "audio-devices") {
      std::string flow = argc >= 3 ? argv[2] : "all";
      std::cout << ultron::list_audio_endpoints_json(flow) << "\n";
      return 0;
    }
    if (sub == "audio-capture") {
      int durationMs = argc >= 3 ? std::atoi(argv[2]) : 300;
      std::string wavPath = argc >= 4 ? argv[3] : "";
      std::cout << ultron::capture_wasapi_mic_json(-1, durationMs, wavPath, false) << "\n";
      return 0;
    }
    if (sub == "camera-devices") {
      std::cout << ultron::list_camera_devices_json() << "\n";
      return 0;
    }
    if (sub == "camera-capture") {
      std::string out = argc >= 3 ? argv[2] : "";
      int idx = argc >= 4 ? std::atoi(argv[3]) : 0;
      std::cout << ultron::capture_camera_frame_json(idx, out, 4000, false) << "\n";
      return 0;
    }
  }
  std::cout << ultron::metrics_to_json(ultron::get_system_metrics()) << "\n";
  return 0;
}

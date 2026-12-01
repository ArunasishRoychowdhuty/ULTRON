#pragma once
#include <windows.h>
#include <string>
#include <vector>

namespace ultron {

struct WindowInfo {
  unsigned long long hwnd = 0;
  unsigned long pid = 0;
  std::string title;
  std::string className;
  std::string processPath;
  int left = 0;
  int top = 0;
  int width = 0;
  int height = 0;
  bool foreground = false;
  bool visible = false;
  bool minimized = false;
  bool maximized = false;
};

struct PowerStatus {
  bool ok = false;
  bool hasBattery = false;
  bool acOnline = false;
  int batteryPercent = -1;       // 0-100 or -1 if unknown
  bool charging = false;
  bool critical = false;         // <= 5%
  bool batterySaver = false;
  long long batteryLifeSeconds = -1;
  long long batteryFullLifeSeconds = -1;
  std::string error;
};

struct SystemMetrics {
  double totalRamGB = 0.0;
  double availRamGB = 0.0;
  double processRssMB = 0.0;
  int screenWidth = 0;
  int screenHeight = 0;
  std::string integrityLevel;
  unsigned long long foregroundHwnd = 0;
  std::string foregroundTitle;
  PowerStatus power;
};

struct WindowOpResult {
  bool ok = false;
  bool dryRun = false;
  unsigned long long hwnd = 0;
  std::string action;
  std::string error;
};

// Core window management
std::vector<WindowInfo> list_windows(size_t maxWindows = 80);
bool focus_window_by_hwnd_or_title(unsigned long long hwndValue, const std::string& titleContains, unsigned long long* focusedHwnd = nullptr, bool dryRun = false);
SystemMetrics get_system_metrics();
std::string windows_to_json(const std::vector<WindowInfo>& rows);
std::string metrics_to_json(const SystemMetrics& m);

// Power/battery telemetry (GetSystemPowerStatus)
PowerStatus get_power_status();
std::string power_status_to_json(const PowerStatus& ps);

// Window lifecycle controls
WindowOpResult window_minimize(unsigned long long hwndValue, const std::string& titleContains = "", bool dryRun = false);
WindowOpResult window_maximize(unsigned long long hwndValue, const std::string& titleContains = "", bool dryRun = false);
WindowOpResult window_restore(unsigned long long hwndValue, const std::string& titleContains = "", bool dryRun = false);
WindowOpResult window_move_resize(unsigned long long hwndValue, int x, int y, int w, int h, const std::string& titleContains = "", bool dryRun = false);
WindowOpResult window_close_safe(unsigned long long hwndValue, bool force = false, const std::string& titleContains = "", bool dryRun = false);
std::string window_op_to_json(const WindowOpResult& r);

// Resolve HWND by value or by title substring (case-insensitive)
HWND resolve_hwnd(unsigned long long hwndValue, const std::string& titleContains);
bool is_window_cloaked(HWND hwnd);

}  // namespace ultron

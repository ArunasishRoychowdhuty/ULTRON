#include "win_manager.hpp"
#include "json_mini.hpp"
#include <psapi.h>
#include <sstream>
#include <algorithm>
#include <iomanip>

namespace ultron {

namespace {

std::string query_process_image(DWORD pid) {
  if (pid == 0) return "";
  HANDLE hProc = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, FALSE, pid);
  if (!hProc) return "";
  wchar_t buf[MAX_PATH * 2] = {};
  DWORD size = MAX_PATH * 2;
  std::string result;
  if (QueryFullProcessImageNameW(hProc, 0, buf, &size)) {
    result = wide_to_utf8(std::wstring(buf, size));
  }
  CloseHandle(hProc);
  return result;
}

std::string query_integrity_level() {
  HANDLE token = nullptr;
  if (!OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &token)) return "unknown";
  DWORD len = 0;
  GetTokenInformation(token, TokenIntegrityLevel, nullptr, 0, &len);
  std::vector<BYTE> buf(len);
  std::string level = "unknown";
  if (len > 0 && GetTokenInformation(token, TokenIntegrityLevel, buf.data(), len, &len)) {
    auto* til = reinterpret_cast<TOKEN_MANDATORY_LABEL*>(buf.data());
    DWORD rid = *GetSidSubAuthority(til->Label.Sid, static_cast<DWORD>(*GetSidSubAuthorityCount(til->Label.Sid) - 1));
    if (rid < SECURITY_MANDATORY_MEDIUM_RID) level = "low";
    else if (rid < SECURITY_MANDATORY_HIGH_RID) level = "medium";
    else if (rid < SECURITY_MANDATORY_SYSTEM_RID) level = "high";
    else level = "system";
  }
  CloseHandle(token);
  return level;
}

struct EnumCtx {
  std::vector<WindowInfo>* rows;
  HWND fg;
  size_t limit;
};

BOOL CALLBACK enum_windows_cb(HWND hwnd, LPARAM lParam) {
  auto* ctx = reinterpret_cast<EnumCtx*>(lParam);
  if (ctx->rows->size() >= ctx->limit) return FALSE;
  if (!IsWindowVisible(hwnd)) return TRUE;
  if (is_window_cloaked(hwnd)) return TRUE;

  const int titleLen = GetWindowTextLengthW(hwnd);
  std::wstring wtitle;
  if (titleLen > 0) {
    wtitle.resize(static_cast<size_t>(titleLen) + 1);
    const int copied = GetWindowTextW(hwnd, wtitle.data(), static_cast<int>(wtitle.size()));
    if (copied > 0) wtitle.resize(static_cast<size_t>(copied));
    else wtitle.clear();
  }

  DWORD pid = 0;
  GetWindowThreadProcessId(hwnd, &pid);
  const std::string processPath = query_process_image(pid);

  // A visible app/game may use a blank caption. Keep it when its owning
  // process is identifiable, but do not expose Explorer's empty shell frames
  // as app windows (they can be focused while showing no actual app surface).
  if (wtitle.empty()) {
    std::string lowerPath = processPath;
    std::transform(lowerPath.begin(), lowerPath.end(), lowerPath.begin(),
                   [](unsigned char c) { return static_cast<char>(std::tolower(c)); });
    if (lowerPath.empty() || lowerPath.find("\\explorer.exe") != std::string::npos) return TRUE;
  }

  RECT rect{};
  GetWindowRect(hwnd, &rect);
  if (rect.right - rect.left <= 0 || rect.bottom - rect.top <= 0) return TRUE;

  wchar_t className[256] = {};
  const int classLen = GetClassNameW(hwnd, className, static_cast<int>(sizeof(className) / sizeof(className[0])));

  WindowInfo info;
  info.hwnd = reinterpret_cast<unsigned long long>(hwnd);
  info.pid = pid;
  info.title = wide_to_utf8(wtitle);
  info.className = classLen > 0 ? wide_to_utf8(std::wstring(className, static_cast<size_t>(classLen))) : "";
  info.processPath = processPath;
  info.left = rect.left;
  info.top = rect.top;
  info.width = rect.right - rect.left;
  info.height = rect.bottom - rect.top;
  info.foreground = (hwnd == ctx->fg);
  info.visible = true;
  info.minimized = (IsIconic(hwnd) != FALSE);
  info.maximized = (IsZoomed(hwnd) != FALSE);
  ctx->rows->push_back(std::move(info));
  return TRUE;
}

WindowOpResult check_window_preconditions(unsigned long long hwndValue, const std::string& titleContains, const std::string& action, bool dryRun, HWND& outHw) {
  WindowOpResult r;
  r.action = action;
  r.dryRun = dryRun;
  if (!dryRun && is_kill_switch_active()) {
    r.error = "Blocked by ULTRON emergency kill-switch.";
    return r;
  }
  outHw = resolve_hwnd(hwndValue, titleContains);
  if (!outHw) {
    r.error = "HWND not found";
    return r;
  }
  r.hwnd = reinterpret_cast<unsigned long long>(outHw);
  r.ok = true;
  return r;
}

}  // namespace

bool is_window_cloaked(HWND hwnd) {
  if (!hwnd || !IsWindow(hwnd)) return false;
  using DwmGetAttrFn = HRESULT(WINAPI*)(HWND, DWORD, PVOID, DWORD);
  static DwmGetAttrFn pDwmGetWindowAttribute = []() -> DwmGetAttrFn {
    HMODULE hDwm = GetModuleHandleW(L"dwmapi.dll");
    if (!hDwm) hDwm = LoadLibraryW(L"dwmapi.dll");
    return hDwm ? reinterpret_cast<DwmGetAttrFn>(GetProcAddress(hDwm, "DwmGetWindowAttribute")) : nullptr;
  }();
  if (!pDwmGetWindowAttribute) return false;
  constexpr DWORD kDwmwaCloaked = 14;
  DWORD cloaked = 0;
  if (SUCCEEDED(pDwmGetWindowAttribute(hwnd, kDwmwaCloaked, &cloaked, sizeof(cloaked)))) {
    return cloaked != 0;
  }
  return false;
}

HWND resolve_hwnd(unsigned long long hwndValue, const std::string& titleContains) {
  if (hwndValue != 0) {
    HWND candidate = reinterpret_cast<HWND>(hwndValue);
    return IsWindow(candidate) ? candidate : nullptr;
  }
  if (!titleContains.empty()) {
    std::string needle = titleContains;
    std::transform(needle.begin(), needle.end(), needle.begin(), [](unsigned char c) { return static_cast<char>(std::tolower(c)); });
    for (const auto& w : list_windows(120)) {
      std::string hay = w.title;
      std::transform(hay.begin(), hay.end(), hay.begin(), [](unsigned char c) { return static_cast<char>(std::tolower(c)); });
      if (hay.find(needle) != std::string::npos) {
        return reinterpret_cast<HWND>(w.hwnd);
      }
    }
  }
  return nullptr;
}

std::vector<WindowInfo> list_windows(size_t maxWindows) {
  std::vector<WindowInfo> rows;
  EnumCtx ctx{&rows, GetForegroundWindow(), maxWindows};
  EnumWindows(enum_windows_cb, reinterpret_cast<LPARAM>(&ctx));
  return rows;
}

bool focus_window_by_hwnd_or_title(unsigned long long hwndValue, const std::string& titleContains, unsigned long long* focusedHwnd, bool dryRun) {
  if (focusedHwnd) *focusedHwnd = 0;
  if (!dryRun && is_kill_switch_active()) return false;

  HWND target = resolve_hwnd(hwndValue, titleContains);
  if (!target || !IsWindow(target) || target == GetDesktopWindow() || target == GetShellWindow()) return false;
  if (!IsWindowVisible(target) || is_window_cloaked(target)) return false;

  DWORD targetPid = 0;
  GetWindowThreadProcessId(target, &targetPid);
  std::string targetImage = query_process_image(targetPid);
  std::transform(targetImage.begin(), targetImage.end(), targetImage.begin(),
                 [](unsigned char c) { return static_cast<char>(std::tolower(c)); });
  if (GetWindowTextLengthW(target) <= 0 &&
      (targetImage.empty() || targetImage.find("\\explorer.exe") != std::string::npos)) {
    return false;
  }

  RECT targetRect{};
  if (!GetWindowRect(target, &targetRect) ||
      targetRect.right <= targetRect.left || targetRect.bottom <= targetRect.top) {
    return false;
  }

  if (dryRun) {
    if (focusedHwnd) *focusedHwnd = reinterpret_cast<unsigned long long>(target);
    return true;
  }

  if (IsIconic(target)) {
    ShowWindow(target, SW_RESTORE);
    Sleep(20);
  }
  if (!IsWindowVisible(target) || IsIconic(target) || is_window_cloaked(target)) return false;

  SetForegroundWindow(target);
  if (GetForegroundWindow() != target) {
    // Temporarily join the foreground/target input queues. Never grant
    // ASFW_ANY: focus permission should not be widened to every process.
    HWND fg = GetForegroundWindow();
    const DWORD curTid = GetCurrentThreadId();
    const DWORD fgTid = fg ? GetWindowThreadProcessId(fg, nullptr) : 0;
    const DWORD targetTid = GetWindowThreadProcessId(target, nullptr);
    const bool attachedFg = (fgTid != 0 && fgTid != curTid)
        ? (AttachThreadInput(curTid, fgTid, TRUE) != FALSE) : false;
    const bool attachedTarget = (targetTid != 0 && targetTid != curTid && targetTid != fgTid)
        ? (AttachThreadInput(curTid, targetTid, TRUE) != FALSE) : false;

    BringWindowToTop(target);
    SetForegroundWindow(target);
    if (attachedFg || attachedTarget || targetTid == curTid) {
      SetActiveWindow(target);
      SetFocus(target);
    }

    if (attachedTarget) AttachThreadInput(curTid, targetTid, FALSE);
    if (attachedFg) AttachThreadInput(curTid, fgTid, FALSE);
  }

  // Windows may reject SetForegroundWindow under its foreground-lock policy
  // even after the temporary input-queue attachment. Use the task-switch
  // request as a narrowly scoped fallback, then verify the exact HWND below.
  // This target has already passed visibility, process-image and cloak checks.
  if (GetForegroundWindow() != target && IsWindow(target) &&
      IsWindowVisible(target) && !IsIconic(target) && !is_window_cloaked(target)) {
    SwitchToThisWindow(target, TRUE);
    Sleep(35);
  }
  // SetForegroundWindow's return value is only a request result. Treat focus
  // as successful only after the OS reports this exact HWND as foreground.
  for (int attempt = 0; attempt < 12 && IsWindow(target); ++attempt) {
    if (GetForegroundWindow() == target) break;
    Sleep(15);
  }

  const bool verified = IsWindow(target) && IsWindowVisible(target) &&
      !IsIconic(target) && !is_window_cloaked(target) &&
      GetForegroundWindow() == target;
  if (verified && focusedHwnd) {
    *focusedHwnd = reinterpret_cast<unsigned long long>(target);
  }
  return verified;
}

PowerStatus get_power_status() {
  PowerStatus ps;
  SYSTEM_POWER_STATUS sps{};
  if (!GetSystemPowerStatus(&sps)) {
    ps.error = "GetSystemPowerStatus failed (err=" + std::to_string(GetLastError()) + ")";
    return ps;
  }
  ps.ok = true;
  ps.acOnline = (sps.ACLineStatus == 1);
  bool unknownFlag = (sps.BatteryFlag == 255);
  ps.hasBattery = (!unknownFlag && (sps.BatteryFlag & 128) == 0);
  ps.batterySaver = (sps.SystemStatusFlag == 1);
  if (ps.hasBattery) {
    if (sps.BatteryLifePercent <= 100) {
      ps.batteryPercent = static_cast<int>(sps.BatteryLifePercent);
    }
    ps.charging = (sps.BatteryFlag & 8) != 0;
    ps.critical = (sps.BatteryFlag & 4) != 0;
    if (sps.BatteryLifeTime != static_cast<DWORD>(-1)) {
      ps.batteryLifeSeconds = static_cast<long long>(sps.BatteryLifeTime);
    }
    if (sps.BatteryFullLifeTime != static_cast<DWORD>(-1)) {
      ps.batteryFullLifeSeconds = static_cast<long long>(sps.BatteryFullLifeTime);
    }
  }
  return ps;
}

std::string power_status_to_json(const PowerStatus& ps) {
  std::ostringstream o;
  o << "{\"ok\":" << (ps.ok ? "true" : "false")
    << ",\"hasBattery\":" << (ps.hasBattery ? "true" : "false")
    << ",\"acOnline\":" << (ps.acOnline ? "true" : "false")
    << ",\"batteryPercent\":" << ps.batteryPercent
    << ",\"charging\":" << (ps.charging ? "true" : "false")
    << ",\"critical\":" << (ps.critical ? "true" : "false")
    << ",\"batterySaver\":" << (ps.batterySaver ? "true" : "false")
    << ",\"batteryLifeSeconds\":" << ps.batteryLifeSeconds
    << ",\"batteryFullLifeSeconds\":" << ps.batteryFullLifeSeconds
    << ",\"error\":" << json_escape(ps.error)
    << "}";
  return o.str();
}

SystemMetrics get_system_metrics() {
  SystemMetrics m;
  MEMORYSTATUSEX mem{};
  mem.dwLength = sizeof(mem);
  if (GlobalMemoryStatusEx(&mem)) {
    m.totalRamGB = static_cast<double>(mem.ullTotalPhys) / (1024.0 * 1024.0 * 1024.0);
    m.availRamGB = static_cast<double>(mem.ullAvailPhys) / (1024.0 * 1024.0 * 1024.0);
  }
  PROCESS_MEMORY_COUNTERS pmc{};
  if (GetProcessMemoryInfo(GetCurrentProcess(), &pmc, sizeof(pmc))) {
    m.processRssMB = static_cast<double>(pmc.WorkingSetSize) / (1024.0 * 1024.0);
  }
  m.screenWidth = GetSystemMetrics(SM_CXSCREEN);
  m.screenHeight = GetSystemMetrics(SM_CYSCREEN);
  m.integrityLevel = query_integrity_level();
  HWND fg = GetForegroundWindow();
  m.foregroundHwnd = reinterpret_cast<unsigned long long>(fg);
  if (fg) {
    int len = GetWindowTextLengthW(fg);
    if (len > 0) {
      std::wstring w(static_cast<size_t>(len), L'\0');
      GetWindowTextW(fg, w.data(), len + 1);
      m.foregroundTitle = wide_to_utf8(w);
    }
  }
  m.power = get_power_status();
  return m;
}

std::string window_op_to_json(const WindowOpResult& r) {
  std::ostringstream o;
  o << "{\"ok\":" << (r.ok ? "true" : "false")
    << ",\"dryRun\":" << (r.dryRun ? "true" : "false")
    << ",\"action\":" << json_escape(r.action)
    << ",\"hwnd\":" << r.hwnd
    << ",\"error\":" << json_escape(r.error)
    << "}";
  return o.str();
}

WindowOpResult window_minimize(unsigned long long hwndValue, const std::string& titleContains, bool dryRun) {
  HWND hw = nullptr;
  WindowOpResult r = check_window_preconditions(hwndValue, titleContains, "minimize", dryRun, hw);
  if (!r.ok || dryRun) return r;
  SetLastError(0);
  ShowWindow(hw, SW_MINIMIZE);
  r.ok = (IsIconic(hw) != FALSE) || (GetLastError() == 0);
  if (!r.ok) r.error = "ShowWindow(SW_MINIMIZE) failed";
  return r;
}

WindowOpResult window_maximize(unsigned long long hwndValue, const std::string& titleContains, bool dryRun) {
  HWND hw = nullptr;
  WindowOpResult r = check_window_preconditions(hwndValue, titleContains, "maximize", dryRun, hw);
  if (!r.ok || dryRun) return r;
  SetLastError(0);
  ShowWindow(hw, SW_MAXIMIZE);
  r.ok = (IsZoomed(hw) != FALSE) || (GetLastError() == 0);
  if (!r.ok) r.error = "ShowWindow(SW_MAXIMIZE) failed";
  return r;
}

WindowOpResult window_restore(unsigned long long hwndValue, const std::string& titleContains, bool dryRun) {
  HWND hw = nullptr;
  WindowOpResult r = check_window_preconditions(hwndValue, titleContains, "restore", dryRun, hw);
  if (!r.ok || dryRun) return r;
  SetLastError(0);
  ShowWindow(hw, SW_RESTORE);
  r.ok = (IsWindow(hw) != FALSE);
  if (!r.ok) r.error = "ShowWindow(SW_RESTORE) failed";
  return r;
}

WindowOpResult window_move_resize(unsigned long long hwndValue, int x, int y, int w, int h, const std::string& titleContains, bool dryRun) {
  HWND hw = nullptr;
  WindowOpResult r = check_window_preconditions(hwndValue, titleContains, "move_resize", dryRun, hw);
  if (!r.ok) return r;
  if (w <= 0 || h <= 0) {
    r.ok = false;
    r.error = "Width and height must be > 0";
    return r;
  }
  if (dryRun) return r;
  if (IsIconic(hw) || IsZoomed(hw)) ShowWindow(hw, SW_RESTORE);
  r.ok = (MoveWindow(hw, x, y, w, h, TRUE) != FALSE);
  if (!r.ok) r.error = "MoveWindow failed (err=" + std::to_string(GetLastError()) + ")";
  return r;
}

WindowOpResult window_close_safe(unsigned long long hwndValue, bool force, const std::string& titleContains, bool dryRun) {
  HWND hw = nullptr;
  WindowOpResult r = check_window_preconditions(hwndValue, titleContains, "close_safe", dryRun, hw);
  if (!r.ok) return r;
  if (hw == GetDesktopWindow() || hw == GetShellWindow()) {
    r.ok = false;
    r.error = "Refusing to close system desktop or shell window";
    return r;
  }
  if (dryRun) return r;
  (void)force;
  r.ok = (PostMessageW(hw, WM_CLOSE, 0, 0) != FALSE);
  if (!r.ok) r.error = "PostMessageW(WM_CLOSE) failed (err=" + std::to_string(GetLastError()) + ")";
  return r;
}

std::string windows_to_json(const std::vector<WindowInfo>& rows) {
  std::ostringstream o;
  o << "[";
  for (size_t i = 0; i < rows.size(); ++i) {
    if (i) o << ",";
    const auto& w = rows[i];
    o << "{\"hwnd\":" << w.hwnd
      << ",\"pid\":" << w.pid
      << ",\"title\":" << json_escape(w.title)
      << ",\"className\":" << json_escape(w.className)
      << ",\"processPath\":" << json_escape(w.processPath)
      << ",\"bounds\":{\"left\":" << w.left << ",\"top\":" << w.top
      << ",\"width\":" << w.width << ",\"height\":" << w.height << "}"
      << ",\"foreground\":" << (w.foreground ? "true" : "false")
      << ",\"minimized\":" << (w.minimized ? "true" : "false")
      << ",\"maximized\":" << (w.maximized ? "true" : "false")
      << "}";
  }
  o << "]";
  return o.str();
}

std::string metrics_to_json(const SystemMetrics& m) {
  std::ostringstream o;
  o << std::fixed << std::setprecision(2)
    << "{\"totalRamGB\":" << m.totalRamGB
    << ",\"availRamGB\":" << m.availRamGB
    << ",\"processRssMB\":" << m.processRssMB
    << ",\"screenWidth\":" << m.screenWidth
    << ",\"screenHeight\":" << m.screenHeight
    << ",\"integrityLevel\":" << json_escape(m.integrityLevel)
    << ",\"foregroundHwnd\":" << m.foregroundHwnd
    << ",\"foregroundTitle\":" << json_escape(m.foregroundTitle)
    << ",\"power\":" << power_status_to_json(m.power)
    << "}";
  return o.str();
}

}  // namespace ultron

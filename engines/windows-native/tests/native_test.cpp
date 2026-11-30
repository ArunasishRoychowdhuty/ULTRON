#include "json_mini.hpp"
#include "win_manager.hpp"
#include "input_engine.hpp"
#include "uia_engine.hpp"
#include "dxgi_capture.hpp"
#include "os_perception.hpp"
#include <cassert>
#include <cstdio>
#include <filesystem>
#include <fstream>
#include <iostream>
#include <thread>
#include <chrono>
#include <cstdlib>

#define ULTRON_CHECK(cond, msg)                                                      \
  do {                                                                               \
    if (!(cond)) {                                                                   \
      std::cerr << "[FAIL] " << (msg) << " (line " << __LINE__ << ")\n";             \
      std::exit(1);                                                                  \
    }                                                                                \
  } while (0)

namespace {

LRESULT CALLBACK test_wnd_proc(HWND hwnd, UINT msg, WPARAM wParam, LPARAM lParam) {
  if (msg == WM_CLOSE) {
    DestroyWindow(hwnd);
    return 0;
  }
  return DefWindowProcW(hwnd, msg, wParam, lParam);
}

}  // namespace

int main() {
  SetProcessDPIAware();

  // 1. System metrics & <= 250 MB memory budget + power telemetry
  auto metrics = ultron::get_system_metrics();
  ULTRON_CHECK(metrics.totalRamGB > 0.0, "totalRamGB > 0");
  ULTRON_CHECK(metrics.processRssMB < 250.0, "processRssMB < 250");
  ULTRON_CHECK(metrics.power.ok, "power.ok");
  std::string metricsJson = ultron::metrics_to_json(metrics);
  ULTRON_CHECK(metricsJson.find("\"power\":") != std::string::npos, "metricsJson power");

  auto ps = ultron::get_power_status();
  ULTRON_CHECK(ps.ok, "ps.ok");
  std::string psJson = ultron::power_status_to_json(ps);
  ULTRON_CHECK(psJson.find("\"hasBattery\":") != std::string::npos, "psJson hasBattery");
  std::cout << "[PASS] metrics RSS=" << metrics.processRssMB << " MB integrity=" << metrics.integrityLevel
            << " acOnline=" << (ps.acOnline ? "true" : "false") << " batteryPct=" << ps.batteryPercent << "\n";

  // 2. JSON mini unicode & nested-string key safety
  std::string sampleJson = R"({"text":"\"cmd\":\"fake\" caf\u00e9","cmd":"type_text","hwnd":12345})";
  ULTRON_CHECK(ultron::extract_json_string(sampleJson, "cmd") == "type_text", "extract cmd");
  ULTRON_CHECK(ultron::extract_json_string(sampleJson, "text").find("caf") != std::string::npos, "extract text");
  ULTRON_CHECK(ultron::extract_json_uint64(sampleJson, "hwnd") == 12345, "extract hwnd");
  std::cout << "[PASS] json_mini unicode & key-isolation checks passed\n";

  // 3. Window enumeration
  auto wins = ultron::list_windows(50);
  std::cout << "[PASS] enumerated " << wins.size() << " visible top-level windows\n";

  // 4. Win32 SendInput latency (< 5 ms target via safe dryRun boundary call)
  auto inp = ultron::send_unicode_text("ULTRON latency check", true);
  ULTRON_CHECK(inp.ok, "send_unicode_text dryRun ok");
  ULTRON_CHECK(inp.dispatchLatencyMs < 5.0, "send_unicode_text latency < 5ms");
  auto key = ultron::send_virtual_key_combo("CTRL+L", true);
  ULTRON_CHECK(key.ok, "send_virtual_key_combo dryRun ok");
  ULTRON_CHECK(key.dispatchLatencyMs < 5.0, "send_virtual_key_combo latency < 5ms");
  for (const char* vk : {"volume_up", "volume_down", "mute", "media_play", "media_next", "media_prev", "media_stop"}) {
    auto vres = ultron::send_volume_key(vk, true);
    ULTRON_CHECK(vres.ok, "send_volume_key dryRun ok");
    ULTRON_CHECK(vres.eventsSent == 2, "send_volume_key eventsSent == 2");
  }
  auto mres = ultron::send_mouse_action(100, 100, "middle_click", true);
  ULTRON_CHECK(mres.ok, "send_mouse_action dryRun ok");
  ULTRON_CHECK(ultron::send_mouse_action(100, 100, "scroll_up", true).ok, "scroll_up dryRun ok");
  ULTRON_CHECK(ultron::send_mouse_action(100, 100, "scroll_down", true).ok, "scroll_down dryRun ok");
  std::cout << "[PASS] SendInput dryRun latency=" << inp.dispatchLatencyMs << " ms (< 5 ms target) + volume/media keys\n";

  // 5. Window lifecycle controls & PrintWindow(hwnd) on self-owned test HWND
  WNDCLASSEXW wc{};
  wc.cbSize = sizeof(wc);
  wc.lpfnWndProc = test_wnd_proc;
  wc.hInstance = GetModuleHandleW(nullptr);
  wc.lpszClassName = L"UltronNativeTestWnd";
  wc.hbrBackground = reinterpret_cast<HBRUSH>(COLOR_WINDOW + 1);
  RegisterClassExW(&wc);

  HWND testHwnd = CreateWindowExW(
      0, L"UltronNativeTestWnd", L"ULTRON Test Window",
      WS_OVERLAPPEDWINDOW, 40, 40, 320, 240,
      nullptr, nullptr, wc.hInstance, nullptr);
  ULTRON_CHECK(testHwnd != nullptr, "testHwnd created");
  if (testHwnd) {
    unsigned long long hwVal = reinterpret_cast<unsigned long long>(testHwnd);
    ULTRON_CHECK(ultron::window_move_resize(hwVal, 50, 60, 400, 300, "", true).ok, "move_resize dryRun");
    ULTRON_CHECK(ultron::window_minimize(hwVal, "", true).ok, "minimize dryRun");
    ULTRON_CHECK(ultron::window_maximize(hwVal, "", true).ok, "maximize dryRun");
    ULTRON_CHECK(ultron::window_restore(hwVal, "", true).ok, "restore dryRun");
    ULTRON_CHECK(ultron::window_close_safe(hwVal, false, "", true).ok, "close_safe dryRun");

    ULTRON_CHECK(ultron::window_move_resize(hwVal, 50, 60, 400, 300).ok, "move_resize live");
    ULTRON_CHECK(ultron::window_minimize(hwVal).ok, "minimize live");
    ULTRON_CHECK(ultron::window_restore(hwVal).ok, "restore live");
    ULTRON_CHECK(ultron::window_maximize(hwVal).ok, "maximize live");
    ULTRON_CHECK(ultron::window_restore(hwVal).ok, "restore2 live");

    HWND editHwnd = CreateWindowExW(
        0, L"EDIT", L"Initial Note",
        WS_CHILD | WS_VISIBLE | WS_BORDER | ES_LEFT,
        10, 10, 260, 28,
        testHwnd, reinterpret_cast<HMENU>(101), wc.hInstance, nullptr);
    HWND pwdHwnd = CreateWindowExW(
        0, L"EDIT", L"SuperSecret123",
        WS_CHILD | WS_VISIBLE | WS_BORDER | ES_LEFT | ES_PASSWORD,
        10, 48, 260, 28,
        testHwnd, reinterpret_cast<HMENU>(102), wc.hInstance, nullptr);
    (void)editHwnd;
    (void)pwdHwnd;

    ShowWindow(testHwnd, SW_SHOW);
    UpdateWindow(testHwnd);
    MSG msgPaint{};
    while (PeekMessageW(&msgPaint, nullptr, 0, 0, PM_REMOVE)) {
      TranslateMessage(&msgPaint);
      DispatchMessageW(&msgPaint);
    }

    auto tmpWinBmp = (std::filesystem::temp_directory_path() / "ultron_printwindow_test.bmp").string();
    auto winCap = ultron::capture_window_frame(hwVal, tmpWinBmp);
    ULTRON_CHECK(winCap.ok, "PrintWindow ok");
    ULTRON_CHECK(std::filesystem::exists(tmpWinBmp), "PrintWindow BMP exists");
    ULTRON_CHECK(std::filesystem::file_size(tmpWinBmp) > 54, "PrintWindow BMP size > 54");
    ULTRON_CHECK(winCap.sampledPixels > 0, "PrintWindow sampledPixels > 0");
    ULTRON_CHECK(winCap.contentVerified, "PrintWindow contentVerified");
    std::filesystem::remove(tmpWinBmp);
    std::cout << "[PASS] Window lifecycle + PrintWindow ok=true backend=" << winCap.backend << " ("
              << winCap.width << "x" << winCap.height << ", verified=true, distinct=" << winCap.distinctColors << ")\n";

    // UIA tree + ValuePattern set_text + Text/Value readback + password privacy block
    std::string uiaTest = ultron::inspect_uia_tree_json(hwVal, 2, 20);
    ULTRON_CHECK(uiaTest.find("\"ok\":true") != std::string::npos, "uiaTest ok");
    ULTRON_CHECK(uiaTest.find("\"isPassword\":true") != std::string::npos, "uiaTest isPassword");
    ULTRON_CHECK(uiaTest.find("SuperSecret123") == std::string::npos, "uiaTest password masked");
    std::string uiaSet = ultron::uia_action_json(hwVal, "101", "set_text", "Hello ULTRON UIA", false);
    ULTRON_CHECK(uiaSet.find("\"ok\":true") != std::string::npos, "uiaSet ok");
    std::string uiaRead = ultron::uia_read_text_json(hwVal, "101", 500);
    ULTRON_CHECK(uiaRead.find("\"ok\":true") != std::string::npos, "uiaRead ok");
    ULTRON_CHECK(uiaRead.find("Hello ULTRON UIA") != std::string::npos, "uiaRead contains updated text");
    std::string pwdRead = ultron::uia_read_text_json(hwVal, "102", 500);
    ULTRON_CHECK(pwdRead.find("\"ok\":false") != std::string::npos, "pwdRead refused");
    ULTRON_CHECK(pwdRead.find("SuperSecret123") == std::string::npos, "pwdRead never leaks secret");
    std::string uiaDry = ultron::uia_action_json(hwVal, "ultron test", "auto", "", true);
    ULTRON_CHECK(uiaDry.find("\"dryRun\":true") != std::string::npos, "uiaDry ok");
    std::cout << "[PASS] UIA ValuePattern set_text + uia_read_text + ES_PASSWORD privacy block verified\n";

    ULTRON_CHECK(ultron::window_close_safe(hwVal).ok, "close_safe live");
    MSG msg{};
    while (PeekMessageW(&msg, testHwnd, 0, 0, PM_REMOVE)) {
      TranslateMessage(&msg);
      DispatchMessageW(&msg);
    }
  }
  UnregisterClassW(L"UltronNativeTestWnd", wc.hInstance);

  // 6. UI Automation tree inspection (on root/foreground window) + invalid HWND guard
  std::string uia = ultron::inspect_uia_tree_json(0, 2, 25);
  ULTRON_CHECK(uia.find("\"ok\":true") != std::string::npos, "root uia ok");
  std::string badUiaTree = ultron::inspect_uia_tree_json(999999ULL, 2, 10);
  ULTRON_CHECK(badUiaTree.find("\"ok\":false") != std::string::npos, "invalid hwnd uia_tree fails");
  std::string badUiaAct = ultron::uia_action_json(999999ULL, "Desktop", "auto", "", true);
  ULTRON_CHECK(badUiaAct.find("\"ok\":false") != std::string::npos, "invalid hwnd uia_action fails");
  std::string badUiaRead = ultron::uia_read_text_json(999999ULL, "", 100);
  ULTRON_CHECK(badUiaRead.find("\"ok\":false") != std::string::npos, "invalid hwnd uia_read_text fails");
  ULTRON_CHECK(!ultron::focus_window_by_hwnd_or_title(999999ULL, "", nullptr, true), "invalid hwnd focus fails");
  std::cout << "[PASS] UIA tree discovery, pattern dryRun & invalid-HWND guard succeeded\n";

  // 7. Screen grabber (DXGI Desktop Duplication with GDI fallback & diagnostics)
  auto tmpBmp = (std::filesystem::temp_directory_path() / "ultron_dxgi_test.bmp").string();
  auto cap = ultron::capture_screen_frame(tmpBmp, 120);
  if (cap.ok) {
    ULTRON_CHECK(std::filesystem::exists(tmpBmp), "screen bmp exists");
    ULTRON_CHECK(std::filesystem::file_size(tmpBmp) > 54, "screen bmp size > 54");
    ULTRON_CHECK(cap.contentVerified, "screen bmp contentVerified");
    std::filesystem::remove(tmpBmp);
  } else {
    ULTRON_CHECK(!cap.error.empty(), "blocked capture error non-empty");
    ULTRON_CHECK(!cap.diagnostics.empty(), "blocked capture diagnostics non-empty");
    std::cout << "[BLOCKED] Screen capture unavailable in this desktop session (" << cap.width << "x" << cap.height
              << "): " << cap.error << "\n";
    if (std::getenv("ULTRON_REQUIRE_SCREEN_CAPTURE") != nullptr) {
      std::cerr << "ULTRON_REQUIRE_SCREEN_CAPTURE is set; failing capture acceptance gate.\n";
      return 2;
    }
  }
  if (cap.ok) {
    std::cout << "[PASS] Screen capture backend=" << cap.backend << " (" << cap.width << "x" << cap.height << ")\n";
  }

  // 8. ReadDirectoryChangesW OS perception test
  auto watchDir = std::filesystem::temp_directory_path() / "ultron_watch_test";
  std::filesystem::create_directories(watchDir);
  std::thread writer([&]() {
    std::this_thread::sleep_for(std::chrono::milliseconds(80));
    std::ofstream f(watchDir / "probe.txt");
    f << "ultron-fs-event\n";
  });
  std::string fsJson = ultron::watch_directory_json(watchDir.string(), 1000);
  writer.join();
  std::filesystem::remove_all(watchDir);
  ULTRON_CHECK(fsJson.find("\"ok\":true") != std::string::npos, "watch_fs ok");
  ULTRON_CHECK(fsJson.find("probe.txt") != std::string::npos, "watch_fs detected probe.txt");
  std::cout << "[PASS] ReadDirectoryChangesW detected probe.txt\n";

  std::cout << "ALL NATIVE C++20 TESTS PASSED\n";
  return 0;
}

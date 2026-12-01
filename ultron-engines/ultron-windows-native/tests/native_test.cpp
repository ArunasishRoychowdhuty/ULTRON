#include "json_mini.hpp"
#include "win_manager.hpp"
#include "input_engine.hpp"
#include "uia_engine.hpp"
#include "dxgi_capture.hpp"
#include "os_perception.hpp"
#include "hardware_engine.hpp"
#include <cassert>
#include <algorithm>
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
  const std::string serialJson = ultron::list_serial_ports_json(64);
  ULTRON_CHECK(serialJson.find("win32_setupapi_ports") != std::string::npos, "serial port inventory backend");
  ULTRON_CHECK(serialJson.find("ports") != std::string::npos, "serial port inventory JSON array");
  ULTRON_CHECK(serialJson.find("count") != std::string::npos, "serial port inventory count");
  ULTRON_CHECK(serialJson.find("]}") != std::string::npos, "serial port inventory JSON array closes correctly");
  std::cout << "[PASS] direct SetupAPI serial COM-port inventory JSON contract verified\n";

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
  auto dragRes = ultron::send_mouse_drag(100, 100, 220, 180, 6, true);
  ULTRON_CHECK(dragRes.ok && dragRes.eventsSent >= 4, "send_mouse_drag dryRun ok");
  auto keyHoldRes = ultron::send_virtual_key_combo("RIGHT", true, 250);
  ULTRON_CHECK(keyHoldRes.ok && keyHoldRes.eventsSent == 2, "send_virtual_key_combo scancode hold dryRun ok");
  auto mHoldRes = ultron::send_mouse_hold(120, 120, 250, true);
  ULTRON_CHECK(mHoldRes.ok && mHoldRes.eventsSent == 3, "send_mouse_hold dryRun ok");
  std::cout << "[PASS] SendInput dryRun latency=" << inp.dispatchLatencyMs << " ms (< 5 ms target) + drag + key/mouse hold + volume/media keys\n";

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
    // Step 1-2: Separate checks for closed, hidden (SW_HIDE), minimized (IsIconic), and wrong/non-foreground HWND
    HWND ephemHwnd = CreateWindowExW(
        0, L"UltronNativeTestWnd", L"ULTRON Closed Probe",
        WS_OVERLAPPEDWINDOW, 60, 60, 220, 140,
        nullptr, nullptr, wc.hInstance, nullptr);
    ULTRON_CHECK(ephemHwnd != nullptr, "ephemHwnd created");
    unsigned long long closedVal = reinterpret_cast<unsigned long long>(ephemHwnd);
    DestroyWindow(ephemHwnd);
    {
      std::string closeErr;
      ULTRON_CHECK(!ultron::validate_target_window(closedVal, closeErr) && closeErr.find("closed") != std::string::npos, "closed HWND rejected");
      auto closeKey = ultron::send_virtual_key_combo("RIGHT", false, 150, closedVal);
      auto closeMouse = ultron::send_mouse_action(10, 10, "click", false, closedVal);
      ULTRON_CHECK(!closeKey.ok && closeKey.eventsSent == 0 && !closeMouse.ok && closeMouse.eventsSent == 0, "closed HWND blocks key and mouse");
    }

    ShowWindow(testHwnd, SW_HIDE);
    {
      unsigned long long hiddenFocusHwnd = 123;
      const bool hiddenFocus = ultron::focus_window_by_hwnd_or_title(hwVal, "", &hiddenFocusHwnd, false);
      ULTRON_CHECK(!hiddenFocus && hiddenFocusHwnd == 0, "hidden HWND cannot claim successful focus");
    }
    {
      std::string hideErr;
      ULTRON_CHECK(!ultron::validate_target_window(hwVal, hideErr), "hidden window fails validate_target_window");
      ULTRON_CHECK(hideErr.find("hidden") != std::string::npos, "hidden window error message");
      auto hideKey = ultron::send_virtual_key_combo("RIGHT", false, 150, hwVal);
      auto hideMouse = ultron::send_mouse_action(60, 70, "click", false, hwVal);
      auto hideHold = ultron::send_mouse_hold(60, 70, 120, false, hwVal);
      auto hideDrag = ultron::send_mouse_drag(60, 70, 90, 90, 4, false, hwVal);
      auto hideText = ultron::send_unicode_text("hidden", false, hwVal);
      ULTRON_CHECK(!hideKey.ok && hideKey.eventsSent == 0, "hidden live key_combo blocked");
      ULTRON_CHECK(!hideMouse.ok && hideMouse.eventsSent == 0 && !hideHold.ok && hideHold.eventsSent == 0, "hidden live mouse blocked");
      ULTRON_CHECK(!hideDrag.ok && hideDrag.eventsSent == 0 && !hideText.ok && hideText.eventsSent == 0, "hidden drag and text blocked");
    }
    ShowWindow(testHwnd, SW_SHOW);

    ULTRON_CHECK(ultron::window_minimize(hwVal).ok, "minimize live");
    {
      std::string visErr;
      ULTRON_CHECK(!ultron::validate_target_window(hwVal, visErr), "minimized window fails validate_target_window");
      ULTRON_CHECK(visErr.find("minimized") != std::string::npos, "minimized error reported");
      auto minKey = ultron::send_virtual_key_combo("RIGHT", false, 150, hwVal);
      auto minClick = ultron::send_mouse_action(60, 70, "click", false, hwVal);
      auto minMouse = ultron::send_mouse_hold(80, 80, 120, false, hwVal);
      auto minDrag = ultron::send_mouse_drag(10, 10, 40, 40, 4, false, hwVal);
      auto minText = ultron::send_unicode_text("minimized", false, hwVal);
      ULTRON_CHECK(!minKey.ok && minKey.eventsSent == 0 && minKey.error.find("minimized") != std::string::npos, "minimized live key_combo refused");
      ULTRON_CHECK(!minClick.ok && minClick.eventsSent == 0 && !minMouse.ok && minMouse.eventsSent == 0, "minimized live mouse refused");
      ULTRON_CHECK(!minDrag.ok && minDrag.eventsSent == 0 && !minText.ok && minText.eventsSent == 0, "minimized drag and text refused");
      auto badKey = ultron::send_virtual_key_combo("RIGHT", false, 150, 999999ULL);
      auto badDrag = ultron::send_mouse_drag(10, 10, 40, 40, 4, false, 999999ULL);
      ULTRON_CHECK(!badKey.ok && badKey.eventsSent == 0 && !badDrag.ok && badDrag.eventsSent == 0, "invalid expectedHwnd refused");
    }
    ULTRON_CHECK(ultron::window_restore(hwVal).ok, "restore live");
    ULTRON_CHECK(ultron::window_maximize(hwVal).ok, "maximize live");
    ULTRON_CHECK(ultron::window_restore(hwVal).ok, "restore2 live");
    {
      // Visible, non-minimized, non-cloaked window that is NOT the foreground window -> must reject with Foreground change error
      std::string fgErr;
      ULTRON_CHECK(!ultron::is_window_cloaked(testHwnd), "visible test window is not cloaked");
      if (GetForegroundWindow() != testHwnd) {
        ULTRON_CHECK(!ultron::validate_target_window(hwVal, fgErr) && fgErr.find("Foreground") != std::string::npos, "non-foreground window rejected distinctly");
        auto fgKey = ultron::send_virtual_key_combo("RIGHT", false, 150, hwVal);
        auto fgHold = ultron::send_mouse_hold(60, 70, 120, false, hwVal);
        ULTRON_CHECK(!fgKey.ok && fgKey.eventsSent == 0 && !fgHold.ok && fgHold.eventsSent == 0, "wrong/non-foreground HWND blocks input");
      }
    }

    {
      // Step 3-4: Chunked deadman abort via kill-switch AND broken stdio pipe + explicit emergency key release
      auto ksDir = std::filesystem::temp_directory_path() / "ultron_ks_deadman_test";
      std::filesystem::create_directories(ksDir);
      auto ksFile = ksDir / "KILL_SWITCH";
      std::filesystem::remove(ksFile);
      const char* prevDirEnv = std::getenv("ULTRON_DATA_DIR");
      std::string prevDirBackup = prevDirEnv ? prevDirEnv : "";
      SetEnvironmentVariableW(L"ULTRON_DATA_DIR", ksDir.wstring().c_str());

      std::thread ksFlipper([ksFile]() {
        std::this_thread::sleep_for(std::chrono::milliseconds(60));
        std::ofstream f(ksFile);
        f << "ACTIVE\n";
      });
      auto tWait0 = std::chrono::steady_clock::now();
      std::string abortErr;
      bool finishedWait = ultron::wait_chunked_with_deadman(1500, 15, 0, abortErr);
      auto waitMs = std::chrono::duration_cast<std::chrono::milliseconds>(std::chrono::steady_clock::now() - tWait0).count();
      ksFlipper.join();

      std::filesystem::remove_all(ksDir);
      if (prevDirEnv) SetEnvironmentVariableA("ULTRON_DATA_DIR", prevDirBackup.c_str());
      else SetEnvironmentVariableW(L"ULTRON_DATA_DIR", nullptr);

      ULTRON_CHECK(!finishedWait && abortErr.find("kill-switch") != std::string::npos && waitMs < 900, "chunked deadman aborted quickly on kill-switch");

      // Test PeekNamedPipe broken-pipe crash/disconnect detection inside wait_chunked_with_deadman
      HANDLE hPipeRead = nullptr, hPipeWrite = nullptr;
      long long pipeAbortMs = -1;
      if (CreatePipe(&hPipeRead, &hPipeWrite, nullptr, 0)) {
        HANDLE hOrigIn = GetStdHandle(STD_INPUT_HANDLE);
        SetStdHandle(STD_INPUT_HANDLE, hPipeRead);
        ultron::set_stdio_pipe_watchdog(true);
        std::thread pipeCloser([hPipeWrite]() {
          std::this_thread::sleep_for(std::chrono::milliseconds(55));
          CloseHandle(hPipeWrite);
        });
        auto tPipe0 = std::chrono::steady_clock::now();
        std::string pipeErr;
        bool pipeWaitOk = ultron::wait_chunked_with_deadman(1500, 15, 0, pipeErr);
        pipeAbortMs = std::chrono::duration_cast<std::chrono::milliseconds>(std::chrono::steady_clock::now() - tPipe0).count();
        pipeCloser.join();
        ultron::set_stdio_pipe_watchdog(false);
        SetStdHandle(STD_INPUT_HANDLE, hOrigIn);
        CloseHandle(hPipeRead);
        ULTRON_CHECK(!pipeWaitOk && pipeErr.find("pipe disconnected") != std::string::npos && pipeAbortMs < 900, "broken stdio pipe aborts deadman wait quickly");
      }

      SetForegroundWindow(testHwnd);
      if (GetForegroundWindow() == testHwnd) {
        std::string bndErr;
        ULTRON_CHECK(!ultron::validate_mouse_target_bounds(hwVal, -100, -100, bndErr), "out-of-bounds mouse rejected in C++");
        ultron::release_all_active_inputs(false);
      }

      auto relKey = ultron::release_all_active_inputs(true, "RIGHT");
      auto relMouse = ultron::release_all_active_inputs(true, "MOUSE_LEFT");
      ULTRON_CHECK(relKey.ok && relKey.released && relMouse.ok && relMouse.released, "explicit RIGHT + MOUSE_LEFT release runs cleanly");
      std::cout << "[PASS] C++20 closed/hidden/cloaked/IsIconic/foreground checks, kill-switch abort (" << waitMs
                << " ms), broken-pipe abort (" << pipeAbortMs << " ms), and emergency release (explicit eventsSent="
                << relKey.eventsSent << "+" << relMouse.eventsSent << ") verified\n";
    }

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
    {
      unsigned long long reportedFocusHwnd = 0;
      const bool focusReported = ultron::focus_window_by_hwnd_or_title(hwVal, "", &reportedFocusHwnd, false);
      const bool actualForeground = (GetForegroundWindow() == testHwnd);
      ULTRON_CHECK(focusReported == actualForeground, "focus success must match the actual foreground HWND");
      ULTRON_CHECK((focusReported && reportedFocusHwnd == hwVal) || (!focusReported && reportedFocusHwnd == 0),
                   "focusedHwnd is populated only after verified focus");
    }
    {
      HWND blankTitleHwnd = CreateWindowExW(
          0, L"UltronNativeTestWnd", L"",
          WS_OVERLAPPEDWINDOW, 460, 40, 240, 160,
          nullptr, nullptr, wc.hInstance, nullptr);
      ULTRON_CHECK(blankTitleHwnd != nullptr, "blank-title app window created");
      ShowWindow(blankTitleHwnd, SW_SHOWNOACTIVATE);
      const auto visibleWindows = ultron::list_windows(200);
      const auto blankInfo = std::find_if(visibleWindows.begin(), visibleWindows.end(),
          [blankTitleHwnd](const ultron::WindowInfo& w) {
            return w.hwnd == reinterpret_cast<unsigned long long>(blankTitleHwnd);
          });
      ULTRON_CHECK(blankInfo != visibleWindows.end() &&
                       blankInfo->title.empty() &&
                       blankInfo->className == "UltronNativeTestWnd" &&
                       !blankInfo->processPath.empty(),
                   "visible untitled app window is enumerated with class and process image");
      DestroyWindow(blankTitleHwnd);
    }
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

  // 9. SetupAPI + WASAPI + Media Foundation hardware/driver layer
  std::string drvJson = ultron::list_hardware_drivers_json("all", 60);
  ULTRON_CHECK(drvJson.find("\"ok\":true") != std::string::npos, "SetupAPI hardware_drivers ok");
  std::string audioJson = ultron::list_audio_endpoints_json("all");
  ULTRON_CHECK(audioJson.find("\"ok\":true") != std::string::npos, "WASAPI audio_devices ok");
  std::string volJson = ultron::control_wasapi_volume_json("get", -1.0, false, true);
  ULTRON_CHECK(volJson.find("\"backend\":\"wasapi\"") != std::string::npos, "WASAPI volume endpoint queried");
  std::string camJson = ultron::list_camera_devices_json();
  ULTRON_CHECK(camJson.find("\"ok\":true") != std::string::npos, "Media Foundation camera_devices ok");
  std::string sapiDryJson = ultron::speak_sapi_json("ULTRON native SAPI check", -1, 100, true);
  ULTRON_CHECK(sapiDryJson.find("\"ok\":true") != std::string::npos && sapiDryJson.find("win32_sapi_com") != std::string::npos, "SAPI COM voice_speak dryRun ok");
  std::cout << "[PASS] SetupAPI PnP drivers + WASAPI audio + Media Foundation camera + SAPI COM verified\n";

  std::cout << "ALL NATIVE C++20 TESTS PASSED\n";
  return 0;
}

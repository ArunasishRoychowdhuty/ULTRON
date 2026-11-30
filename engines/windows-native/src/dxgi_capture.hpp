#pragma once
#include <string>

namespace ultron {

struct ScreenCaptureResult {
  bool ok = false;
  std::string backend;
  unsigned long long hwnd = 0;
  int width = 0;
  int height = 0;
  int dirtyRects = 0;
  int sampledPixels = 0;
  int nonBlackPixels = 0;
  int distinctColors = 0;
  double meanLuma = 0.0;
  bool contentVerified = false;
  double durationMs = 0.0;
  std::string outputPath;
  std::string diagnostics;
  std::string error;
};

ScreenCaptureResult capture_screen_frame(const std::string& outputBmpPath = "", int timeoutMs = 150, unsigned long long hwndValue = 0);
ScreenCaptureResult capture_window_frame(unsigned long long hwndValue, const std::string& outputBmpPath = "");
std::string capture_result_to_json(const ScreenCaptureResult& r);

}  // namespace ultron

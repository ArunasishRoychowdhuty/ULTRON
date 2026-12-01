#pragma once
#include <string>

namespace ultron {

struct InputDispatchResult {
  bool ok = false;
  bool dryRun = false;
  bool aborted = false;
  bool released = false;
  unsigned int eventsSent = 0;
  double dispatchLatencyMs = 0.0;
  std::string error;
};

bool validate_target_window(unsigned long long expectedHwnd, std::string& error);
bool validate_mouse_target_bounds(unsigned long long expectedHwnd, int x, int y, std::string& error);
bool wait_chunked_with_deadman(int totalMs, int chunkMs, unsigned long long expectedHwnd, std::string& abortReason);
InputDispatchResult release_all_active_inputs(bool sweepStuckGameKeys = false, const std::string& explicitTarget = "");
void set_stdio_pipe_watchdog(bool enabled);
void install_input_failsafe_handlers();

InputDispatchResult send_unicode_text(const std::string& utf8Text, bool dryRun = false, unsigned long long expectedHwnd = 0);
InputDispatchResult send_virtual_key_combo(const std::string& combo, bool dryRun = false, int durationMs = 0, unsigned long long expectedHwnd = 0);
InputDispatchResult send_mouse_action(int x, int y, const std::string& action, bool dryRun = false, unsigned long long expectedHwnd = 0);
InputDispatchResult send_mouse_drag(int x1, int y1, int x2, int y2, int steps = 8, bool dryRun = false, unsigned long long expectedHwnd = 0);
InputDispatchResult send_mouse_hold(int x, int y, int durationMs = 300, bool dryRun = false, unsigned long long expectedHwnd = 0);
// Volume / mute / media key shortcuts
InputDispatchResult send_volume_key(const std::string& key, bool dryRun = false);
std::string input_result_to_json(const InputDispatchResult& res);

}  // namespace ultron

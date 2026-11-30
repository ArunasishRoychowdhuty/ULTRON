#pragma once
#include <string>

namespace ultron {

struct InputDispatchResult {
  bool ok = false;
  bool dryRun = false;
  unsigned int eventsSent = 0;
  double dispatchLatencyMs = 0.0;
  std::string error;
};

InputDispatchResult send_unicode_text(const std::string& utf8Text, bool dryRun = false);
InputDispatchResult send_virtual_key_combo(const std::string& combo, bool dryRun = false);
InputDispatchResult send_mouse_action(int x, int y, const std::string& action, bool dryRun = false);
// Volume / mute / media key shortcuts
InputDispatchResult send_volume_key(const std::string& key, bool dryRun = false);
std::string input_result_to_json(const InputDispatchResult& res);

}  // namespace ultron

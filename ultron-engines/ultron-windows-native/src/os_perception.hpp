#pragma once
#include <string>

namespace ultron {

std::string read_clipboard_json();
std::string watch_directory_json(const std::string& dirPath, int durationMs = 500);

}  // namespace ultron

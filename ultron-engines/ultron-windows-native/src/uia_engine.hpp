#pragma once
#include <string>

namespace ultron {

std::string inspect_uia_tree_json(unsigned long long hwndValue = 0, int maxDepth = 3, int maxNodes = 60);
std::string uia_read_text_json(unsigned long long hwndValue = 0, const std::string& targetNameOrId = "", int maxChars = 4000);
std::string invoke_uia_element_json(unsigned long long hwndValue, const std::string& targetNameOrId);
std::string uia_action_json(
    unsigned long long hwndValue,
    const std::string& targetNameOrId,
    const std::string& action = "auto",
    const std::string& value = "",
    bool dryRun = false);

}  // namespace ultron

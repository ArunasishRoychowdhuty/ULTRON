#pragma once
#include <windows.h>
#include <string>
#include <vector>
#include <sstream>
#include <iomanip>
#include <cctype>
#include <cstdlib>

namespace ultron {

inline std::string wide_to_utf8(const std::wstring& w) {
  if (w.empty()) return {};
  int needed = WideCharToMultiByte(CP_UTF8, 0, w.data(), static_cast<int>(w.size()), nullptr, 0, nullptr, nullptr);
  if (needed <= 0) return {};
  std::string out(static_cast<size_t>(needed), '\0');
  WideCharToMultiByte(CP_UTF8, 0, w.data(), static_cast<int>(w.size()), out.data(), needed, nullptr, nullptr);
  return out;
}

inline std::wstring utf8_to_wide(const std::string& s) {
  if (s.empty()) return {};
  int needed = MultiByteToWideChar(CP_UTF8, 0, s.data(), static_cast<int>(s.size()), nullptr, 0);
  if (needed <= 0) return {};
  std::wstring out(static_cast<size_t>(needed), L'\0');
  MultiByteToWideChar(CP_UTF8, 0, s.data(), static_cast<int>(s.size()), out.data(), needed);
  return out;
}

inline std::string json_escape(const std::string& s) {
  std::ostringstream o;
  o << '"';
  for (unsigned char c : s) {
    switch (c) {
      case '"': o << "\\\""; break;
      case '\\': o << "\\\\"; break;
      case '\b': o << "\\b"; break;
      case '\f': o << "\\f"; break;
      case '\n': o << "\\n"; break;
      case '\r': o << "\\r"; break;
      case '\t': o << "\\t"; break;
      default:
        if (c < 0x20) {
          o << "\\u" << std::hex << std::setw(4) << std::setfill('0') << static_cast<int>(c) << std::dec;
        } else {
          o << static_cast<char>(c);
        }
    }
  }
  o << '"';
  return o.str();
}

inline bool is_kill_switch_active() {
  wchar_t buf[MAX_PATH] = {};
  DWORD n = GetEnvironmentVariableW(L"ULTRON_DATA_DIR", buf, MAX_PATH);
  std::wstring dir;
  if (n > 0 && n < MAX_PATH) {
    dir = buf;
  } else {
    n = GetEnvironmentVariableW(L"LOCALAPPDATA", buf, MAX_PATH);
    if (n > 0 && n < MAX_PATH) {
      dir = std::wstring(buf) + L"\\ULTRON";
    }
  }
  if (dir.empty()) return false;
  std::wstring ks = dir + L"\\KILL_SWITCH";
  DWORD attrs = GetFileAttributesW(ks.c_str());
  return attrs != INVALID_FILE_ATTRIBUTES;
}

namespace detail {

inline bool parse_hex4(const std::string& s, size_t pos, unsigned int& out) {
  if (pos + 4 > s.size()) return false;
  unsigned int val = 0;
  for (size_t i = 0; i < 4; ++i) {
    char c = s[pos + i];
    val <<= 4;
    if (c >= '0' && c <= '9') val |= static_cast<unsigned int>(c - '0');
    else if (c >= 'a' && c <= 'f') val |= static_cast<unsigned int>(c - 'a' + 10);
    else if (c >= 'A' && c <= 'F') val |= static_cast<unsigned int>(c - 'A' + 10);
    else return false;
  }
  out = val;
  return true;
}

inline void append_utf8_codepoint(std::string& out, unsigned int cp) {
  if (cp <= 0x7F) {
    out.push_back(static_cast<char>(cp));
  } else if (cp <= 0x7FF) {
    out.push_back(static_cast<char>(0xC0 | ((cp >> 6) & 0x1F)));
    out.push_back(static_cast<char>(0x80 | (cp & 0x3F)));
  } else if (cp <= 0xFFFF) {
    out.push_back(static_cast<char>(0xE0 | ((cp >> 12) & 0x0F)));
    out.push_back(static_cast<char>(0x80 | ((cp >> 6) & 0x3F)));
    out.push_back(static_cast<char>(0x80 | (cp & 0x3F)));
  } else if (cp <= 0x10FFFF) {
    out.push_back(static_cast<char>(0xF0 | ((cp >> 18) & 0x07)));
    out.push_back(static_cast<char>(0x80 | ((cp >> 12) & 0x3F)));
    out.push_back(static_cast<char>(0x80 | ((cp >> 6) & 0x3F)));
    out.push_back(static_cast<char>(0x80 | (cp & 0x3F)));
  }
}

inline size_t find_json_value_pos(const std::string& json, const std::string& key) {
  size_t i = 0;
  int depth = 0;
  while (i < json.size()) {
    char c = json[i];
    if (c == '{' || c == '[') {
      depth++;
      i++;
      continue;
    }
    if (c == '}' || c == ']') {
      depth--;
      i++;
      continue;
    }
    if (c == '"') {
      size_t start = i + 1;
      i++;
      std::string token;
      while (i < json.size()) {
        char sc = json[i++];
        if (sc == '"') break;
        if (sc == '\\' && i < json.size()) {
          token.push_back(json[i++]);
        } else {
          token.push_back(sc);
        }
      }
      size_t afterQuote = i;
      while (afterQuote < json.size() && std::isspace(static_cast<unsigned char>(json[afterQuote]))) afterQuote++;
      if (depth == 1 && afterQuote < json.size() && json[afterQuote] == ':' && token == key) {
        size_t valPos = afterQuote + 1;
        while (valPos < json.size() && std::isspace(static_cast<unsigned char>(json[valPos]))) valPos++;
        return valPos;
      }
      (void)start;
      continue;
    }
    i++;
  }
  return std::string::npos;
}

}  // namespace detail

// Lightweight key lookup for flat JSON objects (used by --stdio line protocol)
inline std::string extract_json_string(const std::string& json, const std::string& key, const std::string& fallback = "") {
  size_t pos = detail::find_json_value_pos(json, key);
  if (pos == std::string::npos || pos >= json.size() || json[pos] != '"') return fallback;
  pos++;
  std::string out;
  while (pos < json.size()) {
    char c = json[pos++];
    if (c == '"') break;
    if (c == '\\' && pos < json.size()) {
      char esc = json[pos++];
      switch (esc) {
        case '"': out.push_back('"'); break;
        case '\\': out.push_back('\\'); break;
        case '/': out.push_back('/'); break;
        case 'b': out.push_back('\b'); break;
        case 'f': out.push_back('\f'); break;
        case 'n': out.push_back('\n'); break;
        case 'r': out.push_back('\r'); break;
        case 't': out.push_back('\t'); break;
        case 'u': {
          unsigned int cp = 0;
          if (detail::parse_hex4(json, pos, cp)) {
            pos += 4;
            if (cp >= 0xD800 && cp <= 0xDBFF && pos + 6 <= json.size() && json[pos] == '\\' && json[pos + 1] == 'u') {
              unsigned int low = 0;
              if (detail::parse_hex4(json, pos + 2, low) && low >= 0xDC00 && low <= 0xDFFF) {
                pos += 6;
                cp = 0x10000 + (((cp - 0xD800) << 10) | (low - 0xDC00));
              }
            }
            detail::append_utf8_codepoint(out, cp);
          }
          break;
        }
        default: out.push_back(esc); break;
      }
    } else {
      out.push_back(c);
    }
  }
  return out;
}

inline bool is_json_delimiter(const std::string& json, size_t idx) {
  if (idx >= json.size()) return true;
  const char c = json[idx];
  return c == ',' || c == '}' || c == ']' || c == ' ' || c == '\t' || c == '\r' || c == '\n';
}

inline long long extract_json_int(const std::string& json, const std::string& key, long long fallback = 0) {
  size_t pos = detail::find_json_value_pos(json, key);
  if (pos == std::string::npos || pos >= json.size()) return fallback;
  char* endPtr = nullptr;
  long long v = std::strtoll(json.c_str() + pos, &endPtr, 10);
  if (endPtr == json.c_str() + pos || !is_json_delimiter(json, static_cast<size_t>(endPtr - json.c_str()))) return fallback;
  return v;
}

inline unsigned long long extract_json_uint64(const std::string& json, const std::string& key, unsigned long long fallback = 0) {
  size_t pos = detail::find_json_value_pos(json, key);
  if (pos == std::string::npos || pos >= json.size()) return fallback;
  if (json[pos] == '-') return fallback;
  char* endPtr = nullptr;
  unsigned long long v = std::strtoull(json.c_str() + pos, &endPtr, 10);
  if (endPtr == json.c_str() + pos || !is_json_delimiter(json, static_cast<size_t>(endPtr - json.c_str()))) return fallback;
  return v;
}

inline bool extract_json_bool(const std::string& json, const std::string& key, bool fallback = false) {
  size_t pos = detail::find_json_value_pos(json, key);
  if (pos == std::string::npos || pos >= json.size()) return fallback;
  if (json.compare(pos, 4, "true") == 0 && is_json_delimiter(json, pos + 4)) return true;
  if (json.compare(pos, 5, "false") == 0 && is_json_delimiter(json, pos + 5)) return false;
  return fallback;
}

}  // namespace ultron

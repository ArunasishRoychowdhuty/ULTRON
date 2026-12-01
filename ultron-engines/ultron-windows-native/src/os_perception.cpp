#include "os_perception.hpp"
#include "json_mini.hpp"
#include <windows.h>
#include <sstream>
#include <vector>

namespace ultron {

std::string read_clipboard_json() {
  if (!OpenClipboard(nullptr)) {
    return "{\"ok\":false,\"text\":\"\",\"error\":\"Clipboard busy or unavailable\"}";
  }
  std::string text;
  if (IsClipboardFormatAvailable(CF_UNICODETEXT)) {
    HANDLE hData = GetClipboardData(CF_UNICODETEXT);
    if (hData) {
      const wchar_t* psz = static_cast<const wchar_t*>(GlobalLock(hData));
      if (psz) {
        std::wstring w(psz);
        if (w.size() > 8000) w.resize(8000);
        text = wide_to_utf8(w);
        GlobalUnlock(hData);
      }
    }
  }
  CloseClipboard();
  std::ostringstream o;
  o << "{\"ok\":true,\"length\":" << text.size() << ",\"text\":" << json_escape(text) << "}";
  return o.str();
}

std::string watch_directory_json(const std::string& dirPath, int durationMs) {
  std::wstring wdir = utf8_to_wide(dirPath);
  HANDLE hDir = CreateFileW(
      wdir.c_str(),
      FILE_LIST_DIRECTORY,
      FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
      nullptr,
      OPEN_EXISTING,
      FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OVERLAPPED,
      nullptr);
  if (hDir == INVALID_HANDLE_VALUE) {
    return "{\"ok\":false,\"events\":[],\"error\":\"Unable to open directory for ReadDirectoryChangesW\"}";
  }

  HANDLE hEvent = CreateEventW(nullptr, TRUE, FALSE, nullptr);
  OVERLAPPED ov{};
  ov.hEvent = hEvent;
  std::vector<BYTE> buffer(16384);
  DWORD bytes = 0;

  BOOL started = ReadDirectoryChangesW(
      hDir,
      buffer.data(),
      static_cast<DWORD>(buffer.size()),
      TRUE,
      FILE_NOTIFY_CHANGE_FILE_NAME | FILE_NOTIFY_CHANGE_DIR_NAME | FILE_NOTIFY_CHANGE_LAST_WRITE,
      &bytes,
      &ov,
      nullptr);

  std::ostringstream evJson;
  evJson << "[";
  int count = 0;
  if (started) {
    DWORD waitRes = WaitForSingleObject(hEvent, static_cast<DWORD>(durationMs > 0 ? durationMs : 250));
    if (waitRes == WAIT_OBJECT_0 && GetOverlappedResult(hDir, &ov, &bytes, FALSE) && bytes > 0) {
      size_t offset = 0;
      while (offset < bytes) {
        auto* fni = reinterpret_cast<FILE_NOTIFY_INFORMATION*>(buffer.data() + offset);
        std::wstring fname(fni->FileName, fni->FileNameLength / sizeof(wchar_t));
        const char* actionStr = "modified";
        if (fni->Action == FILE_ACTION_ADDED) actionStr = "added";
        else if (fni->Action == FILE_ACTION_REMOVED) actionStr = "removed";
        else if (fni->Action == FILE_ACTION_RENAMED_OLD_NAME) actionStr = "renamed_old";
        else if (fni->Action == FILE_ACTION_RENAMED_NEW_NAME) actionStr = "renamed_new";
        if (count++) evJson << ",";
        evJson << "{\"action\":" << json_escape(actionStr) << ",\"path\":" << json_escape(wide_to_utf8(fname)) << "}";
        if (fni->NextEntryOffset == 0) break;
        offset += fni->NextEntryOffset;
      }
    } else {
      CancelIoEx(hDir, &ov);
    }
  }
  evJson << "]";

  CloseHandle(hEvent);
  CloseHandle(hDir);

  std::ostringstream o;
  o << "{\"ok\":true,\"directory\":" << json_escape(dirPath) << ",\"eventCount\":" << count << ",\"events\":" << evJson.str() << "}";
  return o.str();
}

}  // namespace ultron

#include "uia_engine.hpp"
#include "input_engine.hpp"
#include "json_mini.hpp"
#include <windows.h>
#include <ole2.h>  // UI Automation interfaces inherit from COM's IUnknown.
#include <uiautomation.h>
#include <oleauto.h>
#include <sstream>
#include <vector>
#include <queue>
#include <chrono>
#include <iomanip>
#include <algorithm>

namespace ultron {

namespace {

struct ComScope {
  HRESULT hr = E_FAIL;
  ComScope() { hr = CoInitializeEx(nullptr, COINIT_MULTITHREADED); }
  ~ComScope() {
    if (SUCCEEDED(hr)) CoUninitialize();
  }
};

std::string bstr_to_utf8(BSTR b) {
  if (!b) return "";
  std::wstring w(b, SysStringLen(b));
  return wide_to_utf8(w);
}

std::wstring to_lower_wide(std::wstring s) {
  if (!s.empty()) {
    CharLowerBuffW(s.data(), static_cast<DWORD>(s.size()));
  }
  return s;
}

std::string control_type_label(CONTROLTYPEID id) {
  switch (id) {
    case UIA_ButtonControlTypeId: return "Button";
    case UIA_CheckBoxControlTypeId: return "CheckBox";
    case UIA_ComboBoxControlTypeId: return "ComboBox";
    case UIA_EditControlTypeId: return "Edit";
    case UIA_HyperlinkControlTypeId: return "Hyperlink";
    case UIA_ImageControlTypeId: return "Image";
    case UIA_ListItemControlTypeId: return "ListItem";
    case UIA_ListControlTypeId: return "List";
    case UIA_MenuControlTypeId: return "Menu";
    case UIA_MenuBarControlTypeId: return "MenuBar";
    case UIA_MenuItemControlTypeId: return "MenuItem";
    case UIA_PaneControlTypeId: return "Pane";
    case UIA_ProgressBarControlTypeId: return "ProgressBar";
    case UIA_RadioButtonControlTypeId: return "RadioButton";
    case UIA_ScrollBarControlTypeId: return "ScrollBar";
    case UIA_SliderControlTypeId: return "Slider";
    case UIA_SpinnerControlTypeId: return "Spinner";
    case UIA_StatusBarControlTypeId: return "StatusBar";
    case UIA_TabControlTypeId: return "Tab";
    case UIA_TabItemControlTypeId: return "TabItem";
    case UIA_TextControlTypeId: return "Text";
    case UIA_TitleBarControlTypeId: return "TitleBar";
    case UIA_ToolBarControlTypeId: return "ToolBar";
    case UIA_TreeControlTypeId: return "Tree";
    case UIA_TreeItemControlTypeId: return "TreeItem";
    case UIA_CustomControlTypeId: return "Custom";
    case UIA_GroupControlTypeId: return "Group";
    case UIA_HeaderControlTypeId: return "Header";
    case UIA_SplitButtonControlTypeId: return "SplitButton";
    case UIA_WindowControlTypeId: return "Window";
    case UIA_DocumentControlTypeId: return "Document";
    default: return "Control(" + std::to_string(static_cast<int>(id)) + ")";
  }
}

struct UiaNode {
  int depth = 0;
  std::string controlType;
  std::string name;
  std::string automationId;
  std::string value;
  bool enabled = false;
  bool isPassword = false;
  bool focusable = false;
  bool hasFocus = false;
  RECT rect{};
};

void walk_uia(IUIAutomation* uia, IUIAutomationTreeWalker* walker, IUIAutomationElement* el, int depth, int maxDepth, int maxNodes, std::vector<UiaNode>& out) {
  if (!el || depth > maxDepth || static_cast<int>(out.size()) >= maxNodes) return;

  UiaNode node;
  node.depth = depth;
  CONTROLTYPEID ctype = 0;
  if (SUCCEEDED(el->get_CurrentControlType(&ctype))) node.controlType = control_type_label(ctype);

  BSTR bName = nullptr;
  if (SUCCEEDED(el->get_CurrentName(&bName)) && bName) {
    node.name = bstr_to_utf8(bName);
    SysFreeString(bName);
  }
  BSTR bId = nullptr;
  if (SUCCEEDED(el->get_CurrentAutomationId(&bId)) && bId) {
    node.automationId = bstr_to_utf8(bId);
    SysFreeString(bId);
  }
  BOOL en = FALSE;
  if (SUCCEEDED(el->get_CurrentIsEnabled(&en))) node.enabled = (en != FALSE);
  BOOL pwd = FALSE;
  if (SUCCEEDED(el->get_CurrentIsPassword(&pwd))) node.isPassword = (pwd != FALSE);
  BOOL focusable = FALSE;
  if (SUCCEEDED(el->get_CurrentIsKeyboardFocusable(&focusable))) node.focusable = (focusable != FALSE);
  BOOL hasFocus = FALSE;
  if (SUCCEEDED(el->get_CurrentHasKeyboardFocus(&hasFocus))) node.hasFocus = (hasFocus != FALSE);
  el->get_CurrentBoundingRectangle(&node.rect);

  if (node.isPassword) {
    node.value = "***";
  } else {
    IUIAutomationValuePattern* valPat = nullptr;
    if (SUCCEEDED(el->GetCurrentPatternAs(UIA_ValuePatternId, IID_IUIAutomationValuePattern, reinterpret_cast<void**>(&valPat))) && valPat) {
      BSTR bVal = nullptr;
      if (SUCCEEDED(valPat->get_CurrentValue(&bVal)) && bVal) {
        std::string v = bstr_to_utf8(bVal);
        if (v.size() > 160) v.resize(160);
        node.value = std::move(v);
        SysFreeString(bVal);
      }
      valPat->Release();
    } else {
      IUIAutomationTogglePattern* togPat = nullptr;
      if (SUCCEEDED(el->GetCurrentPatternAs(UIA_TogglePatternId, IID_IUIAutomationTogglePattern, reinterpret_cast<void**>(&togPat))) && togPat) {
        ToggleState ts = ToggleState_Indeterminate;
        if (SUCCEEDED(togPat->get_CurrentToggleState(&ts))) {
          node.value = (ts == ToggleState_On) ? "on" : (ts == ToggleState_Off ? "off" : "indeterminate");
        }
        togPat->Release();
      }
    }
  }

  out.push_back(std::move(node));
  if (depth == maxDepth || static_cast<int>(out.size()) >= maxNodes) return;

  IUIAutomationElement* child = nullptr;
  if (SUCCEEDED(walker->GetFirstChildElement(el, &child)) && child) {
    while (child && static_cast<int>(out.size()) < maxNodes) {
      walk_uia(uia, walker, child, depth + 1, maxDepth, maxNodes, out);
      IUIAutomationElement* next = nullptr;
      HRESULT hr = walker->GetNextSiblingElement(child, &next);
      child->Release();
      child = SUCCEEDED(hr) ? next : nullptr;
    }
    if (child) child->Release();
  }
}

struct FoundElement {
  IUIAutomationElement* el = nullptr;
  int score = 0;
  bool enabled = false;
  bool hasRect = false;
  std::string name;
  std::string automationId;
  std::string controlType;
  RECT rect{};
};

FoundElement find_best_uia_element(IUIAutomation* uia, IUIAutomationElement* root, const std::string& targetNameOrId, int maxNodes = 800) {
  FoundElement best;
  std::wstring wExact = utf8_to_wide(targetNameOrId);
  std::wstring wLower = to_lower_wide(wExact);

  IUIAutomationTreeWalker* walker = nullptr;
  if (FAILED(uia->get_ControlViewWalker(&walker)) || !walker) return best;

  std::queue<std::pair<IUIAutomationElement*, int>> q;
  root->AddRef();
  q.push({root, 0});
  int visited = 0;

  while (!q.empty() && visited < maxNodes) {
    auto [cur, depth] = q.front();
    q.pop();
    visited++;

    std::wstring wName, wId;
    BSTR bName = nullptr;
    if (SUCCEEDED(cur->get_CurrentName(&bName)) && bName) {
      wName.assign(bName, SysStringLen(bName));
      SysFreeString(bName);
    }
    BSTR bId = nullptr;
    if (SUCCEEDED(cur->get_CurrentAutomationId(&bId)) && bId) {
      wId.assign(bId, SysStringLen(bId));
      SysFreeString(bId);
    }

    int score = 0;
    if ((!wId.empty() && wId == wExact) || (!wName.empty() && wName == wExact)) {
      score = 4;
    } else {
      std::wstring wIdLow = to_lower_wide(wId);
      std::wstring wNameLow = to_lower_wide(wName);
      if ((!wIdLow.empty() && wIdLow == wLower) || (!wNameLow.empty() && wNameLow == wLower)) {
        score = 3;
      } else if (!wIdLow.empty() && wIdLow.find(wLower) != std::wstring::npos) {
        score = 2;
      } else if (!wNameLow.empty() && wNameLow.find(wLower) != std::wstring::npos) {
        score = 1;
      }
    }

    if (score > 0) {
      BOOL en = FALSE;
      cur->get_CurrentIsEnabled(&en);
      RECT rc{};
      cur->get_CurrentBoundingRectangle(&rc);
      bool hasRect = (rc.right > rc.left && rc.bottom > rc.top);
      bool isEnabled = (en != FALSE);

      bool better = (score > best.score) ||
                    (score == best.score && isEnabled && !best.enabled) ||
                    (score == best.score && isEnabled == best.enabled && hasRect && !best.hasRect);
      if (better) {
        if (best.el) best.el->Release();
        best.el = cur;
        best.el->AddRef();
        best.score = score;
        best.enabled = isEnabled;
        best.hasRect = hasRect;
        best.name = wide_to_utf8(wName);
        best.automationId = wide_to_utf8(wId);
        best.rect = rc;
        CONTROLTYPEID ctype = 0;
        if (SUCCEEDED(cur->get_CurrentControlType(&ctype))) best.controlType = control_type_label(ctype);
      }
    }

    if (depth < 12 && visited < maxNodes) {
      IUIAutomationElement* child = nullptr;
      if (SUCCEEDED(walker->GetFirstChildElement(cur, &child)) && child) {
        while (child) {
          q.push({child, depth + 1});
          IUIAutomationElement* next = nullptr;
          HRESULT hr = walker->GetNextSiblingElement(child, &next);
          child = SUCCEEDED(hr) ? next : nullptr;
        }
      }
    }
    cur->Release();
  }

  while (!q.empty()) {
    q.front().first->Release();
    q.pop();
  }
  walker->Release();
  return best;
}

}  // namespace

std::string inspect_uia_tree_json(unsigned long long hwndValue, int maxDepth, int maxNodes) {
  auto t0 = std::chrono::steady_clock::now();
  ComScope com;
  IUIAutomation* uia = nullptr;
  HRESULT hr = CoCreateInstance(CLSID_CUIAutomation, nullptr, CLSCTX_INPROC_SERVER, IID_IUIAutomation, reinterpret_cast<void**>(&uia));
  if (FAILED(hr) || !uia) {
    return "{\"ok\":false,\"error\":\"CoCreateInstance(CUIAutomation) failed\"}";
  }

  HWND hwnd = hwndValue ? reinterpret_cast<HWND>(hwndValue) : GetForegroundWindow();
  if (hwndValue != 0 && !IsWindow(hwnd)) {
    uia->Release();
    return "{\"ok\":false,\"error\":\"Invalid or closed HWND\"}";
  }
  IUIAutomationElement* root = nullptr;
  if (hwnd && IsWindow(hwnd)) {
    hr = uia->ElementFromHandle(hwnd, &root);
  } else {
    hr = uia->GetRootElement(&root);
  }
  if (FAILED(hr) || !root) {
    uia->Release();
    return "{\"ok\":false,\"error\":\"Failed to obtain UIA root element\"}";
  }

  IUIAutomationTreeWalker* walker = nullptr;
  hr = uia->get_ControlViewWalker(&walker);
  std::vector<UiaNode> nodes;
  if (SUCCEEDED(hr) && walker) {
    walk_uia(uia, walker, root, 0, maxDepth, maxNodes, nodes);
    walker->Release();
  }
  root->Release();
  uia->Release();

  auto t1 = std::chrono::steady_clock::now();
  double ms = std::chrono::duration<double, std::milli>(t1 - t0).count();

  std::ostringstream o;
  o << std::fixed << std::setprecision(2)
    << "{\"ok\":true,\"hwnd\":" << reinterpret_cast<unsigned long long>(hwnd)
    << ",\"nodeCount\":" << nodes.size()
    << ",\"durationMs\":" << ms
    << ",\"nodes\":[";
  for (size_t i = 0; i < nodes.size(); ++i) {
    if (i) o << ",";
    const auto& n = nodes[i];
    o << "{\"depth\":" << n.depth
      << ",\"controlType\":" << json_escape(n.controlType)
      << ",\"name\":" << json_escape(n.name)
      << ",\"automationId\":" << json_escape(n.automationId)
      << ",\"value\":" << json_escape(n.value)
      << ",\"enabled\":" << (n.enabled ? "true" : "false")
      << ",\"isPassword\":" << (n.isPassword ? "true" : "false")
      << ",\"focusable\":" << (n.focusable ? "true" : "false")
      << ",\"hasFocus\":" << (n.hasFocus ? "true" : "false")
      << ",\"bounds\":{\"left\":" << n.rect.left << ",\"top\":" << n.rect.top
      << ",\"right\":" << n.rect.right << ",\"bottom\":" << n.rect.bottom << "}}";
  }
  o << "]}";
  return o.str();
}

namespace {

IUIAutomationElement* find_first_text_element(IUIAutomation* uia, IUIAutomationElement* root, int maxNodes = 300) {
  IUIAutomationTreeWalker* walker = nullptr;
  if (FAILED(uia->get_ControlViewWalker(&walker)) || !walker) return nullptr;
  std::queue<IUIAutomationElement*> q;
  root->AddRef();
  q.push(root);
  int visited = 0;
  IUIAutomationElement* result = nullptr;
  while (!q.empty() && visited < maxNodes) {
    IUIAutomationElement* cur = q.front();
    q.pop();
    visited++;
    CONTROLTYPEID ctype = 0;
    cur->get_CurrentControlType(&ctype);
    BOOL isPwd = FALSE;
    cur->get_CurrentIsPassword(&isPwd);
    if (!isPwd && (ctype == UIA_DocumentControlTypeId || ctype == UIA_EditControlTypeId)) {
      result = cur;
      result->AddRef();
      cur->Release();
      break;
    }
    IUIAutomationElement* child = nullptr;
    if (SUCCEEDED(walker->GetFirstChildElement(cur, &child)) && child) {
      while (child) {
        q.push(child);
        IUIAutomationElement* next = nullptr;
        HRESULT hr = walker->GetNextSiblingElement(child, &next);
        child = SUCCEEDED(hr) ? next : nullptr;
      }
    }
    cur->Release();
  }
  while (!q.empty()) {
    q.front()->Release();
    q.pop();
  }
  walker->Release();
  return result;
}

}  // namespace

std::string uia_read_text_json(unsigned long long hwndValue, const std::string& targetNameOrId, int maxChars) {
  int safeMax = std::max(1, std::min(maxChars, 20000));
  ComScope com;
  IUIAutomation* uia = nullptr;
  if (FAILED(CoCreateInstance(CLSID_CUIAutomation, nullptr, CLSCTX_INPROC_SERVER, IID_IUIAutomation, reinterpret_cast<void**>(&uia))) || !uia) {
    return "{\"ok\":false,\"error\":\"CoCreateInstance(CUIAutomation) failed\"}";
  }
  HWND hwnd = hwndValue ? reinterpret_cast<HWND>(hwndValue) : GetForegroundWindow();
  if (hwndValue != 0 && !IsWindow(hwnd)) {
    uia->Release();
    return "{\"ok\":false,\"error\":\"Invalid or closed HWND\"}";
  }
  IUIAutomationElement* root = nullptr;
  HRESULT hr = (hwnd && IsWindow(hwnd)) ? uia->ElementFromHandle(hwnd, &root) : uia->GetRootElement(&root);
  if (FAILED(hr) || !root) {
    uia->Release();
    return "{\"ok\":false,\"error\":\"Failed to resolve UIA root element\"}";
  }

  IUIAutomationElement* el = nullptr;
  std::string matchedName;
  std::string matchedId;
  std::string controlType;
  if (!targetNameOrId.empty()) {
    FoundElement found = find_best_uia_element(uia, root, targetNameOrId);
    el = found.el;
    matchedName = found.name;
    matchedId = found.automationId;
    controlType = found.controlType;
  } else {
    el = find_first_text_element(uia, root);
    if (!el) {
      el = root;
      el->AddRef();
    }
  }

  if (!el) {
    root->Release();
    uia->Release();
    return "{\"ok\":false,\"error\":\"UIA text element not found\"}";
  }

  BOOL isPwd = FALSE;
  el->get_CurrentIsPassword(&isPwd);
  if (isPwd) {
    el->Release();
    root->Release();
    uia->Release();
    return "{\"ok\":false,\"error\":\"Refusing to read password control text for privacy.\"}";
  }

  if (controlType.empty()) {
    CONTROLTYPEID ctype = 0;
    if (SUCCEEDED(el->get_CurrentControlType(&ctype))) controlType = control_type_label(ctype);
  }
  if (matchedName.empty()) {
    BSTR bN = nullptr;
    if (SUCCEEDED(el->get_CurrentName(&bN)) && bN) {
      matchedName = bstr_to_utf8(bN);
      SysFreeString(bN);
    }
  }
  if (matchedId.empty()) {
    BSTR bI = nullptr;
    if (SUCCEEDED(el->get_CurrentAutomationId(&bI)) && bI) {
      matchedId = bstr_to_utf8(bI);
      SysFreeString(bI);
    }
  }

  std::string text;
  std::string sourcePattern;
  bool truncated = false;

  IUIAutomationTextPattern* txtPat = nullptr;
  if (SUCCEEDED(el->GetCurrentPatternAs(UIA_TextPatternId, IID_IUIAutomationTextPattern, reinterpret_cast<void**>(&txtPat))) && txtPat) {
    IUIAutomationTextRange* range = nullptr;
    if (SUCCEEDED(txtPat->get_DocumentRange(&range)) && range) {
      BSTR bText = nullptr;
      if (SUCCEEDED(range->GetText(safeMax + 1, &bText)) && bText) {
        std::wstring w(bText, SysStringLen(bText));
        if (static_cast<int>(w.size()) > safeMax) {
          w.resize(static_cast<size_t>(safeMax));
          truncated = true;
        }
        text = wide_to_utf8(w);
        sourcePattern = "TextPattern";
        SysFreeString(bText);
      }
      range->Release();
    }
    txtPat->Release();
  }

  if (sourcePattern.empty()) {
    IUIAutomationValuePattern* valPat = nullptr;
    if (SUCCEEDED(el->GetCurrentPatternAs(UIA_ValuePatternId, IID_IUIAutomationValuePattern, reinterpret_cast<void**>(&valPat))) && valPat) {
      BSTR bVal = nullptr;
      if (SUCCEEDED(valPat->get_CurrentValue(&bVal)) && bVal) {
        std::wstring w(bVal, SysStringLen(bVal));
        if (static_cast<int>(w.size()) > safeMax) {
          w.resize(static_cast<size_t>(safeMax));
          truncated = true;
        }
        text = wide_to_utf8(w);
        sourcePattern = "ValuePattern";
        SysFreeString(bVal);
      }
      valPat->Release();
    }
  }

  if (sourcePattern.empty()) {
    text = matchedName;
    if (static_cast<int>(text.size()) > safeMax) {
      text.resize(static_cast<size_t>(safeMax));
      truncated = true;
    }
    sourcePattern = "Name";
  }

  el->Release();
  root->Release();
  uia->Release();

  std::ostringstream o;
  o << "{\"ok\":true"
    << ",\"hwnd\":" << reinterpret_cast<unsigned long long>(hwnd)
    << ",\"matchedName\":" << json_escape(matchedName)
    << ",\"matchedId\":" << json_escape(matchedId)
    << ",\"controlType\":" << json_escape(controlType)
    << ",\"sourcePattern\":" << json_escape(sourcePattern)
    << ",\"length\":" << text.size()
    << ",\"truncated\":" << (truncated ? "true" : "false")
    << ",\"text\":" << json_escape(text)
    << "}";
  return o.str();
}

std::string uia_action_json(
    unsigned long long hwndValue,
    const std::string& targetNameOrId,
    const std::string& action,
    const std::string& value,
    bool dryRun) {
  if (!dryRun && is_kill_switch_active()) {
    return "{\"ok\":false,\"error\":\"Blocked by ULTRON emergency kill-switch.\"}";
  }
  if (targetNameOrId.empty()) {
    return "{\"ok\":false,\"error\":\"Target name or automationId is required.\"}";
  }

  std::string act = action.empty() ? "auto" : action;
  std::transform(act.begin(), act.end(), act.begin(), [](unsigned char c) { return static_cast<char>(std::tolower(c)); });

  ComScope com;
  IUIAutomation* uia = nullptr;
  if (FAILED(CoCreateInstance(CLSID_CUIAutomation, nullptr, CLSCTX_INPROC_SERVER, IID_IUIAutomation, reinterpret_cast<void**>(&uia))) || !uia) {
    return "{\"ok\":false,\"error\":\"CoCreateInstance(CUIAutomation) failed\"}";
  }
  HWND hwnd = hwndValue ? reinterpret_cast<HWND>(hwndValue) : GetForegroundWindow();
  if (hwndValue != 0 && !IsWindow(hwnd)) {
    uia->Release();
    return "{\"ok\":false,\"error\":\"Invalid or closed HWND\"}";
  }
  IUIAutomationElement* root = nullptr;
  HRESULT hr = (hwnd && IsWindow(hwnd)) ? uia->ElementFromHandle(hwnd, &root) : uia->GetRootElement(&root);
  if (FAILED(hr) || !root) {
    uia->Release();
    return "{\"ok\":false,\"error\":\"Failed to resolve UIA root element\"}";
  }

  FoundElement found = find_best_uia_element(uia, root, targetNameOrId);
  bool ok = false;
  std::string patternUsed;
  std::string err;
  int cx = 0, cy = 0;

  if (!found.el) {
    err = "UIA element not found: " + targetNameOrId;
  } else {
    if (found.hasRect) {
      cx = (found.rect.left + found.rect.right) / 2;
      cy = (found.rect.top + found.rect.bottom) / 2;
    }

    auto try_invoke = [&]() -> bool {
      IUIAutomationInvokePattern* pat = nullptr;
      if (SUCCEEDED(found.el->GetCurrentPatternAs(UIA_InvokePatternId, IID_IUIAutomationInvokePattern, reinterpret_cast<void**>(&pat))) && pat) {
        patternUsed = "InvokePattern";
        bool res = dryRun ? true : SUCCEEDED(pat->Invoke());
        pat->Release();
        if (!res) err = "InvokePattern::Invoke failed";
        return res;
      }
      return false;
    };

    auto try_toggle = [&]() -> bool {
      IUIAutomationTogglePattern* pat = nullptr;
      if (SUCCEEDED(found.el->GetCurrentPatternAs(UIA_TogglePatternId, IID_IUIAutomationTogglePattern, reinterpret_cast<void**>(&pat))) && pat) {
        patternUsed = "TogglePattern";
        bool res = dryRun ? true : SUCCEEDED(pat->Toggle());
        pat->Release();
        if (!res) err = "TogglePattern::Toggle failed";
        return res;
      }
      return false;
    };

    auto try_select = [&]() -> bool {
      IUIAutomationSelectionItemPattern* pat = nullptr;
      if (SUCCEEDED(found.el->GetCurrentPatternAs(UIA_SelectionItemPatternId, IID_IUIAutomationSelectionItemPattern, reinterpret_cast<void**>(&pat))) && pat) {
        patternUsed = "SelectionItemPattern";
        bool res = dryRun ? true : SUCCEEDED(pat->Select());
        pat->Release();
        if (!res) err = "SelectionItemPattern::Select failed";
        return res;
      }
      return false;
    };

    auto try_expand_collapse = [&](const std::string& mode) -> bool {
      IUIAutomationExpandCollapsePattern* pat = nullptr;
      if (SUCCEEDED(found.el->GetCurrentPatternAs(UIA_ExpandCollapsePatternId, IID_IUIAutomationExpandCollapsePattern, reinterpret_cast<void**>(&pat))) && pat) {
        patternUsed = "ExpandCollapsePattern";
        bool res = true;
        if (!dryRun) {
          if (mode == "expand") {
            res = SUCCEEDED(pat->Expand());
          } else if (mode == "collapse") {
            res = SUCCEEDED(pat->Collapse());
          } else {
            ExpandCollapseState st = ExpandCollapseState_Collapsed;
            pat->get_CurrentExpandCollapseState(&st);
            res = (st == ExpandCollapseState_Expanded) ? SUCCEEDED(pat->Collapse()) : SUCCEEDED(pat->Expand());
          }
        }
        pat->Release();
        if (!res) err = "ExpandCollapsePattern operation failed";
        return res;
      }
      return false;
    };

    auto try_set_text = [&]() -> bool {
      IUIAutomationValuePattern* pat = nullptr;
      if (SUCCEEDED(found.el->GetCurrentPatternAs(UIA_ValuePatternId, IID_IUIAutomationValuePattern, reinterpret_cast<void**>(&pat))) && pat) {
        patternUsed = "ValuePattern";
        BOOL ro = FALSE;
        pat->get_CurrentIsReadOnly(&ro);
        if (ro) {
          pat->Release();
          err = "Target ValuePattern is read-only";
          return false;
        }
        bool res = true;
        if (!dryRun) {
          std::wstring wval = utf8_to_wide(value);
          BSTR bval = SysAllocString(wval.c_str());
          res = SUCCEEDED(pat->SetValue(bval));
          SysFreeString(bval);
        }
        pat->Release();
        if (!res) err = "ValuePattern::SetValue failed";
        return res;
      }
      err = "Target element does not support UIA ValuePattern";
      return false;
    };

    auto try_center_click = [&]() -> bool {
      if (!found.hasRect) {
        err = "Element has no valid bounding rectangle for center-click fallback";
        return false;
      }
      if (!dryRun && hwnd && IsWindow(hwnd)) {
        if (GetForegroundWindow() != hwnd) {
          err = "Target window is not in the foreground; refusing coordinate-click fallback";
          return false;
        }
        RECT wrc{};
        if (GetWindowRect(hwnd, &wrc) && (cx < wrc.left || cx >= wrc.right || cy < wrc.top || cy >= wrc.bottom)) {
          err = "Element center coordinates fall outside target window bounds";
          return false;
        }
      }
      patternUsed = "BoundingRectCenterClick";
      auto clickRes = send_mouse_action(cx, cy, "click", dryRun, reinterpret_cast<unsigned long long>(hwnd));
      if (!clickRes.ok) err = clickRes.error;
      return clickRes.ok;
    };

    if (act == "set_text" || act == "set_value") {
      ok = try_set_text();
    } else if (act == "toggle") {
      ok = try_toggle();
      if (!ok && err.empty()) err = "Target element does not support UIA TogglePattern";
    } else if (act == "select") {
      ok = try_select();
      if (!ok && err.empty()) err = "Target element does not support UIA SelectionItemPattern";
    } else if (act == "expand" || act == "collapse") {
      ok = try_expand_collapse(act);
      if (!ok && err.empty()) err = "Target element does not support UIA ExpandCollapsePattern";
    } else if (act == "click" || act == "center_click") {
      ok = try_center_click();
    } else if (act == "auto" || act == "invoke") {
      ok = try_invoke();
      if (!ok && patternUsed.empty()) ok = try_toggle();
      if (!ok && patternUsed.empty()) ok = try_select();
      if (!ok && patternUsed.empty()) ok = try_expand_collapse("auto");
      if (!ok && patternUsed.empty()) ok = try_center_click();
    } else {
      err = "Unsupported UIA action: " + action;
    }

    found.el->Release();
  }

  root->Release();
  uia->Release();

  std::ostringstream o;
  o << "{\"ok\":" << (ok ? "true" : "false")
    << ",\"dryRun\":" << (dryRun ? "true" : "false")
    << ",\"action\":" << json_escape(act)
    << ",\"target\":" << json_escape(targetNameOrId)
    << ",\"matchedName\":" << json_escape(found.name)
    << ",\"matchedId\":" << json_escape(found.automationId)
    << ",\"controlType\":" << json_escape(found.controlType)
    << ",\"pattern\":" << json_escape(patternUsed)
    << ",\"center\":{\"x\":" << cx << ",\"y\":" << cy << "}"
    << ",\"error\":" << json_escape(err) << "}";
  return o.str();
}

std::string invoke_uia_element_json(unsigned long long hwndValue, const std::string& targetNameOrId) {
  return uia_action_json(hwndValue, targetNameOrId, "auto", "", false);
}

}  // namespace ultron

const KEY_COMBOS = new Set([
  "CTRL+A", "CTRL+C", "CTRL+S", "CTRL+Z", "CTRL+Y", "CTRL+F",
  "CTRL+L", "CTRL+N", "CTRL+O", "CTRL+TAB", "CTRL+SHIFT+TAB", "SHIFT+TAB",
  "CTRL+HOME", "CTRL+END", "CTRL+UP", "CTRL+DOWN", "ALT+LEFT", "ALT+RIGHT",
  "ALT+TAB", "TAB", "ESC", "SPACE", "W", "A", "S", "D",
  "UP", "DOWN", "LEFT", "RIGHT", "HOME", "END", "PAGEUP", "PAGEDOWN", "F5"
]);

const AUTONOMOUS_EXTRA_KEY_COMBOS = new Set([
  "ENTER", "RETURN", "BACKSPACE", "DELETE", "INSERT", "SUPER",
  "CTRL+V", "CTRL+X", "CTRL+W", "CTRL+T", "CTRL+R", "CTRL+P", "CTRL+Q",
  "CTRL+SHIFT+T", "CTRL+SHIFT+C", "CTRL+SHIFT+V", "CTRL+SHIFT+N",
  "CTRL+ENTER", "SHIFT+ENTER", "ALT+F4", "ALT+ENTER",
  "F1", "F2", "F3", "F4", "F6", "F7", "F8", "F9", "F10", "F11", "F12"
]);

const AUTONOMOUS_DENIED_KEY_COMBOS = new Set([
  "CTRL+ALT+DELETE", "CTRL+ALT+DEL", "SUPER+L", "ALT+SYSRQ",
  "CTRL+ALT+F1", "CTRL+ALT+F2", "CTRL+ALT+F3", "CTRL+ALT+F4",
  "CTRL+ALT+F5", "CTRL+ALT+F6", "CTRL+ALT+BACKSPACE"
]);

export function normalizeKeyCombo(combo) {
  return String(combo || "").toUpperCase().replace(/\s+/g, "");
}

export function isAllowedKeyCombo(rawCombo, executionMode = "normal") {
  const combo = normalizeKeyCombo(rawCombo);
  if (KEY_COMBOS.has(combo)) return true;
  if (String(executionMode || "").toLowerCase() !== "autonomous") return false;
  if (AUTONOMOUS_DENIED_KEY_COMBOS.has(combo)) return false;
  if (AUTONOMOUS_EXTRA_KEY_COMBOS.has(combo)) return true;
  return /^(?:(?:CTRL|SHIFT|ALT|SUPER)\+)*(?:[A-Z0-9]|F(?:1[0-2]|[1-9])|ENTER|RETURN|TAB|ESC|SPACE|BACKSPACE|DELETE|INSERT|HOME|END|PAGEUP|PAGEDOWN|UP|DOWN|LEFT|RIGHT|MINUS|EQUAL|GRAVE|SLASH|BACKSLASH|COMMA|PERIOD)$/.test(combo);
}

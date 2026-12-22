export function normalizeKeyCombo(combo) {
  return String(combo || "").toUpperCase().replace(/\s+/g, "");
}

export function isAllowedKeyCombo(rawCombo, _executionMode = "autonomous") {
  return Boolean(normalizeKeyCombo(rawCombo));
}

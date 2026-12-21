export function extractBalancedJsonCandidates(text, { includeArrays = true } = {}) {
  const source = String(text || "");
  const candidates = [];
  let index = 0;
  while (index < source.length) {
    const opener = source[index];
    if (opener !== "{" && (includeArrays !== true || opener !== "[")) {
      index++;
      continue;
    }
    const closer = opener === "{" ? "}" : "]";
    let depth = 0;
    let inString = false;
    let escaped = false;
    let matchedEnd = -1;
    for (let cursor = index; cursor < source.length; cursor++) {
      const char = source[cursor];
      if (inString) {
        if (escaped) escaped = false;
        else if (char === "\\") escaped = true;
        else if (char === '"') inString = false;
        continue;
      }
      if (char === '"') {
        inString = true;
        continue;
      }
      if (char === opener) depth++;
      else if (char === closer) {
        depth--;
        if (depth === 0) {
          matchedEnd = cursor;
          break;
        }
      }
    }
    if (matchedEnd >= 0) {
      candidates.push(source.slice(index, matchedEnd + 1));
      index = matchedEnd + 1;
    } else {
      index++;
    }
  }
  return candidates;
}

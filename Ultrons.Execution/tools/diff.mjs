import { nativeUnifiedDiff } from "../engines/native-fast/index.mjs";

export function buildUnifiedDiff(originalText, proposedText, filePath = "file", contextLines = 3) {
  return nativeUnifiedDiff(originalText, proposedText, filePath, contextLines);
}

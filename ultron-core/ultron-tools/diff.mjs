// Pure Node.js unified diff generator (no external dependencies)

function splitLines(text) {
  if (!text) return [];
  const norm = String(text).replace(/\r\n/g, "\n");
  const lines = norm.split("\n");
  if (lines.length && lines[lines.length - 1] === "") lines.pop();
  return lines;
}

function lcsOps(a, b) {
  const n = a.length, m = b.length;
  // Guard memory on 8 GB machines for very large files
  if (n * m > 1_200_000) {
    let start = 0;
    while (start < n && start < m && a[start] === b[start]) start++;
    let endA = n - 1, endB = m - 1;
    while (endA >= start && endB >= start && a[endA] === b[endB]) { endA--; endB--; }
    const ops = [];
    for (let i = 0; i < start; i++) ops.push({ type: " ", text: a[i], aIdx: i, bIdx: i });
    for (let i = start; i <= endA; i++) ops.push({ type: "-", text: a[i], aIdx: i });
    for (let j = start; j <= endB; j++) ops.push({ type: "+", text: b[j], bIdx: j });
    for (let i = endA + 1, j = endB + 1; i < n && j < m; i++, j++) {
      ops.push({ type: " ", text: a[i], aIdx: i, bIdx: j });
    }
    return ops;
  }

  const dp = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  const ops = [];
  let i = 0, j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      ops.push({ type: " ", text: a[i], aIdx: i, bIdx: j });
      i++; j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      ops.push({ type: "-", text: a[i], aIdx: i });
      i++;
    } else {
      ops.push({ type: "+", text: b[j], bIdx: j });
      j++;
    }
  }
  while (i < n) { ops.push({ type: "-", text: a[i], aIdx: i }); i++; }
  while (j < m) { ops.push({ type: "+", text: b[j], bIdx: j }); j++; }
  return ops;
}

export function buildUnifiedDiff(originalText, proposedText, filePath = "file", contextLines = 3) {
  const isNewFile = originalText === null || originalText === undefined;
  const a = isNewFile ? [] : splitLines(originalText);
  const b = splitLines(proposedText);
  const ops = lcsOps(a, b);
  let added = 0, removed = 0;
  const changedIndices = [];
  for (let idx = 0; idx < ops.length; idx++) {
    if (ops[idx].type === "+") { added++; changedIndices.push(idx); }
    else if (ops[idx].type === "-") { removed++; changedIndices.push(idx); }
  }
  if (!changedIndices.length && !isNewFile) {
    return { unified: "(No textual changes)", added: 0, removed: 0, isNewFile: false, unchanged: true };
  }

  const ranges = [];
  for (const idx of changedIndices) {
    const start = Math.max(0, idx - contextLines);
    const end = Math.min(ops.length - 1, idx + contextLines);
    if (ranges.length && start <= ranges[ranges.length - 1].end + 1) {
      ranges[ranges.length - 1].end = Math.max(ranges[ranges.length - 1].end, end);
    } else {
      ranges.push({ start, end });
    }
  }

  const out = [
    "--- " + (isNewFile ? "/dev/null" : "a/" + filePath),
    "+++ b/" + filePath
  ];
  for (const r of ranges) {
    let oldCount = 0, newCount = 0, oldStart = null, newStart = null;
    const hunkLines = [];
    let curA = 0, curB = 0;
    for (let k = 0; k < r.start; k++) {
      if (ops[k].type !== "+") curA++;
      if (ops[k].type !== "-") curB++;
    }
    oldStart = curA + 1;
    newStart = curB + 1;
    for (let k = r.start; k <= r.end; k++) {
      const op = ops[k];
      if (op.type !== "+") oldCount++;
      if (op.type !== "-") newCount++;
      hunkLines.push(op.type + op.text);
    }
    if (oldCount === 0) oldStart = 0;
    if (newCount === 0) newStart = 0;
    out.push(`@@ -${oldStart},${oldCount} +${newStart},${newCount} @@`);
    out.push(...hunkLines);
  }
  return { unified: out.join("\n"), added, removed, isNewFile, unchanged: false };
}

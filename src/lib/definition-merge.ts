export interface DefinitionHunk {
  sourceStart: number;
  sourceEnd: number;
  draftStart: number;
  draftEnd: number;
}

const MAX_EDITS = 1_000;

export function definitionHunks(source: string, draft: string): DefinitionHunk[] {
  if (source === draft) return [];
  const a = source.split("\n");
  const b = draft.split("\n");
  const aLen = a.length;
  const bLen = b.length;
  let start = 0;
  while (start < aLen && start < bLen && a[start] === b[start]) start++;
  let aEnd = aLen;
  let bEnd = bLen;
  while (aEnd > start && bEnd > start && a[aEnd - 1] === b[bEnd - 1]) {
    aEnd--;
    bEnd--;
  }
  if (start === aEnd && start === bEnd) return [];
  const n = aEnd - start;
  const m = bEnd - start;
  if (n === 0 || m === 0 || Math.abs(n - m) > MAX_EDITS) {
    return [{ sourceStart: start, sourceEnd: aEnd, draftStart: start, draftEnd: bEnd }];
  }
  const aIds = new Int32Array(n);
  const bIds = new Int32Array(m);
  const lineIds = new Map<string, number>();
  let nextId = 1;
  for (let i = 0; i < n; i++) {
    const line = a[start + i];
    let id = lineIds.get(line);
    if (id === undefined) {
      id = nextId++;
      lineIds.set(line, id);
    }
    aIds[i] = id;
  }
  let common = 0;
  for (let i = 0; i < m; i++) {
    const id = lineIds.get(b[start + i]);
    if (id !== undefined) {
      bIds[i] = id;
      common++;
    }
  }
  if (n + m - 2 * common > MAX_EDITS) {
    return [{ sourceStart: start, sourceEnd: aEnd, draftStart: start, draftEnd: bEnd }];
  }
  const maxEdits = Math.min(n + m, MAX_EDITS);
  const base = maxEdits + 1;
  const v = new Int32Array(2 * maxEdits + 3);
  const trace: Int32Array[] = [];
  for (let d = 0; d <= maxEdits; d++) {
    trace.push(v.slice(base - d, base + d + 1));
    for (let k = -d; k <= d; k += 2) {
      const ki = k + base;
      let x = k === -d || (k !== d && v[ki - 1] < v[ki + 1]) ? v[ki + 1] : v[ki - 1] + 1;
      let y = x - k;
      while (x < n && y < m && aIds[x] === bIds[y]) {
        x++;
        y++;
      }
      v[ki] = x;
      if (x >= n && y >= m) return backtrack(trace, n, m, start);
    }
  }
  return [{ sourceStart: start, sourceEnd: aEnd, draftStart: start, draftEnd: bEnd }];
}

function backtrack(trace: Int32Array[], n: number, m: number, offset: number): DefinitionHunk[] {
  const hunks: DefinitionHunk[] = [];
  let x = n;
  let y = m;
  for (let d = trace.length - 1; d > 0; d--) {
    const v = trace[d];
    const k = x - y;
    const prevK = k === -d || (k !== d && v[k - 1 + d] < v[k + 1 + d]) ? k + 1 : k - 1;
    const prevX = v[prevK + d];
    const prevY = prevX - prevK;
    const insert = prevK === k + 1;
    const editX = insert ? prevX : prevX + 1;
    const editY = insert ? prevY + 1 : prevY;
    x = prevX;
    y = prevY;
    const last = hunks.at(-1);
    if (last && last.sourceStart === editX + offset && last.draftStart === editY + offset) {
      last.sourceStart = x + offset;
      last.draftStart = y + offset;
    } else {
      hunks.push({
        sourceStart: x + offset,
        sourceEnd: editX + offset,
        draftStart: y + offset,
        draftEnd: editY + offset,
      });
    }
  }
  return hunks.reverse();
}

export function applyDefinitionHunk(source: string, draft: string, hunk: DefinitionHunk): string {
  const lines = draft.split("\n");
  lines.splice(
    hunk.draftStart,
    hunk.draftEnd - hunk.draftStart,
    ...source.split("\n").slice(hunk.sourceStart, hunk.sourceEnd),
  );
  return lines.join("\n");
}

export type DraftLineOrigin = "source" | "target" | "manual";

export function draftLineOrigins(
  sourceHunks: DefinitionHunk[],
  targetHunks: DefinitionHunk[],
  lineCount: number,
): (DraftLineOrigin | null)[] {
  const differs = (hunks: DefinitionHunk[]) => {
    const lines = new Array<boolean>(lineCount).fill(false);
    for (const hunk of hunks) lines.fill(true, hunk.draftStart, hunk.draftEnd);
    return lines;
  };
  const fromTarget = differs(sourceHunks);
  return differs(targetHunks).map((fromSource, line) =>
    fromSource && fromTarget[line]
      ? "manual"
      : fromSource
        ? "source"
        : fromTarget[line]
          ? "target"
          : null,
  );
}

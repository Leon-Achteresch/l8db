import { diffLines } from "@/lib/ai/editor/line-diff";
import type { CompareObjectType } from "@/lib/compare-types";
import { versioningRepository } from "@/lib/db";
import { PROJECT_PATH, parseProject } from "./model";
import { readFile } from "./repository";
import type { VersioningProject } from "./types";

export const UNCOMMITTED = "0".repeat(40);
export const ROUTINE_TYPES: CompareObjectType[] = ["routine", "procedure"];
export const PACKAGE_TYPES: CompareObjectType[] = ["package"];

export interface BlameCommit {
  hash: string;
  author: string;
  mail: string;
  time: number;
  summary: string;
}

export interface FileBlame {
  repo: string;
  path: string;
  text: string;
  lines: BlameCommit[];
}

export interface BlameTarget {
  kind: string;
  schema: string;
  name: string;
  types: readonly CompareObjectType[];
  part?: "spec" | "body";
}

function isHex40(text: string, start: number): boolean {
  for (let i = start; i < start + 40; i++) {
    const c = text.charCodeAt(i);
    if (!((c >= 48 && c <= 57) || (c >= 97 && c <= 102))) return false;
  }
  return true;
}

export function parseBlame(porcelain: string): { text: string; lines: BlameCommit[] } {
  const commits = new Map<string, BlameCommit>();
  const lines: BlameCommit[] = [];
  const content: string[] = [];
  let current: BlameCommit | null = null;
  let line = 0;
  const len = porcelain.length;
  let pos = 0;
  while (pos <= len) {
    const nl = porcelain.indexOf("\n", pos);
    const end = nl < 0 ? len : nl;
    if (pos < end && porcelain.charCodeAt(pos) === 9) {
      if (current && line > 0) {
        lines[line - 1] = current;
        content[line - 1] = porcelain.slice(pos + 1, end);
      }
    } else if (
      end - pos >= 44 &&
      porcelain.charCodeAt(pos + 40) === 32 &&
      isHex40(porcelain, pos)
    ) {
      let i = pos + 41;
      const d1 = i;
      while (i < end) {
        const c = porcelain.charCodeAt(i);
        if (c < 48 || c > 57) break;
        i++;
      }
      if (i > d1 && i < end && porcelain.charCodeAt(i) === 32) {
        i++;
        const d2 = i;
        let parsed = 0;
        while (i < end) {
          const c = porcelain.charCodeAt(i);
          if (c < 48 || c > 57) break;
          parsed = parsed * 10 + (c - 48);
          i++;
        }
        if (i > d2) {
          const hash = porcelain.slice(pos, pos + 40);
          let entry = commits.get(hash);
          if (!entry) {
            entry = { hash, author: "", mail: "", time: 0, summary: "" };
            commits.set(hash, entry);
          }
          current = entry;
          line = parsed;
        }
      }
    } else if (current && pos < end) {
      const first = porcelain.charCodeAt(pos);
      if (first === 97) {
        if (porcelain.startsWith("author ", pos)) {
          current.author = porcelain.slice(pos + 7, end);
        } else if (porcelain.startsWith("author-mail ", pos)) {
          let vStart = pos + 12;
          let vEnd = end;
          if (vStart < vEnd && porcelain.charCodeAt(vStart) === 60) vStart++;
          if (vEnd > vStart && porcelain.charCodeAt(vEnd - 1) === 62) vEnd--;
          current.mail = porcelain.slice(vStart, vEnd);
        } else if (porcelain.startsWith("author-time ", pos)) {
          current.time = Number(porcelain.slice(pos + 12, end)) * 1000;
        }
      } else if (first === 115 && porcelain.startsWith("summary ", pos)) {
        current.summary = porcelain.slice(pos + 8, end);
      }
    }
    if (nl < 0) break;
    pos = nl + 1;
  }
  return { text: content.join("\n"), lines };
}

function splitNormalized(value: string): { lines: string[]; total: number } {
  const normalized = value.indexOf("\r") >= 0 ? value.replace(/\r\n?/g, "\n") : value;
  const raw = normalized.split("\n");
  const total = raw.length;
  for (let i = 0; i < total; i++) {
    const line = raw[i];
    const len = line.length;
    if (len > 0 && line.charCodeAt(len - 1) <= 32) {
      raw[i] = line.trimEnd();
    }
  }
  while (raw.length > 0 && raw[raw.length - 1] === "") raw.pop();
  return { lines: raw, total };
}

function uniqueAnchorsRange(
  left: string[],
  right: string[],
  leftStart: number,
  leftEnd: number,
  rightStart: number,
  rightEnd: number,
): { leftIdx: Int32Array; rightIdx: Int32Array; count: number } {
  const seen = new Map<string, number>();
  for (let i = leftStart; i < leftEnd; i++) {
    const line = left[i];
    if (seen.has(line)) seen.set(line, -1);
    else seen.set(line, i);
  }
  const leftLen = leftEnd - leftStart;
  const rightPos = new Int32Array(leftLen).fill(-1);
  for (let j = rightStart; j < rightEnd; j++) {
    const l = seen.get(right[j]);
    if (l !== undefined && l >= 0) {
      const slot = l - leftStart;
      rightPos[slot] = rightPos[slot] === -1 ? j : -2;
    }
  }
  const pairLeft: number[] = [];
  const pairRight: number[] = [];
  for (let j = rightStart; j < rightEnd; j++) {
    const l = seen.get(right[j]);
    if (l !== undefined && l >= 0 && rightPos[l - leftStart] === j) {
      pairLeft.push(l);
      pairRight.push(j);
    }
  }
  const n = pairLeft.length;
  if (n === 0) {
    return { leftIdx: new Int32Array(0), rightIdx: new Int32Array(0), count: 0 };
  }
  const tails = new Int32Array(n);
  let tailsLen = 0;
  const previous = new Int32Array(n).fill(-1);
  for (let index = 0; index < n; index++) {
    const at = pairLeft[index];
    let low = 0;
    let high = tailsLen;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (pairLeft[tails[middle]] < at) low = middle + 1;
      else high = middle;
    }
    if (low > 0) previous[index] = tails[low - 1];
    tails[low] = index;
    if (low === tailsLen) tailsLen++;
  }
  const leftIdx = new Int32Array(tailsLen);
  const rightIdx = new Int32Array(tailsLen);
  let write = tailsLen - 1;
  for (let index = tails[tailsLen - 1]; index >= 0; index = previous[index]) {
    leftIdx[write] = pairLeft[index];
    rightIdx[write] = pairRight[index];
    write--;
  }
  return { leftIdx, rightIdx, count: tailsLen };
}

function mapGap(
  left: string[],
  right: string[],
  oldStart: number,
  newStart: number,
  map: (number | null)[],
) {
  if (!left.length || !right.length) return;
  let oldLine = 0;
  let newLine = 0;
  for (const hunk of diffLines(left.join("\n"), right.join("\n"))) {
    while (newLine < hunk.newStart - 1) map[newStart + newLine++] = oldStart + oldLine++;
    newLine += hunk.newLines.length;
    oldLine += hunk.oldLines.length;
  }
  while (newLine < right.length) map[newStart + newLine++] = oldStart + oldLine++;
}

export function mapLines(file: string, text: string): (number | null)[] {
  const left = splitNormalized(file).lines;
  const { lines: right, total } = splitNormalized(text);
  const map: (number | null)[] = new Array(total).fill(null);
  let leftStart = 0;
  let rightStart = 0;
  let leftEnd = left.length;
  let rightEnd = right.length;
  while (leftStart < leftEnd && rightStart < rightEnd && left[leftStart] === right[rightStart]) {
    map[rightStart] = leftStart;
    leftStart++;
    rightStart++;
  }
  while (
    leftEnd > leftStart &&
    rightEnd > rightStart &&
    left[leftEnd - 1] === right[rightEnd - 1]
  ) {
    leftEnd--;
    rightEnd--;
    map[rightEnd] = leftEnd;
  }
  if (leftStart === leftEnd || rightStart === rightEnd) return map;
  const { leftIdx, rightIdx, count } = uniqueAnchorsRange(
    left,
    right,
    leftStart,
    leftEnd,
    rightStart,
    rightEnd,
  );
  let oldLine = leftStart;
  let newLine = rightStart;
  for (let k = 0; k <= count; k++) {
    const at = k < count ? leftIdx[k] : leftEnd;
    const index = k < count ? rightIdx[k] : rightEnd;
    if (oldLine < at && newLine < index) {
      mapGap(left.slice(oldLine, at), right.slice(newLine, index), oldLine, newLine, map);
    }
    if (k < count) map[index] = at;
    oldLine = at + 1;
    newLine = index + 1;
  }
  return map;
}

const relative = new Intl.RelativeTimeFormat("de", { numeric: "auto" });
const UNITS: [Intl.RelativeTimeFormatUnit, number][] = [
  ["year", 31_536_000],
  ["month", 2_592_000],
  ["week", 604_800],
  ["day", 86_400],
  ["hour", 3_600],
  ["minute", 60],
];

export function relativeTime(time: number, now = Date.now()): string {
  const seconds = (time - now) / 1000;
  for (const [unit, size] of UNITS)
    if (Math.abs(seconds) >= size) return relative.format(Math.round(seconds / size), unit);
  return "gerade eben";
}

export function blameLabel(commit: BlameCommit | null, now = Date.now()): string {
  if (!commit) return "Weicht vom Repository ab";
  if (commit.hash === UNCOMMITTED) return "Noch nicht committet";
  return `${commit.summary}, ${commit.author} (${relativeTime(commit.time, now)})`;
}

const escapeMarkdown = (value: string) => value.replace(/[\\`*_{}[\]()#+\-.!<>|~]/g, "\\$&");

export function blameHover(commit: BlameCommit | null, path: string, now = Date.now()): string {
  if (!commit) return `Diese Zeile steht so nicht in \`${path}\`.`;
  if (commit.hash === UNCOMMITTED) return `Lokale Änderung in \`${path}\`, noch nicht committet.`;
  const date = new Date(commit.time).toLocaleString("de-DE", {
    dateStyle: "long",
    timeStyle: "short",
  });
  return [
    `**${escapeMarkdown(commit.author)}**${commit.mail ? ` ${escapeMarkdown(`<${commit.mail}>`)}` : ""}, ${relativeTime(commit.time, now)} (${date})`,
    escapeMarkdown(commit.summary),
    `\`${commit.hash.slice(0, 8)}\``,
  ].join("\n\n");
}

const TTL = 30_000;
const cache = new Map<string, { at: number; value: Promise<unknown> }>();

function cached<T>(key: string, load: () => Promise<T>): Promise<T> {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < TTL) return hit.value as Promise<T>;
  const value = load();
  cache.set(key, { at: Date.now(), value });
  value.catch(() => cache.delete(key));
  return value;
}

export function clearBlameCache() {
  cache.clear();
}

export async function loadBlame(
  target: BlameTarget,
  repo = localStorage.getItem("l8db.versioning.repo") ?? "",
): Promise<FileBlame | null> {
  if (!repo) return null;
  const project = await cached<VersioningProject | null>(`project\0${repo}`, async () => {
    const text = await readFile(repo, PROJECT_PATH);
    return text ? parseProject(text) : null;
  });
  if (!project || project.kind !== target.kind) return null;
  const object = project.objects.find(
    (entry) =>
      entry.selection.schema === target.schema &&
      entry.selection.objectName === target.name &&
      target.types.includes(entry.selection.objectType),
  );
  const path = target.part === "body" ? object?.bodyPath : object?.path;
  if (!path) return null;
  return cached(`blame\0${repo}\0${path}`, async () => {
    const porcelain = await versioningRepository<string | null>({ action: "blame", repo, path });
    return porcelain === null ? null : { repo, path, ...parseBlame(porcelain) };
  });
}

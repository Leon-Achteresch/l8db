import { letterBits, type SearchMask } from "./search-mask";

function isAsciiAlnum(code: number): boolean {
  return (code >= 97 && code <= 122) || (code >= 65 && code <= 90) || (code >= 48 && code <= 57);
}

function isWordStart(text: string, index: number): boolean {
  if (index === 0) return true;
  const prevCode = text.charCodeAt(index - 1);
  if (prevCode < 128) {
    if (!isAsciiAlnum(prevCode)) return true;
    const curCode = text.charCodeAt(index);
    if (curCode < 128) {
      return prevCode >= 97 && prevCode <= 122 && curCode >= 65 && curCode <= 90;
    }
  }
  const previous = text[index - 1];
  const current = text[index] ?? "";
  return (
    !/[a-z0-9]/i.test(previous) ||
    (previous === previous.toLowerCase() && current !== current.toLowerCase())
  );
}

export function mayMatchWord(candidate: string, word: string): boolean {
  return matchesLower(candidate, candidate.toLowerCase(), word.toLowerCase());
}

function matchesLower(candidate: string, text: string, pattern: string): boolean {
  if (!pattern) return true;
  const first = pattern[0];
  let position = -1;
  for (let start = text.indexOf(first); start !== -1; start = text.indexOf(first, start + 1)) {
    if (isWordStart(candidate, start)) {
      position = start;
      break;
    }
  }
  if (position === -1) return false;
  for (let i = 1; i < pattern.length; i++) {
    position = text.indexOf(pattern[i], position + 1);
    if (position === -1) return false;
  }
  return true;
}

export function limitMatches<T extends { label: string; filterText?: string }>(
  items: T[],
  word: string,
  limit: number,
): { items: T[]; truncated: boolean } {
  const cap = Math.max(0, limit);
  if (!word) return { items: items.slice(0, cap), truncated: items.length > cap };
  const prefix = word.toLowerCase();
  const letters = letterBits(prefix);
  const initial = letterBits(prefix[0]);
  const matching: T[] = [];
  const prefixMatches: T[] = [];
  const otherMatches: T[] = [];
  let count = 0;
  for (const item of items as (T & Partial<SearchMask>)[]) {
    if (item.letters !== undefined && (item.letters & letters) !== letters) continue;
    if (item.starts !== undefined && (item.starts & initial) === 0) continue;
    const candidate = item.filterText ?? item.label;
    const text = candidate.toLowerCase();
    const startsWithWord = text.startsWith(prefix);
    if (!startsWithWord && !matchesLower(candidate, text, prefix)) continue;
    count++;
    if (matching.length < cap) matching.push(item);
    const bucket = startsWithWord ? prefixMatches : otherMatches;
    if (bucket.length < cap) bucket.push(item);
    if (count > cap && prefixMatches.length >= cap) {
      return { items: prefixMatches.slice(0, cap), truncated: true };
    }
  }
  if (count <= cap) return { items: matching, truncated: false };
  return {
    items: [...prefixMatches, ...otherMatches].slice(0, cap),
    truncated: true,
  };
}

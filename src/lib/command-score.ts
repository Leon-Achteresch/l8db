type Scorable = { label: string; group?: string; hint?: string; keywords?: string[] };

const UMLAUTS: Record<string, [string, string]> = {
  ä: ["a", "ae"],
  ö: ["o", "oe"],
  ü: ["u", "ue"],
  ß: ["ss", "ss"],
};

const ASCII = /^\p{ASCII}*$/u;

function foldChar(character: string, expand: boolean) {
  const lower = character.toLowerCase();
  const umlaut = UMLAUTS[lower];
  if (umlaut) return umlaut[expand ? 1 : 0];
  return ASCII.test(lower) ? lower : lower.normalize("NFD").replace(/[\u0300-\u036f]/g, "");
}

export function fold(text: string, expand = false) {
  if (ASCII.test(text)) return text.toLowerCase();
  let folded = "";
  for (const character of text) folded += foldChar(character, expand);
  return folded;
}

export function commandNeedle(query: string) {
  return fold(query.trim());
}

function matchPositions(needle: string, hay: string): number[] | null {
  const index = hay.indexOf(needle);
  if (index >= 0) return Array.from({ length: needle.length }, (_, i) => index + i);
  let best: number[] | null = null;
  let start = 0;
  while (start < hay.length) {
    let end = start;
    let matched = 0;
    for (; end < hay.length && matched < needle.length; end++) {
      if (hay[end] === needle[matched]) matched++;
    }
    if (matched < needle.length) break;
    const positions = new Array<number>(needle.length);
    matched = needle.length - 1;
    for (let i = end - 1; matched >= 0; i--) {
      if (hay[i] === needle[matched]) positions[matched--] = i;
    }
    if (!best || fuzzyScore(positions, hay) > fuzzyScore(best, hay)) best = positions;
    start = positions[0] + 1;
  }
  return best;
}

function isWordChar(code: number) {
  return (code >= 48 && code <= 57) || (code >= 97 && code <= 122);
}

function fuzzyScore(positions: number[], hay: string) {
  const span = positions[positions.length - 1] - positions[0] + 1;
  const boundary = positions[0] === 0 || !isWordChar(hay.charCodeAt(positions[0] - 1));
  return 100 + (positions.length / span) * 50 + (boundary ? 25 : 0);
}

function textScore(needle: string, hay: string) {
  if (!hay) return 0;
  if (hay === needle) return 1000;
  const index = hay.indexOf(needle);
  if (index === 0) return 800;
  if (index > 0) return isWordChar(hay.charCodeAt(index - 1)) ? 400 - index : 600 - index;
  const positions = matchPositions(needle, hay);
  return positions ? fuzzyScore(positions, hay) : 0;
}

type Haystacks = { label: string; rest: string[] };

const lowered = new WeakMap<Scorable, Haystacks[]>();

function haystacks(item: Scorable) {
  let entry = lowered.get(item);
  if (!entry) {
    const texts = [item.group ?? "", item.hint ?? "", ...(item.keywords ?? [])];
    const base = { label: fold(item.label), rest: texts.map((text) => fold(text)) };
    const expanded = { label: fold(item.label, true), rest: texts.map((text) => fold(text, true)) };
    entry =
      expanded.label === base.label && expanded.rest.every((text, i) => text === base.rest[i])
        ? [base]
        : [base, expanded];
    lowered.set(item, entry);
  }
  return entry;
}

function partScore(part: string, variants: Haystacks[]) {
  let best = 0;
  for (const { label, rest } of variants) {
    const direct = textScore(part, label);
    if (direct > best) best = direct;
    if (best >= 1000) return best;
    for (const hay of rest) {
      const score = textScore(part, hay) / 2;
      if (score > best) best = score;
    }
  }
  return best;
}

export function scoreNeedle(needle: string, item: Scorable) {
  if (!needle) return 1;
  const variants = haystacks(item);
  const tokens = needle.split(/\s+/);
  const whole = partScore(needle, variants);
  if (tokens.length === 1) return whole;
  let sum = 0;
  for (const token of tokens) {
    const score = partScore(token, variants);
    if (score === 0) return 0;
    sum += score;
  }
  return Math.max(whole, sum / tokens.length);
}

function addOriginalPositions(
  matched: Set<number>,
  positions: Set<number>,
  text: string,
  expand: boolean,
) {
  if (!positions.size) return;
  let foldedIndex = 0;
  let originalIndex = 0;
  for (const character of text) {
    const length = foldChar(character, expand).length;
    let included = false;
    for (let i = 0; i < length; i++) {
      if (positions.delete(foldedIndex++)) included = true;
    }
    if (included) {
      for (let i = 0; i < character.length; i++) matched.add(originalIndex + i);
    }
    if (!positions.size) break;
    originalIndex += character.length;
  }
}

export function commandMatchRanges(query: string, text: string) {
  const needle = commandNeedle(query);
  if (!needle) return [];
  const hay = fold(text);
  const expanded = /[äöü]/i.test(text) ? fold(text, true) : hay;
  const basePositions = new Set<number>();
  const expandedPositions = new Set<number>();
  for (const token of needle.split(/\s+/)) {
    const useExpanded = expanded !== hay && textScore(token, expanded) > textScore(token, hay);
    const positions = matchPositions(token, useExpanded ? expanded : hay);
    if (!positions) continue;
    const selected = useExpanded ? expandedPositions : basePositions;
    for (const position of positions) selected.add(position);
  }
  const matched = ASCII.test(text) ? basePositions : new Set<number>();
  if (matched !== basePositions) {
    addOriginalPositions(matched, basePositions, text, false);
    addOriginalPositions(matched, expandedPositions, text, true);
  }
  const ranges: { start: number; end: number }[] = [];
  for (const position of [...matched].sort((a, b) => a - b)) {
    const last = ranges.at(-1);
    if (last && last.end === position) last.end++;
    else ranges.push({ start: position, end: position + 1 });
  }
  return ranges;
}

export function commandScore(query: string, item: Scorable) {
  const needle = commandNeedle(query);
  if (!needle) return 1;
  return scoreNeedle(needle, item);
}

export function rankCommands<T extends Scorable>(items: T[], query: string) {
  const needle = commandNeedle(query);
  if (!needle) return items;
  const scored: { item: T; score: number }[] = [];
  for (const item of items) {
    const score = scoreNeedle(needle, item);
    if (score > 0) scored.push({ item, score });
  }
  return sortScored(scored);
}

export function sortScored<T extends Scorable>(scored: { item: T; score: number }[]) {
  return scored
    .sort((a, b) => b.score - a.score || a.item.label.length - b.item.label.length)
    .map((r) => r.item);
}

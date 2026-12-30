import { SETTINGS_TABS } from "@/features/settings/settings-sidebar";
import { fold } from "@/lib/command-score";
import { HOTKEY_COMMANDS, resolveHotkey } from "@/lib/hotkeys";
import type { SettingDefinition } from "@/lib/settings-catalog";
import { matchesKeys, parseKeys } from "./hotkey-keys";
import { SEARCH_ITEMS } from "./search-items";

export interface SettingHit extends SettingDefinition {
  tabLabel: string;
  command?: string;
}

export interface SettingHitGroup {
  tabId: string;
  label: string;
  hits: SettingHit[];
}

const SEPARATORS = /[^\p{L}\p{N}]+/u;
const FILLERS = new Set(
  "der die das den dem ich wie wo man kann ein eine einen und in im fur mit".split(" "),
);

const words = (text: string) => text.split(SEPARATORS).filter(Boolean);

function searchField(weight: number, texts: readonly string[]) {
  const folded = texts.map((text) => fold(text));
  return {
    weight,
    words: [...new Set([...folded, ...texts.map((text) => fold(text, true))].flatMap(words))],
    compact: folded.map((text) => words(text).join("")).join(" "),
  };
}

type SearchField = ReturnType<typeof searchField>;

interface IndexEntry {
  item: SettingHit;
  title: string;
  fields: SearchField[];
  minScore: number;
}

const HOTKEY_WORD_WEIGHT = 5;

const SETTING_ENTRIES: IndexEntry[] = SEARCH_ITEMS.map((item) => ({
  item,
  title: fold(item.title),
  fields: [
    searchField(100, [item.title]),
    searchField(60, item.keywords),
    searchField(30, [item.tabLabel]),
    searchField(20, [item.description]),
    searchField(10, [item.info ?? ""]),
  ],
  minScore: 0,
}));

const HOTKEY_ENTRIES: IndexEntry[] = HOTKEY_COMMANDS.map((command) => ({
  item: {
    id: `hotkey:${command.id}`,
    parentId: "hotkeys",
    tabId: "hotkeys",
    tabLabel: SETTINGS_TABS.find((tab) => tab.id === "hotkeys")?.label ?? "",
    title: command.label,
    description: command.description,
    keywords: [],
    command: command.id,
  },
  title: fold(command.label),
  fields: [
    searchField(70, [command.label]),
    searchField(14, [
      command.description,
      command.id.replace(/^[^.]+\./, "").replace(/[A-Z]/g, " $&"),
    ]),
    searchField(HOTKEY_WORD_WEIGHT, [
      "Tastenkürzel Kürzel Tastenkombination Taste Shortcut Hotkey für",
    ]),
  ],
  minScore: HOTKEY_WORD_WEIGHT,
}));

const INDEX = [...SETTING_ENTRIES, ...HOTKEY_ENTRIES];

export const SETTING_HITS = new Map(INDEX.map(({ item }) => [item.id, item]));

function typoDistance(needle: string, word: string) {
  const width = Math.min(word.length, needle.length + 2);
  let older: number[] = [];
  let previous = Array.from({ length: width + 1 }, (_, column) => column);
  for (let row = 1; row <= needle.length; row++) {
    const current = [row];
    for (let column = 1; column <= width; column++) {
      const cost = needle[row - 1] === word[column - 1] ? 0 : 1;
      current[column] = Math.min(
        previous[column] + 1,
        current[column - 1] + 1,
        previous[column - 1] + cost,
      );
      if (
        row > 1 &&
        column > 1 &&
        needle[row - 1] === word[column - 2] &&
        needle[row - 2] === word[column - 1]
      )
        current[column] = Math.min(current[column], older[column - 2] + 1);
    }
    older = previous;
    previous = current;
  }
  return Math.min(...previous);
}

function isTypo(needle: string, word: string) {
  if (needle.length < 4 || word.length < 4 || needle[0] !== word[0]) return false;
  return typoDistance(needle, word) <= (needle.length < 8 ? 1 : 2);
}

function matchQuality(needle: string, field: SearchField, tolerant: boolean) {
  let best = 0;
  for (const word of field.words) {
    if (word === needle) return 1;
    if (word.startsWith(needle)) best = Math.max(best, 0.8);
    else if (needle.length > 2 && word.includes(needle)) best = Math.max(best, 0.5);
    else if (tolerant && best === 0 && isTypo(needle, word)) best = 0.3;
  }
  if (best === 0 && needle.length > 5 && field.compact.includes(needle)) return 0.5;
  return best;
}

function rank(index: IndexEntry[], needles: string[], tolerant: boolean) {
  const phrase = needles.join(" ");
  const scored = index.map(({ item, title, fields, minScore }) => {
    let matched = 0;
    let score = title === phrase ? 50 : 0;
    for (const needle of needles) {
      const best = Math.max(
        ...fields.map((field) => field.weight * matchQuality(needle, field, tolerant)),
      );
      if (best > 0) matched++;
      score += best;
    }
    return { item, matched: score > minScore * needles.length ? matched : 0, score };
  });
  const required = tolerant ? Math.max(1, ...scored.map((entry) => entry.matched)) : needles.length;
  return scored
    .filter((entry) => entry.matched >= required)
    .sort((a, b) => b.score - a.score || a.item.title.length - b.item.title.length)
    .map((entry) => entry.item);
}

function hitsByKeys(keys: ReadonlySet<string>): SettingHit[] {
  return HOTKEY_ENTRIES.flatMap(({ item }) => {
    const bound = parseKeys(resolveHotkey(item.command ?? ""));
    return bound && matchesKeys(keys, bound) ? [{ item, size: bound.size }] : [];
  })
    .sort((a, b) => a.size - b.size)
    .map(({ item }) => item);
}

export function searchSettings(query: string, only?: ReadonlySet<string>): SettingHit[] {
  const index = only ? INDEX.filter(({ item }) => only.has(item.id)) : INDEX;
  const all = words(fold(query));
  const meaningful = all.filter((word) => !FILLERS.has(word));
  const needles = meaningful.length > 0 ? meaningful : all;
  const keys = only ? null : parseKeys(query);
  const byKeys = keys ? hitsByKeys(keys) : [];
  if (keys && keys.size > 1 && byKeys.length > 0) return byKeys;
  if (needles.length === 0) {
    if (!only) return [];
    const order = SETTINGS_TABS.map((tab) => tab.id);
    return index
      .map(({ item }) => item)
      .sort((a, b) => order.indexOf(a.tabId) - order.indexOf(b.tabId));
  }
  const exact = [...new Set([...byKeys, ...rank(index, needles, false)])];
  return exact.length > 0 ? exact : rank(index, needles, true);
}

export function groupSettingHits(hits: SettingHit[]): SettingHitGroup[] {
  const groups = new Map<string, SettingHitGroup>();
  for (const hit of hits) {
    const group = groups.get(hit.tabId);
    if (group) group.hits.push(hit);
    else groups.set(hit.tabId, { tabId: hit.tabId, label: hit.tabLabel, hits: [hit] });
  }
  return [...groups.values()];
}

export function titleHighlight(query: string, title: string) {
  const texts = [fold(title), fold(title, true)];
  return words(fold(query))
    .filter((word) => texts.some((text) => text.includes(word)))
    .join(" ");
}

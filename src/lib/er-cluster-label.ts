import type { ERTable } from "@/lib/db";
import { erTableKeyOf } from "@/lib/er-focus";

const genericWords = new Set([
  "t",
  "tb",
  "tbl",
  "table",
  "tables",
  "pk",
  "fk",
  "id",
  "ref",
  "map",
  "link",
  "links",
  "rel",
  "relation",
  "relations",
  "tmp",
  "temp",
  "v",
  "view",
  "app",
  "db",
  "dbo",
  "public",
  "col",
  "column",
  "parent",
  "name",
  "created",
  "updated",
  "deleted",
  "at",
  "date",
  "time",
  "uuid",
  "key",
  "type",
  "status",
  "value",
  "data",
]);
const entityNames: Record<string, string> = {
  user: "Benutzer",
  role: "Rollen",
  permission: "Rechte",
  session: "Sitzungen",
  account: "Konten",
  auth: "Zugriff",
  order: "Bestellungen",
  item: "Positionen",
  customer: "Kunden",
  product: "Produkte",
  invoice: "Rechnungen",
  payment: "Zahlungen",
  project: "Projekte",
  task: "Aufgaben",
  team: "Teams",
  organization: "Organisationen",
  document: "Dokumente",
  comment: "Kommentare",
  post: "Beiträge",
  category: "Kategorien",
  categories: "Kategorien",
  inventory: "Bestand",
  warehouse: "Lager",
  stock: "Bestand",
  event: "Ereignisse",
  audit: "Protokolle",
  log: "Protokolle",
  notification: "Benachrichtigungen",
  file: "Dateien",
  media: "Medien",
  report: "Berichte",
  sales: "Verkauf",
  address: "Adressen",
  addresses: "Adressen",
  contact: "Kontakte",
};

const EMPTY_TERMS: readonly string[] = [];
const COLUMN_TERMS_CACHE_LIMIT = 2048;
const columnTermsCache = new Map<string, readonly string[]>();

function titleCase(word: string): string {
  if (word.length === 0) return "";
  const first = word.charCodeAt(0);
  if (first >= 97 && first <= 122) return String.fromCharCode(first - 32) + word.slice(1);
  if (first < 128) return word;
  return word.charAt(0).toLocaleUpperCase("de") + word.slice(1);
}

function mapTermWord(word: string): string {
  const direct = entityNames[word];
  if (direct !== undefined) return direct;
  if (word.charCodeAt(word.length - 1) === 115) {
    const singular = entityNames[word.slice(0, -1)];
    if (singular !== undefined) return singular;
  }
  return titleCase(word);
}

function entityTermsAscii(name: string): readonly string[] | null {
  const len = name.length;
  for (let i = 0; i < len; i++) {
    if (name.charCodeAt(i) >= 128) return null;
  }
  let terms: string[] | null = null;
  let start = -1;
  let hasUpper = false;
  for (let i = 0; i <= len; i++) {
    const code = i < len ? name.charCodeAt(i) : 0;
    const isUpper = code >= 65 && code <= 90;
    const isLower = code >= 97 && code <= 122;
    const isLetter = isUpper || isLower;
    if (start >= 0 && isUpper && i > start) {
      const prev = name.charCodeAt(i - 1);
      if (prev >= 97 && prev <= 122) {
        if (i - start > 1) {
          const raw = name.slice(start, i);
          const word = hasUpper ? raw.toLowerCase() : raw;
          if (!genericWords.has(word)) {
            if (!terms) terms = [];
            terms.push(mapTermWord(word));
          }
        }
        start = i;
        hasUpper = true;
        continue;
      }
    }
    if (isLetter) {
      if (start < 0) {
        start = i;
        hasUpper = isUpper;
      } else if (isUpper) {
        hasUpper = true;
      }
    } else if (start >= 0) {
      if (i - start > 1) {
        const raw = name.slice(start, i);
        const word = hasUpper ? raw.toLowerCase() : raw;
        if (!genericWords.has(word)) {
          if (!terms) terms = [];
          terms.push(mapTermWord(word));
        }
      }
      start = -1;
      hasUpper = false;
    }
  }
  return terms ?? EMPTY_TERMS;
}

function entityTerms(name: string): readonly string[] {
  const ascii = entityTermsAscii(name);
  if (ascii !== null) return ascii;
  const parts = name
    .replace(/([a-z])([A-Z])/g, "$1_$2")
    .toLocaleLowerCase("de")
    .split(/[^\p{L}]+/u);
  const out: string[] = [];
  for (let i = 0; i < parts.length; i++) {
    const word = parts[i];
    if (word.length > 1 && !genericWords.has(word)) out.push(mapTermWord(word));
  }
  return out.length > 0 ? out : EMPTY_TERMS;
}

function columnEntityTerms(name: string): readonly string[] {
  const cached = columnTermsCache.get(name);
  if (cached !== undefined) return cached;
  const result = entityTerms(name);
  if (columnTermsCache.size >= COLUMN_TERMS_CACHE_LIMIT) columnTermsCache.clear();
  columnTermsCache.set(name, result);
  return result;
}

export function createErClusterLabel(
  tables: ERTable[],
  degrees: Map<string, number> | number[],
  index: number,
  isolated: boolean,
): string {
  const terms = new Map<string, number>();
  const seen = new Set<string>();
  const isArray = Array.isArray(degrees);
  for (let t = 0; t < tables.length; t++) {
    const table = tables[t];
    const tableTerms = entityTerms(table.name);
    if (tableTerms.length === 1) {
      const term = tableTerms[0];
      const deg = isArray ? (degrees[t] ?? 0) : (degrees.get(erTableKeyOf(table)) ?? 0);
      terms.set(term, (terms.get(term) ?? 0) + 2 + Math.sqrt(deg));
      continue;
    }
    seen.clear();
    if (tableTerms.length > 1) {
      for (let i = 0; i < tableTerms.length; i++) seen.add(tableTerms[i]);
    } else {
      const cols = table.columns;
      for (let c = 0; c < cols.length; c++) {
        const colTerms = columnEntityTerms(cols[c].name);
        for (let i = 0; i < colTerms.length; i++) seen.add(colTerms[i]);
      }
    }
    if (seen.size === 0) continue;
    const deg = isArray ? (degrees[t] ?? 0) : (degrees.get(erTableKeyOf(table)) ?? 0);
    const weight = 2 + Math.sqrt(deg);
    for (const name of seen) terms.set(name, (terms.get(name) ?? 0) + weight);
  }
  if (terms.size === 0) {
    const schema = titleCase(tables[0]?.schema ?? "Schema");
    return `${schema} · ${isolated ? "Tabellengruppe " : "Beziehungsgruppe "}${index + 1}`;
  }
  if (terms.size === 1) {
    const only = terms.keys().next().value as string;
    return `${only} · ${isolated ? "Tabellengruppe " : "Beziehungsgruppe "}${index + 1}`;
  }
  const ranked = [...terms]
    .sort(([a, weightA], [b, weightB]) => weightB - weightA || a.localeCompare(b, "de"))
    .map(([term]) => term);
  return `${ranked[0]} & ${ranked[1]}`;
}

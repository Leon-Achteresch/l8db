import { STORAGE_BACKUP_PREFIX } from "@/lib/app-storage";

const LABELS: Record<string, string> = {
  "l8db.table-tabs": "Tabs",
  "l8db.query-history": "Abfrageverlauf",
  "l8db.tasks": "Aufgaben",
  "l8db.settings": "Einstellungen",
  "l8db.connections": "Verbindungen",
  "l8db.editor-view-state": "Editor-Positionen",
  "l8db.object-drafts": "Objekt-Entwürfe",
  "l8db.saved-queries": "Gespeicherte Abfragen",
  "l8db.saved-tabs": "Gespeicherte Tab-Sets",
  "l8db.snippets": "Snippets",
  "l8db.table-view-state": "Tabellenansichten",
  "l8db.table-column-prefs": "Spaltenbreiten",
  "l8db.result-charts": "Ergebnis-Diagramme",
  "l8db.db-selection": "Datenbankauswahl",
  "l8db.transactions": "Transaktionen",
  "l8db.notebook": "Notebooks",
  "l8db.hotkeys": "Tastenkürzel",
  "l8db.palette-history": "Befehlsverlauf",
  "l8db.sidebar-search-history": "Suchverlauf",
  "l8db.export-templates": "Exportvorlagen",
  "l8db.views": "Ansichten",
  "l8db.ai": "KI",
  "l8db.boot": "Darstellung beim Start",
  "l8db.snapshot": "Letzte Verbindung",
  "l8db-dashboards": "Dashboards",
  "l8db.team": "Team-Verbindungen",
  "l8db.tour": "Rundgang",
  "l8db.blog-suggestions": "Blog-Hinweise",
  "l8db.feature-videos": "Funktionsvideos",
  "l8db.secret-edits": "Passwort-Änderungen",
  "l8db.schema-compare": "Schema-Vergleich",
  "l8db.home-layout": "Startseite",
  "l8db.split-view": "Geteilte Ansicht",
  "l8db.workbench": "Arbeitsbereich",
  "l8db.query-workspace": "Abfrage-Arbeitsbereich",
  "l8db.sync": "Synchronisierung",
  "l8db.discovery.achievements": "Entdecken · Erfolge",
  "l8db.discovery.feedback": "Entdecken · Rückmeldungen",
  "l8db.discovery.hotspots": "Entdecken · Hinweispunkte",
  "l8db.discovery.lessons": "Entdecken · Lektionen",
  "l8db.discovery.modifier-overlay": "Entdecken · Tastenhilfe",
  "l8db.discovery.promoter": "Entdecken · Funktionstipps",
  "l8db.discovery.recap": "Entdecken · Rückblick",
  "l8db.discovery.related": "Entdecken · Verwandte Funktionen",
  "l8db.discovery.roadmap": "Entdecken · Roadmap",
  "l8db.discovery.spotlight": "Entdecken · Spotlight",
  "l8db.discovery.team-tips": "Entdecken · Team-Tipps",
  "l8db.discovery.usage": "Entdecken · Funktionsnutzung",
  "l8db.discovery.wait-tips": "Entdecken · Wartetipps",
};

const PREFIX_LABELS: [string, string][] = [
  ["l8db.new-feature-seen", "Neu-Markierungen"],
  ["l8db.discovery.", "Entdecken"],
  ["l8db.island.", "Statusinsel"],
  ["l8db.usage-statistics.", "Nutzungsstatistik"],
  ["l8db.sync-", "Synchronisierung"],
];

export const PROTECTED_STORAGE_KEYS = new Set(["l8db.connections"]);
export const CONNECTION_REMOVABLE_KEYS = new Set([
  "l8db.table-tabs",
  "l8db.query-history",
  "l8db.db-selection",
  "l8db.object-drafts",
  "l8db.table-view-state",
  "l8db.tasks",
  "l8db-dashboards",
]);

export interface StorageArea {
  key: string;
  label: string;
  bytes: number;
}

export interface ConnectionShare {
  bytes: number;
  areas: Map<string, number>;
}

export function entryBytes(key: string, value: string) {
  return (key.length + value.length) * 2;
}

export function storageLabel(key: string): string {
  if (key.startsWith(STORAGE_BACKUP_PREFIX))
    return `Sicherung: ${storageLabel(key.slice(STORAGE_BACKUP_PREFIX.length))}`;
  return (
    LABELS[key] ??
    PREFIX_LABELS.find(([prefix]) => key.startsWith(prefix))?.[1] ??
    key.replace(/^l8db[.-]/, "")
  );
}

export function storageAreas(entries: Iterable<[string, string]>): StorageArea[] {
  return [...entries]
    .map(([key, value]) => ({ key, label: storageLabel(key), bytes: entryBytes(key, value) }))
    .sort((a, b) => b.bytes - a.bytes);
}

function ownerOfKey(prop: string, parent: string | undefined, known: Set<string>) {
  if (parent?.endsWith("ByConnection") || known.has(prop)) return prop;
  if (prop.charCodeAt(0) !== 91) return undefined;
  if (prop.charCodeAt(1) === 34) {
    const end = prop.indexOf('"', 2);
    if (end !== -1 && prop.indexOf("\\", 2) === -1) {
      const first = prop.slice(2, end);
      if (known.has(first)) {
        const next = prop.charCodeAt(end + 1);
        if (next === 44 || next === 93) return first;
      }
    }
  }
  try {
    const parsed = JSON.parse(prop) as unknown;
    if (Array.isArray(parsed) && typeof parsed[0] === "string" && known.has(parsed[0]))
      return parsed[0];
  } catch {}
  return undefined;
}

function ownerOfValue(value: unknown) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const obj = value as Record<string, unknown>;
  const c1 = obj.connectionId;
  if (typeof c1 === "string" && c1) return c1;
  const c2 = obj.closedConnectionId;
  if (typeof c2 === "string" && c2) return c2;
  return undefined;
}

function walkRead(
  node: unknown,
  parent: string | undefined,
  known: Set<string>,
  found: (owner: string, value: unknown, keyLength: number) => void,
): void {
  if (Array.isArray(node)) {
    for (let i = 0; i < node.length; i++) {
      const item = node[i];
      const owner = ownerOfValue(item);
      if (owner === undefined) walkRead(item, undefined, known, found);
      else found(owner, item, 0);
    }
    return;
  }
  if (!node || typeof node !== "object") return;
  const obj = node as Record<string, unknown>;
  for (const prop in obj) {
    const child = obj[prop];
    const owner = ownerOfKey(prop, parent, known) ?? ownerOfValue(child);
    if (owner === undefined) walkRead(child, prop, known, found);
    else found(owner, child, prop.length);
  }
}

function walkRemove(
  node: unknown,
  parent: string | undefined,
  known: Set<string>,
  remove: string,
  onRemoved: () => void,
): unknown {
  if (Array.isArray(node)) {
    let items: unknown[] | null = null;
    for (let i = 0; i < node.length; i++) {
      const item = node[i];
      const owner = ownerOfValue(item);
      if (owner === undefined) {
        const nextItem = walkRemove(item, undefined, known, remove, onRemoved);
        if (nextItem !== item && items === null) items = node.slice(0, i);
        if (items !== null) items.push(nextItem);
      } else if (owner === remove) {
        onRemoved();
        if (items === null) items = node.slice(0, i);
      } else if (items !== null) {
        items.push(item);
      }
    }
    return items ?? node;
  }
  if (!node || typeof node !== "object") return node;
  const obj = node as Record<string, unknown>;
  let result: Record<string, unknown> | null = null;
  const keys = Object.keys(obj);
  for (let i = 0; i < keys.length; i++) {
    const prop = keys[i];
    const child = obj[prop];
    const owner = ownerOfKey(prop, parent, known) ?? ownerOfValue(child);
    if (owner === undefined) {
      const nextChild = walkRemove(child, prop, known, remove, onRemoved);
      if (nextChild !== child && result === null) {
        result = {};
        for (let j = 0; j < i; j++) result[keys[j]] = obj[keys[j]];
      }
      if (result !== null) result[prop] = nextChild;
    } else if (owner === remove) {
      onRemoved();
      if (result === null) {
        result = {};
        for (let j = 0; j < i; j++) result[keys[j]] = obj[keys[j]];
      }
    } else if (result !== null) {
      result[prop] = child;
    }
  }
  return result ?? obj;
}

function parse(value: string): unknown {
  try {
    return JSON.parse(value);
  } catch {
    return undefined;
  }
}

export function connectionShares(
  entries: Iterable<[string, string]>,
  connectionIds: Iterable<string>,
): Map<string, ConnectionShare> {
  const known = new Set(connectionIds);
  const shares = new Map<string, ConnectionShare>();
  for (const [key, value] of entries) {
    if (PROTECTED_STORAGE_KEYS.has(key)) continue;
    const parsed = parse(value);
    if (!parsed || typeof parsed !== "object") continue;
    walkRead(parsed, undefined, known, (owner, child, keyLength) => {
      const bytes = (keyLength + JSON.stringify(child).length) * 2;
      let share = shares.get(owner);
      if (!share) {
        share = { bytes: 0, areas: new Map() };
        shares.set(owner, share);
      }
      share.bytes += bytes;
      share.areas.set(key, (share.areas.get(key) ?? 0) + bytes);
    });
  }
  return shares;
}

export function withoutConnection(
  key: string,
  value: string,
  connectionId: string,
  connectionIds: Iterable<string>,
): string | null {
  if (!CONNECTION_REMOVABLE_KEYS.has(key)) return null;
  const parsed = parse(value);
  if (!parsed || typeof parsed !== "object") return null;
  let removed = false;
  const known = new Set(connectionIds);
  known.add(connectionId);
  const next = walkRemove(parsed, undefined, known, connectionId, () => {
    removed = true;
  });
  return removed ? JSON.stringify(next) : null;
}

export function formatBytes(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB"];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  return `${value.toLocaleString("de-DE", { maximumFractionDigits: value < 10 ? 1 : 0 })} ${units[unit]}`;
}

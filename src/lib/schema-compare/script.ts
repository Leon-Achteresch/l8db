import type { CatalogObject, CatalogObjectType, DatabaseKind } from "@/lib/db";
import { attributeValue, CONTAINER_TYPES, quoteName } from "./diff";
import { addColumnCheck, castCheck, columnChecks, type DataCheck, keyCheck } from "./precheck";
import type { CompareResult, DiffItem } from "./types";
import { OBJECT_TYPE_META } from "./types";

export interface SyncStatement {
  key: string;
  sql: string;
  plsql: boolean;
  dangerous: boolean;
  phase: number;
  checks?: DataCheck[];
  backup?: { guard: string; rename: string };
}

export interface SyncScript {
  statements: SyncStatement[];
  warnings: string[];
}

const PLSQL_TYPES = new Set<CatalogObjectType>([
  "function",
  "procedure",
  "package",
  "package_body",
  "type",
  "type_body",
  "trigger",
]);

const VIEW_TYPES = new Set<CatalogObjectType>(["view", "materialized_view"]);

const DROP_PHASE: Partial<Record<CatalogObjectType, number>> = {
  trigger: 0,
  comment: 0.5,
  grant: 0.5,
  policy: 0.5,
  view: 2,
  materialized_view: 2,
  package_body: 3,
  type_body: 3,
  function: 3,
  procedure: 3,
  synonym: 3,
  package: 3.5,
  constraint: 4,
  index: 4,
  column: 5,
  table: 6,
  sequence: 7,
  type: 7.5,
};

const CREATE_PHASE: Partial<Record<CatalogObjectType, number>> = {
  type: 10,
  sequence: 11,
  table: 12,
  column: 13,
  constraint: 14,
  view: 17,
  materialized_view: 17,
  index: 19,
  synonym: 19.5,
  package: 20,
  function: 20.5,
  procedure: 20.5,
  package_body: 21,
  type_body: 21,
  trigger: 22,
  policy: 23,
  comment: 24,
  grant: 25,
};

export const PRE_TRANSACTION_PHASE = -1;
const FK_DROP_PHASE = 1;
const FK_CREATE_PHASE = 16;
const POSTGRES_ROUTINE_PHASE = 11.5;
const POSTGRES_ROUTINE_DROP_PHASE = 6.5;
const SEQUENCE_OWNER_PHASE = 13.5;
const SORTED_TYPES = new Set<CatalogObjectType>(["view", "materialized_view", "type"]);
const ORACLE_DEFERRED_PHASE = 21.5;
const ORACLE_CALLABLE = new Set<CatalogObjectType>(["function", "package", "synonym"]);
const IDENTIFIER = /[\p{L}\p{N}_$#]+/gu;
const TRIGGER_TABLE = /\bON\s+("(?:[^"]|"")+"|[\p{L}\p{N}_$#]+)(\s*\.)?/giu;
const VIRTUAL_RE = /\bVIRTUAL\b/i;
const PG_UNIQUE_INDEX_RE = /^CREATE UNIQUE INDEX/i;
const MSSQL_UNIQUE_RE = /^CREATE UNIQUE /i;
const ORG_INDEX_RE = /ORGANIZATION INDEX/i;
const PRIMARY_KEY_RE = /\bPRIMARY KEY\b/;
const COMMENT_IS_RE = /\sIS\s'[\s\S]*'$/;
const GRANT_OPT_RE = / WITH GRANT OPTION$/;
const GRANT_REVOKE_RE = /^GRANT (.+?) ON (.+) TO (.+)$/s;
const DQUOTE_ESC_RE = /""/g;
const BACKTICK_ESC_RE = /``/g;
const RBRACKET_ESC_RE = /]]/g;
const SQUOTE_RE = /'/g;

function isAsciiIdentChar(c: number): boolean {
  return (
    (c >= 65 && c <= 90) ||
    (c >= 97 && c <= 122) ||
    (c >= 48 && c <= 57) ||
    c === 95 ||
    c === 36 ||
    c === 35
  );
}

function commented(sql: string, index: number): boolean {
  if (index < 2) return false;
  const maxStart = index - 2;
  if (sql.lastIndexOf("/*", maxStart) > sql.lastIndexOf("*/", maxStart)) return true;
  const lineStart = sql.lastIndexOf("\n", index - 1) + 1;
  const dash = sql.indexOf("--", lineStart);
  return dash !== -1 && dash <= maxStart;
}

function qualifyTriggerTable(ddl: string, parent: string, prefix: string): string {
  TRIGGER_TABLE.lastIndex = 0;
  for (let match = TRIGGER_TABLE.exec(ddl); match !== null; match = TRIGGER_TABLE.exec(ddl)) {
    const raw = match[1];
    const name =
      raw.charCodeAt(0) === 34 ? raw.slice(1, -1).replace(DQUOTE_ESC_RE, '"') : raw.toUpperCase();
    if (name !== parent || commented(ddl, match.index)) continue;
    if (match[2]) return ddl;
    const start = match.index + match[0].length - raw.length;
    return `${ddl.slice(0, start)}${prefix}${ddl.slice(start)}`;
  }
  return ddl;
}

function addAllIdentifiers(sql: string, out: Set<string>): void {
  const len = sql.length;
  let i = 0;
  while (i < len) {
    const c = sql.charCodeAt(i);
    if (c >= 128) {
      IDENTIFIER.lastIndex = 0;
      for (let m = IDENTIFIER.exec(sql); m !== null; m = IDENTIFIER.exec(sql))
        out.add(m[0].toLowerCase());
      return;
    }
    if (!isAsciiIdentChar(c)) {
      i++;
      continue;
    }
    const start = i;
    i++;
    while (i < len) {
      const ch = sql.charCodeAt(i);
      if (ch >= 128) {
        IDENTIFIER.lastIndex = 0;
        for (let m = IDENTIFIER.exec(sql); m !== null; m = IDENTIFIER.exec(sql))
          out.add(m[0].toLowerCase());
        return;
      }
      if (!isAsciiIdentChar(ch)) break;
      i++;
    }
    out.add(sql.slice(start, i).toLowerCase());
  }
}

interface WordFilter {
  firstAscii: Uint8Array;
  minLen: number;
  maxLen: number;
}

function buildWordFilter(sets: Set<string>[]): WordFilter {
  const firstAscii = new Uint8Array(128);
  let minLen = Number.MAX_SAFE_INTEGER;
  let maxLen = 0;
  for (let s = 0; s < sets.length; s++) {
    for (const word of sets[s]) {
      const len = word.length;
      if (len === 0) continue;
      if (len < minLen) minLen = len;
      if (len > maxLen) maxLen = len;
      const c = word.charCodeAt(0);
      if (c < 128) {
        firstAscii[c] = 1;
        if (c >= 97 && c <= 122) firstAscii[c - 32] = 1;
        else if (c >= 65 && c <= 90) firstAscii[c + 32] = 1;
      }
    }
  }
  return { firstAscii, minLen, maxLen };
}

function hasIdentifierIn(sql: string, targets: Set<string>, filter: WordFilter): boolean {
  const len = sql.length;
  const firstAscii = filter.firstAscii;
  const minLen = filter.minLen;
  const maxLen = filter.maxLen;
  let i = 0;
  while (i < len) {
    const c = sql.charCodeAt(i);
    if (c >= 128) {
      IDENTIFIER.lastIndex = 0;
      for (let m = IDENTIFIER.exec(sql); m !== null; m = IDENTIFIER.exec(sql))
        if (targets.has(m[0].toLowerCase())) return true;
      return false;
    }
    if (!isAsciiIdentChar(c)) {
      i++;
      continue;
    }
    const start = i;
    i++;
    while (i < len) {
      const ch = sql.charCodeAt(i);
      if (ch >= 128) {
        IDENTIFIER.lastIndex = 0;
        for (let m = IDENTIFIER.exec(sql); m !== null; m = IDENTIFIER.exec(sql))
          if (targets.has(m[0].toLowerCase())) return true;
        return false;
      }
      if (!isAsciiIdentChar(ch)) break;
      i++;
    }
    const wordLen = i - start;
    if (
      wordLen >= minLen &&
      wordLen <= maxLen &&
      firstAscii[c] === 1 &&
      targets.has(sql.slice(start, i).toLowerCase())
    )
      return true;
  }
  return false;
}

function scanViewDeps(
  sql: string,
  selfLower: string,
  callable: Set<string>,
  viewNames: Set<string>,
  filter: WordFilter,
): string[] | null {
  const refs: string[] = [];
  const len = sql.length;
  const firstAscii = filter.firstAscii;
  const minLen = filter.minLen;
  const maxLen = filter.maxLen;
  let i = 0;
  while (i < len) {
    const c = sql.charCodeAt(i);
    if (c >= 128) {
      refs.length = 0;
      IDENTIFIER.lastIndex = 0;
      for (let m = IDENTIFIER.exec(sql); m !== null; m = IDENTIFIER.exec(sql)) {
        const word = m[0].toLowerCase();
        if (word === selfLower) continue;
        if (callable.has(word)) return null;
        if (viewNames.has(word)) refs.push(word);
      }
      return refs;
    }
    if (!isAsciiIdentChar(c)) {
      i++;
      continue;
    }
    const start = i;
    i++;
    while (i < len) {
      const ch = sql.charCodeAt(i);
      if (ch >= 128) {
        refs.length = 0;
        IDENTIFIER.lastIndex = 0;
        for (let m = IDENTIFIER.exec(sql); m !== null; m = IDENTIFIER.exec(sql)) {
          const word = m[0].toLowerCase();
          if (word === selfLower) continue;
          if (callable.has(word)) return null;
          if (viewNames.has(word)) refs.push(word);
        }
        return refs;
      }
      if (!isAsciiIdentChar(ch)) break;
      i++;
    }
    const wordLen = i - start;
    if (wordLen < minLen || wordLen > maxLen || firstAscii[c] !== 1) continue;
    const word = sql.slice(start, i).toLowerCase();
    if (word === selfLower) continue;
    if (callable.has(word)) return null;
    if (viewNames.has(word)) refs.push(word);
  }
  return refs;
}

function routineHeader(ddl: string): string {
  return ddl.split(/\n(?:AS |BEGIN ATOMIC|RETURN )/)[0];
}

function referencesColumn(expression: string, column: string, kind?: DatabaseKind): boolean {
  const name = column.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return (
    expression.includes(quoteName(column, kind)) ||
    new RegExp(`(^|[^\\w$#"\`[])${name}(?![\\w$#])`, "i").test(expression)
  );
}

function isForeignKey(object: CatalogObject): boolean {
  return object.object_type === "constraint" && object.attributes.kind === "R";
}

function label(object: CatalogObject): string {
  const name =
    object.parent && object.parent !== object.name
      ? `${object.parent}.${object.name}`
      : object.name;
  return `${OBJECT_TYPE_META[object.object_type].label} ${name}`;
}

interface Dependency {
  name: string;
  key: string;
  body: string;
  deps?: string[] | null;
}

interface Named {
  type: CatalogObjectType;
  name: string;
}

function mentions(sql: string, name: string, kind?: DatabaseKind): boolean {
  const pattern = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(
    `\\.\\s*(?:${pattern(quoteName(name, kind))}|${pattern(name)}(?![\\w$#]))`,
    "i",
  ).test(sql);
}

function dependsOn(object: CatalogObject, other: Named, text: string, kind: DatabaseKind) {
  return object.depends_on
    ? object.depends_on.includes(`${other.type}:${other.name}`)
    : mentions(text, other.name, kind);
}

const QUALIFIED_NAME =
  /\.\s*(?:"((?:[^"]|"")*)"|`((?:[^`]|``)*)`|\[((?:[^\]]|\]\])*)\]|([\w$#]+))/g;

function qualifiedNames(sql: string): Set<string> {
  const names = new Set<string>();
  QUALIFIED_NAME.lastIndex = 0;
  for (let match = QUALIFIED_NAME.exec(sql); match !== null; match = QUALIFIED_NAME.exec(sql)) {
    const name =
      match[1]?.replace(DQUOTE_ESC_RE, '"') ??
      match[2]?.replace(BACKTICK_ESC_RE, "`") ??
      match[3]?.replace(RBRACKET_ESC_RE, "]") ??
      match[4];
    names.add(name.toLowerCase());
  }
  return names;
}

function heapPush(heap: number[], value: number): void {
  heap.push(value);
  let i = heap.length - 1;
  while (i > 0) {
    const parent = (i - 1) >> 1;
    if (heap[parent] <= heap[i]) break;
    const tmp = heap[parent];
    heap[parent] = heap[i];
    heap[i] = tmp;
    i = parent;
  }
}

function heapPop(heap: number[]): number {
  const top = heap[0];
  const last = heap.pop() as number;
  const len = heap.length;
  if (len > 0) {
    heap[0] = last;
    let i = 0;
    while (true) {
      const left = (i << 1) + 1;
      const right = left + 1;
      let smallest = i;
      if (left < len && heap[left] < heap[smallest]) smallest = left;
      if (right < len && heap[right] < heap[smallest]) smallest = right;
      if (smallest === i) break;
      const tmp = heap[i];
      heap[i] = heap[smallest];
      heap[smallest] = tmp;
      i = smallest;
    }
  }
  return top;
}

function sortByDependencies(
  group: SyncStatement[],
  dependencies: Map<SyncStatement, Dependency>,
  reverse: boolean,
  warnings: string[],
): SyncStatement[] {
  const len = group.length;
  if (len <= 1 || dependencies.size === 0) return group;
  const exact = new Map<string, number[]>();
  const loose = new Map<string, number[]>();
  const depsList = new Array<Dependency | undefined>(len);
  const add = (map: Map<string, number[]>, name: string, index: number) => {
    let list = map.get(name);
    if (!list) {
      list = [index];
      map.set(name, list);
    } else {
      list.push(index);
    }
  };
  for (let index = 0; index < len; index++) {
    const dependency = dependencies.get(group[index]);
    if (!dependency) continue;
    depsList[index] = dependency;
    add(exact, dependency.key, index);
    add(loose, dependency.name.toLowerCase(), index);
  }
  if (exact.size === 0) return group;
  const next: (number[] | undefined)[] = new Array(len);
  const blockers = new Int32Array(len);
  const edgeMark = new Int32Array(len);
  edgeMark.fill(-1);
  const addEdge = (index: number, other: number) => {
    if (other === index || edgeMark[other] === index) return;
    edgeMark[other] = index;
    const first = reverse ? index : other;
    const then = reverse ? other : index;
    let list = next[first];
    if (!list) {
      list = [then];
      next[first] = list;
    } else {
      list.push(then);
    }
    blockers[then]++;
  };
  for (let index = 0; index < len; index++) {
    const dependency = depsList[index];
    if (dependency?.deps) {
      const deps = dependency.deps;
      for (let d = 0; d < deps.length; d++) {
        const targets = exact.get(deps[d]);
        if (!targets) continue;
        for (let t = 0; t < targets.length; t++) addEdge(index, targets[t]);
      }
    } else {
      const names = qualifiedNames(dependency?.body ?? group[index].sql);
      for (const name of names) {
        const targets = loose.get(name);
        if (!targets) continue;
        for (let t = 0; t < targets.length; t++) addEdge(index, targets[t]);
      }
    }
  }
  const ready: number[] = [];
  for (let index = 0; index < len; index++) if (blockers[index] === 0) ready.push(index);
  const order: SyncStatement[] = [];
  while (ready.length > 0) {
    const index = heapPop(ready);
    order.push(group[index]);
    const outgoing = next[index];
    if (!outgoing) continue;
    for (let i = 0; i < outgoing.length; i++) {
      const then = outgoing[i];
      if (--blockers[then] === 0) heapPush(ready, then);
    }
  }
  if (order.length < len) {
    const cycleNames: string[] = [];
    for (let index = 0; index < len; index++) {
      if (blockers[index] > 0) {
        cycleNames.push(depsList[index]?.name ?? group[index].sql.slice(0, 60));
        order.push(group[index]);
      }
    }
    warnings.push(
      `Zyklische Abhängigkeit zwischen ${cycleNames.join(", ")}: Diese Anweisungen stehen in der ursprünglichen Reihenfolge und können fehlschlagen.`,
    );
  }
  return order;
}

function unicodeText(value: string): string {
  return `N'${value.replace(SQUOTE_RE, "''")}'`;
}

function sqliteAddable(column: CatalogObject): boolean {
  const attributes = column.attributes;
  const fallback = attributes.default?.trim() ?? "";
  return (
    !attributes.generated?.endsWith("STORED") &&
    !/\b(?:PRIMARY|UNIQUE|REFERENCES|CHECK)\b/i.test(column.ddl) &&
    (attributes.nullable !== "NO" || (fallback !== "" && fallback.toUpperCase() !== "NULL")) &&
    !fallback.startsWith("(") &&
    !/^CURRENT_/i.test(fallback)
  );
}

function sameAttributes(a: CatalogObject | null, b: CatalogObject | null): boolean {
  if (!a || !b) return false;
  const aAttrs = a.attributes;
  const bAttrs = b.attributes;
  for (const key in aAttrs) if (aAttrs[key] !== bAttrs[key]) return false;
  for (const key in bAttrs) if (!(key in aAttrs) && bAttrs[key] !== undefined) return false;
  return true;
}

export function activeRenames(
  items: DiffItem[],
  renames: Readonly<Record<string, string>>,
  existingByKey?: Map<string, DiffItem>,
): Map<string, DiffItem> {
  const out = new Map<string, DiffItem>();
  const entries = Object.entries(renames);
  if (entries.length === 0) return out;
  let byKey = existingByKey;
  if (!byKey) {
    byKey = new Map();
    for (let i = 0; i < items.length; i++) byKey.set(items[i].key, items[i]);
  }
  for (let i = 0; i < entries.length; i++) {
    const [from, to] = entries[i];
    const added = byKey.get(from);
    const dropped = byKey.get(to);
    if (
      added?.type === "column" &&
      dropped?.type === "column" &&
      added.status === "only_source" &&
      dropped.status === "only_target" &&
      added.parent === dropped.parent
    )
      out.set(from, dropped);
  }
  return out;
}

export function buildSyncScript(
  result: CompareResult,
  selected: Readonly<Record<string, boolean>>,
  renames: Readonly<Record<string, string>> = {},
): SyncScript {
  const kind = result.kind;
  const oracle = kind === "oracle";
  const postgres = kind === "postgres";
  const mysql = kind === "mysql";
  const mssql = kind === "mssql";
  const sqlite = kind === "sqlite";
  const q = (name: string) => quoteName(name, kind);
  const schema = result.targetSchema;
  const qualified = (name: string) => `${q(schema)}.${q(name)}`;
  const statements: SyncStatement[] = [];
  const dependencies = new Map<SyncStatement, Dependency>();
  if (result.omitted)
    return {
      statements: [],
      warnings: [
        `Limit erreicht: ${result.omitted} weitere Unterschiede fehlen im Vergleich. Ein Synchronisationsskript entsteht erst ohne Limit, damit keine Abhängigkeiten oder Spaltendaten verloren gehen.`,
      ],
    };
  const warnings: string[] = [];
  const seen = new Set<string>();
  let key = "";
  const items = result.items;
  const byKey = new Map<string, DiffItem>();
  const byParent = new Map<string, DiffItem[]>();
  const partitionTables: DiffItem[] = [];
  const createdRelations: DiffItem[] = [];
  const droppedRelations: DiffItem[] = [];
  const materializedViews = new Set<string>();
  const existingTables = new Set<string>();
  const callable = new Set<string>();
  const pendingViewItems: DiffItem[] = [];
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    byKey.set(item.key, item);
    if (item.parent !== null) {
      let list = byParent.get(item.parent);
      if (!list) {
        list = [item];
        byParent.set(item.parent, list);
      } else {
        list.push(item);
      }
    }
    const type = item.type;
    if (type === "table") {
      if (item.target) {
        if (item.target.attributes.partition_of) partitionTables.push(item);
        if (item.status !== "only_source") existingTables.add(item.name);
      }
      if (selected[item.key]) {
        if (item.status === "only_source") createdRelations.push(item);
        else if (item.status === "only_target") droppedRelations.push(item);
      }
    } else if (VIEW_TYPES.has(type)) {
      if (type === "materialized_view") materializedViews.add(item.name);
      if (selected[item.key]) {
        if (item.status === "only_source") createdRelations.push(item);
        else if (item.status === "only_target") droppedRelations.push(item);
        if (oracle && item.source && item.status !== "identical") pendingViewItems.push(item);
      }
    } else if (
      oracle &&
      selected[item.key] &&
      item.source &&
      item.status !== "identical" &&
      ORACLE_CALLABLE.has(type)
    ) {
      callable.add(item.name.toLowerCase());
    }
  }
  const childrenOf = (name: string | null) => byParent.get(name ?? "") ?? [];
  const callableFilter = callable.size > 0 ? buildWordFilter([callable]) : null;
  const usesCallable = (sql: string) =>
    callableFilter !== null && hasIdentifierIn(sql, callable, callableFilter);
  const deferredViews = new Set<string>();
  const virtualWords = new Set<string>();
  if (callable.size > 0) {
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      const ddl = item.source?.ddl ?? "";
      if (
        selected[item.key] &&
        item.status !== "identical" &&
        (item.type === "table" || item.type === "column") &&
        VIRTUAL_RE.test(ddl)
      )
        for (const line of ddl.split("\n"))
          if (VIRTUAL_RE.test(line)) addAllIdentifiers(line, virtualWords);
    }
    const viewNames = new Set<string>();
    for (let i = 0; i < pendingViewItems.length; i++)
      viewNames.add(pendingViewItems[i].name.toLowerCase());
    const viewFilter = buildWordFilter([callable, viewNames]);
    const reached = new Set<string>();
    const pending: { name: string; lower: string; deferrable: boolean; refs: string[] }[] = [];
    for (let i = 0; i < pendingViewItems.length; i++) {
      const item = pendingViewItems[i];
      const lower = item.name.toLowerCase();
      const deferrable = item.type === "materialized_view";
      const refs = scanViewDeps(item.source?.ddl ?? "", lower, callable, viewNames, viewFilter);
      if (refs === null) {
        reached.add(lower);
        if (deferrable) deferredViews.add(item.name);
      } else if (refs.length > 0) {
        pending.push({ name: item.name, lower, deferrable, refs });
      }
    }
    for (let grew = true; grew && pending.length > 0; ) {
      grew = false;
      for (let i = 0; i < pending.length; i++) {
        const view = pending[i];
        if (reached.has(view.lower)) continue;
        let found = false;
        const refs = view.refs;
        for (let r = 0; r < refs.length; r++)
          if (reached.has(refs[r])) {
            found = true;
            break;
          }
        if (!found) continue;
        reached.add(view.lower);
        if (view.deferrable) deferredViews.add(view.name);
        grew = true;
      }
    }
  }
  const targetPrefix = `${q(schema)}.`;
  const referenceExists = (name: string) =>
    !name.startsWith(targetPrefix) ||
    existingTables.has(name.slice(targetPrefix.length + 1, -1).replace(DQUOTE_ESC_RE, '"'));

  const emit = (
    phase: number,
    sql: string,
    options: {
      plsql?: boolean;
      dangerous?: boolean;
      node?: CatalogObject;
      body?: string;
      checks?: (DataCheck | null)[];
      portable?: boolean;
      repeat?: boolean;
      backup?: SyncStatement["backup"];
    } = {},
  ) => {
    const trimmed = sql.trim();
    const text =
      options.plsql || trimmed.charCodeAt(trimmed.length - 1) !== 59
        ? trimmed
        : trimmed.slice(0, -1);
    if (!text || (!options.repeat && seen.has(text))) return;
    seen.add(text);
    const checks =
      (oracle || options.portable) && options.checks && options.checks.length > 0
        ? options.checks.filter((check): check is DataCheck => Boolean(check))
        : [];
    const statement: SyncStatement = {
      key,
      sql: text,
      plsql: Boolean(options.plsql),
      dangerous: Boolean(options.dangerous),
      phase,
      ...(checks.length > 0 ? { checks } : {}),
      ...(options.backup ? { backup: options.backup } : {}),
    };
    statements.push(statement);
    if (options.node)
      dependencies.set(statement, {
        name: options.node.name,
        key: `${options.node.object_type}:${options.node.name}`,
        body: options.body ?? text,
        deps: options.node.depends_on,
      });
  };

  const compound = (type: CatalogObjectType) =>
    (oracle && PLSQL_TYPES.has(type)) ||
    (mysql && (type === "function" || type === "procedure" || type === "trigger")) ||
    (mssql &&
      (type === "function" || type === "procedure" || type === "trigger" || type === "view"));

  const triggerStatus = (object: CatalogObject, enable: boolean) =>
    oracle
      ? `ALTER TRIGGER ${qualified(object.name)} ${enable ? "ENABLE" : "DISABLE"}`
      : `ALTER TABLE ${qualified(object.parent ?? "")} ${enable ? "ENABLE" : "DISABLE"} TRIGGER ${q(object.name)}`;

  const dropDefault = (table: string, column: string, phase: number) => {
    const target = unicodeText(qualified(table));
    emit(
      phase,
      `DECLARE @l8db_default sysname = (SELECT d.name FROM sys.default_constraints d WHERE d.parent_object_id = OBJECT_ID(${target}) AND d.parent_column_id = COLUMNPROPERTY(OBJECT_ID(${target}), ${unicodeText(column)}, 'ColumnId')); DECLARE @l8db_sql nvarchar(max) = N'ALTER TABLE ${qualified(table).replace(/'/g, "''")} DROP CONSTRAINT ' + QUOTENAME(@l8db_default); IF @l8db_default IS NOT NULL EXEC(@l8db_sql)`,
      { repeat: true },
    );
  };

  const create = (object: CatalogObject, children: CatalogObject[] = []) => {
    const type = object.object_type;
    const plsql = compound(type);
    if (type === "column") {
      const attributes = object.attributes;
      if (
        attributes.nullable === "NO" &&
        !attributes.default &&
        !attributes.identity &&
        !attributes.virtual &&
        !attributes.generated
      )
        warnings.push(
          `${label(object)}: NOT NULL ohne Default schlägt fehl, wenn die Zieltabelle bereits Zeilen enthält.`,
        );
      const table = qualified(object.parent ?? "");
      emit(
        CREATE_PHASE.column ?? 13,
        oracle
          ? `ALTER TABLE ${table} ADD (${object.ddl})`
          : mssql
            ? `ALTER TABLE ${table} ADD ${object.ddl}`
            : `ALTER TABLE ${table} ADD COLUMN ${object.ddl}`,
        {
          checks: [existingTables.has(object.parent ?? "") ? addColumnCheck(object, table) : null],
        },
      );
      return;
    }
    let phase = CREATE_PHASE[type] ?? 30;
    if (isForeignKey(object)) phase = FK_CREATE_PHASE;
    if (type === "table" && object.attributes.partition_of) phase += 0.5;
    if (postgres && (type === "function" || type === "procedure")) {
      const header = routineHeader(object.ddl);
      phase = Math.max(
        POSTGRES_ROUTINE_PHASE,
        ...createdRelations
          .filter((item) => dependsOn(object, item, header, kind))
          .map((item) => (CREATE_PHASE[item.type] ?? 12) + 0.5),
      );
    }
    if (type === "materialized_view" && deferredViews.has(object.name))
      phase = ORACLE_DEFERRED_PHASE;
    if (
      (type === "function" || type === "package" || type === "package_body") &&
      virtualWords.has(object.name.toLowerCase())
    )
      phase = (CREATE_PHASE.sequence ?? 11) + (type === "package_body" ? 0.6 : 0.5);
    if (
      oracle &&
      type === "index" &&
      (deferredViews.has(object.parent ?? "") || usesCallable(object.ddl))
    )
      phase = ORACLE_DEFERRED_PHASE + 0.1;
    if (
      type === "index" &&
      ((postgres &&
        PG_UNIQUE_INDEX_RE.test(object.ddl) &&
        !materializedViews.has(object.parent ?? "")) ||
        mysql ||
        (mssql && MSSQL_UNIQUE_RE.test(object.ddl)))
    )
      phase = FK_CREATE_PHASE - 0.5;
    if (
      type === "table" &&
      object.attributes.organization === "INDEX" &&
      !ORG_INDEX_RE.test(object.ddl)
    )
      warnings.push(
        `${label(object)} ist index-organisiert (IOT) und wird als normale Tabelle angelegt.`,
      );
    if (
      type === "table" &&
      object.attributes.partitioned === "YES" &&
      !/PARTITION BY/i.test(object.ddl)
    )
      warnings.push(
        `${label(object)} ist partitioniert; die Partitionierung konnte nicht gelesen werden und wird nicht übernommen.`,
      );
    const keyed =
      (type === "constraint" || type === "index") && existingTables.has(object.parent ?? "");
    const tablespace =
      oracle &&
      !result.options.ignoreTablespace &&
      (type === "table" || type === "index") &&
      object.attributes.tablespace
        ? ` TABLESPACE ${q(object.attributes.tablespace)}`
        : "";
    const ddl =
      oracle && type === "trigger" && object.parent
        ? qualifyTriggerTable(object.ddl, object.parent, targetPrefix)
        : object.ddl;
    emit(phase, tablespace ? `${ddl}${tablespace}` : ddl, {
      plsql,
      node: SORTED_TYPES.has(type) || object.depends_on ? object : undefined,
      checks: keyed
        ? [
            keyCheck(
              object.attributes.definition ?? "",
              qualified(object.parent ?? ""),
              referenceExists,
            ),
          ]
        : undefined,
    });
    if (postgres && type === "sequence" && object.parent && object.attributes.owned_column)
      emit(
        SEQUENCE_OWNER_PHASE,
        `ALTER SEQUENCE ${qualified(object.name)} OWNED BY ${qualified(object.parent)}.${q(object.attributes.owned_column)}`,
      );
    if (type === "trigger" && object.attributes.status === "DISABLED")
      emit(phase + 0.1, triggerStatus(object, false));
    if (mssql && type === "constraint" && object.attributes.status === "DISABLED")
      emit(
        phase + 0.1,
        `ALTER TABLE ${qualified(object.parent ?? "")} NOCHECK CONSTRAINT ${q(object.name)}`,
      );
    if (children.length > 0) {
      const inlineKey = ORG_INDEX_RE.test(object.ddl) || (mysql && PRIMARY_KEY_RE.test(object.ddl));
      for (let i = 0; i < children.length; i++) {
        const child = children[i];
        if (
          child.object_type !== "column" &&
          !(inlineKey && child.attributes.kind === "P") &&
          !(sqlite && type === "table" && child.object_type === "constraint")
        )
          create(child);
      }
    }
  };

  const drop = (object: CatalogObject, children: CatalogObject[] = []) => {
    const type = object.object_type;
    let phase = isForeignKey(object) ? FK_DROP_PHASE : (DROP_PHASE[type] ?? 30);
    if (postgres && (type === "function" || type === "procedure")) {
      const header = routineHeader(object.ddl);
      phase = Math.min(
        POSTGRES_ROUTINE_DROP_PHASE,
        ...droppedRelations
          .filter((item) => dependsOn(object, item, header, kind))
          .map((item) => (DROP_PHASE[item.type] ?? 6) - 0.1),
      );
    }
    if (type === "table" && object.attributes.partition_of) phase -= 0.5;
    const target = qualified(object.name);
    const parent = qualified(object.parent ?? "");
    switch (type) {
      case "table": {
        for (const child of children)
          if ((isForeignKey(child) && !sqlite) || child.object_type === "trigger") drop(child);
        const partitions = partitionTables.filter(
          (item) =>
            !selected[item.key] &&
            mentions(item.target?.attributes.partition_of ?? "", object.name, kind),
        );
        if (partitions.length > 0)
          warnings.push(
            `${label(object)}: Löschen entfernt auch die nicht ausgewählten Partitionen ${partitions.map((item) => item.name).join(", ")}.`,
          );
        emit(phase, `DROP TABLE ${target}`, { dangerous: true });
        return;
      }
      case "column":
        if (mssql && object.attributes.default)
          dropDefault(object.parent ?? "", object.name, phase - 0.1);
        emit(phase, `ALTER TABLE ${parent} DROP COLUMN ${q(object.name)}`, {
          dangerous: true,
        });
        return;
      case "constraint": {
        let clause = `DROP CONSTRAINT ${q(object.name)}`;
        if (mysql && object.attributes.kind === "P") clause = "DROP PRIMARY KEY";
        if (mysql && object.attributes.kind === "R") clause = `DROP FOREIGN KEY ${q(object.name)}`;
        if (mysql && object.attributes.kind === "U") clause = `DROP INDEX ${q(object.name)}`;
        emit(phase, `ALTER TABLE ${parent} ${clause}`, { dangerous: true });
        return;
      }
      case "index":
        emit(
          phase,
          mysql || mssql ? `DROP INDEX ${q(object.name)} ON ${parent}` : `DROP INDEX ${target}`,
          { dangerous: true },
        );
        return;
      case "trigger":
        emit(
          phase,
          postgres ? `DROP TRIGGER ${q(object.name)} ON ${parent}` : `DROP TRIGGER ${target}`,
          { dangerous: true },
        );
        return;
      case "function":
      case "procedure":
        emit(
          phase,
          postgres
            ? `DROP ${type.toUpperCase()} ${qualified(object.attributes.routine ?? object.name)}(${object.attributes.arguments ?? ""})`
            : `DROP ${type.toUpperCase()} ${target}`,
          { dangerous: true },
        );
        return;
      case "type":
        emit(
          phase,
          `DROP ${postgres && object.attributes.kind === "domain" ? "DOMAIN" : "TYPE"} ${target}`,
          { dangerous: true, node: object, body: object.ddl },
        );
        return;
      case "comment":
        emit(phase, object.ddl.replace(COMMENT_IS_RE, oracle ? " IS ''" : " IS NULL"));
        return;
      case "policy":
        if (object.attributes.kind)
          emit(
            phase,
            `ALTER TABLE ${parent} ${object.attributes.kind === "force" ? "NO FORCE" : "DISABLE"} ROW LEVEL SECURITY`,
            { dangerous: true },
          );
        else emit(phase, `DROP POLICY ${q(object.name)} ON ${parent}`, { dangerous: true });
        return;
      case "grant":
        emit(
          phase,
          object.ddl.replace(GRANT_OPT_RE, "").replace(GRANT_REVOKE_RE, "REVOKE $1 ON $2 FROM $3"),
        );
        return;
      default: {
        const keyword =
          type === "materialized_view" ? "MATERIALIZED VIEW" : type.replace("_", " ").toUpperCase();
        const ifExists = postgres && type === "sequence" && object.parent ? "IF EXISTS " : "";
        emit(phase, `DROP ${keyword} ${ifExists}${target}`, {
          dangerous: true,
          node: VIEW_TYPES.has(type) || object.depends_on ? object : undefined,
          body: object.ddl,
        });
      }
    }
  };

  const computedDependents = (column: CatalogObject) =>
    childrenOf(column.parent)
      .filter(
        (item) =>
          item.type === "column" &&
          item.name !== column.name &&
          item.target &&
          !(item.status === "only_target" && selected[item.key]),
      )
      .map((item) => item.target as CatalogObject)
      .filter((other) =>
        referencesColumn(
          other.attributes.virtual ?? other.attributes.generated ?? "",
          column.name,
          kind,
        ),
      );

  const desired = (item: DiffItem) =>
    item.status === "identical" || selected[item.key] ? item.source : item.target;

  const rebuiltKeys = new Set<string>();
  const rebuildDependents = (table: string, column: string) => {
    for (const item of childrenOf(table)) {
      if (
        (item.type !== "index" && item.type !== "constraint") ||
        !item.target ||
        rebuiltKeys.has(item.key)
      )
        continue;
      const definition = item.target.attributes.definition ?? item.target.ddl;
      if (!referencesColumn(definition, column, kind)) continue;
      rebuiltKeys.add(item.key);
      drop(item.target);
      const wanted = desired(item);
      if (wanted) create(wanted);
    }
  };

  const alterColumn = (source: CatalogObject, target: CatalogObject) => {
    const a = source.attributes;
    const b = target.attributes;
    const changed = (name: string) =>
      attributeValue(source, name, result) !== attributeValue(target, name, result);
    const table = qualified(source.parent ?? "");
    const column = q(source.name);
    if (changed("virtual") || changed("identity") || changed("generated")) {
      warnings.push(
        `${label(source)}: Identity-, virtuelle oder generierte Spalten müssen manuell angepasst werden.`,
      );
      return;
    }
    let typeChanged = changed("type") || changed("collation");
    const dependents = typeChanged ? computedDependents(target) : [];
    if (dependents.length > 0) {
      typeChanged = false;
      warnings.push(
        `${label(source)}: Der Datentyp wird nicht geändert, weil die berechnete Spalte ${dependents.map((item) => item.name).join(", ")} darauf aufbaut. Berechnete Spalte entfernen, Datentyp ändern und berechnete Spalte neu anlegen.`,
      );
    }
    if (oracle) {
      const parts: string[] = [];
      if (typeChanged) parts.push(a.type);
      if (changed("default")) parts.push(`DEFAULT ${a.default ?? "NULL"}`);
      if (changed("nullable")) parts.push(a.nullable === "NO" ? "NOT NULL" : "NULL");
      if (parts.length > 0)
        emit(
          CREATE_PHASE.column ?? 13,
          `ALTER TABLE ${table} MODIFY (${column} ${parts.join(" ")})`,
          {
            dangerous: typeChanged,
            checks: columnChecks(source, target, table, typeChanged),
          },
        );
      return;
    }
    if (mysql) {
      if (typeChanged || changed("default") || changed("nullable") || changed("on_update"))
        emit(CREATE_PHASE.column ?? 13, `ALTER TABLE ${table} MODIFY COLUMN ${source.ddl}`, {
          dangerous: typeChanged || (changed("nullable") && a.nullable === "NO"),
        });
      return;
    }
    if (mssql) {
      const structural = typeChanged || changed("nullable");
      if (structural) rebuildDependents(source.parent ?? "", source.name);
      const resetDefault = changed("default") || (typeChanged && Boolean(b.default));
      if (resetDefault && b.default)
        dropDefault(source.parent ?? "", source.name, (CREATE_PHASE.column ?? 13) - 0.1);
      if (structural)
        emit(
          CREATE_PHASE.column ?? 13,
          `ALTER TABLE ${table} ALTER COLUMN ${column} ${a.type}${a.collation ? ` COLLATE ${a.collation}` : ""} ${a.nullable === "NO" ? "NOT NULL" : "NULL"}`,
          { dangerous: typeChanged },
        );
      if (resetDefault && a.default)
        emit(
          (CREATE_PHASE.column ?? 13) + 0.1,
          `ALTER TABLE ${table} ADD DEFAULT ${a.default} FOR ${column}`,
        );
      return;
    }
    if (typeChanged)
      emit(
        CREATE_PHASE.column ?? 13,
        `ALTER TABLE ${table} ALTER COLUMN ${column} TYPE ${a.type}${a.collation ? ` COLLATE ${a.collation}` : ""} USING ${column}::${a.type}`,
        {
          dangerous: true,
          portable: postgres,
          checks: postgres ? [castCheck(column, table, b.type, a.type)] : [],
        },
      );
    if (changed("default"))
      emit(
        CREATE_PHASE.column ?? 13,
        a.default
          ? `ALTER TABLE ${table} ALTER COLUMN ${column} SET DEFAULT ${a.default}`
          : `ALTER TABLE ${table} ALTER COLUMN ${column} DROP DEFAULT`,
      );
    if (changed("nullable"))
      emit(
        CREATE_PHASE.column ?? 13,
        `ALTER TABLE ${table} ALTER COLUMN ${column} ${a.nullable === "NO" ? "SET" : "DROP"} NOT NULL`,
      );
  };

  const alterSequence = (source: CatalogObject, target: CatalogObject) => {
    const a = source.attributes;
    const changed = (name: string) =>
      attributeValue(source, name, result) !== attributeValue(target, name, result);
    const clauses: string[] = [];
    if (!oracle && changed("type")) clauses.push(`AS ${a.type}`);
    if (changed("increment")) clauses.push(`INCREMENT BY ${a.increment}`);
    if (changed("min")) clauses.push(`MINVALUE ${a.min}`);
    if (changed("max")) clauses.push(`MAXVALUE ${a.max}`);
    if (!oracle && changed("start")) clauses.push(`START WITH ${a.start}`);
    if (changed("cache")) clauses.push(oracle ? a.cache : `CACHE ${a.cache}`);
    if (changed("cycle")) clauses.push(a.cycle);
    if (oracle && changed("order")) clauses.push(a.order);
    const sequence = qualified(source.name);
    if (clauses.length > 0)
      emit(CREATE_PHASE.sequence ?? 11, `ALTER SEQUENCE ${sequence} ${clauses.join(" ")}`);
    if (!oracle && changed("owned_column") && source.parent && a.owned_column)
      emit(
        SEQUENCE_OWNER_PHASE,
        `ALTER SEQUENCE ${sequence} OWNED BY ${qualified(source.parent)}.${q(a.owned_column)}`,
      );
    if (!result.options.ignoreSequenceValues && a.current && changed("current"))
      emit(
        (CREATE_PHASE.sequence ?? 11) + 0.1,
        oracle
          ? `ALTER SEQUENCE ${sequence} RESTART START WITH ${a.current}`
          : `SELECT setval('${sequence.replace(/'/g, "''")}', ${a.current})`,
        { dangerous: true },
      );
  };

  const alterEnum = (source: CatalogObject, target: CatalogObject) => {
    const parse = (value: string | undefined): string[] => {
      try {
        return JSON.parse(value ?? "[]");
      } catch {
        return [];
      }
    };
    const wanted = parse(source.attributes.labels);
    const present = parse(target.attributes.labels);
    const literal = (value: string) => `'${value.replace(/'/g, "''")}'`;
    const removed = present.filter((value) => !wanted.includes(value));
    if (removed.length > 0)
      warnings.push(
        `${label(source)}: Enum-Werte ${removed.join(", ")} fehlen in der Quelle und können nicht automatisch entfernt werden.`,
      );
    wanted.forEach((value, index) => {
      if (present.includes(value)) return;
      const anchor =
        index > 0
          ? `AFTER ${literal(wanted[index - 1])}`
          : present.length > 0
            ? `BEFORE ${literal(present[0])}`
            : "";
      emit(
        PRE_TRANSACTION_PHASE,
        `ALTER TYPE ${qualified(source.name)} ADD VALUE ${literal(value)}${anchor ? ` ${anchor}` : ""}`,
      );
    });
  };

  const alter = (item: DiffItem) => {
    const source = item.source as CatalogObject;
    const target = item.target as CatalogObject;
    switch (item.type) {
      case "table":
        warnings.push(
          `${label(source)}: Abweichend: ${item.differsBy.join(", ")}. Bitte manuell anpassen.`,
        );
        return;
      case "column":
        alterColumn(source, target);
        return;
      case "sequence":
        alterSequence(source, target);
        return;
      case "constraint":
      case "index":
        if (rebuiltKeys.has(item.key)) return;
        rebuiltKeys.add(item.key);
        drop(target);
        create(source);
        return;
      case "trigger":
        if (!oracle) drop(target);
        if (!oracle || item.differsBy.includes("Definition")) create(source);
        else
          emit(
            CREATE_PHASE.trigger ?? 22,
            triggerStatus(source, source.attributes.status !== "DISABLED"),
          );
        return;
      case "type":
        if (!oracle) {
          if (source.attributes.kind === "enum" && target.attributes.kind === "enum")
            alterEnum(source, target);
          else
            warnings.push(
              `${label(source)}: Domains und zusammengesetzte Typen müssen manuell angepasst werden.`,
            );
          return;
        }
        create(source);
        return;
      case "grant":
      case "policy":
        drop(target);
        create(source);
        return;
      case "function":
      case "procedure":
        if (mysql) drop(target);
        create(source);
        return;
      default:
        create(source);
    }
  };

  const renamed = activeRenames(items, renames, byKey);
  const renamedTargets = new Set([...renamed.values()].map((item) => item.key));
  const renameColumn = (source: CatalogObject, target: CatalogObject) => {
    emit(
      (CREATE_PHASE.column ?? 13) - 0.2,
      mssql
        ? `EXEC sp_rename ${unicodeText(`${qualified(source.parent ?? "")}.${q(target.name)}`)}, ${unicodeText(source.name)}, N'COLUMN'`
        : `ALTER TABLE ${qualified(source.parent ?? "")} RENAME COLUMN ${q(target.name)} TO ${q(source.name)}`,
    );
    alterColumn(source, { ...target, name: source.name });
  };

  const tableRebuild = new Map<string, DiffItem>();
  if (sqlite)
    for (const table of result.items) {
      if (table.type !== "table" || !table.source || !table.target) continue;
      const children = childrenOf(table.name).filter(
        (item) =>
          (item.type === "column" || item.type === "constraint") &&
          item.status !== "identical" &&
          !renamedTargets.has(item.key),
      );
      const chosen = children.filter((item) => selected[item.key]);
      if (chosen.length === 0) continue;
      if (
        chosen.length === children.length &&
        chosen.every(
          (item) =>
            (renamed.has(item.key) &&
              sameAttributes(item.source, renamed.get(item.key)?.target ?? null)) ||
            (item.type === "column" &&
              item.status === "only_source" &&
              item.source &&
              sqliteAddable(item.source)),
        )
      )
        continue;
      tableRebuild.set(table.name, table);
      if (chosen.length < children.length)
        warnings.push(
          `Tabelle ${table.name}: SQLite baut die Tabelle neu auf; dabei werden alle Spalten- und Constraint-Unterschiede übernommen, auch nicht ausgewählte.`,
        );
    }

  const rebuild = new Map<string, DiffItem>();
  for (const item of result.items)
    if (
      selected[item.key] &&
      item.status === "different" &&
      VIEW_TYPES.has(item.type) &&
      (postgres || sqlite || (oracle && item.type === "materialized_view"))
    )
      rebuild.set(item.name, item);
  if (postgres) {
    const altered = new Set<string>();
    for (const item of result.items)
      if (
        selected[item.key] &&
        item.type === "column" &&
        item.parent &&
        item.target &&
        (!item.source ||
          attributeValue(item.source, "type", result) !==
            attributeValue(item.target, "type", result) ||
          attributeValue(item.source, "collation", result) !==
            attributeValue(item.target, "collation", result))
      )
        altered.add(item.parent);
    const views = result.items.filter(
      (item) =>
        VIEW_TYPES.has(item.type) &&
        item.target &&
        !(selected[item.key] && item.status === "only_target"),
    );
    for (let grew = true; grew; ) {
      grew = false;
      for (const view of views)
        if (
          !rebuild.has(view.name) &&
          [
            ...[...altered].map((name): Named => ({ type: "table", name })),
            ...rebuild.values(),
          ].some((other) => view.target && dependsOn(view.target, other, view.target.ddl, kind))
        ) {
          rebuild.set(view.name, view);
          grew = true;
        }
    }
  }
  if (rebuild.size > 0 && !result.types.includes("grant") && !sqlite)
    warnings.push(
      `Views werden neu erstellt (${[...rebuild.keys()].join(", ")}); bestehende Berechtigungen gehen verloren, weil Grants nicht verglichen werden.`,
    );
  for (const item of rebuild.values()) {
    key = item.key;
    const target = item.target as CatalogObject;
    drop(target);
    const object = desired(item);
    if (!object) continue;
    const children = childrenOf(item.name)
      .filter((child) => child.type !== "column")
      .map(desired)
      .filter((child): child is CatalogObject => Boolean(child));
    create(object, children);
    if (postgres && target.attributes.owner)
      emit(
        (CREATE_PHASE.view ?? 17) + 0.1,
        `ALTER ${item.type === "materialized_view" ? "MATERIALIZED VIEW" : "VIEW"} ${qualified(item.name)} OWNER TO ${q(target.attributes.owner)}`,
      );
  }

  for (const table of tableRebuild.values()) {
    key = table.key;
    const source = table.source as CatalogObject;
    const copy = qualified(`_l8db_copy_${table.name}`);
    const pairs = childrenOf(table.name)
      .filter(
        (item) =>
          item.type === "column" &&
          item.source &&
          item.target &&
          !item.source.attributes.generated &&
          !item.target.attributes.generated,
      )
      .map((item) => [item.name, item.name]);
    for (const [from, dropped] of renamed)
      if (dropped.parent === table.name) pairs.push([byKey.get(from)?.name ?? "", dropped.name]);
    const copied = pairs.map(([, old]) => q(old)).join(", ");
    const restored = pairs.map(([name]) => q(name)).join(", ");
    warnings.push(
      `Tabelle ${table.name} wird neu aufgebaut: Daten sichern, Tabelle löschen und neu anlegen, Daten zurückkopieren. Indizes und Trigger werden neu angelegt.`,
    );
    const phase = (CREATE_PHASE.table ?? 12) + 0.5;
    if (copied)
      emit(phase, `CREATE TABLE ${copy} AS SELECT ${copied} FROM ${qualified(table.name)}`, {
        repeat: true,
      });
    emit(phase, `DROP TABLE ${qualified(table.name)}`, { dangerous: true, repeat: true });
    emit(phase, source.ddl, { repeat: true });
    if (copied) {
      emit(
        phase,
        `INSERT OR ROLLBACK INTO ${qualified(table.name)} (${restored}) SELECT ${copied} FROM ${copy}`,
        { repeat: true },
      );
      emit(phase, `DROP TABLE ${copy}`, {
        repeat: true,
        backup: {
          guard: qualified(`_l8db_guard_${table.name}`),
          rename: q(`_l8db_guard_${table.name}`),
        },
      });
    }
    for (const child of childrenOf(table.name)) {
      if (child.type !== "index" && child.type !== "trigger") continue;
      const object = desired(child);
      key = child.key;
      if (object) create(object);
    }
  }

  for (const item of result.items) {
    if (!selected[item.key] || item.status === "identical") continue;
    if (rebuild.has(item.parent ?? "") || (VIEW_TYPES.has(item.type) && rebuild.has(item.name)))
      continue;
    if (tableRebuild.has(item.parent ?? "") && item.type !== "table") continue;
    if (renamedTargets.has(item.key)) continue;
    key = item.key;
    const dropped = renamed.get(item.key);
    if (dropped?.target && item.source) renameColumn(item.source, dropped.target);
    else if (item.status === "only_source" && item.source)
      create(item.source, CONTAINER_TYPES.has(item.type) ? item.children : []);
    else if (item.status === "only_target" && item.target)
      drop(item.target, CONTAINER_TYPES.has(item.type) ? item.children : []);
    else if (item.status === "different") alter(item);
  }

  if (sqlite && statements.length > 0) {
    key = "";
    emit(-0.5, "PRAGMA defer_foreign_keys = ON");
  }

  statements.sort((a, b) => a.phase - b.phase);
  const phases = new Map<number, SyncStatement[]>();
  for (let i = 0; i < statements.length; i++) {
    const statement = statements[i];
    let group = phases.get(statement.phase);
    if (!group) {
      group = [statement];
      phases.set(statement.phase, group);
    } else {
      group.push(statement);
    }
  }
  const final: SyncStatement[] = [];
  for (const [phase, group] of phases) {
    const sorted = sortByDependencies(
      group,
      dependencies,
      phase >= 0 && phase < (CREATE_PHASE.type ?? 10),
      warnings,
    );
    for (let i = 0; i < sorted.length; i++) final.push(sorted[i]);
  }
  return { statements: final, warnings: warnings.length > 1 ? [...new Set(warnings)] : warnings };
}

export function renderSyncScript(
  script: SyncScript,
  meta: { kind: CompareResult["kind"]; sourceLabel: string; targetLabel: string },
): string {
  const kind = meta.kind;
  const lines = [
    "-- Schema-Synchronisation",
    `-- Quelle: ${meta.sourceLabel}`,
    `-- Ziel:   ${meta.targetLabel}`,
  ];
  for (const warning of script.warnings) lines.push(`-- Hinweis: ${warning}`);
  lines.push("");
  const note = (dangerous: boolean) => {
    if (dangerous) lines.push("-- Achtung: kann Daten verändern oder löschen");
  };
  if (kind === "oracle") {
    for (const statement of script.statements) {
      note(statement.dangerous);
      lines.push(statement.plsql ? `${statement.sql}\n/` : `${statement.sql};`, "");
    }
    return `${lines.join("\n").trimEnd()}\n`;
  }
  if (kind === "mysql") {
    lines.push(
      "-- MySQL schreibt DDL-Anweisungen sofort fest; ein Rollback ist nicht möglich.",
      "",
    );
    for (const statement of script.statements) {
      note(statement.dangerous);
      if (statement.plsql) lines.push("DELIMITER $$", `${statement.sql}$$`, "DELIMITER ;", "");
      else lines.push(`${statement.sql};`, "");
    }
    return `${lines.join("\n").trimEnd()}\n`;
  }
  if (kind === "mssql") {
    const guard = [
      "IF @@ERROR <> 0 AND @@TRANCOUNT > 0 ROLLBACK TRANSACTION;",
      "IF @@TRANCOUNT = 0",
      "BEGIN",
      "  RAISERROR(N'Schema-Synchronisation abgebrochen: Die Transaktion wurde zurückgerollt, weitere Anweisungen werden nicht ausgeführt.', 16, 1);",
      "  SET NOEXEC ON;",
      "END",
      "GO",
      "",
    ];
    lines.push("SET XACT_ABORT ON;", "SET NOEXEC OFF;", "BEGIN TRANSACTION;", "GO", "");
    for (const statement of script.statements) {
      note(statement.dangerous);
      lines.push(statement.plsql ? statement.sql : `${statement.sql};`, "GO", ...guard);
    }
    lines.push("COMMIT TRANSACTION;", "GO", "SET NOEXEC OFF;", "GO");
    return `${lines.join("\n").trimEnd()}\n`;
  }
  if (kind === "sqlite") {
    const guards = script.statements.flatMap((statement) =>
      statement.backup ? [statement.backup.guard] : [],
    );
    lines.push("-- Mit sqlite3 -bail ausführen oder beim ersten Fehler abbrechen.");
    if (guards.length > 0)
      lines.push(
        "-- Nach einem Abbruch bleiben leere Schutztabellen _l8db_guard_* zurück; Sicherungskopien _l8db_copy_* enthalten dann die ursprünglichen Daten.",
      );
    lines.push("");
    for (const guard of guards)
      lines.push(`CREATE TABLE IF NOT EXISTS ${guard} (l8db_guard INTEGER);`);
    lines.push("PRAGMA foreign_keys = OFF;", "BEGIN;", "");
    for (const guard of guards) lines.push(`DROP TABLE ${guard};`);
    if (guards.length > 0) lines.push("");
    for (const statement of script.statements) {
      note(statement.dangerous);
      if (statement.backup) {
        const copy = statement.sql.replace(/^DROP TABLE /, "");
        lines.push(
          `ALTER TABLE ${copy} RENAME TO ${statement.backup.rename};`,
          `DROP TABLE ${statement.backup.guard};`,
          "",
        );
      } else lines.push(`${statement.sql};`, "");
    }
    lines.push("PRAGMA foreign_key_check;", "COMMIT;", "PRAGMA foreign_keys = ON;");
    return `${lines.join("\n").trimEnd()}\n`;
  }
  let open = false;
  for (const statement of script.statements) {
    if (!open && statement.phase !== PRE_TRANSACTION_PHASE) {
      lines.push("BEGIN;", "SET LOCAL check_function_bodies = false;", "");
      open = true;
    }
    note(statement.dangerous);
    lines.push(`${statement.sql};`, "");
  }
  if (!open) lines.push("BEGIN;", "SET LOCAL check_function_bodies = false;", "");
  lines.push("COMMIT;");
  return `${lines.join("\n").trimEnd()}\n`;
}

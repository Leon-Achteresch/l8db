import type { ColumnInfo, DatabaseKind, FunctionInfo, TableInfo } from "@/lib/db";
import { toMonacoSnippet } from "@/lib/snippets";
import { BUILTIN_FUNCTIONS } from "./builtin-functions";
import { columnIndexes } from "./catalog";
import { CLICKHOUSE_FUNCTIONS } from "./clickhouse-functions";
import { quoteIdent } from "./hover";
import { SQL_KEYWORDS } from "./keywords";
import { ColumnGroupSuggestion, RelationSuggestion } from "./lazy-suggestions";
import { eq, findTable, isPackage } from "./resolve";
import { findRef, type QueryScope, scopeAt } from "./scope";
import type { SnippetLike, SqlObjectRegistry, Suggestion } from "./types";

const TRAILING_WORD_RE = /[\w$#]+$/;
const DOT_QUALIFIER_RE = /"?([\w$#]+)"?\s*\.\s*[\w$#]*$/;
const TABLE_PATTERNS = [
  /\bFROM\b\s*(?:[\w".]+\s*,\s*)*$/,
  /\bJOIN\b\s*$/,
  /\bINTO\b\s*$/,
  /\bUPDATE\b\s*$/,
  /\bTABLE\b\s*$/,
  /\bTRUNCATE\b\s*$/,
];
const COLUMN_PATTERNS = [
  /\b(?:SELECT|SET|RETURNING|BY)\b\s*(?:[\s\S]*,\s*)?$/,
  /\b(?:WHERE|HAVING)\b\s*(?:[\s\S]*\b(?:AND|OR)\b\s*)?$/,
  /\b(?:ON|AND|OR)\b\s*$/,
];

function analyzeContext(textBeforeCursor: string): "table" | "column" | "general" {
  const upper = textBeforeCursor.slice(-2000).replace(TRAILING_WORD_RE, "").toUpperCase();
  if (TABLE_PATTERNS.some((p) => p.test(upper))) return "table";
  if (COLUMN_PATTERNS.some((p) => p.test(upper))) return "column";
  return "general";
}

function derivedColumnSuggestions(
  names: string[],
  source: string,
  afterDot: boolean,
  dialect?: DatabaseKind,
): Suggestion[] {
  return names.map<Suggestion>((name) => ({
    label: name,
    kind: "column",
    detail: source,
    insertText: quoteIdent(name, dialect),
    sortText: `0_${name}`,
    afterDot,
  }));
}

function relationSuggestions(registry: SqlObjectRegistry, schema: string): Suggestion[] {
  const owner = schema.toLowerCase();
  const out: Suggestion[] = [];
  const push = (rows: TableInfo[], kind: "table" | "view") => {
    for (const row of rows)
      if (row.schema.toLowerCase() === owner)
        out.push(new RelationSuggestion(row, kind, "dot", registry.dialect));
  };
  push(registry.tables, "table");
  push(registry.views, "view");
  return out;
}

function routineItem(
  fn: FunctionInfo,
  kind: "function" | "procedure",
  dialect: DatabaseKind | undefined,
  afterDot: boolean,
): Suggestion {
  if (isPackage(fn)) {
    return {
      label: fn.name,
      kind: "package",
      detail: `package · ${fn.schema}`,
      insertText: quoteIdent(fn.name, dialect),
      sortText: `${afterDot ? 0 : 2}_${fn.name}`,
      afterDot,
    };
  }
  const returns = kind === "function" && fn.return_type ? ` → ${fn.return_type}` : "";
  const name = quoteIdent(fn.name, dialect);
  return {
    label: fn.name,
    kind,
    detail: `${fn.name}(${fn.identity_args})${returns} · ${fn.schema}`,
    insertText: fn.identity_args ? `${name.replace(/[$}\\]/g, "\\$&")}($0)` : name,
    snippet: Boolean(fn.identity_args),
    sortText: `${afterDot ? 0 : 2}_${fn.name}`,
    afterDot,
  };
}
function routineSuggestions(
  registry: SqlObjectRegistry,
  filter: (fn: FunctionInfo) => boolean,
  afterDot: boolean,
): Suggestion[] {
  const out: Suggestion[] = [];
  const push = (fn: FunctionInfo, kind: "function" | "procedure") =>
    out.push(routineItem(fn, kind, registry.dialect, afterDot));
  for (const fn of registry.functions) if (filter(fn)) push(fn, "function");
  for (const proc of registry.procedures) if (filter(proc)) push(proc, "procedure");
  return out;
}

function columnSuggestion(
  column: ColumnInfo,
  sortText: string,
  afterDot: boolean,
  dialect?: DatabaseKind,
): Suggestion {
  return {
    label: column.name,
    kind: "column",
    detail: afterDot ? column.data_type : `${column.data_type} · ${column.schema}.${column.table}`,
    insertText: quoteIdent(column.name, dialect),
    sortText,
    afterDot,
  };
}

function columnSuggestions(
  columns: ColumnInfo[],
  sortText: (column: ColumnInfo) => string,
  afterDot: boolean,
  dialect?: DatabaseKind,
): Suggestion[] {
  return columns.map((column) => columnSuggestion(column, sortText(column), afterDot, dialect));
}

interface RegistryIndex {
  dialect?: DatabaseKind;
  columnsByTable: Map<string, ColumnInfo[]>;
  columnGroups: ColumnGroupSuggestion[];
  tableContext: Suggestion[];
  generalRelations: Suggestion[];
}

const registryIndexes = new WeakMap<SqlObjectRegistry, RegistryIndex>();

interface PendingBuild {
  step: (deadline: number) => RegistryIndex | null;
}

const pending = new WeakMap<SqlObjectRegistry, PendingBuild>();
const indexedColumns = new WeakMap<
  ColumnInfo[],
  Pick<RegistryIndex, "columnGroups" | "columnsByTable" | "dialect">
>();
const relationLists = new WeakMap<
  TableInfo[],
  { dialect?: DatabaseKind; kind: string; table: Suggestion[]; general: Suggestion[] }
>();

function createRegistryBuilder(registry: SqlObjectRegistry): PendingBuild {
  const dialect = registry.dialect;
  let phase = 0;
  let columns = indexedColumns.get(registry.columns);
  const needColumns = !columns || columns.dialect !== dialect;
  const existingByTable = needColumns ? columnIndexes.get(registry.columns) : undefined;
  const byTable = existingByTable ?? new Map<string, ColumnInfo[]>();
  const groups = new Map<string, ColumnGroupSuggestion>();
  const columnGroups: RegistryIndex["columnGroups"] = [];
  let lastTable: string | undefined;
  let bucket: ColumnInfo[] = [];
  let colIdx = 0;
  let relKindIdx = 0;
  let relIdx = 0;
  let currentRelList: {
    dialect?: DatabaseKind;
    kind: string;
    table: Suggestion[];
    general: Suggestion[];
  } | null = null;
  let copyIdx = 0;
  let routineKindIdx = 0;
  let routineIdx = 0;
  const tableContext: Suggestion[] = [];
  const generalRelations: Suggestion[] = [];
  const schemas = registry.schemas;
  const schemaSuggestion = (schema: string, sortPrefix: string): Suggestion => ({
    label: schema,
    kind: "schema",
    detail: "schema",
    insertText: quoteIdent(schema, dialect),
    sortText: `${sortPrefix}_${schema}`,
  });

  const finish = (): RegistryIndex => {
    const index: RegistryIndex = {
      ...(columns as Pick<RegistryIndex, "columnGroups" | "columnsByTable" | "dialect">),
      tableContext,
      generalRelations,
    };
    registryIndexes.set(registry, index);
    pending.delete(registry);
    return index;
  };

  return {
    step(deadline: number): RegistryIndex | null {
      const checkBudget = deadline > 0;
      const cols = registry.columns;
      const colsLen = cols.length;
      if (phase === 0) {
        if (!needColumns) {
          phase = 2;
        } else {
          while (colIdx < colsLen) {
            const end = Math.min(colsLen, colIdx + 1024);
            for (let i = colIdx; i < end; i++) {
              const column = cols[i];
              if (!existingByTable) {
                const tbl = column.table;
                if (lastTable !== tbl) {
                  lastTable = tbl;
                  const folded = tbl.toLowerCase();
                  let nextBucket = byTable.get(folded);
                  if (!nextBucket) {
                    nextBucket = [];
                    byTable.set(folded, nextBucket);
                  }
                  bucket = nextBucket;
                }
                bucket.push(column);
              }
              const known = groups.get(column.name);
              if (known) known.add(column);
              else {
                const group = new ColumnGroupSuggestion(column, dialect);
                groups.set(column.name, group);
                columnGroups.push(group);
              }
            }
            colIdx = end;
            if (checkBudget && performance.now() >= deadline) return null;
          }
          phase = 1;
        }
      }
      if (phase === 1) {
        columns = { dialect, columnsByTable: byTable, columnGroups };
        if (!existingByTable) columnIndexes.set(registry.columns, byTable);
        indexedColumns.set(registry.columns, columns);
        phase = 2;
      }
      if (phase === 2) {
        for (let i = 0; i < schemas.length; i++) {
          tableContext.push(schemaSuggestion(schemas[i], "0"));
        }
        phase = 3;
        if (checkBudget && performance.now() >= deadline) return null;
      }
      if (phase === 3) {
        while (relKindIdx < 2) {
          const kind = relKindIdx === 0 ? "table" : "view";
          const rows = relKindIdx === 0 ? registry.tables : registry.views;
          if (!currentRelList) {
            const cached = relationLists.get(rows);
            if (cached && cached.kind === kind && cached.dialect === dialect) {
              currentRelList = cached;
              relIdx = rows.length;
            } else {
              currentRelList = { dialect, kind, table: [], general: [] };
              relIdx = 0;
            }
          }
          const rowsLen = rows.length;
          while (relIdx < rowsLen) {
            const end = Math.min(rowsLen, relIdx + 256);
            const tblOut = currentRelList.table;
            const genOut = currentRelList.general;
            for (let i = relIdx; i < end; i++) {
              const row = rows[i];
              tblOut.push(
                new RelationSuggestion(row, kind, "table", dialect),
                new RelationSuggestion(row, kind, "qualified", dialect),
              );
              genOut.push(new RelationSuggestion(row, kind, "general", dialect));
            }
            relIdx = end;
            if (checkBudget && performance.now() >= deadline) return null;
          }
          if (relationLists.get(rows) !== currentRelList) {
            relationLists.set(rows, currentRelList);
          }
          const srcTbl = currentRelList.table;
          const srcGen = currentRelList.general;
          while (copyIdx < srcTbl.length) {
            const end = Math.min(srcTbl.length, copyIdx + 4096);
            for (let i = copyIdx; i < end; i++) tableContext.push(srcTbl[i]);
            copyIdx = end;
            if (checkBudget && performance.now() >= deadline) return null;
          }
          let genCopyIdx = copyIdx - srcTbl.length;
          while (genCopyIdx < srcGen.length) {
            const end = Math.min(srcGen.length, genCopyIdx + 4096);
            for (let i = genCopyIdx; i < end; i++) generalRelations.push(srcGen[i]);
            genCopyIdx = end;
            copyIdx = srcTbl.length + genCopyIdx;
            if (checkBudget && performance.now() >= deadline) return null;
          }
          currentRelList = null;
          copyIdx = 0;
          relKindIdx++;
        }
        phase = 4;
      }
      if (phase === 4) {
        while (routineKindIdx < 2) {
          const kind = routineKindIdx === 0 ? "function" : "procedure";
          const list = routineKindIdx === 0 ? registry.functions : registry.procedures;
          const len = list.length;
          while (routineIdx < len) {
            const end = Math.min(len, routineIdx + 256);
            for (let i = routineIdx; i < end; i++) {
              generalRelations.push(routineItem(list[i], kind, dialect, false));
            }
            routineIdx = end;
            if (checkBudget && performance.now() >= deadline) return null;
          }
          routineIdx = 0;
          routineKindIdx++;
        }
        for (let i = 0; i < schemas.length; i++) {
          generalRelations.push(schemaSuggestion(schemas[i], "2"));
        }
        phase = 5;
      }
      return finish();
    },
  };
}

function builder(registry: SqlObjectRegistry): PendingBuild {
  let build = pending.get(registry);
  if (!build) {
    build = createRegistryBuilder(registry);
    pending.set(registry, build);
  }
  return build;
}

function registryIndex(registry: SqlObjectRegistry): RegistryIndex {
  const cached = registryIndexes.get(registry);
  if (cached) return cached;
  const build = builder(registry);
  return build.step(0) as RegistryIndex;
}

export function cancelCompletionPreparation(registry: SqlObjectRegistry): void {
  pending.delete(registry);
}

export function prepareCompletionSlice(registry: SqlObjectRegistry): boolean {
  if (registryIndexes.has(registry)) return true;
  const build = builder(registry);
  return build.step(performance.now() + 2) !== null;
}

interface CachedList {
  key: string;
  snippets: SnippetLike[];
  items: Suggestion[];
}

const NO_SNIPPETS: SnippetLike[] = [];
const generalLists = new WeakMap<RegistryIndex, CachedList>();
const tableLists = new WeakMap<RegistryIndex, CachedList>();
const schemaLists = new WeakMap<RegistryIndex, CachedList>();

function cachedList(
  lists: WeakMap<RegistryIndex, CachedList>,
  index: RegistryIndex,
  key: string,
  snippets: SnippetLike[],
  build: () => Suggestion[],
): Suggestion[] {
  const cached = lists.get(index);
  if (cached && cached.key === key && cached.snippets === snippets) return cached.items;
  const items = build();
  lists.set(index, { key, snippets, items });
  return items;
}

export function prepareCompletions(registry: SqlObjectRegistry): void {
  registryIndex(registry);
}

function generalColumnSuggestions(index: RegistryIndex, referenced: Set<string>): Suggestion[] {
  const out: Suggestion[] = [];
  const touched = new Set<string>();
  for (const table of referenced) {
    for (const column of index.columnsByTable.get(table) ?? []) {
      out.push(columnSuggestion(column, `0_${column.name}`, false, index.dialect));
      touched.add(column.name);
    }
  }
  for (const group of index.columnGroups) {
    if (!touched.has(group.label)) {
      out.push(group);
      continue;
    }
    const rest = group.columns.filter((column) => !referenced.has(column.table.toLowerCase()));
    if (rest.length > 0) out.push(ColumnGroupSuggestion.of(rest, index.dialect));
  }
  return out;
}

const KEYWORD_SUGGESTIONS = SQL_KEYWORDS.map<Suggestion>((keyword) => ({
  label: keyword,
  kind: "keyword",
  insertText: keyword,
  sortText: `4_${keyword}`,
}));

const functionSuggestions = (functions: { name: string; signature: string }[]) =>
  functions.map<Suggestion>((fn) => ({
    label: fn.name,
    kind: "function",
    detail: fn.signature,
    insertText: `${fn.name}($0)`,
    snippet: true,
    sortText: `5_${fn.name}`,
  }));

const STATIC_SUGGESTIONS: Suggestion[] = [
  ...KEYWORD_SUGGESTIONS,
  ...functionSuggestions(BUILTIN_FUNCTIONS),
];

const CLICKHOUSE_SUGGESTIONS: Suggestion[] = [
  ...KEYWORD_SUGGESTIONS,
  ...functionSuggestions(CLICKHOUSE_FUNCTIONS),
];

function snippetSuggestions(snippets: SnippetLike[]): Suggestion[] {
  const out: Suggestion[] = [];
  for (const snippet of snippets) {
    if (!snippet.shortcut.trim() || !snippet.body.trim()) continue;
    out.push({
      label: snippet.shortcut,
      kind: "snippet",
      detail: snippet.category ? `${snippet.name} · ${snippet.category}` : snippet.name,
      documentation: snippet.description || undefined,
      filterText: `${snippet.shortcut} ${snippet.name}`,
      insertText: toMonacoSnippet(snippet.body),
      snippet: true,
      sortText: `0_${snippet.shortcut}`,
    });
  }
  return out;
}

function schemaMembers(registry: SqlObjectRegistry, index: RegistryIndex, schema: string) {
  return cachedList(schemaLists, index, schema.toLowerCase(), NO_SNIPPETS, () =>
    relationSuggestions(registry, schema).concat(
      routineSuggestions(registry, (fn) => eq(fn.schema, schema), true),
    ),
  );
}

export function suggestCompletions(
  registry: SqlObjectRegistry,
  textBeforeCursor: string,
  lineBeforeCursor: string,
  snippets: SnippetLike[] = NO_SNIPPETS,
  scope: QueryScope = scopeAt(textBeforeCursor, textBeforeCursor.length, registry.dialect),
): Suggestion[] {
  const index = registryIndex(registry);
  const dialect = registry.dialect;
  const dotMatch = DOT_QUALIFIER_RE.exec(lineBeforeCursor);
  if (dotMatch) {
    const qualifier = dotMatch[1];
    const ref = findRef(scope, qualifier);
    if (ref?.columns) return derivedColumnSuggestions(ref.columns, ref.name, true, dialect);
    if (!ref && registry.schemas.some((schema) => eq(schema, qualifier)))
      return schemaMembers(registry, index, qualifier);
    const tableName = ref?.name ?? qualifier;
    const table = findTable(registry, tableName, ref?.schema ?? null);
    const candidates = index.columnsByTable.get(
      (table ? table.info.name : tableName).toLowerCase(),
    );
    const columns = table
      ? (candidates ?? []).filter((c) => eq(c.schema, table.info.schema))
      : (candidates ?? []);
    return columnSuggestions(columns, (c) => `0_${c.name}`, true, dialect);
  }

  const statics = dialect === "clickhouse" ? CLICKHOUSE_SUGGESTIONS : STATIC_SUGGESTIONS;
  const extras = snippets.length > 0 ? snippets : NO_SNIPPETS;
  if (analyzeContext(textBeforeCursor) === "table") {
    const relations = cachedList(tableLists, index, "", extras, () =>
      index.tableContext.concat(snippetSuggestions(extras), statics),
    );
    if (scope.ctes.length === 0) return relations;
    return scope.ctes
      .map<Suggestion>((cte) => ({
        label: cte.name,
        kind: "table",
        detail: "CTE",
        documentation: cte.columns.join(", ") || undefined,
        insertText: quoteIdent(cte.name, dialect),
        sortText: `0_${cte.name}`,
      }))
      .concat(relations);
  }
  const referenced = new Set<string>();
  const derived: Suggestion[] = [];
  for (const ref of scope.tables) {
    if (ref.columns) {
      for (const item of derivedColumnSuggestions(ref.columns, ref.name, false, dialect))
        derived.push(item);
    } else referenced.add(ref.name.toLowerCase());
  }
  const general = cachedList(generalLists, index, [...referenced].join("\0"), extras, () =>
    generalColumnSuggestions(index, referenced).concat(
      index.generalRelations,
      snippetSuggestions(extras),
      statics,
    ),
  );
  return derived.length > 0 ? derived.concat(general) : general;
}

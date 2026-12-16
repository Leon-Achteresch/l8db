import type { ColumnInfo, DatabaseKind, FunctionInfo, TableInfo } from "@/lib/db";
import { toMonacoSnippet } from "@/lib/snippets";
import { BUILTIN_FUNCTIONS } from "./builtin-functions";
import { columnIndexes } from "./catalog";
import { CLICKHOUSE_FUNCTIONS } from "./clickhouse-functions";
import { quoteIdent } from "./hover";
import { SQL_KEYWORDS } from "./keywords";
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

function relationItem(
  table: TableInfo,
  kind: "table" | "view",
  insertText: string,
  sortPrefix: number,
  afterDot: boolean,
): Suggestion {
  return {
    label: table.name,
    kind,
    detail: `${kind} · ${table.schema}`,
    insertText,
    sortText: `${sortPrefix}_${table.name}`,
    afterDot,
  };
}

function relationSuggestions(
  registry: SqlObjectRegistry,
  filter: (t: TableInfo) => boolean,
  afterDot: boolean,
  sortPrefix = afterDot ? 0 : 2,
): Suggestion[] {
  const out: Suggestion[] = [];
  const push = (table: TableInfo, kind: "table" | "view") => {
    out.push(
      relationItem(table, kind, quoteIdent(table.name, registry.dialect), sortPrefix, afterDot),
    );
  };
  for (const table of registry.tables) if (filter(table)) push(table, "table");
  for (const view of registry.views) if (filter(view)) push(view, "view");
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

function sharedColumnSuggestion(
  columns: ColumnInfo[],
  dialect?: DatabaseKind,
  knownTypes?: string,
): Suggestion {
  const [first] = columns;
  if (columns.length === 1) return columnSuggestion(first, `3_${first.name}`, false, dialect);
  let types = knownTypes;
  if (types === undefined) {
    const distinct = new Set<string>();
    for (const column of columns) distinct.add(column.data_type);
    types = [...distinct].join(" | ");
  }
  const tables = columns.slice(0, 40).map((column) => `${column.schema}.${column.table}`);
  const remaining = columns.length - tables.length;
  return {
    label: first.name,
    kind: "column",
    detail: `${types} · ${columns.length} Tabellen`,
    documentation:
      remaining > 0 ? `${tables.join("\n")}\n… ${remaining} weitere` : tables.join("\n"),
    insertText: quoteIdent(first.name, dialect),
    sortText: `3_${first.name}`,
    afterDot: false,
  };
}

interface RegistryIndex {
  dialect?: DatabaseKind;
  columnsByTable: Map<string, ColumnInfo[]>;
  columnGroups: { name: string; columns: ColumnInfo[]; suggestion: Suggestion }[];
  tableContext: Suggestion[];
  generalRelations: Suggestion[];
}

const registryIndexes = new WeakMap<SqlObjectRegistry, RegistryIndex>();

type ColumnGroupAccum = {
  columns: ColumnInfo[];
  firstType: string;
  lastType: string;
  types?: Set<string>;
};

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
  const groups = new Map<string, ColumnGroupAccum>();
  let groupEntries: Array<[string, ColumnGroupAccum]> | null = null;
  const columnGroups: RegistryIndex["columnGroups"] = [];
  let lastTable: string | undefined;
  let bucket: ColumnInfo[] = [];
  let colIdx = 0;
  let grpIdx = 0;
  let relKindIdx = 0;
  let relIdx = 0;
  let relOwner: string | undefined;
  let relQuotedOwner = "";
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
            if (!existingByTable) {
              for (let i = colIdx; i < end; i++) {
                const column = cols[i];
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
                const colName = column.name;
                const group = groups.get(colName);
                if (group) {
                  group.columns.push(column);
                  const dt = column.data_type;
                  if (dt !== group.firstType && dt !== group.lastType) {
                    group.lastType = dt;
                    if (!group.types) group.types = new Set([group.firstType]);
                    group.types.add(dt);
                  }
                } else {
                  const dt = column.data_type;
                  groups.set(colName, { columns: [column], firstType: dt, lastType: dt });
                }
              }
            } else {
              for (let i = colIdx; i < end; i++) {
                const column = cols[i];
                const colName = column.name;
                const group = groups.get(colName);
                if (group) {
                  group.columns.push(column);
                  const dt = column.data_type;
                  if (dt !== group.firstType && dt !== group.lastType) {
                    group.lastType = dt;
                    if (!group.types) group.types = new Set([group.firstType]);
                    group.types.add(dt);
                  }
                } else {
                  const dt = column.data_type;
                  groups.set(colName, { columns: [column], firstType: dt, lastType: dt });
                }
              }
            }
            colIdx = end;
            if (checkBudget && performance.now() >= deadline) return null;
          }
          groupEntries = [...groups.entries()];
          phase = 1;
        }
      }
      if (phase === 1) {
        const entries = groupEntries ?? [];
        const len = entries.length;
        while (grpIdx < len) {
          const end = Math.min(len, grpIdx + 128);
          for (let i = grpIdx; i < end; i++) {
            const [name, group] = entries[i];
            columnGroups.push({
              name,
              columns: group.columns,
              suggestion: sharedColumnSuggestion(
                group.columns,
                dialect,
                group.types ? [...group.types].join(" | ") : group.firstType,
              ),
            });
          }
          grpIdx = end;
          if (checkBudget && performance.now() >= deadline) return null;
        }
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
              relOwner = undefined;
              relQuotedOwner = "";
            }
          }
          const rowsLen = rows.length;
          while (relIdx < rowsLen) {
            const end = Math.min(rowsLen, relIdx + 256);
            const tblOut = currentRelList.table;
            const genOut = currentRelList.general;
            for (let i = relIdx; i < end; i++) {
              const row = rows[i];
              const quoted = quoteIdent(row.name, dialect);
              if (relOwner !== row.schema) {
                relOwner = row.schema;
                relQuotedOwner = quoteIdent(relOwner, dialect);
              }
              const detail = `${kind} · ${row.schema}`;
              tblOut.push(
                {
                  label: row.name,
                  kind,
                  detail,
                  insertText: quoted,
                  sortText: `2_${row.name}`,
                  afterDot: false,
                },
                {
                  label: `${row.schema}.${row.name}`,
                  kind,
                  detail: kind,
                  insertText: `${relQuotedOwner}.${quoted}`,
                  sortText: `1_${row.schema}_${row.name}`,
                },
              );
              genOut.push({
                label: row.name,
                kind,
                detail,
                insertText: quoted,
                sortText: `1_${row.name}`,
                afterDot: false,
              });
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

const generalColumns = new WeakMap<RegistryIndex, { key: string; items: Suggestion[] }>();
const generalCompleteCache = new WeakMap<RegistryIndex, { key: string; items: Suggestion[] }>();
const tableCompleteCache = new WeakMap<RegistryIndex, Suggestion[]>();

export function prepareCompletions(registry: SqlObjectRegistry): void {
  registryIndex(registry);
}

function generalColumnSuggestions(index: RegistryIndex, referenced: Set<string>): Suggestion[] {
  const key = [...referenced].join("\0");
  const cached = generalColumns.get(index);
  if (cached?.key === key) return cached.items;
  const out: Suggestion[] = [];
  const touched = new Set<string>();
  for (const table of referenced) {
    for (const column of index.columnsByTable.get(table) ?? []) {
      out.push(columnSuggestion(column, `0_${column.name}`, false, index.dialect));
      touched.add(column.name);
    }
  }
  for (const group of index.columnGroups) {
    if (!touched.has(group.name)) {
      out.push(group.suggestion);
      continue;
    }
    const rest = group.columns.filter((column) => !referenced.has(column.table.toLowerCase()));
    if (rest.length > 0) out.push(sharedColumnSuggestion(rest, index.dialect));
  }
  generalColumns.set(index, { key, items: out });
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

export function suggestCompletions(
  registry: SqlObjectRegistry,
  textBeforeCursor: string,
  lineBeforeCursor: string,
  snippets: SnippetLike[] = [],
  scope: QueryScope = scopeAt(textBeforeCursor, textBeforeCursor.length, registry.dialect),
): Suggestion[] {
  const index = registryIndex(registry);
  const dialect = registry.dialect;
  const dotMatch = DOT_QUALIFIER_RE.exec(lineBeforeCursor);
  if (dotMatch) {
    const qualifier = dotMatch[1];
    const ref = findRef(scope, qualifier);
    if (ref?.columns) return derivedColumnSuggestions(ref.columns, ref.name, true, dialect);
    if (!ref && registry.schemas.some((schema) => eq(schema, qualifier))) {
      return [
        ...relationSuggestions(registry, (t) => eq(t.schema, qualifier), true),
        ...routineSuggestions(registry, (fn) => eq(fn.schema, qualifier), true),
      ];
    }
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
  const hasSnippets = snippets.length > 0;
  let suggestions: Suggestion[];
  if (analyzeContext(textBeforeCursor) === "table") {
    if (!hasSnippets && scope.ctes.length === 0) {
      let cached = tableCompleteCache.get(index);
      if (!cached) {
        cached = index.tableContext.concat(statics);
        tableCompleteCache.set(index, cached);
      }
      return cached;
    }
    suggestions = scope.ctes.map<Suggestion>((cte) => ({
      label: cte.name,
      kind: "table",
      detail: "CTE",
      documentation: cte.columns.join(", ") || undefined,
      insertText: quoteIdent(cte.name, dialect),
      sortText: `0_${cte.name}`,
    }));
    suggestions = suggestions.concat(index.tableContext);
  } else {
    const referenced = new Set<string>();
    let hasDerived = false;
    suggestions = [];
    for (const ref of scope.tables) {
      if (ref.columns) {
        hasDerived = true;
        suggestions.push(...derivedColumnSuggestions(ref.columns, ref.name, false, dialect));
      } else {
        referenced.add(ref.name.toLowerCase());
      }
    }
    if (!hasSnippets && !hasDerived) {
      const key = `${dialect ?? ""}\x01${[...referenced].join("\0")}`;
      const cached = generalCompleteCache.get(index);
      if (cached?.key === key) return cached.items;
      const built = generalColumnSuggestions(index, referenced).concat(
        index.generalRelations,
        statics,
      );
      generalCompleteCache.set(index, { key, items: built });
      return built;
    }
    suggestions = suggestions.concat(
      generalColumnSuggestions(index, referenced),
      index.generalRelations,
    );
  }

  for (const snippet of snippets) {
    if (!snippet.shortcut.trim() || !snippet.body.trim()) continue;
    suggestions.push({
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

  for (const item of statics) suggestions.push(item);

  return suggestions;
}

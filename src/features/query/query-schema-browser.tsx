import { useVirtualizer } from "@tanstack/react-virtual";
import {
  BracesIcon,
  DatabaseIcon,
  PlusIcon,
  RefreshCwIcon,
  SquareFunctionIcon,
  XIcon,
} from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { useCallback, useDeferredValue, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { afterPaint } from "@/lib/after-paint";
import type { ColumnInfo, DatabaseKind, TableInfo } from "@/lib/db";
import { identifierStyleForKind, quoteIdentifier } from "@/lib/export";
import { createFreshElementScroll } from "@/lib/fresh-element-scroll";
import { appear } from "@/lib/motion-presets";
import { observeVirtualScrollRect } from "@/lib/observe-virtual-scroll-rect";
import { parsePlsqlMembers } from "@/lib/plsql";
import { QueryStatementOutlineCache } from "@/lib/query-statement-outline";
import type { SessionView } from "@/lib/session-views";
import { useSettingsStore } from "@/lib/settings";
import { measureVirtualItem } from "@/lib/virtual-item-measurement";

const sortedTableCache = new WeakMap<TableInfo[], TableInfo[]>();
const tableKeyCache = new WeakMap<TableInfo, string>();
const collator = new Intl.Collator();
const columnIndexCache = new WeakMap<ColumnInfo[], Map<string, Map<string, ColumnInfo[]>>>();

function sortedTablesFor(tables: TableInfo[]) {
  let sorted = sortedTableCache.get(tables);
  if (!sorted) {
    sorted = [...tables].sort(
      (a, b) => collator.compare(a.schema, b.schema) || collator.compare(a.name, b.name),
    );
    sortedTableCache.set(tables, sorted);
  }
  return sorted;
}

function tableKey(table: TableInfo) {
  let key = tableKeyCache.get(table);
  if (key === undefined) {
    key = JSON.stringify([table.schema, table.name]);
    tableKeyCache.set(table, key);
  }
  return key;
}

function columnsFor(columns: ColumnInfo[]) {
  let index = columnIndexCache.get(columns);
  if (!index) {
    index = new Map();
    for (const column of columns) {
      let schema = index.get(column.schema);
      if (!schema) {
        schema = new Map();
        index.set(column.schema, schema);
      }
      const list = schema.get(column.table) ?? [];
      list.push(column);
      schema.set(column.table, list);
    }
    columnIndexCache.set(columns, index);
  }
  return index;
}

interface QuerySchemaBrowserProps {
  tables: TableInfo[];
  columns: ColumnInfo[];
  kind: DatabaseKind;
  sql: string;
  loading: boolean;
  error: boolean;
  waitingForMetadata?: boolean;
  onRefresh: () => void;
  onInsert: (text: string) => void;
  onJump: (line: number, column: number) => void;
  onClose: () => void;
  sessionViews?: SessionView[];
  onRemoveSessionView?: (name: string) => void;
}

export function QuerySchemaBrowser({
  tables,
  columns,
  kind,
  sql,
  loading,
  error,
  waitingForMetadata,
  onRefresh,
  onInsert,
  onJump,
  onClose,
  sessionViews = [],
  onRemoveSessionView,
}: QuerySchemaBrowserProps) {
  const [selectedTab, setTab] = useState<"schema" | "outline">("schema");
  const tab = useDeferredValue(selectedTab);
  const [search, setSearch] = useState("");
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const schemaScrollRef = useRef<HTMLDivElement>(null);
  const statementScrollRef = useRef<HTMLDivElement>(null);
  const memberScrollRef = useRef<HTMLDivElement>(null);
  const scrollToFn = useMemo(() => createFreshElementScroll<HTMLDivElement, HTMLDivElement>(), []);
  const outlineCache = useRef<QueryStatementOutlineCache | null>(null);
  if (!outlineCache.current) outlineCache.current = new QueryStatementOutlineCache();
  const blankLines = useSettingsStore((state) => state.editorBlankLineTerminator);
  outlineCache.current.invalidate(sql, kind, blankLines);
  const [memberQuery, setMemberQuery] = useState("");
  const [activeMember, setActiveMember] = useState<string | undefined>(undefined);
  const members = useMemo(() => parsePlsqlMembers(sql), [sql]);
  const visibleMembers = useMemo(() => {
    const needle = memberQuery.trim().toUpperCase();
    if (!needle) return members;
    return members.filter((m) => m.name.includes(needle));
  }, [members, memberQuery]);
  const memberVirtualizer = useVirtualizer({
    count: visibleMembers.length,
    getScrollElement: () => memberScrollRef.current,
    scrollToFn,
    estimateSize: () => 28,
    measureElement: measureVirtualItem,
    observeElementRect: observeVirtualScrollRect,
    useAnimationFrameWithResizeObserver: true,
    useFlushSync: false,
    getItemKey: useCallback(
      (index: number) => {
        const member = visibleMembers[index];
        return `${member.kind}:${member.name}:${member.line}`;
      },
      [visibleMembers],
    ),
    overscan: 3,
    initialRect: { width: 300, height: 600 },
  });
  const term = useDeferredValue(search).trim().toLocaleLowerCase();
  const style = identifierStyleForKind(kind);
  const quote = (name: string) => quoteIdentifier(name, style);
  const needsColumns = tab === "schema" && members.length === 0 && (!!term || expanded.size > 0);
  const columnMap = useMemo(
    () => (needsColumns ? columnsFor(columns) : null),
    [columns, needsColumns],
  );
  const sortedTables = useMemo(() => sortedTablesFor(tables), [tables]);
  const visible = useMemo(() => {
    if (members.length > 0 || tab !== "schema") return [];
    if (!term) return sortedTables;
    return sortedTables.filter(
      (table) =>
        `${table.schema}.${table.name}`.toLocaleLowerCase().includes(term) ||
        columnMap
          ?.get(table.schema)
          ?.get(table.name)
          ?.some((column) => column.name.toLocaleLowerCase().includes(term)),
    );
  }, [sortedTables, term, columnMap, members.length, tab]);
  const schemaVirtualizer = useVirtualizer({
    count: visible.length,
    getScrollElement: () => schemaScrollRef.current,
    scrollToFn,
    estimateSize: () => 36,
    measureElement: measureVirtualItem,
    observeElementRect: observeVirtualScrollRect,
    useAnimationFrameWithResizeObserver: true,
    useFlushSync: false,
    getItemKey: useCallback((index: number) => tableKey(visible[index]), [visible]),
    overscan: 3,
    initialRect: { width: 300, height: 600 },
  });
  const statements = useMemo(() => {
    if (tab !== "outline" || members.length > 0) return [];
    return outlineCache.current?.read(sql, kind, blankLines) ?? [];
  }, [sql, kind, blankLines, tab, members.length]);
  const statementVirtualizer = useVirtualizer({
    count: statements.length,
    getScrollElement: () => statementScrollRef.current,
    scrollToFn,
    estimateSize: () => 57,
    measureElement: measureVirtualItem,
    observeElementRect: observeVirtualScrollRect,
    useAnimationFrameWithResizeObserver: true,
    useFlushSync: false,
    getItemKey: useCallback((index: number) => statements[index].start, [statements]),
    overscan: 3,
    initialRect: { width: 300, height: 600 },
  });
  if (members.length > 0) {
    return (
      <aside className="flex h-full min-h-0 flex-col bg-muted/15" aria-label="Package-Mitglieder">
        <div className="flex h-10 shrink-0 items-center gap-2 border-b px-2.5">
          <span className="text-[11px] font-medium tracking-wide text-muted-foreground uppercase">
            Mitglieder
          </span>
          <span className="text-[11px] tabular-nums text-muted-foreground">{members.length}</span>
          <Button
            variant="ghost"
            size="icon-sm"
            className="ml-auto"
            aria-label="Navigator schließen"
            onClick={onClose}
          >
            <XIcon className="size-3.5" />
          </Button>
        </div>
        {members.length > 8 ? (
          <div className="border-b p-2">
            <Input
              value={memberQuery}
              onChange={(event) => {
                setMemberQuery(event.target.value);
                memberScrollRef.current?.scrollTo({ top: 0 });
              }}
              placeholder="Filtern…"
              aria-label="Mitglieder filtern"
              className="h-7 min-w-0 text-xs"
            />
          </div>
        ) : null}
        <div
          ref={memberScrollRef}
          className="min-h-0 flex-1 overflow-auto p-1.5"
          data-slot="query-member-list"
          style={{ contain: "strict" }}
        >
          {visibleMembers.length === 0 ? (
            <p className="px-2 py-3 text-xs text-muted-foreground">Keine Treffer.</p>
          ) : (
            <div className="relative" style={{ height: memberVirtualizer.getTotalSize() }}>
              {memberVirtualizer.getVirtualItems().map((virtualRow) => {
                const member = visibleMembers[virtualRow.index];
                const active = member.name === activeMember;
                return (
                  <div
                    key={virtualRow.key}
                    data-index={virtualRow.index}
                    ref={memberVirtualizer.measureElement}
                    className="absolute top-0 left-0 w-full"
                    style={{ transform: `translateY(${virtualRow.start}px)` }}
                  >
                    <button
                      type="button"
                      onClick={() => {
                        setActiveMember(member.name);
                        afterPaint(() => onJump(member.line, 1));
                      }}
                      title={`${member.kind} ${member.name} · Zeile ${member.line}`}
                      className={
                        active
                          ? "flex w-full min-w-0 items-center gap-1.5 overflow-hidden rounded-md bg-accent px-2 py-1 text-left text-accent-foreground"
                          : "flex w-full min-w-0 items-center gap-1.5 overflow-hidden rounded-md px-2 py-1 text-left text-foreground/80 hover:bg-accent/60 hover:text-foreground"
                      }
                    >
                      <span
                        title={member.kind === "FUNCTION" ? "Funktion" : "Prozedur"}
                        className="flex w-4 shrink-0 text-muted-foreground"
                      >
                        {member.kind === "FUNCTION" ? (
                          <BracesIcon aria-label="Funktion" className="size-3" />
                        ) : (
                          <SquareFunctionIcon aria-label="Prozedur" className="size-3" />
                        )}
                      </span>
                      <span className="min-w-0 truncate font-mono text-xs">{member.name}</span>
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </aside>
    );
  }
  return (
    <aside
      className="flex h-full min-h-0 flex-col bg-muted/15"
      aria-label="Query-Navigator"
      style={{ contain: "strict" }}
    >
      <div className="flex h-10 shrink-0 items-center gap-1 border-b px-2">
        {(["schema", "outline"] as const).map((id) => (
          <Button
            key={id}
            variant={selectedTab === id ? "secondary" : "ghost"}
            size="sm"
            className="h-7 text-xs"
            aria-pressed={selectedTab === id}
            onClick={() => setTab(id)}
          >
            {id === "schema" ? "Schema" : "Statements"}
          </Button>
        ))}
        <Button
          variant="ghost"
          size="icon-sm"
          className="ml-auto"
          aria-label="Navigator schließen"
          onClick={onClose}
        >
          <XIcon className="size-3.5" />
        </Button>
      </div>
      <div className="flex min-h-0 flex-1 flex-col">
        {tab === "schema" ? (
          <>
            <div className="flex items-center gap-1 border-b p-2">
              <Input
                value={search}
                onChange={(event) => {
                  setSearch(event.target.value);
                  schemaScrollRef.current?.scrollTo({ top: 0 });
                }}
                placeholder="Tabellen und Spalten…"
                aria-label="Schema durchsuchen"
                className="h-7 min-w-0 text-xs"
              />
              <Button
                variant="ghost"
                size="icon-sm"
                disabled={loading}
                aria-label={waitingForMetadata ? "Editor-Metadaten laden" : "Schema aktualisieren"}
                title={waitingForMetadata ? "Editor-Metadaten laden" : "Schema aktualisieren"}
                onClick={onRefresh}
              >
                <RefreshCwIcon className={loading ? "size-3.5 animate-spin" : "size-3.5"} />
              </Button>
            </div>
            <div
              ref={schemaScrollRef}
              className="min-h-0 flex-1 overflow-auto p-2"
              data-slot="query-schema-list"
              style={{ contain: "strict" }}
            >
              <AnimatePresence initial={false}>
                {error && (
                  <motion.p
                    key="presence"
                    {...appear("drop")}
                    role="alert"
                    className="p-2 text-xs text-destructive"
                  >
                    Metadaten konnten nicht vollständig geladen werden. Erneut laden, um es noch
                    einmal zu versuchen.
                  </motion.p>
                )}
              </AnimatePresence>
              <AnimatePresence initial={false}>
                {sessionViews.length > 0 && (
                  <motion.section
                    key="presence"
                    {...appear("rise")}
                    aria-label="Sitzungs-Views"
                    className="mb-2 rounded-md border border-dashed p-1.5"
                  >
                    <p className="px-1 pb-1 text-[10px] font-medium tracking-wide text-muted-foreground uppercase">
                      Sitzungs-Views
                    </p>
                    {sessionViews.map((view) => (
                      <div key={view.name} className="flex items-center gap-1">
                        <button
                          type="button"
                          className="min-w-0 flex-1 truncate rounded px-1 py-0.5 text-left font-mono text-xs hover:bg-muted"
                          title={view.sql}
                          onClick={() => onInsert(view.name)}
                        >
                          {view.name}
                        </button>
                        {onRemoveSessionView && (
                          <Button
                            variant="ghost"
                            size="icon-sm"
                            aria-label={`Sitzungs-View ${view.name} entfernen`}
                            onClick={() => onRemoveSessionView(view.name)}
                          >
                            <XIcon className="size-3" />
                          </Button>
                        )}
                      </div>
                    ))}
                  </motion.section>
                )}
              </AnimatePresence>
              <AnimatePresence initial={false}>
                {loading && !tables.length && (
                  <motion.p
                    key="presence"
                    {...appear("rise")}
                    role="status"
                    className="p-2 text-xs text-muted-foreground"
                  >
                    Schema wird geladen…
                  </motion.p>
                )}
              </AnimatePresence>
              <AnimatePresence initial={false}>
                {waitingForMetadata && !loading && !error && (
                  <motion.p
                    key="presence"
                    {...appear("rise")}
                    className="p-2 text-xs text-muted-foreground"
                  >
                    Editor-Metadaten werden bei Bedarf geladen.
                  </motion.p>
                )}
              </AnimatePresence>
              <AnimatePresence initial={false}>
                {!loading && !waitingForMetadata && !visible.length && (
                  <motion.p
                    key="presence"
                    {...appear("rise")}
                    className="p-2 text-xs text-muted-foreground"
                  >
                    {term ? "Keine passenden Tabellen oder Spalten." : "Keine Tabellen verfügbar."}
                  </motion.p>
                )}
              </AnimatePresence>
              <div className="relative" style={{ height: schemaVirtualizer.getTotalSize() }}>
                {schemaVirtualizer.getVirtualItems().map((virtualRow) => {
                  const table = visible[virtualRow.index];
                  const key = tableKey(table);
                  const isOpen = Boolean(term) || expanded.has(key);
                  const qualified = [table.schema, table.name].filter(Boolean).map(quote).join(".");
                  const fields = columnMap?.get(table.schema)?.get(table.name) ?? [];
                  return (
                    <div
                      key={virtualRow.key}
                      data-index={virtualRow.index}
                      ref={schemaVirtualizer.measureElement}
                      className="absolute top-0 left-0 w-full pb-1"
                      style={{ transform: `translateY(${virtualRow.start}px)` }}
                    >
                      <details
                        className="group rounded-md open:bg-muted/40"
                        open={isOpen}
                        onToggle={(event) => {
                          if (term) return;
                          const open = event.currentTarget.open;
                          setExpanded((previous) => {
                            if (previous.has(key) === open) return previous;
                            const next = new Set(previous);
                            if (open) next.add(key);
                            else next.delete(key);
                            return next;
                          });
                        }}
                      >
                        <summary className="cursor-pointer rounded-md px-2 py-2 text-xs hover:bg-muted focus-visible:outline-ring">
                          <span className="ml-1 font-mono" title={qualified}>
                            {table.name}
                          </span>
                          <span className="ml-2 text-[10px] text-muted-foreground">
                            {table.schema}
                          </span>
                        </summary>
                        {isOpen && (
                          <div className="px-2 pb-2">
                            <Button
                              variant="outline"
                              size="sm"
                              className="mb-1 h-6 w-full justify-start gap-1 text-[10px]"
                              onClick={() => onInsert(qualified)}
                            >
                              <PlusIcon className="size-3" />
                              Tabellennamen einfügen
                            </Button>
                            {!fields.length && (
                              <p className="py-2 text-[10px] text-muted-foreground">
                                Keine Spaltenmetadaten verfügbar.
                              </p>
                            )}
                            {fields.map((column) => (
                              <button
                                type="button"
                                key={column.name}
                                className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-xs hover:bg-muted focus-visible:outline-ring"
                                title={`${column.name} · ${column.data_type} · Einfügen`}
                                onClick={() => onInsert(quote(column.name))}
                              >
                                <span className="min-w-0 flex-1 truncate font-mono">
                                  {column.name}
                                </span>
                                <span className="max-w-24 truncate text-[10px] text-muted-foreground">
                                  {column.data_type}
                                </span>
                              </button>
                            ))}
                          </div>
                        )}
                      </details>
                    </div>
                  );
                })}
              </div>
            </div>
            <div className="flex h-7 shrink-0 items-center gap-2 border-t px-3 text-[10px] text-muted-foreground">
              <DatabaseIcon className="size-3" />
              {visible.length} / {tables.length} Tabellen
            </div>
          </>
        ) : (
          <div
            ref={statementScrollRef}
            className="min-h-0 flex-1 overflow-auto p-2"
            data-slot="query-statement-list"
            style={{ contain: "strict" }}
          >
            <AnimatePresence initial={false}>
              {!statements.length && (
                <motion.p
                  key="presence"
                  {...appear("rise")}
                  className="p-2 text-xs text-muted-foreground"
                >
                  Statements erscheinen hier, sobald du SQL schreibst.
                </motion.p>
              )}
            </AnimatePresence>
            <div className="relative" style={{ height: statementVirtualizer.getTotalSize() }}>
              {statementVirtualizer.getVirtualItems().map((virtualRow) => {
                const statement = statements[virtualRow.index];
                return (
                  <div
                    key={virtualRow.key}
                    data-index={virtualRow.index}
                    ref={statementVirtualizer.measureElement}
                    className="absolute top-0 left-0 w-full pb-1"
                    style={{ transform: `translateY(${virtualRow.start}px)` }}
                  >
                    <button
                      type="button"
                      className="block w-full rounded-md p-2 text-left hover:bg-muted focus-visible:outline-ring"
                      onClick={() => afterPaint(() => onJump(statement.line, statement.column))}
                    >
                      <span className="flex justify-between text-[10px] text-muted-foreground">
                        <span>
                          {String(virtualRow.index + 1).padStart(2, "0")} · {statement.summary.kind}
                        </span>
                        <span>Zeile {statement.line}</span>
                      </span>
                      <span className="mt-1 block truncate font-mono text-xs">
                        {statement.summary.preview}
                      </span>
                    </button>
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </div>
    </aside>
  );
}

import { useNavigate, useSearch } from "@tanstack/react-router";
import {
  ArrowLeftRightIcon,
  ArrowRightIcon,
  GitCompareIcon,
  InfoIcon,
  LoaderIcon,
  PlusIcon,
  RefreshCwIcon,
  SearchIcon,
  TableIcon,
  TriangleAlertIcon,
  XIcon,
} from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { useCallback, useDeferredValue, useEffect, useMemo, useRef } from "react";
import { NewBadge } from "@/components/new-badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from "@/components/ui/resizable";
import { Separator } from "@/components/ui/separator";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { useActiveConnection } from "@/lib/connections";
import type { CatalogObjectType } from "@/lib/db";
import {
  databaseFromConnectionString,
  useActiveDatabase,
  useActiveSchema,
} from "@/lib/db-selection";
import { useNewFeatureVisibility } from "@/lib/hooks/use-new-feature-visibility";
import { presence } from "@/lib/motion-presets";
import { useSchemasQuery } from "@/lib/queries";
import { activeRenames, buildSyncScript, renderSyncScript } from "@/lib/schema-compare/script";
import {
  activeTypes,
  reverseSchemaCompare,
  runSchemaCompare,
  SchemaCompareInstance,
  sameSide,
  schemaCompareStore,
  setupProblem,
  sideKind,
} from "@/lib/schema-compare/store";
import type { DiffStatus } from "@/lib/schema-compare/types";
import { compareTypesFor, OBJECT_TYPE_META, STATUS_LABEL } from "@/lib/schema-compare/types";
import { tabStateKey, useTabState } from "@/lib/tab-state";
import { useTableTabs } from "@/lib/table-tabs";
import { cn } from "@/lib/utils";
import { ComparedAgo } from "./compared-ago";
import { SchemaCompareDetail } from "./schema-compare-detail";
import { SchemaCompareOptionsMenu } from "./schema-compare-options-menu";
import { SchemaCompareReportActions } from "./schema-compare-report-actions";
import { SchemaCompareScript } from "./schema-compare-script";
import { SchemaCompareSideChip } from "./schema-compare-side-chip";
import { SchemaCompareSummary } from "./schema-compare-summary";
import { SchemaCompareTree, type TreeGrouping } from "./schema-compare-tree";
import { StatusMarker } from "./status-marker";

type Focus = { type: CatalogObjectType | null; status: DiffStatus };

const MARKERS = ["only_source", "different", "only_target"] as const;
const EMPTY_ITEMS: never[] = [];

export function SchemaCompareView({ tabId }: { tabId?: string } = {}) {
  const routeId = useSearch({
    strict: false,
    select: (value) => value.compareId as string | undefined,
  });
  const fallbackId = useRef(crypto.randomUUID());
  const id = tabId ?? routeId ?? fallbackId.current;
  const store = schemaCompareStore(id);
  const state = store();
  const { result, selection, renames, activeKey, loading, error, source, target } = state;
  const set = store.setState;
  const SCOPE = `tool:schema-compare:${id}`;
  const navigate = useNavigate();
  const tabsFeature = useNewFeatureVisibility<HTMLButtonElement>("schema-compare.tabs");
  const [view, setView] = useTabState<"details" | "summary">(tabStateKey(SCOPE, "view"), "details");
  const [scriptOpen, setScriptOpen] = useTabState(tabStateKey(SCOPE, "scriptOpen"), false);
  const [query, setQuery] = useTabState(tabStateKey(SCOPE, "query"), "");
  const [showIdentical, setShowIdentical] = useTabState(tabStateKey(SCOPE, "showIdentical"), false);
  const [grouping, setGrouping] = useTabState<TreeGrouping>(tabStateKey(SCOPE, "grouping"), "type");
  const [focus, setFocus] = useTabState<Focus | null>(tabStateKey(SCOPE, "focus"), null);
  const search = useDeferredValue(query.trim().toLowerCase());
  const active = useActiveConnection();
  const activeDatabase = useActiveDatabase();
  const activeSchema = useActiveSchema();
  const activeReady = useSchemasQuery().isSuccess;
  const kind = sideKind(source) ?? sideKind(target);
  const problem = setupProblem(source, target, activeTypes(state, kind));
  const stale = Boolean(
    result && (!sameSide(result.source, source) || !sameSide(result.target, target)),
  );

  const title = source.schema && target.schema ? `${source.schema} → ${target.schema}` : undefined;

  useEffect(() => {
    useTableTabs.getState().openToolTab("schema-compare", id);
  }, [id]);

  useEffect(() => {
    useTableTabs.getState().setToolTabTitle("schema-compare", id, title);
  }, [id, title]);

  useEffect(() => {
    if (!active || !activeReady || compareTypesFor(active.kind).length === 0) return;
    const current = store.getState().source;
    if (current.connectionId || current.snapshot) return;
    set({
      source: {
        connectionId: active.id,
        database: activeDatabase ?? databaseFromConnectionString(active.connectionString),
        schema: activeSchema,
      },
    });
  }, [store, set, active, activeReady, activeDatabase, activeSchema]);

  const items = useMemo(() => {
    if (!result) return EMPTY_ITEMS;
    if (!focus && !search) return result.items;
    return result.items.filter(
      (item) =>
        (!focus ||
          (item.status === focus.status && (focus.type === null || item.type === focus.type))) &&
        (!search ||
          item.name.toLowerCase().includes(search) ||
          (item.parent ?? "").toLowerCase().includes(search) ||
          OBJECT_TYPE_META[item.type].label.toLowerCase().includes(search)),
    );
  }, [result, focus, search]);

  const { itemsByKey, childrenByParent, counts, allIdentical } = useMemo(() => {
    const byKey = new Map<string, (typeof items)[number]>();
    const byParent = new Map<string, (typeof items)[number][]>();
    const out: Record<DiffStatus, number> = {
      only_source: 0,
      only_target: 0,
      different: 0,
      identical: 0,
    };
    const sourceItems = result?.items ?? EMPTY_ITEMS;
    for (let i = 0; i < sourceItems.length; i++) {
      const item = sourceItems[i];
      byKey.set(item.key, item);
      out[item.status]++;
      if (item.parent) {
        let bucket = byParent.get(item.parent);
        if (!bucket) {
          bucket = [];
          byParent.set(item.parent, bucket);
        }
        bucket.push(item);
      }
    }
    return {
      itemsByKey: byKey,
      childrenByParent: byParent,
      counts: out,
      allIdentical: out.only_source === 0 && out.only_target === 0 && out.different === 0,
    };
  }, [result]);

  const renamed = useMemo(
    () => activeRenames(result?.items ?? EMPTY_ITEMS, renames),
    [result, renames],
  );
  const notes = useMemo(() => {
    const out: Record<string, string> = {};
    for (const [from, dropped] of renamed) {
      const added = itemsByKey.get(from);
      out[from] = `umbenannt aus ${dropped.name}`;
      out[dropped.key] = `umbenannt in ${added?.name ?? ""}`;
    }
    return out;
  }, [itemsByKey, renamed]);
  const script = useMemo(
    () => (result ? buildSyncScript(result, selection, renames) : { statements: [], warnings: [] }),
    [result, selection, renames],
  );
  const getText = useCallback(
    () =>
      result
        ? renderSyncScript(script, {
            kind: result.kind,
            sourceLabel: result.sourceLabel,
            targetLabel: result.targetLabel,
          })
        : "",
    [result, script],
  );
  const text = useMemo(() => (scriptOpen ? getText() : ""), [scriptOpen, getText]);
  const plan = useMemo(() => {
    const out = { create: 0, alter: 0, drop: 0 };
    const droppedByRename =
      renamed.size > 0 ? new Set([...renamed.values()].map((item) => item.key)) : null;
    const sourceItems = result?.items ?? EMPTY_ITEMS;
    for (let i = 0; i < sourceItems.length; i++) {
      const item = sourceItems[i];
      if (!selection[item.key] || droppedByRename?.has(item.key)) continue;
      if (renamed.has(item.key) || item.status === "different") out.alter++;
      else if (item.status === "only_source") out.create++;
      else if (item.status === "only_target") out.drop++;
    }
    return out;
  }, [result, selection, renamed]);
  const selectedCount = plan.create + plan.alter + plan.drop;
  const { actionable, visibleIdentical } = useMemo(() => {
    const keys: string[] = [];
    let identical = 0;
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      if (item.status === "identical") identical++;
      else keys.push(item.key);
    }
    return { actionable: keys, visibleIdentical: identical };
  }, [items]);
  const actionableSelected = useMemo(() => {
    let count = 0;
    for (let i = 0; i < actionable.length; i++) {
      if (selection[actionable[i]]) count++;
    }
    return count;
  }, [actionable, selection]);

  const toggle = useCallback(
    (keys: string[], checked: boolean) =>
      set((current) => {
        const next = { ...current.selection };
        const pairs = Object.entries(current.renames);
        if (pairs.length === 0) {
          for (let i = 0; i < keys.length; i++) {
            const key = keys[i];
            if (checked) next[key] = true;
            else delete next[key];
          }
          return { selection: next };
        }
        const linked = keys.flatMap((key) => pairs.filter((pair) => pair.includes(key)).flat());
        for (const key of [...keys, ...linked]) {
          if (checked) next[key] = true;
          else delete next[key];
        }
        return { selection: next };
      }),
    [set],
  );

  const handleActivate = useCallback(
    (key: string) => {
      set({ activeKey: key });
      setView("details");
    },
    [set, setView],
  );

  const activeItem = activeKey ? (itemsByKey.get(activeKey) ?? null) : null;
  const activeRelated = activeItem
    ? (childrenByParent.get(activeItem.name) ?? EMPTY_ITEMS)
    : EMPTY_ITEMS;

  const runnable = !problem && !loading;

  return (
    <SchemaCompareInstance value={store}>
      <div className="relative flex h-full min-h-0 flex-1 flex-col overflow-hidden">
        <div className="flex h-10 shrink-0 items-center gap-1.5 border-b px-2">
          <SchemaCompareOptionsMenu />
          <Separator orientation="vertical" className="mx-0.5 data-[orientation=vertical]:h-4" />
          <SchemaCompareSideChip
            title="Quelle"
            value={source}
            other={target}
            onChange={(next) => set({ source: next })}
          />
          <ArrowRightIcon className="size-3.5 shrink-0 text-muted-foreground" />
          <SchemaCompareSideChip
            title="Ziel"
            value={target}
            other={source}
            onChange={(next) => set({ target: next })}
          />
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={result && !stale ? "Richtung umkehren" : "Quelle und Ziel tauschen"}
            title={
              result && !stale
                ? `Quelle und Ziel tauschen und neu vergleichen. Das Skript ändert dann ${result.sourceLabel}.`
                : "Quelle und Ziel tauschen"
            }
            disabled={Boolean(loading)}
            onClick={() => {
              if (result && !stale) void reverseSchemaCompare(store);
              else set({ source: target, target: source });
            }}
          >
            <ArrowLeftRightIcon className="size-3.5" />
          </Button>
          <Button
            data-feature="schema-compare.run"
            ref={tabsFeature.ref}
            variant="ghost"
            size={tabsFeature.isNew ? "sm" : "icon-sm"}
            className={tabsFeature.isNew ? "h-7 gap-1 px-1.5" : undefined}
            aria-label="Neuer Schema-Vergleich"
            title="Neuer Schema-Vergleich in eigenem Tab"
            onClick={() =>
              void navigate({ to: "/schema-compare", search: { compareId: crypto.randomUUID() } })
            }
          >
            <PlusIcon className="size-3.5" />
            {tabsFeature.isNew && <NewBadge />}
          </Button>
          <div className="ml-auto flex min-w-0 items-center gap-1.5">
            <SchemaCompareReportActions state={state} getCurrent={store.getState} script={script} />
            {loading ? (
              <span className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
                <LoaderIcon className="size-3.5 shrink-0 animate-spin" />
                <span className="truncate">{loading}</span>
              </span>
            ) : problem && result && stale ? (
              <span className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
                <InfoIcon className="size-3.5 shrink-0" />
                <span className="truncate">{problem}</span>
              </span>
            ) : result && !stale ? (
              <ComparedAgo iso={result.comparedAt} />
            ) : null}
            {result && !stale ? (
              <Button
                size="icon-sm"
                variant="ghost"
                aria-label="Neu vergleichen"
                title="Neu vergleichen"
                disabled={Boolean(loading)}
                onClick={() => void runSchemaCompare(undefined, store)}
              >
                <RefreshCwIcon className={cn("size-3.5", loading && "animate-spin")} />
              </Button>
            ) : (
              <Button
                size="sm"
                variant={result ? "outline" : "default"}
                className="h-7 gap-1.5 px-2.5 text-xs"
                disabled={!runnable}
                disabledReason={problem ?? "Vergleich läuft bereits"}
                onClick={() => void runSchemaCompare(undefined, store)}
              >
                <GitCompareIcon className="size-3.5" />
                Vergleichen
              </Button>
            )}
          </div>
        </div>

        {!result ? (
          <div className="flex min-h-0 flex-1 items-center justify-center p-6">
            {error ? (
              <p className="max-w-xl whitespace-pre-wrap rounded-lg border border-destructive/40 bg-destructive/5 px-3 py-2 text-xs text-destructive">
                {error}
              </p>
            ) : (
              <div className="flex flex-col items-center gap-2 text-center text-xs text-muted-foreground">
                <GitCompareIcon className="size-5" />
                {problem ?? "Bereit zum Vergleichen."}
              </div>
            )}
          </div>
        ) : (
          <>
            <ResizablePanelGroup orientation="horizontal" className="min-h-0 flex-1">
              <ResizablePanel
                id="schema-compare-tree"
                defaultSize="30%"
                minSize="18%"
                className="flex min-w-0 flex-col"
              >
                <div className="flex shrink-0 flex-col gap-1.5 border-b px-2 py-1.5">
                  <div className="relative">
                    <SearchIcon className="pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-muted-foreground" />
                    <Input
                      value={query}
                      onChange={(event) => setQuery(event.target.value)}
                      placeholder="Objekt, Tabelle oder Typ suchen"
                      className="h-7 pl-7 text-xs"
                      aria-label="Unterschiede filtern"
                    />
                  </div>
                  <div className="flex items-center gap-2 px-1 text-xs">
                    <Checkbox
                      aria-label="Alle sichtbaren Unterschiede auswählen"
                      className="size-3.5"
                      disabled={actionable.length === 0}
                      checked={
                        actionableSelected === 0
                          ? false
                          : actionableSelected === actionable.length
                            ? true
                            : "indeterminate"
                      }
                      onCheckedChange={(checked) => toggle(actionable, checked === true)}
                    />
                    {MARKERS.map((status) => (
                      <button
                        key={status}
                        type="button"
                        aria-pressed={focus?.status === status && focus.type === null}
                        title={`Nur „${STATUS_LABEL[status]}“ anzeigen`}
                        disabled={counts[status] === 0}
                        className={cn(
                          "rounded px-1 py-0.5 hover:bg-accent disabled:opacity-40",
                          focus?.status === status && focus.type === null && "bg-accent",
                        )}
                        onClick={() =>
                          setFocus((current) =>
                            current?.status === status && current.type === null
                              ? null
                              : { type: null, status },
                          )
                        }
                      >
                        <StatusMarker status={status} count={counts[status]} />
                      </button>
                    ))}
                    <span className="ml-auto text-muted-foreground tabular-nums">
                      {selectedCount} ausgewählt
                    </span>
                  </div>
                  <AnimatePresence initial={false}>
                    {focus && (
                      <motion.button
                        key="presence"
                        {...presence("pop")}
                        type="button"
                        className="flex items-center gap-1 self-start rounded-md bg-accent px-1.5 py-0.5 text-xs"
                        onClick={() => setFocus(null)}
                      >
                        {focus.type ? `${OBJECT_TYPE_META[focus.type].plural} · ` : ""}
                        {STATUS_LABEL[focus.status]}
                        <XIcon className="size-3" />
                        <span className="sr-only">Filter aufheben</span>
                      </motion.button>
                    )}
                  </AnimatePresence>
                  {result.omitted ? (
                    <p
                      role="status"
                      className="flex items-start gap-1.5 rounded-md bg-amber-500/10 px-2 py-1 text-xs text-amber-700 dark:text-amber-400"
                    >
                      <TriangleAlertIcon className="mt-0.5 size-3 shrink-0" />
                      Limit erreicht: {result.omitted} weitere Unterschiede werden nicht angezeigt
                      und nicht synchronisiert.
                    </p>
                  ) : null}
                </div>
                {allIdentical && !showIdentical ? (
                  <div className="flex flex-1 flex-col items-center justify-center gap-2 p-6 text-xs text-muted-foreground">
                    Keine Unterschiede gefunden.
                    <Button
                      size="sm"
                      variant="ghost"
                      className="h-7 text-xs"
                      onClick={() => setShowIdentical(true)}
                    >
                      Identische anzeigen
                    </Button>
                  </div>
                ) : (
                  <SchemaCompareTree
                    items={items}
                    grouping={grouping}
                    identicalCount={visibleIdentical}
                    showIdentical={showIdentical || focus?.status === "identical"}
                    onShowIdenticalChange={setShowIdentical}
                    selection={selection}
                    notes={notes}
                    activeKey={activeKey}
                    expandAll={Boolean(search) || Boolean(focus)}
                    onToggle={toggle}
                    onActivate={handleActivate}
                  />
                )}
                <div className="flex shrink-0 items-center border-t px-1 py-1">
                  <Button
                    size="sm"
                    variant={view === "summary" ? "secondary" : "ghost"}
                    className="h-7 gap-1.5 px-2 text-xs"
                    aria-pressed={view === "summary"}
                    onClick={() => setView(view === "summary" ? "details" : "summary")}
                  >
                    <TableIcon className="size-3.5" />
                    Zusammenfassung
                  </Button>
                  <ToggleGroup
                    type="single"
                    size="sm"
                    variant="outline"
                    spacing={0}
                    value={grouping}
                    onValueChange={(value) => value && setGrouping(value as TreeGrouping)}
                    aria-label="Gruppieren nach"
                    className="ml-auto"
                  >
                    <ToggleGroupItem
                      value="type"
                      className="h-6 px-2 text-xs"
                      title="Nach Objekttyp gruppieren"
                    >
                      Typ
                    </ToggleGroupItem>
                    <ToggleGroupItem
                      value="status"
                      className="h-6 px-2 text-xs"
                      title="Nach Unterschied gruppieren"
                    >
                      Status
                    </ToggleGroupItem>
                  </ToggleGroup>
                  <span
                    className="px-2 text-xs text-muted-foreground tabular-nums"
                    title={`${result.items.length} Objekte verglichen`}
                  >
                    {result.items.length}
                  </span>
                </div>
              </ResizablePanel>
              <ResizableHandle />
              <ResizablePanel
                id="schema-compare-detail"
                minSize="35%"
                className="flex min-w-0 flex-col"
              >
                {view === "summary" ? (
                  <SchemaCompareSummary
                    result={result}
                    onPick={(type, status) => {
                      setFocus({ type, status });
                      setView("details");
                    }}
                  />
                ) : (
                  <SchemaCompareDetail
                    result={result}
                    item={activeItem}
                    relatedItems={activeRelated}
                  />
                )}
              </ResizablePanel>
            </ResizablePanelGroup>
            <SchemaCompareScript
              result={result}
              script={script}
              text={text}
              getText={getText}
              plan={plan}
              open={scriptOpen}
              onOpenChange={setScriptOpen}
            />
            {error && (
              <div className="absolute inset-x-0 bottom-11 z-10 flex items-start gap-2 border-t bg-background/95 px-3 py-2 text-xs">
                <span className="min-w-0 flex-1 whitespace-pre-wrap text-destructive">{error}</span>
                <Button
                  size="icon-sm"
                  variant="ghost"
                  aria-label="Fehler ausblenden"
                  onClick={() => set({ error: null })}
                >
                  <XIcon className="size-3.5" />
                </Button>
              </div>
            )}
          </>
        )}
      </div>
    </SchemaCompareInstance>
  );
}

import {
  ChevronDownIcon,
  Code2Icon,
  FilterIcon,
  PaletteIcon,
  PlayIcon,
  PlusIcon,
  RotateCcwIcon,
  SlidersHorizontalIcon,
} from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { lazy, type ReactNode, Suspense, useMemo, useRef, useState } from "react";
import { Collapse } from "@/components/motion/collapse";
import { InlineError } from "@/components/motion/inline-error";
import { PresenceButton } from "@/components/motion/presence-button";
import { NewBadge } from "@/components/new-badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { useActiveConnection } from "@/lib/connections";
import type { DetailedColumnInfo } from "@/lib/db";
import { useActiveCapabilities } from "@/lib/db-selection";
import { formatOrderBy } from "@/lib/filter-order-by";
import {
  normalizeFilterExpressionQuotes,
  type ParsedFilter,
  parseFilterExpression,
} from "@/lib/filter-parser";
import { useListAnimation } from "@/lib/hooks/use-list-animation";
import { useTableViewState } from "@/lib/hooks/use-table-view-state";
import { appear } from "@/lib/motion-presets";
import { useHasNewFeatures } from "@/lib/new-features";
import { activeRuleConditions, describeRule } from "@/lib/row-rules";
import { useSettingsStore } from "@/lib/settings";
import { compileFilterConditions } from "@/lib/sql-filter";
import type { FilterCondition as Condition } from "@/lib/table-view-state";
import { FilterGroupingPreview } from "./filter-bar/filter-grouping-preview";
import { FilterOrderByField } from "./filter-bar/filter-order-by-field";
import { type FilterBarSort, FilterSortControl } from "./filter-bar/filter-sort-control";
import { useFilterFocusHotkey } from "./filter-bar/use-filter-focus-hotkey";
import { focusOrderBy, focusWhere, useFilterOrderBy } from "./filter-bar/use-filter-order-by";
import { ActiveFilterBadge } from "./table-filter-panel/active-filter-badge";
import { FilterConditionRow } from "./table-filter-panel/filter-condition-row";
import { createId, emptyCondition } from "./table-filter-panel/filter-conditions";
import type { Combinator, FilterMode } from "./table-filter-panel/filter-types";
import { RowRuleBadge } from "./table-filter-panel/row-rule-badge";
import { RuleColorPopover } from "./table-filter-panel/rule-color-popover";

const SqlEditor = lazy(() =>
  import("@/features/table/sql-editor").then((module) => ({ default: module.SqlEditor })),
);

interface TableFilterPanelProps {
  leading?: ReactNode;
  stateKey?: string;
  columns: string[];
  columnDetails?: DetailedColumnInfo[];
  activeFilter: string;
  onApply: (where: string, isRaw: boolean) => void;
  sort?: FilterBarSort;
}

export function TableFilterPanel({
  leading,
  stateKey,
  columns,
  columnDetails,
  activeFilter,
  onApply,
  sort,
}: TableFilterPanelProps) {
  const listRef = useListAnimation<HTMLDivElement>();
  const caps = useActiveCapabilities();
  const kind = useActiveConnection()?.kind;
  const hasNewGrouping = useHasNewFeatures("table.filter.grouping") && kind === "postgres";
  const json = caps.query_language === "json";
  const redis = caps.query_language === "redis";
  const native = redis;
  const [open, setOpen] = useTableViewState(stateKey, "filterOpen", false);
  const [mode, setMode] = useTableViewState(
    stateKey,
    "filterMode",
    useSettingsStore.getState().tableFilterMode,
  );
  const [filterConditions, setFilterConditions] = useTableViewState(
    stateKey,
    "filterConditions",
    () => [emptyCondition()],
  );
  const [filterCombinator, setFilterCombinator] = useTableViewState(
    stateKey,
    "filterCombinator",
    "AND",
  );
  const [rules, setRules] = useTableViewState(stateKey, "rowRules", []);
  const [ruleMode, setRuleMode] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  useFilterFocusHotkey(
    rootRef,
    () => {
      setRuleMode(false);
      setOpen(true);
    },
    open ? () => setOpen(false) : undefined,
  );
  const [ruleColor, setRuleColor] = useState("#3b82f6");
  const [ruleConditions, setRuleConditions] = useState(() => [emptyCondition()]);
  const [ruleCombinator, setRuleCombinator] = useState<Combinator>("AND");
  const conditions = ruleMode ? ruleConditions : filterConditions;
  const setConditions = ruleMode ? setRuleConditions : setFilterConditions;
  const combinator = ruleMode ? ruleCombinator : filterCombinator;
  const setCombinator = ruleMode ? setRuleCombinator : setFilterCombinator;
  const [sql, setSql] = useTableViewState(stateKey, "filterSql", "");
  const [parseError, setParseError] = useState("");
  const order = useFilterOrderBy(sort, columns);
  const [badgeDraft, setBadgeDraft] = useState<string | null>(null);

  const compiledSimple = useMemo(
    () => compileFilterConditions(conditions, combinator, kind, columnDetails),
    [conditions, combinator, kind, columnDetails],
  );

  const draft = native || mode === "sql" ? sql.trim() : compiledSimple;
  const hasActiveFilter = activeFilter.trim() !== "";
  const isDirty = draft !== activeFilter.trim();

  const updateCondition = (id: string, patch: Partial<Condition>) => {
    setConditions((current) =>
      current.map((condition) => (condition.id === id ? { ...condition, ...patch } : condition)),
    );
  };

  const addCondition = () => {
    setConditions((current) => [...current, emptyCondition(columns[0] ?? "")]);
  };

  const removeCondition = (id: string) => {
    setConditions((current) => {
      const next = current.filter((condition) => condition.id !== id);
      return next.length > 0 ? next : [emptyCondition()];
    });
  };

  const importFilter = (parsed: ParsedFilter) => {
    setFilterConditions(parsed.conditions.map((condition) => ({ ...condition, id: createId() })));
    setFilterCombinator(parsed.combinator);
    setParseError("");
  };

  const switchMode = (next: FilterMode) => {
    if (next === mode) return;
    setParseError("");
    const taken = next === "simple" && !json ? order.take(sql.trim()) : { where: sql };
    if (next === "simple" && !json && taken.where !== compiledSimple) {
      if (taken.where) {
        try {
          importFilter(parseFilterExpression(taken.where, columns, kind));
        } catch (cause) {
          setParseError(
            cause instanceof Error ? cause.message : "Filter konnte nicht gelesen werden.",
          );
          return;
        }
      } else {
        setFilterConditions([emptyCondition()]);
        setFilterCombinator("AND");
      }
    }
    if (next === "sql" && (!json || !sql.trim())) {
      setSql(compiledSimple);
    }
    if (taken.sorting) order.setText(formatOrderBy(taken.sorting));
    setMode(next);
  };

  const addRule = () => {
    const active = activeRuleConditions(ruleConditions);
    if (!active.length) return;
    setRules((current) => [
      ...current,
      { id: createId(), color: ruleColor, combinator: ruleCombinator, conditions: active },
    ]);
    setRuleConditions([emptyCondition()]);
    setRuleCombinator("AND");
  };

  const apply = () => {
    if (ruleMode) {
      addRule();
      return;
    }
    const sqlMode = !native && !json && mode === "sql";
    const normalized = sqlMode ? normalizeFilterExpressionQuotes(draft) : draft;
    const next = order.submit(sqlMode ? normalized : null, "where") ?? normalized;
    if (next !== draft) setSql(next);
    onApply(next, native || mode === "sql");
    setOpen(true);
  };

  const submitOrder = () => {
    if (ruleMode || native || json || mode !== "sql" || !isDirty) {
      order.submit(null, "order");
      return;
    }
    const next = order.submit(normalizeFilterExpressionQuotes(draft), "order");
    if (next === null) return;
    if (next !== draft) setSql(next);
    onApply(next, true);
  };

  const reset = () => {
    setBadgeDraft(null);
    setFilterConditions([emptyCondition()]);
    setFilterCombinator("AND");
    setSql("");
    setParseError("");
    onApply("", false);
  };

  return (
    <div ref={rootRef} className="flex min-h-0 max-h-full flex-col border-b bg-muted/30">
      <div className="flex h-9 shrink-0 items-center gap-2 px-3">
        {leading}
        <button
          type="button"
          onClick={() => setOpen((value) => !value)}
          className="flex items-center gap-1.5 text-sm font-medium text-foreground"
        >
          <FilterIcon className="size-4 text-muted-foreground" />
          Filter
          {!open && hasNewGrouping ? (
            <span aria-hidden="true">
              <NewBadge />
            </span>
          ) : null}
          <motion.span
            animate={{ rotate: open ? 180 : 0 }}
            transition={{ type: "spring", stiffness: 400, damping: 30 }}
            className="inline-flex"
          >
            <ChevronDownIcon className="size-4 text-muted-foreground" />
          </motion.span>
        </button>

        {hasActiveFilter ? (
          <ActiveFilterBadge
            activeFilter={activeFilter}
            badgeDraft={badgeDraft}
            setBadgeDraft={setBadgeDraft}
            native={native}
            json={json}
            reset={reset}
            setSql={setSql}
            setMode={setMode}
            setParseError={setParseError}
            onApply={onApply}
          />
        ) : (
          <span className="hidden text-xs text-muted-foreground sm:inline">Keine Filter aktiv</span>
        )}

        {rules.map((rule) => (
          <RowRuleBadge
            key={rule.id}
            color={rule.color}
            label={describeRule(rule.conditions, rule.combinator)}
            onRemove={() => setRules((current) => current.filter((item) => item.id !== rule.id))}
          />
        ))}

        {order.enabled ? (
          <FilterOrderByField
            order={order}
            invalid={order.error !== ""}
            onSubmit={submitOrder}
            onBackTab={() => focusWhere(rootRef.current)}
            className="max-w-80 flex-1"
          />
        ) : (
          <FilterSortControl sort={sort} columns={columns} />
        )}

        {!native && (
          <RuleColorPopover
            color={ruleColor}
            setColor={setRuleColor}
            ruleMode={ruleMode}
            setRuleMode={(value) => {
              setRuleMode(value);
              if (value) setOpen(true);
            }}
          />
        )}
      </div>

      <InlineError className="px-3 pb-1.5 text-xs text-destructive">{order.error}</InlineError>

      <Collapse open={open} durationMs={260}>
        <div className="min-h-0 max-h-[min(22rem,calc(55vh-7rem))] space-y-3 overflow-y-auto px-3 pb-3">
          <AnimatePresence initial={false}>
            {!native && !ruleMode && (
              <motion.div
                key="presence"
                {...appear("rise")}
                className="flex flex-wrap items-center justify-between gap-1"
              >
                <Tabs value={mode} onValueChange={(value) => switchMode(value as FilterMode)}>
                  <TabsList>
                    <TabsTrigger value="simple">
                      <SlidersHorizontalIcon />
                      Einfach
                    </TabsTrigger>
                    <TabsTrigger value="sql">
                      <Code2Icon />
                      {json ? "JSON" : caps.query_label}
                      {mode === "simple" && hasNewGrouping ? (
                        <span aria-hidden="true">
                          <NewBadge />
                        </span>
                      ) : null}
                    </TabsTrigger>
                  </TabsList>
                </Tabs>
                {!json && mode === "sql" && open ? (
                  <FilterGroupingPreview sql={sql} columns={columns} stateKey={stateKey} />
                ) : null}
              </motion.div>
            )}
          </AnimatePresence>

          <InlineError className="text-xs text-destructive">{parseError}</InlineError>

          {redis ? (
            <Input
              data-filter-focus
              aria-label="Redis-Key-Pattern"
              value={sql}
              onChange={(event) => setSql(event.target.value)}
              placeholder={caps.filter_hint}
              onKeyDown={(event) => {
                if (event.key === "Enter") apply();
              }}
              className="font-mono text-xs"
            />
          ) : json && mode === "sql" && !ruleMode ? (
            <Textarea
              data-filter-focus
              aria-label="MongoDB-Filter"
              value={sql}
              onChange={(event) => setSql(event.target.value)}
              placeholder={caps.filter_hint}
              className="h-36 font-mono text-xs"
            />
          ) : mode === "simple" || ruleMode ? (
            <div ref={listRef} className="space-y-2" data-filter-focus>
              {conditions.map((condition, index) => (
                <FilterConditionRow
                  key={condition.id}
                  condition={condition}
                  index={index}
                  kind={kind}
                  combinator={combinator}
                  setCombinator={setCombinator}
                  columns={columns}
                  columnDetails={columnDetails}
                  updateCondition={updateCondition}
                  removeCondition={removeCondition}
                  apply={apply}
                />
              ))}

              <Button type="button" variant="outline" size="sm" onClick={addCondition}>
                <PlusIcon />
                Bedingung hinzufügen
              </Button>

              <p className="break-all font-mono text-xs text-muted-foreground">
                {compiledSimple === ""
                  ? ""
                  : ruleMode
                    ? `Markiert: ${describeRule(conditions, combinator)}`
                    : `${json ? "JSON" : "WHERE"} ${compiledSimple}`}
              </p>
            </div>
          ) : (
            <div className="space-y-1.5" data-filter-focus data-filter-sql>
              <Suspense
                fallback={
                  <div className="h-36" role="status">
                    Editor wird geladen…
                  </div>
                }
              >
                <SqlEditor
                  value={sql}
                  onChange={(value) => {
                    setSql(value);
                    setParseError("");
                  }}
                  onSubmit={apply}
                  onTab={
                    order.enabled ? (shift) => !shift && focusOrderBy(rootRef.current) : undefined
                  }
                  columns={columns}
                  placeholder={caps.filter_hint}
                  className="h-36"
                />
              </Suspense>
            </div>
          )}
        </div>
        <div className="flex shrink-0 flex-col-reverse gap-2 border-t bg-muted/30 px-3 py-2 sm:flex-row sm:items-center sm:justify-end">
          <AnimatePresence initial={false}>
            {!ruleMode && (
              <PresenceButton
                key="presence"
                exit={false}
                type="button"
                variant="ghost"
                size="sm"
                onClick={reset}
                disabled={!hasActiveFilter && draft === ""}
                className="w-full sm:w-auto"
              >
                <RotateCcwIcon />
                Zurücksetzen
              </PresenceButton>
            )}
          </AnimatePresence>
          {ruleMode ? (
            <Button
              type="button"
              size="sm"
              onClick={addRule}
              disabled={activeRuleConditions(ruleConditions).length === 0}
              className="w-full sm:w-auto"
            >
              <PaletteIcon style={{ color: ruleColor }} />
              Regel hinzufügen
            </Button>
          ) : (
            <Button
              type="button"
              size="sm"
              onClick={apply}
              disabled={!isDirty}
              className="w-full sm:w-auto"
            >
              <PlayIcon />
              Filter anwenden
            </Button>
          )}
        </div>
      </Collapse>
    </div>
  );
}

import { defaultRangeExtractor, type Range } from "@tanstack/react-virtual";
import { AnimatePresence, motion } from "motion/react";
import {
  type CSSProperties,
  memo,
  useCallback,
  useContext,
  useDeferredValue,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { gridColumnTemplate } from "@/lib/column-window";
import type { DatabaseKind, QueryResult } from "@/lib/db";
import { createGridWindowRange } from "@/lib/grid-window-range";
import { useColumnWindow } from "@/lib/hooks/use-column-window";
import { useRowMarkers } from "@/lib/hooks/use-row-markers";
import { useScrollingFlag } from "@/lib/hooks/use-scrolling-flag";
import { useSpiderVisit } from "@/lib/hooks/use-spider-visit";
import { useGridVirtualizer } from "@/lib/hooks/use-transition-virtualizer";
import { applyMasks } from "@/lib/masking";
import { useActiveMasks } from "@/lib/masking-display";
import { MasterSelectionContext, useMasterDetail } from "@/lib/master-detail";
import { appear } from "@/lib/motion-presets";
import { IS_CHROMIUM } from "@/lib/platform";
import { useQueryQolSettings } from "@/lib/query-qol-settings";
import { useQueryWorkspace } from "@/lib/query-workspace";
import { resultColumnWidths } from "@/lib/result-column-sizing";
import {
  activeFilterCount,
  applyResultView,
  type ResultFilterOperator,
  type ResultFilters,
  type ResultSort,
} from "@/lib/result-grid";
import { useSettingsStore } from "@/lib/settings";
import { measureVirtualItem } from "@/lib/virtual-item-measurement";

import { QueryResultRow } from "./query-result-row";
import { ResultEmpty } from "./query-result-table/result-empty";
import { ResultError } from "./query-result-table/result-error";
import { ResultFilterCell } from "./query-result-table/result-filter-cell";
import { ResultLoading } from "./query-result-table/result-loading";
import { ResultSortHeader } from "./query-result-table/result-sort-header";
import { ResultToolbar } from "./query-result-table/result-toolbar";
import {
  useResultViewPersistence,
  useSavedResultView,
} from "./query-result-table/use-result-view-state";

const PINNED_COLUMNS = [0];

interface QueryResultTableProps {
  stateKey?: string;
  result: QueryResult | null;
  isLoading: boolean;
  error: string | null;
  kind?: DatabaseKind;
  masked?: boolean;
  timestampMenu?: boolean;
  onInspect?: (column: string, value: unknown, row: number) => void;
}

export const QueryResultTable = memo(function QueryResultTable({
  stateKey,
  result: rawResult,
  isLoading,
  error,
  kind,
  masked = false,
  timestampMenu = true,
  onInspect,
}: QueryResultTableProps) {
  const { active: resultMasks } = useActiveMasks(rawResult?.columns ?? []);
  const result = useMemo(
    () =>
      rawResult && !masked && resultMasks.length
        ? { ...rawResult, rows: applyMasks(rawResult.columns, rawResult.rows, resultMasks) }
        : rawResult,
    [rawResult, masked, resultMasks],
  );
  const workspace = useQueryWorkspace();
  const selectionKey = useContext(MasterSelectionContext);
  const masterCell = useMasterDetail((state) =>
    selectionKey ? state.selections[selectionKey] : undefined,
  );
  useEffect(() => {
    if (!selectionKey) return;
    const saved = useMasterDetail.getState().selections[selectionKey];
    if (
      saved &&
      (isLoading ||
        error ||
        !result?.rows[saved.rowIndex] ||
        !Object.is(result.rows[saved.rowIndex][saved.column], saved.value))
    ) {
      useMasterDetail.getState().selectCell(selectionKey, null);
    }
  }, [selectionKey, result, isLoading, error]);
  const translatedOperators = useSettingsStore((state) => state.translateFilterOperators);
  const uiScale = useSettingsStore((state) => state.uiScale);
  const uiDensity = useSettingsStore((state) => state.uiDensity);
  const rowHeight =
    (Math.max(
      Math.max(workspace.resultRowHeight, workspace.resultFontSize + 12) +
        (uiDensity === "compact" ? -8 : uiDensity === "spacious" ? 8 : 0),
      workspace.resultFontSize + 8,
    ) *
      uiScale) /
    100;
  const [rowMeasurement, setRowMeasurement] = useState({ input: rowHeight, size: rowHeight });
  const estimatedRowHeight = rowMeasurement.input === rowHeight ? rowMeasurement.size : rowHeight;
  const saved = useSavedResultView(stateKey, rawResult);
  const [sorts, setSorts] = useState<ResultSort[]>(() => saved?.sorts ?? []);
  const [filters, setFilters] = useState<ResultFilters>(() => saved?.filters ?? {});
  const [filterRowOpen, setFilterRowOpen] = useState(() => saved?.filterRowOpen ?? false);
  const [autoColumnWidths, setAutoColumnWidths] = useState<Record<string, number>>(
    () => saved?.autoColumnWidths ?? {},
  );
  const scrollRef = useRef<HTMLDivElement>(null);
  useResultViewPersistence(
    stateKey,
    scrollRef,
    { result: rawResult, sorts, filters, filterRowOpen, autoColumnWidths },
    saved,
  );
  const [lastView, setLastView] = useState({ result, isLoading, error });
  const viewChanged =
    result !== lastView.result || isLoading !== lastView.isLoading || error !== lastView.error;
  const focusedFilter =
    viewChanged && filterRowOpen
      ? (scrollRef.current?.querySelector<HTMLInputElement>("thead input:focus") ?? null)
      : null;
  const deferViewChange = focusedFilter !== null;
  if (viewChanged && !deferViewChange) {
    setLastView({ result, isLoading, error });
    if (result !== lastView.result) {
      setSorts([]);
      setFilters({});
      setFilterRowOpen(false);
      setAutoColumnWidths({});
    }
  }
  useLayoutEffect(() => {
    if (!deferViewChange) return;
    focusedFilter.blur();
    setLastView({ result, isLoading, error });
    if (result !== lastView.result) {
      setSorts([]);
      setFilters({});
      setFilterRowOpen(false);
      setAutoColumnWidths({});
    }
  }, [deferViewChange, focusedFilter, result, isLoading, error, lastView.result]);
  const displayedResult = deferViewChange ? lastView.result : result;
  const displayedLoading = deferViewChange ? lastView.isLoading : isLoading;
  const displayedError = deferViewChange ? lastView.error : error;

  const columns = useMemo(() => displayedResult?.columns ?? [], [displayedResult]);
  const rows = useMemo(() => displayedResult?.rows ?? [], [displayedResult]);
  const { markedRows, toggleRowMarker } = useRowMarkers(rows);
  useSpiderVisit(scrollRef, columns, rows);
  useScrollingFlag(scrollRef);
  const deferredFilters = useDeferredValue(filters);
  const visibleRows = useMemo(
    () => applyResultView(rows, columns, sorts, deferredFilters),
    [rows, columns, sorts, deferredFilters],
  );
  const originalIndices = useMemo(
    () => (visibleRows === rows ? null : new Map(rows.map((row, index) => [row, index]))),
    [rows, visibleRows],
  );
  const columnWidths = useMemo(
    () => [48, ...columns.map((column) => autoColumnWidths[column] ?? workspace.resultColumnWidth)],
    [columns, workspace.resultColumnWidth, autoColumnWidths],
  );
  const tableWidth = useMemo(
    () => columnWidths.reduce((sum, width) => sum + width, 0),
    [columnWidths],
  );
  const rowDirection = useRef<"forward" | "backward" | null>(null);
  const rowWindowRanges = useMemo(() => {
    const behind = Math.ceil(64 / estimatedRowHeight);
    const ahead = Math.ceil(128 / estimatedRowHeight);
    return {
      forward: createGridWindowRange(behind, ahead, 4),
      backward: createGridWindowRange(ahead, behind, 4),
    };
  }, [estimatedRowHeight]);
  const rowRangeExtractor = useCallback(
    (range: Range) =>
      IS_CHROMIUM
        ? rowWindowRanges[rowDirection.current === "backward" ? "backward" : "forward"](range)
        : defaultRangeExtractor(range),
    [rowWindowRanges],
  );
  const rowVirtualizer = useGridVirtualizer({
    count: visibleRows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => estimatedRowHeight,
    overscan: IS_CHROMIUM ? 0 : Math.min(16, Math.ceil(256 / estimatedRowHeight)),
    rangeExtractor: rowRangeExtractor,
    measureElement: (element, entry, instance) => {
      const size = measureVirtualItem(element, entry, instance);
      if (entry)
        setRowMeasurement((previous) =>
          previous.input === rowHeight && previous.size === size
            ? previous
            : { input: rowHeight, size },
        );
      return size;
    },
    useAnimationFrameWithResizeObserver: true,
    useFlushSync: false,
    onChange: (instance) => {
      rowDirection.current = instance.scrollDirection;
    },
  });
  useEffect(() => {
    if (estimatedRowHeight > 0) rowVirtualizer.measure();
  }, [rowVirtualizer, estimatedRowHeight]);
  const virtualRows = rowVirtualizer.getVirtualItems();
  const paddingTop = virtualRows[0]?.start ?? 0;
  const paddingBottom = rowVirtualizer.getTotalSize() - (virtualRows.at(-1)?.end ?? 0);

  const columnWindow = useColumnWindow(scrollRef, columnWidths, PINNED_COLUMNS, 128);
  const grid = columnWindow.enabled;
  const gridColumns = useMemo(() => gridColumnTemplate(columnWidths), [columnWidths]);
  const dataColumnWindow = useMemo(
    () => columnWindow.items.filter((item) => item.index !== 0),
    [columnWindow.items],
  );

  const columnScale = Math.max(1, (rowVirtualizer.scrollRect?.width ?? 0) / tableWidth);
  const filterCount = activeFilterCount(filters);
  const viewActive = filterCount > 0 || sorts.length > 0;

  const setFilter = (column: string, patch: Partial<ResultFilters[string]>) => {
    setFilters((prev) => {
      const current = prev[column] ?? {
        operator: "contains" as ResultFilterOperator,
        value: "",
      };
      return { ...prev, [column]: { ...current, ...patch } };
    });
  };

  const resetView = () => {
    setSorts([]);
    setFilters({});
  };

  const timestamps = useQueryQolSettings((s) => s.timestamps);
  const numbers = useQueryQolSettings((s) => s.numbers);
  const autoSizeColumns = (content = false) => {
    const canvas = document.createElement("canvas");
    const context = canvas.getContext("2d");
    if (!context) return;
    context.font = `${(workspace.resultFontSize * uiScale) / 100}px ${getComputedStyle(scrollRef.current?.querySelector("td[data-col]") ?? document.body).fontFamily}`;
    const nextWidths = resultColumnWidths(
      columns,
      visibleRows,
      (text) => context.measureText(text).width,
      content,
      timestamps,
      numbers,
    );
    setAutoColumnWidths(nextWidths);
  };

  if (displayedLoading) return <ResultLoading />;

  if (displayedError) return <ResultError error={displayedError} kind={kind} />;

  if (!displayedResult || displayedResult.columns.length === 0)
    return <ResultEmpty result={displayedResult} />;

  return (
    <div className="flex h-full flex-col">
      <ResultToolbar
        timestampMenu={timestampMenu}
        visibleCount={visibleRows.length}
        totalCount={rows.length}
        filterCount={filterCount}
        filterRowOpen={filterRowOpen}
        viewActive={viewActive}
        onAutoSize={() => autoSizeColumns(false)}
        onContentSize={() => autoSizeColumns(true)}
        onToggleFilterRow={() => setFilterRowOpen((open) => !open)}
        onReset={resetView}
      />
      <div
        ref={scrollRef}
        style={{ contain: "strict" }}
        className="relative min-h-0 flex-1 overflow-auto overscroll-none"
      >
        <table
          data-grid-layout={grid || undefined}
          role={grid ? "table" : undefined}
          aria-colcount={grid ? columnWidths.length : undefined}
          className="w-full border-separate border-spacing-0 text-sm"
          style={
            grid
              ? ({ width: tableWidth, "--grid-columns": gridColumns } as CSSProperties)
              : Object.keys(autoColumnWidths).length > 0
                ? {
                    tableLayout: "fixed",
                    width: tableWidth,
                  }
                : undefined
          }
        >
          <colgroup>
            {columnWidths.map((width, index) => (
              <col key={index} style={{ width }} />
            ))}
          </colgroup>
          <thead className="sticky top-0 z-20 bg-muted" role={grid ? "rowgroup" : undefined}>
            <tr role={grid ? "row" : undefined}>
              <th
                role={grid ? "columnheader" : undefined}
                aria-colindex={grid ? 1 : undefined}
                style={grid ? { gridColumn: 1 } : undefined}
                className="sticky left-0 z-20 min-w-12 border-b border-r bg-muted px-3 py-1.5 text-right text-xs font-medium text-muted-foreground"
              >
                #
              </th>
              {dataColumnWindow.map((item) => {
                return (
                  <ResultSortHeader
                    key={`col-${item.index}`}
                    gridColumn={grid ? item.index + 1 : undefined}
                    col={columns[item.index - 1]}
                    sorts={sorts}
                    setSorts={setSorts}
                  />
                );
              })}
            </tr>
            {filterRowOpen && (
              <tr role={grid ? "row" : undefined}>
                <th
                  role={grid ? "columnheader" : undefined}
                  aria-colindex={grid ? 1 : undefined}
                  style={grid ? { gridColumn: 1 } : undefined}
                  className="sticky left-0 z-20 border-b border-r bg-muted px-1 py-1"
                />
                {dataColumnWindow.map((item) => {
                  return (
                    <ResultFilterCell
                      key={`col-${item.index}`}
                      gridColumn={grid ? item.index + 1 : undefined}
                      col={columns[item.index - 1]}
                      filters={filters}
                      translatedOperators={translatedOperators}
                      setFilter={setFilter}
                    />
                  );
                })}
              </tr>
            )}
          </thead>
          <tbody role={grid ? "rowgroup" : undefined}>
            {paddingTop > 0 && (
              <tr aria-hidden style={{ height: paddingTop }}>
                <td colSpan={columns.length + 1} className="p-0" />
              </tr>
            )}
            {virtualRows.map((virtualRow) => {
              const rowIdx = virtualRow.index;
              const row = visibleRows[rowIdx];
              const isMarked = markedRows.has(row);
              const originalIndex = originalIndices?.get(row) ?? rowIdx;
              return (
                <QueryResultRow
                  key={rowIdx}
                  row={row}
                  rowIdx={rowIdx}
                  originalIndex={originalIndex}
                  isMarked={isMarked}
                  toggleRowMarker={toggleRowMarker}
                  selectionKey={selectionKey}
                  activeColumn={
                    masterCell?.rowIndex === originalIndex ? masterCell.column : undefined
                  }
                  rowHeight={rowHeight}
                  stripedRows={workspace.stripedRows}
                  fontSize={(workspace.resultFontSize * uiScale) / 100}
                  columnScale={columnScale}
                  columnWindow={dataColumnWindow}
                  gridLayout={grid}
                  columns={columns}
                  timestamps={timestamps}
                  numbers={numbers}
                  onInspect={onInspect}
                  measureElement={
                    virtualRow.index === virtualRows[0]?.index
                      ? rowVirtualizer.measureElement
                      : undefined
                  }
                />
              );
            })}
            {paddingBottom > 0 && (
              <tr aria-hidden style={{ height: paddingBottom }}>
                <td colSpan={columns.length + 1} className="p-0" />
              </tr>
            )}
          </tbody>
        </table>
        <AnimatePresence initial={false}>
          {visibleRows.length === 0 && rows.length > 0 && (
            <motion.p
              key="presence"
              {...appear("rise")}
              className="px-3 py-4 text-center text-xs text-muted-foreground"
            >
              Keine der {rows.length} geladenen Zeilen entspricht den Filtern.
            </motion.p>
          )}
        </AnimatePresence>
      </div>
    </div>
  );
});

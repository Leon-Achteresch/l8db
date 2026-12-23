import type { SortingState } from "@tanstack/react-table";
import {
  ArrowDownIcon,
  ArrowUpIcon,
  ChevronFirstIcon,
  ChevronLastIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  RefreshCwIcon,
} from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { memo } from "react";
import { NewBadge } from "@/components/new-badge";
import { Kbd } from "@/components/ui/kbd";
import { DataTableAutoRefresh } from "@/features/table/data-table-auto-refresh";
import type { autoRefreshPauseReason } from "@/lib/auto-refresh";
import { describeSelectionStats, type summarizeCells } from "@/lib/grid-selection";
import { useNewFeatureVisibility } from "@/lib/hooks/use-new-feature-visibility";
import { formatHotkeyDisplay, useResolvedHotkey } from "@/lib/hotkeys";
import { presence } from "@/lib/motion-presets";
import { cn } from "@/lib/utils";

type Props = {
  infinite: boolean;
  rowCount: number;
  page: number;
  rowOffset: number;
  pageSize: number;
  totalCount: number | undefined;
  countLabel: string | undefined;
  onExactCount: (() => void) | undefined;
  hasNextPage: boolean;
  selectionStats: ReturnType<typeof summarizeCells> | null;
  isFetching: boolean;
  activeSort: SortingState[number] | undefined;
  canEdit: boolean;
  onRefresh: (() => void | Promise<void>) | undefined;
  autoRefreshMs: number;
  autoRefreshPause: ReturnType<typeof autoRefreshPauseReason>;
  onAutoRefreshChange: (ms: number) => void;
  onPageChange: ((page: number) => void) | undefined;
};

export const DataTableFooter = memo(function DataTableFooter({
  infinite,
  rowCount,
  page,
  rowOffset,
  pageSize,
  totalCount,
  countLabel,
  onExactCount,
  hasNextPage,
  selectionStats,
  isFetching,
  activeSort,
  canEdit,
  onRefresh,
  autoRefreshMs,
  autoRefreshPause,
  onAutoRefreshChange,
  onPageChange,
}: Props) {
  const firstPageHotkey = useResolvedHotkey("grid.firstPage");
  const lastPageHotkey = useResolvedHotkey("grid.lastPage");
  const nextPageHotkey = useResolvedHotkey("grid.nextPage");
  const prevPageHotkey = useResolvedHotkey("grid.prevPage");
  const paginationFeature = useNewFeatureVisibility<HTMLDivElement>("table.pagination.keyboard");
  const infiniteFeature = useNewFeatureVisibility<HTMLSpanElement>("table.infinite-scroll");
  const totalPages = totalCount != null ? Math.ceil(totalCount / pageSize) : undefined;
  const openEnded = totalPages == null && countLabel !== undefined;
  const first = infinite ? page * pageSize : rowOffset;
  const rangeStart = first + 1;
  const rangeEnd = first + rowCount;
  const total = totalCount ?? countLabel;
  return (
    <div className="grid shrink-0 grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-3 border-t border-border bg-muted/40 px-3 py-1.5 text-[11px] text-muted-foreground tabular-nums select-none">
      <span ref={infinite ? infiniteFeature.ref : undefined} className="whitespace-nowrap">
        {infinite && infiniteFeature.isNew && <NewBadge />}
        {total != null
          ? `${rangeStart}–${rangeEnd} von ${total}`
          : `${rowCount} ${rowCount === 1 ? "Zeile" : "Zeilen"}`}
        <AnimatePresence initial={false}>
          {onExactCount && (
            <motion.button
              key="presence"
              {...presence("pop")}
              type="button"
              onClick={onExactCount}
              className="ml-2 cursor-pointer underline-offset-2 hover:text-foreground hover:underline"
            >
              genau zählen
            </motion.button>
          )}
        </AnimatePresence>
      </span>
      <div className="min-w-0 truncate text-center">
        {selectionStats ? (
          <span className="truncate font-mono">{describeSelectionStats(selectionStats)}</span>
        ) : isFetching ? (
          <span>Lade…</span>
        ) : activeSort ? (
          <span className="inline-flex max-w-full items-center gap-1 align-middle">
            {activeSort.desc ? (
              <ArrowDownIcon aria-label="Absteigend sortiert nach" className="size-3 shrink-0" />
            ) : (
              <ArrowUpIcon aria-label="Aufsteigend sortiert nach" className="size-3 shrink-0" />
            )}
            <span className="truncate font-mono font-medium text-foreground">{activeSort.id}</span>
          </span>
        ) : (
          <span className="inline-flex items-center gap-1.5 align-middle">
            <Kbd className="h-4 min-w-4 text-[10px]">↑↓←→</Kbd>
            Navigieren
            {canEdit ? (
              <>
                <Kbd className="ml-2 h-4 min-w-4 text-[10px]">↵</Kbd>
                Bearbeiten
              </>
            ) : (
              <>
                <Kbd className="ml-2 h-4 min-w-4 text-[10px]">Doppelklick</Kbd>
                Kopieren
              </>
            )}
          </span>
        )}
      </div>
      <div className="flex min-h-6 items-center justify-end gap-1.5">
        {onRefresh && (
          <button
            type="button"
            onClick={() => void onRefresh()}
            title="Tabelle aktualisieren"
            aria-label="Tabelle aktualisieren"
            disabled={isFetching}
            className="inline-flex items-center justify-center size-6 rounded hover:bg-accent disabled:opacity-30 disabled:pointer-events-none cursor-pointer"
          >
            <RefreshCwIcon className={cn("size-3.5", isFetching && "animate-spin")} />
          </button>
        )}
        {onRefresh && (
          <DataTableAutoRefresh
            intervalMs={autoRefreshMs}
            pauseReason={autoRefreshPause}
            onIntervalChange={onAutoRefreshChange}
          />
        )}
        {onPageChange && (openEnded || (totalPages != null && totalPages > 1)) && (
          <div ref={paginationFeature.ref} className="ml-2 flex items-center gap-1">
            {paginationFeature.isNew && <NewBadge />}
            <span className="mr-1 whitespace-nowrap">
              Seite {page + 1}
              {totalPages != null && ` / ${totalPages}`}
            </span>
            <button
              type="button"
              aria-label="Erste Seite"
              title={`Erste Seite (${formatHotkeyDisplay(firstPageHotkey)})`}
              data-hotkey="grid.firstPage"
              disabled={page === 0}
              onClick={() => onPageChange(0)}
              className="inline-flex items-center justify-center size-6 rounded hover:bg-accent disabled:opacity-30 disabled:pointer-events-none cursor-pointer"
            >
              <ChevronFirstIcon className="size-3.5" />
            </button>
            <button
              type="button"
              aria-label="Vorherige Seite"
              title={`Vorherige Seite (${formatHotkeyDisplay(prevPageHotkey)})`}
              data-hotkey="grid.prevPage"
              disabled={page === 0}
              onClick={() => onPageChange(page - 1)}
              className="inline-flex items-center justify-center size-6 rounded hover:bg-accent disabled:opacity-30 disabled:pointer-events-none cursor-pointer"
            >
              <ChevronLeftIcon className="size-3.5" />
            </button>
            <button
              type="button"
              aria-label="Nächste Seite"
              title={`Nächste Seite (${formatHotkeyDisplay(nextPageHotkey)})`}
              data-hotkey="grid.nextPage"
              disabled={!hasNextPage}
              onClick={() => onPageChange(page + 1)}
              className="inline-flex items-center justify-center size-6 rounded hover:bg-accent disabled:opacity-30 disabled:pointer-events-none cursor-pointer"
            >
              <ChevronRightIcon className="size-3.5" />
            </button>
            <button
              type="button"
              aria-label="Letzte Seite"
              title={`Letzte Seite (${formatHotkeyDisplay(lastPageHotkey)})`}
              data-hotkey="grid.lastPage"
              disabled={totalPages == null || page >= totalPages - 1}
              onClick={() => totalPages != null && onPageChange(totalPages - 1)}
              className="inline-flex items-center justify-center size-6 rounded hover:bg-accent disabled:opacity-30 disabled:pointer-events-none cursor-pointer"
            >
              <ChevronLastIcon className="size-3.5" />
            </button>
          </div>
        )}
      </div>
    </div>
  );
});

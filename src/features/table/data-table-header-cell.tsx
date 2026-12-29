import { useDraggable } from "@dnd-kit/react";
import { flexRender, type Header, type OnChangeFn, type SortingState } from "@tanstack/react-table";
import { FilterIcon, GripVerticalIcon, PlayIcon, RotateCcwIcon } from "lucide-react";
import { memo, type RefObject, useCallback, useRef } from "react";
import { CopyAsMenu } from "@/components/copy-as-menu";
import { Button } from "@/components/ui/button";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuLabel,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import { Popover, PopoverAnchor, PopoverContent } from "@/components/ui/popover";
import { FilterOperatorSelect } from "@/features/filters/filter-operator-select";
import { FilterValueInput } from "@/features/filters/filter-value-input";
import { ColumnAutosizeItem } from "@/features/table/data-table/column-autosize-item";
import type { getColumnTypeInfo } from "@/features/table/data-table/column-type-info";
import { headerDragPlugins } from "@/features/table/data-table/constants";
import { useSettingsStore } from "@/lib/settings";
import { operatorNeedsValue } from "@/lib/sql-filter";
import { isQuietTableStyle } from "@/lib/table-style";
import { cn } from "@/lib/utils";

type ActiveColumnFilter = {
  operator: string;
  value: string;
  compiled: string;
  apply: () => void;
};

type DataTableHeaderCellProps = {
  gridColumn?: number;
  header: Header<Record<string, unknown>, unknown>;
  size: number;
  resizing: boolean;
  active: boolean;
  pinnedOffset: number | null;
  typeInfo: ReturnType<typeof getColumnTypeInfo> | undefined;
  isFetching: boolean;
  sorting: SortingState;
  onSortingChange: OnChangeFn<SortingState>;
  filter: ActiveColumnFilter | null;
  onFilterOpenChange: (columnId: string, open: boolean) => void;
  onFilterOperatorChange: (value: string) => void;
  onFilterValueChange: (value: string) => void;
  filterOperators?: { key: string; label: string }[];
  filterPrefix?: string;
  onApplyFilter?: (where: string, isRaw: boolean) => void;
  onHideColumn: (columnId: string) => void;
  canHide: boolean;
  isPinned: boolean;
  onTogglePin: (columnId: string) => void;
  onCopyColumn: (columnId: string) => void;
  onAutosize: (columnId: string) => void;
};

export const DataTableHeaderCell = memo(function DataTableHeaderCell({
  gridColumn,
  header,
  size,
  resizing,
  active,
  pinnedOffset,
  typeInfo,
  isFetching,
  sorting,
  onSortingChange,
  filter,
  onFilterOpenChange,
  onFilterOperatorChange,
  onFilterValueChange,
  filterOperators,
  filterPrefix = "WHERE",
  onApplyFilter,
  onHideColumn,
  canHide,
  isPinned,
  onTogglePin,
  onCopyColumn,
  onAutosize,
}: DataTableHeaderCellProps) {
  const { ref } = useDraggable({ id: header.id, plugins: headerDragPlugins });
  const columnId = header.id;
  const openFilterOnClose = useRef(false);
  const cellRef = useRef<HTMLTableCellElement | null>(null);
  const setCellRef = useCallback(
    (element: HTMLTableCellElement | null) => {
      cellRef.current = element;
      ref(element);
    },
    [ref],
  );
  const lastFilter = useRef(filter);
  if (filter) lastFilter.current = filter;
  const shownFilter = filter ?? lastFilter.current;
  const filterOpen = filter !== null;
  const dateFilter = typeInfo?.kind === "date";
  const autosize = useCallback(() => onAutosize(columnId), [onAutosize, columnId]);
  const setFilterOpen = useCallback(
    (open: boolean) => onFilterOpenChange(columnId, open),
    [onFilterOpenChange, columnId],
  );
  const tableStyle = useSettingsStore((state) => state.tableStyle);
  const classic = tableStyle === "classic";
  const quiet = isQuietTableStyle(tableStyle);

  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <th
          role={gridColumn ? "columnheader" : undefined}
          aria-colindex={gridColumn}
          ref={setCellRef}
          data-column-id={header.id}
          className={cn(
            "group/th top-0 z-20 cursor-grab border-b text-left",
            quiet ? "border-border/70 bg-background" : "border-r border-border bg-muted",
            active &&
              "bg-[color-mix(in_oklab,var(--primary)_14%,var(--background))] shadow-[inset_0_-2px_0_var(--primary)]",
            gridColumn !== undefined && pinnedOffset === null ? "relative" : "sticky",
            classic ? "px-3 py-2 align-middle" : "px-2 py-1.5",
            tableStyle === "profile" ? "align-top" : "align-middle",
            pinnedOffset !== null &&
              (active
                ? "z-30 shadow-[inset_0_-2px_0_var(--primary),1px_0_0_0_var(--border)]"
                : "z-30 shadow-[1px_0_0_0_var(--border)]"),
          )}
          style={{ width: size, left: pinnedOffset ?? undefined, gridColumn }}
        >
          <div className="flex min-w-0 items-center gap-1">
            <button
              type="button"
              data-column-grip
              aria-label={`${header.id} verschieben`}
              className={cn(
                "shrink-0 cursor-grab touch-none rounded p-0.5 text-muted-foreground/60 hover:text-muted-foreground active:cursor-grabbing",
                classic
                  ? "-ml-1"
                  : "absolute top-1.5 left-0 z-10 bg-muted opacity-0 focus-visible:opacity-100",
                quiet && "pointer-fine:pointer-events-none",
                !classic && !quiet && "group-hover/th:opacity-100",
              )}
            >
              <GripVerticalIcon className="size-3.5" />
            </button>
            <div className="min-w-0 flex-1">
              {header.isPlaceholder
                ? null
                : flexRender(header.column.columnDef.header, header.getContext())}
            </div>
          </div>
          {header.column.getCanResize() && (
            <div
              data-column-resize
              onDoubleClick={autosize}
              title="Doppelklick: An Inhalt anpassen"
              onMouseDown={(event) => {
                event.stopPropagation();
                header.getResizeHandler()(event);
              }}
              onTouchStart={(event) => {
                event.stopPropagation();
                header.getResizeHandler()(event);
              }}
              className={cn(
                "absolute -right-px top-0 z-40 h-full w-2 cursor-col-resize select-none touch-none",
                resizing ? "bg-primary" : "bg-transparent hover:bg-primary/30",
              )}
            />
          )}
        </th>
      </ContextMenuTrigger>
      {onApplyFilter && shownFilter && (
        <Popover open={filterOpen} onOpenChange={setFilterOpen}>
          <PopoverAnchor virtualRef={cellRef as RefObject<HTMLTableCellElement>} />
          <PopoverContent
            align="start"
            sideOffset={4}
            className="w-[min(20rem,calc(100vw-1rem))] p-0 gap-0"
            onFocusOutside={(event) => event.preventDefault()}
          >
            <div className="flex items-center gap-2 border-b px-3 py-2">
              <FilterIcon className="size-3.5 shrink-0 text-muted-foreground" />
              <span className="font-mono text-[12px] font-semibold text-foreground/80 truncate">
                {header.id}
              </span>
            </div>
            <div className="space-y-2 px-3 py-3">
              <div className="flex flex-wrap items-center gap-2">
                <span className="w-6 shrink-0 text-xs text-muted-foreground">Wo</span>
                <FilterOperatorSelect
                  operator={shownFilter.operator}
                  value={shownFilter.value}
                  onChange={(operator, value) => {
                    onFilterOperatorChange(operator);
                    onFilterValueChange(value);
                  }}
                  className="min-w-44 flex-1"
                  size="sm"
                  operators={filterOperators}
                  date={dateFilter}
                />
                {operatorNeedsValue(shownFilter.operator) ? (
                  <FilterValueInput
                    key={shownFilter.operator}
                    operator={shownFilter.operator}
                    value={shownFilter.value}
                    date={dateFilter}
                    onValueChange={onFilterValueChange}
                    placeholder="Wert"
                    autoFocus
                    className="h-8 w-full min-w-0"
                    onKeyDown={(event) => {
                      if (event.key === "Enter") shownFilter.apply();
                    }}
                  />
                ) : (
                  <div className="w-full" />
                )}
              </div>
              <p className="font-mono text-xs text-muted-foreground">
                {shownFilter.compiled !== "" ? `${filterPrefix} ${shownFilter.compiled}` : ""}
              </p>
            </div>
            <div className="flex shrink-0 flex-col-reverse gap-2 border-t bg-muted/30 px-3 py-2 sm:flex-row sm:items-center sm:justify-end">
              <Button type="button" variant="ghost" size="sm" onClick={() => setFilterOpen(false)}>
                <RotateCcwIcon />
                Abbrechen
              </Button>
              <Button
                type="button"
                size="sm"
                onClick={shownFilter.apply}
                disabled={shownFilter.compiled === ""}
              >
                <PlayIcon />
                Filter anwenden
              </Button>
            </div>
          </PopoverContent>
        </Popover>
      )}
      <ContextMenuContent
        onCloseAutoFocus={(event) => {
          if (!openFilterOnClose.current) return;
          openFilterOnClose.current = false;
          event.preventDefault();
          setFilterOpen(true);
          onFilterOperatorChange("eq");
          onFilterValueChange("");
        }}
      >
        <ContextMenuLabel className="font-mono">{header.id}</ContextMenuLabel>
        <ContextMenuSeparator />
        <ContextMenuItem
          onSelect={() => onSortingChange([{ id: header.id, desc: false }])}
          disabled={isFetching || !header.column.getCanSort()}
        >
          Aufsteigend sortieren
        </ContextMenuItem>
        <ContextMenuItem
          onSelect={() => onSortingChange([{ id: header.id, desc: true }])}
          disabled={isFetching || !header.column.getCanSort()}
        >
          Absteigend sortieren
        </ContextMenuItem>
        {sorting.length > 0 && (
          <ContextMenuItem onSelect={() => onSortingChange([])}>
            Sortierung entfernen
          </ContextMenuItem>
        )}
        {onApplyFilter && (
          <ContextMenuItem
            onSelect={() => {
              openFilterOnClose.current = true;
            }}
          >
            Filter setzen…
          </ContextMenuItem>
        )}
        <ContextMenuSeparator />
        <CopyAsMenu name={header.id}>
          <ContextMenuItem onSelect={() => onCopyColumn(columnId)}>Werte</ContextMenuItem>
        </CopyAsMenu>
        <ContextMenuSeparator />
        <ColumnAutosizeItem onSelect={autosize} />
        <ContextMenuItem onSelect={() => header.column.resetSize()}>
          Breite zurücksetzen
        </ContextMenuItem>
        <ContextMenuItem onSelect={() => onTogglePin(columnId)}>
          {isPinned ? "Fixierung aufheben" : "Spalte links fixieren"}
        </ContextMenuItem>
        <ContextMenuItem disabled={!canHide} onSelect={() => onHideColumn(columnId)}>
          Spalte ausblenden
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  );
});

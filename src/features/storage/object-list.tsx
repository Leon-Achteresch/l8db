import { useVirtualizer } from "@tanstack/react-virtual";
import { FolderIcon } from "lucide-react";
import { type RefObject, useRef, useState } from "react";
import { Checkbox } from "@/components/ui/checkbox";
import { ObjectListRow, type RowHandlers, type SelectModifiers } from "./object-list-row";
import type { RowActions } from "./object-row-menu";
import type { BrowserMode, BrowserRow } from "./use-object-listing";

const ROW_HEIGHT = 29;

export function ObjectList({
  bucket,
  rows,
  mode,
  selected,
  selectedRows,
  readOnly,
  filtered = false,
  scrollRef,
  actions,
  onSelect,
  onToggle,
  onToggleAll,
}: {
  bucket: string;
  rows: BrowserRow[];
  mode: BrowserMode;
  selected: Set<string>;
  selectedRows: BrowserRow[];
  readOnly: boolean;
  filtered?: boolean;
  scrollRef?: RefObject<HTMLDivElement | null>;
  actions: RowActions;
  onSelect: (row: BrowserRow, index: number, event: SelectModifiers) => void;
  onToggle: (row: BrowserRow) => void;
  onToggleAll: (checked: boolean) => void;
}) {
  const bodyRef = useRef<HTMLTableSectionElement>(null);
  const [focusIndex, setFocusIndex] = useState(0);
  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scrollRef?.current ?? null,
    estimateSize: () => ROW_HEIGHT,
    initialRect: { width: 0, height: 900 },
    overscan: 20,
    useFlushSync: false,
  });
  const handlers = useRef<RowHandlers>(null as never);
  handlers.current = {
    actions,
    focus: setFocusIndex,
    select: onSelect,
    toggle: onToggle,
    keyDown: onRowKeyDown,
  };
  if (rows.length === 0) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-1 p-8 text-center text-sm text-muted-foreground">
        <FolderIcon className="size-8 opacity-40" />
        {mode === "search"
          ? "Keine Treffer."
          : filtered
            ? "Keine Treffer in den geladenen Einträgen. Enter im Filterfeld sucht rekursiv."
            : "Dieser Ordner ist leer."}
      </div>
    );
  }
  const items = virtualizer.getVirtualItems();
  const padTop = items[0]?.start ?? 0;
  const padBottom = virtualizer.getTotalSize() - (items.at(-1)?.end ?? 0);
  const current = Math.min(focusIndex, rows.length - 1);

  function moveFocus(index: number, event: React.KeyboardEvent) {
    const next = Math.max(0, Math.min(rows.length - 1, index));
    setFocusIndex(next);
    onSelect(rows[next], next, { metaKey: false, ctrlKey: false, shiftKey: event.shiftKey });
    virtualizer.scrollToIndex(next);
    requestAnimationFrame(() =>
      bodyRef.current?.querySelector<HTMLElement>(`tr[data-index="${next}"]`)?.focus(),
    );
  }

  function onRowKeyDown(row: BrowserRow, index: number, event: React.KeyboardEvent) {
    if (event.target !== event.currentTarget) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      moveFocus(index + (event.key === "ArrowDown" ? 1 : -1), event);
    } else if (event.key === "Home" || event.key === "End") {
      event.preventDefault();
      moveFocus(event.key === "Home" ? 0 : rows.length - 1, event);
    } else if (event.key === "Enter") {
      event.preventDefault();
      actions.open(row);
    } else if (event.key === " ") {
      event.preventDefault();
      onToggle(row);
    }
  }

  const allSelected = rows.length > 0 && selectedRows.length === rows.length;
  return (
    <table className="w-full border-collapse text-sm" aria-label="Objekte">
      <thead className="sticky top-0 z-10 bg-background text-xs text-muted-foreground shadow-[0_1px_0_var(--border)]">
        <tr>
          <th className="w-8 px-2 py-1.5">
            <Checkbox
              aria-label="Alle auswählen"
              checked={allSelected}
              onCheckedChange={(checked) => onToggleAll(checked === true)}
            />
          </th>
          <th className="px-2 py-1.5 text-left font-medium">Name</th>
          {mode === "versions" && <th className="px-2 py-1.5 text-left font-medium">Version</th>}
          <th className="w-24 px-2 py-1.5 text-right font-medium">Größe</th>
          <th className="w-44 px-2 py-1.5 text-left font-medium">Geändert</th>
          <th className="w-28 px-2 py-1.5 text-left font-medium">Speicherklasse</th>
        </tr>
      </thead>
      <tbody ref={bodyRef}>
        {padTop > 0 && <tr style={{ height: padTop }} />}
        {items.map(({ index }) => {
          const row = rows[index];
          const isSelected = selected.has(row.id);
          const targets = isSelected && selectedRows.length > 1 ? selectedRows : null;
          return (
            <ObjectListRow
              key={row.id}
              bucket={bucket}
              row={row}
              index={index}
              mode={mode}
              selected={isSelected}
              tabbable={index === current}
              targets={targets}
              readOnly={readOnly}
              handlers={handlers}
            />
          );
        })}
        {padBottom > 0 && <tr style={{ height: padBottom }} />}
      </tbody>
    </table>
  );
}

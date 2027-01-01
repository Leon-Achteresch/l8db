import { useHotkey } from "@tanstack/react-hotkeys";
import type { Row } from "@tanstack/react-table";
import { type RefObject, useCallback } from "react";
import { copyText } from "@/lib/clipboard";
import type { GridCellRef } from "@/lib/grid-selection";
import { useResolvedHotkey } from "@/lib/hotkeys";
import { behindModal } from "@/lib/open-layers";
import { useWorkspacePane } from "@/lib/workspace-pane";
import type { EditingCell, TableRow } from "../data-table-types";
import { INDEX_COLUMN } from "./constants";

type Options = {
  rootRef: RefObject<HTMLDivElement | null>;
  searchInputRef: RefObject<HTMLInputElement | null>;
  searchRequiresFocus: boolean;
  activeCell: GridCellRef | null;
  setSearchOpen: (open: boolean) => void;
  copySelection: () => boolean;
  rows: Row<TableRow>[];
  selectedCount: number;
  editingCell: EditingCell | null;
  onPageChange: ((page: number) => void) | undefined;
  hasNextPage: boolean;
  page: number;
  totalPages: number | undefined;
  isFetching: boolean;
};

export function useGridHotkeys({
  rootRef,
  searchInputRef,
  searchRequiresFocus,
  activeCell,
  setSearchOpen,
  copySelection,
  rows,
  selectedCount,
  editingCell,
  onPageChange,
  hasNextPage,
  page,
  totalPages,
  isFetching,
}: Options) {
  const pane = useWorkspacePane();
  const live = () => !behindModal(rootRef.current);
  const gridSearchHotkey = useResolvedHotkey("grid.search");
  const gridCopyHotkey = useResolvedHotkey("grid.copy");
  const gridNextPageHotkey = useResolvedHotkey("grid.nextPage");
  const gridPrevPageHotkey = useResolvedHotkey("grid.prevPage");

  const gridFirstPageHotkey = useResolvedHotkey("grid.firstPage");
  const gridLastPageHotkey = useResolvedHotkey("grid.lastPage");

  useHotkey(
    gridSearchHotkey,
    (event) => {
      const root = rootRef.current;
      const focusInside = root?.contains(document.activeElement) ?? false;
      const paneOpen = !searchRequiresFocus && (pane === null || pane.focused);
      if (!focusInside && activeCell === null && !paneOpen) return;
      event.preventDefault();
      setSearchOpen(true);
      requestAnimationFrame(() => searchInputRef.current?.select());
    },
    { enabled: live, ignoreInputs: false },
  );

  const copyActiveCell = useCallback(() => {
    if (!activeCell) return;
    const { rowIndex, columnId } = activeCell;
    if (copySelection()) return;
    if (columnId === INDEX_COLUMN) return;
    const row = rows[rowIndex];
    const val = row?.getValue(columnId);
    if (val !== undefined) {
      const stringVal = typeof val === "object" ? JSON.stringify(val, null, 2) : String(val);
      void copyText(stringVal, "Wert in die Zwischenablage kopiert!");
    }
  }, [activeCell, copySelection, rows]);

  useHotkey(
    gridCopyHotkey,
    (event) => {
      const root = rootRef.current;
      const focusInside = root?.contains(document.activeElement) ?? false;
      if (!focusInside && activeCell === null) return;
      const target = event.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA")) return;
      if (target && root && !root.contains(target) && !target.contains(root)) return;
      if (selectedCount <= 1 && window.getSelection()?.toString()) return;
      if (editingCell) return;
      event.preventDefault();
      copyActiveCell();
    },
    { enabled: live, ignoreInputs: false, preventDefault: false, stopPropagation: false },
  );

  const changePage = (event: KeyboardEvent, nextPage: number | undefined) => {
    if (!onPageChange || editingCell || isFetching) return;
    const root = rootRef.current;
    if (!root?.contains(document.activeElement)) return;
    const target = event.target;
    if (
      target instanceof HTMLElement &&
      (target.isContentEditable ||
        target.closest(
          'input, textarea, select, [role="textbox"], [role="combobox"], [role="slider"], [role="spinbutton"], [role="menu"], [role="listbox"], [data-draft-row], [data-draft-controls]',
        ))
    )
      return;
    event.preventDefault();
    event.stopPropagation();
    if (nextPage !== undefined && nextPage >= 0 && nextPage !== page) onPageChange(nextPage);
  };
  const paginationOptions = {
    enabled: live,
    ignoreInputs: true,
    preventDefault: false,
    stopPropagation: false,
  };

  useHotkey(
    gridNextPageHotkey,
    (event) => changePage(event, hasNextPage ? page + 1 : undefined),
    paginationOptions,
  );
  useHotkey(
    gridPrevPageHotkey,
    (event) => changePage(event, page > 0 ? page - 1 : undefined),
    paginationOptions,
  );
  useHotkey(gridFirstPageHotkey, (event) => changePage(event, 0), paginationOptions);
  useHotkey(
    gridLastPageHotkey,
    (event) =>
      changePage(event, totalPages === undefined ? undefined : Math.max(0, totalPages - 1)),
    paginationOptions,
  );
}

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { buildEmptyPrefill } from "@/lib/row-duplicate";
import { temporalKind } from "@/lib/temporal-helpers";
import type { DataTableProps } from "../data-table-types";
import { shiftCellSelection } from "./cell-selection";
import { useAutoRefresh } from "./use-auto-refresh";
import { useCellEditing } from "./use-cell-editing";
import { useColumnActions } from "./use-column-actions";
import { useDataTableModel } from "./use-data-table-model";
import { useGridHotkeys } from "./use-grid-hotkeys";
import { useGridKeyboard } from "./use-grid-keyboard";
import { useGridScrolling } from "./use-grid-scrolling";
import { useGridSelection } from "./use-grid-selection";
import { usePageFlip } from "./use-page-flip";
import { useTableHeader } from "./use-table-header";

export function useDataTable(props: DataTableProps) {
  const {
    columns: columnNames,
    data,
    sorting,
    onSortingChange,
    isFetching = false,
    onSaveRow,
    onApplyFilter,
    canEditCell,
    filterableColumns,
    filterOperators,
    filterPrefix,
    emptyEditValue,
    page = 0,
    totalCount,
    countLabel,
    pageSize = 100,
    onPageChange,
    onRefresh,
    columnDetails,
    revealColumn,
    searchRequiresFocus = false,
    addRowSignal,
  } = props;
  const {
    infinite,
    rowOffset,
    visiblePage,
    scrollToRow,
    connection,
    layout,
    drafts,
    filter,
    tbodyRef,
    scrollRef,
    rootRef,
    canPickFk,
    search,
    table,
    rows,
    tableWidth,
    columnScale,
    hasRowActions,
    colSpan,
    activeSort,
    order,
    hidden,
    moveVisibleColumn,
    markedRows,
    toggleRowMarker,
    hasEphemeralMarkers,
    draft,
    setDraft,
    setInsertError,
    isInserting,
    draftRef,
    hasDraft,
    fkByColumn,
    outgoingFkByColumn,
    customCellColumns,
    columns,
    typeInfoByColumn,
    gridStyle,
    columnOrder,
    columnVisibility,
    searchColumns,
    columnPinning,
    pinnedSet,
    matchesByRow,
    activeMatch,
    activeColumnMatch,
    savedColumnSizing,
    setColumnSizing,
    columnSizing,
    uiScale,
    rowVirtualizer,
    measureRow,
    virtualRows,
    paddingTop,
    paddingBottom,
    visibleColumns,
    visibleDataColumns,
    columnWidths,
    pinnedIndices,
    columnWindow,
    keepColumn,
    activeCell,
    setActiveCell,
    inspectCell,
    setInspectCell,
    fkPickerCell,
    setFkPickerCell,
    menuRow,
    setMenuRow,
  } = useDataTableModel(props);
  const {
    setSelectionAnchor,
    setExtraCells,
    selectedCount,
    selectedByRow,
    selectionStats,
    focusCell,
    copySelection,
  } = useGridSelection(activeCell, setActiveCell, visibleDataColumns, data, totalCount);
  const databaseKind = connection?.kind;
  const temporalKindOf = useCallback(
    (columnId: string) =>
      temporalKind(table.getColumn(columnId)?.columnDef.meta?.dataType, databaseKind),
    [table, databaseKind],
  );
  const {
    editingCell,
    setEditingCell,
    isSaving,
    saveCellValue,
    handleSaveCell,
    commitEditingCell,
    handleCellEdit,
  } = useCellEditing({
    onSaveRow,
    columnNames,
    emptyEditValue,
    canEditCell,
    setActiveCell,
    setInspectCell,
    temporalKindOf,
  });
  const windowOffset = infinite ? rowOffset : 0;
  const [shiftedOffset, setShiftedOffset] = useState(windowOffset);
  const shiftedData = useRef(data);
  useLayoutEffect(() => {
    shiftedData.current = data;
  });
  if (shiftedOffset !== windowOffset) {
    const previous = shiftedData.current;
    const prepended = previous.length ? data.indexOf(previous[0]) : -1;
    const dropped = data.length ? previous.indexOf(data[0]) : -1;
    const delta =
      prepended >= 0 ? -prepended : dropped >= 0 ? dropped : windowOffset - shiftedOffset;
    const shift = <T extends { rowIndex: number }>(cell: T) => ({
      ...cell,
      rowIndex: cell.rowIndex - delta,
    });
    setShiftedOffset(windowOffset);
    if (delta !== 0) {
      setActiveCell((cell) => cell && shift(cell));
      setSelectionAnchor((cell) => cell && shift(cell));
      setExtraCells((cells) => shiftCellSelection(cells, delta));
      setEditingCell((cell) => cell && shift(cell));
    }
  }
  const openDraftRef = useRef<() => void>(() => {});
  openDraftRef.current = () => {
    setEditingCell(null);
    setActiveCell(null);
    setSelectionAnchor(null);
    setInsertError(null);
    setDraft(buildEmptyPrefill(columnNames, columnDetails));
    scrollRef.current?.scrollTo({ top: 0, left: 0 });
  };
  useEffect(() => {
    if (addRowSignal) openDraftRef.current();
  }, [addRowSignal]);
  useGridScrolling({
    activeCell,
    setActiveCell,
    setSelectionAnchor,
    editingCell,
    rowVirtualizer,
    columnWindow,
    visibleColumns,
    columnWidths,
    pinnedIndices,
    scrollRef,
    tbodyRef,
    revealColumn,
    activeColumnMatch,
    activeMatch,
    navSeq: search.navSeq,
    rowOffset: windowOffset,
  });
  const columnTypeByName = useMemo(() => {
    const map = new Map<string, string>();
    for (const col of columnDetails ?? []) map.set(col.name, col.data_type);
    return map;
  }, [columnDetails]);

  const { autoRefreshMs, setAutoRefreshMs, autoRefreshPause } = useAutoRefresh({
    stateKey: props.stateKey,
    connection,
    onRefresh,
    hasDraft,
    editingCell,
    inspectCell,
    fkPickerCell,
    isSaving,
    isFetching,
  });
  const columnActions = useColumnActions({
    order,
    hidden,
    setHidden: layout.setHidden,
    savedColumnSizing,
    setColumnSizing,
    fkByColumn,
    typeInfoByColumn,
    data,
    totalCount,
  });
  const navPage = infinite ? visiblePage : page;
  const scrollToPage = useCallback(
    (next: number) => scrollToRow(next * pageSize),
    [scrollToRow, pageSize],
  );
  const changePage = infinite ? scrollToPage : onPageChange;
  const hasNextPage =
    props.hasNextPage ??
    (totalCount != null
      ? navPage < Math.ceil(totalCount / pageSize) - 1
      : infinite
        ? (props.rowExtent ?? 0) > (navPage + 1) * pageSize
        : countLabel !== undefined && data.length >= pageSize);
  useGridHotkeys({
    rootRef,
    searchInputRef: search.searchInputRef,
    searchRequiresFocus,
    activeCell,
    setSearchOpen: search.setSearchOpen,
    copySelection,
    rows,
    selectedCount,
    editingCell,
    onPageChange: changePage,
    hasNextPage,
    page: navPage,
    totalPages: totalCount == null ? undefined : Math.ceil(totalCount / pageSize),
    isFetching,
  });
  const waveRefs = usePageFlip(
    scrollRef,
    infinite ? 0 : page,
    hasNextPage,
    infinite ? undefined : onPageChange,
  );
  useGridKeyboard({
    rootRef,
    activeCell,
    setActiveCell,
    setSelectionAnchor,
    setExtraCells,
    visibleDataColumns,
    rows,
    editingCell,
    setEditingCell,
    handleSaveCell,
    onSaveRow,
    handleCellEdit,
    focusCell,
    selectedCount,
    rowVirtualizer,
    scrollRef,
  });

  const tableHeader = useTableHeader({
    headerGroups: table.getHeaderGroups(),
    columnWindow,
    columnSizing,
    resizingColumn: table.getState().columnSizingInfo.isResizingColumn,
    columnPinning,
    typeInfoByColumn,
    layout,
    columnActions,
    filter,
    visibleDataColumns,
    isFetching,
    sorting,
    onSortingChange,
    onApplyFilter,
    filterableColumns,
    filterOperators,
    filterPrefix,
    pinnedSet,
    activeColumn: gridStyle.style === "focus" ? activeCell?.columnId : undefined,
  });

  return {
    infinite,
    rowOffset,
    navPage,
    changePage,
    hasNextPage,
    activeCell,
    activeMatch,
    activeSort,
    autoRefreshMs,
    autoRefreshPause,
    canPickFk,
    colSpan,
    columnOrder,
    columnPinning,
    columnScale,
    columnSizing,
    columnTypeByName,
    columnVisibility,
    columnWidths,
    columnWindow,
    columns,
    commitEditingCell,
    customCellColumns,
    draft,
    draftRef,
    drafts,
    editingCell,
    fkPickerCell,
    focusCell,
    gridStyle,
    handleCellEdit,
    hasDraft,
    hasEphemeralMarkers,
    hasRowActions,
    inspectCell,
    isInserting,
    isSaving,
    keepColumn,
    markedRows,
    matchesByRow,
    menuRow,
    moveVisibleColumn,
    outgoingFkByColumn,
    paddingBottom,
    paddingTop,
    rootRef,
    rowVirtualizer,
    measureRow,
    rows,
    saveCellValue,
    scrollRef,
    search,
    searchColumns,
    selectedCount,
    selectedByRow,
    selectionStats,
    setActiveCell,
    setAutoRefreshMs,
    setDraft,
    setEditingCell,
    setFkPickerCell,
    setInsertError,
    setInspectCell,
    setMenuRow,
    setSelectionAnchor,
    table,
    tableHeader,
    tableWidth,
    tbodyRef,
    toggleRowMarker,
    uiScale,
    virtualRows,
    visibleColumns,
    waveRefs,
  };
}

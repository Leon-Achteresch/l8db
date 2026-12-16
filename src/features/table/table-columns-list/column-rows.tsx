import { useVirtualizer } from "@tanstack/react-virtual";
import { motion } from "motion/react";
import { type Ref, type RefObject, useCallback } from "react";
import type { AlterColumnRequest, DatabaseKind, DetailedColumnInfo } from "@/lib/db";
import { observeVirtualScrollRect } from "@/lib/observe-virtual-scroll-rect";
import { measureVirtualItem } from "@/lib/virtual-item-measurement";
import { ColumnListItem } from "./column-list-item";
import type { ColumnUpdateFeature } from "./column-update-rule";

const WINDOW_THRESHOLD = 150;
const STAGGER_LIMIT = 40;
const ROW_HEIGHT = 36;

export function ColumnRows({
  columns,
  scrollRef,
  updateFeature,
  updateFeatureColumn,
  textLimitFeature,
  textLimitFeatureColumn,
  copiedColumn,
  setCopiedColumn,
  editable,
  editingColumn,
  editForm,
  setEditForm,
  kind,
  saving,
  onStartEdit,
  onCancelEdit,
  onSaveEdit,
}: {
  columns: DetailedColumnInfo[];
  scrollRef: RefObject<HTMLDivElement | null>;
  updateFeature: ColumnUpdateFeature;
  updateFeatureColumn: string | undefined;
  textLimitFeature: { ref: Ref<HTMLSpanElement>; isNew: boolean };
  textLimitFeatureColumn: string | undefined;
  copiedColumn: string | null;
  setCopiedColumn: (name: string | null) => void;
  editable: boolean;
  editingColumn: string | null;
  editForm: AlterColumnRequest;
  setEditForm: (
    form: AlterColumnRequest | ((form: AlterColumnRequest) => AlterColumnRequest),
  ) => void;
  kind?: DatabaseKind;
  saving: boolean;
  onStartEdit: (column: DetailedColumnInfo) => void;
  onCancelEdit: () => void;
  onSaveEdit: () => void;
}) {
  const windowed = columns.length > WINDOW_THRESHOLD;
  const virtualizer = useVirtualizer({
    count: windowed ? columns.length : 0,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => ROW_HEIGHT,
    measureElement: measureVirtualItem,
    observeElementRect: observeVirtualScrollRect,
    useAnimationFrameWithResizeObserver: true,
    useFlushSync: false,
    getItemKey: useCallback((index: number) => columns[index]?.name ?? index, [columns]),
    overscan: 10,
    initialRect: { width: 720, height: 800 },
  });

  const renderItem = (column: DetailedColumnInfo) => {
    const editing = editingColumn === column.name;
    return (
      <ColumnListItem
        key={column.name}
        column={column}
        updateFeature={updateFeatureColumn === column.name ? updateFeature : undefined}
        textLimitFeature={textLimitFeatureColumn === column.name ? textLimitFeature : undefined}
        copied={copiedColumn === column.name}
        setCopiedColumn={setCopiedColumn}
        editable={editable}
        editing={editing}
        editForm={editing ? editForm : null}
        setEditForm={setEditForm}
        kind={kind}
        saving={saving}
        onStartEdit={onStartEdit}
        onCancelEdit={onCancelEdit}
        onSaveEdit={onSaveEdit}
      />
    );
  };

  return (
    <motion.div
      variants={{
        hidden: { opacity: 0 },
        visible: {
          opacity: 1,
          transition: columns.length <= STAGGER_LIMIT ? { staggerChildren: 0.02 } : undefined,
        },
      }}
      initial={windowed ? false : "hidden"}
      animate="visible"
      className={windowed ? "relative" : "flex flex-col"}
      style={windowed ? { height: virtualizer.getTotalSize() } : undefined}
    >
      {windowed
        ? virtualizer.getVirtualItems().map((item) => (
            <div
              key={item.key}
              data-index={item.index}
              ref={virtualizer.measureElement}
              className="absolute top-0 left-0 w-full"
              style={{ transform: `translateY(${item.start}px)` }}
            >
              {renderItem(columns[item.index])}
            </div>
          ))
        : columns.map(renderItem)}
    </motion.div>
  );
}

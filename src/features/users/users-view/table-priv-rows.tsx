import { useVirtualizer, type Virtualizer } from "@tanstack/react-virtual";
import { type RefObject, useCallback, useLayoutEffect, useRef, useState } from "react";
import { TABLE_PRIVS } from "@/features/users/users-view/constants";
import { TablePrivRow } from "@/features/users/users-view/table-priv-row";
import type { PrivilegeChange, TablePrivileges } from "@/lib/db";
import { observeVirtualScrollRect } from "@/lib/observe-virtual-scroll-rect";
import { measureVirtualItem } from "@/lib/virtual-item-measurement";

const WINDOW_THRESHOLD = 100;
const COLUMN_COUNT = TABLE_PRIVS.length + 3;

function scrollParent(element: HTMLElement | null): HTMLElement | null {
  for (let node = element?.parentElement ?? null; node; node = node.parentElement) {
    const { overflowY } = getComputedStyle(node);
    if (overflowY === "auto" || overflowY === "scroll" || overflowY === "overlay") return node;
  }
  return null;
}

function observeListOffset(body: RefObject<HTMLTableSectionElement | null>) {
  return (
    instance: Virtualizer<HTMLElement, Element>,
    callback: (offset: number, isScrolling: boolean) => void,
  ) => {
    const element = instance.scrollElement;
    if (!element) return;
    const update = (isScrolling: boolean) => {
      const list = body.current;
      if (list) {
        callback(
          element.getBoundingClientRect().top - list.getBoundingClientRect().top,
          isScrolling,
        );
      }
    };
    const onScroll = () => update(true);
    update(false);
    element.addEventListener("scroll", onScroll, { passive: true });
    return () => element.removeEventListener("scroll", onScroll);
  };
}

export function TablePrivRows({
  tables,
  roleName,
  pendingChanges,
  onToggle,
}: {
  tables: TablePrivileges[];
  roleName: string;
  pendingChanges: Set<string>;
  onToggle: (change: PrivilegeChange) => void;
}) {
  const bodyRef = useRef<HTMLTableSectionElement>(null);
  const [scrollElement, setScrollElement] = useState<HTMLElement | null>(null);
  const [standalone, setStandalone] = useState(false);
  const windowed = tables.length > WINDOW_THRESHOLD && !standalone;
  useLayoutEffect(() => {
    if (tables.length <= WINDOW_THRESHOLD) return;
    const parent = scrollParent(bodyRef.current);
    setScrollElement(parent);
    setStandalone(parent === null);
  }, [tables.length]);
  const [observeOffset] = useState(() => observeListOffset(bodyRef));
  const virtualizer = useVirtualizer<HTMLElement, Element>({
    count: windowed ? tables.length : 0,
    getScrollElement: () => scrollElement,
    estimateSize: () => 33,
    measureElement: measureVirtualItem,
    observeElementRect: observeVirtualScrollRect,
    observeElementOffset: observeOffset,
    useAnimationFrameWithResizeObserver: true,
    useFlushSync: false,
    getItemKey: useCallback(
      (index: number) => (tables[index] ? `${tables[index].schema}.${tables[index].table}` : index),
      [tables],
    ),
    overscan: 10,
    initialRect: { width: 800, height: 800 },
  });

  const renderRow = (tp: TablePrivileges, index?: number) => (
    <TablePrivRow
      key={`${tp.schema}.${tp.table}`}
      rowRef={windowed ? virtualizer.measureElement : undefined}
      index={index}
      tp={tp}
      roleName={roleName}
      pendingPrivs={TABLE_PRIVS.filter((priv) =>
        pendingChanges.has(`${tp.object_type}:${tp.schema}:${tp.table}:${priv}`),
      ).join(",")}
      onToggle={onToggle}
    />
  );

  if (!windowed) {
    return <tbody ref={bodyRef}>{tables.map((tp) => renderRow(tp))}</tbody>;
  }
  const items = virtualizer.getVirtualItems();
  const top = items[0]?.start ?? 0;
  const bottom = virtualizer.getTotalSize() - (items.at(-1)?.end ?? 0);
  return (
    <tbody ref={bodyRef}>
      {top > 0 && (
        <tr aria-hidden style={{ height: top }}>
          <td colSpan={COLUMN_COUNT} className="p-0" />
        </tr>
      )}
      {items.map((item) => renderRow(tables[item.index], item.index))}
      {bottom > 0 && (
        <tr aria-hidden style={{ height: bottom }}>
          <td colSpan={COLUMN_COUNT} className="p-0" />
        </tr>
      )}
    </tbody>
  );
}

import { useVirtualizer } from "@tanstack/react-virtual";
import { type ReactNode, useLayoutEffect, useRef, useState } from "react";
import { SidebarMenu } from "@/components/ui/sidebar";
import { STICKY_TOP, useRowFocus } from "@/lib/hooks/use-row-focus";
import { cn } from "@/lib/utils";

export function SidebarMeasuredWindow({
  count,
  label,
  pitch,
  initialOffset,
  estimateSize,
  getItemKey,
  className,
  children,
}: {
  count: number;
  label: (index: number) => string;
  pitch: number;
  initialOffset: () => number;
  estimateSize: (index: number, rowSize: number) => number;
  getItemKey: (index: number) => string;
  className?: string;
  children: (index: number) => ReactNode;
}) {
  const listRef = useRef<HTMLUListElement>(null);
  const [layout, setLayout] = useState<{
    scroller: HTMLElement | null;
    margin: number;
    gap: number;
  }>({ scroller: null, margin: 0, gap: 0 });

  useLayoutEffect(() => {
    const list = listRef.current;
    const scroller = list?.closest<HTMLElement>("[data-slot=sidebar-content]");
    if (!list || !scroller) return;
    const measure = () => {
      const margin =
        list.getBoundingClientRect().top -
        scroller.getBoundingClientRect().top +
        scroller.scrollTop;
      const gap = Number.parseFloat(getComputedStyle(list).rowGap) || 0;
      setLayout((previous) =>
        previous.scroller === scroller && previous.margin === margin && previous.gap === gap
          ? previous
          : { scroller, margin, gap },
      );
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(scroller);
    for (const child of scroller.children) observer.observe(child);
    return () => {
      observer.disconnect();
    };
  }, []);

  const virtualizer = useVirtualizer({
    count,
    getScrollElement: () => layout.scroller,
    estimateSize: (index) => estimateSize(index, pitch - layout.gap),
    getItemKey,
    gap: layout.gap,
    scrollMargin: layout.margin,
    initialOffset,
    scrollPaddingStart: STICKY_TOP,
    overscan: 6,
    initialRect: { width: 0, height: 900 },
    useFlushSync: false,
  });
  const items = virtualizer.getVirtualItems();
  const itemRangeKey =
    items.length === 0 ? "" : `${items[0].index}:${items[items.length - 1].index}:${items.length}`;

  useLayoutEffect(() => {
    const list = listRef.current;
    if (!list) return;
    items.forEach((item, position) => {
      const element = list.children[position] as HTMLElement | undefined;
      if (!element) return;
      element.dataset.index = String(item.index);
      virtualizer.measureElement(element);
    });
  }, [itemRangeKey, count]);

  const first = items[0];
  const last = items[items.length - 1];
  const focusRows = useRowFocus(listRef, {
    first: first?.index ?? 0,
    last: last ? last.index + 1 : 0,
    count,
    label,
    reveal: (index) => virtualizer.scrollToIndex(index, { align: "auto" }),
  });
  return (
    <SidebarMenu
      ref={listRef}
      tabIndex={-1}
      {...focusRows}
      className={cn("outline-none", className)}
      style={{
        paddingTop: first ? first.start - layout.margin : 0,
        paddingBottom: last
          ? Math.max(0, virtualizer.getTotalSize() - (last.end - layout.margin))
          : 0,
      }}
    >
      {items.map((item) => children(item.index))}
    </SidebarMenu>
  );
}

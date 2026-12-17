"use client";

import {
  defaultRangeExtractor,
  observeElementRect,
  type Range,
  useVirtualizer,
} from "@tanstack/react-virtual";
import * as React from "react";
import { matchesSelectSearch, selectItemText } from "@/lib/select-search";
import { cn } from "@/lib/utils";
import { SelectCurrentValueContext, type SelectItemElement, SelectSearchContext } from "./shared";

const ROW_HEIGHT = 28;
const WIDTH_SAMPLES = 8;

function textWidths(items: SelectItemElement[]): number[] {
  const context = document.createElement("canvas").getContext("2d");
  if (context) context.font = `14px ${getComputedStyle(document.body).fontFamily}`;
  return items.map((item) => {
    const text = selectItemText(item.props.children);
    return context?.measureText(text).width ?? text.length;
  });
}

export function SelectWindowedItems({ items }: { items: SelectItemElement[] }) {
  const query = React.useContext(SelectSearchContext);
  const value = React.useContext(SelectCurrentValueContext);
  const listRef = React.useRef<HTMLDivElement>(null);
  const focusPendingRef = React.useRef(false);
  const rowHeightRef = React.useRef(ROW_HEIGHT);
  const [active, setActive] = React.useState(-1);
  const matches = React.useMemo(
    () => items.filter((item) => matchesSelectSearch(item.props.children, item.props.value, query)),
    [items, query],
  );
  const widest = React.useMemo(() => {
    const widths = textWidths(items);
    return items
      .map((_, index) => index)
      .sort((a, b) => widths[b] - widths[a])
      .slice(0, WIDTH_SAMPLES)
      .map((index) => items[index]);
  }, [items]);
  const anchor =
    items.find((item) => item.props.value === value) ??
    items.find((item) => !item.props.disabled) ??
    items[0];
  const anchorIndex = matches.indexOf(anchor);

  const virtualizer = useVirtualizer<HTMLDivElement, HTMLDivElement>({
    count: matches.length,
    getScrollElement: () =>
      listRef.current?.closest<HTMLDivElement>("[data-radix-select-viewport]") ?? null,
    observeElementRect: (instance, report) =>
      observeElementRect(instance, (rect) =>
        report({ ...rect, height: Math.min(rect.height, window.innerHeight) }),
      ),
    estimateSize: () => rowHeightRef.current,
    getItemKey: React.useCallback((index: number) => matches[index].key ?? index, [matches]),
    rangeExtractor: (range: Range) =>
      [
        ...new Set([
          ...defaultRangeExtractor(range),
          anchorIndex - 1,
          anchorIndex,
          anchorIndex + 1,
          active,
        ]),
      ]
        .filter((index) => index >= 0 && index < range.count)
        .sort((a, b) => a - b),
    initialRect: { width: 0, height: ROW_HEIGHT * 12 },
    overscan: 8,
    useAnimationFrameWithResizeObserver: true,
    useFlushSync: false,
  });

  React.useLayoutEffect(() => {
    const height = listRef.current?.querySelector<HTMLElement>('[role="option"]')?.offsetHeight;
    if (!height || height === rowHeightRef.current) return;
    rowHeightRef.current = height;
    virtualizer.measure();
  }, [virtualizer]);

  const focusOption = (index: number) => {
    const option = listRef.current?.querySelector<HTMLElement>(
      `[data-index="${index}"] [role="option"]`,
    );
    option?.scrollIntoView({ block: "nearest" });
    option?.focus({ preventScroll: true });
    return Boolean(option);
  };

  React.useLayoutEffect(() => {
    if (!focusPendingRef.current) return;
    focusPendingRef.current = false;
    focusOption(active);
  });

  const handleKeyDown = React.useEffectEvent((event: KeyboardEvent) => {
    const target = event.target as HTMLElement;
    const inSearch = target instanceof HTMLInputElement;
    const current = Number(target.closest<HTMLElement>("[data-index]")?.dataset.index ?? -1);
    const last = matches.length - 1;
    const forward = event.key === "ArrowDown" || event.key === "Home";
    let next: number;
    if (event.key === "ArrowDown") next = current + 1;
    else if (event.key === "ArrowUp") next = current < 0 ? last : current - 1;
    else if (inSearch) return;
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = last;
    else {
      const modified = event.ctrlKey || event.altKey || event.metaKey;
      if (modified || event.key.length !== 1 || event.key === " ") return;
      event.stopPropagation();
      (event.currentTarget as HTMLElement).querySelector("input")?.focus();
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    while (matches[next]?.props.disabled) next += forward ? 1 : -1;
    if (!matches[next] || focusOption(next)) return;
    focusPendingRef.current = true;
    setActive(next);
  });

  React.useEffect(() => {
    const content = listRef.current?.closest<HTMLElement>('[data-slot="select-content"]');
    if (!content) return;
    const listener = (event: KeyboardEvent) => handleKeyDown(event);
    content.addEventListener("keydown", listener, true);
    return () => content.removeEventListener("keydown", listener, true);
  }, []);

  const rows = virtualizer.getVirtualItems().map((row) => (
    <div
      key={row.key}
      ref={virtualizer.measureElement}
      data-index={row.index}
      className="absolute inset-x-0"
      style={{ top: row.start }}
      onFocus={() => setActive(row.index)}
    >
      {React.cloneElement(matches[row.index], {
        "aria-posinset": row.index + 1,
        "aria-setsize": matches.length,
      })}
    </div>
  ));
  if (anchorIndex === -1) {
    rows.push(
      <div key={anchor.key} data-index={-1}>
        {anchor}
      </div>,
    );
  }

  return (
    <>
      <div aria-hidden className="invisible h-0 overflow-hidden">
        {widest.map((item) => (
          <div
            key={item.key}
            className={cn(
              "flex w-max items-center gap-2 pr-8 pl-2 text-sm [&_svg]:shrink-0",
              item.props.className,
            )}
          >
            {item.props.children}
          </div>
        ))}
      </div>
      <div ref={listRef} className="relative" style={{ height: virtualizer.getTotalSize() }}>
        {rows}
      </div>
    </>
  );
}

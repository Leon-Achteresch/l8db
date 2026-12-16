import { useVirtualizer } from "@tanstack/react-virtual";
import { ChevronDown, ChevronRight } from "lucide";
import { MorphIcon } from "morphicons/react";
import { type RefObject, useCallback, useMemo } from "react";
import { Badge } from "@/components/ui/badge";
import type { SessionInfo } from "@/lib/db";
import { observeVirtualScrollRect } from "@/lib/observe-virtual-scroll-rect";
import { scrollBehavior } from "@/lib/scroll-behavior";
import type { BlockingInfo, SessionGroup, SessionGrouping } from "@/lib/session-filters";
import { measureVirtualItem } from "@/lib/virtual-item-measurement";
import { SessionRow } from "../session-row";

const WINDOW_THRESHOLD = 200;
const COLUMN_COUNT = 9;

type BodyItem =
  | { kind: "group"; group: SessionGroup; collapsed: boolean }
  | { kind: "session"; session: SessionInfo };

const itemKey = (item: BodyItem) =>
  item.kind === "group" ? `g-${item.group.key}` : `s-${item.session.pid}`;

export function SessionsTableBody({
  groups,
  grouping,
  collapsedGroups,
  blocking,
  highlightedPid,
  actingPid,
  onToggleGroup,
  onJump,
  onCancel,
  onTerminate,
  scrollRef,
  scrollToPid,
}: {
  groups: SessionGroup[];
  grouping: SessionGrouping;
  collapsedGroups: string[];
  blocking: Map<number, BlockingInfo>;
  highlightedPid: number | null;
  actingPid: number | null;
  onToggleGroup: (key: string) => void;
  onJump: (pid: number) => void;
  onCancel: (pid: number) => void;
  onTerminate: (pid: number) => void;
  scrollRef: RefObject<HTMLDivElement | null>;
  scrollToPid: RefObject<((pid: number) => void) | null>;
}) {
  const items = useMemo(() => {
    const list: BodyItem[] = [];
    for (const group of groups) {
      const collapsed = grouping !== "none" && collapsedGroups.includes(group.key);
      if (grouping !== "none") list.push({ kind: "group", group, collapsed });
      if (!collapsed) for (const session of group.sessions) list.push({ kind: "session", session });
    }
    return list;
  }, [groups, grouping, collapsedGroups]);
  const windowed = items.length > WINDOW_THRESHOLD;
  const virtualizer = useVirtualizer({
    count: windowed ? items.length : 0,
    getScrollElement: () => scrollRef.current,
    estimateSize: (index) => (items[index]?.kind === "group" ? 30 : 33),
    measureElement: measureVirtualItem,
    observeElementRect: observeVirtualScrollRect,
    useAnimationFrameWithResizeObserver: true,
    useFlushSync: false,
    getItemKey: useCallback(
      (index: number) => (items[index] ? itemKey(items[index]) : index),
      [items],
    ),
    overscan: 10,
    initialRect: { width: 1000, height: 800 },
  });

  scrollToPid.current = (pid: number) => {
    const index = items.findIndex((item) => item.kind === "session" && item.session.pid === pid);
    if (index < 0) return;
    if (windowed) virtualizer.scrollToIndex(index, { align: "center" });
    else
      document
        .getElementById(`session-row-${pid}`)
        ?.scrollIntoView({ block: "center", behavior: scrollBehavior() });
  };

  const renderItem = (item: BodyItem, index?: number) => {
    const measure = windowed ? virtualizer.measureElement : undefined;
    if (item.kind === "group") {
      return (
        <tr
          key={itemKey(item)}
          ref={measure}
          data-index={index}
          className="cursor-pointer bg-muted/30 hover:bg-muted/50"
          onClick={() => onToggleGroup(item.group.key)}
        >
          <td colSpan={COLUMN_COUNT} className="px-3 py-1.5 font-medium">
            <span className="inline-flex items-center gap-1.5">
              <MorphIcon icon={item.collapsed ? ChevronRight : ChevronDown} className="size-3.5" />
              {item.group.label}
              <Badge variant="secondary" className="px-1.5 py-0 text-[10px]">
                {item.group.sessions.length}
              </Badge>
            </span>
          </td>
        </tr>
      );
    }
    const { session } = item;
    return (
      <SessionRow
        key={itemKey(item)}
        rowRef={measure}
        index={index}
        session={session}
        blocking={blocking.get(session.pid)}
        highlighted={highlightedPid === session.pid}
        acting={actingPid === session.pid}
        onJump={onJump}
        onCancel={onCancel}
        onTerminate={onTerminate}
      />
    );
  };

  if (!windowed) {
    return (
      <tbody className="divide-y divide-border/50">{items.map((item) => renderItem(item))}</tbody>
    );
  }
  const virtualItems = virtualizer.getVirtualItems();
  const top = virtualItems[0]?.start ?? 0;
  const bottom = virtualizer.getTotalSize() - (virtualItems.at(-1)?.end ?? 0);
  return (
    <tbody className="divide-y divide-border/50">
      {top > 0 && (
        <tr aria-hidden style={{ height: top }}>
          <td colSpan={COLUMN_COUNT} className="p-0" />
        </tr>
      )}
      {virtualItems.map((virtualItem) => renderItem(items[virtualItem.index], virtualItem.index))}
      {bottom > 0 && (
        <tr aria-hidden style={{ height: bottom }}>
          <td colSpan={COLUMN_COUNT} className="p-0" />
        </tr>
      )}
    </tbody>
  );
}

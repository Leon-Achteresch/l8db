import { type FocusEvent, type RefObject, useLayoutEffect, useRef } from "react";
import { type RowWindow, trackRows } from "@/lib/keyboard-nav";

export const STICKY_TOP = 72;

export function useRowFocus(
  listRef: RefObject<HTMLElement | null>,
  { first, last, count, label, reveal }: Omit<RowWindow, "focused">,
) {
  const rows = useRef<RowWindow>({ first, last, count, label, reveal, focused: null });
  Object.assign(rows.current, { first, last, count, label, reveal });

  useLayoutEffect(() => {
    const list = listRef.current;
    if (!list) return;
    trackRows(list, rows.current);
    const { focused } = rows.current;
    if (focused === null) return;
    const active = document.activeElement;
    if (focused < first || focused >= last) {
      if (active === document.body) list.focus({ preventScroll: true });
    } else if (active === list)
      list.children[focused - first]
        ?.querySelector<HTMLElement>("[data-press]")
        ?.focus({ preventScroll: true });
  });

  return {
    onFocus: ({ currentTarget, target }: FocusEvent<HTMLElement>) => {
      const index = [...currentTarget.children].findIndex((row) => row.contains(target));
      if (index >= 0) rows.current.focused = rows.current.first + index;
    },
    onBlur: ({ currentTarget, relatedTarget, target }: FocusEvent<HTMLElement>) => {
      if (!currentTarget.contains(target) || currentTarget.contains(relatedTarget)) return;
      if (relatedTarget ? relatedTarget.closest('[role="menu"]') : !document.hasFocus()) return;
      rows.current.focused = null;
    },
  };
}

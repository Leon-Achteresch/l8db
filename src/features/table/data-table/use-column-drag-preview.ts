import type { Column } from "@tanstack/react-table";
import { type RefObject, useEffect, useRef } from "react";
import { flushSync } from "react-dom";
import type { TableRow } from "../data-table-types";
import {
  type ColumnDragLayout,
  columnDragBounds,
  columnDragTarget,
  columnDropLeft,
  columnEdgeScroll,
  columnPinnedWidth,
  columnRestLeft,
} from "./column-drag-target";
import { INDEX_COLUMN } from "./constants";

const LIFTED = "data-column-lift";
const DROP = "data-column-drop";
const DROP_VARS = [
  "--column-drop-x",
  "--column-drop-width",
  "--column-index-width",
  "--column-pinned-width",
];
const SLIDE_MS = 200;
const INTENT = 4;

type Slide = { from: number; to: number; start: number };

type DragState = {
  ids: string[];
  layout: ColumnDragLayout;
  to: number;
  left: number;
  landed: boolean;
  slides: Map<string, Slide>;
  slideMs: number;
  grabLeft: number;
  startPointer: number;
  pointer: number;
  viewLeft: number;
  viewWidth: number;
  maxScroll: number;
  scrollLeftArmed: boolean;
  scrollRightArmed: boolean;
  carry: number;
  time: number;
  frame: number;
  kept: boolean;
  onScroll: () => void;
};

type Options = {
  scope: string;
  scrollRef: RefObject<HTMLDivElement | null>;
  visibleColumns: Column<TableRow, unknown>[];
  columnWidths: number[];
  keepColumn: (column: string | null) => void;
  onMove: (visibleOrder: string[], column: string, pin: boolean) => void;
};

export function useColumnDragPreview({
  scope,
  scrollRef,
  keepColumn,
  onMove,
  ...current
}: Options) {
  const backdropRef = useRef<HTMLDivElement>(null);
  const slotRef = useRef<HTMLDivElement>(null);
  const drag = useRef<DragState | null>(null);
  const pending = useRef<(() => void) | null>(null);
  const applied = useRef(new Map<HTMLElement, string>());
  const shownSlot = useRef("");
  const columns = useRef(current);
  columns.current = current;

  const table = () =>
    scrollRef.current?.querySelector<HTMLElement>(`[data-column-scope="${scope}"]`) ?? null;

  const indexHeader = () =>
    table()?.querySelector<HTMLElement>(":scope > thead > tr > th:not([data-column-id])") ?? null;

  const showSlot = (layout: ColumnDragLayout, to: number) => {
    const { widths, from, pinnedCount, scrollLeft } = layout;
    const pinned = to < pinnedCount;
    const values = [
      columnDropLeft(layout, to),
      pinned ? widths[from] : 0,
      widths[0],
      columnPinnedWidth(layout, to) - widths[0],
    ];
    const key = `${values.join(" ")} ${scrollLeft}`;
    if (key === shownSlot.current) return;
    shownSlot.current = key;
    const backdrop = backdropRef.current;
    const slot = slotRef.current;
    const header = indexHeader();
    if (backdrop) {
      backdrop.hidden = false;
      backdrop.style.width = `${values[3]}px`;
      backdrop.style.translate = `${widths[0] + scrollLeft}px 0`;
    }
    if (slot) {
      slot.hidden = false;
      slot.toggleAttribute("data-pinned", pinned);
      slot.style.width = `${widths[from]}px`;
      slot.style.translate = `${values[0] + scrollLeft}px 0`;
    }
    if (header) {
      header.setAttribute(DROP, "");
      for (const [index, name] of DROP_VARS.entries())
        header.style.setProperty(name, `${values[index]}px`);
    }
  };

  const clear = () => {
    for (const cell of applied.current.keys()) {
      cell.removeAttribute(LIFTED);
      cell.style.removeProperty("translate");
    }
    applied.current.clear();
    shownSlot.current = "";
    for (const overlay of [backdropRef.current, slotRef.current]) {
      if (!overlay) continue;
      overlay.hidden = true;
      overlay.removeAttribute("style");
      overlay.removeAttribute("data-pinned");
    }
    const header = indexHeader();
    header?.removeAttribute(DROP);
    for (const name of DROP_VARS) header?.style.removeProperty(name);
  };

  const finish = () => {
    const state = drag.current;
    drag.current = null;
    if (state) {
      cancelAnimationFrame(state.frame);
      scrollRef.current?.removeEventListener("scroll", state.onScroll);
    }
    const commit = pending.current;
    pending.current = null;
    if (commit) flushSync(commit);
    clear();
  };

  const keep = (state: DragState) => {
    if (state.kept) return;
    state.kept = true;
    keepColumn(state.ids[state.layout.from]);
  };

  const aim = (state: DragState) => {
    const [min, max] = columnDragBounds(state.layout);
    state.left = Math.min(Math.max(state.grabLeft + state.pointer - state.startPointer, min), max);
    state.to = columnDragTarget(state.layout, state.left, state.to);
  };

  const eased = (state: DragState, active: Slide, time: number) => {
    const progress =
      state.slideMs > 0 ? Math.min(Math.max((time - active.start) / state.slideMs, 0), 1) : 1;
    return active.from + (active.to - active.from) * (1 - (1 - progress) ** 3);
  };

  const slide = (state: DragState, column: string, target: number, time: number) => {
    const active = state.slides.get(column);
    const value = active ? eased(state, active, time) : 0;
    if ((active?.to ?? 0) !== target) {
      state.slides.set(column, { from: value, to: target, start: time });
      return value;
    }
    if (active && time - active.start >= state.slideMs) {
      if (target === 0) state.slides.delete(column);
      return target;
    }
    return value;
  };

  const paint = (state: DragState, time: number) => {
    const { ids, layout, to, slides } = state;
    const { from, widths } = layout;
    const lifted = ids[from];
    const shift = to > from ? -widths[from] : widths[from];
    const shifted = new Set(to > from ? ids.slice(from + 1, to + 1) : ids.slice(to, from));
    const offsets = new Map<string, string>();
    for (const column of new Set([...shifted, ...slides.keys()])) {
      if (column === lifted) continue;
      const value = slide(state, column, shifted.has(column) ? shift : 0, time);
      if (value !== 0 || shifted.has(column)) offsets.set(column, `${value}px 0`);
    }
    const rest = state.left - columnRestLeft(layout, from);
    offsets.set(lifted, `${state.landed ? slide(state, lifted, rest, time) : rest}px 0`);
    showSlot(layout, to);
    for (const cell of table()?.querySelectorAll<HTMLElement>(
      ":scope > thead > tr > th[data-column-id], :scope > tbody > tr > td[data-col]",
    ) ?? []) {
      const column = cell.dataset.columnId ?? cell.dataset.col ?? "";
      const next = offsets.get(column) ?? "";
      const previous = applied.current.get(cell);
      if (previous === next) continue;
      if (previous === undefined && next === "") continue;
      applied.current.set(cell, next);
      cell.toggleAttribute(LIFTED, column === lifted);
      cell.style.translate = next;
    }
  };

  const settled = (state: DragState, time: number) =>
    [...state.slides.values()].every((active) => time - active.start >= state.slideMs);

  const tick = (time: number) => {
    const state = drag.current;
    const scroller = scrollRef.current;
    if (!state || !scroller) return;
    const elapsed = Math.min(Math.max(time - state.time, 0), 50);
    state.time = time;
    if (state.landed) {
      paint(state, time);
      if (settled(state, time)) finish();
      else state.frame = requestAnimationFrame(tick);
      return;
    }
    const { layout } = state;
    const pointer = state.pointer - state.viewLeft;
    const boundary = columnPinnedWidth(layout, layout.from);
    const speed = columnEdgeScroll(pointer, boundary, state.viewWidth);
    const allowed =
      speed < 0
        ? state.scrollLeftArmed && (layout.pinnedCount === 1 || pointer >= boundary)
        : state.scrollRightArmed;
    if (!allowed || speed === 0) state.carry = 0;
    else {
      state.carry += speed * elapsed;
      const step = Math.trunc(state.carry);
      state.carry -= step;
      const next = Math.min(Math.max(layout.scrollLeft + step, 0), state.maxScroll);
      if (next !== layout.scrollLeft) {
        layout.scrollLeft = next;
        scroller.scrollLeft = next;
        keep(state);
      }
    }
    aim(state);
    paint(state, time);
    state.frame = requestAnimationFrame(tick);
  };

  const move = (pointer: number) => {
    const state = drag.current;
    if (!state || state.landed) return;
    state.pointer = pointer;
    const { layout } = state;
    const speed = columnEdgeScroll(
      pointer - state.viewLeft,
      columnPinnedWidth(layout, layout.from),
      state.viewWidth,
    );
    if (speed >= 0 || pointer < state.startPointer - INTENT) state.scrollLeftArmed = true;
    if (speed <= 0 || pointer > state.startPointer + INTENT) state.scrollRightArmed = true;
  };

  const measure = () => {
    const { visibleColumns, columnWidths } = columns.current;
    const grid = table();
    const total = columnWidths.reduce((sum, width) => sum + width, 0);
    const scale = Math.max(1, (grid?.getBoundingClientRect().width ?? 0) / total);
    const shown = new Map<string, number>();
    for (const header of grid?.querySelectorAll<HTMLElement>(":scope > thead > tr > th") ?? [])
      shown.set(header.dataset.columnId ?? INDEX_COLUMN, header.getBoundingClientRect().width);
    return visibleColumns.map(
      (column, index) => shown.get(column.id) ?? columnWidths[index] * scale,
    );
  };

  const start = (id: string, pointer: number) => {
    const landing = drag.current?.landed ? drag.current : null;
    const slides = new Map<string, Slide>();
    const time = performance.now();
    if (landing)
      for (const [column, active] of landing.slides) {
        const offset = eased(landing, active, landing.time) - active.to;
        if (offset !== 0) slides.set(column, { from: offset, to: 0, start: time });
      }
    finish();
    const scroller = scrollRef.current;
    const { visibleColumns } = columns.current;
    const from = visibleColumns.findIndex((column) => column.id === id);
    if (!scroller || from < 1) return;
    const carried = slides.get(id)?.from ?? 0;
    slides.delete(id);
    const layout: ColumnDragLayout = {
      widths: measure(),
      pinnedCount: visibleColumns.filter(
        (column) => column.id === INDEX_COLUMN || column.getIsPinned(),
      ).length,
      from,
      scrollLeft: scroller.scrollLeft,
    };
    const state: DragState = {
      ids: visibleColumns.map((column) => column.id),
      layout,
      to: from,
      left: 0,
      landed: false,
      slides,
      slideMs: matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : SLIDE_MS,
      grabLeft: columnRestLeft(layout, from) + carried,
      startPointer: pointer,
      pointer,
      viewLeft: scroller.getBoundingClientRect().left,
      viewWidth: scroller.clientWidth,
      maxScroll: scroller.scrollWidth - scroller.clientWidth,
      scrollLeftArmed: false,
      scrollRightArmed: false,
      carry: 0,
      time,
      frame: 0,
      kept: false,
      onScroll: () => {
        layout.scrollLeft = scroller.scrollLeft;
        keep(state);
      },
    };
    drag.current = state;
    scroller.addEventListener("scroll", state.onScroll, { passive: true });
    move(pointer);
    tick(state.time);
  };

  const end = (canceled: boolean) => {
    const state = drag.current;
    if (!state || state.landed) return;
    aim(state);
    scrollRef.current?.removeEventListener("scroll", state.onScroll);
    const { visibleColumns } = columns.current;
    const { ids, layout } = state;
    const { from, pinnedCount } = layout;
    const moved =
      !canceled &&
      state.to !== from &&
      ids.length === visibleColumns.length &&
      ids.every((id, index) => visibleColumns[index].id === id);
    if (!moved) state.to = from;
    const slot = state.to;
    const lifted = state.left - columnRestLeft(layout, from);
    state.landed = true;
    state.left = columnDropLeft(layout, slot);
    state.slides.set(ids[from], { from: lifted, to: lifted, start: state.time - state.slideMs });
    const order = ids.slice(1);
    order.splice(slot - 1, 0, ...order.splice(from - 1, 1));
    pending.current = () => {
      if (moved) onMove(order, ids[from], slot < pinnedCount);
      if (state.kept) keepColumn(null);
    };
    paint(state, state.time);
  };

  useEffect(() => {
    const commit = () => {
      const run = pending.current;
      pending.current = null;
      run?.();
    };
    window.addEventListener("pagehide", commit);
    return () => {
      window.removeEventListener("pagehide", commit);
      if (drag.current) cancelAnimationFrame(drag.current.frame);
      commit();
    };
  }, []);

  return { backdropRef, slotRef, start, move, end };
}

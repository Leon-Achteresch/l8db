import type { KeyboardEvent } from "react";

const FOCUSABLE =
  'button:not([disabled]), a[href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

const PREFERRED = [
  '[role="grid"]',
  '[role="treegrid"]',
  '[role="tab"][aria-selected="true"]',
  ".monaco-editor textarea",
  '[data-active="true"]',
  '[aria-current="page"]',
];

export function stepIndex(
  current: number,
  length: number,
  key: string,
  orientation: "horizontal" | "vertical",
): number | null {
  if (length === 0) return null;
  const forward = orientation === "horizontal" ? "ArrowRight" : "ArrowDown";
  const backward = orientation === "horizontal" ? "ArrowLeft" : "ArrowUp";
  if (key === "Home") return 0;
  if (key === "End") return length - 1;
  if (key === forward) return current < 0 ? 0 : Math.min(current + 1, length - 1);
  if (key === backward) return current < 0 ? 0 : Math.max(current - 1, 0);
  return null;
}

export function typeAheadIndex(labels: string[], start: number, query: string): number | null {
  const wanted = query.toLowerCase();
  if (!wanted) return null;
  for (let offset = 1; offset <= labels.length; offset++) {
    const index = (start + offset) % labels.length;
    if (labels[index].trim().toLowerCase().startsWith(wanted)) return index;
  }
  return null;
}

export function nextRegionIndex(current: number, length: number, direction: 1 | -1): number {
  if (length === 0) return -1;
  if (current < 0) return direction === 1 ? 0 : length - 1;
  return (current + direction + length) % length;
}

function visible(element: HTMLElement): boolean {
  return !element.closest("[inert]") && element.getClientRects().length > 0;
}

export function focusRegions(root: ParentNode = document): HTMLElement[] {
  const all = [...root.querySelectorAll<HTMLElement>("[data-focus-region]")];
  return all.filter(
    (region) => visible(region) && !all.some((other) => other !== region && region.contains(other)),
  );
}

export function focusInto(region: HTMLElement): boolean {
  const initial = region.dataset.focusInitial?.split("|") ?? [];
  for (const selector of [...initial, ...PREFERRED]) {
    const target = region.querySelector<HTMLElement>(selector);
    if (target && visible(target)) {
      if (target.tabIndex < 0 && !target.matches(FOCUSABLE)) target.tabIndex = -1;
      target.focus();
      if (region.contains(document.activeElement)) return true;
    }
  }
  const first = [...region.querySelectorAll<HTMLElement>(FOCUSABLE)].find(visible);
  if (first) {
    first.focus();
    return true;
  }
  if (!region.hasAttribute("tabindex")) region.tabIndex = -1;
  region.focus();
  return document.activeElement === region;
}

export function cycleFocusRegion(direction: 1 | -1): string | null {
  const regions = focusRegions();
  const active = document.activeElement;
  const current = regions.findIndex((region) => active && region.contains(active));
  let index = current;
  for (let attempt = 0; attempt < regions.length; attempt++) {
    index = nextRegionIndex(index, regions.length, direction);
    const region = regions[index];
    if (focusInto(region)) return region.dataset.focusRegion ?? null;
  }
  return null;
}

export function focusRegionByName(name: string): boolean {
  const region = focusRegions().find((entry) => entry.dataset.focusRegion === name);
  return region ? focusInto(region) : false;
}

const SIDEBAR_ITEMS = '[data-sidebar="menu-button"], [data-sidebar="menu-sub-button"]';
const PRESS_ITEMS = "[data-press]";
let typed = "";
let typedAt = 0;

export interface RowWindow {
  first: number;
  last: number;
  count: number;
  focused: number | null;
  label: (index: number) => string;
  reveal: (index: number) => void;
}

type Stop = HTMLElement | { list: HTMLElement; index: number };

const rowWindows = new WeakMap<Element, RowWindow>();

function listOf(element: HTMLElement): HTMLElement | null {
  let list = element.parentElement;
  while (list && !rowWindows.has(list)) list = list.parentElement;
  return list;
}

export function trackRows(list: HTMLElement, rows: RowWindow): void {
  rowWindows.set(list, rows);
}

function stopsIn(root: HTMLElement, selector: string): Stop[] {
  const stops: Stop[] = [];
  let list: HTMLElement | null = null;
  const addHidden = (from: number, to: number) => {
    if (list) for (let index = from; index < to; index++) stops.push({ list, index });
  };
  const finish = () => {
    const rows = list && rowWindows.get(list);
    if (rows) addHidden(rows.last, rows.count);
  };
  for (const item of root.querySelectorAll<HTMLElement>(selector)) {
    if (!visible(item)) continue;
    const next = listOf(item);
    if (next !== list) {
      finish();
      list = next;
      addHidden(0, (list && rowWindows.get(list)?.first) ?? 0);
    }
    stops.push(item);
  }
  finish();
  return stops;
}

function focusStop(stop: Stop): void {
  if (stop instanceof HTMLElement) {
    stop.focus({ preventScroll: true });
    stop.scrollIntoView({ block: "nearest" });
    return;
  }
  const rows = rowWindows.get(stop.list);
  if (!rows) return;
  rows.focused = stop.index;
  stop.list.focus({ preventScroll: true });
  rows.reveal(stop.index);
}

function labelOf(stop: Stop): string {
  if (stop instanceof HTMLElement) return stop.textContent ?? "";
  return rowWindows.get(stop.list)?.label(stop.index) ?? "";
}

export function typedMatch(event: KeyboardEvent, labels: string[], current: number): number | null {
  const going = event.timeStamp - typedAt <= 700;
  if (event.key.length !== 1 || (event.key === " " && !going)) return null;
  if (event.key === " ") event.preventDefault();
  typed = going ? typed + event.key : event.key;
  typedAt = event.timeStamp;
  return typeAheadIndex(labels, typed.length > 1 ? current - 1 : current, typed);
}

function moveThrough(event: KeyboardEvent<HTMLElement>, stops: Stop[], current: number): void {
  const step = stepIndex(current, stops.length, event.key, "vertical");
  if (step !== null) {
    event.preventDefault();
    focusStop(stops[step]);
    return;
  }
  const match = event.key.length === 1 ? typedMatch(event, stops.map(labelOf), current) : null;
  if (match === null) return;
  event.preventDefault();
  focusStop(stops[match]);
}

function stopIndex(stops: Stop[], target: HTMLElement): number {
  const parked = rowWindows.get(target);
  if (!parked)
    return stops.findIndex(
      (stop) => stop instanceof HTMLElement && (stop === target || stop.contains(target)),
    );
  const index = parked.focused ?? parked.first;
  const row = target.children[index - parked.first];
  return stops.findIndex((stop) =>
    stop instanceof HTMLElement
      ? row?.contains(stop)
      : stop.list === target && stop.index === index,
  );
}

export const ignoresList = (event: KeyboardEvent<HTMLElement>) =>
  event.defaultPrevented ||
  event.altKey ||
  event.ctrlKey ||
  event.metaKey ||
  !event.currentTarget.contains(event.target as Node);

export function rowListKeyDown(event: KeyboardEvent<HTMLElement>): void {
  if (ignoresList(event)) return;
  const stops = stopsIn(event.currentTarget, PRESS_ITEMS);
  const current = stopIndex(stops, event.target as HTMLElement);
  if (current >= 0) moveThrough(event, stops, current);
}

export function sidebarListKeyDown(event: KeyboardEvent<HTMLElement>): void {
  if (ignoresList(event)) return;
  const target = event.target as HTMLElement;
  const inInput = target.matches("input, textarea, [contenteditable='true']");
  if (inInput && event.key !== "ArrowDown") return;
  const stops = stopsIn(event.currentTarget, SIDEBAR_ITEMS);
  if (stops.length === 0) return;
  if (inInput) {
    event.preventDefault();
    focusStop(stops[0]);
    return;
  }
  const current = stopIndex(stops, target);
  if (current < 0) return;
  const item = stops[current];
  if (event.key === "ArrowRight" || event.key === "ArrowLeft") {
    if (!(item instanceof HTMLElement)) return;
    const open = event.key === "ArrowRight";
    const expanded = item.getAttribute("aria-expanded");
    if (expanded === (open ? "false" : "true")) {
      event.preventDefault();
      item.click();
    } else if (open && expanded === "true" && stops[current + 1]) {
      event.preventDefault();
      focusStop(stops[current + 1]);
    }
    return;
  }
  moveThrough(event, stops, current);
}

export function tabListKeyDown(event: KeyboardEvent<HTMLElement>): void {
  if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) return;
  const tabs = [...event.currentTarget.querySelectorAll<HTMLElement>('[role="tab"]')];
  const current = tabs.indexOf(event.target as HTMLElement);
  if (current < 0) return;
  const step = stepIndex(current, tabs.length, event.key, "horizontal");
  if (step === null) return;
  event.preventDefault();
  tabs[step].focus();
  tabs[step].scrollIntoView({ block: "nearest", inline: "nearest" });
}

const OVERLAY =
  '[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"], [data-radix-popper-content-wrapper]';

let lastOutside: HTMLElement | null = null;
let lastList: HTMLElement | null = null;
let pressed: Element | null = null;
let rescued: Element | null = null;
let usesKeys = false;

export function returnFocusTo(target: HTMLElement): void {
  const options = usesKeys ? { preventScroll: true } : { preventScroll: true, focusVisible: false };
  target.focus(options);
}

function outsideFocus(): HTMLElement | null {
  if (lastOutside?.isConnected) return lastOutside;
  const rows = lastList?.isConnected && rowWindows.get(lastList);
  if (!lastList || !rows || rows.focused === null) return null;
  const row = lastList.children[rows.focused - rows.first];
  return row?.querySelector<HTMLElement>(PRESS_ITEMS) ?? lastList;
}

export const wasRescued = (element: Element): boolean => element === rescued;

export function keepsPressedFocus(active: Element | null): boolean {
  const holder = active && active !== document.body ? active : outsideFocus();
  if (!pressed || !holder) return false;
  return holder.closest('[data-focus-region="sidebar"]')?.contains(pressed) ?? false;
}

export function focusOrigin(): HTMLElement | null {
  const active = document.activeElement;
  const passing = '[role="menu"], [data-modal][data-state="closed"]';
  if (active instanceof HTMLElement && active !== document.body && !active.closest(passing))
    return active;
  return outsideFocus();
}

export function installFocusRescue(): () => void {
  let frame = 0;
  const onFocusIn = (event: FocusEvent) => {
    rescued = null;
    if (!(event.target instanceof HTMLElement) || event.target.closest(OVERLAY)) return;
    lastOutside = event.target;
    lastList = listOf(event.target);
  };
  const onFocusOut = (event: FocusEvent) => {
    if (event.relatedTarget || !(event.target instanceof HTMLElement)) return;
    const lost = event.target;
    const fromOverlay = Boolean(lost.closest(OVERLAY));
    const region = lost.closest<HTMLElement>("[data-focus-region]");
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(() => {
      if (document.activeElement !== document.body || !document.hasFocus()) return;
      if (fromOverlay ? !lastOutside : lost.isConnected) return;
      const outside = fromOverlay || lost === lastOutside ? outsideFocus() : null;
      if (outside && visible(outside)) {
        returnFocusTo(outside);
        return;
      }
      const target =
        region?.isConnected && visible(region)
          ? region
          : focusRegions().find((entry) => entry.dataset.focusRegion === "content");
      if (target && focusInto(target)) rescued = document.activeElement;
    });
  };
  const onMouseDown = (event: MouseEvent) => {
    pressed = event.target instanceof Element ? event.target : null;
    usesKeys = false;
  };
  const onKeyDown = () => {
    usesKeys = true;
    pressed = null;
  };
  document.addEventListener("focusin", onFocusIn);
  document.addEventListener("focusout", onFocusOut);
  document.addEventListener("mousedown", onMouseDown, true);
  document.addEventListener("keydown", onKeyDown, true);
  return () => {
    cancelAnimationFrame(frame);
    document.removeEventListener("mousedown", onMouseDown, true);
    document.removeEventListener("keydown", onKeyDown, true);
    document.removeEventListener("focusin", onFocusIn);
    document.removeEventListener("focusout", onFocusOut);
  };
}

export function focusNeighborTab(tab: HTMLElement): void {
  const list = tab.closest('[role="tablist"]');
  if (!list) return;
  const tabs = [...list.querySelectorAll<HTMLElement>('[role="tab"]')];
  const index = tabs.indexOf(tab);
  const neighbor = tabs[index + 1] ?? tabs[index - 1];
  if (!neighbor) return;
  neighbor.tabIndex = 0;
  neighbor.focus();
}

import { useConnectionsStore } from "@/lib/connections";
import { TOUR_CHAPTERS } from "@/lib/tour/chapters";
import type { TourChapter, TourSkipIf, TourWait } from "@/lib/tour/types";

export function nextTourPosition(
  chapterIndex: number,
  stepIndex: number,
  chapters: TourChapter[] = TOUR_CHAPTERS,
) {
  const chapter = chapters[chapterIndex];
  if (!chapter) return null;
  if (stepIndex + 1 < chapter.steps.length) {
    return { chapterIndex, stepIndex: stepIndex + 1 };
  }
  if (chapterIndex + 1 < chapters.length) {
    return { chapterIndex: chapterIndex + 1, stepIndex: 0 };
  }
  return null;
}

export function prevTourPosition(
  chapterIndex: number,
  stepIndex: number,
  chapters: TourChapter[] = TOUR_CHAPTERS,
) {
  if (stepIndex > 0) return { chapterIndex, stepIndex: stepIndex - 1 };
  if (chapterIndex > 0) {
    const prev = chapters[chapterIndex - 1];
    return { chapterIndex: chapterIndex - 1, stepIndex: prev.steps.length - 1 };
  }
  return null;
}

const LAYOUT_CHECK_MS = 200;
const LAYOUT_ATTRIBUTES = [
  "class",
  "style",
  "hidden",
  "open",
  "data-state",
  "data-tour",
  "aria-hidden",
];
const LAYOUT_EVENTS = ["transitionend", "animationend", "load"] as const;

function insideTourUi(node: Node) {
  const element = node.nodeType === 1 ? (node as Element) : node.parentElement;
  return Boolean(element?.closest("[data-tour-ui]"));
}

export function watchLayout(onChange: () => void): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const schedule = () => {
    timer ??= setTimeout(() => {
      timer = undefined;
      onChange();
    }, LAYOUT_CHECK_MS);
  };
  const observer = new MutationObserver((records) => {
    if (timer === undefined && records.some((record) => !insideTourUi(record.target))) schedule();
  });
  observer.observe(document.body, {
    childList: true,
    subtree: true,
    characterData: true,
    attributes: true,
    attributeFilter: LAYOUT_ATTRIBUTES,
  });
  for (const type of LAYOUT_EVENTS) document.addEventListener(type, schedule, true);
  return () => {
    clearTimeout(timer);
    observer.disconnect();
    for (const type of LAYOUT_EVENTS) document.removeEventListener(type, schedule, true);
  };
}

export function selectorExists(selector: string) {
  if (typeof document === "undefined") return false;
  return Boolean(visibleElement(selector));
}

export function visibleElement(selector: string) {
  if (typeof document === "undefined") return null;
  const nodes = Array.from(document.querySelectorAll<HTMLElement>(selector));
  return (
    nodes.find((node) => {
      if (node.getAttribute("aria-hidden") === "true") return false;
      const rect = node.getBoundingClientRect();
      if (rect.width === 0 && rect.height === 0) return false;
      const style = window.getComputedStyle(node);
      return style.visibility !== "hidden" && style.display !== "none";
    }) ?? null
  );
}

const OVERLAYS = "[role='dialog'][data-state='open'], [role='alertdialog'][data-state='open']";

export function tourCovered(selector: string | null) {
  const overlays = Array.from(document.querySelectorAll(OVERLAYS));
  if (overlays.length === 0) return false;
  const target = selector ? visibleElement(selector) : null;
  return overlays.some((overlay) => !insideTourUi(overlay) && !overlay.contains(target));
}

export function firstTableTarget() {
  if (typeof document === "undefined") return null;
  return visibleElement("[data-tour='sidebar-table']");
}

export function shouldSkipStep(skipIf: TourSkipIf | undefined) {
  if (!skipIf) return false;
  const connections = useConnectionsStore.getState().connections.length;
  const active = Boolean(useConnectionsStore.getState().activeId);
  if (skipIf === "has-connection") return connections > 0;
  if (skipIf === "has-active") return active;
  if (skipIf === "no-connection") return !active;
  if (skipIf === "no-tables") return !firstTableTarget();
  if (skipIf === "editor-open") return selectorExists("[data-tour='connection-editor']");
  return false;
}

export function isWaitMet(wait: TourWait, baseline: number, clicked: boolean, pathname: string) {
  if (wait.type === "connection-added") {
    return useConnectionsStore.getState().connections.length > baseline;
  }
  if (wait.type === "active-connection") {
    return Boolean(useConnectionsStore.getState().activeId);
  }
  if (wait.type === "click") return clicked;
  if (wait.type === "route") return pathname.includes(wait.includes);
  return selectorExists(wait.selector);
}

export function clickSelector(selector: string) {
  const el = visibleElement(selector);
  if (!el) return false;
  el.click();
  return true;
}

export function waitForSelector(selector: string, timeoutMs = 4000) {
  return new Promise<boolean>((resolve) => {
    if (document.querySelector(selector)) {
      resolve(true);
      return;
    }
    const started = Date.now();
    const timer = window.setInterval(() => {
      if (document.querySelector(selector)) {
        window.clearInterval(timer);
        resolve(true);
        return;
      }
      if (Date.now() - started >= timeoutMs) {
        window.clearInterval(timer);
        resolve(false);
      }
    }, 80);
  });
}

import { createProblemDetector, type ProblemSignal, REACTION_MS } from "./detector";

export const INTERACTIVE =
  'button, a[href], summary, input[type="button"], input[type="submit"], [role="button"], [role="menuitem"], [role="menuitemcheckbox"], [role="menuitemradio"], [role="switch"], [role="checkbox"], [role="tab"], [role="treeitem"]';

const IPC_MS = 400;
const IPC_URL = /^(ipc:|https?:\/\/ipc\.localhost)/;

function inert(element: Element): boolean {
  return (
    (element as HTMLButtonElement).disabled === true ||
    element.getAttribute("aria-disabled") === "true" ||
    element.getAttribute("aria-selected") === "true" ||
    element.hasAttribute("aria-current") ||
    (element instanceof HTMLAnchorElement && element.href === window.location.href) ||
    element.closest(".monaco-editor") !== null
  );
}

function requestUrl(input: RequestInfo | URL): string {
  if (typeof input === "string") return input;
  return input instanceof URL ? input.href : input.url;
}

type SignalListener = (signal: ProblemSignal<Element>) => void;

const listeners = new Set<SignalListener>();
let uninstall: (() => void) | null = null;

export function onProblemSignal(listener: SignalListener): () => void {
  listeners.add(listener);
  uninstall ??= installProblemDetector((signal) => {
    for (const notify of listeners) notify(signal);
  });
  return () => {
    listeners.delete(listener);
    if (listeners.size > 0) return;
    uninstall?.();
    uninstall = null;
  };
}

function installProblemDetector(onSignal: SignalListener): () => void {
  const detector = createProblemDetector<Element>(onSignal);
  const timers = new Set<number>();
  let observer: MutationObserver | null = null;
  let watched: Element | null = null;
  let clickedAt = Number.NEGATIVE_INFINITY;
  let busy = 0;

  const REACTIONS = ["blur", "change", "focusin", "scroll", "copy"] as const;
  let reacting = false;

  const stop = () => {
    observer?.disconnect();
    observer = null;
    if (reacting) {
      reacting = false;
      for (const name of REACTIONS) window.removeEventListener(name, react, { capture: true });
    }
  };
  const react = () => {
    detector.reaction(performance.now());
    stop();
  };
  const watch = (element: Element) => {
    watched = element;
    if (!reacting) {
      reacting = true;
      for (const name of REACTIONS)
        window.addEventListener(name, react, { capture: true, passive: true });
    }
    if (observer) return;
    observer = new MutationObserver((records) => {
      const noise = (record: MutationRecord) => {
        const node = record.target instanceof Element ? record.target : record.target.parentElement;
        return (
          node?.closest('[aria-hidden="true"]') != null ||
          (record.type === "attributes" &&
            record.attributeName === "style" &&
            watched?.contains(record.target) === true)
        );
      };
      if (!records.every(noise)) react();
    });
    observer.observe(document.documentElement, {
      subtree: true,
      childList: true,
      attributes: true,
      characterData: true,
    });
  };
  const click = (event: MouseEvent) => {
    if (!event.isTrusted || event.detail === 0 || !(event.target instanceof Element)) return;
    const element = event.target.closest(INTERACTIVE);
    if (!element || inert(element)) return;
    const at = performance.now();
    clickedAt = at;
    detector.click(element, at);
    watch(element);
    const timer = window.setTimeout(() => {
      timers.delete(timer);
      if (busy > 0) detector.reaction(performance.now());
      detector.settle(element, at);
      if (timers.size === 0) stop();
    }, REACTION_MS);
    timers.add(timer);
  };

  const fetchInner = window.fetch;
  const fetchTracked: typeof window.fetch = (input, init) => {
    const answer = fetchInner.call(window, input, init);
    const at = performance.now();
    if (at - clickedAt > IPC_MS || !IPC_URL.test(requestUrl(input))) return answer;
    detector.reaction(at);
    busy++;
    const done = () => {
      busy--;
    };
    answer.then(done, done);
    return answer;
  };
  try {
    window.fetch = fetchTracked;
  } catch {}

  window.addEventListener("click", click, { capture: true, passive: true });

  return () => {
    window.removeEventListener("click", click, { capture: true });
    if (window.fetch === fetchTracked) window.fetch = fetchInner;
    for (const timer of timers) window.clearTimeout(timer);
    timers.clear();
    stop();
    detector.reset();
  };
}

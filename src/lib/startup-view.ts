export interface StartupBoot {
  view: string | null;
  covered: boolean;
  dark: boolean | null;
}

export interface HeldPress {
  down: MouseEvent;
  up: MouseEvent | null;
}

declare global {
  interface Window {
    __L8DB_STARTUP__?: StartupBoot;
    __L8DB_PRESS__?: HeldPress | null;
    __L8DB_COVER__?: (view: string) => void;
  }
}

export const STARTUP_VIEW_ID = "startup-view";

const CAPTURE_KEY = "l8db.startup.capture";

export const capturingStart =
  typeof sessionStorage !== "undefined" && sessionStorage.getItem(CAPTURE_KEY) !== null;

export function restartForCapture() {
  sessionStorage.setItem(CAPTURE_KEY, "1");
  addEventListener(
    "unhandledrejection",
    (event) => {
      event.preventDefault();
      event.stopImmediatePropagation();
    },
    true,
  );
  location.replace("/");
}

const MARK = "data-startup";
const NEVER = `[${MARK}="off"],[role="alert"],[role="dialog"],script,style,iframe,object,embed,video,audio,canvas,title,desc`;
const RENDERED = /^(class|style|type|placeholder|disabled|dir|hidden|open|role|rows|cols|size)$/;
const STATE_SELECTOR = /\[((?:data|aria)-[\w-]+)(?:[~|^$*]?="([^"]*)")?/g;
const MAX_NODES = 12_000;

function styledStates() {
  const styled = new Set<string>();
  for (const { cssRules } of document.styleSheets)
    for (const { cssText } of cssRules)
      for (const [, name, value = ""] of cssText.matchAll(STATE_SELECTOR))
        styled.add(name).add(`${name}=${value}`);
  return styled;
}

function keepRendered(target: Element, styled: Set<string>) {
  if (target.namespaceURI === "http://www.w3.org/2000/svg") return;
  for (const { name, value } of [...target.attributes]) {
    const image = name === "src" && /^(\/(?!\/)|data:image\/)/.test(value);
    if (RENDERED.test(name) || image || styled.has(`${name}=${value}`)) continue;
    if (styled.has(name)) target.setAttribute(name, "");
    else target.removeAttribute(name);
  }
}

function emptyBox(source: Element): Element | null {
  const { display, position } = getComputedStyle(source);
  if (display === "none" || position === "absolute" || position === "fixed") return null;
  const { width, height } = source.getBoundingClientRect();
  const box = document.createElement("div");
  box.className = source.getAttribute("class") ?? "";
  box.style.cssText = `display:${
    display.startsWith("inline") ? "inline-block" : "block"
  };visibility:hidden;box-sizing:border-box;flex:none;width:${width}px;height:${height}px`;
  return box;
}

export function serializeView(root: Element): string | null {
  let nodes = 0;
  const styled = styledStates();
  const copy = (source: Element, allowed: boolean): Element | null => {
    nodes++;
    const mark = source.getAttribute(MARK);
    const inside = !source.matches(NEVER) && (allowed || mark === "");
    const shown = inside || mark === "box";
    if (!shown && (source.matches(NEVER) || !source.querySelector(`[${MARK}]`)))
      return emptyBox(source);
    const target = source.cloneNode(false) as HTMLElement | SVGElement;
    keepRendered(target, styled);
    if (!shown) target.setAttribute(`${MARK}-bare`, "");
    if (source.scrollTop || source.scrollLeft)
      target.setAttribute(`${MARK}-scroll`, `${source.scrollTop},${source.scrollLeft}`);
    for (const child of source.childNodes) {
      if (child instanceof Element) {
        const copied = copy(child, inside);
        if (copied) target.append(copied);
      } else if (inside && child.nodeType === Node.TEXT_NODE) target.append(child.cloneNode());
    }
    return target;
  };
  const page = document.createElement("div");
  for (const { name, value } of document.documentElement.attributes) page.setAttribute(name, value);
  keepRendered(page, styled);
  const fonts = performance
    .getEntriesByType("resource")
    .filter(({ name }) => /\.woff2$/.test(name));
  page.setAttribute(`${MARK}-fonts`, fonts.map(({ name }) => new URL(name).pathname).join(" "));
  for (const child of root.children) {
    const copied = copy(child, false);
    if (copied) page.append(copied);
  }
  return nodes > MAX_NODES ? null : page.outerHTML;
}

function rowAt(target: Element, { clientX, clientY }: MouseEvent) {
  const row = target.closest("[data-press]");
  return row?.contains(document.elementFromPoint(clientX, clientY)) ? row : null;
}

function passRelease(target: Element, up: MouseEvent) {
  target.dispatchEvent(new MouseEvent("mouseup", up));
  if (rowAt(target, up)) target.dispatchEvent(new MouseEvent("click", up));
}

function awaitRelease(target: Element) {
  addEventListener(
    "mouseup",
    (up) => {
      let clicked = false;
      const seen = () => {
        clicked = true;
      };
      addEventListener("click", seen, { capture: true, once: true });
      setTimeout(() => {
        removeEventListener("click", seen, true);
        if (!clicked && rowAt(target, up)) target.dispatchEvent(new MouseEvent("click", up));
      });
    },
    { capture: true, once: true },
  );
}

export function releaseHeldPress(): boolean {
  const press = window.__L8DB_PRESS__;
  if (!press) return false;
  const target = document.elementFromPoint(press.down.clientX, press.down.clientY);
  if (!target || target.closest('[aria-busy="true"]')) return false;
  delete window.__L8DB_PRESS__;
  const row = target.closest("[data-press]");
  const handled = row && !target.dispatchEvent(new MouseEvent("mousedown", press.down));
  const field = handled ? null : target.closest<HTMLElement>('input, textarea, [tabindex="0"]');
  field?.focus({ focusVisible: field.matches("input, textarea") } as FocusOptions);
  if (row) press.up ? passRelease(target, press.up) : awaitRelease(target);
  return true;
}

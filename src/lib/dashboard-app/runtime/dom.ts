import type { AppReport } from "../protocol";
import { openUrl, post } from "./store";

const MAX_TEXT = 4000;
const MAX_OVERFLOW = 5;

function wireHandlers(element: Element): void {
  for (const { name, value } of [...element.attributes]) {
    if (!name.startsWith("on")) continue;
    element.removeAttribute(name);
    const handler = new Function("event", value);
    element.addEventListener(name.slice(2), function (this: Element, event) {
      if (handler.call(this, event) === false) event.preventDefault();
    });
  }
}

export function watchDom(html: boolean): void {
  const known = new Set<string>();
  const scan = (nodes: Iterable<Node>) => {
    let grown = false;
    for (const node of nodes) {
      if (!(node instanceof Element)) continue;
      for (const element of [node, ...node.querySelectorAll("*")]) {
        if (html) wireHandlers(element);
        for (const name of element.classList)
          if (!known.has(name)) {
            known.add(name);
            grown = true;
          }
      }
    }
    if (grown) post({ type: "classes", classes: [...known] });
  };
  scan([document.body]);
  new MutationObserver((records) =>
    scan(
      records.flatMap((record) =>
        record.type === "attributes" ? [record.target] : [...record.addedNodes],
      ),
    ),
  ).observe(document.body, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ["class"],
  });
  document.addEventListener("click", (event) => {
    const link = (event.target as Element | null)?.closest?.("a[href]");
    const href = link?.getAttribute("href") ?? "";
    if (!link || href.startsWith("#")) return;
    event.preventDefault();
    if (/^https:\/\//i.test(href)) openUrl(href);
  });
}

export function inspectDom(): AppReport {
  const root = document.body;
  const width = document.documentElement.clientWidth;
  const elements = [...root.querySelectorAll("*")].filter((node) => node.tagName !== "SCRIPT");
  const clipped = (node: Element) => {
    for (
      let parent = node.parentElement;
      parent && parent !== root;
      parent = parent.parentElement
    ) {
      const { overflowX } = getComputedStyle(parent);
      if (overflowX !== "visible") return true;
    }
    return false;
  };
  const overflow: string[] = [];
  for (const node of elements) {
    if (overflow.length >= MAX_OVERFLOW) break;
    const box = node.getBoundingClientRect();
    if (box.width === 0 || box.right <= width + 1 || clipped(node)) continue;
    const name = node.getAttribute("class")?.split(/\s+/).slice(0, 3).join(".") ?? "";
    overflow.push(
      `${node.tagName.toLowerCase()}${name ? `.${name}` : ""} ragt ${Math.round(box.right - width)} px heraus`,
    );
  }
  return {
    text: root.innerText
      .replace(/\n{2,}/g, "\n")
      .trim()
      .slice(0, MAX_TEXT),
    elements: elements.length,
    height: Math.round(document.documentElement.scrollHeight),
    overflow,
  };
}

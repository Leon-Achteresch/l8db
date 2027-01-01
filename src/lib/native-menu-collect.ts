import { type ContextMenuEntry, extendContextMenu, popupContextMenu } from "@/lib/db/menus";
import { chordFromHint, nativeKey, repairNextPointerDown } from "@/lib/native-menu";
import { type MenuPartKind, menuParts, setNativeMenus } from "@/lib/native-menu-mode";

const INTERACTIVE = "a, button, input, select, textarea, [contenteditable]";
const SILENT = '[aria-hidden="true"], [role="img"], [data-menu-part="shortcut"]';
const NEW_BADGE = '[role="img"][aria-label="Neu"]';
const SEEN_AFTER_MS = 2000;

export type MenuOutcome = "closed" | "again" | "html";

interface CollectedMenu {
  entries: ContextMenuEntry[];
  parts: Element[];
}

const kindOf = (element: Element) => element.getAttribute("data-menu-part") as MenuPartKind | null;
const partIn = (element: Element, kind: MenuPartKind) =>
  element.querySelector(`[data-menu-part="${kind}"]`);
const groupOf = (element: Element) => element.closest('[data-menu-part="radioGroup"]');
const propsOf = (element: Element) => menuParts.get(element) ?? {};

function textOf(node: Node, spaced = false): string {
  if (node instanceof Text) return node.data;
  if (!(node instanceof HTMLElement) || node.matches(SILENT)) return "";
  let text = "";
  let previous: Node | undefined;
  for (const child of node.childNodes) {
    const part = textOf(child);
    if (!part) continue;
    const texts = Number(child instanceof Text) + Number(previous instanceof Text);
    if (previous && (texts === 0 || (spaced && texts === 1))) text += " ";
    text += part;
    previous = child;
  }
  return text;
}

const labelOf = (element: Element) => textOf(element, true).replace(/\s+/g, " ").trim();

export function collectMenu(root: Element): CollectedMenu | null {
  const parts: Element[] = [];

  const readItem = (element: Element, checked?: boolean): ContextMenuEntry[] | null => {
    const { asChild, disabled, onClick } = propsOf(element);
    const label = labelOf(element);
    if (asChild || onClick || !label) return null;
    const hint = partIn(element, "shortcut")?.textContent;
    const key = hint ? nativeKey(chordFromHint(hint)) : undefined;
    const id = parts.push(element) - 1;
    return [{ kind: "item", id, label, enabled: !disabled, checked, key }];
  };

  const readPart = (element: Element): ContextMenuEntry[] | null => {
    switch (kindOf(element)) {
      case "item":
        return readItem(element);
      case "checkbox":
        return readItem(element, propsOf(element).checked === true);
      case "radio": {
        const group = groupOf(element);
        return group && readItem(element, propsOf(group).value === propsOf(element).value);
      }
      case "label":
        return [{ kind: "label", label: labelOf(element) }];
      case "separator":
        return [{ kind: "separator" }];
      case "sub": {
        const trigger = partIn(element, "subTrigger");
        const content = partIn(element, "subContent");
        const items = content && readEntries(content);
        if (!trigger || !items?.length) return null;
        const enabled = !propsOf(trigger).disabled;
        return [{ kind: "submenu", label: labelOf(trigger), enabled, items }];
      }
      default:
        return readEntries(element);
    }
  };

  const readEntries = (parent: Element): ContextMenuEntry[] | null => {
    const entries: ContextMenuEntry[] = [];
    for (const node of parent.childNodes) {
      if (node instanceof Text ? !node.data.trim() : (node as Element).matches(SILENT)) continue;
      const read = node instanceof Element ? readPart(node) : null;
      if (!read) return null;
      entries.push(...read);
    }
    return entries;
  };

  const entries = root.querySelector(INTERACTIVE) ? null : readEntries(root);
  return entries?.length ? { entries, parts } : null;
}

function select(element: Element): boolean {
  const { checked, disabled, value, onCheckedChange, onSelect } = propsOf(element);
  if (disabled) return false;
  const event = new CustomEvent("menu.itemSelect", { bubbles: true, cancelable: true });
  onSelect?.(event);
  onCheckedChange?.(checked !== true);
  const group = groupOf(element);
  if (group && value !== undefined) propsOf(group).onValueChange?.(value);
  return event.defaultPrevented;
}

function watchForMore(root: Element, shown: CollectedMenu): MutationObserver {
  let sent = shown.entries;
  const observer = new MutationObserver(() => {
    const entries = collectMenu(root)?.entries ?? [];
    const added = entries.slice(sent.length);
    const same = JSON.stringify(entries.slice(0, sent.length)) === JSON.stringify(sent);
    if (!same || !added.length || added.some((entry) => "id" in entry || "items" in entry)) return;
    sent = entries;
    void extendContextMenu(added).catch(() => undefined);
  });
  observer.observe(root, { childList: true, subtree: true });
  return observer;
}

export async function openNativeMenu(
  root: Element,
  at: { x: number; y: number },
): Promise<MenuOutcome> {
  const menu = collectMenu(root);
  if (!menu) return "html";
  const more = watchForMore(root, menu);
  const opened = performance.now();
  repairNextPointerDown();
  const closed = await popupContextMenu(menu.entries, at.x, at.y).catch(() => undefined);
  more.disconnect();
  if (closed?.picked === undefined) {
    setNativeMenus(false);
    return "html";
  }
  const picked = closed.picked === null ? undefined : menu.parts[closed.picked];
  const part = picked && root.contains(picked) ? picked : undefined;
  const used = new Set<Element | null | undefined>([part]);
  if (performance.now() - opened >= SEEN_AFTER_MS)
    for (const badge of root.querySelectorAll(NEW_BADGE)) used.add(badge.parentElement);
  const again = part ? select(part) : false;
  for (const element of used) element?.dispatchEvent(new MouseEvent("click"));
  return again ? "again" : "closed";
}

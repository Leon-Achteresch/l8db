import { invoke } from "./core";

export type ContextMenuEntry =
  | { kind: "separator" }
  | { kind: "label"; label: string }
  | { kind: "item"; id: number; label: string; enabled: boolean; checked?: boolean; key?: string }
  | { kind: "submenu"; label: string; enabled: boolean; items: ContextMenuEntry[] };

export interface MenuState {
  enabled: string[];
  keys: Record<string, string>;
}

export function popupContextMenu(
  entries: ContextMenuEntry[],
  x: number,
  y: number,
): Promise<{ picked: number | null }> {
  return invoke<{ picked: number | null }>("popup_context_menu", { entries, x, y });
}

export function extendContextMenu(entries: ContextMenuEntry[]): Promise<void> {
  return invoke<void>("extend_context_menu", { entries });
}

export function setMenuState(state: MenuState): Promise<void> {
  return invoke<void>("set_menu_state", { state });
}

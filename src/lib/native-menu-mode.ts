import { isTauri } from "@tauri-apps/api/core";
import { IS_MAC } from "@/lib/platform";

export type MenuPartKind =
  | "item"
  | "checkbox"
  | "radio"
  | "radioGroup"
  | "label"
  | "separator"
  | "shortcut"
  | "sub"
  | "subTrigger"
  | "subContent";

export interface MenuPartProps {
  asChild?: boolean;
  checked?: boolean | "indeterminate";
  disabled?: boolean;
  value?: string;
  onCheckedChange?: (checked: boolean) => void;
  onClick?: unknown;
  onSelect?: (event: Event) => void;
  onValueChange?: (value: string) => void;
}

export const menuParts = new WeakMap<Element, MenuPartProps>();

let enabled = IS_MAC && isTauri();

export const nativeMenusEnabled = () => enabled;

export function setNativeMenus(on: boolean) {
  enabled = on;
}

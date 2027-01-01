import { invoke } from "./core";

export interface MenuState {
  enabled: string[];
  keys: Record<string, string>;
}

export function setMenuState(state: MenuState): Promise<void> {
  return invoke<void>("set_menu_state", { state });
}

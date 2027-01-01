import { invoke } from "./core";

export interface DockEntry {
  id: string;
  name: string;
}

export function openAppWindow(connectionId?: string): Promise<void> {
  return invoke<void>("open_app_window", { connection: connectionId ?? null });
}

export interface TabWindow {
  label: string;
  connection: string | null;
  key: string;
}

export function openTabWindow(
  connection: string | null,
  key: string,
  path: string,
  title: string,
): Promise<void> {
  return invoke<void>("open_tab_window", { connection, key, path, title });
}

export function closeTabWindow(connection: string | null, key: string): Promise<void> {
  return invoke<void>("close_tab_window", { connection, key });
}

export function listTabWindows(): Promise<TabWindow[]> {
  return invoke<TabWindow[]>("tab_windows");
}

export function setDockRecents(recents: DockEntry[]): Promise<void> {
  return invoke<void>("set_dock_recents", { recents });
}

export function reportStartup(
  navigation: number,
  shell: number,
  ready: number,
): Promise<number | null> {
  return invoke<number | null>("report_startup", { navigation, shell, ready });
}

export function setWindowConnection(id: string | null): Promise<void> {
  return invoke<void>("set_window_connection", { id });
}

export function claimWindowConnection(id: string): Promise<void> {
  return invoke<void>("claim_window_connection", { id });
}

export function connectionInOtherWindow(id: string): Promise<boolean> {
  return invoke<boolean>("connection_in_other_window", { id });
}

export interface StartupState {
  view: string;
  dark: boolean;
  followsSystem: boolean;
  background: [number, number, number] | null;
  expires: number | null;
}

export type Closing = "stay" | "leave" | "picture";

export function startupPainted(): Promise<void> {
  return invoke<void>("startup_painted");
}

export function startupRemember(state: StartupState, html: string | null): Promise<void> {
  return invoke<void>("startup_remember", { state, html });
}

export function startupClose(blocked: boolean, force: boolean): Promise<Closing> {
  return invoke<Closing>("startup_close", { blocked, force });
}

export function startupLeaving(): Promise<boolean> {
  return invoke<boolean>("startup_leaving");
}

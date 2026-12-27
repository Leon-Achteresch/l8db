import { useSyncExternalStore } from "react";
import {
  type AppCall,
  type AppData,
  type AppFilter,
  type AppState,
  EMPTY_STATE,
  type FrameMessage,
} from "../protocol";

interface Snapshot {
  data: Record<string, AppData>;
  state: AppState;
  dark: boolean;
}

let snapshot: Snapshot = { data: {}, state: EMPTY_STATE, dark: false };
let port: MessagePort | null = null;
const listeners = new Set<() => void>();

export function connect(next: MessagePort, initial: Snapshot): void {
  port = next;
  snapshot = initial;
}

export function patch(next: Partial<Snapshot>): void {
  snapshot = { ...snapshot, ...next };
  for (const listener of listeners) listener();
}

export function current(): Snapshot {
  return snapshot;
}

export function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function post(message: FrameMessage): void {
  port?.postMessage(message);
}

export function call(request: AppCall): void {
  post({ type: "call", call: request });
}

function known(names: string[]): string {
  return names.length ? names.join(", ") : "keine";
}

export function dataOf(name: string): AppData {
  const data = snapshot.data[name];
  if (!data)
    throw new Error(
      `Daten „${name}“ gibt es nicht. Vorhanden: ${known(Object.keys(snapshot.data))}`,
    );
  return data;
}

export function filterOf(name: string): AppFilter {
  const filter = snapshot.state.filters.find((entry) => entry.name === name);
  if (!filter)
    throw new Error(
      `Filter „${name}“ gibt es nicht. Vorhanden: ${known(snapshot.state.filters.map((entry) => entry.name))}`,
    );
  return filter;
}

export type FilterValue = string | number | string[] | null;

export function setFilter(name: string, value: FilterValue): void {
  filterOf(name);
  const text = Array.isArray(value) ? JSON.stringify(value) : String(value ?? "");
  call({ method: "setFilter", name, value: text });
}

export function useData(name: string): AppData {
  return useSyncExternalStore(subscribe, () => dataOf(name));
}

export function useFilter(name: string) {
  const filter = useSyncExternalStore(subscribe, () => filterOf(name));
  const set = (value: FilterValue) => setFilter(name, value);
  return [filter.value, set, filter] as const;
}

export function usePeriod() {
  const period = useSyncExternalStore(subscribe, () => snapshot.state.period);
  return [period, (next: string | null) => call({ method: "setPeriod", period: next })] as const;
}

export function usePage() {
  const state = useSyncExternalStore(subscribe, () => snapshot.state);
  return [state.page, (page: string) => call({ method: "goToPage", page }), state.pages] as const;
}

export function useTheme() {
  const dark = useSyncExternalStore(subscribe, () => snapshot.dark);
  return { dark };
}

export function openUrl(url: string): void {
  call({ method: "openUrl", url: String(url) });
}

import { isTauri } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { useAiAccess } from "@/lib/ai/access";
import { menuState } from "@/lib/app-menu-state";
import { appRouter } from "@/lib/app-router";
import { useConnectionsStore } from "@/lib/connections";
import { setMenuState } from "@/lib/db/menus";
import { emitHotkeyAction, useHotkeysStore, watchHotkeyActions } from "@/lib/hotkeys";
import { openModal } from "@/lib/open-layers";
import { IS_MAC } from "@/lib/platform";
import { useSettingsStore } from "@/lib/settings";
import { useSplitView } from "@/lib/split-view";
import { useTableTabs } from "@/lib/table-tabs";

const PUBLISH_DELAY_MS = 100;

const currentState = () =>
  menuState(appRouter()?.state.location.pathname.startsWith("/query") ?? false);

export function runMenuCommand(id: string): void {
  if (!currentState().enabled.includes(id)) return;
  if (!/^(view\.zoom|focus\.)/.test(id))
    document.activeElement
      ?.closest<HTMLElement>("[data-grid-scroll] :is(input, select, textarea)")
      ?.blur();
  emitHotkeyAction(id);
}

export function initAppMenu(): () => void {
  if (!IS_MAC || !isTauri()) return () => undefined;
  let sent = "";
  let timer: ReturnType<typeof setTimeout> | undefined;
  const watchLayers = () => {
    layers.disconnect();
    const modal = openModal();
    if (modal) layers.observe(modal, { attributeFilter: ["data-state"] });
    let node = modal?.parentElement ?? document.getElementById("root");
    for (; node; node = node.parentElement) layers.observe(node, { childList: true });
  };
  const publish = () => {
    timer = undefined;
    watchLayers();
    const state = currentState();
    const json = JSON.stringify(state);
    if (json === sent) return;
    sent = json;
    void setMenuState(state).catch(() => {
      sent = "";
    });
  };
  const schedule = () => {
    timer ??= setTimeout(publish, PUBLISH_DELAY_MS);
  };
  const resend = () => {
    sent = "";
    schedule();
  };
  const layers = new MutationObserver(schedule);
  const stops = [
    watchHotkeyActions(schedule),
    useAiAccess.subscribe(schedule),
    useConnectionsStore.subscribe(schedule),
    useHotkeysStore.subscribe(schedule),
    useSettingsStore.subscribe(schedule),
    useSplitView.subscribe(schedule),
    useTableTabs.subscribe(schedule),
    appRouter()?.subscribe("onResolved", schedule),
    () => layers.disconnect(),
    () => document.removeEventListener("visibilitychange", resend),
    () => document.removeEventListener("focusin", schedule),
    () => clearTimeout(timer),
  ];
  document.addEventListener("visibilitychange", resend);
  document.addEventListener("focusin", schedule);
  const unlisten = Promise.resolve()
    .then(() =>
      getCurrentWindow().listen<string>("menu-command", ({ payload }) => runMenuCommand(payload)),
    )
    .catch(() => null)
    .finally(publish);
  return () => {
    for (const stop of stops) stop?.();
    void unlisten.then((stop) => stop?.());
  };
}

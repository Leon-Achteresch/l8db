import { type HotkeyChord, parseHotkey } from "@tanstack/react-hotkeys";
import { useConnectionsStore } from "@/lib/connections";
import type { MenuState } from "@/lib/db/menus";
import {
  commandById,
  EASY_MODE_HIDDEN_HOTKEYS,
  HOTKEY_COMMAND_IDS,
  hotkeyActions,
  isHotkeyAvailable,
  resolveHotkey,
  useHotkeysStore,
} from "@/lib/hotkeys";
import { inFront, isLive } from "@/lib/open-layers";
import { useSettingsStore } from "@/lib/settings";
import { useTableTabs } from "@/lib/table-tabs";
import { popoutTabKey } from "@/lib/window-role";

const LEAVES_TAB =
  /^(go\.|open:|settings\.|sidebar\.|ai\.|menu\.(?!updates)|tab\.(?!close)|query\.openFile)/;
const SYSTEM_KEYS = { "window.close": "Cmd+W", "app.hide": "Cmd+H" };
const isSystemKey = (key: string) => Object.values(SYSTEM_KEYS).includes(key);

export function nativeKey(chord: string): string | undefined {
  const { ctrl, alt, shift, meta, key } = parseHotkey(chord as HotkeyChord, "mac");
  if (!key || !(ctrl || alt || meta || /^F\d+$/.test(key))) return undefined;
  return [ctrl && "Ctrl", alt && "Alt", shift && "Shift", meta && "Cmd", key]
    .filter(Boolean)
    .join("+");
}

export function menuState(inQueryRoute: boolean): MenuState {
  const { easyMode } = useSettingsStore.getState();
  const { overrides } = useHotkeysStore.getState();
  const hasConnection = useConnectionsStore.getState().activeId !== null;
  const nothingToClose = useTableTabs.getState().tabs.length === 0 && inFront();
  const { registered, possible } = hotkeyActions();

  const enabled = [...possible].filter(
    (id) =>
      isLive(id) &&
      (popoutTabKey === null || !LEAVES_TAB.test(id)) &&
      !(easyMode && EASY_MODE_HIDDEN_HOTKEYS.includes(id)) &&
      (!commandById(id) || isHotkeyAvailable(id, { hasConnection })),
  );

  const keys: Record<string, string> = {};
  const taken = new Set<string>();
  for (const id of HOTKEY_COMMAND_IDS) {
    if (id === "app.refresh" && inQueryRoute && hasConnection && !overrides[id]) continue;
    const chord = resolveHotkey(id, overrides);
    const key = nativeKey(chord);
    const unused = !registered.has(id) || (id === "tab.close" && nothingToClose);
    if (!key || (unused && isSystemKey(key))) continue;
    keys[id] = id === "view.zoomIn" && chord === "Mod+=" ? "Cmd++" : key;
    taken.add(key);
  }
  for (const [id, key] of Object.entries(SYSTEM_KEYS)) if (!taken.has(key)) keys[id] = key;
  return { enabled, keys };
}

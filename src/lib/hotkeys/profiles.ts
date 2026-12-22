import { commandById, HOTKEY_COMMANDS } from "./commands";

export type HotkeyProfileId = "l8db" | "toad" | "sqldeveloper" | "ssms";

type HotkeyMap = Record<string, string>;

export const HOTKEY_PROFILES: { id: HotkeyProfileId; label: string; hotkeys: HotkeyMap }[] = [
  { id: "l8db", label: "l8db", hotkeys: {} },
  {
    id: "toad",
    label: "Toad",
    hotkeys: {
      "query.run": "Mod+Enter",
      "query.runSelection": "Mod+Shift+Enter",
      "query.runStatement": "F9",
      "query.runScript": "F5",
      "query.history": "F8",
      "query.complete": "Mod+T",
      "tab.newQuery": "Mod+N",
    },
  },
  {
    id: "sqldeveloper",
    label: "SQL Developer",
    hotkeys: {
      "query.run": "Mod+Enter",
      "query.runSelection": "Mod+Shift+Enter",
      "query.runStatement": "F9",
      "query.runScript": "F5",
      "query.describe": "Shift+F4",
      "query.history": "F8",
      "query.format": "Mod+F7",
      "query.explain": "F10",
    },
  },
  {
    id: "ssms",
    label: "SSMS",
    hotkeys: {
      "query.run": "Mod+Enter",
      "query.runScript": "F5",
      "query.check": "Mod+F5",
      "query.describe": "Alt+F1",
      "query.explain": "Mod+L",
      "tab.newQuery": "Mod+N",
      "app.focusSearch": "Mod+Shift+L",
    },
  },
];

export function hotkeyProfileKeys(id: HotkeyProfileId): HotkeyMap {
  return HOTKEY_PROFILES.find((profile) => profile.id === id)?.hotkeys ?? {};
}

export function activeHotkeyProfile(overrides: HotkeyMap): HotkeyProfileId {
  let best: HotkeyProfileId = "l8db";
  let bestShare = 0.5;
  for (const { id, hotkeys } of HOTKEY_PROFILES) {
    const entries = Object.entries(hotkeys);
    if (entries.length === 0) continue;
    const share =
      entries.filter(([command, hotkey]) => overrides[command] === hotkey).length / entries.length;
    if (share > bestShare) {
      best = id;
      bestShare = share;
    }
  }
  return best;
}

export function customHotkeys(overrides: HotkeyMap): HotkeyMap {
  const base = hotkeyProfileKeys(activeHotkeyProfile(overrides));
  return Object.fromEntries(
    Object.entries(overrides).filter(([command, hotkey]) => base[command] !== hotkey),
  );
}

export function withHotkeyProfile(overrides: HotkeyMap, id: HotkeyProfileId): HotkeyMap {
  return { ...hotkeyProfileKeys(id), ...customHotkeys(overrides) };
}

export function profileHotkey(id: HotkeyProfileId, command: string): string {
  return hotkeyProfileKeys(id)[command] ?? commandById(command)?.defaultHotkey ?? "";
}

const FUNCTION_KEY_LABELS: Record<string, string> = {
  "shortcuts.open": "Hilfe",
  "app.refresh": "Laden",
  "focus.nextRegion": "Bereich",
  "query.nextBookmark": "Marke",
  "query.run": "Ausführen",
  "query.runSelection": "Auswahl",
  "query.runStatement": "Cursor",
  "query.runScript": "Skript",
  "query.describe": "Objekt",
  "query.explain": "Plan",
  "query.history": "Verlauf",
  "query.format": "Format",
  "query.check": "Prüfen",
};

export interface FunctionKey {
  key: string;
  modifier: string | null;
  command: string | null;
  label: string;
  changed: boolean;
}

export function functionKeys(overrides: HotkeyMap): FunctionKey[] {
  const found = new Map<string, FunctionKey & { rank: number }>();
  for (const command of HOTKEY_COMMANDS) {
    const override = overrides[command.id];
    for (const hotkey of override
      ? [override]
      : [command.defaultHotkey, ...(command.aliases ?? [])]) {
      const parts = hotkey.split("+");
      const key = parts[parts.length - 1];
      if (!/^F\d+$/.test(key) || parts.length > 2) continue;
      const modifier = parts.length === 2 ? parts[0] : null;
      const rank = (modifier ? 0 : 4) + (override ? 2 : 0) + (command.routeScope ? 1 : 0);
      if (rank <= (found.get(key)?.rank ?? -1)) continue;
      found.set(key, {
        key,
        modifier,
        command: command.id,
        label: FUNCTION_KEY_LABELS[command.id] ?? command.label,
        changed: Boolean(override) && override !== command.defaultHotkey,
        rank,
      });
    }
  }
  return Array.from(
    { length: 12 },
    (_, index) =>
      found.get(`F${index + 1}`) ?? {
        key: `F${index + 1}`,
        modifier: null,
        command: null,
        label: "",
        changed: false,
      },
  );
}

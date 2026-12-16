import { useTheme } from "next-themes";
import { useCallback, useMemo } from "react";
import { DEFAULT_APP_THEME } from "@/lib/app-themes";
import { useHotkeysStore } from "@/lib/hotkeys";
import { DEFAULT_HISTORY_LIMIT, useQueryHistoryStore } from "@/lib/query-history";
import { useSettingsStore } from "@/lib/settings";
import {
  isStoredSettingModified,
  resetStoredSetting,
  SETTINGS_CATALOG,
} from "@/lib/settings-catalog";

export function useModifiedSettings() {
  const state = useSettingsStore();
  const { theme, setTheme } = useTheme();
  const historyLimit = useQueryHistoryStore((store) => store.retentionLimit);
  const hotkeys = useHotkeysStore((store) => store.overrides);

  const modified = useMemo(() => {
    const next = new Set<string>();
    for (const setting of SETTINGS_CATALOG) {
      if (isStoredSettingModified(setting, state)) next.add(setting.id);
    }
    if (theme && theme !== "system") next.add("theme");
    if (state.lightTheme !== DEFAULT_APP_THEME || state.darkTheme !== DEFAULT_APP_THEME)
      next.add("app-theme");
    if (historyLimit !== DEFAULT_HISTORY_LIMIT) next.add("history-limit");
    if (Object.keys(hotkeys).length > 0) next.add("hotkeys");
    return next;
  }, [state, theme, historyLimit, hotkeys]);

  const reset = useCallback(
    (id: string) => {
      if (id === "theme") setTheme("system");
      else if (id === "app-theme") {
        const current = useSettingsStore.getState();
        current.setLightTheme(DEFAULT_APP_THEME);
        current.setDarkTheme(DEFAULT_APP_THEME);
      } else if (id === "history-limit")
        useQueryHistoryStore.getState().setRetentionLimit(DEFAULT_HISTORY_LIMIT);
      else if (id === "hotkeys") useHotkeysStore.getState().resetAll();
      else {
        const setting = SETTINGS_CATALOG.find((entry) => entry.id === id);
        if (setting) resetStoredSetting(setting, useSettingsStore.getState());
      }
    },
    [setTheme],
  );

  return { modified, reset };
}

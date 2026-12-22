import { SETTINGS_TABS } from "@/features/settings/settings-sidebar";
import { SETTINGS_CATALOG } from "@/lib/settings-catalog";

const TAB_LABELS = new Map(SETTINGS_TABS.map((tab) => [tab.id, tab.label]));

export const SEARCH_ITEMS = SETTINGS_CATALOG.map((setting) => ({
  ...setting,
  tabLabel: TAB_LABELS.get(setting.tabId) ?? setting.tabId,
}));

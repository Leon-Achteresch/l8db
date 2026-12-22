import type { useSettingsStore } from "@/lib/settings";

export type Store = ReturnType<typeof useSettingsStore.getState>;

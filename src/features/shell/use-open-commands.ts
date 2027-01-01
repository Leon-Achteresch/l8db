import { useRouter } from "@tanstack/react-router";
import { useEffect } from "react";
import { appSidebarData } from "@/features/sidebar/app-sidebar-data";
import { useActiveConnection } from "@/lib/connections";
import { useActiveCapabilities } from "@/lib/db-selection";
import { isEasyModeRouteVisible } from "@/lib/easy-mode";
import { onHotkeyAction } from "@/lib/hotkeys";
import { useSettingsStore } from "@/lib/settings";

export function useOpenCommands(): void {
  const router = useRouter();
  const connected = useActiveConnection() !== null;
  const caps = useActiveCapabilities();
  const easyMode = useSettingsStore((state) => state.easyMode);
  const urls = appSidebarData.navMain
    .filter(
      (item) =>
        isEasyModeRouteVisible(item.url, easyMode) &&
        (connected ? (item.available?.(caps) ?? true) : item.connectionFree),
    )
    .map((item) => item.url)
    .join(" ");

  useEffect(() => {
    const stops = urls
      .split(" ")
      .map((url) => onHotkeyAction(`open:${url}`, () => void router.navigate({ to: url })));
    return () => {
      for (const stop of stops) stop();
    };
  }, [urls, router]);
}

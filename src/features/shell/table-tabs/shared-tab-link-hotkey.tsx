import { useHotkey } from "@tanstack/react-hotkeys";
import { useEffect } from "react";
import { useResolvedHotkey } from "@/lib/hotkeys";
import { listenForSharedTabLinks } from "@/lib/shared-tab-paste";

export function SharedTabLinkHotkey() {
  const openLinkHotkey = useResolvedHotkey("tab.openLink");
  useHotkey(
    openLinkHotkey,
    () => {
      void import("@/lib/shared-tab-open").then(({ openLinkFromClipboard }) =>
        openLinkFromClipboard(),
      );
    },
    { ignoreInputs: true },
  );
  useEffect(listenForSharedTabLinks, []);
  return null;
}

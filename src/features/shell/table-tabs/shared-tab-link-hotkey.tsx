import { useHotkey } from "@tanstack/react-hotkeys";
import { useEffect } from "react";
import { useResolvedHotkey } from "@/lib/hotkeys";
import { IS_MAC } from "@/lib/platform";
import { listenForSharedTabLinks } from "@/lib/shared-tab-paste";

const keepFromMenuBar = () => undefined;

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
  useHotkey(openLinkHotkey, keepFromMenuBar, {
    enabled: IS_MAC,
    ignoreInputs: false,
    conflictBehavior: "allow",
  });
  useEffect(listenForSharedTabLinks, []);
  return null;
}

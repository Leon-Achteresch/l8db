import { useEffect, useRef } from "react";
import { useWorkspacePane } from "@/lib/workspace-pane";
import { onHotkeyAction } from "./actions";

export function useHotkeyAction(id: string, handler: () => void, possible = true): void {
  const pane = useWorkspacePane();
  const active = pane === null || pane.focused;
  const latest = useRef(handler);
  latest.current = handler;
  useEffect(
    () =>
      active
        ? onHotkeyAction(
            id,
            () => latest.current(),
            () => possible,
          )
        : undefined,
    [id, active, possible],
  );
}

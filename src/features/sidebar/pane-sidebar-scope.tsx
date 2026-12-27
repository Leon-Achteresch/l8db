import type { ReactNode } from "react";
import { PaneSidebarPanel } from "@/features/sidebar/pane-sidebar-panel";
import { ConnectionScopeContext } from "@/lib/connections";
import { useSettingsStore } from "@/lib/settings";
import { useFocusedPaneScope, useSplitShown } from "@/lib/split-view";
import { tabKey } from "@/lib/table-tabs";
import { useActiveWorkspaceTab } from "@/lib/use-active-workspace-tab";

export function PaneSidebarScope({ children }: { children: ReactNode }) {
  const easyMode = useSettingsStore((state) => state.easyMode);
  const routeTab = useActiveWorkspaceTab();
  const splitVisible = useSplitShown(routeTab ? tabKey(routeTab) : null);
  const focused = useFocusedPaneScope();
  const scope = !easyMode && splitVisible ? focused : null;
  return (
    <>
      <div className={scope ? "hidden" : "contents"}>{children}</div>
      {scope ? (
        <ConnectionScopeContext.Provider value={scope.connectionId}>
          <PaneSidebarPanel key={scope.connectionId} index={scope.index} />
        </ConnectionScopeContext.Provider>
      ) : null}
    </>
  );
}

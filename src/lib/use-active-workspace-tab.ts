import { type RegisteredRouter, type useMatchRoute, useRouter } from "@tanstack/react-router";
import { useCallback, useSyncExternalStore } from "react";
import { type Tab, tabKey, useTableTabs } from "@/lib/table-tabs";
import { TOOL_TABS } from "@/lib/tool-tabs";

type MatchRoute = ReturnType<typeof useMatchRoute>;

export function tabMatchesRoute(matchRoute: MatchRoute, tab: Tab, pending?: boolean): boolean {
  if (tab.kind === "table") {
    return Boolean(
      matchRoute({
        pending,
        to: "/tables/$schema/$table",
        params: { schema: tab.schema, table: tab.table },
        search: (tab.entityType ?? "table") === "view" ? { type: "view" } : {},
      }),
    );
  }
  if (tab.kind === "query") {
    return Boolean(matchRoute({ pending, to: "/query/$id", params: { id: tab.id } }));
  }
  if (tab.kind === "function") {
    return Boolean(
      matchRoute({
        pending,
        to: "/functions/$schema/$name",
        params: { schema: tab.schema, name: tab.name },
        search: { oid: tab.oid },
      }),
    );
  }
  if (tab.kind === "procedure") {
    return Boolean(
      matchRoute({
        pending,
        to: "/procedures/$schema/$name",
        params: { schema: tab.schema, name: tab.name },
        search: { oid: tab.oid },
      }),
    );
  }
  if (tab.kind === "role") {
    const matches = (profile?: true) =>
      Boolean(
        matchRoute({
          pending,
          to: "/users/$name",
          params: { name: tab.name },
          search: { profile },
        }),
      );
    return tab.profile ? matches(true) : matches() && !matches(true);
  }
  if (tab.kind === "trigger") {
    return Boolean(
      matchRoute({
        pending,
        to: "/triggers/$schema/$table/$trigger",
        params: { schema: tab.schema, table: tab.table, trigger: tab.trigger },
      }),
    );
  }
  if (tab.kind === "view-editor") {
    return Boolean(
      matchRoute({
        pending,
        to: "/view-editor/$schema/$view",
        params: { schema: tab.schema, view: tab.view },
      }),
    );
  }
  if (tab.kind === "alter-table") {
    return Boolean(
      matchRoute({
        pending,
        to: "/alter-table/$schema/$table",
        params: { schema: tab.schema, table: tab.table },
      }),
    );
  }
  if (tab.kind === "bucket") {
    return Boolean(matchRoute({ pending, to: "/buckets/$bucket", params: { bucket: tab.bucket } }));
  }
  if (tab.kind === "package") {
    return Boolean(
      matchRoute({
        pending,
        to: "/packages/$schema/$name",
        params: { schema: tab.schema, name: tab.name },
      }),
    );
  }
  if (tab.kind === "tool") {
    if (tab.tool === "compare" && !tab.id) return false;
    return Boolean(
      matchRoute({
        pending,
        to: TOOL_TABS[tab.tool].path,
        ...(tab.id ? { search: { compareId: tab.id } } : {}),
      }),
    );
  }
  if (tab.kind === "extension-panel") {
    return Boolean(
      matchRoute({
        pending,
        to: "/extension-panels/$extensionId/$panelId",
        params: { extensionId: tab.extensionId, panelId: tab.panelId },
      }),
    );
  }
  return Boolean(matchRoute({ pending, to: "/extensions/$name", params: { name: tab.name } }));
}

type Values = Record<string, unknown>;
type Subscribable = { subscribe: (listener: () => void) => { unsubscribe: () => void } };

function findTab(matchRoute: unknown): Tab | undefined {
  return useTableTabs.getState().tabs.find((tab) => tabMatchesRoute(matchRoute as MatchRoute, tab));
}

function presentedTab(router: RegisteredRouter): Tab | undefined {
  const leaf = router.state.matches.at(-1);
  if (!leaf) return undefined;
  const values = { params: leaf.params as Values, search: leaf.search as Values };
  return findTab(
    (target: { to: string; params?: Values; search?: Values }) =>
      leaf.fullPath === target.to &&
      (["params", "search"] as const).every((part) =>
        Object.entries(target[part] ?? {}).every(
          ([name, value]) => value === undefined || values[part][name] === value,
        ),
      ),
  );
}

function pendingTab(router: RegisteredRouter): Tab | undefined {
  if (router.state.status !== "pending") return undefined;
  const tab = findTab((target: Values) => router.matchRoute(target as never, { pending: true }));
  const presented = tab && presentedTab(router);
  return presented && tabKey(presented) === tabKey(tab) ? undefined : tab;
}

export function useActiveWorkspaceTab(pending?: boolean): Tab | undefined {
  const router = useRouter();
  const find = pending ? pendingTab : presentedTab;
  const subscribe = useCallback(
    (notify: () => void) => {
      let frame = 0;
      const routeChanged = () => {
        if (!pending) return notify();
        cancelAnimationFrame(frame);
        frame = requestAnimationFrame(notify);
      };
      const unsubscribeTabs = useTableTabs.subscribe(notify);
      const subscription = (router.stores.__store as unknown as Subscribable).subscribe(
        routeChanged,
      );
      return () => {
        cancelAnimationFrame(frame);
        unsubscribeTabs();
        subscription.unsubscribe();
      };
    },
    [router, pending],
  );
  useSyncExternalStore(subscribe, () => {
    const tab = find(router);
    return tab && tabKey(tab);
  });
  return find(router);
}

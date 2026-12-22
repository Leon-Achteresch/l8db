import { HotkeysProvider } from "@tanstack/react-hotkeys";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createRootRoute, createRouter, RouterProvider } from "@tanstack/react-router";
import { ThemeProvider } from "next-themes";
import { createRoot } from "react-dom/client";
import { QueryView } from "../../src/features/query/query-view";
import { useConnectionsStore } from "../../src/lib/connections";
import { ExtensionManager } from "../../src/lib/extensions/manager";
import { ExtensionHostContext } from "../../src/lib/extensions/react-context";
import { SandboxRuntime } from "../../src/lib/extensions/sandbox-runtime";
import { useHotkeysStore } from "../../src/lib/hotkeys";
import { useQueryWorkspace } from "../../src/lib/query-workspace";
import { useTableTabs } from "../../src/lib/table-tabs";
import "../../src/index.css";

useConnectionsStore.setState({
  activeId: "query-test",
  connections: [
    {
      id: "query-test",
      name: "Local development",
      kind: "postgres",
      connectionString: "postgresql://localhost/workspace_test",
      sslMode: "disable",
    },
  ],
});
useTableTabs.setState({
  tabs: [
    {
      kind: "query",
      id: "test",
      title: "Revenue analysis",
      sql: "SELECT id, email, created_at\nFROM public.customers\nWHERE created_at >= '2026-01-01'\nORDER BY created_at DESC;\n\nSELECT count(*)\nFROM public.orders;",
    },
  ],
});
useQueryWorkspace.getState().update({ navigatorVisible: true });
useHotkeysStore.setState({ overrides: { "query.run": "Mod+Shift+Y" } });
const extensions = new ExtensionManager(
  { list: async () => [] } as unknown as ConstructorParameters<typeof ExtensionManager>[0],
  new SandboxRuntime(),
  {} as ConstructorParameters<typeof ExtensionManager>[2],
  "0.7.0",
);
const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
const rootRoute = createRootRoute({ component: () => <QueryView tabId="test" /> });
const router = createRouter({ routeTree: rootRoute });
createRoot(document.getElementById("root")!).render(
  <ExtensionHostContext.Provider value={extensions}>
    <ThemeProvider attribute="class" defaultTheme="dark" scriptProps={{ type: "application/json" }}>
      <HotkeysProvider>
        <QueryClientProvider client={client}>
          <RouterProvider router={router} />
        </QueryClientProvider>
      </HotkeysProvider>
    </ThemeProvider>
  </ExtensionHostContext.Provider>,
);

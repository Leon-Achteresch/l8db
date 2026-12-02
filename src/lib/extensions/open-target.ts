import { useAiStore } from "@/lib/ai/store";
import { useConnectionsStore } from "@/lib/connections/store";
import { databaseFromConnectionString, useDbSelectionStore } from "@/lib/db-selection";
import { supports } from "@/lib/providers";
import { navigateToTab } from "@/lib/tab-navigation";
import { sessionsTabScope, tabStateKey, writeTabState } from "@/lib/tab-state";
import { useTableTabs } from "@/lib/table-tabs";
import { tableViewStateKey, useTableViewStateStore } from "@/lib/table-view-state";
import { router } from "@/router";
import type { OpenTarget } from "./contracts";
import { ExtensionError } from "./contracts";

function routineOid(schema: string, name: string, type: string) {
  return `${schema}\u001f${name}\u001f${type}`;
}

export async function openExtensionTarget(target: OpenTarget): Promise<void> {
  const tabs = useTableTabs.getState();
  const navigate = router.navigate;
  if (target.kind === "query") {
    const id = tabs.openQueryTabWithSql(target.sql, target.title ?? "Extension-Abfrage", false);
    await navigate({ to: "/query/$id", params: { id } });
    return;
  }
  const connections = useConnectionsStore.getState();
  const connection = connections.connections.find((entry) => entry.id === connections.activeId);
  if (!connection) throw new ExtensionError("DatabaseUnavailableError", "No active connection");
  if (target.kind === "jobs") {
    if (!supports(connection, "scheduler_jobs"))
      throw new ExtensionError(
        "DatabaseUnavailableError",
        "Die Verbindung unterstützt keine Jobs.",
      );
    writeTabState(tabStateKey(sessionsTabScope(connection.id), "tab"), "jobs");
    await navigate({ to: "/sessions" });
    return;
  }
  if (target.kind === "table") {
    const entityType = target.view ? "view" : "table";
    tabs.openTab({ schema: target.schema, table: target.table, entityType });
    const database =
      useDbSelectionStore.getState().databaseByConnection[connection.id] ??
      databaseFromConnectionString(connection.connectionString);
    const stateKey = tableViewStateKey(connection.id, database, target.schema, target.table);
    if (stateKey)
      useTableViewStateStore.getState().patch(stateKey, {
        filter: target.filter ?? "",
        filterRaw: false,
        filterMode: "sql",
        filterSql: target.filter ?? "",
        filterOpen: Boolean(target.filter),
        page: 0,
      });
    await navigateToTab(navigate, {
      kind: "table",
      schema: target.schema,
      table: target.table,
      entityType,
    });
    return;
  }
  if (connection.kind !== "oracle")
    throw new ExtensionError("DatabaseUnavailableError", "Routine-Ziele benötigen Oracle.");
  const type = target.type ?? "PACKAGE BODY";
  const { schema, name, line } = target;
  if (type === "PACKAGE" || type === "PACKAGE BODY") {
    tabs.openPackageTab({ schema, name });
    await navigate({
      to: "/packages/$schema/$name",
      params: { schema, name },
      search: { part: type === "PACKAGE" ? "spec" : "body", member: target.member, line },
    });
    return;
  }
  const oid = routineOid(schema, name, type);
  if (type === "PROCEDURE") {
    tabs.openProcedureTab({ schema, name, oid });
    await navigate({
      to: "/procedures/$schema/$name",
      params: { schema, name },
      search: { oid, line },
    });
    return;
  }
  tabs.openFunctionTab({ schema, name, oid });
  await navigate({
    to: "/functions/$schema/$name",
    params: { schema, name },
    search: { oid, line },
  });
}

export async function revealExtensionPanel(panel: {
  extensionId: string;
  panelId: string;
  title: string;
}): Promise<void> {
  useTableTabs.getState().openExtensionPanel(panel);
  await navigateToTab(router.navigate, { kind: "extension-panel", ...panel });
}

export function askExtensionAi(prompt: string, send: boolean) {
  const store = useAiStore.getState();
  if (send) store.ask(prompt);
  else {
    store.draft(prompt);
    store.setOpen(true);
  }
}

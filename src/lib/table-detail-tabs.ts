import type { Capabilities } from "@/lib/db";

export type TableDetailTab =
  | "data"
  | "columns"
  | "definition"
  | "triggers"
  | "indexes"
  | "constraints"
  | "rls"
  | "partitions"
  | "history"
  | "grants"
  | "used-by"
  | "performance"
  | "audit";

export const TABLE_DETAIL_TABS: {
  id: TableDetailTab;
  label: string;
  entity?: "table" | "view";
  capability?: keyof Capabilities;
  onDemand?: boolean;
}[] = [
  { id: "data", label: "Daten" },
  { id: "columns", label: "Spalten" },
  { id: "definition", label: "Definition", entity: "view" },
  { id: "triggers", label: "Trigger", entity: "table", capability: "triggers" },
  { id: "indexes", label: "Indizes", entity: "table", capability: "indexes" },
  { id: "constraints", label: "Einschränkungen", entity: "table", capability: "constraints" },
  { id: "rls", label: "RLS", entity: "table", capability: "rls" },
  { id: "partitions", label: "Partitionen", entity: "table", capability: "partitions" },
  {
    id: "history",
    label: "Zeitreise",
    entity: "table",
    capability: "table_snapshots",
    onDemand: true,
  },
  { id: "grants", label: "Rechte", capability: "object_grants" },
  { id: "used-by", label: "Verwendet von", capability: "used_by" },
  { id: "performance", label: "Leistung" },
  { id: "audit", label: "Audit", capability: "object_admin" },
];

export function availableTableDetailTabs(isView: boolean, caps: Capabilities, easyMode = false) {
  return TABLE_DETAIL_TABS.filter(
    (tab) =>
      (!easyMode || tab.id === "data" || tab.id === "columns" || tab.id === "definition") &&
      (!tab.entity || tab.entity === (isView ? "view" : "table")) &&
      (!tab.capability || caps[tab.capability]) &&
      (tab.id !== "performance" || caps.query_language !== "redis"),
  ).map((tab) =>
    tab.id === "columns" && caps.terms ? { ...tab, label: caps.terms.columns } : tab,
  );
}

export const CONFIGURABLE_TABLE_DETAIL_TABS = TABLE_DETAIL_TABS.filter((tab) => !tab.onDemand);

export function visibleTableDetailTabs(
  tabs: typeof TABLE_DETAIL_TABS,
  hidden: TableDetailTab[],
  selected: string,
) {
  return tabs.filter((tab) => (tab.onDemand ? tab.id === selected : !hidden.includes(tab.id)));
}

export function resolveTableDetailTab(
  selected: TableDetailTab,
  visible: { id: TableDetailTab }[],
): TableDetailTab | "" {
  return visible.some((tab) => tab.id === selected) ? selected : (visible[0]?.id ?? "");
}

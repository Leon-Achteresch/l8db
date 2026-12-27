export type SidebarLayout = "list" | "tree";

export const SIDEBAR_LAYOUTS: readonly {
  value: SidebarLayout;
  label: string;
  description: string;
}[] = [
  { value: "list", label: "Liste", description: "Ein Objekttyp auf einmal, oben umschalten." },
  { value: "tree", label: "Baum", description: "Alle Objekttypen untereinander, eine Suche." },
];

export function normalizeSidebarLayout(value: unknown): SidebarLayout {
  return value === "tree" ? "tree" : "list";
}

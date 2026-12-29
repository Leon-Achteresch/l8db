import {
  BracesIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  EyeIcon,
  type LucideIcon,
  SearchIcon,
  SquareFunctionIcon,
  TableIcon,
  UsersIcon,
} from "lucide-react";
import { useSettingsStore } from "@/lib/settings";
import { cn } from "@/lib/utils";

const TABS = [TableIcon, EyeIcon, BracesIcon, SquareFunctionIcon, UsersIcon];
const COLUMNS = ["id", "customer", "status", "total"];
const TABLES = ["customers", "invoices", "payments", "products", "refunds", "stock"];
const FOLDERS: { label: string; icon: LucideIcon; count: number }[] = [
  { label: "Views", icon: EyeIcon, count: 6 },
  { label: "Funktionen", icon: BracesIcon, count: 14 },
  { label: "Prozeduren", icon: SquareFunctionIcon, count: 9 },
];
const ROW =
  "flex items-center gap-1.5 rounded-md px-1.5 py-[max(0.0625rem,calc(0.25rem+var(--ui-density-step)))]";

export function OnboardingPreviewSidebar() {
  const tree = useSettingsStore((state) => state.sidebarLayout) === "tree";
  return (
    <div className="flex w-44 shrink-0 flex-col gap-2 overflow-hidden bg-sidebar p-2 text-[11px] text-sidebar-foreground">
      {!tree && (
        <div className="flex rounded-full bg-muted p-0.5">
          {TABS.map((Icon, index) => (
            <span
              key={Icon.displayName}
              className={cn(
                "flex h-5 flex-1 items-center justify-center rounded-full text-muted-foreground",
                index === 0 && "bg-background text-foreground",
              )}
            >
              <Icon className="size-3" />
            </span>
          ))}
        </div>
      )}
      <div className="flex h-6 shrink-0 items-center gap-1.5 rounded-full bg-muted/60 px-2 text-muted-foreground">
        <SearchIcon className="size-3" />
        {tree ? "Objekte" : "Tabellen"}
      </div>
      <div>
        {tree && (
          <div data-intro="tree" className={cn(ROW, "font-medium")}>
            <ChevronDownIcon className="size-3 text-muted-foreground" />
            Tabellen
            <span className="ml-auto text-muted-foreground tabular-nums">7</span>
          </div>
        )}
        <div className={cn(tree && "ml-3")}>
          <div data-intro="tree" className={cn(ROW, "bg-sidebar-accent font-medium")}>
            <TableIcon className="size-3 text-primary" />
            orders
          </div>
          {tree &&
            COLUMNS.map((name) => (
              <div key={name} data-intro="tree" className={cn(ROW, "ml-4 text-muted-foreground")}>
                {name}
              </div>
            ))}
          {TABLES.slice(0, tree ? 3 : 6).map((name) => (
            <div key={name} data-intro="tree" className={ROW}>
              <TableIcon className="size-3 text-muted-foreground" />
              {name}
            </div>
          ))}
        </div>
        {tree &&
          FOLDERS.map(({ label, count }) => (
            <div key={label} data-intro="tree" className={cn(ROW, "font-medium")}>
              <ChevronRightIcon className="size-3 text-muted-foreground" />
              {label}
              <span className="ml-auto text-muted-foreground tabular-nums">{count}</span>
            </div>
          ))}
      </div>
    </div>
  );
}

import {
  BracesIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  EyeIcon,
  KeyRoundIcon,
  LinkIcon,
  type LucideIcon,
  MinusIcon,
  SearchIcon,
  SquareFunctionIcon,
  StarIcon,
  TableIcon,
  UsersIcon,
} from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";
import type { SidebarLayout } from "@/lib/sidebar-layout";
import { cn } from "@/lib/utils";

const PREVIEW_WIDTH = 330;
const PREVIEW_HEIGHT = 198;
const TABS = [TableIcon, EyeIcon, BracesIcon, SquareFunctionIcon, UsersIcon];
const COLUMNS: { name: string; type: string; icon: LucideIcon; color: string }[] = [
  { name: "id", type: "bigint", icon: KeyRoundIcon, color: "text-amber-500" },
  { name: "customer_id", type: "bigint", icon: LinkIcon, color: "text-sky-500" },
  { name: "status", type: "text", icon: MinusIcon, color: "text-muted-foreground/50" },
  { name: "total", type: "numeric", icon: MinusIcon, color: "text-muted-foreground/50" },
];
const TABLES = ["customers", "invoices", "payments", "refunds", "coupons"];
const FOLDERS = [
  { label: "Views", icon: EyeIcon, color: "text-cyan-500", count: 6 },
  { label: "Funktionen", icon: BracesIcon, color: "text-violet-500", count: 4 },
  { label: "Prozeduren", icon: SquareFunctionIcon, color: "text-fuchsia-500", count: 2 },
];
const GRID = Array.from({ length: 13 }, (_, row) => ({
  row,
  widths: [18, 34 + ((row * 7) % 22), 26 + ((row * 11) % 18), 20 + ((row * 5) % 14)],
}));

export function SidebarLayoutPreview({ style }: { style: SidebarLayout }) {
  const frameRef = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(1);
  useLayoutEffect(() => {
    const frame = frameRef.current;
    if (!frame) return;
    const update = () => setScale(frame.clientWidth / PREVIEW_WIDTH || 1);
    update();
    const observer = new ResizeObserver(update);
    observer.observe(frame);
    return () => observer.disconnect();
  }, []);
  const tree = style === "tree";
  return (
    <div
      ref={frameRef}
      aria-hidden
      className="pointer-events-none relative aspect-[5/3] w-full overflow-hidden bg-background select-none"
    >
      <div
        className="absolute top-0 left-0 flex origin-top-left text-[8px] leading-none"
        style={{
          width: PREVIEW_WIDTH,
          height: PREVIEW_HEIGHT,
          transform: `scale(${scale})`,
        }}
      >
        <div className="flex w-[156px] shrink-0 flex-col gap-[5px] overflow-hidden bg-sidebar p-2 text-sidebar-foreground">
          {tree ? null : (
            <div className="flex h-4 shrink-0 rounded-full bg-muted p-[2px]">
              {TABS.map((Icon, index) => (
                <span
                  key={Icon.displayName}
                  className={cn(
                    "flex flex-1 items-center justify-center rounded-full text-muted-foreground",
                    index === 0 && "bg-background text-foreground shadow-xs",
                  )}
                >
                  <Icon className="size-2" />
                </span>
              ))}
            </div>
          )}
          <div className="flex h-4 shrink-0 items-center gap-1 rounded-full border border-border/70 bg-background px-1.5 text-muted-foreground">
            <SearchIcon className="size-2" />
            {tree ? "Objekte…" : "Tabellen…"}
          </div>
          <div className="flex flex-col">
            {tree ? (
              <div className="flex h-[14px] items-center gap-1 font-medium">
                <ChevronDownIcon className="size-2 text-muted-foreground" />
                <TableIcon className="size-2.5 text-emerald-500" />
                Tabellen
                <span className="ml-auto text-[7px] font-normal text-muted-foreground">6</span>
              </div>
            ) : null}
            <div className={cn(tree && "ml-1 border-l border-sidebar-border pl-1")}>
              <div className="flex h-[14px] items-center gap-1 rounded-[3px] bg-sidebar-accent px-0.5 font-medium">
                <ChevronDownIcon className="size-2 text-muted-foreground" />
                <TableIcon className="size-2 text-muted-foreground" />
                orders
                <StarIcon className="ml-auto size-2 fill-current text-amber-500" />
              </div>
              <div className="ml-1.5 border-l border-sidebar-border pl-2">
                {COLUMNS.map(({ name, type, icon: Icon, color }) => (
                  <div key={name} className="flex h-[12px] items-center gap-1 text-[7px]">
                    <Icon className={cn("size-[6px]", color)} />
                    {name}
                    <span className="ml-auto font-mono text-[6px] text-muted-foreground">
                      {type}
                    </span>
                  </div>
                ))}
              </div>
              {TABLES.slice(0, tree ? 2 : 5).map((name) => (
                <div key={name} className="flex h-[14px] items-center gap-1 px-0.5">
                  <ChevronRightIcon className="size-2 text-muted-foreground" />
                  <TableIcon className="size-2 text-muted-foreground" />
                  {name}
                </div>
              ))}
            </div>
            {tree
              ? FOLDERS.map(({ label, icon: Icon, color, count }) => (
                  <div key={label} className="flex h-[14px] items-center gap-1">
                    <ChevronRightIcon className="size-2 text-muted-foreground" />
                    <Icon className={cn("size-2.5", color)} />
                    {label}
                    <span className="ml-auto text-[7px] text-muted-foreground">{count}</span>
                  </div>
                ))
              : null}
          </div>
        </div>
        <div className="flex min-w-0 flex-1 flex-col border-l border-border/70">
          {GRID.map(({ row, widths }) => (
            <div
              key={row}
              className={cn(
                "flex h-[15.3px] shrink-0 items-center gap-3 border-b border-border/40 px-2",
                row === 0 && "bg-muted",
              )}
            >
              {widths.map((width, column) => (
                <span key={`${row}-${COLUMNS[column].name}`} className="w-1/4">
                  <span
                    className={cn(
                      "block h-[3px] rounded-full bg-foreground/10",
                      row === 0 && "bg-foreground/25",
                    )}
                    style={{ width: `${Math.min(100, width * 1.7)}%` }}
                  />
                </span>
              ))}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

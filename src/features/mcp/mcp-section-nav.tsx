import type { LucideIcon } from "lucide-react";
import { motion } from "motion/react";
import { NewBadge } from "@/components/new-badge";
import type { McpTab } from "@/features/mcp/mcp-tabs";
import { cn } from "@/lib/utils";

export interface McpSectionItem {
  id: McpTab;
  label: string;
  icon: LucideIcon;
  count?: string;
  attention?: boolean;
  isNew?: boolean;
}

interface McpSectionNavProps {
  items: McpSectionItem[];
  active: McpTab;
  onSelect: (tab: McpTab) => void;
}

export function McpSectionNav({ items, active, onSelect }: McpSectionNavProps) {
  return (
    <nav
      aria-label="MCP-Bereiche"
      className="-mx-1 flex gap-0.5 overflow-x-auto px-1 md:sticky md:top-0 md:mx-0 md:w-48 md:shrink-0 md:flex-col md:self-start md:overflow-visible md:px-0"
    >
      {items.map((item) => {
        const Icon = item.icon;
        const isActive = item.id === active;
        return (
          <button
            key={item.id}
            type="button"
            aria-current={isActive ? "page" : undefined}
            onClick={() => onSelect(item.id)}
            className={cn(
              "relative flex h-8 shrink-0 cursor-pointer items-center gap-2.5 rounded-lg px-2.5 text-[13px] outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring",
              isActive
                ? "font-medium text-foreground"
                : "text-muted-foreground hover:bg-muted/50 hover:text-foreground",
            )}
          >
            {isActive ? (
              <motion.span
                layoutId="mcp-section"
                className="absolute inset-0 rounded-lg bg-muted"
                transition={{ type: "spring", bounce: 0.15, duration: 0.3 }}
              />
            ) : null}
            <Icon className="relative size-4 shrink-0" strokeWidth={1.75} />
            <span className="relative flex-1 text-left">{item.label}</span>
            {item.isNew && !isActive ? <NewBadge className="relative" /> : null}
            {item.attention ? (
              <span className="relative size-1.5 shrink-0 rounded-full bg-amber-500" />
            ) : null}
            {item.count ? (
              <span className="relative font-mono text-[11px] tabular-nums text-muted-foreground">
                {item.count}
              </span>
            ) : null}
          </button>
        );
      })}
    </nav>
  );
}

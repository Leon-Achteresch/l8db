import { ChevronRightIcon, type LucideIcon } from "lucide-react";
import type { ReactNode } from "react";
import { onPress } from "@/lib/press";
import { cn } from "@/lib/utils";

export function SidebarTreeFolder({
  label,
  icon: Icon,
  iconColor,
  count,
  open,
  onToggle,
  action,
  children,
}: {
  label: string;
  icon: LucideIcon;
  iconColor: string;
  count?: number;
  open: boolean;
  onToggle: () => void;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section>
      <div className="sticky top-10.5 z-20 flex items-center bg-sidebar">
        <button
          type="button"
          data-sidebar="menu-button"
          data-size="default"
          aria-expanded={open}
          tabIndex={0}
          {...onPress(onToggle)}
          className="flex h-7 min-w-0 flex-1 cursor-pointer items-center gap-1.5 rounded-md pr-2 pl-1 text-sm outline-hidden transition-colors duration-150 hover:bg-sidebar-accent hover:duration-0 focus-visible:ring-2 focus-visible:ring-sidebar-ring"
        >
          <ChevronRightIcon
            className={cn(
              "size-3.5 shrink-0 text-muted-foreground transition-transform duration-150",
              open && "rotate-90",
            )}
          />
          <Icon className={cn("size-4 shrink-0", iconColor)} />
          <span className={cn("truncate", open && "font-medium")}>{label}</span>
          {count === undefined ? null : (
            <span className="ml-auto text-xs text-muted-foreground tabular-nums">
              {count.toLocaleString("de-DE")}
            </span>
          )}
        </button>
        {action}
      </div>
      {open ? <div className="ml-2.5 border-l border-sidebar-border pl-1">{children}</div> : null}
    </section>
  );
}

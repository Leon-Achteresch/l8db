import type { LucideIcon } from "lucide-react";
import type { ReactNode } from "react";

interface McpEmptyStateProps {
  icon: LucideIcon;
  title: string;
  action?: ReactNode;
}

export function McpEmptyState({ icon: Icon, title, action }: McpEmptyStateProps) {
  return (
    <div className="flex flex-col items-center justify-center gap-3 rounded-2xl bg-muted/30 px-6 py-12 text-center">
      <Icon className="size-6 text-muted-foreground" strokeWidth={1.5} />
      <p className="text-[13px] text-muted-foreground">{title}</p>
      {action}
    </div>
  );
}

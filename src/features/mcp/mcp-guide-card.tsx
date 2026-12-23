import type { ReactNode } from "react";

interface McpGuideCardProps {
  number: number;
  title: string;
  children: ReactNode;
}

export function McpGuideCard({ number, title, children }: McpGuideCardProps) {
  return (
    <li className="flex min-w-0 flex-col gap-3 rounded-2xl bg-muted/40 p-3.5">
      <div className="flex items-center gap-2.5">
        <span className="grid size-6 shrink-0 place-items-center rounded-full bg-foreground text-xs font-semibold tabular-nums text-background">
          {number}
        </span>
        <span className="text-[13px] font-medium">{title}</span>
      </div>
      <div
        aria-hidden
        className="flex h-28 flex-col justify-center gap-1.5 overflow-hidden rounded-xl bg-background p-3 text-xs select-none"
      >
        {children}
      </div>
    </li>
  );
}

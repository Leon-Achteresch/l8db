import type { ReactNode } from "react";

interface McpSectionHeaderProps {
  title: string;
  children?: ReactNode;
}

export function McpSectionHeader({ title, children }: McpSectionHeaderProps) {
  return (
    <div className="flex min-h-8 flex-wrap items-center justify-between gap-3">
      <h2 className="text-base font-semibold tracking-tight">{title}</h2>
      {children ? <div className="flex flex-wrap items-center gap-2">{children}</div> : null}
    </div>
  );
}

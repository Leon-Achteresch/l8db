import { MousePointerClick } from "lucide-react";
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

interface McpGuideTargetProps {
  children: ReactNode;
  className?: string;
}

export function McpGuideTarget({ children, className }: McpGuideTargetProps) {
  return (
    <span
      className={cn(
        "relative flex w-fit items-center gap-2 rounded-lg bg-primary/10 px-2.5 py-1.5 font-medium ring-2 ring-primary",
        className,
      )}
    >
      {children}
      <MousePointerClick className="absolute -right-2 -bottom-2.5 size-4 fill-background text-primary" />
    </span>
  );
}

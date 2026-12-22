import { ChevronRight } from "lucide-react";
import type { ReactNode } from "react";

interface Props {
  label?: string;
  children: ReactNode;
}

export function SettingsDetails({ label = "Weitere Optionen", children }: Props) {
  return (
    <details className="group/details">
      <summary className="flex w-fit cursor-pointer list-none items-center gap-1.5 rounded-lg py-2.5 pr-2 text-xs font-medium text-muted-foreground transition-colors outline-none select-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 [&::-webkit-details-marker]:hidden">
        <ChevronRight className="size-3.5 transition-transform group-open/details:rotate-90" />
        {label}
      </summary>
      {children}
    </details>
  );
}

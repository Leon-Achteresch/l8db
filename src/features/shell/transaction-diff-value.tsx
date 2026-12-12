import { useTransactionStore } from "@/lib/transactions";
import { cn } from "@/lib/utils";

export function formatDiffValue(raw: unknown): string {
  if (raw === null || raw === undefined) return "NULL";
  if (typeof raw === "object") return JSON.stringify(raw);
  return String(raw);
}

export function DiffValue({ value }: { value: string }) {
  const expanded = useTransactionStore((s) => s.panelExpanded);
  return (
    <span
      title={expanded ? undefined : value}
      className={cn("ml-1 min-w-0 whitespace-pre-wrap break-all", !expanded && "line-clamp-6")}
    >
      {value}
    </span>
  );
}

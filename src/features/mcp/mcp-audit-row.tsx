import type { McpAuditEntry } from "@/lib/mcp";
import { cn } from "@/lib/utils";

interface McpAuditRowProps {
  entry: McpAuditEntry;
}

export function McpAuditRow({ entry }: McpAuditRowProps) {
  const time = entry.ts.replace("T", " ").replace(/\.\d+Z$/, "");

  return (
    <tr className="text-xs transition-colors hover:bg-muted/40">
      <td className="py-2 pr-3 pl-2.5 whitespace-nowrap">
        <span
          title={entry.ok ? "OK" : (entry.error ?? "Fehler")}
          className={cn(
            "inline-block size-1.5 rounded-full",
            entry.ok ? "bg-emerald-500" : "bg-destructive",
          )}
        />
        <span className="sr-only">{entry.ok ? "OK" : "Fehler"}</span>
      </td>
      <td className="py-2 pr-3 font-mono text-[11px] whitespace-nowrap text-muted-foreground tabular-nums">
        {time}
      </td>
      <td className="py-2 pr-3 font-medium whitespace-nowrap">{entry.connection}</td>
      <td className="py-2 pr-3 font-mono text-[11px] whitespace-nowrap text-muted-foreground">
        {entry.tool}
      </td>
      <td className="max-w-0 w-full py-2 pr-3 font-mono text-[11px]">
        <span
          className={cn("block truncate", entry.ok ? "text-foreground/80" : "text-destructive")}
          title={entry.ok ? entry.sql : `${entry.sql}\n\n${entry.error ?? "Fehler"}`}
        >
          {entry.ok ? entry.sql : (entry.error ?? entry.sql)}
        </span>
      </td>
      <td className="py-2 pr-2.5 text-right font-mono text-[11px] whitespace-nowrap text-muted-foreground tabular-nums">
        {entry.ms} ms
      </td>
    </tr>
  );
}

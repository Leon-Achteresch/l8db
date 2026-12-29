import { useMemo } from "react";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { formatBytes } from "@/features/monitor/monitor-view/format";
import { useActiveCapabilities, useDbSelectionStore } from "@/lib/db-selection";
import { useDatabaseOverviewQuery, useSchemasQuery } from "@/lib/queries";
import { cn } from "@/lib/utils";
import { rankSchemas } from "./atlas-layout";

const PILL_LIMIT = 5;

export function SchemaPills({ connectionId, schema }: { connectionId: string; schema: string }) {
  const caps = useActiveCapabilities();
  const schemas = useSchemasQuery();
  const overview = useDatabaseOverviewQuery();
  const entries = useMemo(
    () =>
      rankSchemas(
        schemas.data ?? overview.data?.schemas.map((entry) => entry.schema) ?? [],
        overview.data,
      ),
    [schemas.data, overview.data],
  );
  const { shown, rest } = useMemo(() => {
    const shown = entries.slice(0, PILL_LIMIT);
    const active = entries.findIndex((entry) => entry.name === schema);
    if (active >= PILL_LIMIT) shown[PILL_LIMIT - 1] = entries[active];
    const visible = new Set(shown.map((entry) => entry.name));
    return { shown, rest: entries.filter((entry) => !visible.has(entry.name)) };
  }, [entries, schema]);
  if (!caps.schemas || entries.length < 2) return null;
  const select = (name: string) => useDbSelectionStore.getState().setSchema(connectionId, name);

  return (
    <nav aria-label="Schemas" className="flex min-w-0 flex-wrap items-center gap-1">
      {shown.map((entry) => {
        const active = entry.name === schema;
        const facts = [
          entry.bytes != null ? formatBytes(entry.bytes) : null,
          entry.tables != null
            ? `${entry.tables.toLocaleString("de-DE")} ${entry.tables === 1 ? "Tabelle" : "Tabellen"}`
            : null,
        ].filter(Boolean);
        return (
          <button
            key={entry.name}
            type="button"
            aria-pressed={active}
            title={[entry.name, ...facts].join(" · ")}
            onClick={() => select(entry.name)}
            className={cn(
              "flex h-7 max-w-56 items-center gap-1.5 rounded-full px-3 text-xs transition-colors focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring",
              active
                ? "bg-foreground font-medium text-background"
                : "text-muted-foreground hover:bg-muted hover:text-foreground",
            )}
          >
            <span className="truncate">{entry.name}</span>
            <span
              className={cn(
                "shrink-0 tabular-nums opacity-70",
                !active && "hidden @6xl/home:inline",
              )}
            >
              {entry.bytes != null
                ? formatBytes(entry.bytes)
                : entry.tables?.toLocaleString("de-DE")}
            </span>
          </button>
        );
      })}
      {rest.length > 0 && (
        <Select value="" onValueChange={select}>
          <SelectTrigger
            size="sm"
            aria-label="Weitere Schemas"
            className="h-7 w-auto rounded-full border-0 bg-transparent px-3 text-xs shadow-none hover:bg-muted dark:bg-transparent dark:hover:bg-muted"
          >
            <SelectValue placeholder={`+${rest.length.toLocaleString("de-DE")}`} />
          </SelectTrigger>
          <SelectContent className="max-h-80">
            {rest.map((entry) => (
              <SelectItem key={entry.name} value={entry.name} className="text-xs">
                {entry.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      )}
    </nav>
  );
}

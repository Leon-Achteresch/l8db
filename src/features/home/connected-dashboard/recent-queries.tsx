import { Link, useNavigate } from "@tanstack/react-router";
import { ArrowUpRight } from "lucide-react";
import { formatDuration } from "@/lib/automation/format";
import { useActiveDatabase } from "@/lib/db-selection";
import { rowListKeyDown } from "@/lib/keyboard-nav";
import { onPress } from "@/lib/press";
import type { QueryHistoryEntry } from "@/lib/query-history";
import { useTableTabs } from "@/lib/table-tabs";
import { cn } from "@/lib/utils";
import type { Activity } from "../activity";
import { formatAgo, formatRows } from "../atlas/atlas-format";
import { WeekBars } from "./week-bars";

export function RecentQueries({
  recent,
  activity,
}: {
  recent: QueryHistoryEntry[];
  activity?: Activity;
}) {
  const navigate = useNavigate();
  const database = useActiveDatabase();
  const now = Date.now();

  function reopen(entry: QueryHistoryEntry) {
    const id = useTableTabs.getState().openQueryTabWithSql(entry.sql);
    void navigate({ to: "/query/$id", params: { id } });
  }

  return (
    <section
      data-startup="box"
      aria-label="Abfragen"
      className="flex min-h-0 flex-1 flex-col rounded-2xl bg-muted/50 p-2"
    >
      <h2
        data-startup=""
        className="flex shrink-0 items-center justify-between px-2.5 pt-1 pb-2 text-xs font-medium text-muted-foreground"
      >
        Abfragen
        <Link
          to="/query"
          aria-label="SQL-Arbeitsplatz öffnen"
          title="SQL-Arbeitsplatz öffnen"
          className="-mr-1 rounded-full p-1 transition-colors hover:bg-foreground/5 hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
        >
          <ArrowUpRight className="size-3.5" />
        </Link>
      </h2>
      {activity && activity.total > 0 && <WeekBars activity={activity} />}
      {recent.length ? (
        <ul
          aria-label="Letzte Abfragen"
          onKeyDown={rowListKeyDown}
          className="max-h-80 min-h-0 flex-1 overflow-auto pb-6 [mask-image:linear-gradient(to_top,transparent,black_2rem)] [scrollbar-width:none] @4xl/home:max-h-none"
        >
          {recent.map((entry) => (
            <li key={entry.id}>
              <button
                type="button"
                disabled={entry.truncated || entry.database !== database}
                title={
                  entry.truncated
                    ? "Nur gekürzt im Verlauf gespeichert"
                    : entry.database !== database
                      ? "Lief in einer anderen Datenbank"
                      : (entry.error ?? entry.sql.slice(0, 400))
                }
                tabIndex={0}
                {...onPress(() => reopen(entry))}
                className="block w-full rounded-lg px-2.5 py-2 text-left transition-colors enabled:cursor-pointer enabled:hover:bg-foreground/5 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring disabled:cursor-default"
              >
                <span className="block truncate font-mono text-[11.5px] leading-4">
                  {entry.sql}
                </span>
                <span className="mt-1 flex items-center gap-1.5 text-[11px] leading-4 tabular-nums text-muted-foreground">
                  <span>{formatAgo(entry.ranAt, now)}</span>
                  <span aria-hidden="true">·</span>
                  {entry.error ? (
                    <span className="text-destructive">Fehler</span>
                  ) : (
                    <span>{formatRows(entry.rowCount ?? 0)}</span>
                  )}
                  <span
                    className={cn(
                      "ml-auto",
                      (entry.durationMs ?? 0) >= 1000 && "font-medium text-foreground",
                    )}
                  >
                    {formatDuration(entry.durationMs)}
                  </span>
                </span>
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="px-2.5 pt-1 pb-2 text-xs text-muted-foreground">Noch keine Abfragen</p>
      )}
    </section>
  );
}

import { type ComponentProps, useMemo } from "react";
import { useQueryHistoryStore } from "@/lib/query-history";
import { selectActivity } from "../activity";
import { RecentQueries } from "../connected-dashboard/recent-queries";
import { TrailList } from "./trail-list";

export function ContinueRail({
  connectionId,
  database,
  ...trail
}: { connectionId: string; database: string | null } & ComponentProps<typeof TrailList>) {
  const history = useQueryHistoryStore((state) => state.entries);
  const activity = useMemo(
    () => selectActivity(history, connectionId, database, Date.now()),
    [history, connectionId, database],
  );

  return (
    <aside className="flex min-w-0 flex-col gap-3 @4xl/home:absolute @4xl/home:inset-0">
      <section
        data-startup=""
        aria-label="Weitermachen"
        className="shrink-0 rounded-2xl bg-muted/50 p-2"
      >
        <h2 className="px-2.5 pt-1.5 pb-1 text-xs font-medium text-muted-foreground">
          Weitermachen
        </h2>
        <TrailList {...trail} />
      </section>
      <RecentQueries recent={activity.recent} activity={activity} />
    </aside>
  );
}

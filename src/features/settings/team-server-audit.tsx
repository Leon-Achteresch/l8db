import { useInfiniteQuery } from "@tanstack/react-query";
import { AnimatePresence } from "motion/react";
import { PresenceButton } from "@/components/motion/presence-button";
import { teamServerAudit } from "@/lib/db/team-server";
import { teamErrorText } from "@/lib/team/sync";

const PAGE = 100;

export function TeamServerAudit({ server }: { server: string }) {
  const audit = useInfiniteQuery({
    queryKey: ["team-server-audit", server],
    queryFn: ({ pageParam }) => teamServerAudit(server, pageParam),
    initialPageParam: null as number | null,
    getNextPageParam: (last) =>
      last.entries.length === PAGE ? (last.entries.at(-1)?.id ?? null) : null,
    staleTime: 30_000,
  });

  if (audit.isError)
    return (
      <p role="alert" className="text-destructive">
        {teamErrorText(audit.error)}
      </p>
    );
  return (
    <div className="space-y-2">
      <ul aria-label="Protokoll" className="max-h-72 space-y-0.5 overflow-y-auto">
        {audit.data?.pages.flatMap((page) =>
          page.entries.map((entry) => (
            <li
              key={entry.id}
              className="flex h-7 items-center gap-3 rounded-md px-2 hover:bg-muted/40"
            >
              <span className="shrink-0 text-muted-foreground tabular-nums">
                {new Date(entry.at * 1000).toLocaleString("de-DE", {
                  dateStyle: "short",
                  timeStyle: "short",
                })}
              </span>
              <span className="shrink-0 font-mono">{entry.action}</span>
              <span className="min-w-0 flex-1 truncate">
                {[entry.kind, entry.item].filter(Boolean).join(" · ")}
              </span>
              <span className="min-w-0 truncate text-muted-foreground">{entry.actor}</span>
            </li>
          )),
        )}
      </ul>
      <AnimatePresence initial={false}>
        {audit.hasNextPage && (
          <PresenceButton
            key="presence"
            size="xs"
            variant="ghost"
            disabled={audit.isFetchingNextPage}
            onClick={() => void audit.fetchNextPage()}
          >
            Ältere laden
          </PresenceButton>
        )}
      </AnimatePresence>
    </div>
  );
}

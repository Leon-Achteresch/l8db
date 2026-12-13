import { useQuery } from "@tanstack/react-query";
import { ArrowRightIcon, RadarIcon } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { TeamServerConfirm } from "@/features/settings/team-server-confirm";
import { type TeamServerFound, teamServerDiscover } from "@/lib/db/team-server";
import { appear } from "@/lib/motion-presets";
import { cn } from "@/lib/utils";

interface TeamServerSearchProps {
  auto: boolean;
  disabled: boolean;
  onPick: (url: string) => void;
}

export function TeamServerSearch({ auto, disabled, onPick }: TeamServerSearchProps) {
  const search = useQuery({
    queryKey: ["team-server-discover"],
    queryFn: teamServerDiscover,
    enabled: auto,
    staleTime: 60_000,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
  const found = search.data ?? [];
  const [picked, setPicked] = useState<TeamServerFound | null>(null);

  return (
    <div className="space-y-2">
      {found.map((server) => (
        <button
          key={server.url}
          type="button"
          disabled={disabled}
          onClick={() => setPicked(server)}
          className="group flex w-full max-w-md cursor-pointer items-center gap-3 rounded-lg bg-muted/40 px-3 py-2 text-left transition-colors hover:bg-muted active:bg-muted/70 disabled:pointer-events-none disabled:opacity-50"
        >
          <span className="size-1.5 shrink-0 rounded-full bg-blue-500" />
          <span className="min-w-0 break-all font-mono font-medium">
            {server.url.replace(/\/$/, "")}
          </span>
          <span className="min-w-0 max-w-32 shrink-[4] truncate text-muted-foreground">
            {server.organization}
          </span>
          <span className="ml-auto flex shrink-0 items-center gap-1 text-muted-foreground group-hover:text-foreground">
            Verbinden
            <ArrowRightIcon className="size-3.5" />
          </span>
        </button>
      ))}
      <div className="flex items-center gap-2">
        <Button
          size="sm"
          variant="ghost"
          disabled={disabled || search.isFetching}
          onClick={() => void search.refetch()}
        >
          <RadarIcon className={cn("size-3.5", search.isFetching && "animate-pulse")} />
          <span>{search.isFetching ? "Suche im Netzwerk…" : "Im Netzwerk suchen"}</span>
        </Button>
        <AnimatePresence initial={false}>
          {search.isFetched && !search.isFetching && found.length === 0 && (
            <motion.span key="presence" {...appear("fade")} className="text-muted-foreground">
              Kein Server gefunden
            </motion.span>
          )}
        </AnimatePresence>
      </div>
      <TeamServerConfirm
        server={picked}
        onCancel={() => setPicked(null)}
        onConfirm={(url) => {
          setPicked(null);
          onPick(url);
        }}
      />
    </div>
  );
}

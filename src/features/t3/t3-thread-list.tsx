import { LoaderCircle, Plus, Search } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { presence } from "@/lib/motion-presets";
import type { T3Shell } from "@/lib/t3/shell";
import { T3ThreadRow } from "./t3-thread-row";

const ALL = "__all__";
const PAGE = 150;

export function T3ThreadList({
  shell,
  project,
  activeId,
  loadingOlder,
  onProject,
  onPick,
  onNew,
  onOlder,
}: {
  shell: T3Shell;
  project: string | null;
  activeId: string | null;
  loadingOlder: boolean;
  onProject: (id: string | null) => void;
  onPick: (id: string) => void;
  onNew: () => void;
  onOlder: () => void;
}) {
  const [query, setQuery] = useState("");
  const [limit, setLimit] = useState(PAGE);
  const titles = useMemo(
    () => new Map(shell.projects.map((entry) => [entry.id, entry.title])),
    [shell.projects],
  );
  const visible = useMemo(() => {
    const needle = query.trim().toLocaleLowerCase("de");
    return shell.threads.filter(
      (thread) =>
        (!project || thread.projectId === project) &&
        (!needle || thread.title.toLocaleLowerCase("de").includes(needle)),
    );
  }, [shell.threads, project, query]);
  const waiting = visible.filter((thread) => thread.waiting).length;
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 items-center gap-1.5 px-3 pb-2">
        <Select
          value={project ?? ALL}
          onValueChange={(value) => onProject(value === ALL ? null : value)}
        >
          <SelectTrigger
            size="sm"
            className="h-8 min-w-0 flex-1 rounded-full border-0 bg-muted/60 text-[12px] shadow-none"
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={ALL}>Alle Projekte</SelectItem>
            {shell.projects.map((entry) => (
              <SelectItem key={entry.id} value={entry.id}>
                {entry.title}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Button size="sm" className="h-8 rounded-full" onClick={onNew}>
          <Plus />
          Neu
        </Button>
      </div>
      <label className="mx-3 mb-1 flex h-8 shrink-0 items-center gap-2 rounded-lg bg-muted/40 px-2 text-muted-foreground focus-within:ring-2 focus-within:ring-ring">
        <Search className="size-3.5" />
        <input
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Threads suchen"
          aria-label="Threads suchen"
          className="min-w-0 flex-1 bg-transparent text-[13px] text-foreground outline-none placeholder:text-muted-foreground"
        />
        <AnimatePresence initial={false}>
          {waiting > 0 && (
            <motion.span
              key="presence"
              {...presence("fade")}
              className="rounded-full bg-amber-500/15 px-1.5 text-[11px] font-medium text-amber-600 tabular-nums dark:text-amber-400"
            >
              {waiting} warten
            </motion.span>
          )}
        </AnimatePresence>
      </label>
      <div className="min-h-0 flex-1 space-y-0.5 overflow-y-auto px-1.5 pb-2">
        {!shell.ready ? (
          <div className="grid place-items-center py-8">
            <LoaderCircle className="size-4 animate-spin text-muted-foreground" />
          </div>
        ) : visible.length === 0 ? (
          <p className="px-2 py-3 text-xs text-muted-foreground">Keine Threads.</p>
        ) : (
          visible
            .slice(0, limit)
            .map((thread) => (
              <T3ThreadRow
                key={thread.id}
                thread={thread}
                project={project ? undefined : titles.get(thread.projectId)}
                active={thread.id === activeId}
                onPick={onPick}
              />
            ))
        )}
        {visible.length > limit ? (
          <Button
            variant="ghost"
            size="sm"
            className="w-full text-muted-foreground"
            onClick={() => setLimit((value) => value + PAGE)}
          >
            Mehr anzeigen
          </Button>
        ) : (
          shell.older && (
            <Button
              variant="ghost"
              size="sm"
              className="w-full text-muted-foreground"
              disabled={loadingOlder}
              onClick={onOlder}
            >
              {loadingOlder && <LoaderCircle className="animate-spin" />}
              Ältere laden
            </Button>
          )
        )}
      </div>
    </div>
  );
}

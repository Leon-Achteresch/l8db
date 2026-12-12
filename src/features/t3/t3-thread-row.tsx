import { formatRelative } from "@/lib/automation/format";
import type { T3ThreadSummary } from "@/lib/db/t3";
import { cn } from "@/lib/utils";
import { T3StatusIcon } from "./t3-status-icon";

export function T3ThreadRow({
  thread,
  project,
  active,
  onPick,
}: {
  thread: T3ThreadSummary;
  project?: string;
  active: boolean;
  onPick: (id: string) => void;
}) {
  return (
    <button
      type="button"
      onClick={() => onPick(thread.id)}
      aria-current={active || undefined}
      className={cn(
        "flex w-full cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-left outline-none transition-colors hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-ring active:bg-muted",
        active && "bg-muted",
      )}
    >
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[13px] leading-5 text-foreground">
          {thread.title || "Ohne Titel"}
        </span>
        <span className="block truncate text-[11px] text-muted-foreground tabular-nums">
          {[project, formatRelative(thread.updatedAt), thread.model].filter(Boolean).join(" · ")}
        </span>
      </span>
      <T3StatusIcon
        status={thread.error ? "failed" : thread.status}
        running={thread.running}
        waiting={thread.waiting}
      />
    </button>
  );
}

import { Eye, Unlock } from "lucide-react";
import {
  isReadOnlyConnection,
  useActiveConnection,
  useReadOnlyConnection,
} from "@/lib/connections";
import {
  isProduction,
  useWriteModeRemaining,
  useWriteModeStore,
  WRITE_MODE_MINUTES,
} from "@/lib/environments-core";
import { cn } from "@/lib/utils";

interface Props {
  className?: string;
}

const chipClass =
  "inline-flex h-7 shrink-0 items-center gap-1.5 rounded-full border border-amber-500/60 bg-amber-500/10 px-2.5 text-xs font-medium text-amber-700 dark:text-amber-400";
const buttonClass = "cursor-pointer transition-colors hover:bg-amber-500/20 active:bg-amber-500/30";

function formatRemaining(ms: number): string {
  const total = Math.ceil(ms / 1000);
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
}

export function ReadOnlyBadge({ className }: Props) {
  const readOnly = useReadOnlyConnection();
  const connection = useActiveConnection();
  const remaining = useWriteModeRemaining(connection?.id);
  const unlockable = Boolean(
    connection && !isReadOnlyConnection(connection) && isProduction(connection),
  );

  if (connection && remaining !== null && unlockable)
    return (
      <button
        type="button"
        className={cn(chipClass, buttonClass, "tabular-nums", className)}
        title="Schreibmodus beenden"
        aria-label="Schreibmodus beenden"
        onClick={() => useWriteModeStore.getState().unlock(connection.id, 0)}
      >
        <Unlock className="size-3.5" />
        <span>{formatRemaining(remaining)}</span>
      </button>
    );
  if (!readOnly) return null;
  if (connection && unlockable)
    return (
      <button
        type="button"
        className={cn(chipClass, buttonClass, className)}
        title={`Schreibmodus für ${WRITE_MODE_MINUTES} min aktivieren`}
        aria-label={`Schreibmodus für ${WRITE_MODE_MINUTES} min aktivieren`}
        onClick={() => useWriteModeStore.getState().unlock(connection.id)}
      >
        <Eye className="size-3.5" />
        <span className="@max-[14rem]/header-search:sr-only">Lesemodus</span>
      </button>
    );
  return (
    <span
      className={cn(chipClass, className)}
      title="Lesemodus: Schreibzugriffe sind für diese Verbindung gesperrt."
      role="status"
      aria-label="Verbindung im Lesemodus"
    >
      <Eye className="size-3.5" />
      <span className="@max-[14rem]/header-search:sr-only">Lesemodus</span>
    </span>
  );
}

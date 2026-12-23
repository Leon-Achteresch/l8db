import { StorageConfirmButton } from "@/features/settings/storage-confirm-button";
import type { TableSnapshotMeta } from "@/lib/db";
import { formatBytes } from "@/lib/storage-usage";
import { snapshotTime } from "@/lib/table-history";
import { cn } from "@/lib/utils";

interface Props {
  snapshot: TableSnapshotMeta;
  active: boolean;
  disabled: boolean;
  onSelect: () => void;
  onDelete: () => void;
}

export function SnapshotListItem({ snapshot, active, disabled, onSelect, onDelete }: Props) {
  return (
    <li
      className={cn(
        "group flex items-center gap-1 rounded-lg pr-1 transition-colors",
        active ? "bg-primary/10" : "hover:bg-muted/60",
      )}
    >
      <button
        type="button"
        disabled={disabled}
        aria-pressed={active}
        onClick={onSelect}
        className="min-w-0 flex-1 cursor-pointer rounded-lg px-2.5 py-2 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-default disabled:opacity-60"
      >
        <span className="block truncate text-sm font-medium" title={snapshot.name}>
          {snapshot.name}
        </span>
        <span className="block truncate text-xs tabular-nums text-muted-foreground">
          {snapshotTime(snapshot.createdAt)} · {snapshot.rows.toLocaleString("de-DE")} Zeilen ·{" "}
          {formatBytes(snapshot.bytes)}
        </span>
      </button>
      <StorageConfirmButton
        iconOnly
        label={`${snapshot.name} löschen`}
        title={`Schnappschuss „${snapshot.name}“ löschen?`}
        description="Die gespeicherten Zeilen werden von diesem Computer entfernt."
        confirm="Löschen"
        onConfirm={onDelete}
      />
    </li>
  );
}

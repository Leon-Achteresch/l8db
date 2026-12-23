import { CameraIcon, HistoryIcon, LockOpenIcon } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { errorMessageOf } from "@/lib/error-details";
import { useNewFeatureVisibility } from "@/lib/hooks/use-new-feature-visibility";
import { formatBytes } from "@/lib/storage-usage";
import { CURRENT_STATE } from "@/lib/table-history";
import { SnapshotDiffView } from "./table-history-panel/snapshot-diff-view";
import { SnapshotListItem } from "./table-history-panel/snapshot-list-item";
import { useTableHistory } from "./table-history-panel/use-table-history";

interface Props {
  schema: string;
  table: string;
  hasPrimaryKey: boolean;
}

export function TableHistoryPanel({ schema, table, hasPrimaryKey }: Props) {
  const { ref } = useNewFeatureVisibility<HTMLDivElement>("table.history");
  const history = useTableHistory(schema, table);
  const [name, setName] = useState("");
  const [baseId, setBaseId] = useState<string | null>(null);
  const { job, comparison, list } = history;
  const snapshots = list.data?.snapshots ?? [];
  const base = snapshots.find((entry) => entry.id === baseId);
  const error = history.error ?? (list.error ? errorMessageOf(list.error) : null);

  if (!hasPrimaryKey && !list.isLoading && snapshots.length === 0) {
    return (
      <div
        ref={ref}
        className="flex flex-1 flex-col items-center justify-center gap-2 p-6 text-center"
      >
        <HistoryIcon className="size-6 text-muted-foreground" />
        <p className="text-sm font-medium">Kein Primärschlüssel</p>
        <p className="max-w-sm text-sm text-muted-foreground">
          Ohne ihn lassen sich Zeilen zwischen zwei Ständen nicht eindeutig zuordnen.
        </p>
      </div>
    );
  }

  return (
    <div ref={ref} className="flex min-h-0 flex-1 overflow-hidden">
      <aside className="flex w-72 shrink-0 flex-col bg-muted/30" aria-label="Schnappschüsse">
        <form
          className="flex items-center gap-1.5 p-3"
          onSubmit={(event) => {
            event.preventDefault();
            if (name.trim()) void history.create(name.trim(), () => setName(""));
          }}
        >
          <Input
            value={name}
            maxLength={120}
            onChange={(event) => setName(event.target.value)}
            placeholder="z. B. Vor Import"
            aria-label="Name des Schnappschusses"
            className="h-7 text-xs"
            disabled={job !== null}
          />
          <Button type="submit" size="xs" disabled={!name.trim() || job !== null || !hasPrimaryKey}>
            <CameraIcon />
            Speichern
          </Button>
        </form>
        <ul className="min-h-0 flex-1 space-y-0.5 overflow-y-auto px-2">
          {snapshots.map((snapshot) => (
            <SnapshotListItem
              key={snapshot.id}
              snapshot={snapshot}
              active={snapshot.id === baseId}
              disabled={job !== null}
              onSelect={() => {
                setBaseId(snapshot.id);
                void history.compare(snapshot, CURRENT_STATE);
              }}
              onDelete={() => void history.remove(snapshot.id)}
            />
          ))}
        </ul>
        <div className="space-y-1 p-3 text-xs text-muted-foreground">
          <p className="flex items-center gap-1.5">
            <LockOpenIcon className="size-3 shrink-0" />
            Unverschlüsselt auf diesem Computer
          </p>
          {list.data ? (
            <p className="tabular-nums">
              Max. {list.data.maxRows.toLocaleString("de-DE")} Zeilen ·{" "}
              {formatBytes(list.data.maxBytes)}
            </p>
          ) : null}
        </div>
      </aside>
      <div className="flex min-w-0 flex-1 flex-col">
        {error ? (
          <p role="alert" className="shrink-0 whitespace-pre-wrap p-3 text-sm text-destructive">
            {error}
          </p>
        ) : null}
        {job ? (
          <div
            role="status"
            className="flex flex-1 items-center justify-center gap-3 text-sm text-muted-foreground"
          >
            <Spinner />
            <span className="tabular-nums">
              {job.cancelling
                ? "Wird abgebrochen…"
                : job.rows
                  ? `${job.rows.toLocaleString("de-DE")} Zeilen gelesen`
                  : "Tabelle wird gelesen…"}
            </span>
            <Button size="xs" variant="outline" disabled={job.cancelling} onClick={history.cancel}>
              Abbrechen
            </Button>
          </div>
        ) : comparison && base ? (
          <SnapshotDiffView
            key={`${comparison.older.id}:${comparison.newer.id}`}
            base={base}
            snapshots={snapshots}
            comparison={comparison}
            onCompare={(target) => void history.compare(base, target)}
            onOpenSql={history.openRestoreSql}
          />
        ) : error ? null : (
          <div className="flex flex-1 flex-col items-center justify-center gap-2 text-sm text-muted-foreground">
            <HistoryIcon className="size-6" />
            {snapshots.length
              ? "Schnappschuss zum Vergleichen wählen"
              : "Noch keine Schnappschüsse"}
          </div>
        )}
      </div>
    </div>
  );
}

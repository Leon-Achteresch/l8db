import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { StorageConfirmButton } from "@/features/settings/storage-confirm-button";
import { clearTableSnapshots, tableSnapshotUsage } from "@/lib/db";
import { errorMessageOf } from "@/lib/error-details";
import { formatBytes } from "@/lib/storage-usage";

export function StorageSnapshotsSection() {
  const queryClient = useQueryClient();
  const { data } = useQuery({
    queryKey: ["table-snapshot-usage"],
    queryFn: tableSnapshotUsage,
    staleTime: 0,
  });
  if (!data?.bytes) return null;

  const clear = async () => {
    try {
      await clearTableSnapshots();
    } catch (error) {
      toast.error(errorMessageOf(error));
    }
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ["table-snapshot-usage"] }),
      queryClient.invalidateQueries({ queryKey: ["table-snapshots"] }),
    ]);
  };

  return (
    <section
      aria-labelledby="storage-snapshots-heading"
      className="flex items-center gap-3 px-2"
      data-setting-id="storage-table-snapshots"
    >
      <h3 id="storage-snapshots-heading" className="text-sm font-medium">
        Tabellen-Schnappschüsse
      </h3>
      <span className="text-xs tabular-nums text-muted-foreground">
        {data.count} · {formatBytes(data.bytes)} · unverschlüsselt
      </span>
      <span className="ml-auto">
        <StorageConfirmButton
          label="Alle löschen"
          title="Alle Tabellen-Schnappschüsse löschen?"
          description="Das betrifft alle Verbindungen auf diesem Computer."
          confirm="Löschen"
          onConfirm={() => void clear()}
        />
      </span>
    </section>
  );
}

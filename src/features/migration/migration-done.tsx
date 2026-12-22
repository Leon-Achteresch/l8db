import { SegmentedControl } from "@/components/motion/segmented-control";
import { Button } from "@/components/ui/button";
import { DateFormatControl } from "@/features/connections/date-format-control";
import { FunctionKeyBar } from "@/features/settings/settings-hotkeys-tab/function-key-bar";
import { useConnectionsStore } from "@/lib/connections";
import { activeHotkeyProfile, type HotkeyProfileId, useHotkeysStore } from "@/lib/hotkeys";
import type { MigrationEntry } from "@/lib/migration/import";
import { type MigrationTool, migrationTool } from "@/lib/migration/tools";
import { setDateFormat } from "@/lib/oracle-format";
import { MigrationPage } from "./migration-page";

interface Props {
  tool: MigrationTool;
  count: number;
  production: number;
  known: number;
  missing: number;
  errors: string[];
  oracle: string[];
  first: MigrationEntry | null;
  continueLabel: string;
  onFinish: (connectionId: string | null) => void;
}

export function MigrationDone({
  tool,
  count,
  production,
  known,
  missing,
  errors,
  oracle,
  first,
  continueLabel,
  onFinish,
}: Props) {
  const overrides = useHotkeysStore((state) => state.overrides);
  const applyProfile = useHotkeysStore((state) => state.applyProfile);
  const dateFormat = useConnectionsStore(
    (state) => state.connections.find(({ id }) => id === oracle[0])?.dateFormat ?? null,
  );
  const { label, keys } = migrationTool(tool);
  const facts = [
    count === 1 ? "1 Verbindung" : `${count} Verbindungen`,
    production ? `${production} davon Produktion` : "",
    missing ? `${missing} ohne Adresse` : "",
    known ? `${known} schon vorhanden` : "",
  ].filter(Boolean);
  return (
    <MigrationPage
      title={missing ? "Übernommen." : "Alles da."}
      footer={
        <>
          <Button variant={first ? "ghost" : "default"} onClick={() => onFinish(null)}>
            {continueLabel}
          </Button>
          {first && (
            <Button onClick={() => onFinish(first.id)} className="min-w-0">
              <span className="truncate">{first.title} öffnen</span>
            </Button>
          )}
        </>
      }
    >
      <p className="-mt-4 text-sm text-muted-foreground tabular-nums">{facts.join(", ")}</p>
      {errors.length > 0 && (
        <ul className="mt-4 max-h-28 overflow-y-auto text-xs text-destructive">
          {[...new Set(errors)].map((error) => (
            <li key={error}>{error}</li>
          ))}
        </ul>
      )}
      {oracle.length > 0 && (
        <div className="mt-8 flex items-center justify-between gap-4 tabular-nums">
          <h3 className="text-sm font-medium">Datum und Zahlen in SQL</h3>
          <DateFormatControl value={dateFormat} onChange={(next) => setDateFormat(oracle, next)} />
        </div>
      )}
      {keys && (
        <div className="mt-8 space-y-4">
          <div className="flex items-center justify-between gap-4">
            <h3 className="text-sm font-medium">Tasten</h3>
            <SegmentedControl<HotkeyProfileId>
              label="Tasten"
              value={activeHotkeyProfile(overrides)}
              options={[
                { value: keys, label: `Wie ${label}` },
                { value: "l8db", label: "l8db" },
              ]}
              onChange={applyProfile}
            />
          </div>
          <FunctionKeyBar overrides={overrides} />
        </div>
      )}
    </MigrationPage>
  );
}

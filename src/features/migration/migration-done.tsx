import { SegmentedControl } from "@/components/motion/segmented-control";
import { Button } from "@/components/ui/button";
import { FunctionKeyBar } from "@/features/settings/settings-hotkeys-tab/function-key-bar";
import { activeHotkeyProfile, type HotkeyProfileId, useHotkeysStore } from "@/lib/hotkeys";
import type { MigrationEntry } from "@/lib/migration/import";
import { type MigrationTool, migrationTool } from "@/lib/migration/tools";
import { MigrationPage } from "./migration-page";

interface Props {
  tool: MigrationTool;
  count: number;
  production: number;
  known: number;
  missing: number;
  errors: string[];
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
  first,
  continueLabel,
  onFinish,
}: Props) {
  const overrides = useHotkeysStore((state) => state.overrides);
  const applyProfile = useHotkeysStore((state) => state.applyProfile);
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

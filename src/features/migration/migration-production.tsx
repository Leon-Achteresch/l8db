import { Button } from "@/components/ui/button";
import type { MigrationEntry } from "@/lib/migration/import";
import { useOrganizationStore } from "@/lib/organization-state";
import { useSettingsStore } from "@/lib/settings";
import { MigrationPage } from "./migration-page";
import { ProductionLane } from "./production-lane";

interface Props {
  entries: MigrationEntry[];
  production: Set<string>;
  source: string | null;
  onChange: (production: Set<string>) => void;
  onAddresses?: () => void;
  onBack?: () => void;
  onNext: () => void;
}

export function MigrationProduction({
  entries,
  production,
  source,
  onChange,
  onAddresses,
  onBack,
  onNext,
}: Props) {
  const locks = useSettingsStore((state) => state.productionReadOnly);
  const exempt = useOrganizationStore((state) => state.policy?.ignoreProduction);
  const move = (id: string) => {
    const next = new Set(production);
    if (!next.delete(id)) next.add(id);
    onChange(next);
  };
  return (
    <MigrationPage
      title="Welche davon sind Produktion?"
      footer={
        <>
          {onBack ? (
            <Button variant="ghost" onClick={onBack}>
              Zurück
            </Button>
          ) : (
            <span />
          )}
          <Button onClick={onNext}>{onBack ? `${entries.length} übernehmen` : "Weiter"}</Button>
        </>
      }
    >
      <div className="grid gap-3 @min-[36rem]:grid-cols-2">
        <ProductionLane
          production
          title="Produktion"
          hint={
            locks && !exempt ? "Schreibgeschützt, bis du den Schreibmodus einschaltest" : undefined
          }
          entries={entries.filter((entry) => production.has(entry.id))}
          onMove={move}
        />
        <ProductionLane
          title="Nicht eingeordnet"
          entries={entries.filter((entry) => !production.has(entry.id))}
          onMove={move}
        />
      </div>
      {source && onAddresses && (
        <div className="mt-4 flex items-center gap-2 text-xs text-muted-foreground">
          <span className="min-w-0 truncate" title={source}>
            Adressen aus <span className="font-mono text-foreground">{source}</span>
          </span>
          <Button size="sm" variant="ghost" onClick={onAddresses}>
            Ansehen
          </Button>
        </div>
      )}
    </MigrationPage>
  );
}

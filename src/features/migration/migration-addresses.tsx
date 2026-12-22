import { open } from "@tauri-apps/plugin-dialog";
import { useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { readTnsFile, type TnsFile } from "@/lib/db";
import {
  type AddressState,
  aliasKey,
  betterFile,
  enterAddress,
  missingAliases,
  settleConflicts,
  switchFile,
} from "@/lib/migration/addresses";
import type { MigrationEntry } from "@/lib/migration/import";
import { AddressRow } from "./address-row";
import { MigrationPage } from "./migration-page";
import { OracleClientBox } from "./oracle-client-box";
import type { OracleClient } from "./use-oracle-client";

interface Props {
  entries: MigrationEntry[];
  aliases: string[];
  files: TnsFile[];
  state: AddressState;
  client: OracleClient;
  onChange: (state: AddressState) => void;
  onBack: () => void;
  onNext: () => void;
}

export function MigrationAddresses({
  entries,
  aliases,
  files,
  state,
  client,
  onChange,
  onBack,
  onNext,
}: Props) {
  const [error, setError] = useState<string | null>(null);
  const missing = useMemo(() => missingAliases(state, aliases).length, [state, aliases]);
  const better = useMemo(() => betterFile(state, aliases, files), [state, aliases, files]);
  const conflicts = Object.keys(state.conflicts).length;

  const pick = async () => {
    const path = await open({
      multiple: false,
      directory: false,
      filters: [{ name: "tnsnames.ora", extensions: ["ora"] }],
    });
    if (typeof path !== "string") return;
    try {
      onChange(switchFile(state, aliases, await readTnsFile(path)));
      setError(null);
    } catch (caught) {
      setError(String(caught));
    }
  };

  const title = !client.ready
    ? client.loading
      ? "Der Oracle-Client kommt."
      : "Der Oracle-Client fehlt noch."
    : conflicts
      ? conflicts === 1
        ? "Ein Name zeigt auf zwei Datenbanken."
        : `${conflicts} Namen zeigen auf zwei Datenbanken.`
      : missing
        ? missing === 1
          ? "Eine Adresse fehlt noch."
          : `${missing} Adressen fehlen noch.`
        : "Alle Adressen sind da.";

  return (
    <MigrationPage
      title={title}
      footer={
        <>
          <Button variant="ghost" onClick={onBack}>
            Zurück
          </Button>
          <Button
            variant={client.ready && !missing ? "default" : "outline"}
            disabled={conflicts > 0}
            disabledReason="Erst wählen, welche Adresse gilt"
            onClick={onNext}
          >
            {client.loading
              ? "Im Hintergrund laden"
              : client.ready
                ? missing
                  ? "Trotzdem weiter"
                  : "Weiter"
                : "Später einrichten"}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        {!client.ready && <OracleClientBox client={client} />}
        {conflicts > 1 && (
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              variant="outline"
              onClick={() => onChange(settleConflicts(state, "before"))}
            >
              Überall die bisherige
            </Button>
            <Button
              size="sm"
              variant="outline"
              onClick={() => onChange(settleConflicts(state, "after"))}
            >
              Überall die neue
            </Button>
          </div>
        )}
        {better && (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-primary/10 px-4 py-3">
            <div className="min-w-0 flex-1 basis-60">
              <p className="text-sm font-medium">
                {better.hits === missing
                  ? "Hier stehen alle fehlenden"
                  : `Hier stehen ${better.hits} der fehlenden`}
              </p>
              <p title={better.file.path} className="truncate font-mono text-xs">
                {better.file.path}
              </p>
            </div>
            <Button size="sm" onClick={() => onChange(switchFile(state, aliases, better.file))}>
              Diese Datei nehmen
            </Button>
          </div>
        )}
        <div className="flex items-center gap-2 text-xs text-muted-foreground">
          <span className="min-w-0 truncate" title={state.file?.path}>
            {state.file ? (
              <>
                Aus <span className="font-mono text-foreground">{state.file.path}</span>
              </>
            ) : (
              "Keine tnsnames.ora gefunden"
            )}
          </span>
          {files.length > 1 ? (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button size="sm" variant="ghost">
                  Andere Datei
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="z-[10000003] max-w-xl">
                {files.map((file) => (
                  <DropdownMenuItem
                    key={file.path}
                    disabled={file.path === state.file?.path}
                    className="font-mono text-xs"
                    onSelect={() => onChange(switchFile(state, aliases, file))}
                  >
                    {file.path}
                  </DropdownMenuItem>
                ))}
                <DropdownMenuSeparator />
                <DropdownMenuItem onSelect={() => void pick()}>Datei wählen …</DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          ) : (
            <Button size="sm" variant="ghost" onClick={() => void pick()}>
              {state.file ? "Andere Datei" : "Datei wählen"}
            </Button>
          )}
        </div>
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
        <ul className="max-h-[42vh] overflow-y-auto">
          {entries.map((entry) => {
            const key = entry.alias && aliasKey(entry.alias);
            return (
              <AddressRow
                key={entry.id}
                entry={entry}
                found={key ? state.found[key] : undefined}
                conflict={key ? state.conflicts[key] : undefined}
                directory={Boolean(state.file?.directory)}
                onEnter={(alias, value) => onChange(enterAddress(state, alias, value))}
                onSettle={(take, alias) => onChange(settleConflicts(state, take, aliasKey(alias)))}
              />
            );
          })}
        </ul>
      </div>
    </MigrationPage>
  );
}

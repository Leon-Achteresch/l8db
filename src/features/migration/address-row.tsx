import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { AddressConflict, FoundAddress } from "@/lib/migration/addresses";
import type { MigrationEntry } from "@/lib/migration/import";
import { cn } from "@/lib/utils";

interface Props {
  entry: MigrationEntry;
  found?: FoundAddress;
  conflict?: AddressConflict;
  directory: boolean;
  onEnter: (alias: string, value: string) => void;
  onSettle: (take: "before" | "after", alias: string) => void;
}

export function AddressRow({ entry, found, conflict, directory, onEnter, onSettle }: Props) {
  const [draft, setDraft] = useState<string | null>(null);
  const [invalid, setInvalid] = useState(false);
  const address = entry.address ?? found?.address;
  const alias = entry.alias ?? "";
  const submit = () => {
    try {
      onEnter(alias, draft ?? "");
      setDraft(null);
    } catch {
      setInvalid(true);
    }
  };
  return (
    <li className="grid min-h-10 grid-cols-[minmax(0,1fr)_minmax(0,1.6fr)] items-center gap-4 rounded-lg px-3 py-1.5 odd:bg-muted/40">
      <span className="flex min-w-0 items-baseline gap-2">
        <span
          aria-hidden="true"
          className={cn(
            "size-1.5 shrink-0 self-center rounded-full",
            conflict || !address ? "bg-amber-500" : "bg-emerald-500",
          )}
        />
        <span className="truncate text-sm font-medium">{entry.title}</span>
        <span className="truncate text-xs text-muted-foreground">{entry.user}</span>
      </span>
      {conflict ? (
        <fieldset className="grid gap-1">
          <legend className="sr-only">Adresse für {entry.title}</legend>
          {(["before", "after"] as const).map((take) => (
            <Button
              key={take}
              size="sm"
              variant="outline"
              title={conflict[take].path ?? undefined}
              className="h-auto min-w-0 justify-start gap-2 py-1"
              onClick={() => onSettle(take, alias)}
            >
              <span className="w-10 shrink-0 text-left text-xs text-muted-foreground">
                {take === "before" ? "Bisher" : "Neu"}
              </span>
              <span className="min-w-0 truncate font-mono text-xs">{conflict[take].address}</span>
            </Button>
          ))}
        </fieldset>
      ) : address ? (
        <span title={found?.path ?? undefined} className="truncate font-mono text-xs">
          {address}
        </span>
      ) : draft === null ? (
        <span className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
          {directory ? "Nicht in der Datei, evtl. im Verzeichnisdienst" : "Nicht in der Datei"}
          <Button
            size="sm"
            variant="ghost"
            aria-label={`Adresse für ${entry.title} eintragen`}
            onClick={() => setDraft("")}
          >
            Eintragen
          </Button>
        </span>
      ) : (
        <Input
          autoFocus
          value={draft}
          aria-label={`Adresse für ${entry.title}`}
          aria-invalid={invalid}
          placeholder="host:1521/service"
          spellCheck={false}
          className="h-8 font-mono text-xs"
          onChange={(event) => {
            setInvalid(false);
            setDraft(event.target.value);
          }}
          onBlur={() => (draft.trim() ? submit() : setDraft(null))}
          onKeyDown={(event) => {
            if (event.key === "Enter") submit();
            if (event.key !== "Escape") return;
            event.stopPropagation();
            setDraft(null);
          }}
        />
      )}
    </li>
  );
}

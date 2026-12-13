import { CheckIcon, ChevronsUpDownIcon } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { useMemo, useState } from "react";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import {
  getDataTypeGroups,
  isListedDataType,
  isValidLength,
  typeLength,
} from "@/features/alter-table/alter-table-view/data-types";
import type { DatabaseKind } from "@/lib/db";
import { presence } from "@/lib/motion-presets";
import { cn } from "@/lib/utils";

export interface DataTypeComboboxProps {
  value: string;
  onChange: (value: string) => void;
  kind: DatabaseKind;
  className?: string;
}

export function DataTypeCombobox({ value, onChange, kind, className }: DataTypeComboboxProps) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [lengthDraft, setLengthDraft] = useState<string | null>(null);
  const groups = useMemo(() => getDataTypeGroups(kind), [kind]);

  const isCustom = value !== "" && !isListedDataType(groups, value);
  const custom = search.trim();
  const offerCustom = custom !== "" && !isListedDataType(groups, custom);
  const sized = typeLength(value);
  const select = (next: string) => {
    onChange(next);
    setSearch("");
    setOpen(false);
  };

  return (
    <div className="flex w-full items-center gap-1">
      <Popover
        open={open}
        onOpenChange={(next) => {
          setOpen(next);
          if (!next) setSearch("");
        }}
      >
        <PopoverTrigger asChild>
          <button
            type="button"
            className={cn(
              "flex h-7 w-full min-w-0 flex-1 items-center justify-between rounded-md border border-input bg-background px-2 text-left text-xs ring-offset-background hover:bg-accent/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
              className,
            )}
          >
            <span className="truncate font-mono">{value || "Typ wählen…"}</span>
            <ChevronsUpDownIcon className="ml-1 size-3 shrink-0 opacity-50" />
          </button>
        </PopoverTrigger>
        <PopoverContent className="w-56 p-0" align="start">
          <Command>
            <CommandInput
              autoFocus
              value={search}
              onValueChange={setSearch}
              placeholder="Typ suchen oder eingeben…"
              className="h-8 text-xs"
            />
            <CommandList className="max-h-60">
              <CommandEmpty>Kein Typ gefunden.</CommandEmpty>
              {offerCustom && (
                <CommandGroup heading="Eigener Typ">
                  <CommandItem value={custom} onSelect={() => select(custom)} className="text-xs">
                    <span className="font-mono">„{custom}“ verwenden</span>
                  </CommandItem>
                </CommandGroup>
              )}
              {groups.map((group) => (
                <CommandGroup key={group.label} heading={group.label}>
                  {group.types.map((t) => (
                    <CommandItem key={t} value={t} onSelect={() => select(t)} className="text-xs">
                      <span className="font-mono">{t}</span>
                      {value.toLowerCase() === t.toLowerCase() && (
                        <CheckIcon className="ml-auto size-3.5" />
                      )}
                    </CommandItem>
                  ))}
                </CommandGroup>
              ))}
            </CommandList>
          </Command>
          <AnimatePresence initial={false}>
            {isCustom && (
              <motion.div
                key="presence"
                {...presence("rise")}
                className="border-t px-2 py-1.5 text-[10px] text-muted-foreground"
              >
                Aktuell: <span className="font-mono">{value}</span>
              </motion.div>
            )}
          </AnimatePresence>
        </PopoverContent>
      </Popover>
      {sized && (
        <Input
          aria-label="Länge"
          title="Länge"
          value={lengthDraft ?? sized.length}
          onChange={(event) => {
            const next = event.target.value.trim();
            setLengthDraft(next);
            if (isValidLength(next)) onChange(`${sized.base}(${next})`);
          }}
          onBlur={() => setLengthDraft(null)}
          className={cn("h-7 w-14 shrink-0 px-1.5 text-right font-mono text-xs", className)}
        />
      )}
    </div>
  );
}

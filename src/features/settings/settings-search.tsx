import { Search, X } from "lucide-react";
import type { KeyboardEvent } from "react";
import { HotkeyKbd } from "@/components/hotkey-kbd";
import { Input } from "@/components/ui/input";

interface SettingsSearchProps {
  value: string;
  onChange: (val: string) => void;
  onKeyDown: (event: KeyboardEvent<HTMLInputElement>) => void;
  listId: string;
  expanded: boolean;
  activeOptionId?: string;
}

export function SettingsSearch({
  value,
  onChange,
  onKeyDown,
  listId,
  expanded,
  activeOptionId,
}: SettingsSearchProps) {
  return (
    <div className="relative w-full">
      <Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
      <Input
        type="search"
        role="combobox"
        aria-label="Einstellungen durchsuchen"
        aria-autocomplete="list"
        aria-expanded={expanded}
        aria-controls={listId}
        aria-activedescendant={activeOptionId}
        placeholder="Suchen …"
        autoComplete="off"
        spellCheck={false}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={onKeyDown}
        className="w-full pl-9 pr-16 [&::-webkit-search-cancel-button]:appearance-none"
      />
      {value ? (
        <button
          type="button"
          onClick={() => onChange("")}
          aria-label="Einstellungssuche leeren"
          className="absolute right-1.5 top-1/2 flex size-6 -translate-y-1/2 cursor-pointer items-center justify-center rounded-md text-muted-foreground outline-none hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50"
        >
          <X className="size-3.5" />
        </button>
      ) : (
        <div className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2">
          <HotkeyKbd command="settings.search" />
        </div>
      )}
    </div>
  );
}

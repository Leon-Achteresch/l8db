import { useMemo } from "react";
import { commandById, formatHotkeyDisplay, functionKeys } from "@/lib/hotkeys";
import { cn } from "@/lib/utils";

interface Props {
  overrides: Record<string, string>;
  onSelect?: (command: string) => void;
}

export function FunctionKeyBar({ overrides, onSelect }: Props) {
  const keys = useMemo(() => functionKeys(overrides), [overrides]);
  return (
    <div className="grid grid-cols-6 gap-1.5 @min-[38rem]:grid-cols-12">
      {keys.map(({ key, modifier, command, label, changed }) => (
        <button
          key={key}
          type="button"
          disabled={!command || !onSelect}
          title={command ? commandById(command)?.label : undefined}
          onClick={() => command && onSelect?.(command)}
          className={cn(
            "flex h-14 min-w-0 flex-col items-center justify-center gap-0.5 rounded-lg px-1 outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring/50",
            changed ? "bg-primary/12 text-foreground" : "bg-muted/40",
            onSelect && command && "cursor-pointer hover:bg-muted active:bg-muted/70",
            onSelect && command && changed && "hover:bg-primary/20",
          )}
        >
          <span
            className={cn(
              "font-mono text-xs",
              changed ? "font-semibold" : command ? "" : "text-muted-foreground/60",
            )}
          >
            {formatHotkeyDisplay(modifier ? `${modifier}+${key}` : key)}
          </span>
          <span className="h-3.5 max-w-full truncate text-[10px] text-muted-foreground">
            {label}
          </span>
        </button>
      ))}
    </div>
  );
}

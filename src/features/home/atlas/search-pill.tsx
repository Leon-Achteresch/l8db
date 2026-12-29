import { Search } from "lucide-react";
import type { ComponentProps } from "react";

export function SearchPill({
  onValueChange,
  onKeyDown,
  value,
  ...props
}: Omit<ComponentProps<"input">, "value" | "onChange" | "type" | "className"> & {
  value: string;
  onValueChange: (value: string) => void;
}) {
  return (
    <label className="flex h-8 w-52 items-center gap-2 rounded-full bg-muted/70 px-3 text-muted-foreground transition-colors focus-within:bg-card focus-within:ring-2 focus-within:ring-inset focus-within:ring-ring/50 hover:bg-muted">
      <Search className="size-3.5 shrink-0" />
      <input
        {...props}
        type="search"
        value={value}
        onChange={(event) => onValueChange(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Escape" && value) {
            event.preventDefault();
            onValueChange("");
          } else onKeyDown?.(event);
        }}
        className="min-w-0 flex-1 bg-transparent text-[13px] text-foreground outline-none placeholder:text-muted-foreground [&::-webkit-search-cancel-button]:grayscale"
      />
    </label>
  );
}

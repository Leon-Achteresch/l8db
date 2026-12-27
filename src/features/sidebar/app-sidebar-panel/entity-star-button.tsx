import { StarIcon } from "lucide-react";
import { cn } from "@/lib/utils";

export function EntityStarButton({ pinned, onToggle }: { pinned: boolean; onToggle: () => void }) {
  const label = pinned ? "Aus Favoriten entfernen" : "Zu Favoriten hinzufügen";
  return (
    <button
      type="button"
      tabIndex={-1}
      aria-label={label}
      aria-pressed={pinned}
      title={label}
      onClick={onToggle}
      className={cn(
        "absolute inset-y-0 right-0 z-10 flex w-8 cursor-pointer items-center justify-center transition-[color,opacity,scale] duration-150 active:scale-85",
        pinned
          ? "text-amber-500"
          : "text-muted-foreground opacity-0 menu-item-hover:opacity-100 hover:text-amber-500 focus-visible:opacity-100",
      )}
    >
      <StarIcon className={cn("size-3.5", pinned && "fill-current")} />
    </button>
  );
}

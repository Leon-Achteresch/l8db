import { ChevronRightIcon } from "lucide-react";
import { cn } from "@/lib/utils";

export function EntityExpandButton({
  name,
  open,
  onToggle,
}: {
  name: string;
  open: boolean;
  onToggle: () => void;
}) {
  return (
    <button
      type="button"
      tabIndex={-1}
      aria-expanded={open}
      aria-label={`Spalten von ${name}`}
      onClick={onToggle}
      className="absolute inset-y-0 left-0 z-10 flex w-6 cursor-pointer items-center justify-center text-muted-foreground hover:text-foreground"
    >
      <ChevronRightIcon
        className={cn("size-3.5 transition-transform duration-150", open && "rotate-90")}
      />
    </button>
  );
}

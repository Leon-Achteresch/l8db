import { Info } from "lucide-react";
import { Tooltip } from "@/components/motion/tooltip";

export function SettingsRowInfo({ title, info }: { title: string; info: string }) {
  return (
    <Tooltip content={info} className="max-w-80 py-2 leading-relaxed whitespace-normal">
      <button
        type="button"
        aria-label={`Mehr zu ${title}`}
        className="flex size-5 cursor-help items-center justify-center rounded-md text-muted-foreground/60 transition-colors outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50"
      >
        <Info className="size-3.5" />
      </button>
    </Tooltip>
  );
}

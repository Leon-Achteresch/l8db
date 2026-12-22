import { AnimatePresence, motion } from "motion/react";
import type { MigrationEntry } from "@/lib/migration/import";
import { presence } from "@/lib/motion-presets";
import { cn } from "@/lib/utils";

interface Props {
  title: string;
  hint?: string;
  production?: boolean;
  entries: MigrationEntry[];
  onMove: (id: string) => void;
}

export function ProductionLane({ title, hint, production = false, entries, onMove }: Props) {
  return (
    <section
      className={cn("rounded-2xl p-4", production ? "bg-destructive/8" : "bg-muted/40")}
      aria-label={title}
    >
      <h3 className="text-sm font-medium">{title}</h3>
      {hint && <p className="mt-0.5 text-xs text-muted-foreground">{hint}</p>}
      <div className="mt-4 flex max-h-[42vh] min-h-24 flex-wrap content-start gap-2 overflow-y-auto">
        <AnimatePresence initial={false}>
          {entries.map((entry) => (
            <motion.button
              key={entry.id}
              {...presence("pop")}
              type="button"
              aria-pressed={production}
              aria-label={`${entry.title} ${entry.user} ist ${production ? "" : "keine "}Produktion`}
              onClick={() => onMove(entry.id)}
              className={cn(
                "flex max-w-full cursor-pointer items-baseline gap-2 rounded-lg px-3 py-1.5 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring",
                production
                  ? "bg-destructive/15 hover:bg-destructive/25"
                  : "bg-background hover:bg-muted",
              )}
            >
              <span className="truncate font-medium">{entry.title}</span>
              <span className="truncate text-xs text-muted-foreground">{entry.user}</span>
            </motion.button>
          ))}
        </AnimatePresence>
      </div>
    </section>
  );
}

import { Link } from "@tanstack/react-router";
import { ArrowLeft, ArrowRight, SquareTerminal, Star, Table2, Workflow, X } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import type { ReactNode } from "react";
import { IconButton } from "@/components/icon-button";
import { Button } from "@/components/ui/button";
import { appear, presence } from "@/lib/motion-presets";
import { cn } from "@/lib/utils";
import { describeAtlasTable } from "./atlas-format";
import {
  type AtlasMetric,
  type AtlasNeighbors,
  type AtlasTable,
  splitAtlasKey,
} from "./atlas-layout";

const CHIP_LIMIT = 4;

interface AtlasLensProps {
  table: AtlasTable | null;
  neighbors: AtlasNeighbors;
  metric: AtlasMetric;
  sizesPending: boolean;
  notice: string | null;
  hidden: number;
  matching: number;
  showRelations: boolean;
  showEr: boolean;
  onWalk: (key: string) => void;
  onOpen: (schema: string, name: string) => void;
  onQuery: (schema: string, name: string) => void;
  onClear: () => void;
}

export function AtlasLens({
  table,
  neighbors,
  metric,
  sizesPending,
  notice,
  hidden,
  matching,
  showRelations,
  showEr,
  onWalk,
  onOpen,
  onQuery,
  onClear,
}: AtlasLensProps) {
  if (!table)
    return (
      <p className="flex h-[4.5rem] flex-wrap content-start items-center gap-x-4 gap-y-1 overflow-hidden text-[11px] text-muted-foreground">
        <span>
          {sizesPending
            ? "Größen werden geladen"
            : metric === "bytes"
              ? "Fläche zeigt den Speicher, logarithmisch skaliert"
              : metric === "rows"
                ? "Fläche zeigt die geschätzten Zeilen, logarithmisch skaliert"
                : metric === "links"
                  ? "Keine Größen lesbar (Statistiken oder Leserechte fehlen), Fläche zeigt die Fremdschlüssel"
                  : "Keine Größen lesbar (Statistiken oder Leserechte fehlen), alle Tabellen sind gleich groß"}
        </span>
        <AnimatePresence initial={false}>
          {notice && (
            <motion.span
              key="presence"
              {...presence("fade")}
              title={notice}
              className="max-w-full truncate text-amber-600 dark:text-amber-400"
            >
              Katalog nur teilweise lesbar: {notice}
            </motion.span>
          )}
        </AnimatePresence>
        <span className="flex items-center gap-1.5">
          <span className="size-1.5 rounded-full bg-primary" /> geöffnet
        </span>
        <span className="flex items-center gap-1.5">
          <Star className="size-2.5 fill-current text-primary" /> Favorit
        </span>
        <AnimatePresence initial={false}>
          {hidden > 0 && (
            <motion.span key="presence" {...presence("fade")}>
              {metric === "bytes" || metric === "rows"
                ? `Zeigt die ${matching - hidden} größten`
                : `Zeigt ${matching - hidden}`}{" "}
              von {matching.toLocaleString("de-DE")} Tabellen, die Suche grenzt ein
            </motion.span>
          )}
        </AnimatePresence>
        <AnimatePresence initial={false}>
          {showRelations && (
            <motion.span key="presence" {...presence("fade")}>
              Fahre über eine Tabelle, um ihre Beziehungen zu sehen
            </motion.span>
          )}
        </AnimatePresence>
      </p>
    );

  const { outgoing, incoming } = neighbors;
  const facts = describeAtlasTable(table);

  const chips = (keys: string[]) => (
    <>
      {keys.slice(0, CHIP_LIMIT).map((key) => {
        const [schema, name] = splitAtlasKey(key);
        const foreign = schema !== table.schema;
        return (
          <button
            key={key}
            type="button"
            onClick={() => (foreign ? onOpen(schema, name) : onWalk(key))}
            title={foreign ? `${schema}.${name} öffnen` : `Zu ${name} springen`}
            className="max-w-48 truncate rounded-md px-1.5 py-0.5 font-mono text-[11px] text-foreground hover:bg-muted focus-visible:outline-2 focus-visible:outline-primary"
          >
            {foreign ? `${schema}.${name}` : name}
          </button>
        );
      })}
      <AnimatePresence initial={false}>
        {keys.length > CHIP_LIMIT && (
          <motion.span
            key="presence"
            {...presence("fade")}
            className="shrink-0 text-[11px] text-muted-foreground"
          >
            +{keys.length - CHIP_LIMIT}
          </motion.span>
        )}
      </AnimatePresence>
    </>
  );

  const relation = (icon: ReactNode, label: string, keys: string[], indent = false) =>
    keys.length > 0 && (
      <span className="contents">
        <span
          className={cn(
            "mr-1 flex shrink-0 items-center gap-1 text-[11px] text-muted-foreground",
            indent && "ml-4",
          )}
        >
          {icon}
          {label}
        </span>
        {chips(keys)}
      </span>
    );

  return (
    <div className="flex h-[4.5rem] items-start justify-between gap-x-6 overflow-hidden">
      <div className="min-w-0 flex-1">
        <p className="flex min-w-0 items-baseline gap-3">
          <span className="max-w-[60%] shrink-0 truncate font-mono text-sm font-semibold">
            {table.name}
          </span>
          <AnimatePresence initial={false}>
            {facts && (
              <motion.span
                key="presence"
                {...presence("fade")}
                className="shrink-0 text-[11px] tabular-nums text-muted-foreground"
              >
                {facts}
              </motion.span>
            )}
          </AnimatePresence>
          <AnimatePresence initial={false}>
            {table.comment && (
              <motion.span
                key="presence"
                {...presence("fade")}
                title={table.comment}
                className="min-w-0 truncate text-xs text-muted-foreground"
              >
                {table.comment}
              </motion.span>
            )}
          </AnimatePresence>
        </p>
        <div className="mt-1.5 flex max-h-[2.875rem] flex-wrap items-center gap-0.5 overflow-hidden">
          {relation(<ArrowRight className="size-3" />, "verweist auf", outgoing)}
          {relation(
            <ArrowLeft className="size-3" />,
            "referenziert von",
            incoming,
            outgoing.length > 0,
          )}
          <AnimatePresence initial={false}>
            {showRelations && outgoing.length + incoming.length === 0 && (
              <motion.span
                key="presence"
                {...appear("fade")}
                className="text-[11px] text-muted-foreground"
              >
                Keine Fremdschlüssel
              </motion.span>
            )}
          </AnimatePresence>
        </div>
      </div>
      <div className="flex shrink-0 items-center gap-1.5">
        <Button size="sm" variant="outline" onClick={() => onOpen(table.schema, table.name)}>
          <Table2 className="size-3.5" />
          Öffnen
        </Button>
        <Button size="sm" variant="ghost" onClick={() => onQuery(table.schema, table.name)}>
          <SquareTerminal className="size-3.5" />
          Abfrage
        </Button>
        {showEr && (
          <Button size="sm" variant="ghost" asChild>
            <Link
              to="/er-diagram"
              search={{ focusSchema: table.schema, focusTable: table.name }}
              aria-label={`${table.name} im ER-Diagramm zeigen`}
            >
              <Workflow className="size-3.5" />
              ER
            </Link>
          </Button>
        )}
        <IconButton variant="ghost" size="icon-sm" aria-label="Auswahl aufheben" onClick={onClear}>
          <X />
        </IconButton>
      </div>
    </div>
  );
}

import { Link } from "@tanstack/react-router";
import { ArrowLeft, ArrowRight, SquareTerminal, Table2, Workflow, X } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import type { ReactNode } from "react";
import { IconButton } from "@/components/icon-button";
import { Button } from "@/components/ui/button";
import { appear, presence } from "@/lib/motion-presets";
import { cn } from "@/lib/utils";
import { describeAtlasTable } from "./atlas-format";
import { type AtlasNeighbors, type AtlasTable, splitAtlasKey } from "./atlas-layout";

const CHIP_LIMIT = 4;

interface AtlasLensProps {
  table: AtlasTable;
  neighbors: AtlasNeighbors;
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
  showRelations,
  showEr,
  onWalk,
  onOpen,
  onQuery,
  onClear,
}: AtlasLensProps) {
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
            className="max-w-48 truncate rounded-full px-2 py-0.5 text-xs text-foreground transition-colors hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring"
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
          <span className="max-w-[60%] shrink-0 truncate text-sm font-semibold">{table.name}</span>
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
        <Button
          size="sm"
          variant="secondary"
          className="rounded-full"
          onClick={() => onOpen(table.schema, table.name)}
        >
          <Table2 className="size-3.5" />
          Öffnen
        </Button>
        <Button
          size="sm"
          variant="ghost"
          className="rounded-full"
          onClick={() => onQuery(table.schema, table.name)}
        >
          <SquareTerminal className="size-3.5" />
          Abfrage
        </Button>
        {showEr && (
          <Button size="sm" variant="ghost" className="rounded-full" asChild>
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
        <IconButton
          variant="ghost"
          size="icon-sm"
          className="rounded-full"
          aria-label="Auswahl aufheben"
          onClick={onClear}
        >
          <X />
        </IconButton>
      </div>
    </div>
  );
}

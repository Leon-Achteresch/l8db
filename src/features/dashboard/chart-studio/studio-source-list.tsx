import { EyeIcon, PlusIcon, SearchIcon, Table2Icon, TargetIcon } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { useMemo, useState } from "react";
import { NewBadge } from "@/components/new-badge";
import { Input } from "@/components/ui/input";
import { WidthHandle } from "@/components/width-handle";
import { SOURCE_LIST_MAX_WIDTH, SOURCE_LIST_MIN_WIDTH } from "@/lib/dashboard-workspace";
import { likelyRelated } from "@/lib/dashboards";
import { useNewFeatureVisibility } from "@/lib/hooks/use-new-feature-visibility";
import { appear, presence } from "@/lib/motion-presets";
import { useTablesQuery, useViewsQuery } from "@/lib/queries";
import { cn } from "@/lib/utils";
import { FieldDragButton } from "../field-drag-button";

const MAX_VISIBLE_SOURCES = 100;

export interface SourceTable {
  schema: string;
  table: string;
  view: boolean;
}

export function StudioSourceList({
  hasBase,
  onCanvas,
  columnNames,
  fkTables,
  onPick,
  width,
  onWidth,
}: {
  hasBase: boolean;
  onCanvas: Set<string>;
  columnNames: string[];
  fkTables: Set<string>;
  onPick: (source: SourceTable) => void;
  width: number;
  onWidth: (width: number) => void;
}) {
  const [search, setSearch] = useState("");
  const feature = useNewFeatureVisibility<HTMLElement>("dashboard.studio.source-width");
  const tables = useTablesQuery();
  const views = useViewsQuery();
  const sources = useMemo<SourceTable[]>(
    () => [
      ...(tables.data ?? []).map((t) => ({ schema: t.schema, table: t.name, view: false })),
      ...(views.data ?? []).map((t) => ({ schema: t.schema, table: t.name, view: true })),
    ],
    [tables.data, views.data],
  );
  const related = useMemo(
    () => new Set([...likelyRelated(columnNames, sources), ...fkTables]),
    [columnNames, sources, fkTables],
  );
  const needle = search.trim().toLowerCase();
  const found = sources.filter((s) => `${s.schema}.${s.table}`.toLowerCase().includes(needle));
  const key = (s: SourceTable) => `${s.schema}.${s.table}`;
  const suggested = hasBase
    ? found.filter((s) => related.has(key(s)) && !onCanvas.has(key(s)))
    : [];
  const rest = found.filter((s) => !suggested.includes(s));
  const hidden = Math.max(0, rest.length - MAX_VISIBLE_SOURCES);
  const loading = tables.isLoading || views.isLoading;

  const row = (source: SourceTable, hint?: boolean) => {
    const placed = onCanvas.has(key(source));
    const Icon = source.view ? EyeIcon : Table2Icon;
    const name = source.schema ? `${source.schema}.${source.table}` : source.table;
    return (
      <li key={`${source.view ? "v" : "t"}:${key(source)}`}>
        <FieldDragButton
          dragId={`source:${source.view ? "v" : "t"}:${key(source)}`}
          drag={{ source }}
          dragDisabled={placed}
          disabled={placed}
          onClick={() => onPick(source)}
          title={
            placed
              ? `${name} · schon im Datenmodell`
              : hasBase
                ? `${name} verbinden`
                : `Mit ${name} starten`
          }
          className={cn(
            "group flex w-full cursor-grab items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs transition-colors hover:bg-background focus-visible:outline-2 focus-visible:outline-ring disabled:cursor-default disabled:opacity-50",
            hint && "bg-primary/5 hover:bg-primary/10",
          )}
        >
          <Icon className="size-3.5 shrink-0 text-muted-foreground" />
          <span className="min-w-0 flex-1 truncate">
            <AnimatePresence initial={false}>
              {source.schema && (
                <motion.span key="presence" {...presence("fade")} className="text-muted-foreground">
                  {source.schema}.
                </motion.span>
              )}
            </AnimatePresence>
            {source.table}
          </span>
          {placed ? (
            <span className="text-[10px] text-muted-foreground">im Modell</span>
          ) : (
            <PlusIcon className="size-3.5 shrink-0 text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100" />
          )}
        </FieldDragButton>
      </li>
    );
  };

  return (
    <aside
      ref={feature.ref}
      aria-label="Datenquellen"
      className="relative flex min-h-0 flex-col gap-3 border-r bg-muted/25 p-3"
    >
      <WidthHandle
        label="Breite der Tabellenliste"
        side="left"
        width={width}
        min={SOURCE_LIST_MIN_WIDTH}
        max={SOURCE_LIST_MAX_WIDTH}
        onChange={onWidth}
        className="hidden lg:flex"
      />
      <div>
        <h2 className="flex items-center gap-1.5 text-xs font-semibold">
          {hasBase ? "Tabelle verbinden" : "Womit startest du?"}
          {feature.isNew && <NewBadge />}
        </h2>
        <p className="mt-0.5 text-[11px] text-muted-foreground">
          {hasBase
            ? "Klicken oder ins Datenmodell ziehen"
            : "Wähle die Tabelle mit deinen Kennzahlen"}
        </p>
      </div>
      <div className="relative">
        <SearchIcon className="pointer-events-none absolute top-2.5 left-2.5 size-3.5 text-muted-foreground" />
        <Input
          aria-label="Tabellen suchen"
          placeholder="Tabelle suchen…"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          className="h-8 bg-background pl-8 text-xs"
        />
      </div>
      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto">
        <AnimatePresence initial={false}>
          {suggested.length > 0 && (
            <motion.section key="presence" {...presence("rise")} aria-label="Passende Tabellen">
              <h3 className="mb-1 flex items-center gap-1 px-2 text-[10px] font-semibold tracking-wide text-primary uppercase">
                <TargetIcon className="size-3" /> Passt zu deinen Daten
              </h3>
              <ul className="space-y-0.5">{suggested.map((s) => row(s, true))}</ul>
            </motion.section>
          )}
        </AnimatePresence>
        <section aria-label="Alle Tabellen">
          <AnimatePresence initial={false}>
            {suggested.length > 0 && (
              <motion.h3
                key="presence"
                {...appear("rise")}
                className="mb-1 px-2 text-[10px] font-semibold tracking-wide text-muted-foreground uppercase"
              >
                Alle
              </motion.h3>
            )}
          </AnimatePresence>
          <ul className="space-y-0.5">
            {loading &&
              [0, 1, 2, 3, 4].map((i) => (
                <li key={i} className="mx-2 my-1.5 h-4 animate-pulse rounded bg-muted" />
              ))}
            {rest.slice(0, MAX_VISIBLE_SOURCES).map((s) => row(s))}
          </ul>
          <AnimatePresence initial={false}>
            {hidden > 0 && (
              <motion.p
                key="presence"
                {...appear("rise")}
                className="px-2 py-2 text-xs text-muted-foreground"
              >
                … und {hidden} weitere. Suche eingrenzen.
              </motion.p>
            )}
          </AnimatePresence>
          <AnimatePresence initial={false}>
            {!loading && found.length === 0 && (
              <motion.p
                key="presence"
                {...appear("rise")}
                className="px-2 py-6 text-center text-xs text-muted-foreground"
              >
                Keine Tabelle gefunden.
              </motion.p>
            )}
          </AnimatePresence>
        </section>
      </div>
    </aside>
  );
}

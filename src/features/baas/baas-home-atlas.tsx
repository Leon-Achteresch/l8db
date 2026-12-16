import { Search } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { useMemo, useState } from "react";
import { Illustration } from "@/components/illustration";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import {
  ATLAS_TILE_LIMIT,
  type AtlasNeighbors,
  type AtlasTable,
} from "@/features/home/atlas/atlas-layout";
import { type AtlasFocus, AtlasMap } from "@/features/home/atlas/atlas-map";
import { ATLAS_GROUND, type AtlasMark } from "@/features/home/atlas/atlas-tile";
import { presence } from "@/lib/motion-presets";

const NO_NEIGHBORS: AtlasNeighbors = { outgoing: [], incoming: [] };
const NO_MARKS = new Map<string, AtlasMark>();

export function BaasHomeAtlas({
  tables,
  pending,
  error,
  onOpen,
}: {
  tables: AtlasTable[] | undefined;
  pending: boolean;
  error: unknown;
  onOpen: (table: AtlasTable) => void;
}) {
  const [query, setQuery] = useState("");
  const [focus, setFocus] = useState<AtlasFocus>({ key: null, live: false });
  const needle = query.trim().toLowerCase();
  const matching = useMemo(
    () => (tables ?? []).filter((table) => table.name.toLowerCase().includes(needle)).length,
    [tables, needle],
  );

  const body = pending ? (
    <div aria-busy="true" className="grid h-full grid-cols-6 grid-rows-4 gap-[3px]">
      {[
        "col-span-3 row-span-3",
        "col-span-2 row-span-2",
        "row-span-2",
        "col-span-2",
        "col-span-1",
      ].map((span) => (
        <Skeleton key={span} className={`rounded-[3px] ${span}`} />
      ))}
    </div>
  ) : error ? (
    <p role="alert" className="grid h-full place-content-center p-6 text-xs text-destructive">
      {String(error)}
    </p>
  ) : !tables?.length ? (
    <div className="grid h-full place-content-center gap-3 p-6 text-center">
      <Illustration name="empty" className="mx-auto w-36" />
      <p className="text-sm text-muted-foreground">Noch keine Tabellen.</p>
    </div>
  ) : matching === 0 ? (
    <div className="grid h-full place-content-center p-6 text-center text-sm text-muted-foreground">
      Keine Tabelle passt zu „{query.trim()}“.
    </div>
  ) : (
    <AtlasMap
      tables={tables}
      neighbors={NO_NEIGHBORS}
      query={query}
      focus={focus}
      marks={NO_MARKS}
      onFocus={setFocus}
      onOpen={onOpen}
    />
  );

  return (
    <section aria-label="Tabellen-Atlas">
      <div className="mb-3 flex flex-wrap items-end justify-between gap-3">
        <h2 className="eyebrow">Tabellen</h2>
        <div className="relative flex items-center">
          <Search className="pointer-events-none absolute left-2.5 size-3.5 text-muted-foreground" />
          <Input
            type="search"
            className="h-8 w-56 rounded-lg pl-8 text-xs"
            aria-label="Tabelle finden"
            placeholder="Tabelle finden…"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape" && query) {
                event.preventDefault();
                setQuery("");
              } else if (event.key === "Enter") {
                const exact = tables?.find((table) => table.name.toLowerCase() === needle);
                const first = tables?.find((table) => table.name.toLowerCase().includes(needle));
                if (exact ?? first) onOpen((exact ?? first) as AtlasTable);
              }
            }}
          />
        </div>
      </div>
      <div
        className="h-[clamp(280px,calc(100vh-460px),560px)] overflow-hidden rounded-xl p-0.5"
        style={{ backgroundColor: ATLAS_GROUND }}
      >
        {body}
      </div>
      <AnimatePresence initial={false}>
        {matching > ATLAS_TILE_LIMIT && (
          <motion.p
            key="presence"
            {...presence("rise")}
            className="mt-2 text-xs text-muted-foreground"
          >
            {matching - ATLAS_TILE_LIMIT} weitere über die Suche
          </motion.p>
        )}
      </AnimatePresence>
    </section>
  );
}

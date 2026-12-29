import { useMemo, useRef, useState } from "react";
import { Illustration } from "@/components/illustration";
import { Skeleton } from "@/components/ui/skeleton";
import type { AtlasNeighbors, AtlasTable } from "@/features/home/atlas/atlas-layout";
import { type AtlasFocus, AtlasMap } from "@/features/home/atlas/atlas-map";
import type { AtlasMark } from "@/features/home/atlas/atlas-tile";
import { SearchPill } from "@/features/home/atlas/search-pill";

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
  const searchRef = useRef<HTMLInputElement>(null);
  const first = useMemo(
    () => tables?.find((table) => table.name.toLowerCase().includes(needle)),
    [tables, needle],
  );

  const body = pending ? (
    <div aria-busy="true" className="grid h-full grid-cols-6 grid-rows-4 gap-1">
      {[
        "col-span-3 row-span-3",
        "col-span-2 row-span-2",
        "row-span-2",
        "col-span-2",
        "col-span-1",
      ].map((span) => (
        <Skeleton key={span} className={`rounded-xl ${span}`} />
      ))}
    </div>
  ) : error ? (
    <p
      role="alert"
      className="grid h-full place-content-center rounded-2xl bg-muted/50 p-6 text-xs text-destructive"
    >
      {String(error)}
    </p>
  ) : !tables?.length ? (
    <div className="grid h-full place-content-center gap-3 rounded-2xl bg-muted/50 p-6 text-center">
      <Illustration name="empty" className="mx-auto w-36" />
      <p className="text-sm text-muted-foreground">Noch keine Tabellen.</p>
    </div>
  ) : !first ? (
    <div className="grid h-full place-content-center rounded-2xl bg-muted/50 p-6 text-center text-[13px] text-muted-foreground">
      Kein Treffer für „{query.trim()}“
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
      onMore={() => searchRef.current?.focus()}
    />
  );

  return (
    <section aria-label="Tabellen-Atlas">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-[13px] font-medium">Tabellen</h2>
        <SearchPill
          ref={searchRef}
          aria-label="Tabelle finden"
          placeholder="Tabelle finden"
          value={query}
          onValueChange={setQuery}
          onKeyDown={(event) => {
            if (event.key !== "Enter") return;
            const hit = tables?.find((table) => table.name.toLowerCase() === needle) ?? first;
            if (hit) onOpen(hit);
          }}
        />
      </div>
      <div className="h-[clamp(280px,calc(100vh-460px),560px)]">{body}</div>
    </section>
  );
}

import { Link, useNavigate } from "@tanstack/react-router";
import { Plus } from "lucide-react";
import { useMemo, useRef, useState } from "react";
import { Illustration } from "@/components/illustration";
import { NewBadge } from "@/components/new-badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { queryErrorMessage } from "@/lib/connection-url";
import type { SavedConnection } from "@/lib/connections";
import { useActiveCapabilities, useActiveDatabase, useActiveSchema } from "@/lib/db-selection";
import { useNewFeatureVisibility } from "@/lib/hooks/use-new-feature-visibility";
import { useSchemaMapQuery, useTablesQuery } from "@/lib/queries";
import { useSettingsStore } from "@/lib/settings";
import { previewQuery } from "@/lib/sql-filter/quote";
import { useTableTabs } from "@/lib/table-tabs";
import { InventoryLine } from "../inventory-line";
import {
  type AtlasNeighbors,
  atlasKey,
  atlasMetric,
  atlasNeighbors,
  joinAtlas,
} from "./atlas-layout";
import { AtlasLens } from "./atlas-lens";
import { type AtlasFocus, AtlasMap } from "./atlas-map";
import { ContinueRail } from "./continue-rail";
import { SchemaPills } from "./schema-pills";
import { SearchPill } from "./search-pill";
import { useAtlasTrail } from "./use-atlas-trail";

const NO_NEIGHBORS: AtlasNeighbors = { outgoing: [], incoming: [] };

export function HomeAtlas({ connection }: { connection: SavedConnection }) {
  const database = useActiveDatabase();
  const schema = useActiveSchema();
  const caps = useActiveCapabilities();
  const easyMode = useSettingsStore((state) => state.easyMode);
  const tables = useTablesQuery();
  const map = useSchemaMapQuery();
  const navigate = useNavigate();
  const feature = useNewFeatureVisibility<HTMLElement>("home.atlas");
  const searchRef = useRef<HTMLInputElement>(null);
  const mapRef = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState("");
  const [focus, setFocus] = useState<AtlasFocus>({ key: null, live: false });
  const { entries, marks } = useAtlasTrail(connection.id, database);

  const atlasTables = useMemo(
    () => joinAtlas(tables.data ?? [], map.data),
    [tables.data, map.data],
  );
  const links = map.data?.links;
  const neighbors = useMemo(
    () => (focus.key && links?.length ? atlasNeighbors(links, focus.key) : NO_NEIGHBORS),
    [links, focus.key],
  );
  const needle = query.trim().toLowerCase();
  const found = useMemo(
    () => !needle || atlasTables.some((table) => table.name.toLowerCase().includes(needle)),
    [atlasTables, needle],
  );
  const metric = useMemo(() => atlasMetric(atlasTables), [atlasTables]);
  const focused = useMemo(
    () =>
      focus.key
        ? (atlasTables.find((table) => atlasKey(table.schema, table.name) === focus.key) ?? null)
        : null,
    [atlasTables, focus.key],
  );
  const showRelations = Boolean(links?.length);
  const notice = map.isError ? String(map.error) : map.data?.warning;
  const hint = notice
    ? `Katalog nur teilweise lesbar: ${notice}`
    : !map.isPending && atlasTables.length > 0 && metric !== "bytes" && metric !== "rows"
      ? "Keine Größen lesbar (Statistiken oder Leserechte fehlen)"
      : null;

  const open = (tableSchema: string, name: string, view = false) => {
    useTableTabs
      .getState()
      .openTab({ schema: tableSchema, table: name, entityType: view ? "view" : "table" });
    void navigate({ to: "/tables/$schema/$table", params: { schema: tableSchema, table: name } });
  };
  const openQuery = (tableSchema: string, name: string) => {
    const id = useTableTabs
      .getState()
      .openQueryTabWithSql(previewQuery(tableSchema, name, connection.kind, caps.query_language));
    void navigate({ to: "/query/$id", params: { id } });
  };

  const body =
    tables.isPending || (tables.isError && !queryErrorMessage(tables.error)) ? (
      <div aria-busy="true" className="grid h-full grid-cols-6 grid-rows-4 gap-1">
        {[
          "col-span-3 row-span-3",
          "col-span-2 row-span-2",
          "row-span-2",
          "row-span-2 col-span-2",
          "row-span-1",
          "col-span-2",
          "col-span-1",
        ].map((span) => (
          <Skeleton key={span} className={`rounded-xl ${span}`} />
        ))}
      </div>
    ) : tables.isError ? (
      <div className="grid h-full place-content-center gap-3 rounded-2xl bg-muted/50 p-6 text-center">
        <p role="alert" className="max-w-md text-xs leading-relaxed text-destructive">
          {queryErrorMessage(tables.error)}
        </p>
        <Button
          size="sm"
          variant="outline"
          className="mx-auto rounded-full"
          onClick={() => void tables.refetch()}
        >
          Erneut versuchen
        </Button>
      </div>
    ) : !atlasTables.length ? (
      <div className="grid h-full place-content-center gap-3 rounded-2xl bg-muted/50 p-6 text-center">
        <Illustration name="empty" className="mx-auto w-36" />
        <p className="text-sm text-muted-foreground">Noch keine {caps.terms.tables}.</p>
        {caps.ddl && (
          <Button size="sm" className="mx-auto rounded-full" asChild>
            <Link to="/create-table">
              <Plus className="size-3" />
              {caps.terms.table} erstellen
            </Link>
          </Button>
        )}
      </div>
    ) : !found ? (
      <div className="grid h-full place-content-center rounded-2xl bg-muted/50 p-6 text-center text-[13px] text-muted-foreground">
        Kein Treffer für „{query.trim()}“
      </div>
    ) : (
      <AtlasMap
        tables={atlasTables}
        neighbors={neighbors}
        query={query}
        focus={focus}
        marks={marks}
        onFocus={setFocus}
        onOpen={(tile) => open(tile.schema, tile.name)}
        onMore={() => searchRef.current?.focus()}
      />
    );

  return (
    <section ref={feature.ref} aria-label="Datenbank-Atlas">
      <div className="grid gap-5 @4xl/home:grid-cols-[minmax(0,1fr)_19rem]">
        <div className="min-w-0">
          <div data-startup="" className="mb-3 flex flex-wrap items-center justify-between gap-3">
            <SchemaPills connectionId={connection.id} schema={schema} />
            <div className="ml-auto flex items-center gap-2">
              {feature.isNew && <NewBadge />}
              <SearchPill
                ref={searchRef}
                aria-label={`Tabellen in ${schema} finden`}
                placeholder={`${caps.terms.table} finden`}
                value={query}
                onValueChange={setQuery}
                onKeyDown={(event) => {
                  if (event.key === "ArrowDown") {
                    event.preventDefault();
                    mapRef.current
                      ?.querySelector<HTMLButtonElement>('[data-atlas-index="0"]')
                      ?.focus();
                  } else if (event.key === "Enter") {
                    const exact = atlasTables.find(
                      (table) => table.name.toLowerCase() === query.trim().toLowerCase(),
                    );
                    if (exact) open(exact.schema, exact.name);
                    else
                      mapRef.current
                        ?.querySelector<HTMLButtonElement>('[data-atlas-index="0"]')
                        ?.click();
                  }
                }}
              />
            </div>
          </div>
          <div ref={mapRef} data-startup="" className="h-[clamp(360px,calc(100vh-292px),760px)]">
            {body}
          </div>
        </div>
        <div className="min-w-0 @4xl/home:relative">
          <ContinueRail
            connectionId={connection.id}
            database={database}
            schema={schema}
            entries={entries}
            onSpotlight={(key) =>
              setFocus((current) => (key ? { key, live: true } : { ...current, live: false }))
            }
            onOpen={open}
          />
        </div>
      </div>
      <div className="mt-4 min-h-[4.5rem]">
        {focused ? (
          <AtlasLens
            table={focused}
            neighbors={neighbors}
            showRelations={showRelations && caps.foreign_keys}
            showEr={caps.foreign_keys && !easyMode}
            onWalk={(key) => setFocus({ key, live: false })}
            onOpen={open}
            onQuery={openQuery}
            onClear={() => setFocus({ key: null, live: false })}
          />
        ) : (
          <>
            <InventoryLine database={database} schema={schema} />
            {hint && (
              <p
                title={hint}
                className="mt-1.5 truncate text-xs text-amber-700 dark:text-amber-400"
              >
                {hint}
              </p>
            )}
          </>
        )}
      </div>
    </section>
  );
}

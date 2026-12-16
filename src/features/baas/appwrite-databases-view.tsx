import { useQuery } from "@tanstack/react-query";
import { ChevronLeft, ChevronRight, Database, RefreshCw, Table2 } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { appwriteHasMore, appwriteTotal } from "@/lib/appwrite-paging";
import { appwriteDatabases, appwriteTables } from "@/lib/db";
import { appear, presence } from "@/lib/motion-presets";
import { AppwriteColumnsView } from "./appwrite-columns-view";
import { AppwriteRowsView } from "./appwrite-rows-view";

export function AppwriteDatabasesView({ id }: { id: string }) {
  const [databaseId, setDatabaseId] = useState<string | null>(null);
  const [databaseOffset, setDatabaseOffset] = useState(0);
  const [tableOffset, setTableOffset] = useState(0);
  const [tableId, setTableId] = useState<string | null>(null);
  const databases = useQuery({
    queryKey: ["appwrite", id, "databases", databaseOffset],
    queryFn: () => appwriteDatabases(id, databaseOffset),
  });
  const selected =
    databases.data?.items.find((item) => item.id === databaseId) ?? databases.data?.items[0];
  const tables = useQuery({
    queryKey: ["appwrite", id, "tables", selected?.id, tableOffset],
    queryFn: () => {
      if (!selected) throw new Error("Keine Datenbank gewählt.");
      return appwriteTables(id, selected.id, tableOffset);
    },
    enabled: Boolean(selected),
  });
  const selectedTable =
    tables.data?.items.find((item) => item.id === tableId) ?? tables.data?.items[0];

  return (
    <section className="min-w-0 rounded-2xl border bg-card p-5">
      <div className="flex items-center gap-2">
        <Database className="size-4 text-muted-foreground" />
        <h3 className="text-sm font-semibold">TablesDB</h3>
        <AnimatePresence initial={false}>
          {databases.data && (
            <motion.span
              key="presence"
              {...presence("fade")}
              className="ml-auto text-xs text-muted-foreground"
            >
              {appwriteTotal(databases.data)} Datenbanken
            </motion.span>
          )}
        </AnimatePresence>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label="TablesDB aktualisieren"
          onClick={() => void databases.refetch()}
          disabled={databases.isFetching}
        >
          <RefreshCw className={`size-3.5 ${databases.isFetching ? "animate-spin" : ""}`} />
        </Button>
      </div>
      {databases.isPending ? (
        <p className="mt-5 text-xs text-muted-foreground">Datenbanken werden geladen…</p>
      ) : databases.isError ? (
        <p role="alert" className="mt-5 text-xs text-destructive">
          {String(databases.error)}
        </p>
      ) : databases.data.items.length === 0 ? (
        <p className="mt-5 text-xs text-muted-foreground">Keine Datenbanken vorhanden.</p>
      ) : (
        <>
          <div className="mt-4 flex flex-wrap gap-2">
            {databases.data.items.map((item) => (
              <button
                key={item.id}
                type="button"
                aria-pressed={selected?.id === item.id}
                onClick={() => {
                  setDatabaseId(item.id);
                  setTableOffset(0);
                  setTableId(null);
                }}
                className={`rounded-lg border px-2.5 py-1.5 text-xs ${selected?.id === item.id ? "border-primary/50 bg-primary/10" : "bg-background hover:bg-muted"}`}
              >
                {item.name}
              </button>
            ))}
          </div>
          {databaseOffset > 0 || appwriteHasMore(databaseOffset, databases.data) ? (
            <div className="mt-3 flex items-center justify-end gap-2">
              <Button
                variant="outline"
                size="icon-sm"
                aria-label="Vorherige Datenbanken"
                disabled={databaseOffset === 0}
                onClick={() => {
                  setDatabaseOffset((value) => Math.max(0, value - 100));
                  setDatabaseId(null);
                  setTableOffset(0);
                  setTableId(null);
                }}
              >
                <ChevronLeft className="size-3.5" />
              </Button>
              <Button
                variant="outline"
                size="icon-sm"
                aria-label="Weitere Datenbanken"
                disabled={!appwriteHasMore(databaseOffset, databases.data)}
                onClick={() => {
                  setDatabaseOffset((value) => value + 100);
                  setDatabaseId(null);
                  setTableOffset(0);
                  setTableId(null);
                }}
              >
                <ChevronRight className="size-3.5" />
              </Button>
            </div>
          ) : null}
          <div className="mt-5 border-t pt-4">
            <div className="flex items-center gap-2 text-xs font-medium">
              <Table2 className="size-3.5 text-muted-foreground" /> Tabellen in {selected?.name}
              <AnimatePresence initial={false}>
                {tables.data && (
                  <motion.span
                    key="presence"
                    {...presence("fade")}
                    className="ml-auto text-muted-foreground"
                  >
                    {appwriteTotal(tables.data)}
                  </motion.span>
                )}
              </AnimatePresence>
            </div>
            {tables.isPending ? (
              <p className="mt-4 text-xs text-muted-foreground">Tabellen werden geladen…</p>
            ) : tables.isError ? (
              <p role="alert" className="mt-4 text-xs text-destructive">
                {String(tables.error)}
              </p>
            ) : tables.data.items.length === 0 ? (
              <p className="mt-4 text-xs text-muted-foreground">Keine Tabellen vorhanden.</p>
            ) : (
              <div className="mt-3 divide-y">
                {tables.data.items.map((table) => (
                  <button
                    key={table.id}
                    type="button"
                    aria-pressed={selectedTable?.id === table.id}
                    onClick={() => setTableId(table.id)}
                    className={`block w-full py-2 text-left text-xs ${selectedTable?.id === table.id ? "text-primary" : "hover:text-primary"}`}
                  >
                    <p className="truncate font-medium">{table.name}</p>
                    <p className="mt-1 truncate font-mono text-[11px] text-muted-foreground">
                      {table.id}
                    </p>
                  </button>
                ))}
              </div>
            )}
            <AnimatePresence initial={false}>
              {tables.data && (tableOffset > 0 || appwriteHasMore(tableOffset, tables.data)) && (
                <motion.div
                  key="presence"
                  {...appear("rise")}
                  className="mt-3 flex items-center justify-end gap-2"
                >
                  <Button
                    variant="outline"
                    size="icon-sm"
                    aria-label="Vorherige Tabellen"
                    disabled={tableOffset === 0}
                    onClick={() => {
                      setTableOffset((value) => Math.max(0, value - 100));
                      setTableId(null);
                    }}
                  >
                    <ChevronLeft className="size-3.5" />
                  </Button>
                  <Button
                    variant="outline"
                    size="icon-sm"
                    aria-label="Weitere Tabellen"
                    disabled={!appwriteHasMore(tableOffset, tables.data)}
                    onClick={() => {
                      setTableOffset((value) => value + 100);
                      setTableId(null);
                    }}
                  >
                    <ChevronRight className="size-3.5" />
                  </Button>
                </motion.div>
              )}
            </AnimatePresence>
            {selected && selectedTable && (
              <div key={`${selected.id}:${selectedTable.id}`}>
                <AppwriteColumnsView id={id} databaseId={selected.id} tableId={selectedTable.id} />
                <AppwriteRowsView id={id} databaseId={selected.id} tableId={selectedTable.id} />
              </div>
            )}
          </div>
        </>
      )}
    </section>
  );
}

import { AnimatePresence, motion } from "motion/react";
import { useDeferredValue, useMemo, useState } from "react";
import { Input } from "@/components/ui/input";
import type { QueryResult } from "@/lib/db";
import { rowsContainingText } from "@/lib/grid-search";
import { presence } from "@/lib/motion-presets";
import { useQueryWorkspace } from "@/lib/query-workspace";
import { QueryJsonRows } from "../query-json-rows";

export function QueryResultJson({
  result,
  search,
  onSearchChange,
}: {
  result: QueryResult;
  search: string;
  onSearchChange: (search: string) => void;
}) {
  const fontSize = useQueryWorkspace((state) => state.resultFontSize);
  const [searchOpen, setSearchOpen] = useState(search !== "");
  const term = useDeferredValue(search).trim().toLowerCase();
  const rows = useMemo(
    () => (term ? rowsContainingText(result.rows, result.columns, term) : result.rows),
    [result, term],
  );
  return (
    <div
      className="flex min-h-0 flex-1 flex-col"
      onKeyDownCapture={(e) => {
        if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "f") {
          e.preventDefault();
          e.stopPropagation();
          setSearchOpen(true);
        }
      }}
    >
      <AnimatePresence initial={false}>
        {searchOpen && (
          <motion.div
            key="presence"
            {...presence("rise")}
            className="flex shrink-0 items-center gap-2 border-b px-3 py-1.5"
          >
            <Input
              autoFocus
              className="h-7 w-48 text-xs"
              aria-label="Ergebnisse durchsuchen"
              placeholder="Ergebnisse durchsuchen…"
              value={search}
              onChange={(e) => onSearchChange(e.target.value)}
              onFocus={(e) => e.currentTarget.select()}
              onKeyDown={(e) => {
                if (e.key !== "Escape") return;
                onSearchChange("");
                setSearchOpen(false);
              }}
            />
            <AnimatePresence initial={false}>
              {term && (
                <motion.span
                  key="presence"
                  {...presence("fade")}
                  className="text-[10px] tabular-nums text-muted-foreground"
                >
                  {rows.length} / {result.rows.length} Zeilen
                </motion.span>
              )}
            </AnimatePresence>
          </motion.div>
        )}
      </AnimatePresence>
      <QueryJsonRows rows={rows} columnCount={result.columns.length} fontSize={fontSize} />
    </div>
  );
}

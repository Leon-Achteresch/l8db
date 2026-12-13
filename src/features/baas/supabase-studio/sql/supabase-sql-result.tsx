import { AnimatePresence, motion } from "motion/react";
import { useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { QueryCellInspector } from "@/features/query/query-cell-inspector";
import { QueryResultTable } from "@/features/query/query-result-table";
import { copyWithToast } from "@/lib/clipboard";
import type { QueryResult } from "@/lib/db";
import type { SupabaseSqlResult as SqlResult } from "@/lib/db/supabase-studio-sql";
import { serializeRows } from "@/lib/export";
import { appear, presence } from "@/lib/motion-presets";

export function SupabaseSqlResult({
  result,
  error,
  running,
}: {
  result: SqlResult | null;
  error: string | null;
  running: boolean;
}) {
  const [cell, setCell] = useState<{ column: string; value: unknown; row: number } | null>(null);
  const table = useMemo<QueryResult | null>(
    () =>
      result && {
        columns: result.columns,
        rows: result.rows,
        rows_affected: null,
        execution_time_ms: result.duration_ms,
        truncated: result.truncated,
        notice: result.columns.length
          ? undefined
          : "Anweisung ausgeführt. Es wurden keine Zeilen zurückgegeben.",
      },
    [result],
  );

  return (
    <div className="flex min-h-0 flex-col overflow-hidden rounded-md">
      <AnimatePresence initial={false}>
        {result && !error && (
          <motion.div
            key="presence"
            {...presence("rise")}
            className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b px-3 py-1.5 text-xs text-muted-foreground"
          >
            <span className="font-medium text-foreground tabular-nums">
              {result.row_count} {result.row_count === 1 ? "Zeile" : "Zeilen"}
            </span>
            <span className="tabular-nums">{result.duration_ms} ms</span>
            <AnimatePresence initial={false}>
              {result.read_only && (
                <motion.span key="presence" {...appear("fade")}>
                  Nur-Lesen
                </motion.span>
              )}
            </AnimatePresence>
            <AnimatePresence initial={false}>
              {result.truncated && (
                <motion.span
                  key="presence"
                  {...appear("fade")}
                  className="text-amber-600 dark:text-amber-400"
                >
                  Angezeigt werden die ersten {result.rows.length} Zeilen.
                </motion.span>
              )}
            </AnimatePresence>
            <AnimatePresence initial={false}>
              {result.statement_count > 1 && (
                <motion.span key="presence" {...appear("fade")}>
                  {result.statement_count} Anweisungen ausgeführt, Ergebnis der letzten Anweisung.
                </motion.span>
              )}
            </AnimatePresence>
            <AnimatePresence initial={false}>
              {result.columns.length > 0 && (
                <motion.div key="presence" {...appear("rise")} className="ml-auto flex gap-1">
                  <Button
                    size="sm"
                    variant="ghost"
                    className="h-7 px-2 text-xs"
                    onClick={() =>
                      void copyWithToast(serializeRows(result.columns, result.rows, "csv"), "CSV")
                    }
                  >
                    CSV kopieren
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    className="h-7 px-2 text-xs"
                    onClick={() =>
                      void copyWithToast(serializeRows(result.columns, result.rows, "json"), "JSON")
                    }
                  >
                    JSON kopieren
                  </Button>
                </motion.div>
              )}
            </AnimatePresence>
          </motion.div>
        )}
      </AnimatePresence>
      <div className="h-[420px] min-h-0">
        <QueryResultTable
          result={table}
          isLoading={running}
          error={error}
          kind="postgres"
          onInspect={(column, value, row) => setCell({ column, value, row })}
        />
      </div>
      <QueryCellInspector cell={cell} onClose={() => setCell(null)} />
    </div>
  );
}

import { CircleCheck } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import type { ReactNode } from "react";
import { appear } from "@/lib/motion-presets";
import { BaasEmptyState } from "../../baas-empty-state";
import { DatabaseTable } from "../database/database-table";

export function LogsListBlock<T>({
  title,
  headers,
  rows,
  hasMore,
  empty,
  children,
}: {
  title?: string;
  headers: string[];
  rows: T[];
  hasMore: boolean;
  empty: string;
  children: (row: T, index: number) => ReactNode;
}) {
  return (
    <section className="space-y-2">
      <AnimatePresence initial={false}>
        {title && (
          <motion.h3 key="presence" {...appear("rise")} className="text-sm font-medium">
            {title}
          </motion.h3>
        )}
      </AnimatePresence>
      {rows.length === 0 ? (
        <BaasEmptyState compact icon={CircleCheck} title={empty} />
      ) : (
        <div className="overflow-x-auto rounded-xl">
          <DatabaseTable headers={headers}>{rows.map(children)}</DatabaseTable>
        </div>
      )}
      <AnimatePresence initial={false}>
        {hasMore && (
          <motion.p key="presence" {...appear("rise")} className="text-xs text-muted-foreground">
            Nur die ersten {rows.length} Einträge.
          </motion.p>
        )}
      </AnimatePresence>
    </section>
  );
}

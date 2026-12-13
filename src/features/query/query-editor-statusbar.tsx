import { AnimatePresence, motion } from "motion/react";
import { useDeferredValue, useMemo, useSyncExternalStore } from "react";
import { EditorAiCheckpoints } from "@/features/query/editor-ai/editor-ai-checkpoints";
import { EditorAiConsentChip } from "@/features/query/editor-ai/editor-ai-consent-chip";
import type { EditorPositionStore } from "@/features/query/query-view/editor-position-store";
import { presence } from "@/lib/motion-presets";
import { useQueryWorkspace } from "@/lib/query-workspace";
import { useSettingsStore } from "@/lib/settings";
import { splitSqlStatements, statementCountLabel } from "@/lib/sql-statements";
import { cn } from "@/lib/utils";

interface QueryEditorStatusbarProps {
  positionStore: EditorPositionStore;
  selectionLength: number;
  sql: string;
  dialect: string | undefined;
  dialectLabel: string;
  editorId?: string;
}

export function QueryEditorStatusbar({
  positionStore,
  selectionLength,
  sql,
  dialect,
  dialectLabel,
  editorId,
}: QueryEditorStatusbarProps) {
  const deferredSql = useDeferredValue(sql);
  const statementCount = useMemo(() => {
    const split = splitSqlStatements(deferredSql, dialect, { slashRuns: dialect === "oracle" });
    return statementCountLabel(split.statements.length, split.commands.length);
  }, [deferredSql, dialect]);
  const position = useSyncExternalStore(positionStore.subscribe, positionStore.get);
  const insertSpaces = useQueryWorkspace((s) => s.insertSpaces);
  const editorTabSize = useSettingsStore((s) => s.editorTabSize);
  const editorWordWrap = useSettingsStore((s) => s.editorWordWrap);
  const setEditorWordWrap = useSettingsStore((s) => s.setEditorWordWrap);

  return (
    <div className="flex h-7 shrink-0 items-center gap-3 overflow-x-auto bg-muted/40 px-3 text-[11px] text-muted-foreground select-none">
      <span className="font-mono whitespace-nowrap tabular-nums">
        Ze {position.line}, Sp {position.column}
      </span>
      <AnimatePresence initial={false}>
        {selectionLength > 0 && (
          <motion.span
            key="presence"
            {...presence("fade")}
            className="whitespace-nowrap text-foreground tabular-nums"
          >
            {selectionLength} ausgewählt
          </motion.span>
        )}
      </AnimatePresence>
      <span className="whitespace-nowrap tabular-nums">{statementCount}</span>
      <div className="ml-auto flex shrink-0 items-center gap-3">
        {editorId && <EditorAiCheckpoints editorId={editorId} />}
        <EditorAiConsentChip />
        <span className="hidden whitespace-nowrap sm:inline">{dialectLabel}</span>
        <span className="whitespace-nowrap tabular-nums">
          {insertSpaces ? "Leerzeichen" : "Tabulatoren"} {editorTabSize}
        </span>
        <button
          type="button"
          aria-pressed={editorWordWrap}
          onClick={() => setEditorWordWrap(!editorWordWrap)}
          title="Zeilenumbruch umschalten"
          className={cn(
            "-mx-1.5 flex cursor-pointer items-center gap-1.5 rounded-full px-1.5 py-0.5 whitespace-nowrap transition-colors hover:bg-muted hover:text-foreground",
            editorWordWrap && "text-foreground",
          )}
        >
          <span
            className={cn(
              "size-1.5 rounded-full",
              editorWordWrap ? "bg-primary" : "bg-muted-foreground/40",
            )}
          />
          Umbruch
        </button>
        <span className="whitespace-nowrap">UTF-8</span>
      </div>
    </div>
  );
}

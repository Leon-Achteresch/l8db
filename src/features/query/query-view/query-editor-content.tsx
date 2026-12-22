import type { ComponentProps, RefObject } from "react";

import { type QueryEditorApi, QueryEditorPane } from "@/features/query/query-editor-pane";
import { QueryEditorStatusbar } from "@/features/query/query-editor-statusbar";

import type { QueryViewCapabilities } from "./types";
import type { EditorCursorState } from "./use-editor-cursor-state";
import type { EditorStateSync } from "./use-editor-state-sync";
import type { QueryExecutionState } from "./use-query-execution-state";
import type { useQueryTabBookmarks } from "./use-query-tab-state";
import type { RunActions } from "./use-run-actions";

interface QueryEditorContentProps {
  tabId: string;
  extensionEditorId: string;
  sql: string;
  caps: QueryViewCapabilities;
  editorApiRef: RefObject<QueryEditorApi | null>;
  actions: RunActions;
  exec: QueryExecutionState;
  cursor: EditorCursorState;
  bookmarks: ReturnType<typeof useQueryTabBookmarks>;
  registry: ComponentProps<typeof QueryEditorPane>["registry"];
  statusVisible: boolean;
  dialect: string | undefined;
  dialectLabel: string;
  editorSync: EditorStateSync;
  onSave: () => void;
  onRunScript: () => void;
  onExplain: () => void;
  onHistory: () => void;
  onSearchTabs: () => void;
}

export function QueryEditorContent({
  tabId,
  extensionEditorId,
  sql,
  caps,
  editorApiRef,
  actions,
  exec,
  cursor,
  bookmarks,
  registry,
  statusVisible,
  dialect,
  dialectLabel,
  editorSync,
  onSave,
  onRunScript,
  onExplain,
  onHistory,
  onSearchTabs,
}: QueryEditorContentProps) {
  return (
    <>
      <div className="min-h-0 flex-1 overflow-hidden">
        <QueryEditorPane
          language={
            caps.query_language === "redis"
              ? "redis"
              : caps.query_language === "json"
                ? "mongodb"
                : "sql"
          }
          ref={editorApiRef}
          value={sql}
          onLazyChange={(read) => editorSync.schedule({ tabId, sql: read })}
          onRun={actions.handleRun}
          onSave={onSave}
          onRunSelection={actions.handleRunSelection}
          onRunStatement={actions.handleRunStatement}
          onCheck={() => void actions.handleCheck()}
          onPreview={() => void actions.handlePreview()}
          onRunScript={onRunScript}
          onExplain={onExplain}
          onHistory={onHistory}
          onLazySelectionChange={(read) => editorSync.schedule({ tabId, selectedSql: read })}
          onCursorChange={(cursorOffset) => editorSync.schedule({ tabId, cursorOffset })}
          onPositionChange={cursor.setCursorPosition}
          highlight={exec.statementRange}
          error={exec.editorError}
          bookmarks={bookmarks.normalizedBookmarks}
          onBookmarksChange={(lines) => bookmarks.setQueryBookmarks(tabId, lines)}
          bookmarkSlots={bookmarks.bookmarkSlots}
          onBookmarkSlotChange={(slot, line) => bookmarks.setQueryBookmarkSlot(tabId, slot, line)}
          onSearchTabs={onSearchTabs}
          stateKey={tabId}
          registry={registry}
          extensionEditor={{ id: extensionEditorId, kind: "query" }}
        />
      </div>

      {statusVisible && (
        <QueryEditorStatusbar
          positionStore={cursor.positionStore}
          selectionLength={cursor.selectedSql.length}
          sql={sql}
          dialect={dialect}
          dialectLabel={dialectLabel}
          editorId={tabId}
        />
      )}
    </>
  );
}

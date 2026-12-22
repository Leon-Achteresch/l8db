import type { Ref } from "react";

import type { ColumnInfo, TableInfo } from "@/lib/db";
import type { ExtensionEditorTarget } from "@/lib/hooks/use-extension-editor";
import type { SqlErrorSource } from "@/lib/monaco";
import type { BookmarkSlots } from "@/lib/table-tabs";

export const REVIEW_SQL_FORMAT_ACTION = "l8db.review-format-sql";

export interface QueryEditorApi {
  insertSnippet: (body: string) => void;
  replaceText: (text: string) => void;
  insertText: (text: string) => void;
  focus: () => void;
  action: (id: string) => void;
  format: () => void;
  toggleComment: () => void;
  revealMatch: (line: number, column?: number, length?: number) => void;
  toggleBookmark: () => void;
  gotoBookmark: (direction: "next" | "previous") => void;
  showAssessment: (sql: string, assessment: unknown) => boolean;
}

export interface EditorPosition {
  line: number;
  column: number;
  offset: number;
}

export interface SchemaRegistry {
  schemas: string[];
  tables: TableInfo[];
  columns: ColumnInfo[];
}

export interface EditorHighlight {
  start: number;
  end: number;
}

export interface QueryEditorPaneProps {
  value: string;
  language?: "sql" | "json" | "mongodb" | "redis";
  onChange?: (value: string) => void;
  onLazyChange?: (read: () => string) => void;
  onRun: () => void;
  onSave?: () => void;
  onRunSelection?: () => void;
  onRunStatement?: () => void;
  onCheck?: () => void;
  onPreview?: () => void;
  onRunScript?: () => void;
  onExplain?: () => void;
  onHistory?: () => void;
  onSelectionChange?: (selectedText: string) => void;
  onLazySelectionChange?: (read: () => string) => void;
  onCursorChange?: (offset: number) => void;
  onPositionChange?: (position: EditorPosition) => void;
  highlight?: EditorHighlight | null;
  error?: SqlErrorSource | null;
  bookmarks?: number[];
  onBookmarksChange?: (lines: number[]) => void;
  bookmarkSlots?: BookmarkSlots;
  onBookmarkSlotChange?: (slot: number, line: number | null) => void;
  onSearchTabs?: () => void;
  stateKey?: string;
  revealLine?: number;
  autoFocus?: boolean;
  registry: SchemaRegistry;
  extensionEditor?: ExtensionEditorTarget;
  ref?: Ref<QueryEditorApi>;
  className?: string;
}

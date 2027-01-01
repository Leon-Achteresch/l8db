import { useTheme } from "next-themes";
import { Suspense, useEffect, useId, useImperativeHandle, useRef, useState } from "react";
import { VimStatusLine } from "@/components/editor/vim-status-line";
import { attachEditorAi, type EditorAiController } from "@/lib/ai/editor";
import { buildEditorOptions } from "@/lib/editor-options";
import { useExtensionEditor } from "@/lib/hooks/use-extension-editor";
import { emitHotkeyAction } from "@/lib/hotkeys";
import { lazy } from "@/lib/lazy";
import {
  addSqlFormatAction,
  attachPlsqlLint,
  enablePackageOutline,
  monaco,
  showSqlError,
} from "@/lib/monaco";
import { modelText } from "@/lib/monaco/model-text";
import { useEditorKeymap } from "@/lib/monaco/use-editor-keymap";
import { useRevealLine } from "@/lib/monaco/use-reveal-line";
import { attachSqlIntellisense } from "@/lib/monaco-intellisense";
import { takeEditorFocus } from "@/lib/pending-editor-focus";
import { takeQuerySnippet } from "@/lib/pending-query-snippets";
import type { BookmarkSlots } from "@/lib/table-tabs";
import { cn } from "@/lib/utils";
import { EditorAiLayer } from "./editor-ai/editor-ai-layer";
import { createEditorApi } from "./query-editor-pane/create-editor-api";
import { createEditorKeydown } from "./query-editor-pane/create-editor-keydown";
import {
  refreshLintMarkers,
  STATIC_EDITOR_OPTIONS,
  themeFor,
} from "./query-editor-pane/editor-utils";
import { lazyRead } from "./query-editor-pane/lazy-read";
import { type QueryEditorPaneProps, REVIEW_SQL_FORMAT_ACTION } from "./query-editor-pane/types";

const SqlFormatReviewDialog = lazy(() =>
  import("./query-editor-pane/sql-format-review-dialog").then((m) => ({
    default: m.SqlFormatReviewDialog,
  })),
);

let appliedMonacoTheme: string | null = null;

import { useEditorBookmarks } from "./query-editor-pane/use-editor-bookmarks";
import { useEditorOptionsSync } from "./query-editor-pane/use-editor-options-sync";
import { useEditorSettings } from "./query-editor-pane/use-editor-settings";
import { useSqlFormatReview } from "./query-editor-pane/use-sql-format-review";
import { useStatementHighlight } from "./query-editor-pane/use-statement-highlight";
import { useViewStatePersistence } from "./query-editor-pane/use-view-state-persistence";
import { useWorkspaceEditorOptions } from "./query-editor-pane/use-workspace-editor-options";

export type { EditorPosition, QueryEditorApi } from "./query-editor-pane/types";

export function QueryEditorPane({
  value,
  language = "sql",
  onChange,
  onRun,
  onSave,
  onRunSelection,
  onRunStatement,
  onCheck,
  onPreview,
  onRunScript,
  onExplain,
  onHistory,
  onSelectionChange,
  onLazyChange,
  onLazySelectionChange,
  onCursorChange,
  onPositionChange,
  highlight,
  error,
  bookmarks,
  onBookmarksChange,
  bookmarkSlots,
  onBookmarkSlotChange,
  onSearchTabs,
  stateKey,
  revealLine,
  autoFocus,
  registry,
  extensionEditor,
  className,
  ref,
}: QueryEditorPaneProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const vimStatusRef = useRef<HTMLDivElement | null>(null);
  const editorRef = useRef<monaco.editor.IStandaloneCodeEditor | null>(null);
  const lastEmittedValueRef = useRef<string | undefined>(value);
  const decorationsRef = useRef<monaco.editor.IEditorDecorationsCollection | null>(null);
  const onSearchTabsRef = useRef(onSearchTabs);
  const onChangeRef = useRef(onChange);
  const onRunRef = useRef(onRun);
  const onSaveRef = useRef(onSave);
  const onRunSelectionRef = useRef(onRunSelection);
  const onRunStatementRef = useRef(onRunStatement);
  const onCheckRef = useRef(onCheck);
  const onPreviewRef = useRef(onPreview);
  const onRunScriptRef = useRef(onRunScript);
  const onExplainRef = useRef(onExplain);
  const onHistoryRef = useRef(onHistory);
  const onSelectionChangeRef = useRef(onSelectionChange);
  const onLazyChangeRef = useRef(onLazyChange);
  const onLazySelectionChangeRef = useRef(onLazySelectionChange);
  const pendingReadsRef = useRef<{ content?: () => string; selection?: () => string }>({});
  const onCursorChangeRef = useRef(onCursorChange);
  const onPositionChangeRef = useRef(onPositionChange);
  const registryRef = useRef(registry);
  const errorRef = useRef(error ?? null);
  const fallbackId = useId();
  const [aiController, setAiController] = useState<EditorAiController | null>(null);
  const { resolvedTheme } = useTheme();

  onChangeRef.current = onChange;
  onRunRef.current = onRun;
  onSaveRef.current = onSave;
  onRunSelectionRef.current = onRunSelection;
  onRunStatementRef.current = onRunStatement;
  onCheckRef.current = onCheck;
  onPreviewRef.current = onPreview;
  onRunScriptRef.current = onRunScript;
  onExplainRef.current = onExplain;
  onHistoryRef.current = onHistory;
  onSelectionChangeRef.current = onSelectionChange;
  onLazyChangeRef.current = onLazyChange;
  onLazySelectionChangeRef.current = onLazySelectionChange;
  onCursorChangeRef.current = onCursorChange;
  onPositionChangeRef.current = onPositionChange;
  onSearchTabsRef.current = onSearchTabs;
  registryRef.current = registry;
  errorRef.current = error ?? null;
  const editorSettings = useEditorSettings();
  const formatReview = useSqlFormatReview(editorRef, stateKey, language);
  const openFormatReview = useRef(formatReview.open);
  openFormatReview.current = formatReview.open;
  const {
    bookmarkDecorationsRef,
    bookmarksRef,
    slotDecorationsRef,
    slotsRef,
    suppressPublishRef,
    readBookmarkLines,
    applyBookmarks,
    publishBookmarks,
    toggleBookmarkAtCursor,
    gotoBookmarkLine,
    readSlotLine,
    applySlots,
    publishSlots,
    setSlotAtCursor,
    gotoSlotLine,
  } = useEditorBookmarks({
    editorRef,
    bookmarks,
    bookmarkSlots,
    onBookmarksChange,
    onBookmarkSlotChange,
  });

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const initialTheme = themeFor(resolvedTheme);
    appliedMonacoTheme = initialTheme;
    const editor = monaco.editor.create(container, {
      value,
      language,
      theme: initialTheme,
      automaticLayout: true,
      ...buildEditorOptions(editorSettings),
      ...STATIC_EDITOR_OPTIONS,
    });

    editorRef.current = editor;
    enablePackageOutline(editor.getModel());
    decorationsRef.current = editor.createDecorationsCollection([]);
    bookmarkDecorationsRef.current = editor.createDecorationsCollection([]);
    slotDecorationsRef.current = Array.from({ length: 9 }, () =>
      editor.createDecorationsCollection([]),
    );
    if (bookmarksRef.current.length > 0) applyBookmarks(bookmarksRef.current);
    if (Object.keys(slotsRef.current).length > 0) applySlots(slotsRef.current);
    const plsqlLint = attachPlsqlLint(editor);

    const selectionSub = editor.onDidChangeCursorSelection((event) => {
      const model = editor.getModel();
      if (!model) return;
      const { selection } = event;
      const readSelection = () => (selection.isEmpty() ? "" : model.getValueInRange(selection));
      const lazySelection = onLazySelectionChangeRef.current;
      if (lazySelection) {
        const read = lazyRead(readSelection);
        pendingReadsRef.current.selection = read;
        lazySelection(read);
      } else {
        onSelectionChangeRef.current?.(readSelection());
      }
      const position = event.selection.getPosition();
      const offset = model.getOffsetAt(position);
      onCursorChangeRef.current?.(offset);
      onPositionChangeRef.current?.({
        line: position.lineNumber,
        column: position.column,
        offset,
      });
    });

    const currentText = () => {
      const model = editor.getModel();
      return model ? modelText(model) : "";
    };
    let lintTimer: ReturnType<typeof setTimeout> | null = null;
    const changeSub = editor.onDidChangeModelContent(() => {
      if (!suppressPublishRef.current) {
        const lazyChange = onLazyChangeRef.current;
        if (lazyChange) {
          const read = lazyRead(currentText, (text) => {
            lastEmittedValueRef.current = text;
          });
          pendingReadsRef.current.content = read;
          lazyChange(read);
        } else {
          const nextValue = currentText();
          lastEmittedValueRef.current = nextValue;
          onChangeRef.current?.(nextValue);
        }
      }
      if (Object.keys(slotsRef.current).length > 0) publishSlots();
      if (bookmarksRef.current.length > 0) publishBookmarks();
      if (lintTimer) clearTimeout(lintTimer);
      lintTimer = setTimeout(() => {
        const current = editorRef.current;
        if (current) refreshLintMarkers(current, registryRef.current);
      }, 500);
    });

    const ai = attachEditorAi(editor, {
      editorId: stateKey ?? fallbackId,
      getError: () => errorRef.current,
    });
    ai.setError(errorRef.current);
    setAiController(ai);
    const aiKeydown = (event: KeyboardEvent) => {
      if (!ai.handleKeydown(event)) return;
      event.preventDefault();
      event.stopImmediatePropagation();
    };
    container.addEventListener("keydown", aiKeydown, true);

    const keydown = createEditorKeydown({
      editor,
      setSlotAtCursor,
      gotoSlotLine,
      toggleBookmarkAtCursor,
      gotoBookmarkLine,
      onRun: () => onRunRef.current(),
      onRunSelection: () => onRunSelectionRef.current?.(),
      onRunStatement: () => onRunStatementRef.current?.(),
      onCheck: () => onCheckRef.current?.(),
      onPreview: () => onPreviewRef.current?.(),
      onRunScript: () => onRunScriptRef.current?.(),
      onExplain: () => onExplainRef.current?.(),
      onHistory: () => onHistoryRef.current?.(),
      onSave: () => onSaveRef.current?.(),
    });
    container.addEventListener("keydown", keydown, true);

    editor.onKeyDown((event) => {
      if (!event.equals(monaco.KeyMod.CtrlCmd | monaco.KeyMod.Shift | monaco.KeyCode.KeyF)) return;
      event.preventDefault();
      event.stopPropagation();
      onSearchTabsRef.current?.();
    });

    const formatAction = addSqlFormatAction(editor);
    const reviewAction = editor.addAction({
      id: REVIEW_SQL_FORMAT_ACTION,
      label: "Formatierung vergleichen",
      run: () => openFormatReview.current(),
    });

    const intellisense = attachSqlIntellisense(editor);

    return () => {
      if (lintTimer) clearTimeout(lintTimer);
      container.removeEventListener("keydown", keydown, true);
      container.removeEventListener("keydown", aiKeydown, true);
      ai.dispose();
      setAiController(null);
      changeSub.dispose();
      selectionSub.dispose();
      plsqlLint.dispose();
      intellisense.dispose();
      formatAction.dispose();
      reviewAction.dispose();
      decorationsRef.current = null;
      bookmarkDecorationsRef.current = null;
      slotDecorationsRef.current = [];
      pendingReadsRef.current.content?.();
      pendingReadsRef.current.selection?.();
      pendingReadsRef.current = {};
      const model = editor.getModel();
      editor.dispose();
      model?.dispose();
      editorRef.current = null;
    };
  }, []);

  const vimEnabled = useEditorKeymap(editorRef, vimStatusRef, {
    save: () => onSaveRef.current?.(),
    close: () => emitHotkeyAction("tab.close"),
  });

  useEffect(() => {
    const editor = editorRef.current;
    if (editor) showSqlError(editor, error ?? null);
    aiController?.setError(error ?? null);
  }, [error, aiController]);

  useWorkspaceEditorOptions(editorRef);

  useImperativeHandle(
    ref,
    () => createEditorApi(editorRef, toggleBookmarkAtCursor, gotoBookmarkLine),
    [],
  );

  useEffect(() => {
    const next = bookmarks ?? [];
    const current = readBookmarkLines();
    if (next.length === current.length && next.every((line, i) => line === current[i])) {
      bookmarksRef.current = current;
      return;
    }
    bookmarksRef.current = next;
    applyBookmarks(next);
  }, [bookmarks]);

  useEffect(() => {
    const next = bookmarkSlots ?? {};
    const current: BookmarkSlots = {};
    for (let slot = 1; slot <= 9; slot += 1) {
      const line = readSlotLine(slot);
      if (line !== null) current[String(slot)] = line;
    }
    const keys = new Set([...Object.keys(next), ...Object.keys(current)]);
    let equal = true;
    for (const key of keys) {
      if ((next[key] ?? null) !== (current[key] ?? null)) {
        equal = false;
        break;
      }
    }
    if (equal) {
      slotsRef.current = current;
      return;
    }
    slotsRef.current = { ...next };
    applySlots(next);
  }, [bookmarkSlots]);

  useStatementHighlight(editorRef, decorationsRef, highlight);

  useEffect(() => {
    const editor = editorRef.current;
    if (!editor) return;
    pendingReadsRef.current.content?.();
    pendingReadsRef.current.selection?.();
    if (value === lastEmittedValueRef.current) return;
    if (editor.getValue() !== value) {
      suppressPublishRef.current = true;
      editor.setValue(value);
      suppressPublishRef.current = false;
      lastEmittedValueRef.current = value;
      applyBookmarks(bookmarksRef.current);
      applySlots(slotsRef.current);
    }
  }, [value]);

  useViewStatePersistence(editorRef, stateKey);
  useRevealLine(editorRef, revealLine, stateKey);
  useExtensionEditor(editorRef, extensionEditor);

  useEffect(() => {
    if (!stateKey || !editorRef.current) return;
    const body = takeQuerySnippet(stateKey);
    if (body !== undefined)
      createEditorApi(editorRef, toggleBookmarkAtCursor, gotoBookmarkLine).insertSnippet(body);
  }, [stateKey, gotoBookmarkLine, toggleBookmarkAtCursor]);

  useEffect(() => {
    if ((stateKey && takeEditorFocus(stateKey)) || autoFocus) editorRef.current?.focus();
  }, [stateKey, autoFocus]);

  useEffect(() => {
    const editor = editorRef.current;
    const model = editor?.getModel();
    if (model && model.getLanguageId() !== language)
      monaco.editor.setModelLanguage(model, language);
    if (editor && model && model.getValueLength() > 0) refreshLintMarkers(editor, registry);
  }, [registry, language]);

  useEffect(() => {
    const nextTheme = themeFor(resolvedTheme);
    if (appliedMonacoTheme === nextTheme) return;
    appliedMonacoTheme = nextTheme;
    monaco.editor.setTheme(nextTheme);
  }, [resolvedTheme]);

  useEditorOptionsSync(editorRef, editorSettings);

  return (
    <div className={cn("relative flex flex-col", className ?? "size-full")}>
      <div ref={containerRef} className="relative min-h-0 flex-1" />
      <EditorAiLayer controller={aiController} />
      {vimEnabled && <VimStatusLine ref={vimStatusRef} />}
      {formatReview.review && (
        <Suspense fallback={null}>
          <SqlFormatReviewDialog
            review={formatReview.review}
            onClose={formatReview.close}
            onApply={formatReview.apply}
            onRestoreFocus={formatReview.focus}
          />
        </Suspense>
      )}
    </div>
  );
}

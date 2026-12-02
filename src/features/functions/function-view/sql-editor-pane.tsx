import { useTheme } from "next-themes";
import { useEffect, useRef, useState } from "react";
import { VimStatusLine } from "@/components/editor/vim-status-line";
import { useViewStatePersistence } from "@/features/query/query-editor-pane/use-view-state-persistence";
import { useActiveConnection } from "@/lib/connections";
import { type ExtensionEditorTarget, useExtensionEditor } from "@/lib/hooks/use-extension-editor";
import { useNewFeatureVisibility } from "@/lib/hooks/use-new-feature-visibility";
import { addSqlFormatAction, attachPlsqlLint, monaco, showSqlError } from "@/lib/monaco";
import { attachGitBlame } from "@/lib/monaco/git-blame";
import { useEditorKeymap } from "@/lib/monaco/use-editor-keymap";
import { attachSqlIntellisense } from "@/lib/monaco-intellisense";
import { type BlameTarget, type FileBlame, loadBlame } from "@/lib/versioning/blame";
import { themeFor } from "./theme-for";

export interface SqlEditorPaneProps {
  value: string;
  readOnly: boolean;
  onChange?: (value: string) => void;
  revealLine?: number;
  error?: string | null;
  stateKey?: string;
  blame?: Omit<BlameTarget, "kind">;
  extensionEditor?: ExtensionEditorTarget;
  autoFocus?: boolean;
}

export function SqlEditorPane({
  value,
  readOnly,
  onChange,
  revealLine,
  error,
  stateKey,
  blame,
  extensionEditor,
  autoFocus,
}: SqlEditorPaneProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const vimStatusRef = useRef<HTMLDivElement | null>(null);
  const editorRef = useRef<monaco.editor.IStandaloneCodeEditor | null>(null);
  const onChangeRef = useRef(onChange);
  const [externalValueVersion, setExternalValueVersion] = useState(0);
  const { resolvedTheme } = useTheme();
  const kind = useActiveConnection()?.kind;
  const blameSchema = blame?.schema;
  const blameName = blame?.name;
  const blameTypes = blame?.types;
  const blamePart = blame?.part;
  const [blameFile, setBlameFile] = useState<FileBlame | null>(null);
  const blameFeature = useNewFeatureVisibility<HTMLDivElement>(
    blameFile ? "functions.editor.git-blame" : undefined,
  );

  onChangeRef.current = onChange;

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const editor = monaco.editor.create(container, {
      value,
      language: "plsql",
      theme: themeFor(resolvedTheme),
      readOnly,
      domReadOnly: readOnly,
      automaticLayout: true,
      minimap: { enabled: false },
      lineNumbers: "on",
      glyphMargin: false,
      folding: true,
      lineDecorationsWidth: 0,
      lineNumbersMinChars: 3,
      scrollBeyondLastLine: false,
      wordWrap: "on",
      fontSize: 13,
      lineHeight: 24,
      fontFamily: "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace",
      padding: { top: 16, bottom: 16 },
      renderLineHighlight: "line",
      overviewRulerLanes: 0,
      hideCursorInOverviewRuler: true,
      overviewRulerBorder: false,
      scrollbar: {
        vertical: "auto",
        horizontal: "auto",
        useShadows: false,
        verticalScrollbarSize: 8,
        horizontalScrollbarSize: 8,
      },
      tabSize: 2,
    });

    editorRef.current = editor;

    const changeSub = editor.onDidChangeModelContent(() => {
      onChangeRef.current?.(editor.getValue());
    });

    const formatAction = addSqlFormatAction(editor);
    const intellisense = attachSqlIntellisense(editor);
    const plsqlLint = attachPlsqlLint(editor);

    return () => {
      changeSub.dispose();
      plsqlLint.dispose();
      formatAction.dispose();
      intellisense.dispose();
      editor.dispose();
      editorRef.current = null;
    };
  }, []);

  const vimEnabled = useEditorKeymap(editorRef, vimStatusRef);

  useEffect(() => {
    const editor = editorRef.current;
    if (!editor) return;
    editor.updateOptions({ readOnly, domReadOnly: readOnly });
    if (!autoFocus) return;
    const frame = requestAnimationFrame(() => editor.focus());
    return () => cancelAnimationFrame(frame);
  }, [readOnly, autoFocus]);

  useEffect(() => {
    const editor = editorRef.current;
    if (editor && editor.getValue() !== value) {
      editor.setValue(value);
      setExternalValueVersion((v) => v + 1);
    }
  }, [value]);

  useViewStatePersistence(editorRef, stateKey);
  useExtensionEditor(editorRef, extensionEditor);

  useEffect(() => {
    setBlameFile(null);
    if (!kind || !blameSchema || !blameName || !blameTypes) return;
    let cancelled = false;
    loadBlame({ kind, schema: blameSchema, name: blameName, types: blameTypes, part: blamePart })
      .then((result) => {
        if (!cancelled) setBlameFile(result);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [kind, blameSchema, blameName, blameTypes, blamePart]);

  useEffect(() => {
    const editor = editorRef.current;
    if (!editor || !blameFile) return;
    const attached = attachGitBlame(editor, blameFile, blameFeature.isNew);
    return () => attached.dispose();
  }, [blameFile, blameFeature.isNew]);

  useEffect(() => {
    monaco.editor.setTheme(themeFor(resolvedTheme));
  }, [resolvedTheme]);

  useEffect(() => {
    const editor = editorRef.current;
    if (editor) showSqlError(editor, error ? { message: error } : null);
  }, [error, externalValueVersion]);

  useEffect(() => {
    const editor = editorRef.current;
    if (!editor || !revealLine) return;
    editor.revealLineInCenter(revealLine);
    editor.setPosition({ lineNumber: revealLine, column: 1 });
    const decorations = editor.createDecorationsCollection();
    const range = new monaco.Range(revealLine, 1, revealLine, 1);
    const timers = [0, 1, 2].flatMap((i) => [
      setTimeout(
        () =>
          decorations.set([{ range, options: { isWholeLine: true, className: "sql-flash-line" } }]),
        i * 400,
      ),
      setTimeout(() => decorations.clear(), i * 400 + 200),
    ]);
    return () => {
      timers.forEach(clearTimeout);
      decorations.clear();
    };
  }, [revealLine, externalValueVersion]);

  return (
    <div ref={blameFeature.ref} className="flex size-full min-h-0 flex-1 flex-col">
      <div ref={containerRef} className="min-h-0 flex-1" />
      {vimEnabled && <VimStatusLine ref={vimStatusRef} />}
    </div>
  );
}

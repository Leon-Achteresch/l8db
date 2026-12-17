import { useTheme } from "next-themes";
import { useEffect, useRef } from "react";
import { monaco, overflowWidgetsDomNode } from "@/lib/monaco";
import { attachSqlIntellisense } from "@/lib/monaco-intellisense";
import { trackPendingEdits } from "./pending-edits";

const MIN_HEIGHT = 72;
const MAX_HEIGHT = 480;
const WRITE_DELAY_MS = 250;

export function NotebookSqlEditor({
  value,
  onChange,
  onRun,
  onRunAll,
}: {
  value: string;
  onChange: (value: string) => void;
  onRun: () => void;
  onRunAll: () => void;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const editorRef = useRef<monaco.editor.IStandaloneCodeEditor | null>(null);
  const onChangeRef = useRef(onChange);
  const onRunRef = useRef(onRun);
  onChangeRef.current = onChange;
  onRunRef.current = onRun;
  const onRunAllRef = useRef(onRunAll);
  onRunAllRef.current = onRunAll;
  const { resolvedTheme } = useTheme();
  const theme = resolvedTheme === "dark" ? "l8db-dark" : "l8db-light";
  const initial = useRef({ value, theme });
  const sent = useRef(value);
  const cancelRef = useRef<() => void>(() => undefined);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const editor = monaco.editor.create(container, {
      value: initial.current.value,
      language: "sql",
      theme: initial.current.theme,
      automaticLayout: true,
      minimap: { enabled: false },
      lineNumbers: "on",
      lineNumbersMinChars: 3,
      folding: false,
      glyphMargin: false,
      lineDecorationsWidth: 4,
      scrollBeyondLastLine: false,
      wordWrap: "on",
      fontSize: 13,
      padding: { top: 8, bottom: 8 },
      renderLineHighlight: "none",
      overviewRulerLanes: 0,
      fixedOverflowWidgets: true,
      overflowWidgetsDomNode,
      scrollbar: {
        alwaysConsumeMouseWheel: false,
        verticalScrollbarSize: 6,
        horizontalScrollbarSize: 6,
        useShadows: false,
      },
    });
    editorRef.current = editor;
    const resize = () => {
      const height = Math.min(MAX_HEIGHT, Math.max(MIN_HEIGHT, editor.getContentHeight()));
      container.style.height = `${height}px`;
      editor.layout();
    };
    resize();
    const size = editor.onDidContentSizeChange(resize);
    let timer: ReturnType<typeof setTimeout> | null = null;
    const flush = () => {
      if (timer === null) return;
      clearTimeout(timer);
      timer = null;
      const next = editor.getValue();
      if (next === sent.current) return;
      sent.current = next;
      onChangeRef.current(next);
    };
    cancelRef.current = () => {
      if (timer !== null) clearTimeout(timer);
      timer = null;
    };
    const untrack = trackPendingEdits(flush);
    const change = editor.onDidChangeModelContent(() => {
      if (timer !== null) clearTimeout(timer);
      timer = setTimeout(flush, WRITE_DELAY_MS);
    });
    const blur = editor.onDidBlurEditorText(flush);
    window.addEventListener("pagehide", flush);
    editor.onKeyDown((event) => {
      const run = event.equals(monaco.KeyMod.CtrlCmd | monaco.KeyCode.Enter)
        ? onRunRef
        : event.equals(monaco.KeyMod.CtrlCmd | monaco.KeyMod.Shift | monaco.KeyCode.Enter)
          ? onRunAllRef
          : null;
      if (!run) return;
      event.preventDefault();
      event.stopPropagation();
      flush();
      run.current();
    });
    const intellisense = attachSqlIntellisense(editor);
    return () => {
      flush();
      window.removeEventListener("pagehide", flush);
      untrack();
      size.dispose();
      change.dispose();
      blur.dispose();
      intellisense.dispose();
      editor.dispose();
      editorRef.current = null;
    };
  }, []);

  useEffect(() => {
    const editor = editorRef.current;
    if (!editor || value === sent.current) return;
    cancelRef.current();
    sent.current = value;
    if (editor.getValue() !== value) editor.setValue(value);
  }, [value]);

  useEffect(() => {
    monaco.editor.setTheme(theme);
  }, [theme]);

  return <div ref={containerRef} className="w-full overflow-hidden bg-muted/30" />;
}

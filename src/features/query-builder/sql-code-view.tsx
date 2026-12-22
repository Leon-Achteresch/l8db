import { useTheme } from "next-themes";
import { useEffect, useRef } from "react";
import { monaco } from "@/lib/monaco";
import { cn } from "@/lib/utils";

const MAX_MARKS = 500;

interface SqlCodeViewProps {
  value: string;
  className?: string;
  language?: "sql" | "plsql";
  line?: number;
  mark?: RegExp;
}

export function SqlCodeView({ value, className, language = "sql", line, mark }: SqlCodeViewProps) {
  const container = useRef<HTMLDivElement>(null);
  const editor = useRef<monaco.editor.IStandaloneCodeEditor | null>(null);
  const { resolvedTheme } = useTheme();
  const theme = resolvedTheme === "dark" ? "l8db-dark" : "l8db-light";

  useEffect(() => {
    if (!container.current) return;
    const model = monaco.editor.createModel("", "sql");
    const instance = monaco.editor.create(container.current, {
      model,
      readOnly: true,
      domReadOnly: true,
      wordWrap: "on",
      automaticLayout: true,
      minimap: { enabled: false },
      scrollBeyondLastLine: false,
      renderLineHighlight: "none",
      folding: false,
      lineNumbersMinChars: 3,
      overviewRulerLanes: 0,
      contextmenu: false,
      fontSize: 13,
      lineHeight: 20,
      fontFamily: "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace",
      padding: { top: 8, bottom: 8 },
      scrollbar: {
        useShadows: false,
        verticalScrollbarSize: 8,
        horizontalScrollbarSize: 8,
      },
    });
    editor.current = instance;
    return () => {
      instance.dispose();
      model.dispose();
      editor.current = null;
    };
  }, []);

  useEffect(() => {
    const model = editor.current?.getModel();
    if (model && model.getValue() !== value) model.setValue(value);
  }, [value]);

  useEffect(() => {
    const model = editor.current?.getModel();
    if (model) monaco.editor.setModelLanguage(model, language);
  }, [language]);

  useEffect(() => {
    const instance = editor.current;
    const model = instance?.getModel();
    if (!instance || !model || !line || line > model.getLineCount()) return;
    instance.revealLineInCenter(line);
    const marks = mark
      ? model.findMatches(mark.source, true, true, !mark.ignoreCase, null, false, MAX_MARKS)
      : [];
    const decorations = instance.createDecorationsCollection([
      {
        range: new monaco.Range(line, 1, line, 1),
        options: { isWholeLine: true, className: "sql-hit-line" },
      },
      ...marks.map((found) => ({
        range: found.range,
        options: { inlineClassName: "sql-hit-mark" },
      })),
    ]);
    return () => decorations.clear();
  }, [value, line, mark]);

  useEffect(() => {
    monaco.editor.setTheme(theme);
  }, [theme]);

  return <div ref={container} className={cn("min-h-0", className)} />;
}

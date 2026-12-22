import { type RefObject, useEffect } from "react";
import { monaco } from "@/lib/monaco";

export function useRevealLine(
  editorRef: RefObject<monaco.editor.IStandaloneCodeEditor | null>,
  line: number | undefined,
  contentVersion: unknown,
) {
  useEffect(() => {
    const editor = editorRef.current;
    if (!editor || !line) return;
    editor.revealLineInCenter(line);
    editor.setPosition({ lineNumber: line, column: 1 });
    const decorations = editor.createDecorationsCollection();
    const range = new monaco.Range(line, 1, line, 1);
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
  }, [editorRef, line, contentVersion]);
}

import { lintPlsql } from "../sql-diagnostics/plsql-lint";
import { sqlFoldingRanges } from "../sql-folding";

self.onmessage = (event: MessageEvent<{ id: number; kind: "lint" | "fold"; text: string }>) => {
  const { id, kind, text } = event.data;
  self.postMessage({ id, result: kind === "lint" ? lintPlsql(text) : sqlFoldingRanges(text) });
};

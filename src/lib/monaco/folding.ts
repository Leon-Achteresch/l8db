import * as monaco from "monaco-editor/editor/editor.api";
import type { SqlFoldRange } from "@/lib/sql-folding";
import { foldSqlModel } from "./sql-analysis-runner";

const KIND = {
  block: undefined,
  comment: monaco.languages.FoldingRangeKind.Comment,
  region: monaco.languages.FoldingRangeKind.Region,
};

function toFoldingRanges(ranges: SqlFoldRange[] | null) {
  return ranges?.map((range) => ({
    start: range.start,
    end: range.end,
    kind: KIND[range.kind],
  }));
}

for (const language of ["sql", "plsql"]) {
  monaco.languages.registerFoldingRangeProvider(language, {
    provideFoldingRanges: (model, _context, token) => {
      const ranges = foldSqlModel(model, token);
      return ranges instanceof Promise ? ranges.then(toFoldingRanges) : toFoldingRanges(ranges);
    },
  });
}

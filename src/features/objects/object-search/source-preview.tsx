import { lazy, Suspense } from "react";
import { Spinner } from "@/components/ui/spinner";
import type { SourceHit } from "@/lib/source-search";

const SqlCodeView = lazy(() =>
  import("@/features/query-builder/sql-code-view").then((module) => ({
    default: module.SqlCodeView,
  })),
);

interface SourcePreviewProps {
  hit: SourceHit | undefined;
  definition: string | undefined;
  line: number;
  pattern: RegExp;
  error: Error | null;
}

export function SourcePreview({ hit, definition, line, pattern, error }: SourcePreviewProps) {
  return (
    <div className="hidden min-h-0 min-w-0 flex-col overflow-hidden rounded-lg bg-muted/40 md:flex">
      <div className="flex h-8 shrink-0 items-center gap-2 px-3 text-xs">
        <span className="truncate font-medium">{hit?.match.name}</span>
        <span className="ml-auto shrink-0 text-muted-foreground tabular-nums">Zeile {line}</span>
      </div>
      {error ? (
        <p className="px-3 text-xs text-destructive">{error.message || String(error)}</p>
      ) : definition === undefined ? (
        <Spinner className="m-3 size-4" />
      ) : (
        <Suspense fallback={<Spinner className="m-3 size-4" />}>
          <SqlCodeView
            value={definition}
            language="plsql"
            line={line}
            mark={pattern}
            className="flex-1"
          />
        </Suspense>
      )}
    </div>
  );
}

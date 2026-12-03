import { Hammer, Loader } from "lucide";
import { PlayIcon, TriangleAlertIcon } from "lucide-react";
import { MorphIcon } from "morphicons/react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { NewBadge } from "@/components/new-badge";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { DebugButton } from "@/features/debugger/debug-button";
import { EditorExtensionActions } from "@/features/extensions/editor-extension-actions";
import { objectError, SqlEditorPane } from "@/features/functions/function-view";
import { ProcedureRunDialog } from "@/features/functions/procedure-run-dialog";
import { useCompileObject } from "@/features/functions/use-compile-object";
import {
  OpenInQueryEditorButton,
  SqlEditActions,
  SqlEditFeedback,
  SqlEditHint,
  useSqlObjectEdit,
} from "@/features/functions/use-sql-object-edit";
import { useActiveConnection } from "@/lib/connections";
import { useActiveCapabilities } from "@/lib/db-selection";
import { useExtensionEditorId } from "@/lib/hooks/use-extension-editor";
import { buildInvalidSet, isProcedureInvalid } from "@/lib/invalid-objects";
import { useHasNewFeatures } from "@/lib/new-features";
import {
  useFunctionDefinitionQuery,
  useInvalidObjectsQuery,
  useProceduresQuery,
} from "@/lib/queries";
import { useTableTabs } from "@/lib/table-tabs";
import { cn } from "@/lib/utils";
import { ROUTINE_TYPES } from "@/lib/versioning/blame";
import { useWorkspacePane } from "@/lib/workspace-pane";

export interface ProcedureViewProps {
  schema: string;
  name: string;
  oid?: string;
  line?: number;
}

export function ProcedureView({ schema, name, oid, line }: ProcedureViewProps) {
  const connection = useActiveConnection();
  const capabilities = useActiveCapabilities();
  const openProcedureTab = useTableTabs((state) => state.openProcedureTab);
  const pane = useWorkspacePane();
  const { data, isLoading, isError, error } = useFunctionDefinitionQuery(oid ?? "");
  const procedures = useProceduresQuery();
  const { compile, state: compileState } = useCompileObject();
  const { data: invalidObjects } = useInvalidObjectsQuery();
  const invalidSet = useMemo(() => buildInvalidSet(invalidObjects), [invalidObjects]);
  const isInvalid = isProcedureInvalid(invalidSet, schema, name);
  const edit = useSqlObjectEdit(
    `${schema}.${name}`,
    data ?? "",
    `procedure:${schema}:${oid}`,
    () =>
      oid
        ? compile(oid, "procedure", `${schema}.${name}`).then(() => undefined)
        : Promise.resolve(),
    schema,
  );
  const extensionEditorId = useExtensionEditorId(edit.key);

  const [runOpen, setRunOpen] = useState(false);
  const newRunResults = useHasNewFeatures("procedures.run.results");

  useEffect(() => {
    if (oid && !pane) {
      openProcedureTab({ schema, name, oid });
    }
  }, [schema, name, oid, openProcedureTab, pane]);

  const current = procedures.data?.find((item) => item.oid === oid);
  const identityArgs = current?.identity_args ?? "";

  const handleCompile = useCallback(() => {
    if (!oid) return;
    void compile(oid, "procedure", `${schema}.${name}`);
  }, [compile, oid, schema, name]);

  if (!connection) {
    return (
      <div className="flex flex-1 items-center justify-center p-6 bg-background">
        <p className="text-sm text-muted-foreground font-medium">Keine Verbindung aktiv.</p>
      </div>
    );
  }

  if (isLoading) {
    return (
      <div className="flex-1 overflow-hidden bg-background p-4 space-y-3 select-none">
        <Skeleton className="h-6 w-64 bg-muted/50" />
        <div className="space-y-2 mt-4">
          {Array.from({ length: 12 }).map((_, i) => (
            <Skeleton key={i} className="h-5 bg-muted/30" style={{ width: `${55 + i * 3}%` }} />
          ))}
        </div>
      </div>
    );
  }

  if (isError) {
    return (
      <div className="flex flex-1 items-center justify-center p-6 bg-background">
        <div className="flex flex-col items-center gap-3 max-w-md text-center p-6 rounded-lg border border-destructive/20 bg-destructive/5 shadow-xs">
          <TriangleAlertIcon className="size-8 text-destructive" />
          <h3 className="text-sm font-semibold text-destructive">Fehler beim Laden der Prozedur</h3>
          <p className="text-xs text-muted-foreground font-mono p-2.5 rounded border border-destructive/10 break-all select-text">
            {String(error)}
          </p>
        </div>
      </div>
    );
  }

  const compileResult = compileState.status === "done" ? compileState.result : null;
  const revealLine = compileResult?.line ?? line;

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col overflow-hidden">
      <div className="flex items-center gap-2 border-b px-4 py-2">
        <span className="text-xs font-medium text-muted-foreground truncate">
          {schema}.{name}({identityArgs})
        </span>
        {compileResult ? (
          <Badge variant={compileResult.status === "VALID" ? "outline" : "destructive"}>
            {compileResult.status}
          </Badge>
        ) : isInvalid ? (
          <Badge variant="destructive">INVALID</Badge>
        ) : null}
        <span className="flex-1" />
        {!edit.editing ? (
          <Button
            variant="outline"
            size="xs"
            onClick={() => setRunOpen(true)}
            title="Ruft die gespeicherte Prozedur auf."
          >
            <PlayIcon data-icon="inline-start" />
            Ausführen
            {newRunResults && <NewBadge />}
          </Button>
        ) : null}
        {!edit.editing && capabilities.compile_objects ? (
          <Button
            variant="outline"
            size="xs"
            onClick={handleCompile}
            disabled={compileState.status === "loading" || !oid}
          >
            <MorphIcon
              icon={compileState.status === "loading" ? Loader : Hammer}
              data-icon="inline-start"
              className={cn(compileState.status === "loading" && "animate-spin")}
            />
            Kompilieren
          </Button>
        ) : null}
        {!edit.editing && oid ? (
          <DebugButton oid={oid} schema={schema} name={name} objectType="procedure" />
        ) : null}
        <EditorExtensionActions editorId={extensionEditorId} />
        <OpenInQueryEditorButton sql={data ?? ""} title={`${schema}.${name}`} />
        <SqlEditActions edit={edit} />
      </div>

      {edit.editing ? <SqlEditHint /> : null}

      <SqlEditorPane
        blame={{ schema, name, types: ROUTINE_TYPES }}
        value={edit.editing ? edit.sql : (data ?? "")}
        readOnly={!edit.editing}
        onChange={edit.editing ? edit.setSql : undefined}
        revealLine={revealLine}
        error={objectError(compileResult?.message, edit.state)}
        stateKey={edit.key}
        autoFocus
        extensionEditor={{ id: extensionEditorId, kind: "procedure" }}
      />

      <SqlEditFeedback state={edit.state} />

      {compileState.status === "error" ? (
        <div className="flex items-start gap-2 border-t bg-destructive/5 px-4 py-2.5">
          <pre className="flex-1 whitespace-pre-wrap break-all text-xs font-mono text-destructive select-text">
            {compileState.message}
          </pre>
        </div>
      ) : null}
      {compileResult && compileResult.status !== "VALID" ? (
        <div className="flex flex-col gap-1 border-t bg-destructive/5 px-4 py-2.5">
          <span className="text-xs font-semibold text-destructive">
            Kompilierfehler
            {compileResult.line ? ` in Zeile ${compileResult.line}` : ""}
            {compileResult.position ? `, Position ${compileResult.position}` : ""}
          </span>
          <pre className="whitespace-pre-wrap break-all text-xs font-mono text-destructive select-text">
            {compileResult.message}
          </pre>
        </div>
      ) : null}
      <ProcedureRunDialog
        open={runOpen}
        onOpenChange={setRunOpen}
        schema={schema}
        name={name}
        identityArgs={identityArgs}
      />
    </div>
  );
}

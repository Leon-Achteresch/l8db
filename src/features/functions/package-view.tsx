import { Hammer, Loader } from "lucide";
import { TriangleAlertIcon } from "lucide-react";
import { MorphIcon } from "morphicons/react";
import { useEffect, useMemo, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { DebugButton } from "@/features/debugger/debug-button";
import { EditorExtensionActions } from "@/features/extensions/editor-extension-actions";
import { objectError, SqlEditorPane } from "@/features/functions/function-view";
import { PackageMemberOutline } from "@/features/functions/package-member-outline";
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
import { readViewStates } from "@/lib/editor-view-states";
import { useExtensionEditorId } from "@/lib/hooks/use-extension-editor";
import { buildInvalidSet, isPackagePartInvalid } from "@/lib/invalid-objects";
import {
  PACKAGE_OUTLINE_DEFAULT_WIDTH,
  packageOutlinePrefKey,
  usePackageViewPrefs,
} from "@/lib/package-view-prefs";
import { type PackagePart, packageOid, parsePlsqlMembers } from "@/lib/plsql";
import { useFunctionDefinitionQuery, useInvalidObjectsQuery } from "@/lib/queries";
import { tabStateKey, useTabState } from "@/lib/tab-state";
import { useTableTabs } from "@/lib/table-tabs";
import { cn } from "@/lib/utils";
import { PACKAGE_TYPES } from "@/lib/versioning/blame";
import { useWorkspacePane } from "@/lib/workspace-pane";

export interface PackageViewProps {
  schema: string;
  name: string;
  part?: PackagePart;
  member?: string;
  highlight?: string;
  line?: number;
}

function findSourceLine(source: string, needle: string): number | undefined {
  const target = needle.toLowerCase();
  const index = source.split("\n").findIndex((line) => line.toLowerCase().includes(target));
  return index >= 0 ? index + 1 : undefined;
}

export function PackageView({ schema, name, part, member, highlight, line }: PackageViewProps) {
  const connection = useActiveConnection();
  const openPackageTab = useTableTabs((state) => state.openPackageTab);
  const pane = useWorkspacePane();
  const capabilities = useActiveCapabilities();
  const outlineKey = packageOutlinePrefKey(connection?.id ?? "", schema, name);
  const [activePart, setActivePart] = useTabState<PackagePart>(
    tabStateKey(`package:${outlineKey}`, "part"),
    part ?? "body",
  );
  const [activeMember, setActiveMember] = useState(member?.toUpperCase());
  const [activeLine, setActiveLine] = useState<number>();
  const spec = useFunctionDefinitionQuery(packageOid(schema, name, "spec"));
  const body = useFunctionDefinitionQuery(packageOid(schema, name, "body"));
  const current = activePart === "spec" ? spec : body;
  const source = current.data ?? "";
  const label = `${schema}.${name} (${activePart === "spec" ? "Spec" : "Body"})`;
  const oid = packageOid(schema, name, activePart);
  const { compile, state: compileState, reset: resetCompile } = useCompileObject();
  const edit = useSqlObjectEdit(label, source, `package:${schema}:${label}`, () =>
    compile(oid, activePart === "spec" ? "package_spec" : "package_body", label).then(
      () => undefined,
    ),
  );
  const extensionEditorId = useExtensionEditorId(edit.key);
  const { data: invalidObjects } = useInvalidObjectsQuery();
  const invalidSet = useMemo(() => buildInvalidSet(invalidObjects), [invalidObjects]);
  const isInvalid = isPackagePartInvalid(invalidSet, schema, name, activePart);
  const compileResult = compileState.status === "done" ? compileState.result : null;
  const members = parsePlsqlMembers(edit.editing ? edit.sql : source);
  const debugMember = members.find((item) => item.name === activeMember) ?? members[0];
  const highlightLine = highlight
    ? findSourceLine(edit.editing ? edit.sql : source, highlight)
    : undefined;
  const memberLine =
    activeLine ?? (activeMember ? members.find((m) => m.name === activeMember)?.line : undefined);
  const restored = useMemo(() => readViewStates()[edit.key] !== undefined, [edit.key]);
  const revealLine =
    activeLine ??
    (edit.editing
      ? undefined
      : activeMember
        ? memberLine
        : (highlightLine ?? (restored ? undefined : members[0]?.line)));
  const outlineWidth = usePackageViewPrefs(
    (state) => state.widths[outlineKey] ?? PACKAGE_OUTLINE_DEFAULT_WIDTH,
  );
  const setOutlineWidth = usePackageViewPrefs((state) => state.setWidth);

  useEffect(() => {
    if (!pane) openPackageTab({ schema, name });
  }, [schema, name, openPackageTab, pane]);

  useEffect(() => {
    if (part) setActivePart(part);
    setActiveMember(member?.toUpperCase());
    setActiveLine(line);
  }, [part, member, line, setActivePart]);

  useEffect(() => {
    resetCompile();
  }, [activePart, resetCompile]);

  if (!connection) {
    return (
      <div className="flex flex-1 items-center justify-center p-6 bg-background">
        <p className="text-sm text-muted-foreground font-medium">Keine Verbindung aktiv.</p>
      </div>
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col overflow-hidden">
      <div className="flex items-center gap-3 border-b px-4 py-2">
        <span className="text-xs font-medium text-muted-foreground">{schema}.</span>
        <span className="text-xs font-semibold">{name}</span>
        <Tabs
          value={activePart}
          onValueChange={(value) => {
            const next = value === "spec" ? "spec" : "body";
            if (next === activePart) return;
            if (edit.editing) edit.cancel();
            setActivePart(next);
            setActiveMember(undefined);
            setActiveLine(undefined);
          }}
        >
          <TabsList variant="default" className="h-7">
            <TabsTrigger value="spec" className="h-6 px-2.5 text-xs" disabled={edit.editing}>
              Spec
            </TabsTrigger>
            <TabsTrigger value="body" className="h-6 px-2.5 text-xs" disabled={edit.editing}>
              Body
            </TabsTrigger>
          </TabsList>
        </Tabs>
        {compileResult ? (
          <Badge variant={compileResult.status === "VALID" ? "outline" : "destructive"}>
            {compileResult.status}
          </Badge>
        ) : isInvalid ? (
          <Badge variant="destructive">INVALID</Badge>
        ) : null}
        <span className="ml-auto" />
        {!edit.editing && activePart === "body" ? (
          <DebugButton
            oid={oid}
            schema={schema}
            name={name}
            member={debugMember?.name}
            memberKind={debugMember?.kind}
            objectType="package_body"
          />
        ) : null}
        <EditorExtensionActions editorId={extensionEditorId} />
        <OpenInQueryEditorButton sql={source} title={label} />
        {!edit.editing && capabilities.compile_objects ? (
          <Button
            variant="outline"
            size="xs"
            onClick={() =>
              void compile(oid, activePart === "spec" ? "package_spec" : "package_body", label)
            }
            disabled={compileState.status === "loading" || current.isLoading}
            title="Kompiliert das gespeicherte Objekt in der Datenbank neu — ohne den Quelltext zu ändern."
          >
            <MorphIcon
              icon={compileState.status === "loading" ? Loader : Hammer}
              data-icon="inline-start"
              className={cn(compileState.status === "loading" && "animate-spin")}
            />
            Kompilieren
          </Button>
        ) : null}
        <SqlEditActions edit={edit} />
      </div>

      {edit.editing ? <SqlEditHint /> : null}

      {current.isLoading ? (
        <div className="flex-1 overflow-hidden bg-background p-4 space-y-3">
          <Skeleton className="h-6 w-64 bg-muted/50" />
          <div className="space-y-2 mt-4">
            {Array.from({ length: 15 }).map((_, i) => (
              <Skeleton key={i} className="h-5 bg-muted/30" style={{ width: `${60 + i * 2}%` }} />
            ))}
          </div>
        </div>
      ) : current.isError ? (
        <div className="flex flex-1 items-center justify-center p-6 bg-background">
          <div className="flex flex-col items-center gap-3 max-w-md text-center p-6 rounded-lg border border-destructive/20 bg-destructive/5 shadow-xs">
            <TriangleAlertIcon className="size-8 text-destructive" />
            <h3 className="text-sm font-semibold text-destructive">
              Fehler beim Laden ({activePart === "spec" ? "Spec" : "Body"})
            </h3>
            <p className="text-xs text-muted-foreground font-mono bg-destructive/[0.02] p-2.5 rounded border border-destructive/10 break-all select-text">
              {String(current.error)}
            </p>
          </div>
        </div>
      ) : (
        <div className="flex min-h-0 flex-1">
          {members.length > 0 ? (
            <PackageMemberOutline
              members={members}
              activeLine={memberLine}
              width={outlineWidth}
              onWidthChange={(next) => setOutlineWidth(outlineKey, next)}
              onSelect={(m) => {
                setActiveMember(m.name);
                setActiveLine(m.line);
              }}
            />
          ) : null}
          <div className="flex min-h-0 flex-1 flex-col">
            <SqlEditorPane
              blame={{ schema, name, types: PACKAGE_TYPES, part: activePart }}
              value={edit.editing ? edit.sql : source}
              readOnly={!edit.editing}
              onChange={edit.editing ? edit.setSql : undefined}
              revealLine={compileResult?.line ?? revealLine}
              error={objectError(compileResult?.message, edit.state)}
              stateKey={edit.key}
              autoFocus
              extensionEditor={{
                id: extensionEditorId,
                kind: activePart === "spec" ? "package-spec" : "package-body",
              }}
            />
            {compileResult && compileResult.status !== "VALID" ? (
              <div className="flex flex-col gap-1 border-t bg-destructive/5 px-4 py-2.5">
                <span className="text-xs font-semibold text-destructive">
                  Kompilierfehler
                  {compileResult.line ? ` in Zeile ${compileResult.line}` : ""}
                </span>
                <pre className="whitespace-pre-wrap break-all text-xs font-mono text-destructive select-text">
                  {compileResult.message}
                </pre>
              </div>
            ) : null}
            <SqlEditFeedback state={edit.state} />
          </div>
        </div>
      )}
    </div>
  );
}

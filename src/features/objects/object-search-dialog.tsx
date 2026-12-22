import { useQueryClient } from "@tanstack/react-query";
import { BracesIcon, ColumnsIcon, MessageSquareTextIcon, SearchIcon } from "lucide-react";
import { useMemo, useRef, useState } from "react";
import { NewBadge } from "@/components/new-badge";
import { RegexSearchHelper } from "@/components/regex-search-helper";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useActiveConnection } from "@/lib/connections";
import { useActiveDatabase, useActiveSchema } from "@/lib/db-selection";
import { useDebounced } from "@/lib/hooks/use-debounced";
import { useNewFeatureVisibility } from "@/lib/hooks/use-new-feature-visibility";
import { LOADED_COMMENT_TERM_LIMIT } from "@/lib/loaded-object-comments";
import { supports } from "@/lib/providers";
import { useColumnSearchQuery, useSchemasQuery, useSourceSearchQuery } from "@/lib/queries";
import {
  compileRegexSearch,
  describeRegexError,
  insertRegexPattern,
  regexLiteralPrefilter,
} from "@/lib/regex-search";
import { useRegexEnabled, useRegexSearchPrefs } from "@/lib/regex-search-prefs";
import { oracleLoginSchema } from "@/lib/schema-selection";
import { sourcePattern } from "@/lib/source-search";
import { cn } from "@/lib/utils";
import { ObjectCommentResults } from "./object-comment-results";
import { ColumnResults } from "./object-search/column-results";
import { SearchEmpty } from "./object-search/search-empty";
import { SearchRunning } from "./object-search/search-running";
import { SourceResults } from "./object-search/source-results";

const ALL_SCHEMAS = "__all__";
const TYPING_DELAY_MS = 250;
type SearchTab = "columns" | "source" | "comments";

interface ObjectSearchDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export function ObjectSearchDialog({ open, onOpenChange }: ObjectSearchDialogProps) {
  const client = useQueryClient();
  const inputRef = useRef<HTMLInputElement>(null);
  const connection = useActiveConnection();
  const database = useActiveDatabase();
  const canSearchColumns = supports(connection, "column_search");
  const canSearchSource = supports(connection, "source_search");
  const canSearchComments = connection?.kind === "postgres";
  const oracle = connection?.kind === "oracle";
  const oracleFeature = useNewFeatureVisibility<HTMLButtonElement>(
    oracle ? "search.objects.oracle" : undefined,
  );
  const commentFeature = useNewFeatureVisibility<HTMLButtonElement>(
    canSearchComments ? "search.objects.comments" : undefined,
  );
  const defaultTab = canSearchColumns ? "columns" : "source";
  const [selectedTab, setTab] = useState<SearchTab>(defaultTab);
  const tab = selectedTab === "comments" && !canSearchComments ? defaultTab : selectedTab;
  const [term, setTerm] = useState("");
  const scope = JSON.stringify([connection?.id, database]);
  const activeSchema = useActiveSchema();
  const [schemaSelection, setSchemaSelection] = useState<{ scope: string; value: string }>();
  const schema =
    schemaSelection?.scope === scope ? schemaSelection.value : oracle ? activeSchema : ALL_SCHEMAS;
  const schemaFilter = schema === ALL_SCHEMAS ? undefined : schema;
  const { data: schemas } = useSchemasQuery(open && tab !== "comments");
  const login = oracle ? oracleLoginSchema(connection.connectionString, schemas) : null;

  const sourceRegex = useRegexEnabled("source");
  const setRegexEnabled = useRegexSearchPrefs((state) => state.setRegexEnabled);
  const regexActive = tab === "source" && sourceRegex;

  const compiled = useMemo(
    () => (regexActive && term.trim() ? compileRegexSearch(term.trim()) : null),
    [regexActive, term],
  );
  const regexError = compiled && !compiled.ok ? compiled.error : null;
  const prefilter = useMemo(
    () => (regexActive ? regexLiteralPrefilter(term.trim()) : term),
    [regexActive, term],
  );
  const sourceTerm = regexActive ? (regexError ? "" : prefilter) : term;

  const wanted = (tab === "source" ? sourceTerm : term).trim();
  const searchTerm = useDebounced(wanted, TYPING_DELAY_MS);
  const ready = searchTerm.length >= 2 && wanted.length >= 2;
  const columnSearch = useColumnSearchQuery(
    open && tab === "columns" && ready ? searchTerm : "",
    schemaFilter,
  );
  const sourceSearch = useSourceSearchQuery(
    open && tab === "source" && ready ? searchTerm : "",
    schemaFilter,
  );
  const active = tab === "columns" ? columnSearch : tab === "source" ? sourceSearch : null;
  const regex = regexActive && compiled?.ok ? compiled.regex : undefined;
  const pattern = useMemo(() => sourcePattern(searchTerm, regex), [searchTerm, regex]);
  const sourceMatches = useMemo(() => {
    const rows = sourceSearch.data?.matches ?? [];
    if (!regex) return rows;
    return rows.filter((match) => match.lines.some((line) => line.text.search(regex) >= 0));
  }, [sourceSearch.data, regex]);
  const tooShort =
    tab === "source"
      ? sourceTerm.trim().length > 0 && sourceTerm.trim().length < 2
      : term.trim().length > 0 && term.trim().length < 2;
  const prefilterMissing =
    regexActive && !regexError && term.trim().length > 0 && prefilter.trim().length < 2;

  const close = () => onOpenChange(false);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className={cn(
          "flex flex-col gap-4",
          tab === "source"
            ? "h-[min(42rem,85vh)] sm:max-w-5xl"
            : "h-[min(32rem,85vh)] sm:max-w-2xl",
        )}
      >
        <DialogHeader>
          <DialogTitle>Objektsuche</DialogTitle>
          <DialogDescription className="sr-only">
            {tab === "comments"
              ? "Geladene Tabellen- und Spaltenkommentare der aktiven Datenbank."
              : "Spaltennamen und Quelltext von Routinen und Views der aktiven Datenbank durchsuchen."}
          </DialogDescription>
        </DialogHeader>
        <Tabs
          value={tab}
          onValueChange={(value) => setTab(value as SearchTab)}
          className="flex min-h-0 flex-1 flex-col gap-0"
        >
          <TabsList className="w-full">
            <TabsTrigger value="columns" className="flex-1" disabled={!canSearchColumns}>
              <ColumnsIcon className="size-4" />
              Spalten
            </TabsTrigger>
            <TabsTrigger
              value="source"
              className="flex-1"
              disabled={!canSearchSource}
              ref={oracleFeature.ref}
            >
              <BracesIcon className="size-4" />
              Quelltext
              {oracleFeature.isNew ? (
                <span aria-hidden="true">
                  <NewBadge />
                </span>
              ) : null}
            </TabsTrigger>
            {canSearchComments ? (
              <TabsTrigger value="comments" className="flex-1" ref={commentFeature.ref}>
                <MessageSquareTextIcon className="size-4" />
                Kommentare
                {commentFeature.isNew ? (
                  <span aria-hidden="true">
                    <NewBadge />
                  </span>
                ) : null}
              </TabsTrigger>
            ) : null}
          </TabsList>
          <div className="mt-3 flex items-center gap-2">
            <div className="relative flex-1">
              <SearchIcon className="pointer-events-none absolute left-2 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
              <Input
                id="object-search-term"
                ref={inputRef}
                aria-label="Suchtext"
                autoFocus
                value={term}
                maxLength={tab === "comments" ? LOADED_COMMENT_TERM_LIMIT : undefined}
                onChange={(event) => setTerm(event.target.value)}
                placeholder={
                  tab === "columns"
                    ? "Spaltenname…"
                    : tab === "comments"
                      ? "Geladene Kommentare…"
                      : sourceRegex
                        ? "Regulärer Ausdruck im Quelltext…"
                        : "Text im Quelltext…"
                }
                className="pl-8"
              />
            </div>
            {tab === "source" ? (
              <RegexSearchHelper
                enabled={sourceRegex}
                onEnabledChange={(enabled) => setRegexEnabled("source", enabled)}
                query={term}
                onQueryChange={setTerm}
                onInsert={(snippet) => {
                  const input = document.getElementById(
                    "object-search-term",
                  ) as HTMLInputElement | null;
                  const start = input?.selectionStart ?? term.length;
                  const end = input?.selectionEnd ?? term.length;
                  const next = insertRegexPattern(term, start, end, snippet);
                  setTerm(next.value);
                  requestAnimationFrame(() => {
                    input?.focus();
                    input?.setSelectionRange(next.cursor, next.cursor);
                  });
                }}
                error={regexError}
                matchCount={sourceMatches.length}
              />
            ) : null}
            <Select value={schema} onValueChange={(value) => setSchemaSelection({ scope, value })}>
              <SelectTrigger aria-label="Schema" className="w-32 sm:w-48">
                <SelectValue placeholder="Alle Schemas" />
              </SelectTrigger>
              <SelectContent searchable>
                <SelectItem value={ALL_SCHEMAS}>Alle Schemas</SelectItem>
                {(schemas ?? []).map((name) => (
                  <SelectItem key={name} value={name}>
                    {name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          {tooShort ? (
            <p className="mt-2 text-sm text-muted-foreground">Mindestens zwei Zeichen eingeben.</p>
          ) : null}
          {regexError ? (
            <p className="mt-2 text-sm text-destructive">{describeRegexError(regexError)}</p>
          ) : null}
          {prefilterMissing ? (
            <p className="mt-2 text-sm text-muted-foreground">
              Für die Serversuche werden mindestens zwei zusammenhängende literale Zeichen im Muster
              benötigt.
            </p>
          ) : null}
          {regexActive && !regexError && !prefilterMissing && term.trim() ? (
            <p className="mt-2 text-xs text-muted-foreground">
              Der Server sucht vorab nach „{prefilter}“; der reguläre Ausdruck filtert die
              gefundenen Textausschnitte nach.
            </p>
          ) : null}
          {active?.isError ? (
            <p className="mt-2 text-sm text-destructive">
              Suche fehlgeschlagen:{" "}
              {(active.error as Error | null)?.message ||
                String(active.error ?? "Unbekannter Fehler")}
            </p>
          ) : null}
          <TabsContent
            value={tab === "comments" ? "columns" : tab}
            className="mt-3 flex min-h-0 flex-1 flex-col"
          >
            {!active || active.isError || !ready ? null : active.isFetching ? (
              <SearchRunning
                key={searchTerm + schema}
                onCancel={() =>
                  void client.cancelQueries({
                    queryKey: [tab === "columns" ? "column-search" : "source-search"],
                  })
                }
              />
            ) : active.data === undefined ? (
              <div className="flex flex-1 flex-col items-center justify-center gap-3 py-10 text-sm">
                Suche abgebrochen
                <Button variant="secondary" size="sm" onClick={() => void active.refetch()}>
                  Neu suchen
                </Button>
              </div>
            ) : tab === "columns" && columnSearch.data?.length ? (
              <ColumnResults matches={columnSearch.data} pattern={pattern} onClose={close} />
            ) : tab === "source" && sourceMatches.length && sourceSearch.data ? (
              <SourceResults
                key={`${searchTerm}:${schema}`}
                matches={sourceMatches}
                limited={sourceSearch.data.limited}
                outdated={wanted !== searchTerm}
                unreadable={sourceSearch.data.unreadable}
                pattern={pattern}
                regex={regex}
                inputRef={inputRef}
                onClose={close}
              />
            ) : (
              <SearchEmpty
                term={term.trim()}
                schema={schemaFilter}
                user={login ?? undefined}
                unreadable={tab === "source" ? sourceSearch.data?.unreadable : undefined}
                limited={tab === "source" && sourceSearch.data?.limited}
                onAllSchemas={() => setSchemaSelection({ scope, value: ALL_SCHEMAS })}
              />
            )}
          </TabsContent>
          <TabsContent value="comments">
            {open && canSearchComments && connection ? (
              <ObjectCommentResults
                connectionId={connection.id}
                database={database}
                schema={schemaFilter}
                allowedSchemas={connection.schemas ?? undefined}
                term={term}
                close={close}
              />
            ) : null}
          </TabsContent>
        </Tabs>
      </DialogContent>
    </Dialog>
  );
}

import { monaco } from "@/lib/monaco";
import { parsePlsqlMembers } from "@/lib/plsql";
import { selectForResults } from "@/lib/select-extract";
import { useSnippetsStore } from "@/lib/snippets";
import {
  hoverMarkdown,
  joinSuggestions,
  limitMatches,
  memberSuggestions,
  packageForQualifier,
  prepareCompletionSlice,
  resolveSymbol,
  type Suggestion,
  type SymbolTarget,
  scopeAt,
  statementBounds,
  suggestCompletions,
  tokenAt,
} from "@/lib/sql-intellisense";
import { callAt, signatureHelp } from "@/lib/sql-intellisense/signature";
import { attached, ctx, gotoUri } from "./context";
import {
  hoverExtras,
  joinForeignKeys,
  openSymbolTarget,
  packageMembers,
  routineSignatures,
} from "./symbols";

const COMPLETION_KIND: Record<Suggestion["kind"], monaco.languages.CompletionItemKind> = {
  schema: monaco.languages.CompletionItemKind.Module,
  table: monaco.languages.CompletionItemKind.Class,
  view: monaco.languages.CompletionItemKind.Interface,
  column: monaco.languages.CompletionItemKind.Field,
  function: monaco.languages.CompletionItemKind.Function,
  procedure: monaco.languages.CompletionItemKind.Method,
  package: monaco.languages.CompletionItemKind.Module,
  keyword: monaco.languages.CompletionItemKind.Keyword,
  snippet: monaco.languages.CompletionItemKind.Snippet,
  join: monaco.languages.CompletionItemKind.Reference,
};

const MAX_SUGGESTIONS = 300;
const JOIN_TRIGGER = /\b(?:ON|AND)\s$|\bUSING\s*\($/i;

type ModelTextCache = {
  versionId: number;
  source: string;
  dialect: string | undefined;
  boundsOffset: number;
  bounds: { start: number; end: number } | null;
};

const modelCache = new WeakMap<monaco.editor.ITextModel, ModelTextCache>();

function modelSource(model: monaco.editor.ITextModel): ModelTextCache {
  const versionId = model.getAlternativeVersionId();
  const cached = modelCache.get(model);
  if (cached && cached.versionId === versionId) return cached;
  const entry: ModelTextCache = {
    versionId,
    source: model.getValue(),
    dialect: undefined,
    boundsOffset: -1,
    bounds: null,
  };
  modelCache.set(model, entry);
  return entry;
}

function statementAt(model: monaco.editor.ITextModel, position: monaco.Position) {
  const entry = modelSource(model);
  const source = entry.source;
  const offset = model.getOffsetAt(position);
  const dialect = ctx.registry.dialect;
  let bounds = entry.bounds;
  if (!bounds || entry.dialect !== dialect || offset < bounds.start || offset > bounds.end) {
    bounds = statementBounds(source, offset, dialect);
    entry.dialect = dialect;
    entry.boundsOffset = offset;
    entry.bounds = bounds;
  }
  const statement = source.slice(bounds.start, bounds.end);
  const local = offset - bounds.start;
  return {
    source,
    text: statement.slice(0, local),
    scope: scopeAt(statement, local, dialect),
  };
}

export function symbolAt(model: monaco.editor.ITextModel, position: monaco.Position) {
  const token = tokenAt(model.getLineContent(position.lineNumber), position.column);
  if (!token) return null;
  const { source, scope } = statementAt(model, position);
  const target = resolveSymbol(ctx.registry, token, source, scope);
  if (!target) return null;
  const range = new monaco.Range(
    position.lineNumber,
    token.startColumn,
    position.lineNumber,
    token.endColumn,
  );
  return { token, target, range };
}

for (const language of ["sql", "plsql"]) {
  monaco.languages.registerCompletionItemProvider(language, {
    triggerCharacters: [".", " ", "("],
    async provideCompletionItems(model, position, context, token) {
      if (!attached.has(model)) return { suggestions: [] };
      const line = model.getLineContent(position.lineNumber).slice(0, position.column - 1);
      const joinOnly =
        context.triggerKind === monaco.languages.CompletionTriggerKind.TriggerCharacter &&
        context.triggerCharacter !== ".";
      if (joinOnly && !JOIN_TRIGGER.test(line)) return { suggestions: [] };
      const word = model.getWordUntilPosition(position);
      const wordRange: monaco.IRange = {
        startLineNumber: position.lineNumber,
        endLineNumber: position.lineNumber,
        startColumn: word.startColumn,
        endColumn: word.endColumn,
      };
      const dotRange: monaco.IRange = {
        ...wordRange,
        startColumn: line.lastIndexOf(".") + 2,
        endColumn: position.column,
      };
      const { text, scope } = statementAt(model, position);
      const pkg = packageForQualifier(ctx.registry, line, scope);
      let items: Suggestion[];
      if (pkg) items = memberSuggestions(await packageMembers(pkg.schema, pkg.name));
      else {
        const snippets = useSnippetsStore.getState().snippets;
        const registry = ctx.registry;
        if (!joinOnly) {
          while (
            !token.isCancellationRequested &&
            attached.has(model) &&
            ctx.registry === registry &&
            !prepareCompletionSlice(registry)
          ) {
            await new Promise<void>((resolve) => setTimeout(resolve, 0));
          }
          if (token.isCancellationRequested || !attached.has(model) || ctx.registry !== registry)
            return { suggestions: [] };
        }
        items = joinOnly ? [] : suggestCompletions(registry, text, line, snippets, scope);
        if (scope.join) {
          const controller = new AbortController();
          const cancel = token.onCancellationRequested(() => controller.abort());
          if (token.isCancellationRequested) controller.abort();
          const keys = await joinForeignKeys(scope.join, controller.signal);
          cancel.dispose();
          items = joinSuggestions(ctx.registry, scope.join, keys).concat(items);
        }
      }
      const typed = pkg ? "" : word.word;
      const matches = limitMatches(items, typed, MAX_SUGGESTIONS);
      return {
        incomplete: joinOnly || typed !== "" || matches.truncated,
        suggestions: matches.items.map((item) => ({
          label: item.label,
          kind: COMPLETION_KIND[item.kind],
          detail: item.detail,
          documentation: item.documentation,
          filterText: item.filterText,
          insertText: item.insertText,
          insertTextRules: item.snippet
            ? monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet
            : undefined,
          sortText: item.sortText,
          range: item.afterDot ? dotRange : wordRange,
        })),
      };
    },
  });

  monaco.languages.registerSignatureHelpProvider(language, {
    signatureHelpTriggerCharacters: ["(", ","],
    signatureHelpRetriggerCharacters: [",", ">"],
    async provideSignatureHelp(model, position) {
      if (!attached.has(model)) return null;
      const source = modelSource(model).source;
      const offset = model.getOffsetAt(position);
      const call = callAt(source.slice(Math.max(0, offset - 20_000), offset));
      if (!call) return null;
      const { label, signatures } = await routineSignatures(call.path, source);
      const value = signatureHelp(signatures, call, label);
      return value ? { value, dispose() {} } : null;
    },
  });

  monaco.languages.registerHoverProvider(language, {
    async provideHover(model, position) {
      if (!attached.has(model)) return null;
      const symbol = symbolAt(model, position);
      if (!symbol) return null;
      const value = hoverMarkdown(ctx.registry, symbol.target, await hoverExtras(symbol.target));
      return { range: symbol.range, contents: [{ value, supportHtml: false }] };
    },
  });

  monaco.languages.registerDefinitionProvider(language, {
    provideDefinition(model, position) {
      if (!attached.has(model)) return null;
      const symbol = symbolAt(model, position);
      if (!symbol) return null;
      if (symbol.target.kind === "local") {
        const name = symbol.target.name;
        return parsePlsqlMembers(model.getValue())
          .filter((m) => m.name === name)
          .map((m) => ({
            uri: model.uri,
            range: new monaco.Range(m.line, 1, m.line, 1),
            originSelectionRange: symbol.range,
          }));
      }
      let target = symbol.target;
      if (target.kind === "table" && !target.column && language === "plsql") {
        const sql = selectForResults(model.getValue(), model.getOffsetAt(position), ctx.registry);
        if (sql) target = { ...target, sql };
      }
      return {
        uri: gotoUri(target),
        range: new monaco.Range(1, 1, 1, 1),
        originSelectionRange: symbol.range,
      };
    },
  });
}

monaco.editor.registerEditorOpener({
  openCodeEditor(_source, resource) {
    if (resource.scheme !== "l8db") return false;
    openSymbolTarget(JSON.parse(resource.query) as SymbolTarget);
    return true;
  },
});

import type { DatabaseKind } from "@/lib/db";
import { sqlTokens } from "@/lib/sql-safety";
import { splitSqlStatements } from "@/lib/sql-statements";
import type { ActionParam, Dashboard, DashboardAction, DashboardVariable } from "./model";
import { substituteVariables, usedVariables, type VariableScope } from "./variables";

export type ActionRow = Record<string, unknown>;

export const MAX_ACTIONS = 30;
export const MAX_ROW_ACTIONS = 6;
const WRITE_WORDS = new Set(["INSERT", "UPDATE", "DELETE", "MERGE"]);
const UNSEPARATED: ReadonlySet<DatabaseKind> = new Set(["mssql", "odbc", "jdbc"]);
const STATEMENT_WORDS = new Set([
  ...WRITE_WORDS,
  "DROP",
  "CREATE",
  "ALTER",
  "TRUNCATE",
  "EXEC",
  "EXECUTE",
  "GRANT",
  "REVOKE",
  "DENY",
  "SHUTDOWN",
  "KILL",
  "BACKUP",
  "RESTORE",
  "DBCC",
  "BULK",
  "WAITFOR",
  "USE",
  "DECLARE",
]);
const NUMBER = /^-?\d+(\.\d+)?$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

export function findAction(
  actions: DashboardAction[] | undefined,
  ref: string | undefined,
): DashboardAction | null {
  if (!ref || !actions?.length) return null;
  const lower = ref.toLowerCase();
  return (
    actions.find((action) => action.id === ref) ??
    actions.find((action) => action.name.toLowerCase() === lower) ??
    null
  );
}

function rowKey(row: ActionRow | null | undefined, name: string): string | undefined {
  if (!row) return undefined;
  return Object.hasOwn(row, name)
    ? name
    : Object.keys(row).find((candidate) => candidate.toLowerCase() === name.toLowerCase());
}

export function rowValue(row: ActionRow | null | undefined, name: string): string | undefined {
  const key = rowKey(row, name);
  if (!row || key === undefined) return undefined;
  const value = row[key];
  if (value === null || value === undefined) return "";
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}

function newValueParams(sql: string, kind: DatabaseKind | null): Set<string> {
  const tokens = sqlTokens(sql, kind ?? undefined);
  if (tokens[0]?.word !== "UPDATE") return new Set();
  const set = tokens.find((token) => token.depth === 0 && token.word === "SET")?.start;
  const where = tokens.find((token) => token.depth === 0 && token.word === "WHERE")?.start;
  if (set === undefined || where === undefined) return new Set();
  const spots = new Map<string, number[]>();
  for (const match of sql.matchAll(/\{\{\s*([A-Za-z_][A-Za-z0-9_]*)\s*\}\}/g))
    spots.set(match[1], [...(spots.get(match[1]) ?? []), match.index]);
  return new Set(
    [...spots].flatMap(([name, at]) => (at.every((i) => i > set && i < where) ? [name] : [])),
  );
}

export function fixedParams(
  action: DashboardAction,
  row: ActionRow | null,
  kind: DatabaseKind | null = null,
): Set<string> {
  const editable = newValueParams(action.sql, kind);
  return new Set(
    (action.params ?? [])
      .filter((param) => !editable.has(param.name) && rowValue(row, param.name) !== undefined)
      .map((param) => param.name),
  );
}

export function initialValues(
  action: DashboardAction,
  row: ActionRow | null,
): Record<string, string> {
  return Object.fromEntries(
    (action.params ?? []).map((param) => [
      param.name,
      rowValue(row, param.name) ?? param.default ?? "",
    ]),
  );
}

export function paramProblem(param: ActionParam, value: string): string | null {
  const text = value.trim();
  if (!text) return param.optional ? null : "Pflichtfeld";
  if (param.type === "number" && !NUMBER.test(text)) return "Zahl erwartet";
  if (param.type === "date" && !DATE.test(text)) return "Datum JJJJ-MM-TT erwartet";
  if (param.type === "select" && param.options?.length && !param.options.includes(value))
    return "Wert aus der Liste wählen";
  return null;
}

export function formProblems(
  action: DashboardAction,
  values: Record<string, string>,
): Record<string, string> {
  return Object.fromEntries(
    (action.params ?? []).flatMap((param) => {
      const problem = paramProblem(param, values[param.name] ?? "");
      return problem ? [[param.name, problem]] : [];
    }),
  );
}

function paramType(
  param: ActionParam,
  value: string | undefined,
  row: ActionRow | null,
): ActionParam["type"] {
  const type = param.type ?? "text";
  const key = rowKey(row, param.name);
  const raw = row && key !== undefined ? row[key] : undefined;
  return type === "text" && typeof raw === "number" && value === String(raw) && NUMBER.test(value)
    ? "number"
    : type;
}

export function actionScope(
  action: DashboardAction,
  values: Record<string, string>,
  scope: VariableScope,
  row: ActionRow | null = null,
): VariableScope {
  const own = new Set((action.params ?? []).map((param) => param.name));
  return {
    variables: [
      ...scope.variables.filter((variable) => !own.has(variable.name)),
      ...(action.params ?? []).map(
        (param): DashboardVariable => ({
          id: param.name,
          name: param.name,
          label: param.label ?? param.name,
          type: paramType(param, values[param.name], row) ?? "text",
          defaultValue: "",
        }),
      ),
    ],
    values: { ...scope.values, ...values },
  };
}

export function actionSql(
  action: DashboardAction,
  values: Record<string, string>,
  scope: VariableScope,
  kind: DatabaseKind | null,
  row: ActionRow | null = null,
): string {
  return substituteVariables(action.sql.trim(), actionScope(action, values, scope, row), kind)
    .trim()
    .replace(/;\s*$/, "");
}

export function unknownTokens(action: DashboardAction, variables: DashboardVariable[]): string[] {
  const known = new Set([
    ...variables.map((variable) => variable.name),
    ...(action.params ?? []).map((param) => param.name),
  ]);
  return usedVariables(action.sql).filter((name) => !known.has(name));
}

export function actionProblem(sql: string, kind: DatabaseKind | null): string | null {
  const dialect = kind ?? undefined;
  const statements = splitSqlStatements(sql, dialect).statements.filter((statement) =>
    statement.text.trim(),
  );
  if (statements.length !== 1) return "Eine Aktion führt genau eine Anweisung aus.";
  const tokens = sqlTokens(statements[0].text, dialect);
  const first = tokens[0]?.word;
  if (!first || !WRITE_WORDS.has(first))
    return "Aktionen führen nur INSERT, UPDATE, DELETE oder MERGE aus.";
  if (
    kind &&
    UNSEPARATED.has(kind) &&
    tokens.some(
      (token, index) =>
        index > 0 &&
        STATEMENT_WORDS.has(token.word) &&
        !(first === "MERGE" && tokens[index - 1].word === "THEN"),
    )
  )
    return "Eine Aktion führt genau eine Anweisung aus.";
  if (
    (first === "UPDATE" || first === "DELETE") &&
    !tokens.some((token) => token.depth === 0 && token.word === "WHERE")
  )
    return `${first} braucht eine WHERE-Bedingung.`;
  return null;
}

export function templateProblem(
  action: DashboardAction,
  variables: DashboardVariable[],
  kind: DatabaseKind | null,
): string | null {
  const unknown = unknownTokens(action, variables);
  if (unknown.length) return `Unbekannter Platzhalter {{${unknown[0]}}}`;
  return actionProblem(
    actionSql(
      action,
      Object.fromEntries((action.params ?? []).map((param) => [param.name, "1"])),
      { variables, values: {} },
      kind,
    ),
    kind,
  );
}

export function actionKey(
  connectionId: string,
  database: string | null,
  action: Pick<DashboardAction, "sql">,
): string {
  return JSON.stringify([connectionId, database ?? "", action.sql.trim()]);
}

export function rowActionIds(refs: unknown): string[] {
  return Array.isArray(refs) ? refs.filter((ref): ref is string => typeof ref === "string") : [];
}

export function rowActionsOf(
  dashboard: Pick<Dashboard, "actions">,
  refs: unknown,
): DashboardAction[] {
  return rowActionIds(refs)
    .flatMap((ref) => {
      const action = findAction(dashboard.actions, ref);
      return action ? [action] : [];
    })
    .slice(0, MAX_ROW_ACTIONS);
}

export function paramsFromSql(
  sql: string,
  variables: DashboardVariable[],
  previous: ActionParam[] = [],
): ActionParam[] {
  const filters = new Set(variables.map((variable) => variable.name));
  return usedVariables(sql)
    .filter((name) => !filters.has(name))
    .map((name) => previous.find((param) => param.name === name) ?? { name, type: "text" });
}

const PARAM_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
const PARAM_TYPES = new Set(["text", "number", "date", "select"]);
const MAX_ACTION_SQL = 20_000;

function text(value: unknown, max: number): string | undefined {
  return typeof value === "string" &&
    value.trim() &&
    (value.length <= max || [...value].length <= max)
    ? value
    : undefined;
}

function sanitizeParam(value: unknown): ActionParam[] {
  if (!value || typeof value !== "object") return [];
  const raw = value as Record<string, unknown>;
  const name = text(raw.name, 64);
  if (!name || !PARAM_NAME.test(name)) return [];
  const type = PARAM_TYPES.has(raw.type as string) ? (raw.type as ActionParam["type"]) : "text";
  const options = Array.isArray(raw.options)
    ? raw.options.filter((option): option is string => typeof option === "string").slice(0, 200)
    : undefined;
  const param: ActionParam = { name, type };
  const label = text(raw.label, 120);
  if (label) param.label = label;
  if (options?.length) param.options = options;
  if (typeof raw.default === "string" || typeof raw.default === "number")
    param.default = String(raw.default);
  if (raw.optional === true) param.optional = true;
  return [param];
}

export function sanitizeActions(value: unknown): DashboardAction[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  return value
    .flatMap((entry): DashboardAction[] => {
      if (!entry || typeof entry !== "object") return [];
      const raw = entry as Record<string, unknown>;
      const id = text(raw.id, 64);
      const name = text(raw.name, 60);
      const sql = text(raw.sql, MAX_ACTION_SQL);
      if (!id || !name || !sql || seen.has(id)) return [];
      seen.add(id);
      const params = Array.isArray(raw.params) ? raw.params.flatMap(sanitizeParam) : [];
      return [
        {
          id,
          name,
          sql,
          ...(params.length ? { params } : {}),
          ...(raw.danger === true ? { danger: true } : {}),
        },
      ];
    })
    .slice(0, MAX_ACTIONS);
}

import type { CompileErrorInfo, InvalidObjectInfo } from "@/lib/db";

export function invalidKey(schema: string, name: string, objectType: string): string {
  return `${schema.toUpperCase()}.${name.toUpperCase()}.${objectType.toUpperCase()}`;
}

export function buildInvalidSet(items: InvalidObjectInfo[] | undefined): Set<string> {
  const set = new Set<string>();
  if (!items) return set;
  for (const item of items) {
    set.add(invalidKey(item.schema, item.name, item.object_type));
  }
  return set;
}

export function isInvalid(
  set: Set<string>,
  schema: string,
  name: string,
  types: string[],
): boolean {
  return types.some((t) => set.has(invalidKey(schema, name, t)));
}

export function isFunctionInvalid(set: Set<string>, schema: string, name: string): boolean {
  return isInvalid(set, schema, name, ["FUNCTION"]);
}

export function isProcedureInvalid(set: Set<string>, schema: string, name: string): boolean {
  return isInvalid(set, schema, name, ["PROCEDURE"]);
}

export function isPackageInvalid(set: Set<string>, schema: string, name: string): boolean {
  return isInvalid(set, schema, name, ["PACKAGE", "PACKAGE BODY"]);
}

export function isPackagePartInvalid(
  set: Set<string>,
  schema: string,
  name: string,
  part: "spec" | "body",
): boolean {
  return part === "spec"
    ? isInvalid(set, schema, name, ["PACKAGE"])
    : isInvalid(set, schema, name, ["PACKAGE BODY"]);
}

export function isViewInvalid(set: Set<string>, schema: string, name: string): boolean {
  return isInvalid(set, schema, name, ["VIEW", "MATERIALIZED VIEW"]);
}

export function isTriggerInvalid(set: Set<string>, schema: string, name: string): boolean {
  return isInvalid(set, schema, name, ["TRIGGER"]);
}

export function isSynonymTargetInvalid(status: string): boolean {
  return status.toUpperCase() !== "VALID";
}

export function countInvalid(items: InvalidObjectInfo[] | undefined): number {
  return items?.length ?? 0;
}

export const INVALID_GROUP_TYPES: Record<string, string[]> = {
  functions: ["FUNCTION"],
  procedures: ["PROCEDURE"],
  packages: ["PACKAGE", "PACKAGE BODY"],
  views: ["VIEW", "MATERIALIZED VIEW"],
};

export function filterInvalidByTypes(
  items: InvalidObjectInfo[] | undefined,
  types: string[],
): InvalidObjectInfo[] {
  if (!items) return [];
  const wanted = new Set(types.map((t) => t.toUpperCase()));
  return items.filter((item) => wanted.has(item.object_type.toUpperCase()));
}

export function compileArgForInvalidType(objectType: string): string {
  const t = objectType.toUpperCase();
  if (t === "PACKAGE") return "package_spec";
  if (t === "PACKAGE BODY") return "package_body";
  if (t === "FUNCTION") return "function";
  if (t === "PROCEDURE") return "procedure";
  if (t === "TRIGGER") return "trigger";
  if (t === "VIEW" || t === "MATERIALIZED VIEW") return "view";
  if (t === "TYPE") return "type";
  if (t === "TYPE BODY") return "type_body";
  return "routine";
}

export const INVALID_RENDER_STEP = 200;
export const INVALID_ERRORS_PER_OBJECT = 20;

const INVALID_TYPE_LABELS: Record<string, string> = {
  PACKAGE: "Package",
  "PACKAGE BODY": "Package Body",
  FUNCTION: "Funktion",
  PROCEDURE: "Prozedur",
  VIEW: "View",
  "MATERIALIZED VIEW": "Mat. View",
  TRIGGER: "Trigger",
  TYPE: "Typ",
  "TYPE BODY": "Type Body",
  SYNONYM: "Synonym",
};

export function invalidTypeLabel(objectType: string): string {
  return (
    INVALID_TYPE_LABELS[objectType] ?? INVALID_TYPE_LABELS[objectType.toUpperCase()] ?? objectType
  );
}

export function parseCompileMessage(message: string): { code: string | null; text: string } {
  const match = /^([A-Z]{3}-\d{5}):\s*([\s\S]*)$/.exec(message);
  return match ? { code: match[1], text: match[2] } : { code: null, text: message };
}

export function isFollowUpError(message: string): boolean {
  let end = message.length;
  while (end > 0 && message.charCodeAt(end - 1) <= 32) end--;
  if (end < 11) return false;
  if (
    (message.charCodeAt(end - 1) | 32) !== 100 ||
    (message.charCodeAt(end - 2) | 32) !== 101 ||
    (message.charCodeAt(end - 3) | 32) !== 114 ||
    (message.charCodeAt(end - 4) | 32) !== 111 ||
    (message.charCodeAt(end - 5) | 32) !== 110 ||
    (message.charCodeAt(end - 6) | 32) !== 103 ||
    (message.charCodeAt(end - 7) | 32) !== 105 ||
    message.charCodeAt(end - 8) !== 32
  )
    return false;
  const c9 = message.charCodeAt(end - 9) | 32;
  const c10 = message.charCodeAt(end - 10) | 32;
  const c11 = message.charCodeAt(end - 11) | 32;
  return (c11 === 116 && c10 === 101 && c9 === 109) || (c11 === 101 && c10 === 110 && c9 === 116);
}

function withoutFollowUps(errors: CompileErrorInfo[]): CompileErrorInfo[] {
  const len = errors.length;
  if (len === 0) return errors;
  let firstFollowUp = -1;
  for (let i = 0; i < len; i++) {
    if (isFollowUpError(errors[i].message)) {
      firstFollowUp = i;
      break;
    }
  }
  if (firstFollowUp === -1) return errors;
  const primary: CompileErrorInfo[] = errors.slice(0, firstFollowUp);
  for (let i = firstFollowUp + 1; i < len; i++) {
    if (!isFollowUpError(errors[i].message)) primary.push(errors[i]);
  }
  return primary.length > 0 ? primary : errors;
}

export interface InvalidProblem {
  item: InvalidObjectInfo;
  errors: CompileErrorInfo[];
}

export interface InvalidProblemSet {
  problems: InvalidProblem[];
  others: CompileErrorInfo[];
  matched: number;
}

export function buildInvalidProblems(
  items: InvalidObjectInfo[],
  errors: CompileErrorInfo[],
): InvalidProblemSet {
  const byKey = new Map<string, { raw: CompileErrorInfo[]; cleaned: CompileErrorInfo[] | null }>();
  let lastSchema = "";
  let lastName = "";
  let lastType = "";
  let lastList: CompileErrorInfo[] | null = null;
  for (let i = 0; i < errors.length; i++) {
    const error = errors[i];
    if (
      lastList !== null &&
      error.schema === lastSchema &&
      error.name === lastName &&
      error.object_type === lastType
    ) {
      lastList.push(error);
      continue;
    }
    lastSchema = error.schema;
    lastName = error.name;
    lastType = error.object_type;
    const key = invalidKey(error.schema, error.name, error.object_type);
    const entry = byKey.get(key);
    if (entry) {
      entry.raw.push(error);
      lastList = entry.raw;
    } else {
      const raw = [error];
      byKey.set(key, { raw, cleaned: null });
      lastList = raw;
    }
  }
  let matched = 0;
  const problems = new Array<InvalidProblem>(items.length);
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    const key = invalidKey(item.schema, item.name, item.object_type);
    const entry = byKey.get(key);
    let list: CompileErrorInfo[];
    if (entry) {
      if (entry.cleaned === null) {
        entry.cleaned = withoutFollowUps(entry.raw);
        matched += entry.cleaned.length;
      }
      list = entry.cleaned;
    } else {
      list = [];
    }
    problems[i] = { item, errors: list };
  }
  const others: CompileErrorInfo[] = [];
  for (const entry of byKey.values()) {
    if (entry.cleaned !== null) continue;
    const cleaned = withoutFollowUps(entry.raw);
    for (let i = 0; i < cleaned.length; i++) others.push(cleaned[i]);
  }
  return { problems, others, matched };
}

export function invalidTypeLabels(items: InvalidObjectInfo[]): string[] {
  const seen = new Set<string>();
  for (let i = 0; i < items.length; i++) {
    seen.add(invalidTypeLabel(items[i].object_type));
  }
  return [...seen];
}

export function filterInvalidProblems(
  problems: InvalidProblem[],
  typeLabel: string | null,
  query: string,
): InvalidProblem[] {
  const needle = query.trim().toLowerCase();
  if (!typeLabel && !needle) return problems;
  const hasDot = needle.includes(".");
  const out: InvalidProblem[] = [];
  let cachedSchema = "";
  let cachedSchemaHit = false;
  let hasCachedSchema = false;
  for (let i = 0; i < problems.length; i++) {
    const problem = problems[i];
    const item = problem.item;
    if (typeLabel && invalidTypeLabel(item.object_type) !== typeLabel) continue;
    if (needle) {
      if (hasDot) {
        if (!`${item.schema}.${item.name}`.toLowerCase().includes(needle)) continue;
      } else if (!item.name.toLowerCase().includes(needle)) {
        if (!hasCachedSchema || item.schema !== cachedSchema) {
          cachedSchema = item.schema;
          cachedSchemaHit = cachedSchema.toLowerCase().includes(needle);
          hasCachedSchema = true;
        }
        if (!cachedSchemaHit) continue;
      }
    }
    out.push(problem);
  }
  return out;
}

export type InvalidOpenTarget =
  | { kind: "function" | "procedure"; schema: string; name: string; oid: string; line?: number }
  | { kind: "package"; schema: string; name: string; part: "spec" | "body"; line?: number }
  | { kind: "view"; schema: string; name: string }
  | null;

export function invalidOpenTarget(item: InvalidObjectInfo, line?: number): InvalidOpenTarget {
  const { schema, name, oid } = item;
  const at = line && line > 0 ? line : undefined;
  const t = item.object_type.toUpperCase();
  if (t === "FUNCTION" || t === "TRIGGER" || t === "TYPE" || t === "TYPE BODY")
    return { kind: "function", schema, name, oid, line: at };
  if (t === "PROCEDURE") return { kind: "procedure", schema, name, oid, line: at };
  if (t === "PACKAGE" || t === "PACKAGE BODY")
    return { kind: "package", schema, name, part: t === "PACKAGE" ? "spec" : "body", line: at };
  if (t === "VIEW") return { kind: "view", schema, name };
  return null;
}

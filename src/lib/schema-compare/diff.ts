import type { CatalogObject, CatalogObjectType, DatabaseKind } from "@/lib/db";
import type { CompareContext, DiffItem, DiffStatus, SchemaCompareOptions } from "./types";
import { TYPE_ORDER } from "./types";

export const CONTAINER_TYPES = new Set<CatalogObjectType>(["table", "materialized_view"]);
const CHILD_TYPES = new Set<CatalogObjectType>([
  "column",
  "constraint",
  "index",
  "trigger",
  "comment",
  "grant",
  "policy",
  "sequence",
]);
const ATTRIBUTE_TYPES = new Set<CatalogObjectType>(["table", "column", "sequence"]);
const STATUS_ATTRIBUTES = ["status"];

export const ATTRIBUTE_LABELS: Record<string, string> = {
  type: "Datentyp",
  nullable: "Nullable",
  default: "Default",
  virtual: "Virtuell",
  identity: "Identity",
  generated: "Generiert",
  collation: "Collation",
  start: "Startwert",
  current: "Aktueller Wert",
  increment: "Inkrement",
  min: "Minimum",
  max: "Maximum",
  cache: "Cache",
  cycle: "Zyklus",
  order: "Order",
  temporary: "Temporär",
  partitioned: "Partitionierung",
  partition_key: "Partitionsschlüssel",
  partition_of: "Partition von",
  organization: "Organisation",
  unlogged: "Unlogged",
  options: "Speicherparameter",
  status: "Status",
  owned_column: "Besitzer-Spalte",
  on_update: "ON UPDATE",
  tablespace: "Tablespace",
};

export const COLUMN_ORDER = "Spaltenreihenfolge";

const SETTING_CONTEXT = /\b(?:SET\s+(?:(?:LOCAL|SESSION)\s+)?|RESET\s+)$/i;
const TOKEN =
  /--[^\n]*|\/\*[\s\S]*?\*\/|"(?:[^"]|"")*"|[nN]?[qQ]'(?:\[[\s\S]*?\]|\{[\s\S]*?\}|\([\s\S]*?\)|<[\s\S]*?>|(\S)[\s\S]*?\1)'|[eE]'(?:[^'\\]|\\.|'')*'|'(?:[^']|'')*'/g;
const CANONICAL_TOKEN: Partial<Record<DatabaseKind, RegExp>> = {
  mysql:
    /--[^\n]*|#[^\n]*|\/\*[\s\S]*?\*\/|`(?:[^`]|``)*`|"(?:[^"\\]|\\[\s\S]|"")*"|'(?:[^'\\]|\\[\s\S]|'')*'/g,
  mssql: /--[^\n]*|\/\*[\s\S]*?\*\/|\[(?:[^\]]|\]\])*\]|"(?:[^"]|"")*"|[nN]?'(?:[^']|'')*'/g,
  postgres: new RegExp(
    `${TOKEN.source}|\\$(?!function\\$)([A-Za-z_]\\w*)?\\$[\\s\\S]*?\\$\\2\\$`,
    "g",
  ),
};
const SQL_TEXT =
  /\b(?:select|from|join|into|update|delete|insert|table|view|truncate|call|execute|alter|drop|create|merge|references)\b/i;

const KEYWORDS = new Set(
  (
    "access add all alter and any as asc between by case cast check column comment connect constraint " +
    "create cross current current_date current_role current_schema current_time current_timestamp " +
    "current_user date default delete desc distinct drop else end exists false fetch for foreign from " +
    "full grant group having identity in index inner insert intersect interval into is join key left " +
    "level like limit localtime localtimestamp minus natural not null offset on or order outer primary " +
    "references right rowid rownum select session_user set some sysdate systimestamp table then time " +
    "timestamp to trigger true uid union unique update user using values view when where with"
  ).split(" "),
);

const ORACLE_PLAIN_RE = /^[A-Z][A-Z0-9_$#]*$/;
const POSTGRES_PLAIN_RE = /^[a-z_][a-z0-9_$]*$/;
const GENERIC_PLAIN_RE = /^[A-Za-z_][A-Za-z0-9_$]*$/;
const REGEXP_ESCAPE_RE = /[.*+?^${}()|[\]\\]/g;
const BACKTICK_RE = /`/g;
const RBRACKET_RE = /]/g;
const DQUOTE_RE = /"/g;
const REG_CAST_RE = /^\s*::\s*reg/i;
const TO_REG_RE = /\bto_reg\w*\s*\(\s*$/i;
const CRLF_RE = /\r\n?/g;
const LINE_TRIM_END_RE = /[^\S\n]+$/gm;
const TRAILING_DELIM_RE = /[;\s/]+$/;
const TS_PREC_RE = /\b(timestamp|datetime2|datetimeoffset|time)\s*\(\s*\d+\s*\)/gi;
const LEN_SEM_RE = /\(\s*(\d+)\s+(?:byte|char)\s*\)/gi;
const WS_RE = /\s+/g;
const CANONICAL_SPECIAL_RE = /[-/"'`#[$]/;
const UNESCAPE_PAIR_RE = /""|``|]]/g;
const SPECIAL_QUOTE_PREFIX_RE = /[qQeE]'/;
const SAFE_NO_DOT_SQUOTE_PREFIX_RE = /^(?:[^'"]+|"[^'"]*"|'[^'.]*')*/g;

function plainIdentifier(name: string, kind: DatabaseKind): boolean {
  if (kind === "oracle") return ORACLE_PLAIN_RE.test(name);
  if (kind === "postgres") return POSTGRES_PLAIN_RE.test(name);
  return GENERIC_PLAIN_RE.test(name);
}

function escapeRegExp(value: string): string {
  return value.replace(REGEXP_ESCAPE_RE, "\\$&");
}

export function quoteName(name: string, kind?: DatabaseKind | null): string {
  if (kind === "mysql")
    return name.includes("`") ? `\`${name.replace(BACKTICK_RE, "``")}\`` : `\`${name}\``;
  if (kind === "mssql")
    return name.includes("]") ? `[${name.replace(RBRACKET_RE, "]]")}]` : `[${name}]`;
  return name.includes('"') ? `"${name.replace(DQUOTE_RE, '""')}"` : `"${name}"`;
}

interface RequalifyPlan {
  from: string;
  quotedFrom: string;
  quotedTo: string;
  quotedFromRe: RegExp;
  quotedToHasDollar: boolean;
  plainFrom: boolean;
  bareTo: string;
  qualifierRe: RegExp;
  mentionRe: RegExp | null;
  minLiteralLen: number;
}

const requalifyPlans = new Map<string, RequalifyPlan>();

function getRequalifyPlan(from: string, to: string, kind: DatabaseKind): RequalifyPlan {
  const key = `${kind}\0${from}\0${to}`;
  let plan = requalifyPlans.get(key);
  if (!plan) {
    if (requalifyPlans.size >= 64) requalifyPlans.clear();
    const escapedFrom = escapeRegExp(from);
    const quotedFrom = `${quoteName(from, kind)}.`;
    const quotedTo = `${quoteName(to, kind)}.`;
    const plainFrom = plainIdentifier(from, kind);
    const bareTo = plainIdentifier(to, kind) ? `${to}.` : quotedTo;
    const alwaysMention = from.includes('"') || from.includes("`") || from.includes("]");
    plan = {
      from,
      quotedFrom,
      quotedTo,
      quotedFromRe: new RegExp(escapeRegExp(quotedFrom), "g"),
      quotedToHasDollar: quotedTo.includes("$"),
      plainFrom,
      bareTo,
      qualifierRe: new RegExp(`(^|[^\\w$#."\`\\[\\]])${escapedFrom}\\.`, "gi"),
      mentionRe: alwaysMention ? null : new RegExp(`${escapedFrom}["\`\\]]?\\.`, "i"),
      minLiteralLen: from.length + 3,
    };
    requalifyPlans.set(key, plan);
  }
  return plan;
}

function hasSchemaMentionPlan(sql: string, plan: RequalifyPlan): boolean {
  return plan.mentionRe === null || plan.mentionRe.test(sql);
}

function requalifyCodePlan(sql: string, plan: RequalifyPlan, kind: DatabaseKind): string {
  let out = sql.includes(plan.quotedFrom)
    ? plan.quotedToHasDollar
      ? sql.split(plan.quotedFrom).join(plan.quotedTo)
      : sql.replace(plan.quotedFromRe, plan.quotedTo)
    : sql;
  if (plan.plainFrom && hasSchemaMentionPlan(out, plan)) {
    const bareTo = plan.bareTo;
    out = out.replace(plan.qualifierRe, (match, before: string, offset: number, text: string) =>
      kind === "postgres" &&
      SETTING_CONTEXT.test(text.slice(Math.max(0, offset - 40), offset + before.length))
        ? match
        : `${before}${bareTo}`,
    );
  }
  return out;
}

function isUnicodeSpace(code: number): boolean {
  if (code <= 32) return code === 32 || (code >= 9 && code <= 13);
  if (code < 128) return false;
  return (
    code === 0xa0 ||
    code === 0x1680 ||
    (code >= 0x2000 && code <= 0x200a) ||
    code === 0x2028 ||
    code === 0x2029 ||
    code === 0x202f ||
    code === 0x205f ||
    code === 0x3000 ||
    code === 0xfeff
  );
}

export function requalify(sql: string, from: string, to: string, kind: DatabaseKind): string {
  if (!from || from === to || !sql.includes(".")) return sql;
  const plan = getRequalifyPlan(from, to, kind);
  if (!hasSchemaMentionPlan(sql, plan)) return sql;
  if (!sql.includes("'")) return requalifyCodePlan(sql, plan, kind);
  let scanStart = 0;
  if (
    sql.length >= 256 &&
    !sql.includes("--") &&
    !sql.includes("/*") &&
    !SPECIAL_QUOTE_PREFIX_RE.test(sql)
  ) {
    SAFE_NO_DOT_SQUOTE_PREFIX_RE.lastIndex = 0;
    SAFE_NO_DOT_SQUOTE_PREFIX_RE.test(sql);
    const reached = SAFE_NO_DOT_SQUOTE_PREFIX_RE.lastIndex;
    if (reached === sql.length) return requalifyCodePlan(sql, plan, kind);
    scanStart = reached;
  }
  let out = "";
  let code = 0;
  const len = sql.length;
  const minLiteralLen = plan.minLiteralLen;
  let lastTokenEnd = scanStart;
  for (let i = scanStart; i < len; ) {
    const c = sql.charCodeAt(i);
    if (c > 47) {
      i++;
      continue;
    }
    if (c === 34) {
      let j = i + 1;
      let closed = -1;
      while (j < len) {
        const next = sql.indexOf('"', j);
        if (next === -1) break;
        if (sql.charCodeAt(next + 1) === 34) {
          j = next + 2;
          continue;
        }
        closed = next + 1;
        break;
      }
      if (closed !== -1) {
        i = closed;
        lastTokenEnd = closed;
      } else {
        i++;
      }
      continue;
    }
    if (c === 45 && sql.charCodeAt(i + 1) === 45) {
      const nl = sql.indexOf("\n", i + 2);
      const end = nl === -1 ? len : nl;
      lastTokenEnd = end;
      i = nl === -1 ? len : nl + 1;
      continue;
    }
    if (c === 47 && sql.charCodeAt(i + 1) === 42) {
      const close = sql.indexOf("*/", i + 2);
      if (close !== -1) {
        i = close + 2;
        lastTokenEnd = i;
      } else {
        i++;
      }
      continue;
    }
    if (c === 39) {
      let start = i;
      let end = -1;
      if (i > lastTokenEnd) {
        const prev = sql.charCodeAt(i - 1);
        if (prev === 113 || prev === 81) {
          if (i + 1 < len) {
            const delim = sql.charCodeAt(i + 1);
            if (!isUnicodeSpace(delim)) {
              const closeDelim =
                delim === 91
                  ? 93
                  : delim === 123
                    ? 125
                    : delim === 40
                      ? 41
                      : delim === 60
                        ? 62
                        : delim;
              const closeIdx = sql.indexOf(`${String.fromCharCode(closeDelim)}'`, i + 2);
              if (closeIdx !== -1) {
                const p2 = i - 2 >= lastTokenEnd ? sql.charCodeAt(i - 2) : 0;
                start = p2 === 110 || p2 === 78 ? i - 2 : i - 1;
                end = closeIdx + 2;
              }
            }
          }
        } else if (prev === 101 || prev === 69) {
          let j = i + 1;
          while (j < len) {
            const ch = sql.charCodeAt(j);
            if (ch === 92) {
              if (j + 1 < len) {
                const esc = sql.charCodeAt(j + 1);
                if (esc !== 10 && esc !== 13 && esc !== 0x2028 && esc !== 0x2029) {
                  j += 2;
                  continue;
                }
              }
              break;
            }
            if (ch === 39) {
              if (sql.charCodeAt(j + 1) === 39) {
                j += 2;
                continue;
              }
              start = i - 1;
              end = j + 1;
              break;
            }
            j++;
          }
        }
      }
      if (end === -1) {
        let j = i + 1;
        while (j < len) {
          const next = sql.indexOf("'", j);
          if (next === -1) break;
          if (sql.charCodeAt(next + 1) === 39) {
            j = next + 2;
            continue;
          }
          end = next + 1;
          break;
        }
      }
      if (end === -1) {
        i++;
        continue;
      }
      i = end;
      lastTokenEnd = end;
      if (end - start >= minLiteralLen) {
        const dot = sql.indexOf(".", start);
        if (dot !== -1 && dot < end) {
          const token = sql.slice(start, end);
          if (hasSchemaMentionPlan(token, plan)) {
            const rewrite =
              SQL_TEXT.test(token) ||
              REG_CAST_RE.test(sql.slice(end, end + 12)) ||
              TO_REG_RE.test(sql.slice(Math.max(0, start - 30), start));
            out += requalifyCodePlan(sql.slice(code, start), plan, kind);
            out += rewrite ? requalifyCodePlan(token, plan, kind) : token;
            code = end;
          }
        }
      }
      continue;
    }
    i++;
  }
  return code === 0
    ? requalifyCodePlan(sql, plan, kind)
    : out + requalifyCodePlan(sql.slice(code), plan, kind);
}

function requalifyObject(
  object: CatalogObject,
  from: string,
  to: string,
  kind: DatabaseKind,
): CatalogObject {
  if (!from || from === to) return object;
  let attrs = object.attributes;
  let attrsChanged = false;
  for (const key in attrs) {
    const value = attrs[key];
    const next = requalify(value, from, to, kind);
    if (next !== value) {
      if (!attrsChanged) {
        attrs = { ...attrs };
        attrsChanged = true;
      }
      attrs[key] = next;
    }
  }
  const routine = object.object_type === "function" || object.object_type === "procedure";
  const nextName = routine ? requalify(object.name, from, to, kind) : object.name;
  const nextDdl = requalify(object.ddl, from, to, kind);
  let nextDeps = object.depends_on;
  let depsChanged = false;
  if (nextDeps) {
    for (let i = 0; i < nextDeps.length; i++) {
      const dep = nextDeps[i];
      const nextDep = requalify(dep, from, to, kind);
      if (nextDep !== dep) {
        if (!depsChanged) {
          nextDeps = nextDeps.slice();
          depsChanged = true;
        }
        nextDeps[i] = nextDep;
      }
    }
  }
  if (!attrsChanged && nextName === object.name && nextDdl === object.ddl && !depsChanged)
    return object;
  return {
    ...object,
    name: nextName,
    ddl: nextDdl,
    attributes: attrs,
    ...(nextDeps ? { depends_on: nextDeps } : {}),
  };
}

const TRIGGER_HEADER = /^CREATE\s+(?:OR\s+REPLACE\s+)?(?:(?:NON)?EDITIONABLE\s+)?TRIGGER\b/i;
const TRIGGER_OWN_TABLE = /(\bON\s+)(?:"§"|§)\s*\.\s*/i;

export function canonical(
  text: string,
  schema: string,
  kind: DatabaseKind,
  options: SchemaCompareOptions,
): string {
  const raw = requalify(text, schema, "§", kind);
  let cleaned: string;
  if (raw.includes("\n") || raw.includes("\r")) {
    const lf = raw.includes("\r") ? raw.replace(CRLF_RE, "\n") : raw;
    cleaned = lf.replace(LINE_TRIM_END_RE, "").trim().replace(TRAILING_DELIM_RE, "");
  } else {
    cleaned = raw.trim().replace(TRAILING_DELIM_RE, "");
  }
  const out =
    kind === "oracle" && TRIGGER_HEADER.test(cleaned)
      ? cleaned.replace(TRIGGER_OWN_TABLE, "$1")
      : cleaned;
  if (
    !options.ignoreWhitespace &&
    !options.ignoreCase &&
    !options.ignoreComments &&
    !options.ignoreQuotes &&
    !options.ignoreTimestampPrecision &&
    !options.ignoreLengthSemantics
  )
    return out;
  const normalize = (code: string, identifier = false) => {
    let value = code;
    if (!identifier && options.ignoreTimestampPrecision) value = value.replace(TS_PREC_RE, "$1");
    if (!identifier && options.ignoreLengthSemantics) value = value.replace(LEN_SEM_RE, "($1)");
    if (options.ignoreWhitespace && !identifier) value = value.replace(WS_RE, " ");
    if (options.ignoreCase) value = value.toLowerCase();
    return value;
  };
  if (!CANONICAL_SPECIAL_RE.test(out)) {
    const plain = normalize(out);
    return options.ignoreComments ? plain.trim() : plain;
  }
  let result = "";
  let pending = "";
  let code = 0;
  const tokenRe = CANONICAL_TOKEN[kind] ?? TOKEN;
  tokenRe.lastIndex = 0;
  for (let match = tokenRe.exec(out); match !== null; match = tokenRe.exec(out)) {
    const token = match[0];
    const start = match.index;
    pending += out.slice(code, start);
    code = start + token.length;
    const c0 = token.charCodeAt(0);
    if (
      (c0 === 45 && token.charCodeAt(1) === 45) ||
      (c0 === 47 && token.charCodeAt(1) === 42) ||
      c0 === 35
    ) {
      if (options.ignoreComments) pending += " ";
      else {
        result += normalize(pending) + normalize(token);
        pending = "";
      }
      continue;
    }
    if ((c0 === 96 || c0 === 91 || c0 === 34) && !(kind === "mysql" && c0 === 34)) {
      const name = token.slice(1, -1).replace(UNESCAPE_PAIR_RE, (pair) => pair[0]);
      if (options.ignoreQuotes && plainIdentifier(name, kind) && !KEYWORDS.has(name.toLowerCase()))
        pending += name;
      else {
        result += normalize(pending) + normalize(token, true);
        pending = "";
      }
      continue;
    }
    result += normalize(pending) + token;
    pending = "";
  }
  result += normalize(pending + out.slice(code));
  return options.ignoreComments ? result.trim() : result;
}

const NULL_DEFAULT = /^\(*\s*null\s*(?:::\s*[\w\s."[\]]+)?\)*$/i;

export function attributeValue(object: CatalogObject, key: string, context: CompareContext) {
  const value = object.attributes[key];
  if (value === undefined) return "";
  const { options } = context;
  if (key === "current" && options.ignoreSequenceValues) return "";
  if (key === "tablespace" && options.ignoreTablespace) return "";
  if (key === "default" && options.ignoreDefaultNull && NULL_DEFAULT.test(value)) return "";
  return canonical(value, context.targetSchema, context.kind, options);
}

const ATTRIBUTE_ORDER = Object.keys(ATTRIBUTE_LABELS);
const ATTRIBUTE_RANK = new Map(ATTRIBUTE_ORDER.map((key, index) => [key, index]));

function attributeRank(key: string): number {
  return ATTRIBUTE_RANK.get(key) ?? ATTRIBUTE_ORDER.length;
}

function differingAttributes(
  source: CatalogObject,
  target: CatalogObject,
  context: CompareContext,
  canonicalMemo?: Map<string, string>,
): string[] {
  const sAttrs = source.attributes;
  const tAttrs = target.attributes;
  const diff: string[] = [];
  const check = (key: string) => {
    const sv = sAttrs[key];
    const tv = tAttrs[key];
    if (sv === tv) return;
    if (canonicalMemo) {
      const sa = attributeValueMemo(sv, key, context, canonicalMemo);
      const ta = attributeValueMemo(tv, key, context, canonicalMemo);
      if (sa !== ta) diff.push(key);
    } else if (attributeValue(source, key, context) !== attributeValue(target, key, context)) {
      diff.push(key);
    }
  };
  for (const key in sAttrs) check(key);
  for (const key in tAttrs) {
    if (!(key in sAttrs)) check(key);
  }
  if (diff.length > 1)
    diff.sort((x, y) => attributeRank(x) - attributeRank(y) || x.localeCompare(y));
  return diff;
}

function attributeValueMemo(
  value: string | undefined,
  key: string,
  context: CompareContext,
  memo: Map<string, string>,
): string {
  if (value === undefined) return "";
  const { options } = context;
  if (key === "current" && options.ignoreSequenceValues) return "";
  if (key === "tablespace" && options.ignoreTablespace) return "";
  if (key === "default" && options.ignoreDefaultNull && NULL_DEFAULT.test(value)) return "";
  let cached = memo.get(value);
  if (cached === undefined) {
    cached = canonical(value, context.targetSchema, context.kind, options);
    if (value.length <= 512) memo.set(value, cached);
  }
  return cached;
}

function definitionOf(object: CatalogObject): string {
  if (object.object_type === "constraint" || object.object_type === "index")
    return object.attributes.definition ?? object.ddl;
  return object.ddl;
}

export function differences(
  source: CatalogObject,
  target: CatalogObject,
  context: CompareContext,
  canonicalMemo?: Map<string, string>,
): string[] {
  if (ATTRIBUTE_TYPES.has(source.object_type)) {
    const keys = differingAttributes(source, target, context, canonicalMemo);
    if (keys.length === 0) return keys;
    return keys.map((key) => ATTRIBUTE_LABELS[key] ?? key);
  }
  const out: string[] = [];
  const sDef = definitionOf(source);
  const tDef = definitionOf(target);
  if (sDef !== tDef) {
    const sc = canonical(sDef, context.targetSchema, context.kind, context.options);
    const tc = canonical(tDef, context.targetSchema, context.kind, context.options);
    if (sc !== tc) out.push("Definition");
  }
  for (const key of STATUS_ATTRIBUTES)
    if ((source.attributes[key] ?? "") !== (target.attributes[key] ?? ""))
      out.push(ATTRIBUTE_LABELS[key] ?? key);
  if (
    !context.options.ignoreTablespace &&
    (source.attributes.tablespace ?? "") !== (target.attributes.tablespace ?? "")
  )
    out.push(ATTRIBUTE_LABELS.tablespace);
  return out;
}

function objectKeyWithMemo(
  object: CatalogObject,
  context: CompareContext,
  memo: Map<string, string>,
): string {
  const base = `${object.object_type}|${object.parent ?? ""}|`;
  const def = object.attributes.definition;
  if (
    def &&
    ((context.options.ignoreSystemNames && object.attributes.generated === "YES") ||
      (context.options.ignoreConstraintNames && object.object_type === "constraint"))
  ) {
    let norm = memo.get(def);
    if (norm === undefined) {
      norm = canonical(def, context.targetSchema, context.kind, context.options);
      if (def.length <= 512) memo.set(def, norm);
    }
    return `${base}#${norm}`;
  }
  return `${base}${object.name}`;
}

export function objectKey(object: CatalogObject, context: CompareContext): string {
  const base = `${object.object_type}|${object.parent ?? ""}|`;
  if (
    object.attributes.definition &&
    ((context.options.ignoreSystemNames && object.attributes.generated === "YES") ||
      (context.options.ignoreConstraintNames && object.object_type === "constraint"))
  )
    return `${base}#${canonical(object.attributes.definition, context.targetSchema, context.kind, context.options)}`;
  return `${base}${object.name}`;
}

export function excludePattern(patterns: string): RegExp | null {
  const parts = patterns
    .split(/[,;\n]/)
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) =>
      part.replace(/\\([\s\S])|(%)|(_)|([\s\S])/g, (_, escaped, any, one, plain) =>
        any ? "[\\s\\S]*" : one ? "[\\s\\S]" : escapeRegExp(escaped ?? plain),
      ),
    );
  return parts.length > 0 ? new RegExp(`^(?:${parts.join("|")})$`, "i") : null;
}

export function limitDifferences(
  items: DiffItem[],
  limit: number,
): { items: DiffItem[]; omitted: number } {
  if (!limit || limit <= 0) return { items, omitted: 0 };
  let shown = 0;
  let omitted = 0;
  const kept = items.filter((item) => {
    if (item.status === "identical") return true;
    if (shown < limit) {
      shown++;
      return true;
    }
    omitted++;
    return false;
  });
  return { items: kept, omitted };
}

const TYPE_RANK = new Map(TYPE_ORDER.map((type, index) => [type, index]));
const compareText: (a: string, b: string) => number =
  typeof Intl !== "undefined" && typeof Intl.Collator === "function"
    ? new Intl.Collator().compare
    : (a, b) => a.localeCompare(b);

function typeRank(type: CatalogObjectType): number {
  return TYPE_RANK.get(type) ?? -1;
}

export function compareCatalogs(
  source: CatalogObject[],
  target: CatalogObject[],
  context: CompareContext,
): DiffItem[] {
  const pattern = excludePattern(context.options.excludePatterns ?? "");
  const trackColumns = !context.options.ignoreColumnOrder;
  const src: CatalogObject[] = [];
  const sourceContainers = new Set<string>();
  const sourceChildren = new Map<string, CatalogObject[]>();
  const sourceColumns = new Map<string, string[]>();
  for (let i = 0; i < source.length; i++) {
    const raw = source[i];
    if (pattern?.test(raw.parent ?? raw.name)) continue;
    const object = requalifyObject(raw, context.sourceSchema, context.targetSchema, context.kind);
    src.push(object);
    if (CONTAINER_TYPES.has(object.object_type)) sourceContainers.add(object.name);
    const parent = object.parent;
    if (parent) {
      if (CHILD_TYPES.has(object.object_type)) {
        let list = sourceChildren.get(parent);
        if (!list) {
          list = [];
          sourceChildren.set(parent, list);
        }
        list.push(object);
      }
      if (trackColumns && object.object_type === "column") {
        let cols = sourceColumns.get(parent);
        if (!cols) {
          cols = [];
          sourceColumns.set(parent, cols);
        }
        cols.push(object.name);
      }
    }
  }

  const tgt: CatalogObject[] = [];
  const targetContainers = new Set<string>();
  const targetColumns = new Map<string, string[]>();
  for (let i = 0; i < target.length; i++) {
    const object = target[i];
    if (pattern?.test(object.parent ?? object.name)) continue;
    tgt.push(object);
    if (CONTAINER_TYPES.has(object.object_type)) targetContainers.add(object.name);
    if (trackColumns && object.object_type === "column" && object.parent) {
      let cols = targetColumns.get(object.parent);
      if (!cols) {
        cols = [];
        targetColumns.set(object.parent, cols);
      }
      cols.push(object.name);
    }
  }

  const onlySource = new Set<string>();
  for (const name of sourceContainers) if (!targetContainers.has(name)) onlySource.add(name);
  const onlyTarget = new Set<string>();
  for (const name of targetContainers) if (!sourceContainers.has(name)) onlyTarget.add(name);

  const canonicalMemo = new Map<string, string>();
  const children = new Map<string, CatalogObject[]>();
  const index = (list: CatalogObject[], side: "s" | "t", exclusive: Set<string>) => {
    const map = new Map<string, CatalogObject>();
    const hasExclusive = exclusive.size > 0;
    for (let i = 0; i < list.length; i++) {
      const object = list[i];
      if (
        hasExclusive &&
        object.parent &&
        CHILD_TYPES.has(object.object_type) &&
        exclusive.has(object.parent)
      ) {
        const key = `${side}|${object.parent}`;
        let group = children.get(key);
        if (!group) {
          group = [];
          children.set(key, group);
        }
        group.push(object);
        continue;
      }
      let key = objectKeyWithMemo(object, context, canonicalMemo);
      while (map.has(key)) key = `${key}~`;
      map.set(key, object);
    }
    return map;
  };
  const left = index(src, "s", onlySource);
  const right = index(tgt, "t", onlyTarget);
  const reordered = (table: string) => {
    const a = sourceColumns.get(table);
    const b = targetColumns.get(table);
    if (!a || !b) return false;
    if (a.length === b.length) {
      let same = true;
      for (let i = 0; i < a.length; i++) {
        if (a[i] !== b[i]) {
          same = false;
          break;
        }
      }
      if (same) return false;
    }
    const bSet = new Set(b);
    const aSet = new Set(a);
    let ai = 0;
    let bi = 0;
    while (true) {
      while (ai < a.length && !bSet.has(a[ai])) ai++;
      while (bi < b.length && !aSet.has(b[bi])) bi++;
      if (ai >= a.length && bi >= b.length) return false;
      if (ai >= a.length || bi >= b.length || a[ai] !== b[bi]) return true;
      ai++;
      bi++;
    }
  };
  const buckets = new Map<number, DiffItem[]>();
  const pushItem = (key: string, a: CatalogObject | null, b: CatalogObject | null) => {
    const base = (a ?? b) as CatalogObject;
    let status: DiffStatus = a ? "only_source" : "only_target";
    let differsBy: string[] = [];
    if (a && b) {
      differsBy = differences(a, b, context, canonicalMemo);
      if (base.object_type === "table" && trackColumns && reordered(base.name))
        differsBy.push(COLUMN_ORDER);
      status = differsBy.length > 0 ? "different" : "identical";
    }
    let related: CatalogObject[] = [];
    if (CONTAINER_TYPES.has(base.object_type)) {
      if (status === "only_source") related = children.get(`s|${base.name}`) ?? [];
      else if (status === "only_target") related = children.get(`t|${base.name}`) ?? [];
      else related = sourceChildren.get(base.name) ?? [];
    }
    const rank = typeRank(base.object_type);
    let bucket = buckets.get(rank);
    if (!bucket) {
      bucket = [];
      buckets.set(rank, bucket);
    }
    bucket.push({
      key,
      type: base.object_type,
      name: base.name,
      parent: base.parent,
      status,
      source: a,
      target: b,
      differsBy,
      children: related,
    });
  };
  for (const [key, a] of left) pushItem(key, a, right.get(key) ?? null);
  for (const [key, b] of right) if (!left.has(key)) pushItem(key, null, b);

  const ranks = [...buckets.keys()].sort((a, b) => a - b);
  const parentOrder = new Map<string, number>();
  const allParents: string[] = [];
  for (const rank of ranks) {
    const bucket = buckets.get(rank) as DiffItem[];
    for (let i = 0; i < bucket.length; i++) {
      const parent = bucket[i].parent;
      if (parent !== null && !parentOrder.has(parent)) {
        parentOrder.set(parent, 0);
        allParents.push(parent);
      }
    }
  }
  if (allParents.length > 0) {
    if (!parentOrder.has("")) {
      parentOrder.set("", 0);
      allParents.push("");
    }
    allParents.sort(compareText);
    for (let i = 0; i < allParents.length; i++) parentOrder.set(allParents[i], i);
  }
  const items: DiffItem[] = [];
  const sortByName = (a: DiffItem, b: DiffItem) => compareText(a.name, b.name);
  for (const rank of ranks) {
    const bucket = buckets.get(rank) as DiffItem[];
    let hasParent = false;
    for (let i = 0; i < bucket.length; i++) {
      if (bucket[i].parent !== null) {
        hasParent = true;
        break;
      }
    }
    if (!hasParent) {
      bucket.sort(sortByName);
      for (let i = 0; i < bucket.length; i++) items.push(bucket[i]);
    } else {
      const byParent = new Map<number, DiffItem[]>();
      for (let i = 0; i < bucket.length; i++) {
        const item = bucket[i];
        const pRank = parentOrder.get(item.parent ?? "") ?? 0;
        let group = byParent.get(pRank);
        if (!group) {
          group = [];
          byParent.set(pRank, group);
        }
        group.push(item);
      }
      const pRanks = [...byParent.keys()].sort((a, b) => a - b);
      for (let i = 0; i < pRanks.length; i++) {
        const group = byParent.get(pRanks[i]) as DiffItem[];
        if (group.length > 1) group.sort(sortByName);
        for (let j = 0; j < group.length; j++) items.push(group[j]);
      }
    }
  }
  return items;
}

export function defaultSelection(items: DiffItem[]): Record<string, boolean> {
  const selection: Record<string, boolean> = {};
  for (const item of items)
    if ((item.status === "only_source" || item.status === "different") && !item.blocked)
      selection[item.key] = true;
  return selection;
}

export function renameCandidates(items: DiffItem[], item: DiffItem): DiffItem[] {
  if (item.type !== "column" || (item.status !== "only_source" && item.status !== "only_target"))
    return [];
  const wanted = item.status === "only_source" ? "only_target" : "only_source";
  const type = (entry: DiffItem) => (entry.source ?? entry.target)?.attributes.type ?? "";
  return items.filter(
    (other) =>
      other.type === "column" &&
      other.status === wanted &&
      other.parent === item.parent &&
      type(other) === type(item),
  );
}

export function markMissingTablespaces(items: DiffItem[], available: ReadonlySet<string>): void {
  for (const item of items) {
    if (!item.source) continue;
    const creates =
      (item.status === "only_source" && (item.type === "table" || item.type === "index")) ||
      (item.status === "different" && item.type === "index");
    if (!creates) continue;
    const missing = [item.source, ...item.children]
      .map((object) => object.attributes.tablespace)
      .filter((name): name is string => Boolean(name) && !available.has(name as string));
    if (missing.length > 0)
      item.blocked = `Tablespace ${[...new Set(missing)].join(", ")} fehlt im Ziel oder ist dort nicht nutzbar`;
  }
}

export function detailText(item: DiffItem, side: "source" | "target", items: DiffItem[]): string {
  const object = side === "source" ? item.source : item.target;
  if (!object) return "";
  if (item.type === "column" || item.type === "sequence") {
    const attributes = Object.entries(object.attributes)
      .map(([key, value]) => `-- ${ATTRIBUTE_LABELS[key] ?? key}: ${value}`)
      .join("\n");
    return `${object.ddl}\n\n${attributes}`;
  }
  let related: CatalogObject[] = [];
  if (CONTAINER_TYPES.has(item.type))
    related =
      item.status === "only_source" || item.status === "only_target"
        ? item.children
        : items
            .filter((other) => other.parent === item.name && CHILD_TYPES.has(other.type))
            .map((other) => (side === "source" ? other.source : other.target))
            .filter((child): child is CatalogObject => child !== null);
  const parts = [
    object.ddl,
    ...related.filter((child) => child.object_type !== "column").map((child) => child.ddl),
  ];
  if (object.attributes.status === "DISABLED") parts.push("-- Status: DISABLED");
  return parts.join("\n\n");
}

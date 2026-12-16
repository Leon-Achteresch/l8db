import {
  type FilterKind,
  filterOperatorsForKind,
  operatorNeedsValue,
  parseFilterList,
} from "./operators";
import {
  isValidCalendarDate,
  nextCalendarDay,
  oracleMoment,
  quoteLike,
  quoteLiteral,
  quoteString,
  textMatch,
} from "./quote";

const TIMESTAMP_OR_DATETIME = /timestamp|datetime/;
const ISO_DAY = /^(\d{4})-(\d{2})-(\d{2})$/;

function dayRange(
  value: string,
  kind?: FilterKind,
  dataType?: string,
): { start: string; end: string } | null {
  const type = dataType ? dataType.toLowerCase().trim() : "";
  const isTimestamp = TIMESTAMP_OR_DATETIME.test(type);
  const isOracleDate = kind === "oracle" && type === "date";
  if (!isTimestamp && !isOracleDate) return null;
  if (kind === "oracle") {
    const moment = oracleMoment(value);
    if (!moment || moment.time) return null;
    const endDay = nextCalendarDay(moment.year, moment.month, moment.date);
    return { start: `DATE '${moment.day}'`, end: `DATE '${endDay}'` };
  }
  const day = value.trim();
  const match = ISO_DAY.exec(day);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const date = Number(match[3]);
  if (!isValidCalendarDate(year, month, date)) return null;
  const endDay = nextCalendarDay(year, month, date);
  return {
    start: quoteLiteral(day, kind, dataType),
    end: quoteLiteral(endDay, kind, dataType),
  };
}

export function compileConditionExpression(
  columnExpression: string,
  operator: string,
  value: string,
  kind?: FilterKind,
  dataType?: string,
): string | null {
  if (kind === "mongodb" || kind === "redis") return null;
  const ops = filterOperatorsForKind(kind);
  let supported = false;
  for (let i = 0; i < ops.length; i++) {
    if (ops[i].key === operator) {
      supported = true;
      break;
    }
  }
  if (!supported) return null;
  if (operatorNeedsValue(operator) && value.trim() === "") return null;
  if (kind === "dynamodb" && (operator === "contains" || operator === "startsWith"))
    return `${operator === "contains" ? "contains" : "begins_with"}(${columnExpression}, ${quoteString(value, kind)})`;
  if (operator === "eq" || operator === "neq" || operator === "gt" || operator === "lte") {
    const rangeBounds = dayRange(value, kind, dataType);
    if (rangeBounds) {
      const before = `${columnExpression} < ${rangeBounds.end}`;
      const after = `${columnExpression} >= ${rangeBounds.end}`;
      if (operator === "gt") return after;
      if (operator === "lte") return before;
      if (operator === "neq") return `(${columnExpression} < ${rangeBounds.start} OR ${after})`;
      const range = `${columnExpression} >= ${rangeBounds.start} AND ${before}`;
      return kind === "cassandra" ? range : `(${range})`;
    }
  }
  switch (operator) {
    case "in":
    case "notIn": {
      const values = parseFilterList(value);
      if (values.length === 0) return null;
      const sqlOperator = operator === "in" ? "IN" : "NOT IN";
      const clauses: string[] = [];
      const chunkSize = kind === "oracle" ? 1000 : values.length;
      for (let offset = 0; offset < values.length; offset += chunkSize) {
        const end = Math.min(values.length, offset + chunkSize);
        const literals = new Array<string>(end - offset);
        for (let i = offset; i < end; i++) {
          literals[i - offset] = quoteLiteral(values[i], kind, dataType);
        }
        clauses.push(`${columnExpression} ${sqlOperator} (${literals.join(", ")})`);
      }
      return clauses.length === 1
        ? clauses[0]
        : `(${clauses.join(operator === "in" ? " OR " : " AND ")})`;
    }
    case "eq":
      return `${columnExpression} = ${quoteLiteral(value, kind, dataType)}`;
    case "neq":
      return `${columnExpression} <> ${quoteLiteral(value, kind, dataType)}`;
    case "gt":
      return `${columnExpression} > ${quoteLiteral(value, kind, dataType)}`;
    case "gte":
      return `${columnExpression} >= ${quoteLiteral(value, kind, dataType)}`;
    case "lt":
      return `${columnExpression} < ${quoteLiteral(value, kind, dataType)}`;
    case "lte":
      return `${columnExpression} <= ${quoteLiteral(value, kind, dataType)}`;
    case "contains":
      return textMatch(columnExpression, `%${quoteLike(value, kind)}%`, kind);
    case "startsWith":
      return textMatch(columnExpression, `${quoteLike(value, kind)}%`, kind);
    case "endsWith":
      return textMatch(columnExpression, `%${quoteLike(value, kind)}`, kind);
    case "isNull":
      return `${columnExpression} IS NULL`;
    case "isNotNull":
      return `${columnExpression} IS NOT NULL`;
    default:
      return null;
  }
}

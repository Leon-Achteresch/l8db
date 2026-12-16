export type NumberDisplayOptions = {
  mode: "raw" | "grouped";
  minimumFractionDigits: 0 | 2 | 4;
};

export const RAW_NUMBER_DISPLAY: NumberDisplayOptions = { mode: "raw", minimumFractionDigits: 0 };
export const MAX_NUMBER_DISPLAY_CHARACTERS = 4_096;

export function normalizeNumberDisplay(value: unknown): NumberDisplayOptions {
  const saved = value as Partial<NumberDisplayOptions> | null | undefined;
  return {
    mode: saved?.mode === "grouped" ? "grouped" : "raw",
    minimumFractionDigits:
      saved?.minimumFractionDigits === 2 || saved?.minimumFractionDigits === 4
        ? saved.minimumFractionDigits
        : 0,
  };
}

const WRAPPED_TYPE = /^(?:nullable|lowcardinality)\((.*)\)$/;
const NUMERIC_TYPE =
  /^(?:u?int(?:eger|8|16|32|64|128|256)?|int2|int4|smallint|bigint|tinyint|mediumint|smallserial|serial|bigserial|float(?:4|8|32|64)?|real|double(?: precision)?|binary_float|binary_double|dec(?:imal)?(?:32|64|128|256)?|numeric|number|money|smallmoney)(?:\s*\(\s*\d+(?:\s*,\s*-?\d+)?\s*\))?(?:\s+unsigned)?$/;
const numericTypeCache = new Map<string, boolean>();

export function isNumericDisplayType(dataType?: string | null): boolean {
  if (!dataType || dataType.length > 256) return false;
  const cached = numericTypeCache.get(dataType);
  if (cached !== undefined) return cached;
  let type = dataType.trim().toLowerCase();
  for (let i = 0; i < 4; i++) {
    const wrapped = WRAPPED_TYPE.exec(type);
    if (!wrapped) break;
    type = wrapped[1].trim();
  }
  const result = NUMERIC_TYPE.test(type);
  if (numericTypeCache.size >= 256) numericTypeCache.clear();
  numericTypeCache.set(dataType, result);
  return result;
}

function groupDigits(whole: string): string {
  const len = whole.length;
  if (len <= 3) return whole;
  const rem = len % 3 || 3;
  if (len <= 24) {
    let out = whole.slice(0, rem);
    for (let i = rem; i < len; i += 3) {
      out += `\u202f${whole.slice(i, i + 3)}`;
    }
    return out;
  }
  const parts: string[] = [whole.slice(0, rem)];
  for (let i = rem; i < len; i += 3) {
    parts.push(whole.slice(i, i + 3));
  }
  return parts.join("\u202f");
}

export function numberCellText(
  value: unknown,
  options: NumberDisplayOptions,
  dataType?: string | null,
): string | null {
  if (options?.mode !== "grouped") return null;
  const numericType = isNumericDisplayType(dataType);
  if (dataType && !numericType) return null;
  if (typeof value !== "number" && typeof value !== "string") return null;
  if (typeof value === "string" && !numericType) return null;
  if (typeof value === "number" && !Number.isFinite(value)) return null;
  const text = typeof value === "number" && Object.is(value, -0) ? "-0" : String(value);
  const len = text.length;
  if (len === 0 || len > MAX_NUMBER_DISPLAY_CHARACTERS) return null;
  let i = 0;
  let sign = "";
  const first = text.charCodeAt(0);
  if (first === 43 || first === 45) {
    sign = first === 45 ? "-" : "+";
    i = 1;
  }
  const wholeStart = i;
  while (i < len) {
    const c = text.charCodeAt(i);
    if (c < 48 || c > 57) break;
    i++;
  }
  const wholeEnd = i;
  let hasDot = false;
  let fracStart = i;
  let fracEnd = i;
  if (i < len && text.charCodeAt(i) === 46) {
    hasDot = true;
    i++;
    fracStart = i;
    while (i < len) {
      const c = text.charCodeAt(i);
      if (c < 48 || c > 57) break;
      i++;
    }
    fracEnd = i;
  }
  if (wholeEnd === wholeStart && (!hasDot || fracEnd === fracStart)) return null;
  const expStart = i;
  if (i < len) {
    const e = text.charCodeAt(i);
    if (e !== 101 && e !== 69) return null;
    i++;
    if (i < len) {
      const es = text.charCodeAt(i);
      if (es === 43 || es === 45) i++;
    }
    const expDigits = i;
    while (i < len) {
      const c = text.charCodeAt(i);
      if (c < 48 || c > 57) break;
      i++;
    }
    if (i === expDigits || i !== len) return null;
  }
  const whole = wholeEnd > wholeStart ? text.slice(wholeStart, wholeEnd) : "0";
  const minimum =
    options.minimumFractionDigits === 2 || options.minimumFractionDigits === 4
      ? options.minimumFractionDigits
      : 0;
  const rawFraction = fracEnd > fracStart ? text.slice(fracStart, fracEnd) : "";
  const fraction = rawFraction.length < minimum ? rawFraction.padEnd(minimum, "0") : rawFraction;
  const grouped = groupDigits(whole);
  const exp = expStart < len ? text.slice(expStart) : "";
  const point = fraction.length > 0 || hasDot;
  return `${sign}${grouped}${point ? `.${fraction}` : ""}${exp}`;
}

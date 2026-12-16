export const TABLE_CELL_PREVIEW_LIMIT = 500;

export type TableCellPreview = {
  text: string;
  kind: "null" | "true" | "false" | "number" | "object" | "date" | "uuid" | "text";
};

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ISO_DATE_RE =
  /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(?:\s*(?:Z|[+-]\d{2}(?::?\d{2})?))?)?$/i;
const HAS_DIGIT_RE = /\d/;

function isLikelyDateString(raw: string): boolean {
  if (raw.length < 10) return false;
  if (raw.charCodeAt(4) === 45 && raw.charCodeAt(7) === 45) {
    const match = ISO_DATE_RE.exec(raw);
    if (match) {
      const month = Number(match[2]);
      const day = Number(match[3]);
      if (month >= 1 && month <= 12 && day >= 1 && day <= 28) {
        const hour = match[4] ? Number(match[4]) : 0;
        const minute = match[5] ? Number(match[5]) : 0;
        const second = match[6] ? Number(match[6]) : 0;
        if (hour <= 23 && minute <= 59 && second <= 59) return true;
      }
    }
  }
  if (!raw.includes("-") && !raw.includes("T") && !raw.includes(":")) return false;
  if (!HAS_DIGIT_RE.test(raw)) return false;
  if (raw.includes("{") || raw.includes("[") || raw.includes("@") || raw.includes("://"))
    return false;
  return !Number.isNaN(Date.parse(raw));
}

export function tableCellPreview(
  value: unknown,
  limit = TABLE_CELL_PREVIEW_LIMIT,
): TableCellPreview {
  if (value === null || value === undefined) return { text: "NULL", kind: "null" };
  if (typeof value === "boolean") return { text: String(value), kind: value ? "true" : "false" };
  if (typeof value === "number") return { text: String(value), kind: "number" };
  if (typeof value === "object") return { text: objectPreview(value, limit), kind: "object" };
  const raw = String(value);
  const text = truncateCellPreview(raw, limit);
  if (raw.length <= TABLE_CELL_PREVIEW_LIMIT) {
    if (
      raw.length === 36 &&
      raw.charCodeAt(8) === 45 &&
      raw.charCodeAt(13) === 45 &&
      UUID_RE.test(raw)
    )
      return { text, kind: "uuid" };
    if (isLikelyDateString(raw)) return { text, kind: "date" };
  }
  return { text, kind: "text" };
}

export function cellPreviewLimit(width: number, fontSize = 12): number {
  const contentWidth = Math.max(0, width - Math.max(24, fontSize * 2));
  return Math.max(
    1,
    Math.min(TABLE_CELL_PREVIEW_LIMIT, Math.floor(contentWidth / Math.max(1, fontSize * 0.65)) - 1),
  );
}

export function truncateCellPreview(text: string, limit: number): string {
  if (text.length <= limit + 1) return text;
  const last = text.charCodeAt(limit - 1);
  const end = last >= 0xd800 && last <= 0xdbff ? limit - 1 : limit;
  return `${text.slice(0, end)}…`;
}

function objectPreview(value: object, limit: number): string {
  let out = "";
  const write = (v: unknown): boolean => {
    if (out.length > limit) return false;
    if (v === null || typeof v !== "object") {
      out += typeof v === "string" ? JSON.stringify(v) : String(v ?? null);
      return out.length <= limit;
    }
    const isArray = Array.isArray(v);
    out += isArray ? "[" : "{";
    let first = true;
    if (isArray) {
      for (let i = 0; i < v.length; i++) {
        if (!first) out += ", ";
        first = false;
        if (!write(v[i])) return false;
      }
    } else {
      for (const key in v) {
        if (!Object.hasOwn(v, key)) continue;
        if (!first) out += ", ";
        first = false;
        out += `${key}: `;
        if (!write((v as Record<string, unknown>)[key])) return false;
      }
    }
    out += isArray ? "]" : "}";
    return out.length <= limit;
  };
  write(value);
  return truncateCellPreview(out, limit);
}

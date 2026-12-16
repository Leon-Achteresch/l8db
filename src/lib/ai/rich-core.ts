import { replaceSchemeUrls } from "@/lib/scheme-urls";

export type AiRichBlock = (
  | {
      type: "tool";
      id: string;
      name: string;
      status: string;
      output: string;
      sql?: string;
      title?: string;
      body?: string;
      chart?: { chart: string; x?: string; y?: string[] };
      start?: number;
      end?: number;
    }
  | {
      type: "plan";
      id: string;
      items: {
        id: string;
        title: string;
        status: "pending" | "in-progress" | "completed" | "cancelled";
      }[];
    }
  | { type: "diff"; id: string; path: string; diff: string }
  | { type: "citation"; id: string; title: string; url?: string; description?: string }
  | {
      type: "image";
      id: string;
      src?: string;
      label: string;
      status: "generating" | "complete" | "error";
    }
  | { type: "decision"; id: string; title: string; outcome: "allowed" | "denied" | "answered" }
) & { at?: number };

const SECRET_PATTERN =
  /((?:authorization|api[_-]?key|access[_-]?token|token|password|secret)\s*[:=]\s*)(?:Bearer\s+)?[^\s,;]+/gi;

const redactUrls = (value: string) =>
  value.includes("@") && value.includes("://")
    ? replaceSchemeUrls(
        value,
        "[^\\s/@:]+:[^\\s/@]+@",
        (url) => `${url.slice(0, url.indexOf("://") + 3)}[redacted]@`,
      )
    : value;

export const text = (value: unknown, limit = 16000) => {
  if (typeof value !== "string") return "";
  const clipped = value.length > limit ? value.slice(0, limit) : value;
  const cleaned = redactUrls(clipped);
  if (!cleaned.includes(":") && !cleaned.includes("=")) return cleaned;
  return cleaned.replace(SECRET_PATTERN, "$1[redacted]");
};
export const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
export const list = (value: unknown): unknown[] => (Array.isArray(value) ? value.slice(0, 80) : []);
export const safeUrl = (value: unknown) => {
  try {
    const url = new URL(text(value, 2000));
    return ["https:", "http:"].includes(url.protocol) &&
      !url.username &&
      !url.password &&
      !url.search &&
      !url.hash
      ? url.href
      : undefined;
  } catch {
    return undefined;
  }
};
const CHART_KINDS = ["column", "bars", "line", "area", "donut", "kpi", "scatter", "table"];
export function toolDetails(value: unknown, name: string) {
  const args = record(value);
  const sql = text(args.sql, 8000).trim();
  const title = text(args.title, 300).trim();
  const kind = text(args.chart, 40);
  const y = list(args.y)
    .filter((entry): entry is string => typeof entry === "string")
    .slice(0, 8)
    .map((entry) => text(entry, 200));
  return {
    ...(sql ? { sql } : {}),
    ...(title ? { title } : {}),
    ...(name === "report_issue" && typeof args.body === "string"
      ? { body: text(args.body, 60000) }
      : {}),
    ...(name === "visualize" && CHART_KINDS.includes(kind)
      ? {
          chart: {
            chart: kind,
            ...(typeof args.x === "string" ? { x: text(args.x, 200) } : {}),
            ...(y.length ? { y } : {}),
          },
        }
      : {}),
  };
}
export function aiRaster(value: unknown, mime = "image/png") {
  if (typeof value !== "string" || value.length > 2_000_000) return undefined;
  if (!/^image\/(png|jpeg|webp|gif)$/.test(mime)) return undefined;
  const prefix = `data:${mime};base64,`;
  const payload = value.startsWith("data:") ? value.slice(prefix.length) : value;
  if (
    (value.startsWith("data:") && !value.startsWith(prefix)) ||
    payload.length < 20 ||
    payload.length % 4 ||
    !/^[A-Za-z0-9+/]+={0,2}$/.test(payload)
  )
    return undefined;
  try {
    const bytes = atob(payload);
    if (btoa(bytes) !== payload) return undefined;
    const valid =
      mime === "image/png"
        ? bytes.startsWith("\x89PNG\r\n\x1a\n")
        : mime === "image/jpeg"
          ? bytes.startsWith("\xff\xd8\xff")
          : mime === "image/gif"
            ? /^GIF8[79]a/.test(bytes)
            : bytes.startsWith("RIFF") && bytes.slice(8, 12) === "WEBP";
    return valid ? prefix + payload : undefined;
  } catch {
    return undefined;
  }
}
const stamp = (value: unknown) =>
  typeof value === "number" && Number.isFinite(value) && value > 0 ? value : undefined;
function timing(start: number | undefined, end: number | undefined, status: string, now?: number) {
  const done = end ?? (status && status !== "running" && start !== undefined ? now : undefined);
  return {
    ...(start !== undefined ? { start } : {}),
    ...(done !== undefined ? { end: done } : {}),
  };
}
export function mergeAiRich(
  previous: AiRichBlock[] = [],
  next: AiRichBlock[],
  at?: number,
  now?: number,
): AiRichBlock[] {
  const merged = new Map(previous.map((block) => [block.id, block]));
  for (const block of next) {
    const old = merged.get(block.id);
    const position = { at: old ? old.at : (block.at ?? at) };
    merged.set(
      block.id,
      block.type === "tool" && old?.type === "tool"
        ? {
            ...block,
            ...position,
            name: block.name === "Tool" ? old.name : block.name,
            status: block.status || old.status,
            output: block.output || old.output,
            sql: block.sql ?? old.sql,
            title: block.title ?? old.title,
            body: block.body ?? old.body,
            chart: block.chart ?? old.chart,
            ...timing(
              old.start ?? block.start ?? now,
              old.end ?? block.end,
              block.status || old.status,
              now,
            ),
          }
        : block.type === "tool"
          ? { ...block, ...position, ...timing(block.start ?? now, block.end, block.status, now) }
          : { ...block, ...position },
    );
  }
  let imageBytes = 0;
  return [...merged.values()].slice(-80).map((block) => {
    if (block.type !== "image" || !block.src) return block;
    imageBytes += block.src.length;
    return imageBytes <= 2_000_000 ? block : { ...block, src: undefined };
  });
}
const TOOL_STATUSES = new Set(["running", "success", "error", "cancelled"]);
const PLAN_STATUSES = new Set(["pending", "in-progress", "completed", "cancelled"]);
const DECISION_OUTCOMES = new Set(["allowed", "denied", "answered"]);
const CHART_KIND_SET = new Set(CHART_KINDS);

export function sanitizeAiRich(value: unknown): AiRichBlock[] {
  if (!Array.isArray(value) || value.length === 0) return [];
  const cap = value.length > 80 ? 80 : value.length;
  const byId = new Map<string, AiRichBlock>();
  for (let i = 0; i < cap; i++) {
    const raw = value[i];
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
    const block = raw as Record<string, unknown>;
    const id = text(block.id, 200);
    if (!id) continue;
    const type = block.type;
    let built: AiRichBlock | null = null;
    if (type === "tool") {
      const name = text(block.name, 300);
      const rawStatus = String(block.status);
      const status = TOOL_STATUSES.has(rawStatus) ? rawStatus : "cancelled";
      const out: Extract<AiRichBlock, { type: "tool" }> = {
        type: "tool",
        id,
        name,
        status,
        output: text(block.output),
      };
      if (typeof block.sql === "string") {
        const sql = text(block.sql, 8000).trim();
        if (sql) out.sql = sql;
      }
      if (typeof block.title === "string") {
        const title = text(block.title, 300).trim();
        if (title) out.title = title;
      }
      const chartObj =
        block.chart && typeof block.chart === "object" && !Array.isArray(block.chart)
          ? (block.chart as Record<string, unknown>)
          : null;
      const effectiveName = chartObj?.chart ? "visualize" : name;
      if (effectiveName === "report_issue" && typeof block.body === "string") {
        out.body = text(block.body, 60000);
      }
      if (effectiveName === "visualize" && chartObj) {
        const kind = text(chartObj.chart, 40);
        if (CHART_KIND_SET.has(kind)) {
          const chart: { chart: string; x?: string; y?: string[] } = { chart: kind };
          if (typeof chartObj.x === "string") chart.x = text(chartObj.x, 200);
          if (Array.isArray(chartObj.y)) {
            const ys: string[] = [];
            const yLimit = chartObj.y.length > 80 ? 80 : chartObj.y.length;
            for (let j = 0; j < yLimit && ys.length < 8; j++) {
              const entry = chartObj.y[j];
              if (typeof entry === "string") ys.push(text(entry, 200));
            }
            if (ys.length) chart.y = ys;
          }
          out.chart = chart;
        }
      }
      const startStamp = stamp(block.start);
      if (startStamp) out.start = startStamp;
      const endStamp = stamp(block.end);
      if (endStamp) out.end = endStamp;
      built = out;
    } else if (type === "diff") {
      built = {
        type: "diff",
        id,
        path: text(block.path, 1000),
        diff: text(block.diff, 64000),
      };
    } else if (type === "citation") {
      built = {
        type: "citation",
        id,
        title: text(block.title, 300),
        url: safeUrl(block.url),
        description: text(block.description, 1000) || undefined,
      };
    } else if (type === "image") {
      const mime =
        typeof block.src === "string"
          ? block.src.match(/^data:(image\/(?:png|jpeg|webp|gif));base64,/)?.[1]
          : undefined;
      const src = mime ? aiRaster(block.src, mime) : undefined;
      built = {
        type: "image",
        id,
        label: text(block.label, 1000),
        src,
        status: src ? "complete" : block.status === "generating" ? "generating" : "error",
      };
    } else if (type === "plan") {
      const rawItems = Array.isArray(block.items) ? block.items : [];
      const itemCap = rawItems.length > 80 ? 80 : rawItems.length;
      const items: Extract<AiRichBlock, { type: "plan" }>["items"] = [];
      for (let j = 0; j < itemCap; j++) {
        const entry = record(rawItems[j]);
        const title = text(entry.title, 1000);
        if (!title) continue;
        const st = String(entry.status);
        items.push({
          id: String(j),
          title,
          status: PLAN_STATUSES.has(st)
            ? (entry.status as "pending" | "in-progress" | "completed" | "cancelled")
            : "pending",
        });
      }
      built = { type: "plan", id, items };
    } else if (type === "decision" && DECISION_OUTCOMES.has(String(block.outcome))) {
      built = {
        type: "decision",
        id,
        title: text(block.title, 300),
        outcome: block.outcome as "allowed" | "denied" | "answered",
      };
    }
    if (!built) continue;
    if (typeof block.at === "number" && Number.isInteger(block.at) && block.at >= 0) {
      built.at = block.at;
    }
    const old = byId.get(id);
    if (old) {
      if (built.type === "tool" && old.type === "tool") {
        built = {
          ...built,
          at: old.at,
          name: built.name === "Tool" ? old.name : built.name,
          status: built.status || old.status,
          output: built.output || old.output,
          sql: built.sql ?? old.sql,
          title: built.title ?? old.title,
          body: built.body ?? old.body,
          chart: built.chart ?? old.chart,
          ...timing(old.start ?? built.start, old.end ?? built.end, built.status || old.status),
        };
      } else {
        built.at = old.at;
      }
    }
    byId.set(id, built);
  }
  const result = [...byId.values()];
  let imageBytes = 0;
  for (let i = 0; i < result.length; i++) {
    const block = result[i];
    if (block.type !== "image" || !block.src) continue;
    imageBytes += block.src.length;
    if (imageBytes > 2_000_000) block.src = undefined;
  }
  return result;
}

import type { QueryResult } from "@/lib/db";
import { refLabel } from "./joins";
import type { DashboardVariable, Dataset, Widget, WidgetBlock } from "./model";
import { datasetShape, toLabel } from "./shape";
import { DIM_KEY, DIM2_KEY } from "./sql";

export const MAX_APP_CODE = 256 * 1024;
export const MAX_APP_DATA = 12;
export const MAX_APP_ROWS = 20_000;
export const APP_DATA_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,39}$/;

export const APP_STARTER = `import { motion } from "motion/react";
import { Sparkles } from "lucide-react";
import { useTheme } from "l8db";

export default function App() {
  const { dark } = useTheme();
  return (
    <main className="grid h-full place-items-center p-8">
      <motion.div
        initial={{ opacity: 0, y: 12 }}
        animate={{ opacity: 1, y: 0 }}
        className="max-w-md rounded-3xl bg-card p-8 text-center shadow-xl shadow-black/5"
      >
        <Sparkles className="mx-auto size-6 text-primary" />
        <h1 className="mt-4 text-2xl font-semibold tracking-tight">Deine App</h1>
        <p className="mt-2 text-muted-foreground">
          React, Tailwind und Animationen, {dark ? "dunkel" : "hell"}.
        </p>
      </motion.div>
    </main>
  );
}
`;

export function appDatasetIds(widget: Pick<Widget, "block">): string[] {
  return widget.block?.type === "app" ? Object.values(widget.block.data ?? {}) : [];
}

export function usedDatasetIds(widgets: Pick<Widget, "datasetId" | "block">[]): Set<string> {
  return new Set(
    widgets.flatMap((widget) => [
      ...(widget.datasetId ? [widget.datasetId] : []),
      ...appDatasetIds(widget),
    ]),
  );
}

export function fillsPage(widgets: Widget[]): Widget | null {
  const [only] = widgets;
  return widgets.length === 1 && only.block?.type === "app" && only.w >= 12 ? only : null;
}

export function handlesFilters(
  code: string,
  variables: Pick<DashboardVariable, "name">[],
): boolean {
  return variables.every(({ name }) =>
    new RegExp(
      `(?:\\[[^\\],]*,\\s*\\w+[^\\]]*\\]\\s*=\\s*useFilter|\\bsetFilter)\\s*\\(\\s*["'\`]${name}["'\`]`,
    ).test(code),
  );
}

export function validAppBlock(block: WidgetBlock): boolean {
  if (block.type !== "app") return true;
  if (block.code !== undefined && typeof block.code !== "string") return false;
  if ((block.code?.length ?? 0) > MAX_APP_CODE) return false;
  if (block.data === undefined) return true;
  if (!block.data || typeof block.data !== "object" || Array.isArray(block.data)) return false;
  const entries = Object.entries(block.data);
  return (
    entries.length <= MAX_APP_DATA &&
    entries.every(([name, id]) => APP_DATA_NAME.test(name) && typeof id === "string")
  );
}

function columnNames(dataset: Dataset): Map<string, string> {
  const names = new Map<string, string>();
  if (dataset.mode !== "simple") return names;
  const { simple } = dataset;
  const taken = new Set<string>();
  const put = (key: string, label: string) => {
    let name = label;
    for (let n = 2; taken.has(name); n++) name = `${label} ${n}`;
    taken.add(name);
    names.set(key, name);
  };
  if (simple.dimension) put(DIM_KEY, refLabel(simple.dimension.column, simple));
  if (simple.dimension2) put(DIM2_KEY, refLabel(simple.dimension2, simple));
  for (const metric of datasetShape(dataset).metrics) put(metric.key, metric.label);
  return names;
}

const PLAIN_NUMBER = /^-?(?:0|[1-9]\d{0,14})(?:\.\d+)?$/;

export function appRows(
  dataset: Dataset,
  result: Pick<QueryResult, "columns" | "rows">,
  text = new Set<string>(),
): { columns: string[]; rows: Record<string, unknown>[] } {
  const names = columnNames(dataset);
  const rows = result.rows.slice(0, MAX_APP_ROWS);
  const columns = result.columns.map((key) => {
    let filled = false;
    let numeric = true;
    for (const row of rows) {
      const value = row[key];
      if (value === null || value === undefined) continue;
      filled = true;
      if (typeof value === "number" || typeof value === "bigint") continue;
      if (typeof value === "string" && PLAIN_NUMBER.test(value)) continue;
      numeric = false;
      text.add(key);
      break;
    }
    return { key, name: names.get(key) ?? key, numeric: filled && numeric && !text.has(key) };
  });
  return {
    columns: columns.map((column) => column.name),
    rows: rows.map((row) => {
      const out: Record<string, unknown> = {};
      for (const { key, name, numeric } of columns) {
        const value = row[key] ?? null;
        out[name] =
          value === null
            ? null
            : numeric
              ? Number(value)
              : typeof value === "string"
                ? toLabel(value)
                : value;
      }
      return out;
    }),
  };
}

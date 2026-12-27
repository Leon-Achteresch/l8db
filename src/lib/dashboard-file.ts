import { open, save } from "@tauri-apps/plugin-dialog";
import { readTextFile, stat, writeTextFile } from "@tauri-apps/plugin-fs";
import { useConnectionsStore } from "@/lib/connections";
import { validateDashboardDesign } from "@/lib/dashboard-design";
import { validAppBlock } from "@/lib/dashboards/app";
import { CHARTS } from "@/lib/dashboards/charts";
import type { Dashboard, DashboardPage, DatasetSource, WidgetBlock } from "@/lib/dashboards/model";
import { MAX_SOURCES } from "@/lib/dashboards/sources";
import { sanitizeTheme } from "@/lib/dashboards/theme";

export type DashboardFile = Omit<
  Dashboard,
  "id" | "connectionId" | "database" | "createdAt" | "filePath" | "fileStamp"
>;

export function parseDashboard(text: string): DashboardFile {
  const parsed = JSON.parse(text) as DashboardFile;
  if (
    !Array.isArray(parsed.widgets) ||
    !Array.isArray(parsed.datasets) ||
    !parsed.widgets.every(validWidget) ||
    !parsed.datasets.every(hasId) ||
    (parsed.variables != null &&
      (!Array.isArray(parsed.variables) || !parsed.variables.every(hasId)))
  )
    throw new Error("Ungültiges Dashboard-Format");
  if (parsed.design != null) validateDashboardDesign(parsed.design);
  else delete parsed.design;
  const theme = sanitizeTheme(parsed.theme);
  if (theme) parsed.theme = theme;
  else delete parsed.theme;
  const pages = sanitizePages(parsed.pages);
  if (pages.length) parsed.pages = pages;
  else delete parsed.pages;
  parsed.refreshSec = sanitizeRefresh(parsed.refreshSec);
  const compare = sanitizeSources(parsed.compare);
  parsed.compare = compare.length ? compare : undefined;
  delete parsed.compareOff;
  for (const dataset of parsed.datasets) {
    const sources = sanitizeSources(dataset?.sources);
    if (sources.length) dataset.sources = sources;
    else if (dataset) delete dataset.sources;
  }
  return parsed;
}

function hasId(value: unknown): value is { id: string } {
  return !!value && typeof value === "object" && typeof (value as { id?: unknown }).id === "string";
}

function validWidget(value: unknown): boolean {
  if (!hasId(value)) return false;
  const { chart, options, block, x, y, w, h } = value as Record<string, unknown>;
  return (
    typeof chart === "string" &&
    Object.hasOwn(CHARTS, chart) &&
    (options == null || (typeof options === "object" && !Array.isArray(options))) &&
    (block == null || (typeof block === "object" && validAppBlock(block as WidgetBlock))) &&
    [x, y, w, h].every(Number.isFinite)
  );
}

export function sanitizeSources(value: unknown): DatasetSource[] {
  if (!Array.isArray(value)) return [];
  const text = (entry: unknown) => {
    const trimmed = typeof entry === "string" ? entry.trim() : "";
    return trimmed && trimmed.length <= 200 ? trimmed : undefined;
  };
  const sources: DatasetSource[] = [];
  for (const entry of value) {
    if (!entry || typeof entry !== "object") continue;
    const { connectionId, database, schema, name } = entry as Record<string, unknown>;
    const id = text(connectionId);
    if (!id) continue;
    sources.push({
      connectionId: id,
      ...(text(database) ? { database: text(database) } : {}),
      ...(text(schema) ? { schema: text(schema) } : {}),
      ...(text(name) ? { name: text(name) } : {}),
    });
  }
  return sources.slice(0, MAX_SOURCES);
}

export function dashboardSourceParts(
  dashboard: Pick<Dashboard, "datasets"> & Pick<Partial<Dashboard>, "compare">,
): string[] {
  const connections = useConnectionsStore.getState().connections;
  const label = (source: DatasetSource) =>
    [
      connections.find((entry) => entry.id === source.connectionId)?.name ??
        source.name ??
        source.connectionId,
      source.database,
      source.schema,
    ]
      .filter(Boolean)
      .join(" · ");
  return [
    ...new Set([
      ...sanitizeSources(dashboard.compare).map(label),
      ...dashboard.datasets.flatMap((dataset) => sanitizeSources(dataset?.sources).map(label)),
    ]),
  ];
}

export function sanitizeRefresh(value: unknown): number {
  return typeof value === "number" && Number.isInteger(value) && value >= 10 && value <= 86_400
    ? value
    : 0;
}

export function sanitizePages(value: unknown): DashboardPage[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const pages: DashboardPage[] = [];
  for (const entry of value) {
    if (!entry || typeof entry !== "object") continue;
    const { id, name, hidden } = entry as Record<string, unknown>;
    if (typeof id !== "string" || !/^[A-Za-z0-9_-]{1,40}$/.test(id) || seen.has(id)) continue;
    if (typeof name !== "string" || !name.trim()) continue;
    seen.add(id);
    pages.push({ id, name: name.trim().slice(0, 60), ...(hidden === true ? { hidden } : {}) });
  }
  return pages.slice(0, 30);
}

export function dashboardSqlParts(dashboard: Pick<Dashboard, "datasets" | "variables">): string[] {
  return [
    ...dashboard.datasets
      .filter((d) => d.mode === "expert" && d.sql?.trim())
      .map((d) => `${d.name}:\n${d.sql.trim()}`),
    ...dashboard.datasets.flatMap((d) =>
      d.mode === "expert"
        ? []
        : (d.simple?.calculated ?? [])
            .filter((field) => field.expr?.trim())
            .map((field) => `${d.name} · Formel ${field.label}:\n${field.expr.trim()}`),
    ),
    ...(dashboard.variables ?? [])
      .filter((v) => v.optionsSql?.trim())
      .map((v) => `Filter ${v.label}:\n${v.optionsSql?.trim()}`),
  ];
}

export function confirmExpertSql(dashboard: DashboardFile): boolean {
  const queries = dashboardSqlParts(dashboard);
  const sources = dashboardSourceParts(dashboard);
  const apps = dashboard.widgets.filter((widget) => widget.block?.type === "app").length;
  if (!queries.length && !sources.length && !apps) return true;
  const parts = [
    ...(queries.length
      ? [
          `Das Dashboard enthält ${queries.length} SQL-Abfrage(n), die direkt auf der Datenbank ausgeführt werden:\n\n${queries.join("\n\n")}`,
        ]
      : []),
    ...(sources.length
      ? [`Das Dashboard liest aus weiteren Verbindungen:\n\n${sources.join("\n")}`]
      : []),
    ...(apps
      ? [
          `Das Dashboard enthält ${apps} App(s) mit eigenem Programmcode. Der Code läuft abgeschottet ohne Netzwerk und sieht nur die Daten dieses Dashboards.`,
        ]
      : []),
  ];
  return window.confirm(`${parts.join("\n\n")}\n\nFortfahren?`);
}

export function serializeDashboard(dashboard: Dashboard): string {
  const { name, datasets, widgets, variables, refreshSec, locked, design, pages, theme, compare } =
    dashboard;
  return `${JSON.stringify({ name, datasets, widgets, ...(variables?.length ? { variables } : {}), ...(pages?.length ? { pages } : {}), ...(theme ? { theme } : {}), ...(compare?.length ? { compare } : {}), refreshSec, locked, ...(design ? { design } : {}) }, null, 2)}\n`;
}

export async function fileStamp(path: string): Promise<string> {
  const info = await stat(path);
  return `${info.mtime?.getTime() ?? 0}:${info.size}`;
}

export async function pickDashboardFile(): Promise<string | null> {
  const picked = await open({
    multiple: false,
    directory: false,
    filters: [{ name: "Dashboard", extensions: ["json"] }],
  });
  return typeof picked === "string" ? picked : null;
}

export async function pickDashboardTarget(name: string): Promise<string | null> {
  return await save({
    defaultPath: `${name.replace(/[^\w-]+/g, "_") || "dashboard"}.json`,
    filters: [{ name: "Dashboard", extensions: ["json"] }],
  });
}

export async function readDashboardFile(
  path: string,
): Promise<{ dashboard: DashboardFile; stamp: string }> {
  const [text, stamp] = await Promise.all([readTextFile(path), fileStamp(path)]);
  return { dashboard: parseDashboard(text), stamp };
}

export async function writeDashboardFile(path: string, dashboard: Dashboard): Promise<string> {
  await writeTextFile(path, serializeDashboard(dashboard));
  return await fileStamp(path);
}

export function fileLabel(path: string): string {
  return path.split(/[\\/]/).pop() || path;
}

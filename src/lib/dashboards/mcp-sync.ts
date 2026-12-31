import { toast } from "sonner";
import { validateDashboardDesign } from "@/lib/dashboard-design";
import {
  confirmExpertSql,
  dashboardSourceParts,
  dashboardSqlParts,
  sanitizePages,
  sanitizeSources,
} from "@/lib/dashboard-file";
import {
  deleteDashboardFile,
  loadDashboardFiles,
  type McpDashboardEntry,
  type McpDashboardFile,
  saveDashboardFile,
} from "@/lib/db/dashboard-files";
import { stableJson } from "@/lib/stable-json";
import type { Dashboard } from "./model";
import { sourceKey } from "./sources";
import {
  adoptFromFile,
  changedByOtherWindow,
  useDashboardsStore,
  withoutDashboardHistory,
} from "./store";
import { sanitizeTheme } from "./theme";

const CONTENT = [
  "name",
  "datasets",
  "widgets",
  "refreshSec",
  "variables",
  "design",
  "pages",
  "theme",
  "compare",
] as const;

type Content = Pick<Dashboard, (typeof CONTENT)[number]>;

const WRITE_DELAY_MS = 400;
const REWRITE_DELAY_MS = 3000;
const POLL_ATTEMPTS = 5;
const UNSAVED = "";
const synced = new Map<string, string>();
const pending = new Map<string, ReturnType<typeof setTimeout>>();
const saving = new Map<string, Promise<void>>();
const stamps = new Map<string, string>();
const declined = new Map<string, string>();
let applying = false;
let compared = false;
let saves = 0;

function expertSql(dashboard: Pick<Dashboard, "datasets" | "variables" | "compare">): string {
  const sources = [
    ...sanitizeSources(dashboard.compare),
    ...dashboard.datasets.flatMap((dataset) => sanitizeSources(dataset?.sources)),
  ].map(sourceKey);
  return JSON.stringify(
    [...dashboardSqlParts(dashboard), ...dashboardSourceParts(dashboard), ...sources].sort(),
  );
}

function hasNewSql(file: McpDashboardFile, current: Dashboard | undefined): boolean {
  return file.trusted !== true && !(current && expertSql(current) === expertSql(file));
}

function approved(file: McpDashboardFile): boolean {
  if (declined.get(file.id) === file.stamp) return false;
  if (confirmExpertSql({ ...file, design: file.design ?? undefined, locked: true })) {
    declined.delete(file.id);
    return true;
  }
  declined.set(file.id, file.stamp);
  return false;
}

function cleanDatasets(datasets: Dashboard["datasets"]): Dashboard["datasets"] {
  return datasets.map(({ sources: raw, ...dataset }) => {
    const sources = sanitizeSources(raw);
    return sources.length ? { ...dataset, sources } : dataset;
  });
}

function content(dashboard: Content): string {
  return stableJson([
    dashboard.name,
    cleanDatasets(dashboard.datasets),
    dashboard.widgets,
    dashboard.refreshSec,
    dashboard.variables ?? [],
    dashboard.design ?? null,
    dashboard.pages ?? [],
    dashboard.theme ?? null,
    dashboard.compare ?? [],
  ]);
}

function fromFile(file: McpDashboardFile, current: Dashboard | undefined): Content | undefined {
  try {
    if (file.design != null) validateDashboardDesign(file.design);
  } catch {
    return undefined;
  }
  let theme: Dashboard["theme"] = null;
  try {
    theme = sanitizeTheme(file.theme);
  } catch {
    theme = current?.theme ?? null;
  }
  return {
    name: file.name,
    datasets: cleanDatasets(file.datasets),
    widgets: file.widgets,
    variables: file.variables ?? [],
    refreshSec: file.refreshSec ?? 0,
    design: file.design ?? undefined,
    pages: sanitizePages(file.pages),
    theme,
    compare: sanitizeSources(file.compare),
  };
}

function restore(dashboard: Dashboard): void {
  useDashboardsStore.setState((state) =>
    state.dashboards.some((d) => d.id === dashboard.id)
      ? state
      : {
          dashboards: [...state.dashboards, dashboard],
          active: { ...state.active, [dashboard.connectionId]: dashboard.id },
        },
  );
}

function removeDeleted(dashboard: Dashboard, mcpId: string): void {
  useDashboardsStore.getState().remove(dashboard.id);
  deleteFile(mcpId);
  toast(`Die KI hat „${dashboard.name}“ gelöscht`, {
    duration: Number.POSITIVE_INFINITY,
    action: { label: "Wiederherstellen", onClick: () => restore(dashboard) },
  });
}

function keepUnchanged(file: McpDashboardEntry, current: Dashboard): void {
  const known = synced.get(file.id);
  if (known === UNSAVED) scheduleWrite(file.id);
  if (known !== undefined || !("datasets" in file)) return;
  const stored = fromFile(file, current);
  const mine = content(current);
  synced.set(file.id, mine);
  const outdated =
    file.connectionId !== current.connectionId || (current.id === file.id && !file.own);
  if (outdated || (stored && content(stored) !== mine)) {
    synced.set(file.id, UNSAVED);
    scheduleWrite(file.id);
  }
}

function applyFile(file: McpDashboardEntry): void {
  const store = useDashboardsStore.getState();
  const current = store.dashboards.find((d) => d.mcpId === file.id);
  if (pending.has(file.id) || saving.has(file.id)) return;
  if (current && current.mcpStamp === file.stamp) {
    keepUnchanged(file, current);
    return;
  }
  if (!("datasets" in file)) return;
  if (file.deleted) {
    if (current) removeDeleted(current, file.id);
    return;
  }
  if (current && synced.get(file.id) === UNSAVED) {
    scheduleWrite(file.id);
    return;
  }
  if (!current && file.own) return;
  const next = fromFile(file, current);
  const newSql = hasNewSql(file, current);
  if (!next || (newSql && !approved(file))) return;
  const text = content(next);
  synced.set(file.id, text);
  stamps.delete(file.id);
  if (!current) {
    withoutDashboardHistory(() =>
      store.importDashboard(
        { ...next, mcpId: file.id, mcpStamp: file.stamp, locked: true },
        file.connectionId,
        null,
      ),
    );
  } else if (text === content(current)) {
    adoptFromFile(current.id, () => store.update(current.id, { mcpStamp: file.stamp }));
  } else {
    const apply = () => {
      store.update(current.id, { ...next, mcpStamp: file.stamp });
      store.setActive(current.connectionId, current.id);
    };
    if (newSql) apply();
    else adoptFromFile(current.id, apply);
  }
}

function handleMissing(dashboard: Dashboard, ids: ReadonlySet<string>): void {
  const id = dashboard.mcpId;
  if (!id || ids.has(id) || pending.has(id) || saving.has(id)) return;
  if (dashboard.id === id) {
    synced.set(id, UNSAVED);
    scheduleWrite(id, REWRITE_DELAY_MS);
    return;
  }
  synced.delete(id);
  withoutDashboardHistory(() => useDashboardsStore.getState().remove(dashboard.id));
}

export function applyMcpDashboards(files: McpDashboardEntry[]): void {
  applying = true;
  try {
    for (const file of files) applyFile(file);
    const ids = new Set(files.map((file) => file.id));
    for (const dashboard of useDashboardsStore.getState().dashboards) handleMissing(dashboard, ids);
  } finally {
    applying = false;
  }
}

function save(dashboard: Dashboard): Promise<void> {
  const id = dashboard.mcpId ?? dashboard.id;
  const text = content(dashboard);
  const running = saveDashboardFile(dashboard)
    .then((stamp) => {
      synced.set(id, text);
      stamps.set(id, stamp);
    })
    .catch((error) => {
      synced.set(id, UNSAVED);
      console.warn(`Dashboard ${id} ist für die KI nicht aktuell.`, error);
    })
    .finally(() => {
      saves++;
      saving.delete(id);
    });
  saving.set(id, running);
  return running;
}

async function writeBack(mcpId: string): Promise<void> {
  if (saving.has(mcpId)) {
    scheduleWrite(mcpId);
    return;
  }
  const dashboard = useDashboardsStore.getState().dashboards.find((d) => d.mcpId === mcpId);
  if (dashboard && synced.get(mcpId) !== content(dashboard)) await save(dashboard);
  if (saving.size === 0 && pending.size === 0) applyStamps();
}

function applyStamps(): void {
  if (!stamps.size) return;
  applying = true;
  try {
    useDashboardsStore.setState((state) => ({
      dashboards: state.dashboards.map((dashboard) => {
        const mcpId = dashboard.mcpId ?? dashboard.id;
        const mcpStamp = stamps.get(mcpId);
        return mcpStamp ? { ...dashboard, mcpId, mcpStamp } : dashboard;
      }),
    }));
  } finally {
    applying = false;
    stamps.clear();
  }
}

function scheduleWrite(mcpId: string, delay = WRITE_DELAY_MS): void {
  clearTimeout(pending.get(mcpId));
  pending.set(
    mcpId,
    setTimeout(() => {
      pending.delete(mcpId);
      void writeBack(mcpId);
    }, delay),
  );
}

function deleteFile(id: string): void {
  synced.delete(id);
  clearTimeout(pending.get(id));
  pending.delete(id);
  void Promise.resolve(saving.get(id))
    .then(() => deleteDashboardFile(id))
    .catch((error) => console.warn(`Dashboard-Datei ${id} bleibt liegen.`, error));
}

async function mirror(): Promise<void> {
  const added = useDashboardsStore.getState().dashboards.filter((d) => !d.mcpId);
  for (const { id } of added) {
    const dashboard = useDashboardsStore.getState().dashboards.find((d) => d.id === id);
    if (dashboard && !dashboard.mcpId) await save(dashboard);
  }
  if (!added.length) return;
  applyStamps();
  const ids = new Set(added.map((d) => d.id));
  for (const dashboard of useDashboardsStore.getState().dashboards)
    if (ids.has(dashboard.id) && dashboard.mcpId && synced.get(dashboard.id) !== content(dashboard))
      scheduleWrite(dashboard.id);
}

let mirroring: Promise<void> | undefined;
let mirrorTimer: ReturnType<typeof setTimeout> | undefined;

function mirrorOwnDashboards(): Promise<void> {
  clearTimeout(mirrorTimer);
  mirroring ??= mirror().finally(() => {
    mirroring = undefined;
  });
  return mirroring;
}

function scheduleMirror(): void {
  clearTimeout(mirrorTimer);
  mirrorTimer = setTimeout(() => {
    if (mirroring) scheduleMirror();
    else void mirrorOwnDashboards();
  }, WRITE_DELAY_MS);
}

export function trackMcpEdits(dashboards: Dashboard[], previous: Dashboard[]): void {
  if (dashboards === previous || applying) return;
  const foreign = changedByOtherWindow();
  const gone = new Map(previous.map((dashboard) => [dashboard.id, dashboard]));
  for (const dashboard of dashboards) {
    const before = gone.get(dashboard.id);
    gone.delete(dashboard.id);
    if (before === dashboard || (before && CONTENT.every((key) => before[key] === dashboard[key])))
      continue;
    if (foreign) synced.delete(dashboard.mcpId ?? dashboard.id);
    else if (dashboard.mcpId) scheduleWrite(dashboard.mcpId);
    else scheduleMirror();
  }
  if (foreign) return;
  for (const dashboard of gone.values()) {
    const saved = synced.has(dashboard.id) || saving.has(dashboard.id);
    if (dashboard.mcpId || saved) deleteFile(dashboard.mcpId ?? dashboard.id);
  }
}

async function readFiles(): Promise<boolean> {
  await mirroring;
  await Promise.all(saving.values());
  const before = saves;
  const dashboards = useDashboardsStore.getState().dashboards;
  const known = compared
    ? Object.fromEntries(
        dashboards.flatMap((d) => (d.mcpId && d.mcpStamp ? [[d.mcpId, d.mcpStamp]] : [])),
      )
    : {};
  const files = await loadDashboardFiles(known);
  if (before !== saves || saving.size > 0) return false;
  compared = true;
  applyMcpDashboards(files);
  return true;
}

let polling: Promise<void> | undefined;
let repeat = false;

async function poll(): Promise<void> {
  for (let attempt = 0; attempt < POLL_ATTEMPTS; attempt++) {
    repeat = false;
    const settled = await readFiles();
    await mirrorOwnDashboards();
    if (settled && !repeat) return;
  }
}

export function pollMcpDashboards(): Promise<void> {
  if (polling) {
    repeat = true;
    return polling;
  }
  polling = poll()
    .catch(() => undefined)
    .finally(() => {
      polling = undefined;
    });
  return polling;
}

let started = false;

export function initMcpDashboardSync(): void {
  if (started) return;
  started = true;
  useDashboardsStore.subscribe((state, prev) => trackMcpEdits(state.dashboards, prev.dashboards));
  const refresh = () => {
    if (document.visibilityState === "visible") void pollMcpDashboards();
  };
  refresh();
  window.addEventListener("focus", refresh);
  document.addEventListener("visibilitychange", refresh);
  void import("@tauri-apps/api/event")
    .then(({ listen }) => listen("mcp-dashboards-changed", refresh))
    .catch(() => undefined);
}

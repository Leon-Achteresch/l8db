import { useSyncExternalStore } from "react";
import { aiEnabled, isAiFeatureId, useAiEnabled } from "@/lib/ai/access";
import { useSettingsStore } from "@/lib/settings";
import { version as appVersion } from "../../package.json";

export const NEXT_FEATURE_VERSION = "0.25.0";

export const NEW_FEATURES = {
  "connections.host-groups.team": NEXT_FEATURE_VERSION,
  "settings.appearance.sidebar-layout": NEXT_FEATURE_VERSION,
  "settings.appearance.table-style.striped-focus": NEXT_FEATURE_VERSION,
  "table.history": NEXT_FEATURE_VERSION,
  "ai.chat.plus.knowledge.learned": NEXT_FEATURE_VERSION,
  "settings.hotkeys.profile": NEXT_FEATURE_VERSION,
  "sidebar.connection.studio": NEXT_FEATURE_VERSION,
  "sidebar.studio": NEXT_FEATURE_VERSION,
  "workspace.tab-popout": "0.22.0",
  "baas.supabase.database-temp-role": "0.22.0",
  "storage.objects.image-preview": "0.20.0",
  "storage.objects.retry-read": "0.20.0",
  "functions.editor.git-blame": "0.19.0",
  "workspace.tab-status": "0.19.0",
  "settings.data.collect-cell-edits": "0.19.0",
  "settings.appearance.new-feature-badges": "0.19.0",
  "table.rows.staged-changes": "0.19.0",
  "table.rows.binary.utf8": "0.19.0",
  "monitor.sessions.index-progress": "0.19.0",
  "connections.editor.metadata-prefetch": "0.19.0",
  "query.tools.file.encoding": "0.19.0",
  "query.tools.format-review": "0.19.0",
  "query.tools.pgvector-reference": "0.19.0",
  "query.tools.duckdb-file-path": "0.19.0",
  "query.tools.postgres-transaction-context": "0.19.0",
  "ai.chat.plus.knowledge.copy-text": "0.19.0",
  "query.results.numbers": "0.19.0",
  "query.results.row-limit": "0.19.0",
  "table.rows.column-autosize": "0.19.0",
  "table.rows.server-output": "0.19.0",
  "table.rows.record-view": "0.19.0",
  "table.rows.date-helpers": "0.19.0",
  "table.filter.sql-list": "0.19.0",
  "table.filter.grouping": "0.19.0",
  "procedures.run.results": "0.19.0",
  "query.saved.origin": "0.19.0",
  "table.filter.keyword-limit": "0.19.0",
  "schema-compare.report": "0.19.0",
  "query.results.timing-scope": "0.19.0",
  "table.structure.indexes.roles": "0.19.0",
  "table.structure.unlogged": "0.19.0",
  "table.structure.clickhouse-merge-engine": "0.19.0",
  "sidebar.scope.bucket-retention": "0.19.0",
  "table.structure.columns.on-update": "0.19.0",
  "table.structure.columns.oracle-text-limit": "0.19.0",
  "table.structure.indexes.mongo-form": "0.19.0",
  "import.csv.decimal-separator": "0.22.0",
  "import.csv.unmapped-filter": "0.20.0",
  "import.sql.sqlplus": "0.20.0",
  "import.sql.result-issues": "0.20.0",
  "query.results.script-issues": "0.20.0",
  "import.csv.file-check": "0.19.0",
  "import.csv.null-preflight": "0.19.0",
  "sidebar.roles.principals": "0.18.0",
  "drivers.repair": "0.19.0",
  "drivers.ibmi": "0.19.0",
  "query.results.output-tab": "0.18.0",
  "workspace.motion": "0.18.0",
  "settings.storage.overview": "0.18.0",
  "table.rows.insert-script": "0.18.0",
  "discover.overview": "0.18.0",
  "discover.labs": "0.18.0",
  "discover.roadmap": "0.18.0",
  "discover.team-tips": "0.18.0",
  "discover.recap": "0.18.0",
  "discover.achievements": "0.18.0",
  "discover.atlas": "0.18.0",
  "discover.lessons": "0.18.0",
  "discover.guide": "0.18.0",
  "ai.chat.feature-search": "0.18.0",
  "ai.chat.companion": "0.18.0",
  "discover.spotlight": "0.18.0",
  "discover.welcome-back": "0.18.0",
  "discover.hotspots": "0.18.0",
  "discover.video-tooltips": "0.18.0",
  "discover.promoter": "0.18.0",
  "discover.wait-tips": "0.18.0",
  "discover.feedback": "0.18.0",
  "discover.related": "0.18.0",
  "discover.modifier-overlay": "0.18.0",
  "settings.general.tour": "0.18.0",
  "discover.cheatsheet": "0.18.0",
  "discover.whats-this": "0.18.0",
  "discover.palette-features": "0.18.0",
  "settings.discovery": "0.18.0",
  "settings.reports.auto": "0.21.0",
  "settings.about.report-issue": "0.22.0",
  "settings.hotkeys.focus-regions": "0.18.0",
  "settings.general.workspaces": "0.17.0",
  "connections.search.host-groups": "0.20.0",
  "connections.cloud-accounts": "0.17.0",
  "drivers.jdbc": "0.17.0",
  "baas.supabase.studio.payments": "0.17.0",
  "settings.extensions.management": "0.17.0",
  "query.editor.checkpoints": "0.17.0",
  "query.editor.last-success": "0.17.0",
  "query.editor.variants": "0.17.0",
  "query.parameters.sets": "0.17.0",
  "workspace.investigations": "0.17.0",
  "workspace.saved-tabs": "0.17.0",
  "workspace.saved-tabs.paste-link": "0.18.0",
  "table.rows.watch": "0.17.0",
  "query.results.keep-on-error": "0.17.0",
  "query.results.timestamps": "0.17.0",
  "query.results.timestamps.business-zone": "0.19.0",
  "query.results.content-width": "0.17.0",
  "query.results.snapshots": "0.17.0",
  "query.notifications": "0.17.0",
  "settings.general.workspace-tab": "0.9.1",
  "settings.general.sync": "0.14.0",
  "settings.general.team": "0.16.0",
  "settings.cloud.team-server": "0.22.0",
  "settings.cloud.team-server-admin": "0.22.0",
  "settings.general.organization": "0.17.0",
  "connections.team.help": "0.17.0",
  "connections.team.replace": "0.24.0",
  "onboarding.team-workflow": "0.17.0",
  "settings.cli.markdown": "0.20.0",
  "settings.cli.doctor": "0.17.0",
  "settings.statistics.overview": "0.14.0",
  "settings.cli.install": "0.18.0",
  "settings.cli.tui": "0.18.0",
  "workspace.inline-tabs": "0.9.1",
  "workspace.status.branch": "0.9.1",
  "workspace.status.query": "0.9.1",
  "sidebar.rename-inline": "0.9.1",
  "sidebar.object-menu": "0.14.0",
  "sidebar.object-menu.times": "0.21.0",
  "ai.chat.plus.attachments.uploads": "0.21.0",
  "sidebar.packages.member-search": "0.14.0",
  "search.fuzzy": "0.10.0",
  "search.commands": "0.9.1",
  "search.commands.new-compare": "0.14.0",
  "search.package-members": "0.16.0",
  "search.objects.comments": "0.19.0",
  "search.objects.oracle": NEXT_FEATURE_VERSION,
  "search.missing": NEXT_FEATURE_VERSION,
  "query.results.runtime": NEXT_FEATURE_VERSION,
  "ai.workspace": "0.8.0",
  "ai.chat": "0.8.0",
  "ai.chat.approval": "0.8.0",
  "ai.chat.minimize": "0.10.0",
  "ai.providers": "0.8.0",
  "ai.context.connections": "0.8.0",
  "ai.context.skills": "0.8.0",
  "ai.context.mcp": "0.8.0",
  "ai.history": "0.8.0",
  "ai.usage": "0.8.0",
  "ai.usage.context-map": "0.18.0",
  "ai.usage.currency": "0.20.0",
  "ai.usage.spend": "0.20.0",
  "ai.usage.limits": "0.20.0",
  "ai.chat.message-cost": "0.20.0",
  "ai.chat.title": "0.20.0",
  "ai.onboarding": "0.10.0",
  "ai.ask": "0.10.0",
  "ai.chat.charts": "0.10.0",
  "ai.chat.suggestions": "0.10.0",
  "ai.chat.plus.attachments": "0.10.0",
  "ai.chat.plus.knowledge": "0.10.0",
  "ai.providers.local": "0.10.0",
  "workspace.status.ai-checkpoints": "0.14.0",
  "settings.general.ki": "0.19.0",
  "settings.editor.ai": "0.14.0",
  "settings.editor.ai-metrics": "0.14.0",
  "ai.chat.context-mentions": "0.14.0",
  "ai.chat.dry-run": "0.15.0",
  "ai.chat.issue-cards": "0.17.0",
  "ai.chat.issue-cards.area-picker": "0.17.0",
  "ai.chat.fast-mode": "0.17.0",
  "ai.chat.editor-edits": "0.14.0",
  "ai.chat.editor-context": "0.14.0",
  "ai.chat.plus.knowledge.rules": "0.14.0",
  "ai.chat.plus.knowledge.data-rules": "0.15.0",
  "query.result.ask-ai": "0.14.0",
  "query.result.compare": "0.16.0",
  "automation.tasks": "0.10.0",
  "automation.schedules": "0.10.0",
  "automation.notifications": "0.10.0",
  "automation.history": "0.10.0",
  "automation.alerts": "0.10.0",
  "automation.background": "0.10.0",
  "mcp.workflows": "0.10.0",
  "mcp.scripts": "0.14.0",
  "mcp.sandbox": "0.20.0",
  "mcp.auto-issues": "0.21.0",
  "mcp.auto-improvements": "0.22.0",
  "mcp.clients.deutschlandgpt": NEXT_FEATURE_VERSION,
  "mcp.guide": NEXT_FEATURE_VERSION,
  "health.advisor": "0.10.0",
  "health.advisor.index-observation": "0.19.0",
  "monitor.live": "0.14.0",
  "home.customize": "0.8.0",
  "home.activity": "0.16.0",
  "home.atlas": "0.17.0",
  "dashboard.visual-builder": "0.8.0",
  "dashboard.chart-gallery": "0.8.0",
  "dashboard.studio": "0.13.0",
  "dashboard.studio.joins": "0.13.0",
  "dashboard.studio.formulas": "0.13.0",
  "dashboard.studio.compare": "0.14.0",
  "dashboard.filters": "0.13.0",
  "dashboard.design.css": "0.14.0",
  "dashboard.database-sharing": "0.14.0",
  "dashboard.team-server": "0.22.0",
  "dashboard.pages": "0.14.0",
  "dashboard.blocks": "0.14.0",
  "dashboard.studio.appearance": "0.21.0",
  "dashboard.studio.bi-blocks": "0.21.0",
  "dashboard.sources": "0.21.0",
  "dashboard.studio.sources": "0.21.0",
  "dashboard.present": "0.14.0",
  "dashboard.design.theme": "0.14.0",
  "dashboard.design.timeline": NEXT_FEATURE_VERSION,
  "dashboard.design.outline": NEXT_FEATURE_VERSION,
  "dashboard.blocks.app": NEXT_FEATURE_VERSION,
  "dashboard.studio.pivot": "0.14.0",
  "dashboard.studio.interactions": "0.14.0",
  "dashboard.studio.source-width": "0.19.0",
  "dashboard.period-range": "0.19.0",
  "dashboard.filters.column": "0.19.0",
  "dashboard.filters.multiple": "0.19.0",
  "er-diagram.clusters": "0.8.0",
  "er-diagram.text-export": "0.10.0",
  "versioning.branches.swimlanes": "0.8.0",
  "versioning.releases.generate": "0.8.0",
  "versioning.targets.customers": "0.8.0",
  "versioning.targets.team": "0.8.0",
  "versioning.seeds": "0.8.0",
  "versioning.tab-view": "0.8.0",
  "versioning.database": "0.10.0",
  "versioning.database.anonymized": "0.10.0",
  "versioning.database.policies": "0.10.0",
  "versioning.reviews": "0.10.0",
  "versioning.pipeline": "0.14.0",
  "versioning.working-copy": "0.14.0",
  "versioning.reviews.conversation": "0.15.0",
  "versioning.tickets": "0.15.0",
  "versioning.overview": "0.15.0",
  "versioning.targets.script": "0.15.0",
  "versioning.ignore": "0.15.0",
  "versioning.targets.baseline-deviations": "0.17.0",
  "versioning.targets.code-drift": "0.17.0",
  "versioning.releases.merge": "0.17.0",
  "versioning.targets.change-rollout": "0.17.0",
  "versioning.targets.align": "0.17.0",
  "versioning.targets.ledger": "0.17.0",
  "table.pagination.keyboard": "0.7.0",
  "table.infinite-scroll": "0.16.0",
  "table.filter.rules": "0.10.0",
  "table.filter.ai": "0.16.0",
  "table.cell.json-editor.pointer": "0.20.0",
  "table.cell.json-editor": "0.10.0",
  "table.extensions.table-json-viewer": "0.10.0",
  "query.select-row-limit": "0.7.0",
  "query.result-view": "0.14.0",
  "query.dml-preview": "0.14.0",
  "query.multi-target": "0.14.0",
  "query.tools.package-members": "0.15.0",
  "query.sqlplus-variables": "0.16.0",
  "query.sqlplus-scripts": "0.16.0",
  "query.sqlplus-session": "0.17.0",
  "query.script-output": "0.17.0",
  "query.server-output": "0.17.0",
  "query.analysis.index-advisor": "0.7.0",
  "query.analysis.plan-text": "0.16.0",
  "debugger.set-value": "0.16.0",
  "settings.about.crash-reports": "0.7.0",
  "settings.about.usage-metrics": "0.7.0",
  "settings.about.open-source-licenses": "0.8.0",
  "settings.about.update-channel": "0.14.0",
  "settings.about.version-history": "0.18.0",
  "settings.about.blog-suggestions": "0.16.0",
  "connections.baas.project-pages": "0.20.0",
  "connections.baas": "0.7.0",
  "connections.welcome": "0.14.0",
  "connections.import.external": "0.14.0",
  "connections.advanced.date-format": NEXT_FEATURE_VERSION,
  "connections.import.toad": NEXT_FEATURE_VERSION,
  "connections.open-window": "0.8.0",
  "connections.editor.command-tunnel": "0.10.0",
  "connections.editor.cloud-auth": "0.10.0",
  "connections.oracle-login": "0.16.0",
  "baas.supabase": "0.7.0",
  "baas.supabase.project-key-import": "0.7.0",
  "baas.supabase.backups": "0.7.0",
  "baas.supabase.self-hosted": "0.16.0",
  "baas.supabase.studio": "0.16.0",
  "baas.supabase.studio.overview": "0.16.0",
  "baas.supabase.studio.tables": "0.16.0",
  "baas.supabase.studio.sql": "0.16.0",
  "baas.supabase.studio.database": "0.16.0",
  "baas.supabase.studio.policies": "0.16.0",
  "baas.supabase.studio.auth": "0.16.0",
  "baas.supabase.studio.storage": "0.16.0",
  "baas.supabase.studio.functions": "0.16.0",
  "baas.supabase.studio.realtime": "0.16.0",
  "baas.supabase.studio.logs": "0.16.0",
  "baas.supabase.studio.settings": "0.16.0",
  "baas.firebase": "0.7.0",
  "baas.firebase.storage": "0.7.0",
  "baas.firebase.storage-upload": "0.7.0",
  "baas.firebase.auth": "0.7.0",
  "baas.firebase.firestore": "0.7.0",
  "baas.firebase.functions": "0.7.0",
  "baas.firebase.hosting": "0.7.0",
  "baas.firebase.hosting-releases": "0.7.0",
  "baas.appwrite": "0.7.0",
  "baas.appwrite.storage-upload": "0.7.0",
  "baas.appwrite.storage-manage": "0.7.0",
  "baas.appwrite.bucket-manage": "0.7.0",
  "baas.appwrite.users-manage": "0.7.0",
  "baas.appwrite.functions-manage": "0.7.0",
  "baas.appwrite.storage-details": "0.7.0",
  "baas.appwrite.function-details": "0.7.0",
  "baas.appwrite.site-details": "0.7.0",
  "baas.appwrite.rows": "0.7.0",
  "baas.appwrite.columns": "0.7.0",
  "baas.pocketbase": "0.7.0",
  "baas.pocketbase.manage": "0.7.0",
  "baas.pocketbase.collection-manage": "0.7.0",
  "baas.pocketbase.auth-manage": "0.7.0",
  "baas.convex": "0.7.0",
  "baas.convex.self-hosted": "0.16.0",
  "baas.convex.studio": "0.16.0",
  "baas.convex.studio.overview": "0.16.0",
  "baas.convex.studio.overview.insights": "0.18.0",
  "baas.convex.studio.data": "0.16.0",
  "baas.convex.studio.data.grid": "0.17.0",
  "baas.convex.studio.functions": "0.16.0",
  "baas.convex.studio.logs": "0.16.0",
  "baas.convex.studio.files": "0.16.0",
  "baas.convex.studio.schedules": "0.16.0",
  "baas.convex.studio.environment": "0.16.0",
  "baas.convex.studio.settings": "0.16.0",
  "baas.file-preview": "0.7.0",
  "settings.data.transfer": "0.7.0",
  "transfer.replace": "0.17.0",
  "transfer.tables": "0.17.0",
  "transfer.content": "0.17.0",
  "transfer.editor": "0.17.0",
  "settings.general.hide-own-schema": "0.8.0",
  "settings.general.dynamic-island": "0.10.0",
  "settings.general.sidebar-object-nav": "0.10.0",
  "settings.appearance.table-style": "0.14.0",
  "settings.appearance.filter-bar": "0.16.0",
  "settings.appearance.filter-mode": "0.19.0",
  "settings.appearance.filter-sorting": "0.20.0",
  "settings.appearance.filter-order-by": "0.23.0",
  "settings.appearance.seasonal": "0.15.0",
  "settings.appearance.themes": "0.17.0",
  "settings.appearance.themes.custom": "0.20.0",
  "settings.appearance.db-themes": "0.17.0",
  "query.transaction.changes": "0.7.0",
  "query.transaction.database-diff": "0.14.0",
  "query.transaction.fullscreen": "0.22.0",
  "query.transaction.dock": "0.22.0",
  "settings.editor.parameter-hints": "0.14.0",
  "settings.editor.plsql-warnings": "0.16.0",
  "settings.editor.plsql-warning-rules": "0.19.0",
  "sessions.server-info": "0.16.0",
  "tasks.sql-log": "0.16.0",
  "settings.editor.blank-line-terminator": "0.16.0",
  "compare.scroll-sync": "0.7.0",
  "compare.draft-toggle": "0.11.0",
  "schema-compare.snapshot": "0.16.0",
  "schema-compare.options.normalize": "0.16.0",
  "schema-compare.options.filter": "0.16.0",
  "schema-compare.rename-column": "0.16.0",
  "schema-compare.tabs": "0.17.0",
  "split.pane-tables": "0.8.0",
  "split.pane-objects": "0.8.0",
  "split.scroll-sync": "0.8.0",
  "split.saved-views": "0.16.0",
  "split.saved-views.shared": "0.17.0",
  "split.saved-views.tab-sets": "0.20.0",
  "split.saved-views.plus-menu": "0.20.0",
  "split.pane-tabs": "0.17.0",
  "split.master-tabs": "0.17.0",
  "split.master-tabs.close-group": "0.20.0",
  "settings.hotkeys.shortcut-hints": "0.17.0",
  "settings.extensions.extensions.openbao": "0.8.0",
  "settings.extensions.community-market": "0.8.0",
} as const;

export type NewFeatureId = keyof typeof NEW_FEATURES;

const STORAGE_PREFIX = "l8db.new-feature-seen";

type FeatureStorage = Pick<Storage, "getItem" | "setItem">;

export function featureStorageKey(id: NewFeatureId): string {
  return `${STORAGE_PREFIX}:${NEW_FEATURES[id]}:${id}`;
}

function releaseOf(version: string): string {
  return version.replace(/-.*$/, "");
}

const featureIdsByVersion = new Map<string, NewFeatureId[]>();

function currentFeatureIds(version: string): NewFeatureId[] {
  let ids = featureIdsByVersion.get(version);
  if (!ids) {
    const release = releaseOf(version);
    ids = (Object.keys(NEW_FEATURES) as NewFeatureId[]).filter(
      (id) => NEW_FEATURES[id] === release,
    );
    featureIdsByVersion.set(version, ids);
  }
  return ids;
}

export function hasNewFeatures(
  scope: string | undefined,
  seen: ReadonlySet<NewFeatureId>,
  version = appVersion,
  ai = aiEnabled(),
  badges = newFeatureBadgesEnabled(),
): boolean {
  if (!scope || !badges) return false;
  return currentFeatureIds(version).some(
    (id) =>
      !seen.has(id) && (id === scope || id.startsWith(`${scope}.`)) && (ai || !isAiFeatureId(id)),
  );
}

export const newFeatureBadgesEnabled = () => useSettingsStore.getState().newFeatureBadges;

export const useNewFeatureBadgesEnabled = () =>
  useSyncExternalStore(
    useSettingsStore.subscribe,
    newFeatureBadgesEnabled,
    newFeatureBadgesEnabled,
  );

export function createNewFeatureStore(storage: FeatureStorage | null, version = appVersion) {
  const release = releaseOf(version);
  const listeners = new Set<() => void>();

  const readSeen = () => {
    const result = new Set<NewFeatureId>();
    if (!storage) return result;
    for (const [id, introducedIn] of Object.entries(NEW_FEATURES) as [NewFeatureId, string][]) {
      if (introducedIn !== release) continue;
      try {
        if (storage.getItem(featureStorageKey(id)) === "1") result.add(id);
      } catch {
        return result;
      }
    }
    return result;
  };

  let snapshot = readSeen();
  let changedAt = 0;

  const publish = (next: Set<NewFeatureId>) => {
    if (next.size === snapshot.size && [...next].every((id) => snapshot.has(id))) return;
    snapshot = next;
    changedAt = Date.now();
    for (const listener of listeners) listener();
  };

  return {
    getSnapshot: () => snapshot,
    changedWithin: (ms: number) => Date.now() - changedAt < ms,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    markSeen: (id: NewFeatureId) => {
      if (NEW_FEATURES[id] !== release || snapshot.has(id)) return;
      try {
        storage?.setItem(featureStorageKey(id), "1");
      } catch {
        publish(new Set([...snapshot, id]));
        return;
      }
      publish(new Set([...snapshot, id]));
    },
    markAllSeen: () => {
      const ids = currentFeatureIds(version);
      for (const id of ids) {
        try {
          storage?.setItem(featureStorageKey(id), "1");
        } catch {
          break;
        }
      }
      publish(new Set(ids));
    },
    refresh: () => publish(readSeen()),
  };
}

export function createFeatureDwell(durationMs: number, onDone: (id: NewFeatureId) => void) {
  const elapsed = new Map<NewFeatureId, number>();
  return (id: NewFeatureId) => {
    const startedAt = Date.now();
    const timer = setTimeout(() => onDone(id), Math.max(0, durationMs - (elapsed.get(id) ?? 0)));
    return () => {
      clearTimeout(timer);
      elapsed.set(id, (elapsed.get(id) ?? 0) + Date.now() - startedAt);
    };
  };
}

function browserStorage(): FeatureStorage | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

const store = createNewFeatureStore(browserStorage());

if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
  window.addEventListener("storage", (event) => {
    if (event.key === null || event.key.startsWith(`${STORAGE_PREFIX}:`)) store.refresh();
  });
}

export function markNewFeatureSeen(id: NewFeatureId): void {
  store.markSeen(id);
}

export function markAllNewFeaturesSeen(): void {
  store.markAllSeen();
}

export function newFeatureJustSeen(): boolean {
  return store.changedWithin(250);
}

export function useSeenNewFeatures(): ReadonlySet<NewFeatureId> {
  useAiEnabled();
  useNewFeatureBadgesEnabled();
  return useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
}

export function useHasNewFeatures(scope: string | undefined): boolean {
  useAiEnabled();
  useNewFeatureBadgesEnabled();
  const get = () => hasNewFeatures(scope, store.getSnapshot());
  return useSyncExternalStore(store.subscribe, get, get);
}

export function useHasAnyNewFeatures(): boolean {
  const ai = useAiEnabled();
  const enabled = useNewFeatureBadgesEnabled();
  const get = () => {
    if (!enabled) return false;
    const seen = store.getSnapshot();
    return currentFeatureIds(appVersion).some((id) => !seen.has(id) && (ai || !isAiFeatureId(id)));
  };
  return useSyncExternalStore(store.subscribe, get, get);
}

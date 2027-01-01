import { useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { useVirtualizer } from "@tanstack/react-virtual";
import { Check, PanelsTopLeft, Plus, Search, Settings, Unplug, X } from "lucide-react";
import { motion, useReducedMotion } from "motion/react";
import {
  type ReactNode,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { ConnectionStatusIndicator } from "@/components/connection-status-indicator";
import { FeatureEmptyState } from "@/components/feature-empty-state/feature-empty-state";
import { NewBadge } from "@/components/new-badge";
import { ProviderLogo } from "@/components/provider-logo";
import { Spinner } from "@/components/ui/spinner";
import {
  baasDatabaseRows,
  baasStudioOf,
  convexDatabase,
  selfHostedConvexDeployment,
} from "@/features/baas/baas-database";
import { type BaasConnection, useBaasConnections } from "@/features/baas/use-baas-connections";
import { disconnectActiveConnection } from "@/features/connections/disconnect-button";
import { groupByServer, sortServerGroups } from "@/lib/connection-groups";
import { connectionSummary, providerFor } from "@/lib/connection-url";
import {
  type SavedConnection,
  sortConnectionsByName,
  useConnectionsStore,
} from "@/lib/connections";
import { useNewFeatureVisibility } from "@/lib/hooks/use-new-feature-visibility";
import { onPress } from "@/lib/press";
import { compileSearchPatterns, searchMatcher } from "@/lib/regex-search";
import { useRegexEnabled } from "@/lib/regex-search-prefs";
import { cn } from "@/lib/utils";

const ROW_HEIGHT = 44;
const HEADING_HEIGHT = 27;
const LIST_PADDING = 4;

interface PickerRow {
  id: string;
  name: string;
  providerId: string;
  connection?: SavedConnection;
  baas?: BaasConnection;
  groupLabel: string;
  favorite: boolean;
  detail: string;
  searchText: string;
}

interface SidebarConnectionPickerPanelProps {
  activeConnection: SavedConnection | null;
  activeId: string | undefined;
  busyId: string | null;
  isSwitching: boolean;
  current?: { id: string; name: string; providerId: string };
  actions?: { label: string; icon: ReactNode; onSelect: () => void }[];
  onSelect: (id: string) => void;
  onConnectSupabase: (project: BaasConnection) => void;
  onClose: () => void;
  onCloseAndFocus: () => void;
  onPanelHeight: (height: number) => void;
}

export function SidebarConnectionPickerPanel({
  activeConnection,
  activeId,
  busyId,
  isSwitching,
  current,
  actions,
  onSelect,
  onConnectSupabase,
  onClose,
  onCloseAndFocus,
  onPanelHeight,
}: SidebarConnectionPickerPanelProps) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const reduceMotion = useReducedMotion();
  const connections = useConnectionsStore((state) => state.connections);
  const favoriteServerKeys = useConnectionsStore((state) => state.favoriteServerKeys);
  const serverOrder = useConnectionsStore((state) => state.serverOrder);
  const hostGroupRules = useConnectionsStore((state) => state.hostGroupRules);
  const regexEnabled = useRegexEnabled("sidebar");
  const [query, setQuery] = useState("");
  const [highlighted, setHighlighted] = useState(0);
  const searchRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const listId = useId();
  const baasConnections = useBaasConnections(true);
  const studioFeature = useNewFeatureVisibility<HTMLButtonElement>("sidebar.connection.studio");
  const studio = useMemo(
    () => (activeConnection && !current ? baasStudioOf(activeConnection, baasConnections) : null),
    [activeConnection, baasConnections, current],
  );

  const groups = useMemo(
    () =>
      sortServerGroups(
        groupByServer(sortConnectionsByName(connections), hostGroupRules),
        favoriteServerKeys,
        serverOrder,
      ),
    [connections, favoriteServerKeys, hostGroupRules, serverOrder],
  );

  const rows = useMemo<PickerRow[]>(
    () =>
      groups.flatMap((group) =>
        group.connections.map((connection) => {
          const endpoint = connectionSummary(connection.connectionString, connection.kind);
          const address = endpoint.port ? `${endpoint.host}:${endpoint.port}` : endpoint.host;
          return {
            id: connection.id,
            name: connection.name,
            providerId: providerFor(connection).id,
            connection,
            groupLabel: group.label,
            favorite: Boolean(connection.favorite || favoriteServerKeys.includes(group.key)),
            detail: [endpoint.database, address].filter(Boolean).join(" · "),
            searchText: [
              group.label,
              connection.name,
              connection.kind,
              endpoint.host,
              endpoint.port,
              endpoint.database,
              endpoint.user,
              ...(connection.tags?.map((tag) => tag.name) ?? []),
            ].join("\0"),
          };
        }),
      ),
    [favoriteServerKeys, groups],
  );

  const baasRows = useMemo<PickerRow[]>(
    () =>
      baasDatabaseRows(connections, baasConnections).map((item) => ({
        id: `baas:${item.provider}:${item.id}`,
        name: item.name,
        providerId: item.provider,
        baas: item,
        groupLabel: item.provider,
        favorite: false,
        detail: item.detail,
        searchText: [item.provider, item.name, item.detail].join("\0"),
      })),
    [baasConnections, connections],
  );

  const visible = useMemo(() => {
    const trimmed = query.trim();
    const matches = searchMatcher(
      trimmed,
      regexEnabled && trimmed ? compileSearchPatterns(trimmed, { global: false }) : null,
    );
    return [...rows, ...baasRows]
      .filter((row) => !matches || matches(row.searchText))
      .sort((a, b) => {
        const priority = (row: PickerRow) => (row.id === activeId ? 0 : row.favorite ? 1 : 2);
        return priority(a) - priority(b);
      });
  }, [activeId, baasRows, query, regexEnabled, rows]);

  const groupOf = (row: PickerRow) =>
    row.id === activeId ? "Aktuell" : row.favorite ? "Favoriten" : "Weitere";
  const headingOf = (index: number) => {
    const group = groupOf(visible[index]);
    return query || (index > 0 && group === groupOf(visible[index - 1])) ? null : group;
  };
  const virtualizer = useVirtualizer({
    count: visible.length,
    getScrollElement: () => listRef.current,
    estimateSize: (index) => (headingOf(index) ? HEADING_HEIGHT : 0) + ROW_HEIGHT,
    getItemKey: (index) => visible[index].id,
    overscan: 8,
    paddingStart: LIST_PADDING,
    paddingEnd: LIST_PADDING,
  });

  useLayoutEffect(() => {
    const panel = panelRef.current;
    if (!panel) return;
    const measure = () => onPanelHeight(panel.offsetHeight + 2);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(panel);
    return () => observer.disconnect();
  }, [onPanelHeight]);

  useEffect(() => {
    const frame = requestAnimationFrame(() => searchRef.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, []);

  useEffect(() => {
    if (visible.length) virtualizer.scrollToIndex(Math.min(highlighted, visible.length - 1));
  }, [highlighted, visible.length, virtualizer]);

  function select(row: PickerRow) {
    if (isSwitching) return;
    onCloseAndFocus();
    if (row.id === activeId) return;
    if (!row.baas) return onSelect(row.id);
    const convex = selfHostedConvexDeployment(row.baas);
    if (convex) onSelect(convexDatabase(convex).id);
    else if (row.baas.provider === "supabase" && row.baas.id) onConnectSupabase(row.baas);
    else
      void navigate({
        to: "/baas",
        search: { provider: row.baas.provider, id: row.baas.id || undefined },
      });
  }

  function onSearchKeyDown(event: React.KeyboardEvent<HTMLInputElement>) {
    if (event.key === "Escape") {
      event.preventDefault();
      onCloseAndFocus();
      return;
    }
    if (event.altKey && /^[1-3]$/.test(event.key)) {
      const target = visible[Number(event.key) - 1];
      if (target) {
        event.preventDefault();
        select(target);
      }
      return;
    }
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      setHighlighted((currentIndex) =>
        visible.length
          ? (currentIndex + (event.key === "ArrowDown" ? 1 : -1) + visible.length) % visible.length
          : 0,
      );
    }
    if (event.key === "Enter" && visible.length) {
      event.preventDefault();
      select(visible[Math.min(highlighted, visible.length - 1)]);
    }
  }

  return (
    <motion.div
      ref={panelRef}
      initial={reduceMotion ? false : { opacity: 0, y: 5 }}
      animate={{ opacity: 1, y: 0 }}
      exit={
        reduceMotion ? undefined : { opacity: 0, transition: { duration: 0.09, ease: "easeOut" } }
      }
      transition={{
        duration: reduceMotion ? 0 : 0.18,
        ease: "easeOut",
        delay: reduceMotion ? 0 : 0.04,
      }}
    >
      <div className="flex h-10 items-center gap-2 border-b border-border/70 px-3">
        <Search className="size-3.5 shrink-0 text-muted-foreground" />
        <input
          ref={searchRef}
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            setHighlighted(0);
          }}
          onKeyDown={onSearchKeyDown}
          role="combobox"
          aria-expanded={true}
          aria-controls={listId}
          aria-activedescendant={
            visible.length ? `${listId}-${Math.min(highlighted, visible.length - 1)}` : undefined
          }
          aria-label="Verbindungen suchen"
          placeholder="Verbindung oder Host suchen…"
          autoComplete="off"
          spellCheck={false}
          className="min-w-0 flex-1 bg-transparent text-xs outline-none placeholder:text-muted-foreground"
        />
        <button
          type="button"
          aria-label="Schnellwechsel schließen"
          onClick={onCloseAndFocus}
          className="grid size-6 shrink-0 place-items-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
        >
          <X className="size-3.5" />
        </button>
      </div>
      <div
        id={listId}
        ref={listRef}
        role="listbox"
        aria-label="Gespeicherte Verbindungen"
        className="max-h-[min(40rem,calc(100dvh-12.5rem))] min-h-12 overflow-y-auto overscroll-contain"
      >
        {connections.length === 0 && baasRows.length === 0 ? (
          <FeatureEmptyState
            icon={Unplug}
            title="Keine Verbindungen gespeichert"
            illustration="connect"
            className="py-5"
            action={{
              label: "Verbindung hinzufügen",
              icon: Plus,
              onClick: () => {
                onCloseAndFocus();
                void navigate({ to: "/connections" });
              },
            }}
          />
        ) : visible.length === 0 ? (
          <p className="px-3 py-5 text-center text-xs text-muted-foreground">Keine Treffer</p>
        ) : (
          <div className="relative" style={{ height: virtualizer.getTotalSize() }}>
            {virtualizer.getVirtualItems().map(({ index, key, start }) => {
              const row = visible[index];
              const active = row.id === activeId;
              const heading = headingOf(index);
              return (
                <div
                  key={key}
                  ref={virtualizer.measureElement}
                  data-index={index}
                  className="absolute inset-x-0 top-0"
                  style={{ transform: `translateY(${start}px)` }}
                >
                  {heading && (
                    <div className="px-3 pb-1 pt-2 text-[10px] font-medium text-muted-foreground">
                      {heading}
                    </div>
                  )}
                  <button
                    id={`${listId}-${index}`}
                    data-connection-index={index}
                    type="button"
                    role="option"
                    aria-selected={active}
                    aria-posinset={index + 1}
                    aria-setsize={visible.length}
                    disabled={isSwitching}
                    onMouseEnter={() => setHighlighted(index)}
                    tabIndex={0}
                    {...onPress((event) => {
                      event.preventDefault();
                      select(row);
                    })}
                    className={cn(
                      "flex h-11 w-full min-w-0 items-center gap-2 px-3 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:opacity-50",
                      index === highlighted
                        ? "bg-primary/9"
                        : active
                          ? "bg-primary/[0.06]"
                          : "hover:bg-muted/60",
                    )}
                  >
                    <span className="relative grid size-7 shrink-0 place-items-center rounded-md bg-muted/60">
                      <ProviderLogo
                        providerId={row.providerId}
                        kind={row.connection?.kind}
                        className="size-4"
                      />
                      {row.connection && (
                        <ConnectionStatusIndicator
                          connectionId={row.connection.id}
                          className="absolute -bottom-0.5 -right-0.5 rounded-full bg-background"
                        />
                      )}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="flex min-w-0 items-center gap-1">
                        <span className="truncate text-xs font-medium">{row.name}</span>
                        {row.connection?.tags?.[0] && (
                          <span
                            className="max-w-16 shrink-0 truncate rounded px-1 font-mono text-[10px] text-white"
                            style={{ backgroundColor: row.connection.tags[0].color }}
                          >
                            {row.connection.tags[0].name}
                          </span>
                        )}
                      </span>
                      <span className="block truncate font-mono text-[10px] text-muted-foreground">
                        {row.detail || row.groupLabel}
                      </span>
                    </span>
                    {busyId === row.id ? (
                      <Spinner className="size-3.5 shrink-0" />
                    ) : index < 3 ? (
                      <kbd className="shrink-0 rounded border px-1 font-mono text-[10px] text-muted-foreground">
                        {index + 1}
                      </kbd>
                    ) : active ? (
                      <Check className="size-3.5 shrink-0 text-primary" />
                    ) : null}
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </div>
      <div className="border-t border-border/70 px-1 py-1">
        {actions?.map((action) => (
          <button
            key={action.label}
            type="button"
            onClick={() => {
              onClose();
              action.onSelect();
            }}
            className="flex h-8 w-full items-center gap-2 rounded-md px-2 text-left text-xs hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring [&_svg]:size-3.5 [&_svg]:text-muted-foreground"
          >
            {action.icon} {action.label}
          </button>
        ))}
        {studio && (
          <button
            ref={studioFeature.ref}
            type="button"
            onClick={() => {
              onClose();
              void navigate({ to: "/baas", search: studio });
            }}
            className="flex h-8 w-full items-center gap-2 rounded-md px-2 text-left text-xs hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring"
          >
            <PanelsTopLeft className="size-3.5 text-muted-foreground" />
            {studio.provider === "supabase" ? "Supabase" : "Convex"} Studio
            {studioFeature.isNew && <NewBadge />}
          </button>
        )}
        {activeConnection && !current && (
          <button
            type="button"
            disabled={isSwitching}
            onClick={() => {
              onClose();
              void disconnectActiveConnection(queryClient);
            }}
            className="flex h-8 w-full items-center gap-2 rounded-md px-2 text-left text-xs hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
          >
            <Unplug className="size-3.5 text-muted-foreground" /> Verbindung trennen
          </button>
        )}
        <Link
          to="/connections"
          onClick={onClose}
          className="flex h-8 w-full items-center gap-2 rounded-md px-2 text-xs hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring"
        >
          <Settings className="size-3.5 text-muted-foreground" /> Verbindungen verwalten
        </Link>
      </div>
      <div className="flex items-center justify-between border-t border-border/70 px-3 py-1.5 text-[10px] text-muted-foreground">
        <span>↑ ↓ · ↵ · ⌥1–3</span>
        <span>esc schließen</span>
      </div>
    </motion.div>
  );
}

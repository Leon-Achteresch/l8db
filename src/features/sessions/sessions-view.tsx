import { useQueryClient } from "@tanstack/react-query";
import { ActivityIcon, CalendarClockIcon, LockIcon, ServerIcon } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { FeatureEmptyState } from "@/components/feature-empty-state/feature-empty-state";
import { NewBadge } from "@/components/new-badge";
import { Badge } from "@/components/ui/badge";
import { Spinner } from "@/components/ui/spinner";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { TableDataError } from "@/features/table/table-data-error";
import { useActiveConnection } from "@/lib/connections";
import { cancelSession, terminateSession } from "@/lib/db";
import { useActiveCapabilities, useActiveDatabase } from "@/lib/db-selection";
import { appear } from "@/lib/motion-presets";
import { useHasNewFeatures } from "@/lib/new-features";
import { useLocksQuery, useSessionsQuery } from "@/lib/queries";
import { sessionActionMessage, sessionIdLabel } from "@/lib/session-actions";
import {
  type BlockingInfo,
  computeBlocking,
  EMPTY_SESSION_FILTERS,
  filterSessions,
  groupSessions,
  type SessionFilters,
  sessionStates,
} from "@/lib/session-filters";
import { useSessionViewPrefs } from "@/lib/session-view-prefs";
import { effectiveConnectionString } from "@/lib/ssh";
import { tabStateKey, useTabState } from "@/lib/tab-state";
import { SchedulerJobsPanel } from "./scheduler-jobs-panel";
import { SessionsFilterBar } from "./sessions-filter-bar";
import { LocksTable } from "./sessions-view/locks-table";
import { ServerInfoPanel } from "./sessions-view/server-info-panel";
import { SessionsTableBody } from "./sessions-view/sessions-table-body";

export function SessionsView() {
  const connection = useActiveConnection();
  const database = useActiveDatabase();
  const queryClient = useQueryClient();
  const scope = `tool:sessions:${connection?.id ?? ""}`;
  const [tab, setTab] = useTabState(tabStateKey(scope, "tab"), "sessions");
  const [actingPid, setActingPid] = useState<number | null>(null);
  const [filters, setFilters] = useTabState<SessionFilters>(
    tabStateKey(scope, "filters"),
    EMPTY_SESSION_FILTERS,
  );
  const [highlightedPid, setHighlightedPid] = useState<number | null>(null);
  const { data: sessions, isLoading, isError, error, refetch } = useSessionsQuery();
  const { data: locks, error: locksError, refetch: refetchLocks } = useLocksQuery();
  const idLabel = sessionIdLabel(connection?.kind);
  const capabilities = useActiveCapabilities();
  const showBlocking = Boolean(capabilities?.sessions && capabilities?.locks);
  const serverInfoNew = useHasNewFeatures("sessions.server-info");
  const grouping = useSessionViewPrefs((s) => s.grouping);
  const collapsedGroups = useSessionViewPrefs((s) => s.collapsedGroups);
  const setGrouping = useSessionViewPrefs((s) => s.setGrouping);
  const toggleGroup = useSessionViewPrefs((s) => s.toggleGroup);
  const setCollapsedGroups = useSessionViewPrefs((s) => s.setCollapsedGroups);

  const allSessions = useMemo(() => sessions ?? [], [sessions]);
  const blocking = useMemo(
    () => (showBlocking ? computeBlocking(allSessions) : new Map<number, BlockingInfo>()),
    [allSessions, showBlocking],
  );
  const blockedCount = useMemo(
    () => [...blocking.values()].filter((info) => info.blockedBy.length > 0).length,
    [blocking],
  );
  const states = useMemo(() => sessionStates(allSessions), [allSessions]);
  const deferredFilters = useDeferredValue(filters);
  const filtered = useMemo(
    () => filterSessions(allSessions, deferredFilters),
    [allSessions, deferredFilters],
  );
  const [scrollElement, setScrollElement] = useState<HTMLDivElement | null>(null);
  const scrollToPid = useRef<((pid: number) => void) | null>(null);
  const groups = useMemo(() => groupSessions(filtered, grouping), [filtered, grouping]);

  useEffect(() => {
    if (highlightedPid === null) return;
    const timer = window.setTimeout(() => setHighlightedPid(null), 2500);
    return () => window.clearTimeout(timer);
  }, [highlightedPid]);

  const jumpToSession = (pid: number) => {
    const target = filtered.find((s) => s.pid === pid);
    if (!target) {
      toast.info(
        allSessions.some((s) => s.pid === pid)
          ? `Sitzung ${pid} ist durch die Filter ausgeblendet.`
          : `Sitzung ${pid} ist nicht mehr vorhanden.`,
      );
      return;
    }
    if (grouping !== "none") {
      const key = grouping === "user" ? target.user : target.application || "";
      if (collapsedGroups.includes(key)) toggleGroup(key);
    }
    setHighlightedPid(pid);
    window.requestAnimationFrame(() => scrollToPid.current?.(pid));
  };

  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: ["sessions"] });
    void queryClient.invalidateQueries({ queryKey: ["locks"] });
  };

  const handleCancel = async (pid: number) => {
    if (!connection) return;
    setActingPid(pid);
    try {
      const cancelled = await cancelSession(
        connection.kind,
        effectiveConnectionString(connection),
        pid,
        database ?? undefined,
      );
      (cancelled ? toast.success : toast.info)(
        sessionActionMessage("cancel", cancelled, connection.kind, pid),
      );
      refresh();
    } catch (err) {
      toast.error(typeof err === "string" ? err : String(err));
    } finally {
      setActingPid(null);
    }
  };

  const handleTerminate = async (pid: number) => {
    if (!connection) return;
    if (
      !window.confirm(
        `Sitzung mit ${idLabel} ${pid} wirklich beenden? Offene Transaktionen gehen verloren.`,
      )
    )
      return;
    setActingPid(pid);
    try {
      const terminated = await terminateSession(
        connection.kind,
        effectiveConnectionString(connection),
        pid,
        database ?? undefined,
      );
      (terminated ? toast.success : toast.info)(
        sessionActionMessage("terminate", terminated, connection.kind, pid),
      );
      refresh();
    } catch (err) {
      toast.error(typeof err === "string" ? err : String(err));
    } finally {
      setActingPid(null);
    }
  };

  const actions = useRef({ jumpToSession, handleCancel, handleTerminate });
  actions.current = { jumpToSession, handleCancel, handleTerminate };
  const onJump = useCallback((pid: number) => actions.current.jumpToSession(pid), []);
  const onCancel = useCallback((pid: number) => void actions.current.handleCancel(pid), []);
  const onTerminate = useCallback((pid: number) => void actions.current.handleTerminate(pid), []);

  if (!connection) {
    return (
      <div className="flex flex-1 items-center justify-center p-6">
        <p className="text-sm text-muted-foreground">Keine Verbindung aktiv.</p>
      </div>
    );
  }

  return (
    <main className="mx-auto flex h-full w-full max-w-6xl min-h-0 flex-col gap-4 p-6">
      <header className="flex shrink-0 items-center gap-2">
        <ActivityIcon className="size-5 text-primary" />
        <h1 className="text-xl font-bold tracking-tight">Sitzungen & Locks</h1>
        <AnimatePresence initial={false}>
          {!(isError && sessions === undefined) && (
            <motion.span
              key="presence"
              {...appear("fade")}
              className="text-xs text-muted-foreground"
            >
              aktualisiert alle 5 s
            </motion.span>
          )}
        </AnimatePresence>
        {blockedCount > 0 && (
          <Badge variant="destructive" className="ml-2 px-1.5 py-0 text-[10px]">
            {blockedCount} blockiert
          </Badge>
        )}
      </header>

      <Tabs value={tab} onValueChange={setTab} className="flex min-h-0 flex-1 flex-col">
        <TabsList className="w-fit shrink-0">
          <TabsTrigger value="sessions" className="gap-1.5 text-xs">
            <ActivityIcon className="size-3.5" />
            Sitzungen (
            {filtered.length === allSessions.length
              ? allSessions.length
              : `${filtered.length}/${allSessions.length}`}
            )
          </TabsTrigger>
          <TabsTrigger value="locks" className="gap-1.5 text-xs">
            <LockIcon className="size-3.5" />
            Locks ({locks?.length ?? 0})
          </TabsTrigger>
          {capabilities?.scheduler_jobs && (
            <TabsTrigger value="jobs" className="gap-1.5 text-xs">
              <CalendarClockIcon className="size-3.5" />
              Jobs
            </TabsTrigger>
          )}
          {capabilities?.server_info && (
            <TabsTrigger value="server" className="gap-1.5 text-xs">
              <ServerIcon className="size-3.5" />
              Verbindung
              {serverInfoNew && <NewBadge />}
            </TabsTrigger>
          )}
        </TabsList>

        <TabsContent value="server" className="min-h-0 flex-1 overflow-auto rounded-lg border">
          <ServerInfoPanel />
        </TabsContent>

        <TabsContent value="jobs" className="flex min-h-0 flex-1 flex-col gap-2">
          <div className="min-h-0 flex-1 overflow-auto rounded-lg border">
            <SchedulerJobsPanel />
          </div>
        </TabsContent>

        <TabsContent value="sessions" className="flex min-h-0 flex-1 flex-col gap-2">
          <SessionsFilterBar
            filters={filters}
            onFiltersChange={setFilters}
            states={states}
            grouping={grouping}
            onGroupingChange={setGrouping}
            shown={filtered.length}
            total={allSessions.length}
            groupCount={groups.length}
            onExpandAll={() => setCollapsedGroups([])}
            onCollapseAll={() => setCollapsedGroups(groups.map((g) => g.key))}
          />
          <div ref={setScrollElement} className="min-h-0 flex-1 overflow-auto rounded-lg border">
            {isLoading ? (
              <div className="flex items-center justify-center gap-2 p-8 text-sm text-muted-foreground">
                <Spinner />
                Lade Sitzungen…
              </div>
            ) : isError ? (
              <TableDataError
                title="Sitzungen konnten nicht geladen werden"
                error={error}
                onRetry={() => void refetch()}
              />
            ) : (
              <table className="w-full text-xs">
                <thead className="sticky top-0 bg-muted/60 text-left text-muted-foreground">
                  <tr>
                    <th className="px-3 py-2 font-medium">{idLabel}</th>
                    <th className="px-3 py-2 font-medium">Benutzer</th>
                    <th className="px-3 py-2 font-medium">App</th>
                    <th className="px-3 py-2 font-medium">Status</th>
                    <th className="px-3 py-2 font-medium">Blockierung</th>
                    <th className="px-3 py-2 font-medium">Wartet auf</th>
                    <th className="px-3 py-2 font-medium">Query</th>
                    <th className="px-3 py-2 font-medium">Start</th>
                    <th className="px-3 py-2 text-right font-medium">Aktionen</th>
                  </tr>
                </thead>
                <SessionsTableBody
                  groups={groups}
                  grouping={grouping}
                  collapsedGroups={collapsedGroups}
                  blocking={blocking}
                  highlightedPid={highlightedPid}
                  actingPid={actingPid}
                  onToggleGroup={toggleGroup}
                  onJump={onJump}
                  onCancel={onCancel}
                  onTerminate={onTerminate}
                  scrollElement={scrollElement}
                  scrollToPid={scrollToPid}
                />
              </table>
            )}
            {!isLoading && !isError && filtered.length === 0 && (
              <FeatureEmptyState
                icon={ActivityIcon}
                title={allSessions.length === 0 ? "Keine Sitzungen" : "Kein Treffer für die Filter"}
              />
            )}
          </div>
        </TabsContent>

        <TabsContent value="locks" className="min-h-0 flex-1 overflow-auto rounded-lg border">
          {locksError ? (
            <TableDataError
              title="Locks konnten nicht geladen werden"
              error={locksError}
              onRetry={() => void refetchLocks()}
            />
          ) : (
            <LocksTable locks={locks} idLabel={idLabel} />
          )}
        </TabsContent>
      </Tabs>
    </main>
  );
}

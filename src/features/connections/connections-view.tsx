import { useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { ArrowLeft, Upload } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { PresenceButton } from "@/components/motion/presence-button";
import { NewBadge } from "@/components/new-badge";
import { Button } from "@/components/ui/button";
import { BAAS_PROVIDERS } from "@/features/baas/baas-providers";
import { useBaasConnections } from "@/features/baas/use-baas-connections";
import { disconnectActiveConnection } from "@/features/connections/disconnect-button";
import { groupKey, type HostGroupRule, type ServerGroup } from "@/lib/connection-groups";
import { type SavedConnection, useConnectionsStore } from "@/lib/connections";
import { useConnectionsRequest } from "@/lib/connections-request";
import { openAppWindow } from "@/lib/db";
import { appear, presence } from "@/lib/motion-presets";
import { useHasNewFeatures } from "@/lib/new-features";
import { supports } from "@/lib/providers";
import { activateConnectionWithToast, useConnectionSwitch } from "@/lib/ssh";
import { ConnectionBulkEditDialog } from "./connection-bulk-edit-dialog";
import { ConnectionEditor } from "./connection-editor";
import { ConnectionExportDialog } from "./connection-export-dialog";
import { ConnectionImportDialog } from "./connection-import-dialog";
import { ConnectionPickCard } from "./connection-pick-card";
import { cardGridKeyDown } from "./connections-view/card-keys";
import { CloudProjectCards } from "./connections-view/cloud-project-cards";
import { ConnectionCardSlot } from "./connections-view/connection-card-slot";
import { createConnectionListing } from "./connections-view/connection-listing";
import { DeleteConnectionDialog } from "./connections-view/delete-connection-dialog";
import { DeleteServerGroupDialog } from "./connections-view/delete-group-dialog";
import { ConnectionsEmptyState } from "./connections-view/empty-state";
import { ConnectionsGroupedLayout } from "./connections-view/grouped-layout";
import { ConnectionsNoFavoritesState } from "./connections-view/no-favorites-state";
import { ConnectionsNoResultsState } from "./connections-view/no-results-state";
import { ConnectionServerGroupSection } from "./connections-view/server-group-section";
import { setSchemasToUser } from "./connections-view/set-schemas-to-user";
import { ConnectionsToolbar } from "./connections-view/toolbar";
import { HostGroupRulesDialog } from "./host-group-rules-dialog";
import { SecretStorageNotice } from "./secret-storage-notice";

const EAGER_CARDS = 24;

export function ConnectionsView() {
  const connections = useConnectionsStore((state) => state.connections);
  const connecting = useRef(false);
  const activeId = useConnectionsStore((state) => state.activeId);
  const favoriteServerKeys = useConnectionsStore((state) => state.favoriteServerKeys);
  const serverOrder = useConnectionsStore((state) => state.serverOrder);
  const hostGroupRules = useConnectionsStore((state) => state.hostGroupRules);
  const [rulesDialog, setRulesDialog] = useState<{
    draft: Omit<HostGroupRule, "id"> | null;
  } | null>(null);
  const [editorId, setEditorId] = useState<string | null>(null);
  const [template, setTemplate] = useState<SavedConnection | null>(null);
  const [initialUrl, setInitialUrl] = useState<string | undefined>();
  const [deleteId, setDeleteId] = useState<string | null>(null);
  const [favoritesRequested, setFavoritesOnly] = useState(false);
  const [query, setQuery] = useState("");
  const [selectedKey, setSelectedKey] = useState("all");
  const [exportOpen, setExportOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [listRoot, setListRoot] = useState<Element | null>(null);
  const importIsNew = useHasNewFeatures("connections.import");
  const [bulkGroup, setBulkGroup] = useState<ServerGroup | null>(null);
  const [deleteGroup, setDeleteGroup] = useState<ServerGroup | null>(null);
  const toggleFavorite = useConnectionsStore((state) => state.toggleFavorite);
  const toggleServerFavorite = useConnectionsStore((state) => state.toggleServerFavorite);
  const setServerOrder = useConnectionsStore((state) => state.setServerOrder);
  const duplicateConnection = useConnectionsStore((state) => state.duplicateConnection);
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const selected = connections.find((connection) => connection.id === editorId);
  const deleting = connections.find((connection) => connection.id === deleteId);
  const activeConnection = connections.find((connection) => connection.id === activeId);
  const allBaasConnections = useBaasConnections();
  const listing = useMemo(
    () =>
      createConnectionListing(
        connections,
        allBaasConnections,
        hostGroupRules,
        favoriteServerKeys,
        serverOrder,
      ),
    [connections, allBaasConnections, hostGroupRules, favoriteServerKeys, serverOrder],
  );
  const favoritesOnly = listing.count > 0 && favoritesRequested;
  const allGroups = listing.groups;
  const { connections: filtered, groups } = useMemo(
    () => listing.filter(query, favoritesOnly),
    [listing, query, favoritesOnly],
  );
  const grouped = allGroups.some((group) => group.connections.length > 1 || group.ruleId);
  const needle = query.trim().toLowerCase();
  const totalConnections = listing.count + allBaasConnections.length;
  const baasConnections = useMemo(() => {
    if (favoritesOnly) return [];
    if (!needle) return allBaasConnections;
    return allBaasConnections.filter((item) =>
      [item.name, item.detail, item.provider].some((value) => value.toLowerCase().includes(needle)),
    );
  }, [allBaasConnections, favoritesOnly, needle]);
  const cloudGroups = useMemo(
    () =>
      BAAS_PROVIDERS.map((provider) => ({
        key: `cloud|${provider.id}`,
        provider: provider.id,
        name: provider.name,
        count: baasConnections.filter((item) => item.provider === provider.id).length,
      })).filter((group) => group.count > 0),
    [baasConnections],
  );
  const effectiveKey =
    selectedKey === "all" ||
    groups.some((group) => group.key === selectedKey) ||
    cloudGroups.some((group) => group.key === selectedKey)
      ? selectedKey
      : "all";
  const cloudKey = effectiveKey.startsWith("cloud|") ? effectiveKey.slice(6) : null;
  const displayGroups =
    grouped && effectiveKey !== "all"
      ? groups.filter((group) => group.key === effectiveKey)
      : groups;
  const eagerIds = new Set(
    (grouped ? displayGroups.flatMap((group) => group.connections) : filtered)
      .slice(0, EAGER_CARDS)
      .map((connection) => connection.id),
  );
  const shownBaas = cloudKey
    ? baasConnections.filter((item) => item.provider === cloudKey)
    : baasConnections;
  const baasCards = shownBaas.length > 0 && (
    <CloudProjectCards
      key={`${needle}|${cloudKey}`}
      projects={shownBaas}
      databaseByProject={listing.databaseByProject}
      onEditDatabase={(id) => openEditor(id)}
    />
  );
  const activeGroupKey = activeConnection ? groupKey(activeConnection, hostGroupRules) : null;

  function openEditor(id: string | null, from: SavedConnection | null = null) {
    setInitialUrl(undefined);
    setTemplate(from);
    setEditorId(id);
  }

  const request = useConnectionsRequest((state) => state.request);
  useEffect(() => {
    if (!request) return;
    useConnectionsRequest.setState({ request: null });
    if (request.action === "import") return setImportOpen(true);
    setTemplate(null);
    setEditorId("new");
    setInitialUrl(request.url);
  }, [request]);

  function renderCard(connection: SavedConnection) {
    return (
      <ConnectionPickCard
        connection={connection}
        active={activeId === connection.id}
        onOpen={() => {
          if (activeId === connection.id) void connect(null);
          else void connect(connection.id);
        }}
        onOpenWindow={
          connection.temporary || activeId === connection.id
            ? undefined
            : () =>
                void openAppWindow(connection.id).catch((error) =>
                  toast.error(`Fenster konnte nicht geöffnet werden: ${String(error)}`),
                )
        }
        onEdit={() => openEditor(connection.id)}
        onDelete={() => setDeleteId(connection.id)}
        onDuplicate={() => duplicateConnection(connection.id)}
        onCreateSimilar={() => openEditor("new", connection)}
        onToggleFavorite={() => toggleFavorite(connection.id)}
        onBackup={
          supports(connection, "backup")
            ? () => {
                void openBackup(connection.id);
              }
            : undefined
        }
      />
    );
  }

  function renderSlot(connection: SavedConnection, scrollRoot: Element | null) {
    return (
      <ConnectionCardSlot
        key={connection.id}
        eager={eagerIds.has(connection.id)}
        name={connection.name}
        scrollRoot={scrollRoot}
      >
        {renderCard(connection)}
      </ConnectionCardSlot>
    );
  }

  function moveServerGroup(key: string, delta: number) {
    const index = allGroups.findIndex((group) => group.key === key);
    const target = index + delta;
    if (index < 0 || target < 0 || target >= allGroups.length) return;
    const next = allGroups.map((group) => group.key);
    const [moved] = next.splice(index, 1);
    if (!moved) return;
    next.splice(target, 0, moved);
    setServerOrder(next);
  }

  async function openBackup(id: string) {
    if (useConnectionSwitch.getState().isSwitching) return;
    if (activeId === id || (await activateConnectionWithToast(id))) {
      await navigate({ to: "/backup" });
    }
  }

  async function connect(id: string | null) {
    if (connecting.current || useConnectionSwitch.getState().isSwitching) return;
    connecting.current = true;
    try {
      if (id === null) await disconnectActiveConnection(queryClient);
      else if (await activateConnectionWithToast(id)) await navigate({ to: "/" });
    } finally {
      connecting.current = false;
    }
  }

  function renderGroup(group: ServerGroup, scrollRoot: Element | null) {
    return (
      <ConnectionServerGroupSection
        key={group.key}
        group={group}
        favoriteServerKeys={favoriteServerKeys}
        allGroups={allGroups}
        openEditor={openEditor}
        setBulkGroup={setBulkGroup}
        setSchemasToUser={setSchemasToUser}
        toggleServerFavorite={toggleServerFavorite}
        setRulesDialog={setRulesDialog}
        moveServerGroup={moveServerGroup}
        setDeleteGroup={setDeleteGroup}
      >
        {group.connections.map((connection) => renderSlot(connection, scrollRoot))}
      </ConnectionServerGroupSection>
    );
  }

  return (
    <main
      data-tour="connections-page"
      onKeyDown={cardGridKeyDown}
      className="relative flex h-full min-h-0 w-full flex-col overflow-hidden bg-background"
    >
      <div className="relative flex h-full min-h-0 w-full flex-col p-4 md:p-6">
        <SecretStorageNotice />
        <AnimatePresence initial={false}>
          {(editorId || totalConnections > 0) && (
            <motion.header
              key="presence"
              {...presence("rise")}
              className="mb-4 flex shrink-0 flex-wrap items-center justify-between gap-x-4 gap-y-2"
            >
              <div className="min-w-0">
                <h1 className="truncate text-xl font-semibold tracking-tight text-foreground">
                  {editorId
                    ? selected
                      ? "Verbindung bearbeiten"
                      : "Neue Verbindung"
                    : "Verbindungen"}
                </h1>
                <AnimatePresence initial={false}>
                  {!editorId && (
                    <motion.p
                      key="presence"
                      {...appear("rise")}
                      className="mt-0.5 truncate text-xs text-muted-foreground"
                    >
                      {totalConnections === 0
                        ? "Starte mit einer neuen Verbindung oder importiere bestehende Profile."
                        : `${totalConnections} ${totalConnections === 1 ? "Verbindung" : "Verbindungen"}${grouped ? ` auf ${allGroups.length} ${allGroups.length === 1 ? "Host" : "Hosts"}` : ""}${activeConnection ? ` · ${activeConnection.name} aktiv` : ""}`}
                    </motion.p>
                  )}
                </AnimatePresence>
              </div>
              <div className="flex min-w-0 max-w-full items-center gap-2">
                <AnimatePresence initial={false}>
                  {editorId && connections.length === 0 && (
                    <PresenceButton
                      key="presence"
                      exit={false}
                      variant="outline"
                      size="sm"
                      onClick={() => setImportOpen(true)}
                      aria-label="Verbindungen importieren"
                    >
                      <Upload className="size-4" />
                      Import
                      {importIsNew && <NewBadge />}
                    </PresenceButton>
                  )}
                </AnimatePresence>
                {!editorId && (
                  <ConnectionsToolbar
                    hasSavedProfiles={connections.length > 0}
                    hasListedProfiles={listing.count > 0}
                    query={query}
                    setQuery={setQuery}
                    favoritesOnly={favoritesOnly}
                    setFavoritesOnly={setFavoritesOnly}
                    openEditor={openEditor}
                    setImportOpen={setImportOpen}
                    setExportOpen={setExportOpen}
                    setRulesDialog={setRulesDialog}
                  />
                )}
                {connections.length > 0 && editorId && (
                  <Button variant="outline" size="sm" asChild>
                    <Link to="/">
                      <ArrowLeft className="size-4" />
                      Arbeitsplatz
                    </Link>
                  </Button>
                )}
              </div>
            </motion.header>
          )}
        </AnimatePresence>

        <div className="flex min-h-0 flex-1 flex-col">
          {editorId ? (
            <ConnectionEditor
              key={`${editorId}:${template?.id ?? ""}`}
              connection={selected}
              template={template ?? undefined}
              initialUrl={initialUrl}
              onSaved={() => openEditor(null)}
              onCancel={() => openEditor(null)}
            />
          ) : totalConnections === 0 ? (
            <ConnectionsEmptyState
              openEditor={openEditor}
              setImportOpen={setImportOpen}
              onPasteUrl={(url) => {
                openEditor("new");
                setInitialUrl(url);
              }}
            />
          ) : favoritesOnly && !listing.hasFavorites ? (
            <ConnectionsNoFavoritesState setFavoritesOnly={setFavoritesOnly} />
          ) : filtered.length === 0 && baasConnections.length === 0 ? (
            <ConnectionsNoResultsState query={query} setQuery={setQuery} />
          ) : grouped ? (
            <ConnectionsGroupedLayout
              groups={groups}
              cloudGroups={cloudGroups}
              effectiveKey={effectiveKey}
              filtered={filtered}
              favoriteServerKeys={favoriteServerKeys}
              activeGroupKey={activeGroupKey}
              setSelectedKey={setSelectedKey}
              displayGroups={displayGroups}
              renderGroup={renderGroup}
              extra={
                baasCards && (
                  <div className="grid grid-cols-[repeat(auto-fill,minmax(min(15rem,100%),1fr))] gap-3.5">
                    {baasCards}
                  </div>
                )
              }
            />
          ) : (
            <div ref={setListRoot} className="min-h-0 flex-1 overflow-y-auto">
              <div className="grid grid-cols-[repeat(auto-fill,minmax(min(15rem,100%),1fr))] gap-3.5">
                {filtered.map((connection) => renderSlot(connection, listRoot))}
                {baasCards}
              </div>
            </div>
          )}
        </div>
      </div>
      {exportOpen && (
        <ConnectionExportDialog
          open={exportOpen}
          connections={connections}
          onOpenChange={setExportOpen}
        />
      )}
      {rulesDialog && (
        <HostGroupRulesDialog
          open
          draft={rulesDialog.draft}
          onOpenChange={(open) => {
            if (!open) setRulesDialog(null);
          }}
        />
      )}
      {importOpen && <ConnectionImportDialog open={importOpen} onOpenChange={setImportOpen} />}
      {bulkGroup && (
        <ConnectionBulkEditDialog
          open
          group={bulkGroup}
          onOpenChange={(open) => {
            if (!open) setBulkGroup(null);
          }}
        />
      )}
      <DeleteConnectionDialog
        deleting={deleting}
        deleteId={deleteId}
        setDeleteId={setDeleteId}
        editorId={editorId}
        setEditorId={setEditorId}
      />
      <DeleteServerGroupDialog
        deleteGroup={deleteGroup}
        setDeleteGroup={setDeleteGroup}
        editorId={editorId}
        setEditorId={setEditorId}
      />
    </main>
  );
}

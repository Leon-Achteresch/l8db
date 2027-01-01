import { useQuery } from "@tanstack/react-query";
import { useNavigate, useRouterState } from "@tanstack/react-router";
import { Compass, Keyboard, Plug, Puzzle, Signpost, Sparkles, TextSearch } from "lucide-react";
import { Suspense, startTransition, useCallback, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { type CommandItem, CommandPalette } from "@/components/motion/command-palette";
import { NewBadge } from "@/components/new-badge";
import { ProviderLogo } from "@/components/provider-logo";
import { useAiEnabled } from "@/lib/ai/access";
import { useAiStore } from "@/lib/ai/store";
import { providerFor } from "@/lib/connection-url";
import { useActiveConnection, useConnectionsStore } from "@/lib/connections";
import { useActiveCapabilities } from "@/lib/db-selection";
import { useExtensionHost } from "@/lib/extensions/react-context";
import { formatHotkeyDisplay, useHotkeysStore } from "@/lib/hotkeys";
import { lazy } from "@/lib/lazy";
import { markNewFeatureSeen, useHasNewFeatures } from "@/lib/new-features";
import { useNotebookStore } from "@/lib/notebook/store";
import { usePaletteHistoryStore } from "@/lib/palette-history";
import { supports } from "@/lib/providers";
import { useAllPackageMembersQuery } from "@/lib/queries/routine-queries";
import { useAllSchemaObjectsQuery } from "@/lib/queries/schema-queries";
import { useSettingsStore } from "@/lib/settings";
import { activateConnectionWithToast, useConnectionSwitch } from "@/lib/ssh";
import { useStudioPalette } from "@/lib/studio-palette";
import { useTourStore } from "@/lib/tour/store";

const MAX_VISIBLE_RESULTS = 60;
const NO_ITEMS: CommandItem[] = [];

const PaletteClipPreview = lazy(() =>
  import("@/features/shell/app-header-search/palette-clip-preview").then(
    ({ PaletteClipPreview }) => ({ default: PaletteClipPreview }),
  ),
);

const MissingDialog = lazy(() =>
  import("@/features/discovery/feedback/missing-dialog").then(({ MissingDialog }) => ({
    default: MissingDialog,
  })),
);

interface SearchPaletteProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  initialQuery: string;
  shortcutsHotkey: string;
  onOpenObjectSearch: () => void;
  onOpenShortcuts: () => void;
}

export function SearchPalette({
  open,
  onOpenChange,
  initialQuery,
  shortcutsHotkey,
  onOpenObjectSearch,
  onOpenShortcuts,
}: SearchPaletteProps) {
  const easyMode = useSettingsStore((state) => state.easyMode);
  const navigate = useNavigate();
  const [missing, setMissing] = useState<string | null>(null);
  const [builders, setBuilders] = useState<typeof import("./command-items")>();
  const paletteHistory = usePaletteHistoryStore((state) => state.history);
  const recordPaletteUse = usePaletteHistoryStore((state) => state.record);
  const pathname = useRouterState({ select: (state) => (open ? state.location.pathname : "") });
  const connections = useConnectionsStore((state) => state.connections);
  const recentNotebooks = useNotebookStore((state) => state.recent);
  const activeConnection = useActiveConnection();
  const isSwitching = useConnectionSwitch((state) => state.isSwitching);
  const switchTargetId = useConnectionSwitch((state) => state.targetId);
  const studio = useStudioPalette((state) => state.entry);
  const { data: studioTables } = useQuery({
    queryKey: ["studio-palette", studio?.key],
    queryFn: () => studio?.read().tables?.load() ?? [],
    enabled: open && Boolean(builders) && Boolean(studio?.hasTables),
    staleTime: 0,
    gcTime: 0,
  });
  const { data: objects } = useAllSchemaObjectsQuery(open && Boolean(builders) && !studio);
  const hasPackages = useMemo(
    () => Boolean(objects?.functions?.some((fn) => fn.return_type === "PACKAGE")),
    [objects],
  );
  const { data: packageMembers } = useAllPackageMembersQuery(open && hasPackages && !studio);
  const canSearchColumns = !studio && supports(activeConnection, "column_search");
  const canSearchSource = !studio && supports(activeConnection, "source_search");
  const extensionHost = useExtensionHost();
  const [extensionVersion, setExtensionVersion] = useState(0);
  const hotkeyOverrideVersion = useHotkeysStore((state) => state.overrides);

  useEffect(() => {
    if (!open || builders) return;
    let active = true;
    void import("./command-items")
      .then((module) => {
        if (active) startTransition(() => setBuilders(module));
      })
      .catch((error) => {
        if (active) toast.error(`Suchbefehle konnten nicht geladen werden: ${String(error)}`);
      });
    return () => {
      active = false;
    };
  }, [open, builders]);

  useEffect(() => {
    if (!open) return;
    const subscription = extensionHost.changes.on("change", () =>
      setExtensionVersion((value) => value + 1),
    );
    return () => subscription.dispose();
  }, [extensionHost, open]);

  const onSelectConnection = useCallback(
    async (id: string) => {
      if (useConnectionSwitch.getState().isSwitching) return;
      onOpenChange(false);
      if (await activateConnectionWithToast(id)) await navigate({ to: "/" });
    },
    [navigate, onOpenChange],
  );

  const extensionItems = useMemo<CommandItem[]>(() => {
    void extensionVersion;
    return extensionHost.commands.paletteCommands().map((command) => ({
      id: `extension:${command.id}`,
      label: command.title,
      kind: "command",
      group: "Extensions",
      icon: Puzzle,
      keywords: [command.id, command.owner],
      onSelect: () => {
        onOpenChange(false);
        void extensionHost.executeCommand(command.id).catch((error) => toast.error(String(error)));
      },
    }));
  }, [extensionHost, extensionVersion, onOpenChange]);

  const askNew = useHasNewFeatures("ai.ask");
  const aiOn = useAiEnabled();
  const objectSearchNew = useHasNewFeatures(
    activeConnection?.kind === "postgres"
      ? "search.objects.comments"
      : activeConnection?.kind === "oracle"
        ? "search.objects.oracle"
        : undefined,
  );
  const capabilities = useActiveCapabilities();
  const featureItems = useCallback(
    (query: string, unusedOnly: boolean) =>
      builders?.buildFeatureItems(query, unusedOnly, { capabilities, easyMode }, onOpenChange) ??
      NO_ITEMS,
    [builders, capabilities, easyMode, onOpenChange],
  );
  const renderPreview = useCallback(
    (item: CommandItem) =>
      item.videoId ? (
        <Suspense fallback={null}>
          <PaletteClipPreview
            videoId={item.videoId}
            title={item.label}
            onOpen={() => onOpenChange(false)}
          />
        </Suspense>
      ) : null,
    [onOpenChange],
  );
  const askAiItem = useCallback(
    (query: string): CommandItem => ({
      id: "ai:ask",
      label: `KI fragen: „${query}“`,
      group: "KI",
      icon: Sparkles,
      badge: askNew ? <NewBadge /> : undefined,
      onSelect: () => {
        markNewFeatureSeen("ai.ask");
        onOpenChange(false);
        useAiStore.getState().ask(query);
      },
    }),
    [askNew, onOpenChange],
  );
  const objectItems = useMemo(
    () => builders?.buildObjectItems(objects, onOpenChange, navigate) ?? NO_ITEMS,
    [builders, objects, navigate, onOpenChange],
  );
  const studioItems = useMemo(
    () =>
      open && builders && studio
        ? builders.buildStudioItems(studio, studioTables, onOpenChange)
        : NO_ITEMS,
    [open, builders, studio, studioTables, onOpenChange],
  );
  const packageMemberItems = useMemo(
    () => builders?.buildPackageMemberItems(packageMembers, onOpenChange, navigate) ?? NO_ITEMS,
    [builders, packageMembers, navigate, onOpenChange],
  );
  const settingsItems = useMemo(
    () => builders?.buildSettingsItems(onOpenChange, navigate) ?? NO_ITEMS,
    [builders, navigate, onOpenChange],
  );

  const items = useMemo<CommandItem[]>(() => {
    void hotkeyOverrideVersion;
    if (!open || !builders) return NO_ITEMS;
    const connectionItems = connections.map((connection) => ({
      id: `connection:${connection.id}`,
      label: connection.name,
      kind: "connection" as const,
      group: "Verbindungen",
      logo: (
        <ProviderLogo
          providerId={providerFor(connection).id}
          kind={connection.kind}
          className="size-4"
        />
      ),
      keywords: [connection.kind],
      badge:
        isSwitching && switchTargetId === connection.id
          ? "verbinde…"
          : connection.id === activeConnection?.id
            ? "aktiv"
            : undefined,
      onSelect: () => void onSelectConnection(connection.id),
    }));
    const connectionManagerItem: CommandItem = {
      id: "connections:manage",
      label: "Verbindungen verwalten",
      kind: "command",
      group: "Befehle",
      context: "Verbindungen",
      icon: Plug,
      keywords: ["connection", "manager", "verbindung", "hinzufügen", "neu", "bearbeiten"],
      onSelect: () => {
        onOpenChange(false);
        void navigate({ to: "/connections" });
      },
    };
    const deepSearchItem: CommandItem[] =
      canSearchColumns || canSearchSource
        ? [
            {
              id: "objects:deep-search",
              label: "Spalten und Quelltext durchsuchen",
              kind: "command",
              group: "Befehle",
              icon: TextSearch,
              badge: objectSearchNew ? <NewBadge /> : undefined,
              keywords: [
                "spalte",
                "column",
                "quelltext",
                "source",
                "suche",
                "objektsuche",
                "kommentare",
              ],
              onSelect: () => {
                onOpenChange(false);
                onOpenObjectSearch();
              },
            },
          ]
        : [];
    const tourItem: CommandItem = {
      id: "tour:start",
      label: "Produkttour von vorn",
      kind: "command",
      group: "Hilfe",
      icon: Signpost,
      keywords: ["tour", "hilfe", "onboarding", "guide"],
      onSelect: () => {
        onOpenChange(false);
        useTourStore.getState().startFromBeginning();
      },
    };
    const discoverItem: CommandItem = {
      id: "help:discover",
      label: "Entdecken",
      kind: "command",
      group: "Hilfe",
      icon: Compass,
      keywords: [
        "entdecken",
        "funktionen",
        "features",
        "neu",
        "lernen",
        "tipps",
        "hilfe",
        "discover",
      ],
      onSelect: () => {
        onOpenChange(false);
        void navigate({ to: "/discover" });
      },
    };
    const shortcutsItem: CommandItem = {
      id: "help:shortcuts",
      label: "Tastenkürzel anzeigen",
      kind: "command",
      group: "Hilfe",
      icon: Keyboard,
      hint: formatHotkeyDisplay(shortcutsHotkey),
      keywords: ["tastenkürzel", "shortcut", "tastatur", "hilfe", "keyboard"],
      onSelect: () => {
        onOpenChange(false);
        onOpenShortcuts();
      },
    };
    const notebookItems =
      activeConnection && capabilities.query_language === "sql" && !capabilities.object_storage
        ? builders.buildNotebookItems(recentNotebooks, activeConnection.id, onOpenChange, navigate)
        : [];
    const hotkeyItems = builders.buildHotkeyItems(
      pathname,
      activeConnection !== null,
      onOpenChange,
      onOpenShortcuts,
      easyMode,
      capabilities,
    );
    const diagramExportItems = builders.buildDiagramExportItems(
      pathname,
      activeConnection !== null,
    );
    const compareItems = builders.buildCompareItems(
      activeConnection !== null,
      onOpenChange,
      navigate,
      capabilities.data_compare,
    );
    return [
      ...connectionItems,
      connectionManagerItem,
      ...deepSearchItem,
      ...(studio ? studioItems : objectItems),
      ...(studio ? NO_ITEMS : packageMemberItems),
      ...notebookItems,
      ...compareItems,
      ...extensionItems,
      ...hotkeyItems,
      ...diagramExportItems,
      tourItem,
      discoverItem,
      shortcutsItem,
      ...settingsItems,
    ];
  }, [
    activeConnection?.id,
    activeConnection,
    capabilities,
    canSearchColumns,
    canSearchSource,
    connections,
    extensionItems,
    navigate,
    recentNotebooks,
    objectItems,
    objectSearchNew,
    packageMemberItems,
    studio,
    studioItems,
    settingsItems,
    onSelectConnection,
    isSwitching,
    switchTargetId,
    shortcutsHotkey,
    hotkeyOverrideVersion,
    easyMode,
    pathname,
    open,
    builders,
    onOpenChange,
    onOpenObjectSearch,
    onOpenShortcuts,
  ]);

  return (
    <>
      <CommandPalette
        lockDocumentScroll={false}
        items={items}
        open={open}
        onOpenChange={onOpenChange}
        placeholder="Suchen… · > für Befehle"
        emptyMessage={builders ? "Keine Treffer" : "Suchbefehle laden…"}
        maxVisible={MAX_VISIBLE_RESULTS}
        featureId="search.fuzzy"
        queryItem={aiOn ? askAiItem : undefined}
        queryItems={featureItems}
        initialQuery={initialQuery}
        commandFeatureId="search.commands"
        history={paletteHistory}
        onSelectItem={(item) => recordPaletteUse(item.id)}
        renderPreview={renderPreview}
        onMissing={setMissing}
      />
      {missing !== null ? (
        <Suspense fallback={null}>
          <MissingDialog query={missing} source="palette" onClose={() => setMissing(null)} />
        </Suspense>
      ) : null}
    </>
  );
}

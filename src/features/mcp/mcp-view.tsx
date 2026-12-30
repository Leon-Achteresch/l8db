import { useNavigate, useSearch } from "@tanstack/react-router";
import {
  Database,
  History,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Terminal,
} from "lucide-react";
import { motion } from "motion/react";
import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { McpAuditSection } from "@/features/mcp/mcp-audit-section";
import { McpAutoIssuesSection } from "@/features/mcp/mcp-auto-issues-section";
import { McpClientsSection } from "@/features/mcp/mcp-clients-section";
import { McpConnectionsSection } from "@/features/mcp/mcp-connections-section";
import { McpFlow } from "@/features/mcp/mcp-flow";
import { McpGuideDialog } from "@/features/mcp/mcp-guide-dialog";
import { McpHeader } from "@/features/mcp/mcp-header";
import { McpLimitsSection } from "@/features/mcp/mcp-limits-section";
import { McpRedactionSection } from "@/features/mcp/mcp-redaction-section";
import { McpSandboxSection } from "@/features/mcp/mcp-sandbox-section";
import { McpSectionHeader } from "@/features/mcp/mcp-section-header";
import { type McpSectionItem, McpSectionNav } from "@/features/mcp/mcp-section-nav";
import type { McpTab } from "@/features/mcp/mcp-tabs";
import { McpWorkflowsSection } from "@/features/mcp/mcp-workflows-section";
import {
  listMcpClients,
  loadMcpConfig,
  type McpAuditEntry,
  type McpClient,
  type McpConfig,
  type McpConnection,
  mcpAuditTail,
  mcpServerCommand,
  onMcpAuditChanged,
  registerMcpClient,
  saveMcpConfig,
  syncMcpConfig,
} from "@/lib/mcp";
import { GUIDED_CLIENT, mcpSetUp } from "@/lib/mcp-guide";
import { useHasNewFeatures } from "@/lib/new-features";
import { useOrganizationStore } from "@/lib/organization-state";
import { useTourStore } from "@/lib/tour/store";

export function McpView() {
  const { tab } = useSearch({ from: "/mcp" });
  const navigate = useNavigate();
  const [config, setConfig] = useState<McpConfig | null>(null);
  const [clients, setClients] = useState<McpClient[] | null>(null);
  const [fallbackTab, setFallbackTab] = useState<McpTab>("connections");
  const [command, setCommand] = useState("");
  const [audit, setAudit] = useState<McpAuditEntry[]>([]);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [guideOpen, setGuideOpen] = useState(false);
  const clientsIsNew = useHasNewFeatures("mcp.clients");
  const sandboxIsNew = useHasNewFeatures("mcp.sandbox");
  const workflowsIsNew = useHasNewFeatures("mcp.workflows");
  const autoIssueReportsIsNew = useHasNewFeatures("mcp.auto-issues");
  const autoImprovementsIsNew = useHasNewFeatures("mcp.auto-improvements");
  const writesLocked = useOrganizationStore(
    (state) => state.policy?.managed === true && state.policy.allowMcpWrites === false,
  );
  const [loadError, setLoadError] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [busy, setBusy] = useState<{ names: ReadonlySet<string>; at: number }>({
    names: new Set(),
    at: 0,
  });
  const pending = useRef<((current: McpConfig) => McpConfig)[]>([]);

  const refreshAudit = useCallback(() => {
    void mcpAuditTail(50)
      .then(setAudit)
      .catch(() => setAudit([]));
  }, []);

  const refreshClients = useCallback(() => {
    void listMcpClients()
      .then(setClients)
      .catch(() => undefined);
  }, []);

  const loadConfig = useCallback(() => {
    setLoadError(null);
    void syncMcpConfig()
      .then(setConfig)
      .catch((error) => setLoadError(String(error)));
  }, []);

  useEffect(
    () =>
      useOrganizationStore.subscribe((state, previous) => {
        if (state.policy?.allowMaskingChanges !== previous.policy?.allowMaskingChanges)
          loadConfig();
      }),
    [loadConfig],
  );

  useEffect(() => {
    loadConfig();
    void listMcpClients()
      .then((list) => {
        setClients(list);
        if (!list.some((client) => client.registered)) setFallbackTab("clients");
      })
      .catch(() => setClients([]));
    void mcpServerCommand()
      .then(setCommand)
      .catch(() => setCommand(""));
    refreshAudit();
  }, [refreshAudit, loadConfig]);

  const introduced = useRef(false);
  useEffect(() => {
    if (!config || !clients || introduced.current) return;
    introduced.current = true;
    const tour = useTourStore.getState();
    if (tour.mcpGuideSeen || tour.active) return;
    if (mcpSetUp(config, clients)) useTourStore.setState({ mcpGuideSeen: true });
    else tour.startMcpGuide();
  }, [config, clients]);

  const enabled = config?.enabled ?? false;
  useEffect(() => {
    if (!enabled) return;
    let since = Date.now();
    let next: ReturnType<typeof setTimeout> | undefined;
    let quiet: ReturnType<typeof setTimeout> | undefined;
    const refresh = () => {
      next = undefined;
      const from = since;
      since = Date.now();
      void mcpAuditTail(50)
        .then((entries) => {
          setAudit(entries);
          const names = new Set(
            entries
              .filter((entry) => Date.parse(entry.ts) >= from - 1000)
              .map((entry) => entry.connection),
          );
          if (names.size === 0) return;
          setBusy({ names, at: Date.now() });
          clearTimeout(quiet);
          quiet = setTimeout(() => setBusy({ names: new Set(), at: 0 }), 4000);
        })
        .catch(() => undefined);
    };
    const stop = onMcpAuditChanged(() => {
      next ??= setTimeout(refresh, 250);
    });
    return () => {
      stop();
      clearTimeout(next);
      clearTimeout(quiet);
      setBusy({ names: new Set(), at: 0 });
    };
  }, [enabled]);

  const active = tab ?? fallbackTab;
  const select = (next: McpTab) => {
    void navigate({ to: "/mcp", search: { tab: next }, replace: true });
  };

  const update = useCallback((patch: (current: McpConfig) => McpConfig) => {
    setConfig((current) => (current ? patch(current) : current));
    pending.current.push(patch);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      const patches = pending.current.splice(0);
      loadMcpConfig()
        .then(async (fresh) => {
          const next = patches.reduce((current, apply) => apply(current), fresh);
          await saveMcpConfig(next);
          setConfig(pending.current.reduce((current, apply) => apply(current), next));
          setSaveError(null);
        })
        .catch((error) => setSaveError(String(error)));
    }, 300);
  }, []);

  const updateConnection = useCallback(
    (id: string, patch: Partial<McpConnection>) => {
      update((current) => ({
        ...current,
        connections: current.connections.map((entry) =>
          entry.id === id ? { ...entry, ...patch } : entry,
        ),
      }));
    },
    [update],
  );

  const toggleClient = async (client: McpClient) => {
    try {
      setClients(await registerMcpClient(client.id, !client.registered));
      toast.success(
        client.registered
          ? `Aus ${client.name} entfernt.`
          : `In ${client.name} eingetragen. Starte die Anwendung neu, damit die Änderungen greifen.`,
      );
    } catch (error) {
      toast.error(String(error));
    }
  };

  const connectGuided = async () => {
    update((current) => ({ ...current, enabled: true }));
    if (clients?.some((client) => client.id === GUIDED_CLIENT && client.registered)) return true;
    try {
      setClients(await registerMcpClient(GUIDED_CLIENT, true));
      return true;
    } catch (error) {
      toast.error(String(error));
      return false;
    }
  };

  if (!config || !clients) {
    return (
      <main className="h-full min-h-0 w-full overflow-y-auto p-6 sm:p-8">
        <div className="flex h-64 flex-col items-center justify-center gap-3">
          {loadError ? (
            <>
              <p className="max-w-lg text-center text-sm text-destructive">
                MCP-Konfiguration konnte nicht geladen werden: {loadError}
              </p>
              <Button size="sm" variant="outline" onClick={loadConfig}>
                Erneut laden
              </Button>
            </>
          ) : (
            <p className="animate-pulse text-sm text-muted-foreground">Lädt…</p>
          )}
        </div>
      </main>
    );
  }

  const guided = clients.find((client) => client.id === GUIDED_CLIENT);
  const exposedCount = config.connections.filter((entry) => entry.exposed).length;
  const registeredClientsCount = clients.filter((c) => c.registered).length;
  const activeRulesCount =
    config.redaction.columns.filter((r) => r.enabled).length +
    config.redaction.values.filter((r) => r.enabled).length;

  const sections: McpSectionItem[] = [
    {
      id: "connections",
      label: "Verbindungen",
      icon: Database,
      count: `${exposedCount}/${config.connections.length}`,
      attention: exposedCount === 0,
    },
    {
      id: "clients",
      label: "Clients",
      icon: Terminal,
      count: `${registeredClientsCount}/${clients.length}`,
      attention: registeredClientsCount === 0,
      isNew: clientsIsNew,
    },
    { id: "security", label: "Datenschutz", icon: ShieldCheck, count: String(activeRulesCount) },
    { id: "limits", label: "Limits", icon: SlidersHorizontal },
    {
      id: "audit",
      label: "Audit",
      icon: History,
      count: audit.length ? String(audit.length) : undefined,
    },
    {
      id: "advanced",
      label: "Erweitert",
      icon: Sparkles,
      isNew: sandboxIsNew || workflowsIsNew || autoIssueReportsIsNew || autoImprovementsIsNew,
    },
  ];

  return (
    <main className="workspace-canvas h-full min-h-0 w-full overflow-y-auto">
      <div className="w-full space-y-6 px-6 py-6 sm:px-8">
        <McpHeader
          enabled={config.enabled}
          onToggleEnabled={(enabled) => update((current) => ({ ...current, enabled }))}
          onGuide={() => useTourStore.getState().startMcpGuide()}
        />

        {saveError ? (
          <p className="rounded-xl bg-destructive/10 px-4 py-2.5 text-xs text-destructive">
            {saveError}
          </p>
        ) : null}

        <McpFlow
          enabled={config.enabled}
          clients={clients}
          connections={config.connections}
          busy={busy.names}
          burst={busy.at}
          onSelect={select}
        />

        <div className="flex flex-col gap-6 md:flex-row md:gap-10">
          <McpSectionNav items={sections} active={active} onSelect={select} />
          <div className="min-w-0 flex-1">
            <motion.div
              key={active}
              initial={{ opacity: 0, y: 4 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.15 }}
            >
              {active === "connections" && (
                <McpConnectionsSection
                  connections={config.connections}
                  focusSearch={registeredClientsCount > 0}
                  onUpdateConnection={updateConnection}
                />
              )}
              {active === "clients" && (
                <McpClientsSection
                  clients={clients}
                  command={command}
                  onToggleClient={toggleClient}
                  onGuide={() => setGuideOpen(true)}
                />
              )}
              {active === "security" && (
                <McpRedactionSection config={config} onUpdateConfig={update} />
              )}
              {active === "limits" && <McpLimitsSection config={config} onUpdateConfig={update} />}
              {active === "audit" && <McpAuditSection audit={audit} onRefresh={refreshAudit} />}
              {active === "advanced" && (
                <section data-tour="mcp-advanced" className="space-y-4">
                  <McpSectionHeader title="Erweitert" />
                  <div className="space-y-1">
                    <McpWorkflowsSection
                      enabled={config.workflows}
                      locked={writesLocked}
                      onToggle={(workflows) => update((current) => ({ ...current, workflows }))}
                    />
                    <McpSandboxSection
                      enabled={config.testViews}
                      onToggle={(testViews) => update((current) => ({ ...current, testViews }))}
                    />
                    <McpAutoIssuesSection
                      label="l8db-Fehler automatisch als GitHub-Issue melden"
                      featureId="mcp.auto-issues"
                      enabled={config.autoIssueReports}
                      onToggle={(autoIssueReports) =>
                        update((current) => ({ ...current, autoIssueReports }))
                      }
                    />
                    <McpAutoIssuesSection
                      label="Verbesserungen automatisch als GitHub-Issue vorschlagen"
                      featureId="mcp.auto-improvements"
                      enabled={config.autoImprovementReports}
                      onToggle={(autoImprovementReports) =>
                        update((current) => ({ ...current, autoImprovementReports }))
                      }
                    />
                  </div>
                </section>
              )}
            </motion.div>
          </div>
        </div>
      </div>
      {guideOpen && guided ? (
        <McpGuideDialog
          client={guided}
          config={config}
          onClose={() => setGuideOpen(false)}
          onConnect={connectGuided}
          onRefresh={refreshClients}
          onUpdateConnection={updateConnection}
        />
      ) : null}
    </main>
  );
}

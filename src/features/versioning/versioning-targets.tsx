import {
  ArrowRightIcon,
  CircleAlertIcon,
  CopyIcon,
  DatabaseIcon,
  EllipsisIcon,
  FileDownIcon,
  GitMergeIcon,
  ListChecksIcon,
  PlusIcon,
  RefreshCwIcon,
  ScanSearchIcon,
  ServerIcon,
  Settings2Icon,
} from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { IconMenu, IconMenuContent, IconMenuItem, IconMenuSeparator } from "@/components/icon-menu";
import { InlineError } from "@/components/motion/inline-error";
import { NewBadge } from "@/components/new-badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { copyWithToast } from "@/lib/clipboard";
import { useConnectionsStore } from "@/lib/connections";
import { listSchemas, versioningRepository } from "@/lib/db";
import { databaseFromConnectionString } from "@/lib/db-selection";
import { useNewFeatureVisibility } from "@/lib/hooks/use-new-feature-visibility";
import { appear } from "@/lib/motion-presets";
import { effectiveConnectionString } from "@/lib/ssh";
import { cn } from "@/lib/utils";
import { alignmentDraft, finishAlignment, saveAlignment } from "@/lib/versioning/align";
import type { BaselineClassification } from "@/lib/versioning/change-plan";
import {
  adoptCustomerCode,
  codeDriftReport,
  recordCodeVariance,
} from "@/lib/versioning/code-drift";
import { control } from "@/lib/versioning/control";
import { targetStage } from "@/lib/versioning/delivery";
import {
  adoptTarget,
  baselineTarget,
  classifyTarget,
  type DeploymentPlan,
  inspectTarget,
} from "@/lib/versioning/deploy";
import { deployFleet, type FleetResult, preflightFleet } from "@/lib/versioning/fleet";
import { migrationScriptText, saveMigrationScripts } from "@/lib/versioning/migration-script";
import { loadStandaloneChanges } from "@/lib/versioning/repository";
import { snapshotTargets } from "@/lib/versioning/rollout-snapshot";
import { addTarget, recordLedgerSummaries } from "@/lib/versioning/targets";
import { TEAM_PATH } from "@/lib/versioning/team";
import type { DatabaseTarget, ObjectDifference, StandaloneChange } from "@/lib/versioning/types";
import { connectionServerLabel, customerGroups, targetProgress } from "@/lib/versioning/workflow";
import type { VersioningWorkspace } from "./use-versioning";
import { VersioningAlign } from "./versioning-align";
import { VersioningBaselineReview } from "./versioning-baseline-review";
import { VersioningCodeDriftActions } from "./versioning-code-drift-actions";
import { VersioningCodeDriftReport } from "./versioning-code-drift-report";
import { VersioningDeliveryGates } from "./versioning-delivery-gates";
import { VersioningIconButton } from "./versioning-icon-button";
import { VersioningLedgerSummary } from "./versioning-ledger-summary";
import { VersioningSelect } from "./versioning-select";
import { VersioningTargetDetails } from "./versioning-target-details";
import { VersioningTargetPolicy } from "./versioning-target-policy";
import { VersioningTeamSettings } from "./versioning-team-settings";

export function VersioningTargets({ workspace }: { workspace: VersioningWorkspace }) {
  const { repo, project, releases, targets, run, refresh } = workspace;
  const connections = useConnectionsStore((state) => state.connections);
  const feature = useNewFeatureVisibility<HTMLDivElement>("versioning.targets.customers");
  const scriptFeature = useNewFeatureVisibility<HTMLDivElement>("versioning.targets.script");
  const [customer, setCustomer] = useState("");
  const [environment, setEnvironment] = useState("Produktion");
  const [search, setSearch] = useState("");
  const [name, setName] = useState("");
  const [connectionId, setConnectionId] = useState("");
  const [database, setDatabase] = useState("");
  const [schema, setSchema] = useState("");
  const [ledgerSchema, setLedgerSchema] = useState("l8db_control");
  const [setupOpen, setSetupOpen] = useState(false);
  const [availableSchemas, setAvailableSchemas] = useState<string[]>([]);
  const [schemaError, setSchemaError] = useState("");
  const [loadingSchemas, setLoadingSchemas] = useState(false);
  const [production, setProduction] = useState(true);
  const [releaseId, setReleaseId] = useState("");
  const [changeFiles, setChangeFiles] = useState<StandaloneChange[]>([]);
  const changeId = releaseId.startsWith("change:") ? releaseId.slice(7) : null;
  const rolloutId = changeId ?? releaseId;
  const baselineId = changeId ? "" : releaseId;
  const [selection, setSelection] = useState<string[]>([]);
  const [differenceName, setDifferenceName] = useState("");
  const [differences, setDifferences] = useState<ObjectDifference[]>([]);
  const [plans, setPlans] = useState<DeploymentPlan[]>([]);
  const [preflight, setPreflight] = useState<FleetResult[]>([]);
  const [recovery, setRecovery] = useState<DatabaseTarget | null>(null);
  const [overrides, setOverrides] = useState<Record<string, string[]>>({});
  const [aligning, setAligning] = useState<DatabaseTarget | null>(null);
  const [codeReport, setCodeReport] = useState<Awaited<ReturnType<typeof codeDriftReport>> | null>(
    null,
  );
  const [baselineReview, setBaselineReview] = useState<{
    target: DatabaseTarget;
    releaseId: string;
    result: BaselineClassification;
  } | null>(null);
  const [recoveryConfirmation, setRecoveryConfirmation] = useState("");
  const [editingId, setEditingId] = useState<string | null>(null);
  const editing = targets?.targets.find((entry) => entry.id === editingId);
  const [waveLimit, setWaveLimit] = useState("1");
  const [snapshot, setSnapshot] = useState(true);
  const [confirmation, setConfirmation] = useState("");
  const selectedConnection = connections.find((entry) => entry.id === connectionId);
  const sourceSchema = [
    ...new Set(project?.objects.map((object) => object.selection.schema) ?? []),
  ];
  useEffect(() => {
    const latest = releases.filter((release) => (release.track ?? "main") === "main").at(-1);
    setReleaseId((current) =>
      current.startsWith("change:") || releases.some((release) => release.id === current)
        ? current
        : (latest?.id ?? ""),
    );
  }, [releases]);
  const head = workspace.status?.head;
  useEffect(() => {
    if (!project || !head) return;
    let active = true;
    void loadStandaloneChanges(repo, project, head)
      .then((loaded) => {
        if (active) setChangeFiles([...loaded.values()]);
      })
      .catch(() => {
        if (active) setChangeFiles([]);
      });
    return () => {
      active = false;
    };
  }, [repo, project, head]);
  useEffect(() => {
    if (
      workspace.requestedReleaseId &&
      releases.some((release) => release.id === workspace.requestedReleaseId)
    ) {
      setReleaseId(workspace.requestedReleaseId);
      setPlans([]);
      setPreflight([]);
      setConfirmation("");
      workspace.setRequestedReleaseId("");
    }
  }, [workspace.requestedReleaseId, workspace.setRequestedReleaseId, releases]);
  useEffect(() => {
    if (!workspace.requestedTargetIds.length) return;
    setSelection(workspace.requestedTargetIds);
    setPlans([]);
    setPreflight([]);
    setConfirmation("");
    workspace.setRequestedTargetIds([]);
  }, [workspace.requestedTargetIds, workspace.setRequestedTargetIds]);
  useEffect(() => {
    if (!setupOpen || !selectedConnection) {
      setAvailableSchemas([]);
      setSchemaError("");
      return;
    }
    let active = true;
    setLoadingSchemas(true);
    setSchemaError("");
    Promise.resolve()
      .then(() =>
        listSchemas(
          selectedConnection.kind,
          effectiveConnectionString(selectedConnection),
          database.trim() || undefined,
        ),
      )
      .then((items) => {
        if (!active) return;
        setAvailableSchemas(items);
        setSchema((current) => current || (items.length === 1 ? items[0] : ""));
      })
      .catch((cause) => {
        if (active) {
          setAvailableSchemas([]);
          setSchemaError(String(cause));
        }
      })
      .finally(() => {
        if (active) setLoadingSchemas(false);
      });
    return () => {
      active = false;
    };
  }, [setupOpen, selectedConnection, database]);
  const connectionFor = (target: DatabaseTarget) => {
    const connection = connections.find((entry) => entry.id === target.connectionId);
    if (!connection) throw new Error(`Verbindung für ${target.name} fehlt.`);
    return connection;
  };
  const add = async () => {
    if (!project) throw new Error("Projekt fehlt.");
    const created = await addTarget(repo, project, connections, {
      name: name.trim() || `${customer.trim()} · ${environment.trim()}`,
      customer,
      environment,
      connectionId,
      database,
      schema,
      ledgerSchema: production ? ledgerSchema : undefined,
      production,
    });
    await refresh();
    setSelection([created.id]);
    setSetupOpen(false);
    setName("");
    setSchema("");
  };
  const plan = async (nextOverrides = overrides) => {
    if (!project || !targets || !rolloutId) throw new Error("Ziele und Zielrelease auswählen.");
    setPlans([]);
    setPreflight([]);
    setConfirmation("");
    const result = await preflightFleet(
      repo,
      project,
      targets.targets.filter((item) => selection.includes(item.id)),
      connections,
      rolloutId,
      nextOverrides,
      Boolean(changeId),
    );
    setPreflight(result);
    const planned = result.flatMap((item) => (item.plan ? [item.plan] : []));
    setPlans(planned);
    if (!changeId) {
      await recordLedgerSummaries(
        repo,
        project.id,
        planned.map((item) => ({
          target: item.target.id,
          tip: item.to.id,
          open: item.changes.length,
        })),
      );
      await refresh();
    }
  };
  const execute = async () => {
    if (!project || !plans.length || confirmation !== rolloutId)
      throw new Error("Zur Bestätigung die Release-ID eingeben.");
    try {
      if (preflight.some((item) => item.error))
        throw new Error("Alle ausgewählten Ziele müssen die Vorprüfung bestehen.");
      const snapshots = await deployFleet(
        repo,
        project,
        plans,
        connections,
        rolloutId,
        workspace.setMessage,
        Number(waveLimit),
        snapshot,
        Boolean(changeId),
      );
      workspace.setMessage(
        `Welle abgeschlossen${snapshots.length ? ` · ${snapshots.length} ${snapshots.length === 1 ? "Sicherung" : "Sicherungen"} vorher erstellt` : ""}. Betrieb prüfen und verbleibende Ziele neu planen.`,
      );
    } finally {
      setPlans([]);
      setPreflight([]);
      setConfirmation("");
      setOverrides({});
      await refresh();
    }
  };
  if (!project || !targets) return null;
  return (
    <div ref={feature.ref} className="flex min-w-0 flex-col gap-5">
      <VersioningTeamSettings workspace={workspace} />
      <div className="flex items-center gap-2">
        <div className="flex-1">
          <h2 className="flex items-center gap-2 text-sm font-semibold">
            Kunden & Umgebungen{feature.isNew && <NewBadge />}
          </h2>
          <p className="mt-1 text-[11px] text-muted-foreground">
            {customerGroups(targets.targets).length} Kunden · {targets.targets.length} Umgebungen ·
            ein gemeinsames Produkt
          </p>
        </div>
        <Button
          size="sm"
          variant="ghost"
          disabled={workspace.busy}
          onClick={() =>
            void run(async () => {
              setCodeReport(await codeDriftReport(repo, project, targets.targets, connections));
            })
          }
        >
          Code-Drift prüfen
        </Button>
        <Button
          size="sm"
          variant="outline"
          aria-expanded={setupOpen}
          onClick={() => setSetupOpen((open) => !open)}
        >
          <PlusIcon className="size-3.5" />
          Kundenziel hinzufügen
        </Button>
      </div>
      {codeReport && (
        <VersioningCodeDriftReport
          rows={codeReport.rows}
          problems={codeReport.problems}
          targets={targets.targets}
          busy={workspace.busy}
          onClose={() => setCodeReport(null)}
          onAdopt={(row) =>
            void run(async () => {
              const target = targets.targets.find((entry) => entry.id === row.target);
              if (!target) throw new Error("Datenbankziel fehlt.");
              await adoptCustomerCode(repo, project, target, connectionFor(target), row.object);
              await refresh();
            }, "Kundencode in die Arbeitskopie übernommen. Daraus einen Release erstellen.")
          }
          onVariance={(row) =>
            void run(async () => {
              const target = targets.targets.find((entry) => entry.id === row.target);
              if (!target) throw new Error("Datenbankziel fehlt.");
              await recordCodeVariance(
                repo,
                project,
                target.id,
                connectionFor(target),
                row.object,
                "Direkt beim Kunden geändert",
              );
              setCodeReport(await codeDriftReport(repo, project, targets.targets, connections));
              await refresh();
            }, "Abweichung festgehalten. Teamkonfiguration committen.")
          }
        />
      )}
      <AnimatePresence initial={false}>
        {setupOpen && (
          <motion.div
            key="presence"
            {...appear("rise")}
            className="space-y-4 rounded-xl bg-muted/35 p-4"
          >
            <div>
              <h3 className="text-xs font-semibold">Kundenumgebung zuordnen</h3>
              <p className="mt-1 text-[11px] leading-relaxed text-muted-foreground">
                Die Zuordnung speichert nur das Ziel. Eine Baseline wird erst nach Prüfung des
                vorhandenen Schemas gesetzt.
              </p>
            </div>
            <label htmlFor="vcs-target-name" className="space-y-1.5 text-xs font-medium">
              Kunde
              <Input
                id="vcs-target-name"
                aria-label="Kundenname"
                placeholder="Kundenname"
                value={customer}
                onChange={(event) => setCustomer(event.target.value)}
              />
            </label>
            <label htmlFor="vcs-target-environment" className="space-y-1.5 text-xs font-medium">
              Umgebung
              <Input
                id="vcs-target-environment"
                aria-label="Umgebung"
                value={environment}
                onChange={(event) => setEnvironment(event.target.value)}
                placeholder="Produktion, Staging oder Development"
              />
            </label>
            <label htmlFor="vcs-target-label" className="space-y-1.5 text-xs font-medium">
              Zielname (optional)
              <Input
                id="vcs-target-label"
                aria-label="Zielname"
                value={name}
                onChange={(event) => setName(event.target.value)}
                placeholder={`${customer || "Kunde"} · ${environment}`}
              />
            </label>
            <VersioningSelect
              label="Zielverbindung"
              value={connectionId}
              onChange={(value) => {
                setConnectionId(value);
                const connection = connections.find((item) => item.id === value);
                setDatabase(
                  connection
                    ? (databaseFromConnectionString(connection.connectionString) ?? "")
                    : "",
                );
                setSchema("");
              }}
              placeholder="Verbindung auswählen"
              options={connections
                .filter((connection) => connection.kind === project.kind)
                .map((connection) => ({ value: connection.id, label: connection.name }))}
            />
            <label className="space-y-1.5 text-xs font-medium" htmlFor="vcs-target-database">
              Datenbank
              <Input
                id="vcs-target-database"
                aria-label="Zieldatenbank"
                placeholder="Datenbank der Verbindung"
                value={database}
                onChange={(event) => {
                  setDatabase(event.target.value);
                  setSchema("");
                }}
              />
            </label>
            <label className="space-y-1.5 text-xs font-medium" htmlFor="vcs-target-schema">
              Kundenschema
              <Input
                id="vcs-target-schema"
                aria-label="Zielschema"
                list="vcs-target-schemas"
                placeholder={
                  loadingSchemas ? "Schemas werden geladen" : "Vorhandenes Schema wählen"
                }
                value={schema}
                onChange={(event) => setSchema(event.target.value)}
              />
              <datalist id="vcs-target-schemas">
                {availableSchemas.map((item) => (
                  <option key={item} value={item} />
                ))}
              </datalist>
            </label>
            <InlineError className="text-xs text-destructive">{schemaError}</InlineError>
            <AnimatePresence initial={false}>
              {production && (
                <motion.label
                  key="presence"
                  {...appear("fade")}
                  className="space-y-1.5 text-xs font-medium"
                  htmlFor="vcs-control-schema"
                >
                  Getrenntes Kontrollschema
                  <Input
                    id="vcs-control-schema"
                    value={ledgerSchema}
                    onChange={(event) => setLedgerSchema(event.target.value)}
                  />
                  <span className="block text-muted-foreground">
                    Von der DBA eingerichtet, mit getrenntem Eigentümer und geschütztem Journal.
                  </span>
                </motion.label>
              )}
            </AnimatePresence>
            <AnimatePresence initial={false}>
              {sourceSchema.length === 1 && schema && (
                <motion.p
                  key="presence"
                  {...appear("rise")}
                  className="text-[11px] text-muted-foreground"
                >
                  Zuordnung: <span className="font-mono">{sourceSchema[0]}</span> →{" "}
                  <span className="font-mono">{schema}</span>
                </motion.p>
              )}
            </AnimatePresence>
            <AnimatePresence initial={false}>
              {sourceSchema.length !== 1 && (
                <motion.p
                  key="presence"
                  {...appear("rise")}
                  className="text-[11px] text-amber-700 dark:text-amber-300"
                >
                  Vor der Zuordnung genau ein Quellschema unter Änderungen aufnehmen.
                </motion.p>
              )}
            </AnimatePresence>
            <label className="flex items-center gap-2 text-xs">
              <input
                type="checkbox"
                checked={production}
                onChange={(event) => setProduction(event.target.checked)}
              />
              Produktionsumgebung
            </label>
            <Button
              size="sm"
              disabled={
                !customer.trim() ||
                !environment.trim() ||
                !connectionId ||
                !schema.trim() ||
                loadingSchemas ||
                Boolean(schemaError) ||
                sourceSchema.length !== 1
              }
              onClick={() => void run(add, "Datenbank zugeordnet")}
            >
              Kundenziel speichern
            </Button>
          </motion.div>
        )}
      </AnimatePresence>
      <AnimatePresence initial={false}>
        {targets.targets.length > 0 && (
          <motion.div key="presence" {...appear("rise")} className="flex items-center gap-2">
            <div className="min-w-0 flex-1">
              <VersioningSelect
                label="Zielrelease"
                value={releaseId}
                onChange={(value) => {
                  setReleaseId(value);
                  setPlans([]);
                  setPreflight([]);
                  setRecovery(null);
                }}
                placeholder="Zielrelease auswählen"
                options={[
                  ...releases.map((release) => ({ value: release.id, label: release.id })),
                  ...changeFiles.map((change) => ({
                    value: `change:${change.id}`,
                    label: `Einzeländerung · ${change.title}`,
                  })),
                ]}
              />
            </div>
            <Button
              size="sm"
              aria-label={`Update für ${selection.length} Ziele planen`}
              disabled={!selection.length || !releaseId}
              onClick={() => void run(() => plan())}
            >
              Planen
              {selection.length > 0 && (
                <span className="tabular-nums opacity-60">{selection.length}</span>
              )}
              <ArrowRightIcon className="size-3.5" />
            </Button>
          </motion.div>
        )}
      </AnimatePresence>
      <AnimatePresence initial={false}>
        {targets.targets.length > 0 && (
          <motion.div key="presence" {...appear("rise")} className="space-y-2">
            <Input
              aria-label="Kunden und Ziele suchen"
              placeholder="Kunde, Umgebung, Datenbank oder Schema suchen…"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
            />
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                setSelection(
                  targets.targets
                    .filter(
                      (target) =>
                        targetProgress(target, releases, workspace.status).state === "pending",
                    )
                    .map((target) => target.id),
                );
                setPlans([]);
                setPreflight([]);
              }}
            >
              Alle Ziele mit offenen Updates auswählen
            </Button>
          </motion.div>
        )}
      </AnimatePresence>
      <div className="space-y-5">
        {customerGroups(targets.targets)
          .map((group) => ({
            ...group,
            targets: group.targets.filter((target) =>
              [
                group.customer,
                target.name,
                target.environment,
                target.database,
                target.schema,
                connections.find((connection) => connection.id === target.connectionId)?.name,
              ]
                .join(" ")
                .toLocaleLowerCase()
                .includes(search.toLocaleLowerCase()),
            ),
          }))
          .filter((group) => group.targets.length)
          .map((group) => (
            <section
              key={group.customer}
              aria-label={`Kunde: ${group.customer}`}
              className="rounded-xl bg-muted/15 p-2"
            >
              <header className="flex items-center gap-2 px-2 py-2">
                <input
                  type="checkbox"
                  aria-label={`Alle Ziele auswählen: ${group.customer}`}
                  checked={group.targets.every((target) => selection.includes(target.id))}
                  onChange={(event) => {
                    const ids = group.targets.map((target) => target.id);
                    setSelection((current) =>
                      event.target.checked
                        ? [...new Set([...current, ...ids])]
                        : current.filter((id) => !ids.includes(id)),
                    );
                    setPlans([]);
                    setPreflight([]);
                  }}
                />
                <h3 className="flex-1 text-xs font-semibold">{group.customer}</h3>
                <span className="text-[10px] text-muted-foreground">
                  {group.targets.length} Umgebungen
                </span>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => {
                    setCustomer(group.customer);
                    setName("");
                    setSetupOpen(true);
                  }}
                >
                  Umgebung hinzufügen
                </Button>
              </header>
              <ul className="space-y-1">
                {group.targets.map((target) => {
                  const unresolved = target.history.some(
                    (event) => event.status === "running" || event.status === "failed",
                  );
                  return (
                    <li
                      key={target.id}
                      className={cn(
                        "flex items-center gap-2.5 rounded-lg px-2 py-3 transition-colors hover:bg-muted/30",
                        selection.includes(target.id) && "bg-muted/40",
                      )}
                    >
                      <input
                        type="checkbox"
                        className="size-3.5 shrink-0"
                        aria-label={`Ziel auswählen: ${target.name}`}
                        checked={selection.includes(target.id)}
                        onChange={(event) => {
                          setSelection((items) =>
                            event.target.checked
                              ? [...items, target.id]
                              : items.filter((item) => item !== target.id),
                          );
                          setPlans([]);
                          setPreflight([]);
                        }}
                      />
                      <ServerIcon className="size-4 shrink-0 text-muted-foreground" />
                      <div className="min-w-0 flex-1">
                        <p className="flex items-center gap-1.5 text-xs font-medium">
                          <span className="truncate">{target.environment || target.name}</span>
                          {target.production && (
                            <span
                              className="size-1 shrink-0 rounded-full bg-amber-500"
                              title="Produktion"
                            />
                          )}
                        </p>
                        <p className="mt-1 truncate text-[10px] text-muted-foreground">
                          {connections.find((entry) => entry.id === target.connectionId)?.name ??
                            "Verbindung fehlt"}
                          {connectionServerLabel(
                            connections.find((entry) => entry.id === target.connectionId)
                              ?.connectionString,
                          )
                            ? ` · ${connectionServerLabel(connections.find((entry) => entry.id === target.connectionId)?.connectionString)}`
                            : ""}
                          {target.database ? ` · ${target.database}` : ""}
                          {target.schema ? ` / ${target.schema}` : ""} ·{" "}
                          {target.production ? "Produktion" : "Test"}
                        </p>
                        <p
                          className={cn(
                            "mt-1 text-[10px]",
                            targetProgress(target, releases, workspace.status).state === "pending"
                              ? "text-primary"
                              : "text-muted-foreground",
                          )}
                        >
                          <VersioningLedgerSummary
                            progress={targetProgress(target, releases, workspace.status)}
                          />
                        </p>
                        {unresolved && (
                          <p className="mt-1 flex items-center gap-1 text-[10px] text-amber-600 dark:text-amber-400">
                            <CircleAlertIcon className="size-3" />
                            Stand abgleichen
                          </p>
                        )}
                        {(target.paused || target.pinnedRelease || target.track) && (
                          <p className="mt-1 text-[10px] text-muted-foreground">
                            {target.track ?? "main"}
                            {target.paused ? " · Pausiert" : ""}
                            {target.pinnedRelease ? ` · Max. ${target.pinnedRelease}` : ""}
                          </p>
                        )}
                        {!target.release && baselineId && (
                          <Button
                            size="sm"
                            variant="ghost"
                            className="mt-2 h-7 px-2 text-[11px]"
                            disabled={!target.connectionId}
                            onClick={() =>
                              void run(async () => {
                                await baselineTarget(
                                  repo,
                                  project,
                                  target.id,
                                  connectionFor(target),
                                  baselineId,
                                  false,
                                  connections,
                                );
                                await refresh();
                              }, "Baseline geprüft und zugeordnet")
                            }
                          >
                            Baseline {baselineId} prüfen
                          </Button>
                        )}
                        {!target.release && baselineId && (
                          <Button
                            size="sm"
                            variant="ghost"
                            className="mt-2 h-7 px-2 text-[11px]"
                            disabled={!target.connectionId}
                            onClick={() =>
                              void run(async () => {
                                setBaselineReview({
                                  target,
                                  releaseId: baselineId,
                                  result: await classifyTarget(
                                    repo,
                                    project,
                                    target,
                                    connectionFor(target),
                                    baselineId,
                                  ),
                                });
                              })
                            }
                          >
                            Mit Altstand aufnehmen
                          </Button>
                        )}
                      </div>
                      <span className="max-w-24 truncate rounded-md bg-muted/50 px-2 py-1 font-mono text-[10px] text-muted-foreground">
                        {target.release?.id ?? "Ohne Baseline"}
                      </span>
                      <IconMenu>
                        <DropdownMenuTrigger asChild>
                          <VersioningIconButton
                            icon={EllipsisIcon}
                            label={`Aktionen: ${target.name}`}
                            disabled={workspace.busy}
                          />
                        </DropdownMenuTrigger>
                        <IconMenuContent>
                          <IconMenuItem
                            icon={<ScanSearchIcon />}
                            label="Stand prüfen"
                            disabled={!target.release}
                            onSelect={() =>
                              void run(async () => {
                                const result = await inspectTarget(
                                  repo,
                                  project,
                                  target,
                                  connectionFor(target),
                                );
                                setDifferenceName(target.name);
                                setDifferences(result.differences);
                                workspace.setMessage(`Stand geprüft: ${target.name}`);
                              })
                            }
                          />
                          <IconMenuItem
                            icon={<GitMergeIcon />}
                            label="Auf Standard angleichen"
                            disabled={!target.release || !target.variances?.length}
                            onSelect={() => setAligning(target)}
                          />
                          <IconMenuItem
                            icon={<ListChecksIcon />}
                            label="Abhakliste übernehmen"
                            disabled={!target.release || !target.connectionId}
                            onSelect={() =>
                              void run(async () => {
                                const ledger = await adoptTarget(
                                  repo,
                                  project,
                                  target,
                                  connectionFor(target),
                                );
                                workspace.setMessage(
                                  `${target.name}: ${ledger.changes.size} Änderungen abgehakt`,
                                );
                              })
                            }
                          />
                          <IconMenuItem
                            icon={<RefreshCwIcon />}
                            label={
                              baselineId
                                ? `Stand abgleichen · Release ${baselineId}`
                                : "Stand abgleichen · zuerst Zielrelease auswählen"
                            }
                            disabled={!baselineId}
                            onSelect={() => {
                              setRecovery(target);
                              setRecoveryConfirmation("");
                            }}
                          />
                          <IconMenuSeparator />
                          <IconMenuItem
                            icon={<Settings2Icon />}
                            label="Kundenzuordnung und Update-Regeln"
                            onSelect={() => setEditingId(target.id)}
                          />
                        </IconMenuContent>
                      </IconMenu>
                    </li>
                  );
                })}
              </ul>
            </section>
          ))}
      </div>
      <AnimatePresence initial={false}>
        {!targets.targets.length && (
          <motion.div
            key="presence"
            {...appear("rise")}
            className="flex flex-col items-center gap-3 py-12 text-center"
          >
            <DatabaseIcon className="size-7 text-muted-foreground" strokeWidth={1.4} />
            <p className="text-xs font-medium">Ein Produkt, mehrere Kundenstände</p>
            <p className="max-w-64 text-[11px] leading-relaxed text-muted-foreground">
              Ordne jedem Kunden seine Umgebungen mit Serververbindung, Datenbank und Schema zu. Ein
              gemeinsamer Release aktualisiert die ausgewählten Ziele auf ihren jeweiligen
              Ausgangsständen.
            </p>
          </motion.div>
        )}
      </AnimatePresence>
      {editing && (
        <Dialog open onOpenChange={(open) => !open && setEditingId(null)}>
          <DialogContent className="vcs-surface sm:max-w-md">
            <DialogHeader>
              <DialogTitle>{editing.name}</DialogTitle>
              <DialogDescription className="text-xs">
                Kundenzuordnung und Update-Regeln dieses Ziels
              </DialogDescription>
            </DialogHeader>
            <fieldset disabled={workspace.busy} className="flex min-w-0 flex-col gap-3">
              <VersioningTargetDetails
                workspace={workspace}
                target={editing}
                onSaved={() => {
                  setPlans([]);
                  setPreflight([]);
                }}
              />
              <VersioningTargetPolicy
                workspace={workspace}
                target={editing}
                onSaved={() => {
                  setPlans([]);
                  setPreflight([]);
                }}
              />
            </fieldset>
          </DialogContent>
        </Dialog>
      )}
      {aligning && (
        <VersioningAlign
          key={aligning.id}
          target={aligning}
          releases={releases}
          busy={workspace.busy}
          onClose={() => setAligning(null)}
          onPreview={(standard, allowDrops) =>
            new Promise((resolve) =>
              run(async () =>
                resolve(
                  await alignmentDraft(
                    repo,
                    project,
                    aligning,
                    connectionFor(aligning),
                    standard,
                    allowDrops,
                  ),
                ),
              ),
            )
          }
          onSave={(draft) =>
            void run(async () => {
              const paths = await saveAlignment(repo, draft);
              await versioningRepository({
                action: "commit",
                repo,
                paths,
                name: draft.change?.title ?? draft.id,
              });
              setReleaseId(`change:${draft.id}`);
              setSelection([aligning.id]);
              await refresh();
            }, "Angleich-Änderung committet. Jetzt planen und als Einzeländerung ausrollen.")
          }
          onFinish={(standard) =>
            void run(async () => {
              await finishAlignment(repo, project, aligning.id, connectionFor(aligning));
              await versioningRepository({
                action: "commit",
                repo,
                paths: [TEAM_PATH],
                name: `${aligning.name} zurück auf main`,
              });
              setReleaseId(standard);
              setSelection([aligning.id]);
              setAligning(null);
              await refresh();
            }, `Abweichungen entfernt. Jetzt ${standard} planen und ausrollen.`)
          }
        />
      )}
      {baselineReview && (
        <VersioningBaselineReview
          key={`${baselineReview.target.id}:${baselineReview.releaseId}`}
          target={baselineReview.target}
          releaseId={baselineReview.releaseId}
          result={baselineReview.result}
          busy={workspace.busy}
          onCancel={() => setBaselineReview(null)}
          onConfirm={(deviations) =>
            void run(async () => {
              await baselineTarget(
                repo,
                project,
                baselineReview.target.id,
                connectionFor(baselineReview.target),
                baselineReview.releaseId,
                false,
                connections,
                deviations,
              );
              setBaselineReview(null);
              await refresh();
            }, "Altstand aufgenommen. Teamkonfiguration committen, bevor ausgerollt wird.")
          }
        />
      )}
      <AnimatePresence initial={false}>
        {recovery && (
          <motion.div
            key="presence"
            {...appear("rise")}
            role="dialog"
            aria-label="Stand abgleichen"
            className="flex flex-col gap-3 rounded-lg bg-amber-500/5 p-4"
          >
            <h2 className="text-xs font-semibold">{recovery.name}: Stand abgleichen</h2>
            <p className="text-xs leading-relaxed">
              Vorher sicherstellen, dass kein Deployment mehr läuft und alle Datenmigrationen
              manuell geprüft oder repariert wurden. Der Schema-Vergleich allein kann Änderungen an
              Datenzeilen nicht bestätigen. Ein aktiver Rollout blockiert den Abgleich.
            </p>
            <Input
              aria-label="Wiederherstellung bestätigen"
              placeholder={`Geprüften Release ${baselineId} eingeben`}
              value={recoveryConfirmation}
              onChange={(event) => setRecoveryConfirmation(event.target.value)}
            />
            <div className="flex gap-2">
              <Button
                disabled={!baselineId || recoveryConfirmation !== baselineId}
                onClick={() =>
                  void run(async () => {
                    await baselineTarget(
                      repo,
                      project,
                      recovery.id,
                      connectionFor(recovery),
                      baselineId,
                      true,
                      connections,
                    );
                    setRecovery(null);
                    await refresh();
                  }, "Geprüfter Datenbankstand abgeglichen")
                }
              >
                Manuell geprüften Stand freigeben
              </Button>
              <Button variant="outline" onClick={() => setRecovery(null)}>
                Abbrechen
              </Button>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
      <AnimatePresence initial={false}>
        {differences.length > 0 && (
          <motion.div key="presence" {...appear("rise")} className="space-y-2">
            <h2 className="mb-2 text-xs font-semibold">Standprüfung · {differenceName}</h2>
            {differences.map((difference) => (
              <details key={difference.id} className="rounded-lg bg-muted/30 p-3 text-xs">
                <summary>
                  {difference.label}:{" "}
                  {difference.status === "unchanged" ? "Entspricht Release" : "Abweichung"}
                </summary>
                <div className="mt-3 grid gap-3">
                  <pre className="max-h-64 overflow-auto whitespace-pre-wrap text-xs">
                    {difference.expected}
                  </pre>
                  <pre className="max-h-64 overflow-auto whitespace-pre-wrap text-xs">
                    {difference.actual}
                  </pre>
                </div>
              </details>
            ))}
          </motion.div>
        )}
      </AnimatePresence>
      <AnimatePresence initial={false}>
        {preflight.some((item) => item.error) && (
          <motion.div
            key="presence"
            {...appear("drop")}
            role="alert"
            className="space-y-2 rounded-lg bg-destructive/5 p-3 text-xs text-destructive"
          >
            <p className="font-medium">Rollout blockiert · keine Änderungen ausgeführt</p>
            {preflight
              .filter((item) => item.error)
              .map((item) => (
                <div key={item.target.id} className="space-y-1.5">
                  <p>
                    {item.target.name}: {item.error}
                  </p>
                  {item.plan && (
                    <VersioningCodeDriftActions
                      plan={item.plan}
                      busy={workspace.busy}
                      onAdopt={(id) =>
                        void run(async () => {
                          await adoptCustomerCode(
                            repo,
                            project,
                            item.target,
                            connectionFor(item.target),
                            id,
                          );
                          await refresh();
                        }, "Kundencode in die Arbeitskopie übernommen. Daraus einen Release erstellen.")
                      }
                      onVariance={(id) =>
                        void run(async () => {
                          await recordCodeVariance(
                            repo,
                            project,
                            item.target.id,
                            connectionFor(item.target),
                            id,
                            "Direkt beim Kunden geändert",
                          );
                          await refresh();
                        }, "Abweichung festgehalten. Teamkonfiguration committen und neu planen.")
                      }
                      onOverride={(id) =>
                        void run(async () => {
                          const next = {
                            ...overrides,
                            [item.target.id]: [...(overrides[item.target.id] ?? []), id],
                          };
                          setOverrides(next);
                          await plan(next);
                        })
                      }
                    />
                  )}
                </div>
              ))}
          </motion.div>
        )}
      </AnimatePresence>
      <AnimatePresence initial={false}>
        {plans.length > 0 && (
          <motion.div
            key="presence"
            {...appear("rise")}
            className="flex flex-col gap-3 rounded-xl bg-muted/35 p-4"
          >
            <div ref={scriptFeature.ref} className="flex items-center gap-1">
              <h2 className="flex flex-1 items-center gap-2 text-xs font-semibold">
                Rollout prüfen{scriptFeature.isNew && <NewBadge />}
              </h2>
              <VersioningIconButton
                icon={FileDownIcon}
                label={
                  plans.length === 1
                    ? "Migrationsskript speichern (für Systeme ohne direkten Rollout)"
                    : "Migrationsskripte aller Ziele in einen Ordner speichern"
                }
                className="size-7"
                onClick={() =>
                  void run(async () => {
                    const count = await saveMigrationScripts(plans, project);
                    if (count)
                      toast.success(
                        count === 1
                          ? "Migrationsskript gespeichert"
                          : `${count} Migrationsskripte gespeichert`,
                      );
                  })
                }
              />
            </div>
            <p className="text-[11px] text-muted-foreground">
              Vor dem Start werden alle ausgewählten Ziele erneut geprüft. Freigabe: 15 Minuten.
              Spätere Release-Vorbedingungen werden nach ihren Vorgängern geprüft.
            </p>
            {plans.map((item) => (
              <details key={item.target.id} className="text-xs leading-relaxed">
                <summary>
                  {item.target.name}: {item.from.id} → {item.to.id} · {item.changes.length}{" "}
                  {item.changes.length === 1 ? "Änderung" : "Änderungen"} offen ·{" "}
                  {item.drift.length} Abweichungen
                </summary>
                <div className="mt-2 flex items-start gap-1">
                  <pre className="max-h-80 min-w-0 flex-1 overflow-auto whitespace-pre-wrap text-xs">
                    {item.sql.join("\n\n")}
                  </pre>
                  <VersioningIconButton
                    icon={FileDownIcon}
                    label={`Migrationsskript für ${item.target.name} speichern`}
                    className="size-7"
                    onClick={() =>
                      void run(async () => {
                        if (await saveMigrationScripts([item], project))
                          toast.success("Migrationsskript gespeichert");
                      })
                    }
                  />
                  <VersioningIconButton
                    icon={CopyIcon}
                    label={`Migrationsskript für ${item.target.name} kopieren`}
                    className="size-7"
                    onClick={() =>
                      void run(async () =>
                        copyWithToast(await migrationScriptText(item, project), "Migrationsskript"),
                      )
                    }
                  />
                </div>
                <p className="mt-2 text-muted-foreground">
                  {item.binding.label}
                  {item.binding.edition ? ` · Edition ${item.binding.edition}` : ""}
                </p>
                {item.delivery && item.releases.length > 0 && (
                  <VersioningDeliveryGates
                    workspace={workspace}
                    report={item.delivery}
                    problems={item.promotionProblems}
                  />
                )}
                {item.policy.policy.requireApproval && (
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() =>
                      void run(async () => {
                        await control(
                          connectionFor(item.target),
                          project,
                          item.target,
                          "request-review",
                          { body: item.reviewArtifact },
                        );
                      }, "Freigabe angefragt – zweiter Datenbankbenutzer prüft unter Aktivität")
                    }
                  >
                    Freigabe anfragen
                  </Button>
                )}
                {!item.releases.length && <p>Bereits auf dem Zielstand · wird übersprungen.</p>}
                {item.risks.map((risk) => (
                  <p className="mt-2 text-amber-700 dark:text-amber-300" key={risk}>
                    {risk}
                  </p>
                ))}
                {item.steps.map(({ release, changes }) => (
                  <div className="mt-3 space-y-1" key={release.id}>
                    <p className="font-medium">
                      {release.id} · {release.safety?.phase ?? "Ohne Betriebsplan"}
                    </p>
                    <p>
                      {changes.length
                        ? changes.map((change) => change.title).join(" · ")
                        : "Alle Änderungen bereits abgehakt"}
                    </p>
                    <p>{release.safety?.notes}</p>
                    <p>
                      Vorprüfungen:{" "}
                      {release.safety?.preconditions.map((check) => check.title).join(", ") ||
                        "Keine"}
                    </p>
                    <p>
                      Nachprüfungen:{" "}
                      {release.safety?.postconditions.map((check) => check.title).join(", ") ||
                        "Keine"}
                    </p>
                  </div>
                ))}
              </details>
            ))}
            <p className="text-[11px] leading-relaxed text-muted-foreground">
              Ziele werden nacheinander aktualisiert. Beim ersten Fehler stoppt der Rollout.{" "}
              {project.kind === "oracle"
                ? "Oracle-DDL kann bei einem Fehler bereits gespeichert sein."
                : "Jeder Release wird in einer eigenen Transaktion ausgeführt."}
            </p>
            <VersioningSelect
              label="Rollout-Welle"
              value={waveLimit}
              onChange={setWaveLimit}
              options={[
                { value: "1", label: "Canary · zunächst eine Datenbank" },
                { value: "5", label: "Welle · bis zu 5 Datenbanken" },
                { value: "10", label: "Welle · bis zu 10 Datenbanken" },
                { value: "1000", label: "Große Welle · bis zu 1.000 Datenbanken" },
              ]}
            />
            <p className="text-[11px] text-muted-foreground">
              Nach jeder Welle Anwendung und Betrieb prüfen. Verbleibende Ziele anschließend neu
              planen und ausdrücklich starten.
            </p>
            <AnimatePresence initial={false}>
              {snapshotTargets(
                project,
                plans.filter((item) => item.releases.length).map((item) => item.target),
              ).length > 0 && (
                <motion.label
                  key="presence"
                  {...appear("rise")}
                  className="flex items-start gap-2 text-xs leading-relaxed"
                >
                  <input
                    type="checkbox"
                    checked={snapshot}
                    onChange={(event) => setSnapshot(event.target.checked)}
                  />
                  <span>
                    Vorher eine Sicherung jedes Produktivsystems erstellen
                    <span className="block text-[11px] text-muted-foreground">
                      Verschlüsselt mit pg_dump im Tresor unter Datenbank → Sicherungen. Schlägt sie
                      fehl, startet der Rollout nicht. Große Datenbanken brauchen entsprechend Zeit
                      und Platz.
                    </span>
                  </span>
                </motion.label>
              )}
            </AnimatePresence>
            <AnimatePresence initial={false}>
              {project.kind === "oracle" &&
                plans.some(
                  (item) => item.releases.length && targetStage(item.target) === "production",
                ) && (
                  <motion.p
                    key="presence"
                    {...appear("rise")}
                    className="text-[11px] leading-relaxed text-amber-700 dark:text-amber-300"
                  >
                    Für Oracle erstellt l8db keine Sicherung. Vor dem Rollout auf Produktion eine
                    eigene Sicherung anlegen, etwa per RMAN, Flashback oder Export der Packages.
                  </motion.p>
                )}
            </AnimatePresence>
            <label className="text-xs leading-relaxed" htmlFor="versioning-deploy-confirmation">
              Release- oder Änderungs-ID zur Bestätigung eingeben
              <Input
                id="versioning-deploy-confirmation"
                aria-label="Deployment bestätigen"
                value={confirmation}
                onChange={(event) => setConfirmation(event.target.value)}
              />
            </label>
            <Button
              disabled={
                confirmation !== rolloutId ||
                preflight.some((item) => item.error) ||
                plans.every((item) => !item.releases.length) ||
                plans.some((item) => item.drift.length > 0)
              }
              onClick={() => void run(execute)}
            >
              Geprüften Rollout ausführen
            </Button>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

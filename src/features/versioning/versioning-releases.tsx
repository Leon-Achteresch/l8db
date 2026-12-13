import {
  ArrowLeftIcon,
  FileDiffIcon,
  PlusIcon,
  TagIcon,
  Trash2Icon,
  Undo2Icon,
} from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { useEffect, useState } from "react";
import { NewBadge } from "@/components/new-badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { versioningRepository } from "@/lib/db";
import { useNewFeatureVisibility } from "@/lib/hooks/use-new-feature-visibility";
import { appear, presence } from "@/lib/motion-presets";
import { cn } from "@/lib/utils";
import { derivedTouches } from "@/lib/versioning/change-plan";
import {
  generateMigration,
  groundwork,
  type MigrationDraft,
  splitMigrations,
} from "@/lib/versioning/migrations";
import {
  checksum,
  deployKind,
  destructiveStatement,
  PROJECT_PATH,
  parseRelease,
  releaseParents,
  releasePath,
  releaseTrack,
  validateMigration,
  validateReleaseGraph,
} from "@/lib/versioning/model";
import { encode, saveFile } from "@/lib/versioning/repository";
import { restoreReleaseFiles, rollbackBases } from "@/lib/versioning/rollback";
import { defaultSafety } from "@/lib/versioning/safety";
import { workingSnapshot } from "@/lib/versioning/sources";
import { changedFiles } from "@/lib/versioning/status";
import type { DatabaseRelease, ManagedObject, ObjectSnapshot } from "@/lib/versioning/types";
import type { VersioningWorkspace } from "./use-versioning";
import { VersioningChangeCreate } from "./versioning-change-create";
import { VersioningIconButton } from "./versioning-icon-button";
import { VersioningSafetyEditor } from "./versioning-safety-editor";
import { VersioningSelect } from "./versioning-select";

export function VersioningReleases({
  workspace,
  onRollout,
}: {
  workspace: VersioningWorkspace;
  onRollout: (id: string) => void;
}) {
  const { repo, project, projectText, releases, run, refresh } = workspace;
  const feature = useNewFeatureVisibility<HTMLDivElement>("versioning.releases.generate");
  const [creating, setCreating] = useState(false);
  const [migration, setMigration] = useState<MigrationDraft | null>(null);
  const [allowDrops, setAllowDrops] = useState(false);
  const [manualReviewed, setManualReviewed] = useState(false);
  const [generatedFor, setGeneratedFor] = useState("");
  const [id, setId] = useState("");
  const [parent, setParent] = useState("");
  const [mergeParent, setMergeParent] = useState("");
  const mergeFeature = useNewFeatureVisibility<HTMLDivElement>("versioning.releases.merge");
  const [sql, setSql] = useState("");
  const [track, setTrack] = useState("main");
  const [safety, setSafety] = useState(defaultSafety);
  const [selected, setSelected] = useState<DatabaseRelease | null>(
    () => releases.find((release) => release.id === workspace.requestedRollbackId) ?? null,
  );
  useEffect(() => {
    if (workspace.requestedRollbackId) workspace.setRequestedRollbackId("");
  }, [workspace.requestedRollbackId, workspace.setRequestedRollbackId]);
  useEffect(() => {
    workspace.setDirty(
      Boolean(
        id.trim() ||
          sql.trim() ||
          track !== "main" ||
          JSON.stringify(safety) !== JSON.stringify(defaultSafety()),
      ),
    );
  }, [id, sql, track, safety, workspace.setDirty]);
  const snapshots = async (
    objects: ManagedObject[] = project?.objects ?? [],
  ): Promise<ObjectSnapshot[]> => {
    if (!objects.length) throw new Error("Zuerst mindestens ein Objekt aufnehmen.");
    const result: ObjectSnapshot[] = [];
    for (const object of objects) {
      result.push(await workingSnapshot(repo, object));
    }
    return result;
  };
  const generate = async (predecessor = parent, objects?: ManagedObject[]) => {
    if (!project) return;
    const before = releases.find((release) => release.id === predecessor);
    if (!before) throw new Error("Für einen Migrationsentwurf einen Vorgänger auswählen.");
    const current = await snapshots(objects);
    const result = generateMigration(
      project.kind,
      before,
      current,
      allowDrops,
      project.additiveOnly ?? false,
    );
    setMigration(result);
    setManualReviewed(false);
    setGeneratedFor(JSON.stringify(current.map((item) => [item.object.id, item.checksum])));
    setSql(result.sql);
    if (!result.changes.length)
      workspace.setMessage(
        "Keine Schemaänderungen. Datenmigrationen können als SQL ergänzt werden.",
      );
  };
  const prepare = async (line = "main") => {
    const latest = releases.filter((release) => releaseTrack(release) === line).at(-1);
    setParent(latest?.id ?? "");
    setTrack(line);
    setId(latest ? "" : `baseline-${new Date().toISOString().slice(0, 10)}`);
    setCreating(true);
    if (latest) await generate(latest.id);
  };
  const rollback = async (release: DatabaseRelease, tip: DatabaseRelease) => {
    if (!project) return;
    const open = [...changedFiles(workspace.status?.changes ?? "").keys()].filter((path) =>
      path.startsWith("database/"),
    );
    if (open.length)
      throw new Error("Offene Änderungen unter database/ zuerst committen oder verwerfen.");
    const head = workspace.status?.head;
    if (!head || changedFiles(workspace.status?.changes ?? "").has(releasePath(release.id)))
      throw new Error("Zurückgenommen wird nur auf einen committeten Release.");
    const restored = await restoreReleaseFiles(repo, project, projectText, release, head);
    await refresh();
    setParent(tip.id);
    setTrack(releaseTrack(tip));
    let revertId = `${tip.id}-revert`;
    for (let index = 2; releases.some((entry) => entry.id === revertId); index++)
      revertId = `${tip.id}-revert-${index}`;
    setId(revertId);
    setCreating(true);
    await generate(tip.id, restored.objects);
  };
  const create = async (commit: boolean) => {
    if (!project) return;
    const path = releasePath(id);
    if (releases.some((release) => release.id === id))
      throw new Error("Release-ID existiert bereits. Einen neuen Release anlegen.");
    if (!parent && releases.some((release) => releaseTrack(release) === track))
      throw new Error(
        "Für diese Release-Linie existiert bereits eine Baseline. Einen Vorgänger auswählen.",
      );
    const objects = await snapshots();
    if (
      generatedFor &&
      generatedFor !== JSON.stringify(objects.map((item) => [item.object.id, item.checksum]))
    )
      throw new Error(
        "Definitionen wurden seit der SQL-Erzeugung geändert. Migration erneut erzeugen und prüfen.",
      );
    if (migration?.issues.length && !manualReviewed)
      throw new Error("Offene Migrationspunkte im SQL ergänzen und ihre Prüfung bestätigen.");
    if (parent && !sql.trim())
      throw new Error("Ein Update-Release benötigt eine geprüfte Migration.");
    if (!parent && sql.trim())
      throw new Error(
        "Eine Baseline erfasst den bestehenden Stand. SQL erst im nächsten Release hinzufügen.",
      );
    if (sql.trim()) validateMigration(sql, deployKind(project.kind));
    const release: DatabaseRelease = {
      format: 2,
      id,
      projectId: project.id,
      kind: deployKind(project.kind),
      parents: parent ? [parent, ...(mergeParent ? [mergeParent] : [])] : [],
      createdAt: new Date().toISOString(),
      objects,
      migrations: sql.trim()
        ? ((migration && sql === migration.sql
            ? await splitMigrations(project.kind, id, migration)
            : null) ?? [
            {
              id: `${id}-migration`,
              title: `Update auf ${id}`,
              sql,
              checksum: await checksum(sql),
              ...(mergeParent
                ? derivedTouches(
                    { objects } as DatabaseRelease,
                    releases.find((release) => release.id === parent),
                  )
                : {}),
            },
          ])
        : await groundwork(project.kind, id, objects),
      track,
      safety: {
        ...safety,
        preconditions: await Promise.all(
          safety.preconditions.map(async (check) => ({
            ...check,
            checksum: await checksum(check.sql),
          })),
        ),
        postconditions: await Promise.all(
          safety.postconditions.map(async (check) => ({
            ...check,
            checksum: await checksum(check.sql),
          })),
        ),
      },
    };
    if (project.additiveOnly && allowDrops)
      release.migrations = release.migrations.map((entry) =>
        validateMigration(entry.sql, release.kind).some(destructiveStatement)
          ? { ...entry, destructive: true }
          : entry,
      );
    await parseRelease(encode(release), project);
    validateReleaseGraph([...releases, release]);
    await saveFile(repo, path, encode(release), null);
    workspace.setDirty(false);
    setSelected(release);
    setCreating(false);
    setId("");
    setSql("");
    setTrack("main");
    setSafety(defaultSafety());
    setMigration(null);
    setGeneratedFor("");
    setManualReviewed(false);
    setAllowDrops(false);
    setMergeParent("");
    workspace.setDirty(false);
    try {
      if (commit) {
        const paths = [
          ...new Set(
            [
              PROJECT_PATH,
              path,
              ...objects.flatMap((item) => [
                item.object.path,
                ...(item.object.bodyPath ? [item.object.bodyPath] : []),
              ]),
              ...changedFiles(workspace.status?.changes ?? "").keys(),
            ].filter(
              (file) =>
                file === PROJECT_PATH || file === path || file.startsWith("database/objects/"),
            ),
          ),
        ];
        await versioningRepository({
          action: "commit",
          repo,
          name: `Database release ${id}`,
          paths,
        });
      }
    } finally {
      await refresh();
    }
  };
  const chosen = selected ?? releases.at(-1);
  const changes = changedFiles(workspace.status?.changes ?? "");
  const revertFrom =
    chosen && workspace.status?.head && !changes.has(releasePath(chosen.id))
      ? rollbackBases(releases, chosen).filter((tip) => !changes.has(releasePath(tip.id)))
      : [];
  return (
    <div ref={feature.ref} className="space-y-5">
      <div className="flex items-center gap-2">
        <div className="flex-1">
          <h2 className="flex items-center gap-2 text-sm font-semibold">
            {creating ? "Migration & Release vorbereiten" : "Releases"}
            {feature.isNew && <NewBadge />}
          </h2>
          <p className="mt-1 text-[11px] text-muted-foreground">
            {creating
              ? "Definitionen und Migrationen gemeinsam fixieren."
              : `${releases.length} Versionen im Repository`}
          </p>
        </div>
        {creating ? (
          <>
            <VersioningIconButton
              icon={Trash2Icon}
              label="Release-Entwurf verwerfen"
              onClick={() => {
                setId("");
                setSql("");
                setTrack("main");
                setSafety(defaultSafety());
                workspace.setDirty(false);
                setMigration(null);
                setGeneratedFor("");
                setAllowDrops(false);
                setManualReviewed(false);
                setCreating(false);
              }}
            />
            <VersioningIconButton
              icon={ArrowLeftIcon}
              label="Zur Releaseübersicht"
              onClick={() => {
                if (workspace.dirty)
                  void run(async () => {
                    throw new Error("Release-Entwurf zuerst speichern oder verwerfen.");
                  });
                else setCreating(false);
              }}
            />
          </>
        ) : (
          <VersioningIconButton
            icon={PlusIcon}
            label="Release vorbereiten"
            onClick={() => void run(prepare)}
          />
        )}
      </div>
      {!creating && project && (
        <VersioningChangeCreate
          workspace={workspace}
          project={project}
          reference={releases.filter((release) => releaseTrack(release) === "main").at(-1)}
        />
      )}
      {creating ? (
        <div className="flex flex-col gap-4">
          <div className="grid grid-cols-2 gap-3">
            <label htmlFor="vcs-release-id" className="space-y-1.5 text-xs font-medium">
              Release-ID
              <Input
                id="vcs-release-id"
                aria-label="Release-ID"
                placeholder="z. B. 4.2.0"
                value={id}
                onChange={(event) => setId(event.target.value)}
              />
            </label>
            <div className="space-y-1.5">
              <span className="text-xs font-medium">Vorgänger</span>
              <VersioningSelect
                hideLabel
                label="Vorgänger-Release"
                value={parent}
                onChange={(value) => {
                  setParent(value);
                  setMigration(null);
                  setGeneratedFor("");
                  setManualReviewed(false);
                }}
                options={[
                  { value: "", label: "Baseline" },
                  ...releases.map((release) => ({ value: release.id, label: release.id })),
                ]}
              />
            </div>
          </div>
          {parent && (
            <div ref={mergeFeature.ref} className="space-y-1.5">
              <span className="flex items-center gap-2 text-xs font-medium">
                Zweiter Vorgänger (Merge){mergeFeature.isNew && <NewBadge />}
              </span>
              <VersioningSelect
                hideLabel
                label="Zweiter Vorgänger-Release"
                value={mergeParent}
                onChange={setMergeParent}
                options={[
                  { value: "", label: "Kein Merge" },
                  ...releases
                    .filter((release) => release.id !== parent)
                    .map((release) => ({ value: release.id, label: release.id })),
                ]}
              />
              <p className="text-[11px] text-muted-foreground">
                Führt etwa einen Hotfix zurück in die Hauptlinie. Kunden auf dem Hotfix bekommen nur
                die Änderungen, die ihnen fehlen.
              </p>
            </div>
          )}
          <label htmlFor="vcs-release-track" className="space-y-1.5 text-xs font-medium">
            Release-Linie
            <Input
              id="vcs-release-track"
              aria-label="Release-Linie"
              value={track}
              onChange={(event) => setTrack(event.target.value)}
              placeholder="main oder Kundenvariante"
            />
          </label>
          <label className="flex items-start gap-2 text-[11px] text-muted-foreground">
            <input
              type="checkbox"
              checked={allowDrops}
              onChange={(event) => setAllowDrops(event.target.checked)}
            />
            Entfernungen beim nächsten Erzeugen einschließen. DROP-Anweisungen können Daten löschen.
            {project?.additiveOnly
              ? " Bei der Projektregel „nur additiv“ gilt das auch für Typwechsel und Verkürzungen und wird als Freigabe im Release vermerkt."
              : ""}
          </label>
          <label className="flex items-start gap-2 text-[11px] text-muted-foreground">
            <input
              type="checkbox"
              checked={project?.additiveOnly ?? false}
              onChange={(event) =>
                void run(async () => {
                  if (!project) return;
                  const { additiveOnly: _, ...rest } = project;
                  await saveFile(
                    repo,
                    PROJECT_PATH,
                    encode(event.target.checked ? { ...rest, additiveOnly: true } : rest),
                    projectText,
                  );
                  await refresh();
                }, "Projektregel gespeichert. project.json committen.")
              }
            />
            Projektregel „nur additiv“: Generator und Rollout weisen Entfernungen, Typwechsel und
            Verkürzungen ohne ausdrückliche Freigabe ab.
          </label>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label htmlFor="vcs-migration-sql" className="text-xs font-medium">
              Migrations-SQL
            </label>
            <div className="flex items-center gap-1">
              <Button
                size="sm"
                variant="ghost"
                disabled={!parent}
                onClick={() =>
                  void run(
                    () => generate(),
                    "Migrationsentwurf erzeugt. Vor Freigabe in einer Testdatenbank prüfen.",
                  )
                }
              >
                <FileDiffIcon className="size-3.5" />
                Migration automatisch erzeugen
              </Button>
            </div>
          </div>
          <AnimatePresence initial={false}>
            {migration && (
              <motion.div
                key="presence"
                {...presence("rise")}
                className="space-y-2 rounded-lg bg-muted/25 p-3"
              >
                <p className="text-xs font-medium">
                  {migration.changes.filter((change) => change.generated).length} von{" "}
                  {migration.changes.length} Änderungen automatisch erzeugt
                </p>
                {migration.changes.map((change) => (
                  <p key={change.label} className="text-[11px] text-muted-foreground">
                    {change.status === "added"
                      ? "Neu"
                      : change.status === "removed"
                        ? "Entfernt"
                        : "Geändert"}{" "}
                    · {change.label} · {change.generated ? "SQL erzeugt" : "Manuell ergänzen"}
                  </p>
                ))}
                {migration.issues.map((issue) => (
                  <p
                    key={issue.label}
                    className="text-[11px] leading-relaxed text-amber-700 dark:text-amber-300"
                  >
                    {issue.label}: {issue.reason}
                  </p>
                ))}
                <AnimatePresence initial={false}>
                  {migration.issues.length > 0 && (
                    <motion.label
                      key="presence"
                      {...presence("rise")}
                      className="flex items-start gap-2 text-xs"
                    >
                      <input
                        type="checkbox"
                        checked={manualReviewed}
                        onChange={(event) => setManualReviewed(event.target.checked)}
                      />
                      Alle offenen Punkte im SQL ergänzt und geprüft
                    </motion.label>
                  )}
                </AnimatePresence>
              </motion.div>
            )}
          </AnimatePresence>
          <details className="rounded-lg bg-muted/20 p-3">
            <summary className="cursor-pointer text-xs font-medium">
              Betriebsplan und Datenprüfungen
            </summary>
            <div className="mt-4">
              <VersioningSafetyEditor value={safety} onChange={setSafety} />
            </div>
          </details>
          <Textarea
            id="vcs-migration-sql"
            aria-label="Migrations-SQL"
            className="min-h-64 resize-y font-mono text-xs leading-relaxed"
            value={sql}
            onChange={(event) => {
              setSql(event.target.value);
              setManualReviewed(false);
            }}
            placeholder={
              parent
                ? "Geprüfte Migration für diesen Release …"
                : "Eine Baseline erfasst den bestehenden Stand ohne Migration."
            }
          />
          <p className="text-[11px] leading-relaxed text-muted-foreground">
            Speichern und committen fixiert den Release mit seinen Definitionen. Danach direkt zu
            den Kundenzielen wechseln und den Rollout prüfen.
          </p>
          <Button
            size="sm"
            disabled={!id.trim() || Boolean(migration?.issues.length && !manualReviewed)}
            onClick={() =>
              void run(
                () => create(true),
                "Release und Definitionen gespeichert und committet. Rollout unter Kunden planen.",
              )
            }
          >
            Release speichern und committen
          </Button>
          <Button
            size="sm"
            variant="ghost"
            disabled={!id.trim() || Boolean(migration?.issues.length && !manualReviewed)}
            onClick={() =>
              void run(
                () => create(false),
                "Release-Entwurf gespeichert. Vor dem Rollout committen.",
              )
            }
          >
            Nur als Entwurf speichern
          </Button>
        </div>
      ) : (
        <>
          <AnimatePresence initial={false}>
            {!releases.length && (
              <motion.div
                key="presence"
                {...appear("rise")}
                className="flex flex-col items-center gap-3 py-12 text-center"
              >
                <TagIcon className="size-7 text-muted-foreground" strokeWidth={1.4} />
                <p className="text-xs font-medium">Der erste Stand beginnt hier</p>
                <p className="max-w-64 text-[11px] leading-relaxed text-muted-foreground">
                  Nimm deine Definitionen auf und erstelle daraus eine Baseline.
                </p>
                <Button size="sm" variant="ghost" onClick={() => void run(prepare)}>
                  Baseline vorbereiten
                </Button>
              </motion.div>
            )}
          </AnimatePresence>
          <div className="max-h-64 space-y-1 overflow-auto">
            {[...releases].reverse().map((release) => (
              <button
                key={release.id}
                type="button"
                onClick={() => setSelected(release)}
                className={cn(
                  "flex w-full items-center gap-3 rounded-lg px-3 py-3 text-left transition-colors hover:bg-muted/40",
                  chosen?.id === release.id && "bg-muted/50",
                )}
              >
                <TagIcon className="size-4 shrink-0 text-muted-foreground" />
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-mono text-xs font-medium">{release.id}</span>
                  <span className="mt-1 block text-[11px] text-muted-foreground">
                    {releaseTrack(release)} · {release.objects.length} Objekte ·{" "}
                    {releaseParents(release).length
                      ? `von ${releaseParents(release).join(" + ")}`
                      : "Baseline"}
                  </span>
                </span>
                <span className="text-[10px] text-muted-foreground">
                  {changes.has(`database/releases/${release.id}.json`)
                    ? "Entwurf"
                    : new Date(release.createdAt).toLocaleDateString()}
                </span>
              </button>
            ))}
          </div>
          <AnimatePresence initial={false}>
            {chosen && (
              <motion.div key="presence" {...appear("rise")} className="space-y-3">
                <div className="flex items-center justify-between">
                  <h3 className="text-xs font-semibold">{chosen.id}</h3>
                  <span className="text-[11px] text-muted-foreground">
                    {chosen.migrations.length} Migrationen
                  </span>
                </div>
                <p className="text-[11px] leading-relaxed text-muted-foreground">
                  {chosen.objects
                    .map(
                      (entry) =>
                        `${entry.object.selection.schema}.${entry.object.selection.objectName}`,
                    )
                    .join(" · ")}
                </p>
                <pre className="max-h-80 overflow-auto whitespace-pre-wrap rounded-lg bg-muted/30 p-3 font-mono text-[11px] leading-relaxed">
                  {chosen.migrations.map((entry) => entry.sql).join("\n\n") ||
                    "Baseline · bestehender Ausgangsstand ohne Migration"}
                </pre>
                {changes.has(releasePath(chosen.id)) || !workspace.status?.head ? (
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() =>
                      void run(async () => {
                        await versioningRepository({
                          action: "commit",
                          repo,
                          name: `Database release ${chosen.id}`,
                          paths: [
                            PROJECT_PATH,
                            releasePath(chosen.id),
                            ...chosen.objects.flatMap((item) => [
                              item.object.path,
                              ...(item.object.bodyPath ? [item.object.bodyPath] : []),
                            ]),
                            ...changedFiles(workspace.status?.changes ?? "").keys(),
                          ].filter(
                            (file) =>
                              file === PROJECT_PATH ||
                              file === releasePath(chosen.id) ||
                              file.startsWith("database/objects/"),
                          ),
                        });
                        await refresh();
                      }, "Release committet")
                    }
                  >
                    Release committen
                  </Button>
                ) : (
                  <Button size="sm" onClick={() => onRollout(chosen.id)}>
                    Rollout für {chosen.id} planen
                  </Button>
                )}
                {revertFrom.map((tip) => (
                  <div key={tip.id} className="flex items-start gap-3 rounded-lg bg-muted/30 p-3">
                    <Undo2Icon className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
                    <div className="min-w-0 flex-1 text-[11px] leading-relaxed">
                      <p className="font-medium">
                        {tip.id} auf den Stand von {chosen.id} zurücknehmen
                      </p>
                      <p className="text-muted-foreground">
                        Setzt die Definitionen auf {chosen.id} zurück und bereitet auf der Linie{" "}
                        {releaseTrack(tip)} einen neuen Release nach {tip.id} mit dem passenden SQL
                        vor. Ausgerollt wird er wie jeder Release, zuerst auf Test.
                      </p>
                    </div>
                    <Button
                      size="sm"
                      variant="outline"
                      className="h-7 text-[11px]"
                      onClick={() =>
                        void run(
                          () => rollback(chosen, tip),
                          `Rücknahme von ${tip.id} vorbereitet. SQL prüfen und committen.`,
                        )
                      }
                    >
                      Zurücknehmen…
                    </Button>
                  </div>
                ))}
                {chosen.safety && (
                  <details className="text-xs">
                    <summary className="cursor-pointer">
                      Betriebsplan · {chosen.safety.phase}
                    </summary>
                    <div className="mt-3 space-y-2">
                      <p>{chosen.safety.notes || "Noch keine Betriebsnotizen"}</p>
                      <p>
                        {chosen.safety.compatibility === "maintenance"
                          ? "Wartungsfenster erforderlich"
                          : "Mit laufender Anwendung"}
                      </p>
                      <p>
                        Vorprüfung:{" "}
                        {chosen.safety.preconditions.map((check) => check.title).join(", ") ||
                          "Keine"}
                      </p>
                      <p>
                        Nachprüfung:{" "}
                        {chosen.safety.postconditions.map((check) => check.title).join(", ") ||
                          "Keine"}
                      </p>
                    </div>
                  </details>
                )}
              </motion.div>
            )}
          </AnimatePresence>
        </>
      )}
    </div>
  );
}

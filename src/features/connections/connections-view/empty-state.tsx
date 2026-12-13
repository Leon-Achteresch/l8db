import { useNavigate } from "@tanstack/react-router";
import { open } from "@tauri-apps/plugin-dialog";
import { BookOpen, FolderOpen, Keyboard, Link2, Plus, Route, Upload } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { useState } from "react";
import { toast } from "sonner";
import { AppLogo } from "@/components/app-logo";
import { Illustration } from "@/components/illustration";
import { pasteText } from "@/lib/clipboard";
import { DUCKDB_FILE_EXTENSIONS } from "@/lib/connection-url/constants";
import { resolveOpenFiles } from "@/lib/db";
import { runOpenFileActions } from "@/lib/file-open";
import { useNewFeatureVisibility } from "@/lib/hooks/use-new-feature-visibility";
import { emitHotkeyAction } from "@/lib/hotkeys";
import { presence } from "@/lib/motion-presets";
import { useHasNewFeatures } from "@/lib/new-features";
import { useNotebookStore } from "@/lib/notebook/store";
import { useTourStore } from "@/lib/tour/store";
import { WelcomeAction } from "./welcome-action";
import { WelcomeShortcuts } from "./welcome-shortcuts";

export function ConnectionsEmptyState({
  openEditor,
  setImportOpen,
  onPasteUrl,
}: {
  openEditor: (id: string | null) => void;
  setImportOpen: (open: boolean) => void;
  onPasteUrl: (url: string) => void;
}) {
  const navigate = useNavigate();
  const [openingFile, setOpeningFile] = useState(false);
  const recent = useNotebookStore((state) => state.recent);
  const { ref } = useNewFeatureVisibility<HTMLElement>("connections.welcome");
  const importIsNew = useHasNewFeatures("connections.import");

  async function openFile() {
    if (openingFile) return;
    setOpeningFile(true);
    try {
      const path = await open({
        multiple: false,
        directory: false,
        filters: [
          {
            name: "Datenbanken und Dateien",
            extensions: [
              "db",
              "sqlite",
              "sqlite3",
              "db3",
              ...DUCKDB_FILE_EXTENSIONS,
              "sql",
              "l8nb",
            ],
          },
        ],
      });
      if (typeof path !== "string") return;
      const target = await runOpenFileActions(await resolveOpenFiles([path]));
      if (target?.to === "/query/$id") await navigate({ to: target.to, params: { id: target.id } });
      else if (target) await navigate({ to: target.to });
    } catch {
      toast.error("Datei konnte nicht geöffnet werden.");
    } finally {
      setOpeningFile(false);
    }
  }

  async function openRecent(path: string) {
    const { openNotebook } = await import("@/lib/notebook/actions");
    if (await openNotebook(path)) await navigate({ to: "/notebook" });
  }

  return (
    <section
      ref={ref}
      aria-label="Willkommen bei l8db"
      className="@container min-h-0 flex-1 overflow-y-auto"
    >
      <div className="mx-auto w-full max-w-5xl px-2 pt-8 pb-12 sm:px-6 sm:pt-14 lg:px-10 lg:pt-20">
        <header className="mb-12 flex items-center gap-4">
          <AppLogo alt="" className="size-14 shadow-sm" />
          <div className="min-w-0 flex-1">
            <h1 className="text-3xl font-semibold tracking-tight">l8db</h1>
            <p className="mt-1 text-sm text-muted-foreground">
              Datenbanken verbinden, abfragen und verwalten.
            </p>
          </div>
          <Illustration name="welcome" className="-my-6 hidden w-40 @min-[44rem]:block" />
        </header>
        <div className="grid gap-12 @min-[44rem]:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)] @min-[44rem]:gap-16">
          <div className="min-w-0 space-y-10">
            <section aria-labelledby="welcome-start">
              <h2 id="welcome-start" className="mb-3 text-sm font-semibold">
                Starten
              </h2>
              <div className="space-y-1">
                <WelcomeAction
                  icon={Plus}
                  label="Neue Verbindung…"
                  description="Mit deiner Datenbank verbinden"
                  primary
                  dataTour="connection-add"
                  onClick={() => openEditor("new")}
                />
                <WelcomeAction
                  icon={Link2}
                  label="Verbindungs-URL einfügen…"
                  onClick={() =>
                    void pasteText()
                      .catch(() => "")
                      .then(onPasteUrl)
                  }
                />
                <WelcomeAction
                  icon={FolderOpen}
                  label={openingFile ? "Datei wird geöffnet…" : "Datei öffnen…"}
                  description="SQLite, DuckDB, CSV, Parquet, SQL"
                  disabled={openingFile}
                  onClick={() => void openFile()}
                />
                <WelcomeAction
                  icon={Upload}
                  label="Profile importieren…"
                  description="Aus DBeaver, DataGrip, Navicat und anderen Tools"
                  isNew={importIsNew}
                  onClick={() => setImportOpen(true)}
                />
              </div>
            </section>
            <AnimatePresence initial={false}>
              {recent.length > 0 && (
                <motion.section
                  key="presence"
                  {...presence("rise")}
                  aria-labelledby="welcome-recent"
                >
                  <h2 id="welcome-recent" className="mb-3 text-sm font-semibold">
                    Zuletzt geöffnet
                  </h2>
                  <div className="space-y-1">
                    {recent.slice(0, 5).map((entry) => (
                      <WelcomeAction
                        key={entry.path}
                        icon={BookOpen}
                        label={entry.name}
                        description="Notebook"
                        onClick={() => void openRecent(entry.path)}
                      />
                    ))}
                  </div>
                </motion.section>
              )}
            </AnimatePresence>
          </div>
          <aside aria-label="Tastenkürzel und Hilfe" className="min-w-0 space-y-10">
            <WelcomeShortcuts />
            <section aria-labelledby="welcome-help">
              <h2 id="welcome-help" className="mb-3 text-sm font-semibold">
                Hilfe
              </h2>
              <div className="space-y-1">
                <WelcomeAction
                  icon={BookOpen}
                  label="Dokumentation"
                  onClick={() => void navigate({ to: "/docs" })}
                />
                <WelcomeAction
                  icon={Route}
                  label="Produkttour starten"
                  onClick={() => useTourStore.getState().startFromBeginning()}
                />
                <WelcomeAction
                  icon={Keyboard}
                  label="Alle Tastenkürzel"
                  onClick={() => emitHotkeyAction("shortcuts.open")}
                />
              </div>
            </section>
          </aside>
        </div>
      </div>
    </section>
  );
}

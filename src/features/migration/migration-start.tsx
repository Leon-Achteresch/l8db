import { open } from "@tauri-apps/plugin-dialog";
import { readTextFile } from "@tauri-apps/plugin-fs";
import { FileDown } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { SegmentedControl } from "@/components/motion/segmented-control";
import { Button } from "@/components/ui/button";
import { ExternalImportPanel } from "@/features/connections/connection-import/external-import-panel";
import { setMigrationDropHandler } from "@/lib/migration/drop-target";
import { MIGRATION_TOOLS, type MigrationTool, migrationTool } from "@/lib/migration/tools";
import { MigrationPage } from "./migration-page";

interface Props {
  tool: MigrationTool;
  onToolChange?: (tool: MigrationTool) => void;
  onText: (text: string) => Promise<void>;
  onExternalClose: () => void;
  onSkip?: () => void;
}

export function MigrationStart({ tool, onToolChange, onText, onExternalClose, onSkip }: Props) {
  const [error, setError] = useState<string | null>(null);
  const { label, steps, extension } = migrationTool(tool);

  const read = async (path: string) => {
    setError(null);
    try {
      await onText(await readTextFile(path));
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
    }
  };
  const latest = useRef(read);
  useEffect(() => {
    latest.current = read;
  });
  useEffect(
    () => (steps ? setMigrationDropHandler((path) => void latest.current(path)) : undefined),
    [steps],
  );

  const pick = async () => {
    const path = await open({
      multiple: false,
      directory: false,
      filters: [{ name: label, extensions: [extension ?? "*"] }],
    });
    if (typeof path === "string") await read(path);
  };

  return (
    <MigrationPage
      title={onToolChange ? "Womit arbeitest du bisher?" : `Umzug von ${label}`}
      footer={
        onSkip && (
          <Button variant="ghost" className="ml-auto" onClick={onSkip}>
            Ohne Import starten
          </Button>
        )
      }
    >
      {onToolChange && (
        <div className="mb-8">
          <SegmentedControl
            label="Bisheriges Werkzeug"
            value={tool}
            options={MIGRATION_TOOLS}
            onChange={(next) => {
              setError(null);
              onToolChange(next);
            }}
          />
        </div>
      )}
      {steps ? (
        <div className="grid items-stretch gap-8 @min-[36rem]:grid-cols-2">
          <ol className="space-y-5 py-2">
            {steps.map(([title, hint], index) => (
              <li key={title} className="flex gap-3">
                <span className="flex size-6 shrink-0 items-center justify-center rounded-full bg-muted text-xs font-medium tabular-nums">
                  {index + 1}
                </span>
                <span>
                  <span className="block text-sm font-medium">{title}</span>
                  <span className="block text-xs text-muted-foreground">{hint}</span>
                </span>
              </li>
            ))}
          </ol>
          <button
            type="button"
            onClick={() => void pick()}
            className="flex min-h-40 cursor-pointer flex-col items-center justify-center gap-3 rounded-2xl bg-muted/40 p-6 text-sm font-medium outline-none transition-colors hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring active:bg-muted/70"
          >
            <FileDown className="size-8 text-primary" strokeWidth={1.5} />
            Datei wählen
          </button>
        </div>
      ) : (
        <ExternalImportPanel
          key={tool}
          source={tool as "dbeaver" | "datagrip" | "navicat"}
          onClose={onExternalClose}
        />
      )}
      {error && (
        <p role="alert" className="mt-4 text-sm text-destructive">
          {error}
        </p>
      )}
    </MigrationPage>
  );
}

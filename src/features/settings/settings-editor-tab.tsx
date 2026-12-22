import { AnimatePresence, motion } from "motion/react";
import { EditorSettingsControls } from "@/features/settings/editor-settings-controls";
import { SettingsSqlPreview } from "@/features/settings/settings-sql-preview";
import { useActiveConnection } from "@/lib/connections";
import { appear } from "@/lib/motion-presets";
import { capabilitiesFor } from "@/lib/providers";
import { useSettingsStore } from "@/lib/settings";
import { sqlDialectForKind, supportsSqlFormatting } from "@/lib/sql-format-options";

export function SettingsEditorTab() {
  const store = useSettingsStore();

  const connection = useActiveConnection();
  const dialect = sqlDialectForKind(connection?.kind);
  const formattingAvailable = connection
    ? supportsSqlFormatting(capabilitiesFor(connection.kind).query_language)
    : true;

  return (
    <div className="@container space-y-6">
      <h2 className="text-base font-semibold tracking-tight">SQL-Editor</h2>

      <AnimatePresence initial={false}>
        {!formattingAvailable && (
          <motion.p
            key="presence"
            {...appear("rise")}
            className="rounded-2xl bg-muted/30 px-4 py-3 text-xs text-muted-foreground"
          >
            Der aktive Provider nutzt keine SQL-Syntax — die Formatierungsregeln greifen erst bei
            einer SQL-Verbindung.
          </motion.p>
        )}
      </AnimatePresence>

      <EditorSettingsControls store={store} />

      <SettingsSqlPreview dialect={dialect} />
    </div>
  );
}

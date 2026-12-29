import { useNavigate } from "@tanstack/react-router";
import { open } from "@tauri-apps/plugin-dialog";
import { useState } from "react";
import { toast } from "sonner";
import { DUCKDB_FILE_EXTENSIONS } from "@/lib/connection-url/constants";
import { resolveOpenFiles } from "@/lib/db";
import { runOpenFileActions } from "@/lib/file-open";

export function useOpenDatabaseFile() {
  const navigate = useNavigate();
  const [opening, setOpening] = useState(false);

  async function openFile(): Promise<boolean> {
    if (opening) return false;
    setOpening(true);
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
      if (typeof path !== "string") return false;
      const target = await runOpenFileActions(await resolveOpenFiles([path]));
      if (target?.to === "/query/$id") await navigate({ to: target.to, params: { id: target.id } });
      else if (target) await navigate({ to: target.to });
      return target !== null;
    } catch {
      toast.error("Datei konnte nicht geöffnet werden.");
      return false;
    } finally {
      setOpening(false);
    }
  }

  return { opening, openFile };
}

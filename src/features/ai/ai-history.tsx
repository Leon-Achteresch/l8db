import { save } from "@tauri-apps/plugin-dialog";
import { writeTextFile } from "@tauri-apps/plugin-fs";
import { CircleCheck, CircleHelp, CircleX, LoaderCircle } from "lucide";
import { Copy, Download, Pencil, Settings2, Trash2 } from "lucide-react";
import { MorphIcon } from "morphicons/react";
import { memo, useMemo } from "react";
import { toast } from "sonner";
import { IconButton } from "@/components/icon-button";
import { SidebarNav } from "@/components/primitives/sidebar-nav";
import { DropdownMenuItem, DropdownMenuSeparator } from "@/components/ui/dropdown-menu";
import { selectAiHistory } from "@/lib/ai/history-entries";
import { aiThreadMarkdown } from "@/lib/ai/result";
import { useAiStore } from "@/lib/ai/store";
import { aiThread } from "@/lib/ai/thread";
import { copyWithToast } from "@/lib/clipboard";
import { AiChatIcon } from "./ai-chat-icon";

const stored = (id: string) => useAiStore.getState().sessions.find((entry) => entry.id === id);

function exportSession(id: string) {
  const entry = stored(id);
  if (!entry) return;
  const name = entry.title.replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-|-$/g, "") || "gespraech";
  void save({ defaultPath: `${name}.md`, filters: [{ name: "Markdown", extensions: ["md"] }] })
    .then(async (path) => {
      if (!path) return;
      await writeTextFile(path, aiThreadMarkdown(entry.title, aiThread(entry)));
      toast.success("Gespräch exportiert");
    })
    .catch((error) => toast.error(`Export fehlgeschlagen: ${String(error)}`));
}

function copySession(id: string) {
  const entry = stored(id);
  if (entry) void copyWithToast(aiThreadMarkdown(entry.title, aiThread(entry)), "Gespräch");
}

function removeSession(id: string) {
  const entry = stored(id);
  if (entry)
    useAiStore.getState().saveSession({
      ...entry,
      deleted: true,
      messages: [],
      usage: undefined,
      usageModel: undefined,
      usageRequestedModel: undefined,
      updatedAt: Date.now(),
    });
}

export const AiHistory = memo(function AiHistory({
  page = false,
  busy,
  liveId,
  waiting,
  settings = false,
  onPick,
  onNew,
  onSettings,
}: {
  page?: boolean;
  busy: boolean;
  liveId?: string;
  waiting: boolean;
  settings?: boolean;
  onPick: (id: string) => void;
  onNew?: () => void;
  onSettings?: () => void;
}) {
  const entries = useAiStore(selectAiHistory);
  const activeId = useAiStore((state) => state.sessionId);
  const items = useMemo(
    () =>
      entries.map((entry) => {
        const [icon, label, tone] =
          entry.id === liveId
            ? waiting
              ? [CircleHelp, "Wartet auf Eingabe", "text-amber-500"]
              : [LoaderCircle, "Arbeitet", "animate-spin text-primary"]
            : entry.failed
              ? [CircleX, "Fehlgeschlagen", "text-destructive"]
              : [CircleCheck, "Fertig", "text-emerald-500"];
        return {
          id: entry.id,
          label: entry.title,
          icon: (
            <span title={label} className="grid shrink-0">
              {entry.icon && icon === CircleCheck ? (
                <AiChatIcon name={entry.icon} className="size-3.5 text-muted-foreground" />
              ) : (
                <MorphIcon icon={icon} className={`size-3.5 ${tone}`} />
              )}
            </span>
          ),
        };
      }),
    [entries, liveId, waiting],
  );
  return (
    <SidebarNav
      label="Gesprächsverlauf"
      items={items}
      activeId={activeId}
      busy={busy}
      empty={
        <p className="px-2 py-1 text-xs text-muted-foreground">Deine Gespräche erscheinen hier.</p>
      }
      onPick={onPick}
      onRename={(id, title) => {
        const entry = stored(id);
        if (entry && !busy)
          useAiStore
            .getState()
            .saveSession({ ...entry, title: title.slice(0, 70), updatedAt: Date.now() });
      }}
      menu={(item, rename) => (
        <>
          <DropdownMenuItem disabled={busy} onSelect={rename}>
            <Pencil />
            Umbenennen
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => exportSession(item.id)}>
            <Download />
            Als Markdown exportieren
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => copySession(item.id)}>
            <Copy />
            Als Markdown kopieren
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem
            variant="destructive"
            disabled={busy}
            aria-label={`${item.label} löschen`}
            onSelect={() => removeSession(item.id)}
          >
            <Trash2 />
            Löschen
          </DropdownMenuItem>
        </>
      )}
      {...(page && {
        title: "Gespräche",
        collapsible: true,
        onNew,
        headerActions: (
          <IconButton
            size="icon"
            variant={settings ? "secondary" : "ghost"}
            aria-label="KI-Einstellungen"
            disabled={busy}
            onClick={onSettings}
          >
            <Settings2 className="size-4" />
          </IconButton>
        ),
      })}
    />
  );
});

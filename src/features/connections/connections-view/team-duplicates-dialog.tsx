import { ArrowRight } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import type { TeamDuplicate } from "@/lib/team/duplicates";
import { replaceWithTeam } from "@/lib/team/replace";
import { teamErrorText } from "@/lib/team/sync";
import { connectionRemovalBlocker } from "./connection-removal";

export const TEAM_DUPLICATES_VISIBLE = 200;

export function TeamDuplicatesDialog({
  pairs,
  open,
  onOpenChange,
}: {
  pairs: TeamDuplicate[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const [busy, setBusy] = useState(false);
  const hidden = pairs.length - TEAM_DUPLICATES_VISIBLE;

  const replace = async () => {
    setBusy(true);
    try {
      const blocker = await connectionRemovalBlocker(pairs.map((pair) => pair.own.id));
      if (blocker) {
        toast.error(blocker);
        return;
      }
      await replaceWithTeam(pairs);
    } catch (error) {
      toast.error(teamErrorText(error));
    } finally {
      setBusy(false);
    }
  };

  return (
    <AlertDialog open={open} onOpenChange={(next) => !busy && onOpenChange(next)}>
      <AlertDialogContent className="sm:max-w-lg">
        <AlertDialogHeader>
          <AlertDialogTitle>Durch Team-Verbindungen ersetzen?</AlertDialogTitle>
          <AlertDialogDescription>
            {pairs.length === 1
              ? "1 eigene Verbindung wird gelöscht."
              : `${pairs.length} eigene Verbindungen werden gelöscht.`}{" "}
            Passwörter, Tabs, Verlauf und Favoriten gehen auf die Team-Verbindung über.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <ul
          aria-label="Eigene und Team-Verbindungen"
          className="max-h-72 space-y-0.5 overflow-y-auto rounded-lg bg-muted/40 p-1.5 text-xs"
        >
          {pairs.slice(0, TEAM_DUPLICATES_VISIBLE).map(({ own, team }) => (
            <li
              key={own.id}
              className="grid grid-cols-[1fr_auto_1fr] items-center gap-2 rounded px-2 py-1"
            >
              <span className="truncate" title={own.name}>
                {own.name}
              </span>
              <ArrowRight className="size-3 text-muted-foreground" aria-label="wird zu" />
              <span className="truncate font-medium" title={team.name}>
                {team.name}
              </span>
            </li>
          ))}
          {hidden > 0 && <li className="px-2 py-1 text-muted-foreground">+{hidden} weitere</li>}
        </ul>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={busy}>Abbrechen</AlertDialogCancel>
          <AlertDialogAction
            disabled={busy}
            className="bg-destructive text-white hover:bg-destructive/90"
            onClick={(event) => {
              event.preventDefault();
              void replace();
            }}
          >
            {busy ? "Ersetze…" : "Ersetzen"}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

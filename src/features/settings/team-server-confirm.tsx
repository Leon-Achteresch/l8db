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
import type { TeamServerFound } from "@/lib/db/team-server";
import { teamServerHost } from "@/lib/team/server";

interface TeamServerConfirmProps {
  server: TeamServerFound | null;
  onCancel: () => void;
  onConfirm: (url: string) => void;
}

export function TeamServerConfirm({ server, onCancel, onConfirm }: TeamServerConfirmProps) {
  return (
    <AlertDialog open={server !== null} onOpenChange={(open) => !open && onCancel()}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>
            Mit {server ? teamServerHost(server.url) : ""} verbinden?
          </AlertDialogTitle>
          <AlertDialogDescription>
            Im Netzwerk gefunden, Name „{server?.organization}“ stammt vom Server selbst. Nur
            fortfahren, wenn die IT genau diese Adresse nennt.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <p className="break-all rounded-md bg-muted/40 px-3 py-2 font-mono text-sm">
          {server?.url.replace(/\/$/, "")}
        </p>
        <AlertDialogFooter>
          <AlertDialogCancel>Abbrechen</AlertDialogCancel>
          <AlertDialogAction onClick={() => server && onConfirm(server.url)}>
            Anmelden
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

import { DatabaseIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { saveConnectionLink } from "@/lib/connection-link-open";
import { useConnectionLinkRequest } from "@/lib/connection-link-request";

function host(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

export function ConnectionLinkDialog() {
  const link = useConnectionLinkRequest((state) => state.pending);
  if (!link) return null;
  const { cluster, server, issuer, namespace, service } = link.kubernetes;
  const close = () => useConnectionLinkRequest.setState({ pending: null });
  const rows = [
    ["Datenbank", `${link.user}@${link.database}`],
    ["Dienst", `${namespace}/${service}`],
    ["Cluster", cluster],
    ["Server", host(server)],
  ];
  return (
    <Dialog open onOpenChange={(open) => !open && close()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="flex min-w-0 items-center gap-2">
            <DatabaseIcon className="size-4 shrink-0 text-muted-foreground" />
            <span className="truncate">{link.name}</span>
          </DialogTitle>
          <DialogDescription>
            Ein Link möchte diese Verbindung anlegen. Deine Anmeldung bei {host(issuer)} geht dabei
            an den Server {host(server)}.
          </DialogDescription>
        </DialogHeader>
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 rounded-md bg-muted/40 p-3 text-xs">
          {rows.map(([label, value]) => (
            <div key={label} className="contents">
              <dt className="text-muted-foreground">{label}</dt>
              <dd className="break-all font-mono">{value}</dd>
            </div>
          ))}
        </dl>
        <DialogFooter>
          <Button variant="ghost" onClick={close}>
            Abbrechen
          </Button>
          <Button
            onClick={() => {
              close();
              void saveConnectionLink(link);
            }}
          >
            Speichern und verbinden
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

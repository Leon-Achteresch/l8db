import { openUrl } from "@tauri-apps/plugin-opener";
import { ExternalLink } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { ThesvgIcon } from "@/components/provider-logo/thesvg-icon";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { mcpClientSvg } from "@/features/mcp/mcp-client-icons";
import { McpConnectionsSection } from "@/features/mcp/mcp-connections-section";
import { McpGuideApprove } from "@/features/mcp/mcp-guide-approve";
import { McpGuideStart } from "@/features/mcp/mcp-guide-start";
import { McpGuideSteps } from "@/features/mcp/mcp-guide-steps";
import type { McpClient, McpConfig, McpConnection } from "@/lib/mcp";
import { GUIDE_POLL_MS, GUIDED_CLIENT_URL, guideStep } from "@/lib/mcp-guide";

interface McpGuideDialogProps {
  client: McpClient;
  config: McpConfig;
  onClose: () => void;
  onConnect: () => Promise<boolean>;
  onRefresh: () => void;
  onUpdateConnection: (id: string, patch: Partial<McpConnection>) => void;
}

const HEADLINES = [
  "Welche Datenbanken darf DeutschlandGPT lesen?",
  "Einmal in DeutschlandGPT erlauben",
  "Verbunden. So stellst du Fragen",
];

export function McpGuideDialog({
  client,
  config,
  onClose,
  onConnect,
  onRefresh,
  onUpdateConnection,
}: McpGuideDialogProps) {
  const reached = guideStep(config, client);
  const [step, setStep] = useState(reached);
  const [connecting, setConnecting] = useState(false);
  const exposed = config.connections.filter((connection) => connection.exposed).length;
  const connected = client.lastSeen !== null;
  const waiting = step === 1 && !connected;

  useEffect(() => {
    if (connected) setStep((current) => (current === 1 ? 2 : current));
  }, [connected]);

  useEffect(() => {
    if (!waiting) return;
    const check = () => {
      if (!document.hidden) onRefresh();
    };
    const poll = setInterval(check, GUIDE_POLL_MS);
    window.addEventListener("focus", check);
    return () => {
      clearInterval(poll);
      window.removeEventListener("focus", check);
    };
  }, [waiting, onRefresh]);

  const connect = async () => {
    setConnecting(true);
    const done = await onConnect();
    setConnecting(false);
    if (done) setStep(connected ? 2 : 1);
  };

  const open = () => {
    void openUrl(GUIDED_CLIENT_URL).catch((error) => toast.error(String(error)));
  };

  const logo = mcpClientSvg(client.id);

  return (
    <Dialog open onOpenChange={(next) => !next && onClose()}>
      <DialogContent className="flex max-h-[calc(100vh-3rem)] flex-col gap-5 sm:max-w-3xl">
        <DialogHeader className="gap-4">
          <div className="flex items-center gap-3 pr-10">
            {logo ? <ThesvgIcon svg={logo} className="size-6" /> : null}
            <McpGuideSteps step={step} reached={reached} onSelect={setStep} />
          </div>
          <DialogTitle className="text-xl font-semibold tracking-tight">
            {HEADLINES[step]}
          </DialogTitle>
          <DialogDescription className="sr-only">
            {client.name} in drei Schritten mit l8db verbinden
          </DialogDescription>
        </DialogHeader>

        <div className="-mx-1 min-h-0 flex-1 overflow-y-auto px-1 pb-1">
          {step === 0 ? (
            <McpConnectionsSection
              connections={config.connections}
              onUpdateConnection={onUpdateConnection}
            />
          ) : step === 1 ? (
            <McpGuideApprove />
          ) : (
            <McpGuideStart />
          )}
        </div>

        <DialogFooter className="items-center sm:justify-between">
          {step === 0 ? (
            <>
              <span className="text-xs text-muted-foreground tabular-nums">
                {exposed === 1 ? "1 Datenbank" : `${exposed} Datenbanken`} ausgewählt
              </span>
              <Button disabled={exposed === 0 || connecting} onClick={() => void connect()}>
                Weiter
              </Button>
            </>
          ) : step === 1 ? (
            <>
              <span role="status" className="flex items-center gap-2 text-xs text-muted-foreground">
                <span className="size-2 animate-pulse rounded-full bg-amber-500" />
                {client.installed
                  ? "Warte auf DeutschlandGPT, geht dann automatisch weiter"
                  : "Zuerst DeutschlandGPT Desktop installieren"}
              </span>
              <Button disabled={!client.installed} onClick={open}>
                <ExternalLink />
                DeutschlandGPT öffnen
              </Button>
            </>
          ) : (
            <>
              <Button variant="ghost" onClick={onClose}>
                Fertig
              </Button>
              <Button onClick={open}>
                <ExternalLink />
                DeutschlandGPT öffnen
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

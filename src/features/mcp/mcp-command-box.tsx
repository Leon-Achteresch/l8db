import { Check, Copy } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { showCopiedMessage } from "@/lib/workspace-status";

interface McpCommandBoxProps {
  command: string;
}

export function McpCommandBox({ command }: McpCommandBoxProps) {
  const [copied, setCopied] = useState(false);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(command);
      setCopied(true);
      showCopiedMessage("Befehl in Zwischenablage kopiert.");
      setTimeout(() => setCopied(false), 2000);
    } catch {
      toast.error("Kopieren fehlgeschlagen.");
    }
  };

  return (
    <div
      data-tour="mcp-command"
      className="flex items-center gap-3 rounded-xl bg-muted/40 py-1.5 pr-1.5 pl-3.5"
    >
      <span className="shrink-0 text-xs font-medium text-muted-foreground">Manuell</span>
      <code className="min-w-0 flex-1 truncate font-mono text-[11px]" title={command}>
        {command}
      </code>
      <Button
        variant="ghost"
        size="icon-sm"
        onClick={copy}
        aria-label="Befehl kopieren"
        title="Befehl kopieren"
      >
        {copied ? <Check className="size-3.5 text-emerald-500" /> : <Copy className="size-3.5" />}
      </Button>
    </div>
  );
}

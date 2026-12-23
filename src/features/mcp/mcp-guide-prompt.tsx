import { Check, Copy } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";

interface McpGuidePromptProps {
  text: string;
}

export function McpGuidePrompt({ text }: McpGuidePromptProps) {
  const [copied, setCopied] = useState(false);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      toast.error("Kopieren fehlgeschlagen.");
    }
  };

  return (
    <button
      type="button"
      onClick={copy}
      title="Frage kopieren"
      className="flex w-full cursor-pointer items-center gap-3 rounded-xl bg-muted/40 px-3.5 py-2.5 text-left text-[13px] outline-none transition-colors hover:bg-muted/70 focus-visible:ring-2 focus-visible:ring-ring active:bg-muted"
    >
      <span className="min-w-0 flex-1">{text}</span>
      {copied ? (
        <Check className="size-4 shrink-0 text-emerald-500" />
      ) : (
        <Copy className="size-4 shrink-0 text-muted-foreground" />
      )}
    </button>
  );
}

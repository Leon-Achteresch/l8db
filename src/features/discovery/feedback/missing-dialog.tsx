import { LoaderCircle, Send } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import { MAX_FEEDBACK_TEXT } from "@/lib/discovery/feedback/store";
import { sendFeedback } from "@/lib/feedback";
import { resultToast } from "@/lib/result-toast";
import type { SearchSource } from "@/lib/telemetry";

interface Props {
  query: string;
  source: SearchSource;
  onClose: () => void;
}

export function MissingDialog({ query, source, onClose }: Props) {
  const [text, setText] = useState(query);
  const [sending, setSending] = useState(false);

  const send = async () => {
    const message = text.trim();
    if (!message || sending) return;
    setSending(true);
    try {
      await sendFeedback(`Nicht gefunden: ${message}`, { source: `search-${source}` });
      resultToast("Danke, ist angekommen");
      onClose();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error));
      setSending(false);
    }
  };

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="gap-4 sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Was hast du gesucht?</DialogTitle>
          <DialogDescription>
            Geht nur an die Entwickler (Sentry, EU), mit Bereich, App-Version und Betriebssystem.
          </DialogDescription>
        </DialogHeader>
        <Textarea
          autoFocus
          rows={3}
          maxLength={MAX_FEEDBACK_TEXT}
          aria-label="Was hast du gesucht?"
          value={text}
          disabled={sending}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
            event.preventDefault();
            void send();
          }}
        />
        <DialogFooter>
          <Button size="sm" disabled={!text.trim() || sending} onClick={() => void send()}>
            {sending ? (
              <LoaderCircle className="size-3.5 animate-spin" />
            ) : (
              <Send className="size-3.5" />
            )}
            Senden
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

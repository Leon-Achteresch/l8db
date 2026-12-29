import { Sparkles } from "lucide-react";

export function OnboardingPreviewChat() {
  return (
    <div className="flex w-56 shrink-0 flex-col gap-3 overflow-hidden bg-sidebar p-3 text-[11px] leading-relaxed">
      <div className="flex items-center gap-1.5 font-medium">
        <Sparkles className="size-3.5 text-primary" />
        KI-Assistent
      </div>
      <p className="ml-6 rounded-xl bg-primary/12 px-3 py-2">Wer hat noch offene Bestellungen?</p>
      <p>Drei Kunden, zusammen 1.511,20 €:</p>
      <pre className="overflow-hidden rounded-lg bg-muted/70 p-2 font-mono text-[10px] leading-4">
        {"SELECT customer, total\nFROM orders\nWHERE status = 'pending'\nORDER BY total DESC;"}
      </pre>
      <dl className="grid grid-cols-[1fr_auto] gap-x-3 gap-y-1 tabular-nums">
        <dt>Clara Weber</dt>
        <dd>1.204,00</dd>
        <dt>Luca Wagner</dt>
        <dd>289,00</dd>
        <dt>Hannes Müller</dt>
        <dd>18,20</dd>
      </dl>
      <div className="mt-auto rounded-full bg-muted/60 px-3 py-1.5 text-muted-foreground">
        Frag deine Datenbank …
      </div>
    </div>
  );
}

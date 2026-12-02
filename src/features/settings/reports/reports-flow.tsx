import { buildProblemPayload } from "@/lib/problem-reports/context";

const EXAMPLE = buildProblemPayload({
  signal: {
    kind: "dead-click",
    count: 3,
    spanMs: 4200,
    reacted: false,
    target: "button icon=download in toolbar",
  },
  route: "/_app/query",
  steps: [
    { at: 0, text: "Ansicht /_app/query" },
    { at: 9000, text: "Klick button icon=play in toolbar" },
    { at: 15800, text: "Klick button icon=download in toolbar" },
  ],
  errors: ["window.error: Cannot read properties of undefined (reading '…')"],
  system: "l8db 0.21.0 · macOS · Fenster 1440x900",
  now: 20000,
});

interface Props {
  target: string;
}

export function ReportsFlow({ target }: Props) {
  const steps = [
    {
      title: "Erkennen",
      text: "Nur auf diesem Rechner, ohne KI: nicht abgefangene Programmfehler, Klicks ohne Reaktion, hektisches Mehrfachklicken.",
    },
    {
      title: "Zusammenfassen",
      text: "Art des Bedienelements, Ansicht, die letzten 8 Schritte, Programmfehler ohne Werte und Hosts, Version und Betriebssystem. Datenbankfehler werden ausgelassen.",
    },
    {
      title: "KI prüft",
      text: `${target} entscheidet, ob es ein Fehler in l8db ist, und schreibt den Bericht. Höchstens ein Lauf alle 10 Minuten, je etwa 1 000 bis 2 000 Tokens auf deine Kosten.`,
    },
    {
      title: "Veröffentlichen",
      text: "Öffentliches Issue auf github.com/Leon-Achteresch/l8db mit dem Label ai-auto, höchstens 3 pro Stunde. Objektnamen, Werte und Hosts werden vorher entfernt.",
    },
  ];

  return (
    <div className="space-y-3" data-feature="settings.reports.flow">
      <ol className="grid gap-2 @min-[38rem]:grid-cols-2">
        {steps.map((step, index) => (
          <li key={step.title} className="rounded-xl bg-muted/40 p-3">
            <div className="flex items-baseline gap-2 text-sm font-medium">
              <span className="font-mono text-xs text-muted-foreground">{index + 1}</span>
              {step.title}
            </div>
            <p className="mt-1 text-xs leading-relaxed text-muted-foreground">{step.text}</p>
          </li>
        ))}
      </ol>
      <p className="text-xs leading-relaxed text-muted-foreground">
        <span className="font-medium text-foreground">Nie gesendet:</span> Tabelleninhalte, SQL,
        Verbindungsdaten, Passwörter, Screenshots, Tastatureingaben.
      </p>
      <details className="group rounded-xl bg-muted/40 px-3 py-2 text-xs">
        <summary className="cursor-pointer select-none font-medium transition-colors hover:text-foreground">
          Beispiel: das erhält die KI
        </summary>
        <pre className="mt-2 overflow-x-auto whitespace-pre-wrap font-mono text-[11px] leading-relaxed text-muted-foreground">
          {EXAMPLE}
        </pre>
      </details>
    </div>
  );
}

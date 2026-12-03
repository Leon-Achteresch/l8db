import { openUrl } from "@tauri-apps/plugin-opener";
import { ExternalLink } from "lucide-react";
import { AI_PROVIDERS } from "@/lib/ai/store";
import type { ProblemReportEntry } from "@/lib/problem-reports/settings";
import { cn } from "@/lib/utils";

const KIND = {
  error: "Programmfehler",
  "dead-click": "Klicks ohne Reaktion",
  "rage-click": "Mehrfachklicken",
};
const OUTCOME = {
  reported: { label: "Gemeldet", tone: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-400" },
  dismissed: { label: "Kein Bericht", tone: "bg-muted text-muted-foreground" },
  failed: { label: "Fehlgeschlagen", tone: "bg-amber-500/15 text-amber-700 dark:text-amber-400" },
};
const ISSUE_URL = /https:\/\/github\.com\/\S+/;
const TIME = new Intl.DateTimeFormat("de-DE", { dateStyle: "short", timeStyle: "short" });

export function ReportsHistoryEntry({ entry }: { entry: ProblemReportEntry }) {
  const outcome = OUTCOME[entry.outcome];
  const url = entry.outcome === "reported" ? entry.detail.match(ISSUE_URL)?.[0] : undefined;
  const provider =
    AI_PROVIDERS.find((known) => known.id === entry.provider)?.name ?? entry.provider;
  const tokens = entry.input + entry.output;

  return (
    <li className="rounded-xl bg-muted/40 px-3 py-2 text-xs">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span className={cn("rounded-full px-2 py-0.5 text-[11px] font-medium", outcome.tone)}>
          {outcome.label}
        </span>
        <span className="font-medium">{KIND[entry.kind]}</span>
        <span className="text-muted-foreground">{TIME.format(entry.at)}</span>
        <span className="ml-auto font-mono text-[11px] text-muted-foreground">
          {provider}
          {entry.model ? ` · ${entry.model}` : ""}
          {tokens ? ` · ${tokens.toLocaleString("de-DE")} Tokens` : ""}
        </span>
      </div>
      {url ? (
        <button
          type="button"
          onClick={() => void openUrl(url).catch(() => undefined)}
          className="mt-1 inline-flex cursor-pointer items-center gap-1 text-primary underline-offset-2 hover:underline"
        >
          <ExternalLink className="size-3" />
          {url.replace("https://", "")}
        </button>
      ) : entry.detail ? (
        <p className="mt-1 text-muted-foreground">{entry.detail}</p>
      ) : null}
      <details className="mt-1">
        <summary className="cursor-pointer select-none text-muted-foreground transition-colors hover:text-foreground">
          An die KI gesendet
        </summary>
        <pre className="mt-1 overflow-x-auto whitespace-pre-wrap font-mono text-[11px] leading-relaxed text-muted-foreground">
          {entry.payload}
        </pre>
      </details>
    </li>
  );
}

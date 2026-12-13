import { AnimatePresence, motion } from "motion/react";
import { useEffect } from "react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import type { ContextLayout } from "@/lib/ai/context-map";
import {
  AI_CURRENCIES,
  aiCurrencyRate,
  formatAiCost,
  refreshAiRates,
  useAiCurrency,
} from "@/lib/ai/currency";
import { activeAiLimits, useAiLimits } from "@/lib/ai/limits";
import { type AiSpend, settleAiSpend } from "@/lib/ai/spend";
import type { AiSession } from "@/lib/ai/store";
import { type AiUsageData, summarizeAiUsage } from "@/lib/ai/usage";
import type { AiMessage, AiProfile } from "@/lib/db/ai";
import { useNewFeatureVisibility } from "@/lib/hooks/use-new-feature-visibility";
import { appear, presence } from "@/lib/motion-presets";
import { cn } from "@/lib/utils";
import { AiContextMap } from "./ai-context-map";
import { AiLimits } from "./ai-limits";

interface Props {
  data: AiUsageData;
  profile: AiProfile;
  metadata: AiUsageData;
  messages: AiMessage[];
  prompt: string;
  summary?: AiSession["summary"];
  spend?: AiSpend;
  spendSeen?: AiSpend;
  running?: boolean;
  onSettings: () => void;
}
export function AiUsage({
  data,
  profile,
  metadata,
  messages,
  prompt,
  summary,
  spend,
  spendSeen,
  running,
  onSettings,
}: Props) {
  const feature = useNewFeatureVisibility<HTMLElement>("ai.usage");
  const map = useNewFeatureVisibility<HTMLDivElement>("ai.usage.context-map");
  const money = useNewFeatureVisibility<HTMLDivElement>("ai.usage.currency");
  const currency = useAiCurrency();
  useEffect(() => {
    if (currency.code !== "USD") void refreshAiRates();
  }, [currency.code]);
  const usage = summarizeAiUsage(data, profile, metadata, messages, prompt);
  const count = (value: number) => value.toLocaleString("de-DE");
  const price = (value: number) => formatAiCost(value, currency, usage.currency);
  const rate = usage.currency === "USD" ? aiCurrencyRate(currency) : null;
  const limit = Math.max(
    0,
    ...activeAiLimits(useAiLimits((state) => state.limits[profile.id])).map((entry) =>
      entry.rejected ? 100 : entry.used,
    ),
  );
  const total = running ? (settleAiSpend(usage, { spend, spendSeen })?.spend ?? spend) : spend;
  const percent = Math.min(100, (usage.context / usage.contextLimit) * 100);
  if (percent < 1 && !usage.total) return null;
  return (
    <section
      ref={feature.ref}
      aria-label="Kontext, Tokens und Kosten"
      className="flex shrink-0 text-[11px] text-muted-foreground"
    >
      <Popover>
        <PopoverTrigger asChild>
          <button
            type="button"
            aria-label="Nutzungsdetails anzeigen"
            title={
              usage.cost === null
                ? "Kontext · Kosten unbekannt"
                : `Kontext · ${usage.costReported ? "" : "≈ "}${price(usage.cost)}`
            }
            className="flex min-h-7 items-center gap-1 rounded-md px-1.5 tabular-nums hover:bg-foreground/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <svg viewBox="0 0 16 16" className="size-3.5 -rotate-90" aria-hidden="true">
              <circle cx="8" cy="8" r="6" fill="none" strokeWidth="2.5" className="stroke-muted" />
              <circle
                cx="8"
                cy="8"
                r="6"
                fill="none"
                strokeWidth="2.5"
                pathLength="100"
                strokeDasharray={`${percent} 100`}
                strokeLinecap={percent > 0 ? "round" : "butt"}
                className={
                  percent >= 90
                    ? "stroke-destructive"
                    : percent >= 70
                      ? "stroke-amber-500"
                      : "stroke-foreground/70"
                }
              />
            </svg>
            {usage.contextEstimated ? "≈" : ""}
            {Math.round(percent)}%
            {limit >= 80 && (
              <span
                role="img"
                aria-label={`Abo-Limit bei ${Math.round(limit)} %`}
                className={cn(
                  "size-1.5 rounded-full",
                  limit >= 95 ? "bg-destructive" : "bg-amber-500",
                )}
              />
            )}
          </button>
        </PopoverTrigger>
        <PopoverContent
          side="top"
          align="end"
          className="max-h-[min(70vh,calc(var(--radix-popover-content-available-height,100vh)-16px))] w-96 max-w-[calc(100vw-16px)] overflow-y-auto overscroll-contain rounded-xl text-xs"
          aria-label="Nutzungsdetails"
        >
          <div className="flex items-center justify-between font-medium">
            <span>Kontext &amp; Kosten</span>
            <span>{usage.scope}</span>
          </div>
          <div ref={map.ref}>
            <AiContextMap
              layout={(data.layout ?? {}) as ContextLayout}
              messages={messages}
              summary={summary}
              prompt={prompt}
              measured={usage.contextEstimated ? null : usage.context}
              limit={usage.contextLimit}
            />
          </div>
          <div className="grid grid-cols-2 gap-y-2 tabular-nums">
            <span className="text-muted-foreground">Kontext</span>
            <span className="text-right">
              {usage.contextEstimated ? "≈ " : ""}
              {count(usage.context)}
              {` / ${count(usage.contextLimit)}`}
            </span>
            <span className="text-muted-foreground">Eingabe / Ausgabe</span>
            <span className="text-right">
              {count(usage.input)} / {count(usage.output)}
            </span>
            {usage.cached > 0 && (
              <>
                <span className="text-muted-foreground">Cache</span>
                <span className="text-right">
                  {count(usage.cached)}
                  {usage.input > 0
                    ? ` · ${Math.round(Math.min(1, usage.cached / usage.input) * 100)} %`
                    : ""}
                  {usage.cacheSavings !== null ? ` · ≈ ${price(usage.cacheSavings)} gespart` : ""}
                </span>
              </>
            )}
            <span className="text-muted-foreground">Kosten</span>
            <span className="text-right">
              {usage.cost === null
                ? "Tarif nicht bekannt"
                : `${usage.costReported ? "" : "≈ "}${price(usage.cost)}${usage.costUpper !== null ? `–${price(usage.costUpper)}` : ""}`}
            </span>
            {total && total.requests > 1 && (
              <>
                <span className="text-muted-foreground">Gespräch · {total.requests} Anfragen</span>
                <span className="text-right">
                  {count(total.input + total.output)}
                  {total.unpriced < total.requests ? ` · ≈ ${price(total.cost)}` : ""}
                </span>
              </>
            )}
          </div>
          <AiLimits profileId={profile.id} />
          <details>
            <summary className="min-h-7 cursor-pointer py-1 text-muted-foreground">
              Berechnung &amp; weitere Details
            </summary>
            <div className="mt-2 space-y-2 text-[11px] leading-relaxed text-muted-foreground">
              <p>
                {count(usage.total)} Tokens{usage.model ? ` · ${usage.model}` : ""}
              </p>
              <AnimatePresence initial={false}>
                {usage.written > 0 && (
                  <motion.p key="presence" {...appear("rise")}>
                    Cache geschrieben: {count(usage.written)}
                  </motion.p>
                )}
              </AnimatePresence>
              <AnimatePresence initial={false}>
                {usage.reasoning > 0 && (
                  <motion.p key="presence" {...appear("rise")}>
                    Reasoning: {count(usage.reasoning)} · in Ausgabe enthalten
                  </motion.p>
                )}
              </AnimatePresence>
              <AnimatePresence initial={false}>
                {usage.contextEstimated && (
                  <motion.p key="presence" {...appear("rise")}>
                    Kontext aus sichtbarer Textlänge geschätzt (4 Zeichen/Token). Zusätzlicher Tool-
                    und Skill-Kontext ist nicht enthalten.
                  </motion.p>
                )}
              </AnimatePresence>
              <p>
                {usage.costReported
                  ? "Native Kostenmeldung; Abonnements und Rechnungen können abweichen."
                  : `${usage.custom ? "Eigener Tarif" : "API-Standardtarif, Stand 02.10.2026"}. Ohne weitere Tool-, Speicher- und Abonnementgebühren.`}
              </p>
              <AnimatePresence initial={false}>
                {rate !== null && currency.code !== "USD" && (
                  <motion.p key="presence" {...presence("rise")}>
                    1 USD = {rate.toLocaleString("de-DE", { maximumFractionDigits: 4 })}{" "}
                    {currency.code}
                    {currency.manual !== null
                      ? " · eigener Kurs"
                      : currency.date
                        ? ` · EZB-Referenzkurs ${new Date(`${currency.date}T12:00:00`).toLocaleDateString("de-DE")}`
                        : ""}
                  </motion.p>
                )}
              </AnimatePresence>
              {usage.source && !usage.custom && (
                <a
                  href={usage.source}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-block py-1 underline underline-offset-2"
                >
                  Preisquelle
                </a>
              )}
            </div>
          </details>
          <div ref={money.ref} className="flex items-center gap-2">
            <button
              type="button"
              onClick={onSettings}
              className="min-h-8 flex-1 rounded-md bg-muted/40 px-2 text-left hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              Verbrauch &amp; Tarif
            </button>
            <Select value={currency.code} onValueChange={currency.setCode}>
              <SelectTrigger size="sm" aria-label="Währung" className="h-8 text-xs tabular-nums">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {AI_CURRENCIES.map((code) => (
                  <SelectItem key={code} value={code} className="text-xs">
                    {code}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </PopoverContent>
      </Popover>
    </section>
  );
}

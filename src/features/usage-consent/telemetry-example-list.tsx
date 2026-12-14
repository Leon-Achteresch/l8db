import { ChevronDown } from "lucide-react";
import { motion } from "motion/react";
import { useState } from "react";
import { Collapse } from "@/components/motion/collapse";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { appear } from "@/lib/motion-presets";
import type { TelemetrySample } from "@/lib/telemetry-example";
import { cn } from "@/lib/utils";

const UNITS: Record<TelemetrySample["unit"], string> = {
  millisecond: "ms",
  megabyte: "MB",
  percent: "%",
  none: "",
};

const PREVIEW_ROWS = 4;

const numbers = new Intl.NumberFormat("de-DE", { maximumFractionDigits: 1 });

function previewOf(samples: TelemetrySample[]): TelemetrySample[] {
  const groups = new Set<string>();
  const firstPerGroup = samples.filter((sample) => {
    const group = sample.name.split(".")[0];
    if (groups.has(group)) return false;
    groups.add(group);
    return true;
  });
  return [...new Set([...firstPerGroup, ...samples])].slice(0, PREVIEW_ROWS);
}

interface Props {
  samples: TelemetrySample[] | null;
  defaultExpanded?: boolean;
}

export function TelemetryExampleList({ samples, defaultExpanded = false }: Props) {
  const [expanded, setExpanded] = useState(defaultExpanded);
  if (samples === null) return <Skeleton aria-busy="true" className="h-56 bg-muted/40" />;
  if (samples.length === 0) return null;
  const row = (sample: TelemetrySample, index: number) => (
    <div key={`${sample.name}-${index}`} data-telemetry-sample={sample.name} className="px-3 py-2">
      <div className="flex items-center gap-2">
        <span
          className={cn(
            "size-1.5 shrink-0 rounded-full",
            sample.live ? "bg-emerald-500" : "bg-muted-foreground/30",
          )}
        />
        <span className="min-w-0 flex-1 truncate text-foreground">{sample.name}</span>
        <span className="shrink-0 tabular-nums text-foreground">
          {numbers.format(sample.value)}
          {UNITS[sample.unit] && (
            <span className="text-muted-foreground"> {UNITS[sample.unit]}</span>
          )}
        </span>
      </div>
      <div className="mt-0.5 flex flex-wrap gap-x-3 pl-3.5 text-muted-foreground">
        {Object.entries(sample.attributes).map(([key, value]) => (
          <span key={key}>
            {key}=<span className="text-foreground/70">{value}</span>
          </span>
        ))}
      </div>
    </div>
  );
  const preview = previewOf(samples);
  const rest = samples.filter((sample) => !preview.includes(sample));
  return (
    <motion.div className="space-y-2" {...appear("fade")}>
      <div className="max-h-[min(22rem,45vh)] overflow-y-auto rounded-xl bg-muted/40 p-1 font-mono text-[11.5px] leading-5">
        {preview.map(row)}
        {rest.length > 0 && (
          <Collapse open={expanded}>
            {rest.map((sample, index) => row(sample, index + PREVIEW_ROWS))}
          </Collapse>
        )}
      </div>
      <div className="flex min-h-6 flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
        {samples.some((sample) => sample.live) && (
          <span className="flex items-center gap-1.5">
            <span className="size-1.5 rounded-full bg-emerald-500" />
            gerade gemessen
          </span>
        )}
        {samples.some((sample) => !sample.live) && (
          <span className="flex items-center gap-1.5">
            <span className="size-1.5 rounded-full bg-muted-foreground/30" />
            Beispielwert
          </span>
        )}
        {rest.length > 0 && (
          <Button
            variant="ghost"
            size="xs"
            className="ml-auto text-muted-foreground"
            aria-expanded={expanded}
            onClick={() => setExpanded(!expanded)}
          >
            {expanded ? "Weniger" : `Alle ${samples.length} Messwerte`}
            <ChevronDown
              className={cn("transition-transform duration-200", expanded && "rotate-180")}
            />
          </Button>
        )}
      </div>
    </motion.div>
  );
}

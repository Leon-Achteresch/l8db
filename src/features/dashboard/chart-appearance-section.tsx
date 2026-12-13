import { PlusIcon, XIcon } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { useId } from "react";
import { IconButton } from "@/components/icon-button";
import { NewBadge } from "@/components/new-badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import {
  CHARTS,
  type DatasetShape,
  type Widget,
  type WidgetOptions,
  widgetOptions,
} from "@/lib/dashboards";
import { useNewFeatureVisibility } from "@/lib/hooks/use-new-feature-visibility";
import { appear, presence } from "@/lib/motion-presets";
import { ThemeColorField } from "./theme-color-field";

const SWATCHES = ["#16a34a", "#f59e0b", "#e11d48", "#2563eb", "#7c3aed", "#0f766e"];

function numberOrNull(text: string): number | null {
  if (text.trim() === "") return null;
  const value = Number(text);
  return Number.isFinite(value) ? value : null;
}

function ColorSwatch({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
}) {
  return (
    <input
      type="color"
      aria-label={label}
      value={/^#[0-9a-f]{6}$/i.test(value) ? value : "#888888"}
      onChange={(e) => onChange(e.target.value)}
      className="size-7 shrink-0 cursor-pointer rounded-md border bg-transparent p-0.5"
    />
  );
}

export function ChartAppearanceSection({
  widget,
  shape,
  onChange,
}: {
  widget: Widget;
  shape: DatasetShape;
  onChange: (patch: Partial<Widget>) => void;
}) {
  const listId = useId();
  const feature = useNewFeatureVisibility<HTMLHeadingElement>("dashboard.studio.appearance");
  const options = widgetOptions(widget);
  const setOption = <K extends keyof WidgetOptions>(key: K, value: WidgetOptions[K]) =>
    onChange({ options: { ...widget.options, [key]: value } });
  const axis = CHARTS[widget.chart].options.includes("yMin");
  const template = CHARTS[widget.chart].options.includes("template");
  const thresholds = options.thresholds;
  const colors = Object.entries(options.colors ?? {});
  const setColors = (entries: [string, string][]) =>
    setOption("colors", entries.length ? Object.fromEntries(entries) : null);
  const names = shape.metrics.map((metric) => metric.label);

  return (
    <section className="space-y-4 rounded-xl bg-muted/40 p-4">
      <h3 ref={feature.ref} className="flex items-center gap-1.5 text-xs font-semibold">
        Aussehen
        {feature.isNew && <NewBadge />}
      </h3>
      <AnimatePresence initial={false}>
        {template && (
          <motion.label key="presence" {...appear("rise")} className="block space-y-1.5 text-xs">
            <span>{widget.chart === "card" ? "Text (Markdown)" : "Zeile unter der Zahl"}</span>
            <Textarea
              aria-label="Text mit Werten"
              value={options.template}
              rows={widget.chart === "card" ? 6 : 2}
              onChange={(e) => setOption("template", e.target.value)}
              placeholder={
                widget.chart === "card"
                  ? "## {{quelle}}\n| Klicks | {{klicks}} |"
                  : "{{quellen}} Quellen"
              }
              className="font-mono text-xs"
            />
          </motion.label>
        )}
      </AnimatePresence>
      <div className="grid gap-x-6 gap-y-2.5 sm:grid-cols-2">
        <div className="flex items-center justify-between gap-2 text-xs">
          <span>Präfix</span>
          <Input
            aria-label="Präfix"
            value={options.prefix}
            maxLength={8}
            onChange={(e) => setOption("prefix", e.target.value)}
            placeholder="$, ~"
            className="h-7 w-32 text-xs"
          />
        </div>
        <AnimatePresence initial={false}>
          {axis && (
            <motion.div
              key="presence"
              {...presence("rise")}
              className="flex items-center justify-between gap-2 text-xs"
            >
              <span>Achse</span>
              <div className="flex items-center gap-1">
                <Input
                  aria-label="Achse von"
                  type="number"
                  value={options.yMin ?? ""}
                  onChange={(e) => setOption("yMin", numberOrNull(e.target.value))}
                  placeholder="auto"
                  className="h-7 w-20 text-xs"
                />
                <span className="text-muted-foreground">–</span>
                <Input
                  aria-label="Achse bis"
                  type="number"
                  value={options.yMax ?? ""}
                  onChange={(e) => setOption("yMax", numberOrNull(e.target.value))}
                  placeholder="auto"
                  className="h-7 w-20 text-xs"
                />
              </div>
            </motion.div>
          )}
        </AnimatePresence>
        <div className="flex items-center justify-between gap-2 text-xs">
          <span>Titel ausblenden</span>
          <Switch
            aria-label="Titel ausblenden"
            checked={options.hideTitle}
            onCheckedChange={(checked) => setOption("hideTitle", checked)}
          />
        </div>
        <div className="flex items-center justify-between gap-2 text-xs">
          <span>Ohne Rahmen</span>
          <Switch
            aria-label="Ohne Rahmen"
            checked={options.transparent}
            onCheckedChange={(checked) => setOption("transparent", checked)}
          />
        </div>
      </div>
      {!options.transparent && (
        <ThemeColorField
          label="Hintergrund"
          value={options.background ?? undefined}
          onChange={(value) => setOption("background", value ?? null)}
        />
      )}
      <div className="space-y-2">
        <div className="flex items-center justify-between text-xs">
          <span className="font-medium">Schwellwerte</span>
          <Button
            variant="ghost"
            size="xs"
            onClick={() =>
              setOption("thresholds", [
                ...thresholds,
                {
                  value: (thresholds.at(-1)?.value ?? 0) + (thresholds.length ? 10 : 0),
                  color: SWATCHES[(thresholds.length + 2) % SWATCHES.length],
                },
              ])
            }
          >
            <PlusIcon />
            Schwellwert
          </Button>
        </div>
        {thresholds.map((step, index) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: rows have no identity besides their position
          <div key={index} className="flex items-center gap-2 text-xs">
            <ColorSwatch
              label={`Farbe Schwellwert ${index + 1}`}
              value={step.color}
              onChange={(color) =>
                setOption(
                  "thresholds",
                  thresholds.map((s, i) => (i === index ? { ...s, color } : s)),
                )
              }
            />
            <span className="text-muted-foreground">ab</span>
            <Input
              aria-label={`Schwellwert ${index + 1}`}
              type="number"
              value={step.value}
              onChange={(e) => {
                const value = numberOrNull(e.target.value);
                if (value === null) return;
                setOption(
                  "thresholds",
                  thresholds.map((s, i) => (i === index ? { ...s, value } : s)),
                );
              }}
              className="h-7 w-28 text-xs"
            />
            <IconButton
              variant="ghost"
              size="icon-xs"
              aria-label={`Schwellwert ${index + 1} entfernen`}
              onClick={() =>
                setOption(
                  "thresholds",
                  thresholds.filter((_, i) => i !== index),
                )
              }
            >
              <XIcon />
            </IconButton>
          </div>
        ))}
      </div>
      <div className="space-y-2">
        <div className="flex items-center justify-between text-xs">
          <span className="font-medium">Farben je Reihe</span>
          <Button
            variant="ghost"
            size="xs"
            onClick={() => {
              const used = new Set(colors.map(([name]) => name));
              const name = names.find((n) => !used.has(n)) ?? "";
              if (used.has(name)) return;
              setColors([...colors, [name, SWATCHES[colors.length % SWATCHES.length]]]);
            }}
          >
            <PlusIcon />
            Farbe
          </Button>
        </div>
        <datalist id={listId}>
          {names.map((name) => (
            <option key={name} value={name} />
          ))}
        </datalist>
        {colors.map(([name, color], index) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: renaming a row changes its key text
          <div key={index} className="flex items-center gap-2 text-xs">
            <ColorSwatch
              label={`Farbe für ${name || "Reihe"}`}
              value={color}
              onChange={(next) =>
                setColors(colors.map((entry, i) => (i === index ? [entry[0], next] : entry)))
              }
            />
            <Input
              aria-label={`Reihe ${index + 1}`}
              list={listId}
              value={name}
              placeholder="Reihe oder Kategorie"
              onChange={(e) => {
                const next = e.target.value;
                if (colors.some(([other], i) => i !== index && other === next)) return;
                setColors(colors.map((entry, i) => (i === index ? [next, entry[1]] : entry)));
              }}
              className="h-7 min-w-0 flex-1 text-xs"
            />
            <IconButton
              variant="ghost"
              size="icon-xs"
              aria-label={`Farbe ${index + 1} entfernen`}
              onClick={() => setColors(colors.filter((_, i) => i !== index))}
            >
              <XIcon />
            </IconButton>
          </div>
        ))}
      </div>
    </section>
  );
}

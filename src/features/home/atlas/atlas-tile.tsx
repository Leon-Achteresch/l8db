import { Star } from "lucide-react";
import { memo } from "react";
import { onPress } from "@/lib/press";
import { cn } from "@/lib/utils";
import { atlasFacts, breakableName, describeAtlasTable } from "./atlas-format";
import type { AtlasMetric, Rect, AtlasTile as Tile } from "./atlas-layout";

const FILLS = [
  {
    from: 0.7,
    fill: "bg-[color-mix(in_oklab,var(--chart-1)_74%,var(--foreground))] text-background dark:bg-[color-mix(in_oklab,var(--chart-1)_46%,var(--background))] dark:text-foreground",
  },
  { from: 0.22, fill: "bg-[color-mix(in_oklab,var(--chart-1)_27%,var(--card))]" },
  { from: 0.11, fill: "bg-[color-mix(in_oklab,var(--chart-1)_15%,var(--card))]" },
];
const BASE_FILL = "bg-[color-mix(in_oklab,var(--chart-1)_7%,var(--muted))]";

export type AtlasTone = "idle" | "active" | "neighbor";
export type AtlasMark = "open" | "favorite" | null;

export function tilePosition(rect: Rect, width: number, height: number) {
  return {
    left: `${(rect.x / width) * 100}%`,
    top: `${(rect.y / height) * 100}%`,
    width: `${(rect.w / width) * 100}%`,
    height: `${(rect.h / height) * 100}%`,
  };
}

interface AtlasTileProps {
  tile: Tile;
  index: number;
  width: number;
  height: number;
  tone: AtlasTone;
  mark: AtlasMark;
  metric: AtlasMetric;
  focusable: boolean;
  onOpen: (index: number) => void;
}

export const AtlasTile = memo(function AtlasTile({
  tile,
  index,
  width,
  height,
  tone,
  mark,
  metric,
  focusable,
  onOpen,
}: AtlasTileProps) {
  const area = tile.w * tile.h;
  const narrow = tile.w < 96;
  const showName = tile.w >= 52 && tile.h >= 28;
  const showMeta = tile.w >= 72 && tile.h >= 62;
  const facts = describeAtlasTable(tile);
  const [primary, secondary] = atlasFacts(tile, metric);
  return (
    <div
      className="absolute transition-[left,top,width,height] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none"
      style={tilePosition(tile, width, height)}
    >
      <button
        type="button"
        data-atlas-index={index}
        tabIndex={focusable ? 0 : -1}
        {...onPress(() => onOpen(index))}
        aria-label={[
          tile.name,
          facts,
          mark === "favorite" ? "Favorit" : mark === "open" ? "geöffnet" : "",
        ]
          .filter(Boolean)
          .join(", ")}
        title={facts ? `${tile.name} · ${facts}` : tile.name}
        className={cn(
          "peer absolute inset-0.5 flex flex-col items-start justify-between overflow-hidden rounded-xl text-left outline-none focus-visible:shadow-[inset_0_0_0_2px_var(--foreground)]",
          narrow ? "p-2" : "p-3",
          FILLS.find((step) => tile.heat >= step.from)?.fill ?? BASE_FILL,
        )}
      >
        {showName && (
          <span
            className={cn(
              "flex max-w-full items-start gap-1.5 font-medium leading-[1.15] tracking-[-0.01em]",
              narrow
                ? "text-[11px]"
                : area > 45_000
                  ? "text-[17px]"
                  : area > 15_000
                    ? "text-[13px]"
                    : "text-xs",
            )}
          >
            <span className="min-w-0 [overflow-wrap:anywhere]">{breakableName(tile.name)}</span>
            {mark === "favorite" && (
              <Star aria-hidden="true" className="mt-0.5 size-2.5 shrink-0 fill-current" />
            )}
            {mark === "open" && (
              <span
                aria-hidden="true"
                className="mt-1 size-1.5 shrink-0 rounded-full bg-emerald-500"
              />
            )}
          </span>
        )}
        {showMeta && primary && (
          <span className="block max-w-full text-[11px] leading-tight tabular-nums opacity-85">
            <span className="block truncate">{primary}</span>
            {secondary && tile.h > 96 && tile.w > 120 && (
              <span className="block truncate">{secondary}</span>
            )}
          </span>
        )}
      </button>
      <span
        aria-hidden="true"
        className={cn(
          "pointer-events-none absolute inset-0.5 rounded-xl bg-foreground opacity-0 transition-opacity duration-150 peer-hover:opacity-[0.07] motion-reduce:transition-none",
          tone === "active" && "opacity-[0.07]",
        )}
      />
      <span
        aria-hidden="true"
        data-atlas-shade=""
        className={cn(
          "pointer-events-none absolute inset-0 bg-background opacity-0 transition-opacity duration-150 will-change-[opacity] motion-reduce:transition-none",
          tone === "idle" && "group-data-[related]/atlas:opacity-65",
        )}
      />
    </div>
  );
});

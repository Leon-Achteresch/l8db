import { useSyncExternalStore } from "react";
import { useHoliday } from "@/lib/seasonal";
import { hasStringLights } from "@/lib/seasonal-calendar";
import { cn } from "@/lib/utils";

const WIDTH = 640;
const STEP = 24;
const COLORS = ["#e8bc61", "#dd9a96", "#9dc4ab", "#a7c8e0"];
const GROUPS = [
  { duration: "2.3s", delay: "0s" },
  { duration: "2.9s", delay: "0.4s" },
  { duration: "3.6s", delay: "0.9s" },
];

function ellipse(cx: number, cy: number, rx: number, ry: number): string {
  return `M${cx - rx} ${cy}a${rx} ${ry} 0 1 0 ${2 * rx} 0a${rx} ${ry} 0 1 0 ${-2 * rx} 0`;
}

const BULBS = Array.from({ length: WIDTH / STEP }, (_, index) => ({
  x: index * STEP + STEP / 2,
  color: index % COLORS.length,
  group: index % GROUPS.length,
}));

const WIRE = `M0 1${BULBS.map(({ x }) => `Q${x} 10 ${x + STEP / 2} 1`).join("")}`;
const SOCKETS = BULBS.map(({ x }) => `M${x - 1.6} 5.4h3.2v3h-3.2z`).join("");

function paths(group: number | null, radius: [number, number]) {
  return COLORS.map((_, color) =>
    BULBS.filter((bulb) => bulb.color === color && (group === null || bulb.group === group))
      .map(({ x }) => ellipse(x, 12.4, radius[0], radius[1]))
      .join(""),
  );
}

const BASE = paths(null, [2.8, 4]);
const LIT = GROUPS.map((_, group) => ({
  halo: paths(group, [6.5, 6.5]),
  bulb: paths(group, [2.8, 4]),
}));

function subscribeActive(onChange: () => void) {
  window.addEventListener("focus", onChange);
  window.addEventListener("blur", onChange);
  document.addEventListener("visibilitychange", onChange);
  return () => {
    window.removeEventListener("focus", onChange);
    window.removeEventListener("blur", onChange);
    document.removeEventListener("visibilitychange", onChange);
  };
}

const windowActive = () => !document.hidden && document.hasFocus();

export function StringLights() {
  const holiday = useHoliday();
  const active = useSyncExternalStore(subscribeActive, windowActive, () => true);
  if (!hasStringLights(holiday)) return null;
  return (
    <div
      aria-hidden
      data-seasonal="lights"
      data-startup="off"
      className="pointer-events-none absolute inset-x-0 top-[3px] -z-10 h-5 overflow-hidden text-foreground/30"
    >
      <svg aria-hidden width={WIDTH} height={20} className="absolute left-0 top-0">
        <path d={WIRE} fill="none" stroke="currentColor" strokeWidth={1} />
        <path d={SOCKETS} fill="currentColor" />
        {BASE.map((d, color) => (
          <path key={COLORS[color]} d={d} fill={COLORS[color]} opacity={0.55} />
        ))}
      </svg>
      {LIT.map((lit, group) => (
        <div
          key={GROUPS[group].delay}
          className={cn(
            "absolute inset-0 overflow-hidden motion-reduce:animate-none",
            active && "animate-seasonal-twinkle",
          )}
          style={{
            animationDuration: GROUPS[group].duration,
            animationDelay: GROUPS[group].delay,
          }}
        >
          <svg aria-hidden width={WIDTH} height={20} className="absolute left-0 top-0">
            {lit.halo.map((d, color) => (
              <path key={COLORS[color]} d={d} fill={COLORS[color]} opacity={0.3} />
            ))}
            {lit.bulb.map((d, color) => (
              <path key={COLORS[color]} d={d} fill={COLORS[color]} />
            ))}
          </svg>
        </div>
      ))}
    </div>
  );
}

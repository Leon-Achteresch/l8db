import type { Stage } from "./score";

const STROKE = 2;

export function IntroDisc({ stage }: { stage: Stage }) {
  const { radius, tilt, tier } = stage;
  const width = 2 * radius + STROKE;
  const height = tier + 2 * tilt + STROKE;
  const left = STROKE / 2;
  const right = width - left;
  const top = tilt + left;
  const bottom = top + tier;
  return (
    <svg
      data-intro="disc"
      aria-hidden
      className="absolute top-0 left-0 stroke-primary"
      width={width}
      height={height}
      viewBox={`0 0 ${width} ${height}`}
      strokeWidth={STROKE}
      style={{
        marginLeft: -width / 2,
        marginTop: -bottom,
        transformOrigin: `${width / 2}px ${bottom}px`,
      }}
    >
      <path
        className="fill-[color-mix(in_oklch,var(--card),var(--primary)_9%)]"
        d={`M${left} ${top}V${bottom}A${radius} ${tilt} 0 0 0 ${right} ${bottom}V${top}`}
      />
      <ellipse className="fill-card" cx={width / 2} cy={top} rx={radius} ry={tilt} />
    </svg>
  );
}

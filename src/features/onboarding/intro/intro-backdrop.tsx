import { DATABASES } from "./databases";
import { IntroDisc } from "./intro-disc";
import type { Stage } from "./score";

const GLOW = `radial-gradient(closest-side, ${[1, 0.62, 0.3, 0.1, 0]
  .map((share) => `color-mix(in oklab, var(--primary) calc(var(--glow) * ${share}), transparent)`)
  .join(", ")})`;

export function IntroBackdrop({ stage }: { stage: Stage }) {
  return (
    <div aria-hidden className="pointer-events-none absolute inset-0 overflow-hidden">
      <canvas data-intro="effects" className="absolute inset-0 size-full text-primary" />
      <div className="boot-shell absolute inset-x-0 top-0" style={{ background: "none" }}>
        <div className="relative">
          <svg aria-hidden data-intro="boot-box" />
          <svg
            aria-hidden
            data-intro="boot-mark"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            className="absolute top-0 left-0"
            style={{ borderColor: "transparent", background: "none" }}
          >
            <ellipse cx="12" cy="5" rx="9" ry="3" />
            <path d="M3 5V19A9 3 0 0 0 21 19V5" />
            <path d="M3 12A9 3 0 0 0 21 12" />
          </svg>
          <span data-intro="boot-name" className="block">
            l8db
          </span>
        </div>
      </div>
      <div
        data-intro="shadow"
        className="absolute top-0 left-0 bg-[radial-gradient(closest-side,rgb(0_0_0/0.34),transparent)]"
        style={{
          width: stage.radius * 3.4,
          height: stage.tilt * 3.6,
          marginLeft: -stage.radius * 1.7,
          marginTop: -stage.tilt * 1.8,
        }}
      />
      <div
        data-intro="glow"
        className="absolute top-0 left-0 [--glow:14%] dark:[--glow:52%]"
        style={{
          background: GLOW,
          width: stage.hero,
          height: stage.hero,
          marginLeft: -stage.hero / 2,
          marginTop: -stage.hero / 2,
        }}
      />
      {DATABASES.map(({ id }) => (
        <IntroDisc key={id} stage={stage} />
      ))}
    </div>
  );
}

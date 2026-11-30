import { motion } from "motion/react";

const WIDTH = 300;
const HEIGHT = 92;
const SPEED = 210;

function sparkle(cx: number, cy: number, size: number): string {
  return `M${cx} ${cy - size}Q${cx} ${cy} ${cx + size} ${cy}Q${cx} ${cy} ${cx} ${cy + size}Q${cx} ${cy} ${cx - size} ${cy}Q${cx} ${cy} ${cx} ${cy - size}Z`;
}

function reindeer(x: number, y: number, lead: boolean, delay: string) {
  return (
    <g transform={`translate(${x} ${y})`}>
      <g
        className="animate-seasonal-gallop motion-reduce:animate-none"
        style={{ animationDelay: delay, transformBox: "fill-box" }}
      >
        <g stroke="#9b7b62" strokeWidth={3.2} strokeLinecap="round" fill="none">
          <path d="M12 25L3 31M15 27L8 35M31 26L42 31M34 25L45 27" />
        </g>
        <ellipse cx="7" cy="17" rx="3.4" ry="2.4" fill="#ecdcc6" />
        <ellipse cx="22" cy="21" rx="15" ry="8" fill="#c4a383" />
        <ellipse cx="22" cy="24.5" rx="10" ry="3.6" fill="#e6d3bb" />
        <path d="M32 19L39 9" stroke="#c4a383" strokeWidth={7} strokeLinecap="round" />
        <path
          d="M39 2L36 -6M36 -6L32.5 -8M37 -2.5L33.5 -1.5M42.5 1.5L44 -6.5M44 -6.5L47.5 -8.5M43.5 -2.5L47 -1.5"
          stroke="#a0826a"
          strokeWidth={1.8}
          strokeLinecap="round"
          fill="none"
        />
        <ellipse cx="36.5" cy="4" rx="3.2" ry="1.6" fill="#b08f70" transform="rotate(-24 36.5 4)" />
        <ellipse cx="42" cy="8" rx="7" ry="5.2" fill="#c4a383" />
        <ellipse cx="47" cy="10" rx="4.2" ry="3.2" fill="#d9bfa1" />
        {lead ? <circle cx="50.6" cy="9.4" r="5.2" fill="#e07f78" opacity={0.3} /> : null}
        <circle cx="50.6" cy="9.4" r={lead ? 2.5 : 1.8} fill={lead ? "#e07f78" : "#8a6d55"} />
        <circle cx="42.2" cy="6.4" r="1.15" fill="#514a49" />
        <path
          d="M30 14Q34 20 31 26"
          stroke="#de9a91"
          strokeWidth={2.6}
          fill="none"
          strokeLinecap="round"
        />
        <circle cx="31" cy="26.5" r="1.7" fill="#edcd78" />
      </g>
    </g>
  );
}

export function SantaSleigh({ onDone }: { onDone: () => void }) {
  const distance = window.innerWidth + WIDTH + 40;
  const duration = Math.min(14, Math.max(6, distance / SPEED));
  const top = Math.min(118, Math.max(60, window.innerHeight * 0.12));
  return (
    <motion.div
      data-seasonal="sleigh"
      aria-hidden
      className="pointer-events-none fixed left-0 top-0 z-40"
      style={{ width: WIDTH, height: HEIGHT }}
      initial={{ x: -WIDTH - 20, y: top + 34, rotate: -3 }}
      animate={{
        x: window.innerWidth + 20,
        y: [top + 34, top, top + 22, top - 6],
        rotate: [-3, 2, -2, 1],
      }}
      transition={{
        x: { duration, ease: "linear" },
        y: { duration, ease: "easeInOut" },
        rotate: { duration, ease: "easeInOut" },
      }}
      onAnimationComplete={onDone}
    >
      <svg
        aria-hidden
        viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
        width={WIDTH}
        height={HEIGHT}
        className="overflow-visible"
      >
        <g fill="#edcd78">
          <path d={sparkle(8, 62, 2.5)} opacity={0.35} />
          <path d={sparkle(20, 70, 3.5)} opacity={0.55} />
          <path d={sparkle(30, 56, 2.5)} opacity={0.5} />
          <path d={sparkle(40, 74, 4.5)} opacity={0.8} />
        </g>
        <path
          d="M101 42Q136 58 167 60L217 53L267 46"
          stroke="#bda285"
          strokeWidth={1.4}
          fill="none"
          strokeLinecap="round"
        />
        <ellipse cx="62" cy="41" rx="13" ry="12" fill="#9dc4ab" />
        <path
          d="M62 29L58.5 24M62 29L66 24"
          stroke="#7fa88e"
          strokeWidth={2.2}
          strokeLinecap="round"
        />
        <rect
          x="51"
          y="29"
          width="10"
          height="9"
          rx="1.5"
          fill="#e8bc61"
          transform="rotate(-12 56 33)"
        />
        <path d="M56 29V38" stroke="#dd9a96" strokeWidth={1.6} transform="rotate(-12 56 33)" />
        <rect x="74" y="34" width="24" height="22" rx="9" fill="#d9837b" />
        <rect x="74" y="46" width="24" height="3.6" fill="#6a5652" />
        <rect x="84.5" y="45.4" width="5" height="4.8" rx="1" fill="#edcd78" />
        <path d="M96 41L104 31" stroke="#d9837b" strokeWidth={5.5} strokeLinecap="round" />
        <circle cx="105" cy="29.5" r="3.2" fill="#9dc4ab" />
        <circle cx="88" cy="28" r="8" fill="#f3d9c4" />
        <path d="M80 28Q80 41 88 42.5Q96 41 96 28Q92 33.5 88 32.5Q84 33.5 80 28Z" fill="#f6efe4" />
        <path
          d="M84 31.5Q88 29 92 31.5"
          stroke="#f6efe4"
          strokeWidth={2.6}
          strokeLinecap="round"
          fill="none"
        />
        <circle cx="88" cy="29.4" r="1.5" fill="#e7a59a" />
        <circle cx="85.4" cy="26.2" r="1.15" fill="#514a49" />
        <circle cx="90.6" cy="26.2" r="1.15" fill="#514a49" />
        <path d="M80 23Q82 12 91 13.5Q96 15 96.5 23Z" fill="#d9837b" />
        <path
          d="M84 15Q77 11 72 17"
          stroke="#d9837b"
          strokeWidth={4.5}
          strokeLinecap="round"
          fill="none"
        />
        <circle cx="71" cy="18" r="2.8" fill="#f6efe4" />
        <rect x="79" y="20.5" width="18.5" height="4.6" rx="2.3" fill="#f6efe4" />
        <path
          d="M46 50H112Q121 50 121 41V37Q129 35 129 43Q129 63 108 66H58Q47 66 44.5 56Z"
          fill="#de9a91"
        />
        <path d="M53 58.5H111" stroke="#edcd78" strokeWidth={2} strokeLinecap="round" />
        <circle cx="125" cy="41" r="2.4" fill="#edcd78" />
        <path
          d="M42 74H112Q126 74 131 64M60 66V74M100 66V74"
          stroke="#e8bc61"
          strokeWidth={3}
          strokeLinecap="round"
          fill="none"
        />
        {reindeer(136, 40, false, "0s")}
        {reindeer(186, 33, false, "-0.16s")}
        {reindeer(236, 26, true, "-0.08s")}
      </svg>
    </motion.div>
  );
}

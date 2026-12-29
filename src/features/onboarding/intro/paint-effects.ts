import {
  CAMERA,
  CONTACT,
  DROP,
  FALL,
  FPS,
  GONE,
  LANDINGS,
  LAUNCH,
  lidOf,
  type Pose,
  SLAM,
  type Stage,
} from "./score";

const CELL = 32;
const SPARKS = Array.from({ length: 34 }, (_, index) => {
  const noise = (salt: number) => {
    const value = Math.sin(index * 127.1 + salt * 311.7) * 43758.5453;
    return value - Math.floor(value);
  };
  const side = index % 2 ? 1 : -1;
  const angle = 0.06 + noise(1) ** 1.6 * 1.1;
  return {
    x: side * Math.cos(angle),
    y: -Math.sin(angle),
    speed: 900 + noise(2) * 1500,
    life: 0.42 + noise(3) * 0.42,
    width: 1.2 + noise(4) * 2,
    start: 60 + noise(5) * 24,
  };
});
export const EFFECTS_END = CAMERA + 0.5;
const DRAG = 4.2;
const GRAVITY = 900;

const clamp = (value: number) => Math.min(1, Math.max(0, value));

export function paintEffects(
  context: CanvasRenderingContext2D,
  time: number,
  stage: Stage,
  stack: Pose[][],
) {
  const { width, height, center, floor, unit, radius, tilt, tier, hero } = stage;
  context.clearRect(0, 0, width, height);
  if (time > EFFECTS_END) return;

  const grid = clamp((time - LAUNCH) / 0.5) * (1 - clamp((time - CAMERA + 0.1) / 0.45));
  const waves = [
    { at: LAUNCH, speed: 620, span: 46, life: 0.6, push: 5, glow: 0.35 },
    ...LANDINGS.map((landing) => ({
      at: landing,
      speed: 720,
      span: 40,
      life: 0.5,
      push: 7,
      glow: 0.55,
    })),
    { at: SLAM, speed: 1500, span: 95, life: 0.95, push: 30, glow: 1 },
    { at: SLAM + 0.1, speed: 1150, span: 60, life: 0.8, push: -12, glow: 0.35 },
  ].filter((wave) => time > wave.at && time < wave.at + wave.life);
  if (grid > 0) {
    const reach = Math.hypot(width / 2, height * 0.62);
    const columns = Math.ceil(width / 2 / CELL);
    const top = -Math.ceil(floor / CELL);
    const bottom = Math.ceil((height - floor) / CELL);
    for (let row = top; row <= bottom; row++) {
      for (let column = -columns; column <= columns; column++) {
        const dx = column * CELL;
        const dy = row * CELL;
        const distance = Math.hypot(dx, dy) || 1;
        let push = 0;
        let glow = 0;
        for (const wave of waves) {
          const since = time - wave.at;
          const front = 40 * unit + wave.speed * since;
          const band = Math.exp(-(((distance - front) / wave.span) ** 2));
          const fade = (1 - since / wave.life) ** 1.6;
          push += band * fade * wave.push;
          glow += band * fade * wave.glow;
        }
        const alpha = grid * (0.11 * (1 - (distance / reach) ** 1.4) + 0.62 * glow);
        if (alpha <= 0.004) continue;
        const size = 2 + 4.5 * Math.min(1, glow);
        context.globalAlpha = Math.min(1, alpha);
        context.fillRect(
          center + dx + (dx / distance) * push - size / 2,
          floor + dy + (dy / distance) * push - size / 2,
          size,
          size,
        );
      }
    }
  }

  const streak = (x: number, y: number, length: number, thickness: number, alpha: number) => {
    const steps = 6;
    for (let step = 0; step < steps; step++) {
      context.globalAlpha = alpha * (1 - step / steps) ** 2;
      context.fillRect(
        x - thickness / 2,
        y - (length * (step + 1)) / steps,
        thickness,
        length / steps,
      );
    }
  };
  for (const [index, landing] of LANDINGS.entries()) {
    const progress = clamp((time - landing + FALL) / FALL);
    if (progress <= 0.25 || time > landing + 0.06) continue;
    const disc = stack[Math.min(stack.length - 1, Math.round(time * FPS))][index];
    const alpha = 0.34 * progress * (1 - clamp((time - landing) / 0.06));
    for (const offset of [-0.86, -0.3, 0.42, 0.9])
      streak(
        disc.x + offset * radius,
        disc.y - tier - tilt,
        (90 + 60 * Math.abs(offset)) * unit * progress,
        1.5,
        alpha,
      );
  }
  if (time > DROP && time < SLAM) {
    const rim = lidOf(time, stage) - hero * 0.62;
    const alpha = time < CONTACT ? 0.6 : 0.6 * (1 - clamp((time - CONTACT) / 0.1));
    for (const offset of [-1, -0.62, -0.2, 0.3, 0.7, 1])
      streak(center + offset * radius, rim, (170 + 90 * Math.abs(offset)) * unit, 2, alpha);
  }

  if (time > LAUNCH && time < GONE + 0.12) {
    const progress = (time - LAUNCH) / (GONE + 0.12 - LAUNCH);
    const from = height / 2 - 12;
    for (const offset of [-9, -3, 4, 9]) {
      const length = (from + 40) * progress * (0.7 + 0.03 * Math.abs(offset));
      streak(center + offset, from, length, 1.5, 0.5 * (1 - progress));
    }
  }

  const ripple = (
    start: number,
    life: number,
    reach: number,
    thickness: number,
    strength: number,
  ) => {
    const progress = (time - start) / life;
    if (progress <= 0 || progress >= 1) return;
    const spread = 1 - (1 - progress) ** 3;
    context.globalAlpha = strength * (1 - progress) ** 1.5;
    context.lineWidth = Math.max(0.4, thickness * (1 - progress));
    context.beginPath();
    context.ellipse(
      center,
      floor,
      radius + reach * spread,
      tilt + reach * spread * (tilt / radius),
      0,
      0,
      Math.PI * 2,
    );
    context.stroke();
  };
  for (const landing of LANDINGS) ripple(landing, 0.42, 90 * unit, 2, 0.35);
  ripple(SLAM, 0.62, 760 * unit, 9, 0.7);
  ripple(SLAM + 0.07, 0.6, 480 * unit, 3, 0.45);

  const burst = time - SLAM;
  if (burst > 0 && burst < 0.9) {
    context.lineCap = "round";
    for (const spark of SPARKS) {
      if (burst >= spark.life) continue;
      const place = (since: number) => {
        const reach = spark.start + (spark.speed * (1 - Math.exp(-DRAG * since))) / DRAG;
        return [
          center + spark.x * reach * unit,
          floor + (spark.y * reach + (GRAVITY * since * since) / 2) * unit,
        ] as const;
      };
      const fade = 1 - burst / spark.life;
      context.globalAlpha = fade ** 1.4;
      context.lineWidth = spark.width * unit * fade ** 0.5;
      context.beginPath();
      context.moveTo(...place(Math.max(0, burst - 0.045)));
      context.lineTo(...place(burst));
      context.stroke();
    }
  }
  context.globalAlpha = 1;
}

import { cubicBezier } from "motion/react";
import { rankOf, sideOf } from "./databases";

export const FPS = 60;
export const at = (frame: number) => frame / FPS;

export const CROUCH = at(8);
export const LAUNCH = at(22);
export const GONE = at(34);
export const FALL = at(25);
export const LANDINGS = [52, 64, 75, 85, 94, 102, 109, 115, 120, 124].map(at);
export const DROP = at(128);
export const CONTACT = at(140);
export const CRUSH = at(144);
export const SLAM = at(154);
export const CAMERA = at(190);
export const PAN = at(52);
export const END = at(300);

const LOGO = 512;
const LOGO_TOP = 101.5;
const LOGO_BOTTOM = 405.5;
export const LOGO_CLIP =
  "M71.5 102C71.5 77 153 58.2 256 58.2S440.6 77 440.6 102V405C440.6 430 359 449 256 449S71.5 430 71.5 405Z";

export interface Point {
  x: number;
  y: number;
}

export interface Pose extends Point {
  rotate: number;
  scaleX: number;
  scaleY: number;
}

export interface Stage {
  width: number;
  height: number;
  unit: number;
  center: number;
  floor: number;
  radius: number;
  tilt: number;
  tier: number;
  hero: number;
}

export function createStage(width: number, height: number): Stage {
  const unit = Math.min(1.3, Math.max(0.64, Math.min(height / 820, width / 1000)));
  return {
    width,
    height,
    unit,
    center: width / 2,
    floor: height / 2 + 136 * unit - 44,
    radius: 74 * unit,
    tilt: 16 * unit,
    tier: 30 * unit,
    hero: 224 * unit,
  };
}

const round = (value: number) => Math.round(value * 1000) / 1000;
const clamp = (value: number) => Math.min(1, Math.max(0, value));
const mix = (from: number, to: number, progress: number) => from + (to - from) * progress;
const span = (time: number, from: number, to: number) => clamp((time - from) / (to - from));
const easeOut = (progress: number, power = 3) => 1 - (1 - progress) ** power;
const easeInOut = (progress: number, power = 3) =>
  progress < 0.5 ? (2 * progress) ** power / 2 : 1 - (2 - 2 * progress) ** power / 2;
const ring = (since: number, frequency: number, decay: number) =>
  since <= 0 ? 0 : Math.exp(-decay * since) * Math.sin(2 * Math.PI * frequency * since);

export const heroOffset = (stage: Stage) => ((LOGO_BOTTOM - LOGO / 2) / LOGO) * stage.hero;

export function shake(time: number, stage: Stage) {
  let offset = 11 * ring(time - SLAM, 8, 11);
  for (const landing of LANDINGS) offset += 1.6 * ring(time - landing, 9, 16);
  return offset * stage.unit;
}

export function lidOf(time: number, stage: Stage) {
  const { floor, tier, unit, hero } = stage;
  const top = floor - LANDINGS.length * tier;
  if (time < CONTACT) {
    const progress = span(time, DROP, CONTACT);
    return top - (top + hero) * (1 - progress ** 2);
  }
  if (time < CRUSH) return top + 10 * unit * easeOut(span(time, CONTACT, CRUSH));
  return mix(top + 10 * unit, floor, span(time, CRUSH, SLAM) ** 2.2);
}

export function tower(time: number, stage: Stage): Pose[] {
  const { center, floor, tier, unit, hero } = stage;
  const lid = lidOf(time, stage) - ((LOGO_BOTTOM - LOGO_TOP) / LOGO) * hero;
  let base = floor;
  return LANDINGS.map((landing, index) => {
    const side = sideOf(index);
    let squash =
      0.07 * span(time, DROP, CONTACT) ** 2 * (1 - span(time, CONTACT, CRUSH)) +
      0.24 * 0.86 ** (LANDINGS.length - 1 - index) * ring(time - CONTACT, 5, 10);
    let sway = 0;
    for (let hit = index; hit < LANDINGS.length; hit++) {
      const since = time - LANDINGS[hit];
      if (since <= 0) break;
      squash += 0.34 * 0.76 ** (hit - index) * ring(since, 6.5, 10);
      sway += sideOf(hit) * ring(since, 2.4, 5);
    }
    const height = Math.min(1.2, Math.max(0.55, 1 - squash));
    const progress = span(time, landing - FALL, landing);
    const air = 1 - progress;
    const align = 1 - span(time, CONTACT - at(4), CONTACT);
    const lean = (index / LANDINGS.length) ** 1.6;
    const offset = side * (1.5 + ((index * 7) % 4)) * unit * align;
    const fall = base - (base + 90 * unit) * (1 - progress ** 2);
    const pushed = time > CONTACT ? Math.max(fall, lid + tier + 8 * unit) : fall;
    const airborne = progress < 1;
    base -= tier * height;
    return {
      x: center + offset + side * 64 * unit * air ** 1.4 + sway * 5 * unit * lean * align,
      y: pushed,
      rotate: side * 22 * air ** 1.25 + sway * 1.6 * lean * align,
      scaleX: airborne ? 1 - 0.08 * progress : 1 + (1 - height) * 0.38,
      scaleY: airborne ? 1 + 0.24 * progress : height,
    };
  });
}

export function hero(time: number, stage: Stage, target: Point, size: number): Pose {
  const offset = heroOffset(stage);
  const falling = span(time, DROP, CONTACT);
  const squash = ring(time - SLAM, 4.4, 8.5);
  const stretch = time < CRUSH ? falling * 0.12 * (1 - span(time, CONTACT, CRUSH)) : 0;
  const pan = panOf(time);
  const scale = (size / stage.hero) ** pan;
  const scaleY = 1 + stretch - 0.3 * squash;
  const y = lidOf(time, stage) - offset * scaleY + shake(time, stage);
  return {
    x: mix(stage.center, target.x, pan),
    y: mix(y, target.y, pan),
    rotate: 0,
    scaleX: scale * (1 - stretch * 0.6 + 0.2 * squash),
    scaleY: scale * scaleY,
  };
}

const glide = cubicBezier(0.62, 0, 0.1, 1);
export const panOf = (time: number, delay = 0) =>
  glide(span(time, CAMERA + delay, CAMERA + delay + PAN));

export function screen(time: number, height: number) {
  const rise = easeOut(span(time, CAMERA + at(4), CAMERA + at(66)), 4);
  const since = Math.max(0, time - CAMERA - at(12));
  const calm = 1 - easeInOut(span(time, CAMERA + at(58), CAMERA + at(92)));
  const lean = Math.exp(-3.9 * since) * Math.cos(4.4 * since) * calm;
  return `translateY(${round(height * 0.56 * (1 - rise))}px) rotateX(${round(62 * lean)}deg) scale(${round(0.8 + 0.2 * rise)})`;
}

export function ejectionFrames(stage: Stage, stack: Pose[][]) {
  return LANDINGS.map((_, index) => {
    const frame = stack.findIndex((discs, frame) => {
      const rim = lidOf(at(frame), stage) + stage.tilt * 0.4;
      return at(frame) >= CONTACT && rim >= discs[index].y - stage.tier / 2 + stage.tilt;
    });
    return frame < 0 ? stack.length - 1 : frame;
  });
}

export function badge(
  time: number,
  index: number,
  ejected: number,
  disc: Pose,
  stage: Stage,
  target: Point,
): Pose {
  const { center, floor, tier, tilt, unit, hero: size } = stage;
  const side = sideOf(index);
  const rank = rankOf(index);
  const drop = (tilt - tier / 2) * disc.scaleY;
  const angle = (disc.rotate * Math.PI) / 180;
  const front = { x: disc.x - drop * Math.sin(angle), y: disc.y + drop * Math.cos(angle) };
  if (time <= ejected)
    return {
      ...front,
      rotate: disc.rotate,
      scaleX: unit * disc.scaleX,
      scaleY: unit * disc.scaleY,
    };
  const flight = clamp((time - ejected) / (0.62 + rank * 0.03));
  const throwX = easeOut(flight, 4);
  const row = floor - heroOffset(stage);
  const aside = center + side * (size / 2 + (46 + rank * 58) * unit);
  const arc = (34 + rank * 20) * unit * Math.sin(Math.PI * easeOut(flight, 1.6));
  const pan = panOf(time, 0.014 * (rank + 1));
  const pop = 1 + 0.55 * Math.sin(Math.PI * easeOut(flight, 2.4));
  const scale = mix(unit * 1.2 * pop, 1, pan);
  const x = mix(front.x, aside, throwX);
  const y = mix(front.y, row, easeInOut(flight, 2)) - arc + shake(time, stage) * 0.6;
  return {
    x: mix(x, target.x, pan),
    y: mix(y, target.y, pan),
    rotate: side * -200 * (1 - easeOut(flight, 3)),
    scaleX: scale,
    scaleY: scale,
  };
}

export function bake(from: number, to: number, pose: (time: number) => string) {
  const count = Math.round((to - from) * FPS);
  const frames = Array.from({ length: count + 1 }, (_, index) => pose(from + index / FPS));
  const kept = [...frames.keys()].filter(
    (index) => frames[index] !== frames[index - 1] || frames[index] !== frames[index + 1],
  );
  return { frames: kept.map((index) => frames[index]), times: kept.map((index) => index / count) };
}

export const transformOf = ({ x, y, rotate, scaleX, scaleY }: Pose, origin?: Point) =>
  `translate(${round(x - (origin?.x ?? 0))}px, ${round(y - (origin?.y ?? 0))}px) rotate(${round(rotate)}deg) scale(${round(scaleX)}, ${round(scaleY)})`;

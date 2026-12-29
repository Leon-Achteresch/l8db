import { expect, test } from "bun:test";
import { DATABASES } from "../src/features/onboarding/intro/databases";
import {
  at,
  badge,
  bake,
  CAMERA,
  createStage,
  DROP,
  END,
  ejectionFrames,
  FPS,
  hero,
  LANDINGS,
  SLAM,
  screen,
  tower,
  transformOf,
} from "../src/features/onboarding/intro/score";

const WINDOWS = [
  [760, 560],
  [760, 1200],
  [1280, 820],
  [2560, 1440],
] as const;

test.each(WINDOWS)("the intro choreography holds together at %i×%i", (width, height) => {
  const stage = createStage(width, height);
  const logo = { x: width / 2, y: 120 };
  const slots = DATABASES.map((_, index) => ({ x: 40 + index * 30, y: 120 }));
  const stack = Array.from({ length: Math.round(SLAM * FPS) + 1 }, (_, frame) =>
    tower(at(frame), stage),
  );
  const ejected = ejectionFrames(stage, stack);
  const badgeAt = (time: number, index: number) => {
    const frame = Math.min(ejected[index], Math.round(time * FPS));
    return badge(time, index, at(ejected[index]), stack[frame][index], stage, slots[index]);
  };

  for (let frame = 0; frame <= END * FPS; frame++) {
    const time = at(frame);
    const poses = [
      hero(time, stage, logo, 56),
      ...(stack[frame] ?? []),
      ...slots.map((_, index) => badgeAt(time, index)),
    ];
    for (const pose of poses) expect(transformOf(pose)).not.toMatch(/NaN|Infinity|e-/);
    expect(screen(time, height)).not.toMatch(/NaN|Infinity|e-/);
  }

  for (const disc of stack[0]) expect(disc.y).toBeLessThan(0);
  expect(hero(0, stage, logo, 56).y + stage.hero / 2).toBeLessThan(0);
  for (const [index, disc] of tower(DROP, stage).entries())
    expect(Math.abs(disc.y - (stage.floor - index * stage.tier))).toBeLessThan(stage.tier / 2);

  for (const index of slots.keys()) {
    const waiting = badgeAt(CAMERA, index);
    expect(waiting.x).toBeGreaterThan(0);
    expect(waiting.x).toBeLessThan(width);
    const landed = badgeAt(END, index);
    expect(Math.hypot(landed.x - slots[index].x, landed.y - slots[index].y)).toBeLessThan(0.01);
    expect(landed.scaleX).toBeCloseTo(1, 3);
    expect(Math.abs(landed.rotate)).toBe(0);
  }
  const settled = hero(END, stage, logo, 56);
  expect(Math.hypot(settled.x - logo.x, settled.y - logo.y)).toBeLessThan(0.01);
  expect(settled.scaleX * stage.hero).toBeCloseTo(56, 1);
  expect(screen(END, height)).toBe("translateY(0px) rotateX(0deg) scale(1)");
});

test("the tower speeds up while it grows", () => {
  const gaps = LANDINGS.slice(1).map((landing, index) => landing - LANDINGS[index]);
  for (const [index, gap] of gaps.slice(1).entries())
    expect(gap).toBeLessThanOrEqual(gaps[index] + 1e-9);
});

test("baking drops only frames without movement", () => {
  const pose = (time: number) => (time < 0.5 ? "still" : `move ${Math.round(time * FPS)}`);
  const { frames, times } = bake(0, 1, pose);
  expect(frames.slice(0, 2)).toEqual(["still", "still"]);
  expect(times.slice(0, 2)).toEqual([0, 29 / 60]);
  expect(frames).toHaveLength(33);
  expect(times.at(-1)).toBe(1);
});

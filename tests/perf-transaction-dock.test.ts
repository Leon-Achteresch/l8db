import { describe, expect, test } from "bun:test";
import { DOCK_PULL, dockIntent } from "../src/lib/transaction-dock";

function simulate(docked: boolean, moves: number[]) {
  let intent: boolean | null = null;
  let updates = 0;
  for (const x of moves) {
    const next = dockIntent(docked, x);
    if (next !== intent) {
      intent = next;
      updates += 1;
    }
  }
  return { intent, updates };
}

describe("transaction panel docking", () => {
  test("floating panel docks only after pulling right", () => {
    expect(dockIntent(false, DOCK_PULL)).toBe(false);
    expect(dockIntent(false, DOCK_PULL + 1)).toBe(true);
    expect(dockIntent(false, -400)).toBe(false);
  });

  test("docked panel floats only after pulling left", () => {
    expect(dockIntent(true, -DOCK_PULL)).toBe(true);
    expect(dockIntent(true, -DOCK_PULL - 1)).toBe(false);
    expect(dockIntent(true, 400)).toBe(true);
  });

  test("a long drag triggers only as many state updates as zone crossings", () => {
    const moves = Array.from({ length: 50_000 }, (_, i) => Math.sin(i / 2_000) * 300);
    const started = performance.now();
    const { updates } = simulate(false, moves);
    const elapsed = performance.now() - started;
    const crossings = moves.filter(
      (x, i) => i > 0 && dockIntent(false, x) !== dockIntent(false, moves[i - 1] ?? 0),
    ).length;
    expect(updates).toBe(crossings + 1);
    expect(updates).toBeLessThan(20);
    expect(elapsed).toBeLessThan(50);
  });
});

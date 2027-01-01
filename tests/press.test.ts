import { afterAll, beforeAll, expect, test } from "bun:test";
import type { MouseEvent } from "react";
import { onPress } from "@/lib/press";

const before = { document: globalThis.document, HTMLElement: globalThis.HTMLElement };
const page: { activeElement: unknown } = { activeElement: null };
class Field {
  constructor(readonly blur: () => void) {}
}

beforeAll(() => void Object.assign(globalThis, { document: page, HTMLElement: Field }));
afterAll(() => void Object.assign(globalThis, before));

const node = (parent?: unknown, control = false) => {
  const self = {
    contains: (other: { parents?: unknown[] }) => other.parents?.includes(self) ?? false,
    closest: () =>
      control ? self : ((parent as { closest?: () => unknown })?.closest?.() ?? null),
    parents: [] as unknown[],
  };
  self.parents = [self, ...((parent as { parents?: unknown[] })?.parents ?? [])];
  return self;
};

function presses(target: unknown, currentTarget: unknown, event: Partial<MouseEvent> = {}) {
  const seen: string[] = [];
  const props = onPress(() => seen.push("run"));
  const shared = { button: 0, detail: 1, ctrlKey: false, metaKey: false, ...event };
  const fire = (type: "onMouseDown" | "onClick") => {
    const before = seen.length;
    props[type]({ ...shared, target, currentTarget } as unknown as MouseEvent<Element>);
    return seen.length - before;
  };
  return { down: fire("onMouseDown"), click: fire("onClick") };
}

test("a plain press runs once, on the way down", () => {
  const row = node();
  expect(presses(row, row)).toEqual({ down: 1, click: 0 });
  const button = node(undefined, true);
  expect(presses(node(button), button)).toEqual({ down: 1, click: 0 });
});

test("keyboard, screen reader and modified clicks run on click", () => {
  const row = node();
  expect(presses(row, row, { detail: 0 }).click).toBe(1);
  expect(presses(row, row, { ctrlKey: true })).toEqual({ down: 0, click: 1 });
  expect(presses(row, row, { metaKey: true })).toEqual({ down: 0, click: 1 });
});

test("an open field is left before the press runs, so its value is saved", () => {
  const row = node();
  const seen: string[] = [];
  page.activeElement = new Field(() => seen.push("blur"));
  const press = onPress(() => seen.push("run"));
  const event = { button: 0, detail: 1, ctrlKey: false, metaKey: false };
  press.onMouseDown({
    ...event,
    target: row,
    currentTarget: row,
  } as unknown as MouseEvent<Element>);
  page.activeElement = null;
  expect(seen).toEqual(["blur", "run"]);
});

test("other buttons, nested controls and portals never run on the way down", () => {
  const row = node();
  expect(presses(row, row, { button: 2 }).down).toBe(0);
  expect(presses(node(row, true), row).down).toBe(0);
  expect(presses(node(), row).down).toBe(0);
});

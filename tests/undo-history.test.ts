import { afterEach, expect, setSystemTime, test } from "bun:test";
import { groupRapidEdits } from "@/lib/undo-history";

afterEach(() => setSystemTime());

test("groupRapidEdits records the first edit of a burst and starts a new entry after a pause", () => {
  const calls: number[] = [];
  const record = groupRapidEdits((value: number) => calls.push(value));
  const at = (ms: number, value: number) => {
    setSystemTime(new Date(1_000_000 + ms));
    record(value);
  };
  at(0, 1);
  at(300, 2);
  at(600, 3);
  at(999, 4);
  at(1400, 5);
  at(1500, 6);
  expect(calls).toEqual([1, 5]);
});

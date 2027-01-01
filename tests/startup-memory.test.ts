import { expect, test } from "bun:test";
import type { HolidayId } from "../src/lib/seasonal-calendar";
import { nextHolidayChange } from "../src/lib/startup-memory";

const newYear = (date: Date): HolidayId | null =>
  date.getMonth() === 0 && date.getDate() <= 2 ? "new-year" : null;

test("a start view with seasonal decoration ends at the next midnight", () => {
  const next = (...now: [number, number, number, number]) =>
    nextHolidayChange(new Date(...now), newYear);
  expect(next(2027, 0, 1, 15)).toBe(new Date(2027, 0, 2).getTime());
  expect(next(2027, 0, 2, 23)).toBe(new Date(2027, 0, 3).getTime());
  expect(next(2027, 0, 3, 9)).toBe(new Date(2028, 0, 1).getTime());
  expect(nextHolidayChange(new Date(2027, 5, 1), () => null)).toBeNull();
});

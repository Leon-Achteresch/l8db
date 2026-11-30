import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { DateInput } from "../src/components/date-input";
import { parseDateInputText, readDateInput } from "../src/lib/date-input";

const browserWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
beforeAll(() => {
  Reflect.deleteProperty(globalThis, "window");
});
afterAll(() => {
  if (browserWindow) Object.defineProperty(globalThis, "window", browserWindow);
});

describe("parseDateInputText", () => {
  test("accepts German and ISO input and returns the native value format", () => {
    expect(parseDateInputText("15.11.2026", "date")).toBe("2026-11-15");
    expect(parseDateInputText("1.2.2026", "date")).toBe("2026-02-01");
    expect(parseDateInputText("2026-11-15", "date")).toBe("2026-11-15");
    expect(parseDateInputText("15.11.2026 09:30", "datetime-local")).toBe("2026-11-15T09:30");
    expect(parseDateInputText("2026-11-15T09:30", "datetime-local")).toBe("2026-11-15T09:30");
    expect(parseDateInputText("9:05", "time")).toBe("09:05");
    expect(parseDateInputText("  ", "date")).toBe("");
  });

  test("ignores incomplete or impossible input while typing", () => {
    for (const text of ["15.11.202", "15.11.", "30.02.2026", "32.01.2026", "2026-13-01"])
      expect(parseDateInputText(text, "date")).toBeNull();
    expect(parseDateInputText("15.11.2026 9:5", "datetime-local")).toBeNull();
    expect(parseDateInputText("24:00", "time")).toBeNull();
  });

  test("reads stored values with seconds", () => {
    expect(readDateInput("2026-11-15T09:30:00", "datetime-local")?.getMinutes()).toBe(30);
    expect(readDateInput("heute", "date")).toBeUndefined();
  });
});

test("200 date fields render as text inputs without a mounted calendar", () => {
  const values = Array.from(
    { length: 200 },
    (_, i) =>
      `2026-${String((i % 12) + 1).padStart(2, "0")}-15T10:${String(i % 60).padStart(2, "0")}`,
  );
  const times: number[] = [];
  let html = "";
  for (let run = 0; run < 12; run++) {
    const start = performance.now();
    html = renderToStaticMarkup(
      <div>
        {values.map((value) => (
          <DateInput key={value} type="datetime-local" value={value} onValueChange={() => {}} />
        ))}
      </div>,
    );
    times.push(performance.now() - start);
  }
  times.sort((a, b) => a - b);
  const median = times[6];
  const p95 = times[11];
  console.log(
    `DateInput x200: median ${median.toFixed(2)} ms, p95 ${p95.toFixed(2)} ms, ${html.length} B`,
  );
  expect(html).not.toMatch(/type="(date|datetime-local|time)"/);
  expect(html).not.toContain("rdp-");
  expect(html).toContain('value="15.01.2026 10:00"');
  expect(html.length).toBeLessThan(200 * 2_000);
  expect(median).toBeLessThan(40);
  expect(p95).toBeLessThan(120);
});

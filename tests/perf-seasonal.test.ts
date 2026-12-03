import { expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { SantaSleigh } from "@/components/seasonal/santa-sleigh";
import { StringLights } from "@/components/seasonal/string-lights";
import { endSpiderVisit, useSeasonalStore } from "@/lib/seasonal";
import { HOLIDAYS, holidayForDate, isAdventSunday } from "@/lib/seasonal-calendar";
import { seasonalQuip } from "@/lib/seasonal-quip";
import { spiderQuip } from "@/lib/spider-quip";

const EVENING = new Date(2026, 9, 28, 19, 40);

function percentile(values: number[], p: number) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))];
}

function table(rowCount: number, columnCount: number) {
  const columns = Array.from({ length: columnCount }, (_, index) =>
    index === 0 ? "id" : index === 5 ? "deleted_at" : `col_${index}`,
  );
  const pool = Array.from({ length: 64 }, (_, row) =>
    Object.fromEntries(columns.map((column, index) => [column, (row + index) % 4 ? row : null])),
  );
  return { columns, rows: Array.from({ length: rowCount }, (_, index) => pool[index % 64]) };
}

function measure(columns: string[], rows: Record<string, unknown>[], runs = 300) {
  const durations: number[] = [];
  for (let run = 0; run < runs; run++) {
    const start = performance.now();
    spiderQuip(columns, rows, run / runs, EVENING);
    durations.push(performance.now() - start);
  }
  return { median: percentile(durations, 0.5), p95: percentile(durations, 0.95) };
}

test("Spinnenspruch liest nur eine begrenzte Stichprobe großer Ergebnisse", () => {
  const huge = table(1_000_000, 2_000);
  let highestRow = -1;
  const guarded = new Proxy(huge.rows, {
    get(target, key, receiver) {
      if (typeof key === "string" && /^\d+$/.test(key))
        highestRow = Math.max(highestRow, Number(key));
      return Reflect.get(target, key, receiver);
    },
  });
  spiderQuip(huge.columns, guarded, 0.5, EVENING);
  expect(highestRow).toBe(99);
});

test("Spinnenspruch bleibt bei 1 Mio. Zeilen × 2.000 Spalten unter einer Millisekunde", () => {
  const small = table(1_000, 30);
  const huge = table(1_000_000, 2_000);
  measure(huge.columns, huge.rows, 30);
  const base = measure(small.columns, small.rows);
  const large = measure(huge.columns, huge.rows);
  console.log(
    `seasonal-spider-quip: 1k×30 median ${base.median.toFixed(3)} ms p95 ${base.p95.toFixed(3)} ms; 1M×2000 median ${large.median.toFixed(3)} ms p95 ${large.p95.toFixed(3)} ms`,
  );
  expect(large.p95).toBeLessThan(1);
  expect(large.median).toBeLessThan(0.5);
});

test("19 Feiertage bleiben auch bei einer Million Zeilen konstant und behalten keine Ergebnisdaten", () => {
  const huge = table(1_000_000, 2_000);
  let reads = 0;
  const guarded = new Proxy(huge.rows, {
    get(target, key, receiver) {
      if (typeof key === "string" && /^\d+$/.test(key)) reads++;
      return Reflect.get(target, key, receiver);
    },
  });
  const durations: number[] = [];
  const months = Array.from({ length: 12 }, (_, month) => new Date(2026, month, 1));
  for (let run = 0; run < 300; run++) {
    const start = performance.now();
    for (const date of months) holidayForDate(date);
    for (const holiday of HOLIDAYS) seasonalQuip(holiday.id, huge.columns, guarded, 0.75, EVENING);
    durations.push(performance.now() - start);
  }
  const median = percentile(durations, 0.5);
  const p95 = percentile(durations, 0.95);
  console.log(
    `seasonal-calendar: 19 guests × 1M×2000 + 12 dates; median ${median.toFixed(3)} ms, p95 ${p95.toFixed(3)} ms; ${reads / 300} sampled rows per run`,
  );
  expect(reads / 300).toBe(100);
  expect(median).toBeLessThan(0.5);
  expect(p95).toBeLessThan(1);
});

test("Lichterkette und Schlitten bleiben bei jeder Fensterbreite klein und schnell gerendert", () => {
  useSeasonalStore.setState({
    preview: true,
    visit: { id: 1, x: 0, top: 0, y: 0, quip: "", holiday: "advent" },
  });
  const render = (element: Parameters<typeof renderToStaticMarkup>[0], runs = 200) => {
    const durations: number[] = [];
    let markup = "";
    for (let run = 0; run < runs; run++) {
      const start = performance.now();
      markup = renderToStaticMarkup(element);
      durations.push(performance.now() - start);
    }
    return {
      nodes: markup.match(/<[a-z]/g)?.length ?? 0,
      bytes: markup.length,
      median: percentile(durations, 0.5),
      p95: percentile(durations, 0.95),
    };
  };
  const shim = window as unknown as Record<string, unknown>;
  const saved = { ...shim };
  Object.assign(shim, { addEventListener() {}, removeEventListener() {}, innerHeight: 900 });
  try {
    const lights = render(createElement(StringLights));
    const widths = [640, 1440, 3840].map((width) => {
      shim.innerWidth = width;
      return render(createElement(SantaSleigh, { onDone: () => {} }), 100);
    });
    const sleigh = widths[1];
    const sundays = performance.now();
    let found = 0;
    for (let year = 1800; year < 2200; year++)
      for (let day = 1; day <= 61; day++) if (isAdventSunday(new Date(year, 10, day))) found++;
    const calendarMs = performance.now() - sundays;
    console.log(
      `seasonal advent: lights ${lights.nodes} nodes/${lights.bytes} B median ${lights.median.toFixed(3)} ms p95 ${lights.p95.toFixed(3)} ms; sleigh ${sleigh.nodes} nodes/${sleigh.bytes} B median ${sleigh.median.toFixed(3)} ms p95 ${sleigh.p95.toFixed(3)} ms; 400 Jahre Adventssonntage ${calendarMs.toFixed(1)} ms`,
    );
    expect(lights.nodes).toBeLessThanOrEqual(40);
    expect(lights.bytes).toBeLessThan(64_000);
    expect(lights.median).toBeLessThan(1);
    expect(lights.p95).toBeLessThan(3);
    expect(new Set(widths.map((width) => width.nodes)).size).toBe(1);
    expect(sleigh.nodes).toBeLessThan(90);
    expect(sleigh.median).toBeLessThan(1);
    expect(sleigh.p95).toBeLessThan(3);
    expect(found).toBe(400 * 4);
    expect(calendarMs).toBeLessThan(50);
  } finally {
    for (const key of Object.keys(shim)) if (!(key in saved)) delete shim[key];
    endSpiderVisit();
  }
});

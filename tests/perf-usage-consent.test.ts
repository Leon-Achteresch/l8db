import { expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { measureScenario, reportScenario } from "../scripts/performance-report";
import { TelemetryExampleList } from "../src/features/usage-consent/telemetry-example-list";
import type { TelemetrySample } from "../src/lib/telemetry-example";

const ROWS = 60;
const ATTRIBUTES = 9;
const SAMPLES: TelemetrySample[] = Array.from({ length: ROWS }, (_, index) => ({
  name: `l8db.metric.${index}`,
  value: index * 13.37,
  unit: (["millisecond", "megabyte", "percent", "none"] as const)[index % 4],
  attributes: Object.fromEntries(
    Array.from({ length: ATTRIBUTES }, (_, key) => [`attribute${key}`, `value-${index}-${key}`]),
  ),
  live: index % 3 === 0,
}));

const elementCount = (markup: string) => markup.match(/<[a-z]/g)?.length ?? 0;

test("telemetry example renders 60 samples within budget and keeps the collapsed DOM small", async () => {
  let expanded = "";
  let collapsed = "";
  const expandedRender = await measureScenario(() => {
    expanded = renderToStaticMarkup(
      createElement(TelemetryExampleList, { samples: SAMPLES, defaultExpanded: true }),
    );
  }, 40);
  const collapsedRender = await measureScenario(() => {
    collapsed = renderToStaticMarkup(createElement(TelemetryExampleList, { samples: SAMPLES }));
  }, 40);
  const perRow = 7 + ATTRIBUTES * 2;
  const expandedElements = elementCount(expanded);
  const collapsedElements = elementCount(collapsed);
  await reportScenario("usage-consent-example", {
    samples: ROWS,
    attributesPerSample: ATTRIBUTES,
    expandedElements,
    collapsedElements,
    expandedRender,
    collapsedRender,
  });
  expect(expanded.match(/data-telemetry-sample=/g)).toHaveLength(ROWS);
  expect(collapsed.match(/data-telemetry-sample=/g)).toHaveLength(4);
  expect(expandedElements).toBeLessThanOrEqual(ROWS * perRow + 20);
  expect(collapsedElements).toBeLessThanOrEqual(4 * perRow + 20);
  expect(expandedRender.medianMs).toBeLessThan(25);
  expect(expandedRender.p95Ms).toBeLessThan(80);
  expect(collapsedRender.medianMs).toBeLessThan(6);
  expect(collapsedRender.p95Ms).toBeLessThan(40);
});

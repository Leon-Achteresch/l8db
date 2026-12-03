import { expect, test } from "bun:test";
import { fileLabel, parseDashboard, serializeDashboard } from "../src/lib/dashboard-file";
import type { Dashboard } from "../src/lib/dashboards";

const dashboard: Dashboard = {
  id: "local-id",
  connectionId: "conn-1",
  database: "app",
  name: "Sales",
  datasets: [],
  widgets: [],
  refreshSec: 60,
  locked: true,
  createdAt: 123,
  filePath: "/repo/sales.json",
  fileStamp: "1:2",
};

test("serialize strips machine-local fields", () => {
  const written = JSON.parse(serializeDashboard(dashboard));
  expect(written).toEqual({
    name: "Sales",
    datasets: [],
    widgets: [],
    refreshSec: 60,
    locked: true,
  });
});

test("roundtrip", () => {
  expect(parseDashboard(serializeDashboard(dashboard)).name).toBe("Sales");
});

test("imported refresh intervals follow the MCP limits", () => {
  const refresh = (refreshSec: unknown) =>
    parseDashboard(JSON.stringify({ ...dashboard, refreshSec })).refreshSec;
  expect(refresh(60)).toBe(60);
  expect(refresh(0.05)).toBe(0);
  expect(refresh(5)).toBe(0);
  expect(refresh(100_000)).toBe(0);
  expect(refresh("30")).toBe(0);
});

test("dashboard files preserve free CSS and its enabled state", () => {
  const design = {
    css: ":root { --dash-color-1: #f0f; } @media (width > 800px) { .dashboard-widget { border-radius: 20px; } }",
    enabled: false,
  };
  expect(parseDashboard(serializeDashboard({ ...dashboard, design })).design).toEqual(design);
  expect(() =>
    parseDashboard(JSON.stringify({ ...dashboard, design: { css: 1, enabled: true } })),
  ).toThrow();
});

test("rejects foreign json", () => {
  expect(() => parseDashboard('{"name":"x"}')).toThrow();
});

test("fileLabel handles both separators", () => {
  expect(fileLabel("/mnt/share/a.json")).toBe("a.json");
  expect(fileLabel("\\\\srv\\share\\a.json")).toBe("a.json");
});

test("rejects malformed widgets, datasets and variables", () => {
  const widget = {
    id: "w1",
    chart: "bars",
    datasetId: null,
    title: "",
    period: "all",
    x: 0,
    y: 0,
    w: 4,
    h: 3,
  };
  const file = (patch: object) =>
    JSON.stringify({ name: "X", datasets: [], widgets: [], ...patch });
  expect(parseDashboard(file({ widgets: [widget] })).widgets).toHaveLength(1);
  for (const broken of [
    { widgets: [null] },
    { widgets: [{}] },
    { widgets: ["abc"] },
    { widgets: [{ ...widget, chart: "nope" }] },
    { widgets: [{ ...widget, x: undefined }] },
    { widgets: [{ ...widget, options: "x" }] },
    { datasets: [null] },
    { variables: [null] },
    { variables: "x" },
  ])
    expect(() => parseDashboard(file(broken))).toThrow("Ungültiges Dashboard-Format");
});

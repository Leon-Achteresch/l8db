import { expect, mock, test } from "bun:test";
import type { SortingState } from "@tanstack/react-table";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

mock.module("@tauri-apps/api/core", () => ({
  transformCallback: () => 1,
  Channel: class {
    onmessage = () => {};
  },
  invoke: async () => [],
}));

const settings = await import("@/lib/settings");
mock.module("@/lib/settings", () => ({
  ...settings,
  useSettingsStore: Object.assign(
    (selector: (state: ReturnType<typeof settings.useSettingsStore.getState>) => unknown) =>
      selector(settings.useSettingsStore.getState()),
    settings.useSettingsStore,
  ),
}));

const { formatOrderBy, orderByStart, parseOrderBy, splitFilterOrderBy } = await import(
  "@/lib/filter-order-by"
);
const { FilterOmnibar } = await import("@/features/table/filter-bar/filter-omnibar");
const { FilterPillBar } = await import("@/features/table/filter-bar/filter-pill-bar");
const { TableFilterPanel } = await import("@/features/table/table-filter-panel");
const { FALLBACK_PROVIDERS, useProvidersStore } = await import("@/lib/providers");
const { useConnectionsStore } = await import("@/lib/connections");
const { DEFAULT_SETTINGS, useSettingsStore } = settings;
const { SETTINGS_CATALOG } = await import("@/lib/settings-catalog");
const { NEW_FEATURES } = await import("@/lib/new-features");

useProvidersStore.setState({ providers: FALLBACK_PROVIDERS, loaded: true });
useConnectionsStore.setState({
  activeId: "order",
  connections: [
    {
      id: "order",
      name: "order",
      kind: "postgres",
      connectionString: "postgresql://localhost/order",
      sslMode: "disable",
    },
  ],
});

const COLUMNS = ["id", "status", "ORDER_TOTAL", "Created At", 'say "hi"', "größe", "ref", "REF"];
const ok = (sorting: SortingState) => ({ sorting });
const enable = (value: boolean) => useSettingsStore.getState().setFilterBarOrderBy(value);

test("die Einstellung ist standardmäßig aus, auffindbar und wird mit der Darstellung zurückgesetzt", () => {
  expect(DEFAULT_SETTINGS.filterBarOrderBy).toBe(false);
  expect(useSettingsStore.getState().filterBarOrderBy).toBe(false);
  enable(true);
  expect(useSettingsStore.getState().filterBarOrderBy).toBe(true);
  useSettingsStore.getState().resetAppearance();
  expect(useSettingsStore.getState().filterBarOrderBy).toBe(false);
  const entry = SETTINGS_CATALOG.find((item) => item.id === "filter-bar-order-by");
  expect(entry?.key).toBe("filterBarOrderBy");
  expect(entry?.tabId).toBe("appearance");
  expect(entry?.keywords).toContain("order by");
  expect(NEW_FEATURES["settings.appearance.filter-order-by"]).toBeDefined();
});

test("ORDER BY liest eine Spalte mit optionaler Richtung", () => {
  expect(parseOrderBy("", COLUMNS)).toEqual(ok([]));
  expect(parseOrderBy("   ", COLUMNS)).toEqual(ok([]));
  expect(parseOrderBy("ORDER BY", COLUMNS)).toEqual(ok([]));
  expect(parseOrderBy("status", COLUMNS)).toEqual(ok([{ id: "status", desc: false }]));
  expect(parseOrderBy("status asc", COLUMNS)).toEqual(ok([{ id: "status", desc: false }]));
  expect(parseOrderBy(" status   DESC ", COLUMNS)).toEqual(ok([{ id: "status", desc: true }]));
  expect(parseOrderBy("order by status desc;", COLUMNS)).toEqual(
    ok([{ id: "status", desc: true }]),
  );
  expect(parseOrderBy("ORDER  BY\nstatus\nDESC", COLUMNS)).toEqual(
    ok([{ id: "status", desc: true }]),
  );
  expect(parseOrderBy("order_total DESC", COLUMNS)).toEqual(
    ok([{ id: "ORDER_TOTAL", desc: true }]),
  );
  expect(parseOrderBy("GRÖSSE", COLUMNS)).toEqual(
    expect.objectContaining({ error: expect.any(String) }),
  );
  expect(parseOrderBy("Größe desc", COLUMNS)).toEqual(ok([{ id: "größe", desc: true }]));
});

test("Groß- und Kleinschreibung: exakt zuerst, mehrdeutig ist ein Fehler, Anführungszeichen sind exakt", () => {
  expect(parseOrderBy("ref", COLUMNS)).toEqual(ok([{ id: "ref", desc: false }]));
  expect(parseOrderBy("REF", COLUMNS)).toEqual(ok([{ id: "REF", desc: false }]));
  expect(parseOrderBy("Ref", COLUMNS)).toEqual({ error: "Spalte „Ref“ gibt es nicht." });
  expect(parseOrderBy('"REF" DESC', COLUMNS)).toEqual(ok([{ id: "REF", desc: true }]));
  expect(parseOrderBy('"Status"', COLUMNS)).toEqual({ error: 'Spalte „"Status"“ gibt es nicht.' });
  expect(parseOrderBy('"Created At" desc', COLUMNS)).toEqual(
    ok([{ id: "Created At", desc: true }]),
  );
  expect(parseOrderBy('"say ""hi"""', COLUMNS)).toEqual(ok([{ id: 'say "hi"', desc: false }]));
  expect(parseOrderBy("`Created At` DESC", COLUMNS)).toEqual(
    ok([{ id: "Created At", desc: true }]),
  );
  expect(parseOrderBy("[Created At]", COLUMNS)).toEqual(ok([{ id: "Created At", desc: false }]));
});

test("ungültige Eingaben melden einen Fehler statt still etwas anderes zu sortieren", () => {
  const error = (text: string) => {
    const result = parseOrderBy(text, COLUMNS);
    expect("error" in result ? result.error : "").not.toBe("");
    return "error" in result ? result.error : "";
  };
  expect(error("status, id")).toContain("eine Spalte");
  expect(error("status DESC, id ASC")).toContain("eine Spalte");
  expect(error("lower(status)")).toContain("ASC oder DESC");
  expect(error("status DESC NULLS LAST")).toContain("ASC oder DESC");
  expect(error("status sideways")).toContain("ASC oder DESC");
  expect(error("1")).toContain("ASC oder DESC");
  expect(error("status; DROP TABLE x")).toContain("ASC oder DESC");
  expect(error("nope DESC")).toBe("Spalte „nope“ gibt es nicht.");
  expect(parseOrderBy("status", [])).toEqual({ error: "Spalte „status“ gibt es nicht." });
  expect(parseOrderBy("status", COLUMNS, ["id"])).toEqual({
    error: "Nach „status“ lässt sich nicht sortieren.",
  });
  expect(parseOrderBy("id desc", COLUMNS, ["id"])).toEqual(ok([{ id: "id", desc: true }]));
});

test("die Anzeige der Sortierung lässt sich verlustfrei wieder einlesen", () => {
  expect(formatOrderBy(undefined)).toBe("");
  expect(formatOrderBy([])).toBe("");
  expect(formatOrderBy([{ id: "status", desc: false }])).toBe("status ASC");
  expect(formatOrderBy([{ id: "ORDER_TOTAL", desc: true }])).toBe("ORDER_TOTAL DESC");
  expect(formatOrderBy([{ id: "Created At", desc: true }])).toBe('"Created At" DESC');
  for (const id of COLUMNS)
    for (const desc of [false, true])
      expect(parseOrderBy(formatOrderBy([{ id, desc }]), COLUMNS)).toEqual(ok([{ id, desc }]));
});

test("ORDER BY im SQL-Filter wird wie im Backend nur auf oberster Ebene erkannt", () => {
  expect(splitFilterOrderBy("status = 'x' ORDER BY id DESC")).toEqual({
    where: "status = 'x'",
    order: "id DESC",
  });
  expect(splitFilterOrderBy("order  BY a")).toEqual({ where: "", order: "a" });
  expect(splitFilterOrderBy("a = 1\nAND b = 2\nORDER BY CTIME desc")).toEqual({
    where: "a = 1\nAND b = 2",
    order: "CTIME desc",
  });
  expect(splitFilterOrderBy("n = 'it''s' ORDER BY ä")).toEqual({
    where: "n = 'it''s'",
    order: "ä",
  });
  expect(splitFilterOrderBy("a = 1 ORDER BY")).toEqual({ where: "a = 1", order: "" });
  for (const kept of [
    "a = 'x ORDER BY y'",
    '"ORDER BY" = 1',
    "r = (SELECT MAX(r) OVER (ORDER BY c) FROM d)",
    "a = 1 -- ORDER BY b",
    "a = 1 /* ORDER BY b */",
    "reorder by_x = 1",
    "border BY = 1",
    "a = 1 /*",
    "a = 'open",
    "a = `x ORDER BY y`",
    "orderby = 1",
  ]) {
    expect(splitFilterOrderBy(kept)).toEqual({ where: kept, order: null });
    expect(orderByStart(kept)).toBe(-1);
  }
});

const barProps = (stateKey: string, sorting: SortingState, sortableColumns?: string[]) => ({
  stateKey,
  columns: ["id", "status", "tokens"],
  activeFilter: "",
  onApply: () => {},
  sort: { sorting, sortableColumns, onChange: () => {} },
});
const bars = [
  ["omnibar", FilterOmnibar],
  ["pills", FilterPillBar],
  ["classic", TableFilterPanel],
] as const;

test("alle Filterleisten zeigen das Feld nur mit Einstellung und ersetzen dann den Sortierknopf", () => {
  useSettingsStore.getState().setFilterBarSorting(true);
  try {
    for (const [name, bar] of bars) {
      enable(false);
      const off = renderToStaticMarkup(
        createElement(bar, barProps(`${name}-off`, [{ id: "status", desc: true }])),
      );
      expect(off).not.toContain("data-order-by");
      expect(off).toContain('data-filter-token="sort"');

      enable(true);
      const on = renderToStaticMarkup(
        createElement(bar, barProps(`${name}-on`, [{ id: "status", desc: true }])),
      );
      expect(on).toContain("data-order-by");
      expect(on).toContain("ORDER BY");
      expect(on).not.toContain('data-filter-token="sort"');

      const unsorted = renderToStaticMarkup(createElement(bar, barProps(`${name}-none`, [])));
      expect(unsorted).toContain("data-order-by");

      const withoutSort = renderToStaticMarkup(
        createElement(bar, { ...barProps(`${name}-nosort`, []), sort: undefined }),
      );
      expect(withoutSort).not.toContain("data-order-by");
    }
  } finally {
    enable(false);
    useSettingsStore.getState().setFilterBarSorting(false);
  }
});

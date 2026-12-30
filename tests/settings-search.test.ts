import { expect, test } from "bun:test";
import {
  groupSettingHits,
  SETTING_HITS,
  searchSettings,
  titleHighlight,
} from "../src/features/settings/settings-search-results/search-settings";
import { HOTKEY_COMMANDS, useHotkeysStore } from "../src/lib/hotkeys";
import { SETTINGS_BY_ID, SETTINGS_CATALOG } from "../src/lib/settings-catalog";
import { useSettingsViewState } from "../src/lib/settings-view-state";

const first = (query: string) => searchSettings(query)[0]?.id;
const ids = (query: string) => searchSettings(query).map((hit) => hit.id);

test("a title match ranks above matches in keywords and descriptions", () => {
  expect(first("schrift")).toBe("editor-font-family");
  expect(ids("schrift").indexOf("density")).toBeGreaterThan(ids("schrift").indexOf("font-size"));
  expect(first("ki")).toBe("ki");
  expect(first("sidebar")).toBe("sidebar-layout");
});

test("several words, split compounds and filler words still find the setting", () => {
  expect(first("sql schriftgröße")).toBe("font-size");
  expect(first("zeilen limit")).toBe("row-limit");
  expect(first("darkmode")).toBe("theme");
  expect(ids("wie mache ich die schrift größer")).toContain("font-size");
});

test("umlauts can be typed as ae, oe, ue and typos fall back to the closest words", () => {
  expect(ids("schriftgroesse")).toContain("font-size");
  expect(first("schirftgröße")).toBe("font-size");
  expect(first("minmap")).toBe("minimap");
  expect(searchSettings("xyzqwert")).toEqual([]);
});

test("single shortcuts are found by their command, with or without a word like Kürzel", () => {
  expect(first("neue abfrage")).toBe("hotkey:tab.newQuery");
  expect(first("abfarge speichern")).toBe("hotkey:query.save");
  expect(first("tastenkürzel für kopieren")).toBe("hotkey:grid.copy");
  expect(ids("zoom")).toContain("hotkey:view.zoomIn");
  expect(searchSettings("tastenkürzel").filter((hit) => hit.command).length).toBeLessThan(5);
  expect(first("seitenleiste")).toBe("sidebar-layout");
});

test("typed key combinations find the command that is bound to them right now", () => {
  for (const query of ["strg+g", "⌘G", "cmd g"]) expect(first(query)).toBe("hotkey:grid.filter");
  expect(ids("strg umschalt f")).toEqual(["hotkey:settings.search"]);
  expect(first("F2")).toBe("hotkey:query.nextBookmark");
  useHotkeysStore.getState().setOverride("grid.export", "Mod+Alt+Shift+Y");
  try {
    expect(ids("strg+alt+shift+y")).toEqual(["hotkey:grid.export"]);
  } finally {
    useHotkeysStore.getState().setOverride("grid.export", null);
  }
  expect(ids("strg+alt+shift+y")).not.toContain("hotkey:grid.export");
});

test("the modified filter limits hits and keeps the sidebar order without a query", () => {
  const modified = new Set(["production-commit", "easy-mode", "font-size"]);
  expect(searchSettings("", modified).map((hit) => hit.id)).toEqual([
    "easy-mode",
    "font-size",
    "production-commit",
  ]);
  expect(searchSettings("schrift", modified).map((hit) => hit.id)).toEqual(["font-size"]);
});

test("groups keep the best hit first and lose no hit", () => {
  const hits = searchSettings("tab");
  const groups = groupSettingHits(hits);
  expect(groups[0].hits[0]).toBe(hits[0]);
  expect(groups.flatMap((group) => group.hits)).toHaveLength(hits.length);
});

test("only words that occur in the title are highlighted", () => {
  expect(titleHighlight("schrift größer", "Schriftgröße")).toBe("schrift");
  expect(titleHighlight("groesse", "Schriftgröße")).toBe("groesse");
  expect(titleHighlight("dunkel", "Erscheinungsbild")).toBe("");
});

test("every setting is reachable by its title and points to an existing parent", () => {
  for (const setting of SETTINGS_CATALOG) {
    expect(ids(setting.title)).toContain(setting.id);
    if (setting.parentId) expect(SETTINGS_BY_ID.get(setting.parentId)?.tabId).toBe(setting.tabId);
  }
  for (const command of HOTKEY_COMMANDS)
    expect(ids(command.label)).toContain(`hotkey:${command.id}`);
});

test("a new query drops the picked hit, a deep link sets it and ends the search", () => {
  const view = useSettingsViewState.getState();
  view.setCategory("editor", "font-size");
  expect(useSettingsViewState.getState()).toMatchObject({ category: "editor", hit: "font-size" });
  view.setQuery("dunkel");
  expect(useSettingsViewState.getState().hit).toBeNull();
  view.setCategory("data", "row-limit");
  expect(useSettingsViewState.getState()).toMatchObject({ query: "", hit: "row-limit" });
  view.setCategory("general");
  expect(useSettingsViewState.getState().hit).toBeNull();
});

test("searching the whole catalog stays far below one frame per keystroke", () => {
  const queries = ["s", "schrift", "schirftgröße", "wie mache ich die schrift größer", "strg+g"];
  for (const query of queries) searchSettings(query);
  const times: number[] = [];
  for (let run = 0; run < 40; run++)
    for (const query of queries) {
      const start = performance.now();
      searchSettings(query);
      times.push(performance.now() - start);
    }
  times.sort((a, b) => a - b);
  const median = times[times.length >> 1];
  const p95 = times[Math.floor(times.length * 0.95)];
  console.info(
    `settings search: ${SETTING_HITS.size} entries, median ${median.toFixed(2)} ms, p95 ${p95.toFixed(2)} ms`,
  );
  expect(median).toBeLessThan(3);
  expect(p95).toBeLessThan(8);
});

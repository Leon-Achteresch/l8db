import { describe, expect, test } from "bun:test";
import { MCP_TABS } from "../src/features/mcp/mcp-tabs";
import { useSettingsStore } from "../src/lib/settings";
import { flattenTour, MCP_CHAPTERS, TOUR_CHAPTERS, tourProgress } from "../src/lib/tour/chapters";
import {
  clickSelector,
  isWaitMet,
  nextTourPosition,
  prevTourPosition,
  selectorExists,
  shouldSkipStep,
} from "../src/lib/tour/conditions";
import { useTourStore } from "../src/lib/tour/store";

const ALL_STEPS = [...flattenTour(), ...flattenTour(MCP_CHAPTERS)];

describe("tour script", () => {
  test("hat eindeutige Kapitel- und Schritt-IDs", () => {
    const chapterIds = TOUR_CHAPTERS.map((chapter) => chapter.id);
    const stepIds = flattenTour().map((entry) => entry.step.id);
    expect(new Set(chapterIds).size).toBe(chapterIds.length);
    expect(new Set(stepIds).size).toBe(stepIds.length);
    expect(TOUR_CHAPTERS.length).toBeGreaterThanOrEqual(8);
  });

  test("zählt den Fortschritt über Kapitelgrenzen", () => {
    expect(tourProgress(0, 0)).toEqual({ current: 1, total: flattenTour().length });
    const firstLen = TOUR_CHAPTERS[0].steps.length;
    expect(tourProgress(1, 0).current).toBe(firstLen + 1);
  });

  test("gibt beim Speichern den gesamten Editor frei", () => {
    const saveStep = TOUR_CHAPTERS[1].steps.find((step) => step.id === "save-connection");
    expect(saveStep?.target).toBe("[data-tour='connection-editor']");
  });

  test("springt zum nächsten Kapitel nach dem letzten Schritt", () => {
    const last = TOUR_CHAPTERS[0].steps.length - 1;
    expect(nextTourPosition(0, last)).toEqual({ chapterIndex: 1, stepIndex: 0 });
    expect(prevTourPosition(1, 0)).toEqual({ chapterIndex: 0, stepIndex: last });
    expect(prevTourPosition(0, 0)).toBeNull();
    const lastChapter = TOUR_CHAPTERS.length - 1;
    const lastStep = TOUR_CHAPTERS[lastChapter].steps.length - 1;
    expect(nextTourPosition(lastChapter, lastStep)).toBeNull();
  });
});

describe("tour waits", () => {
  test("route-Wartebedingung prüft den Pfad", () => {
    expect(
      isWaitMet({ type: "route", includes: "/tables/" }, 0, false, "/tables/public/users"),
    ).toBe(true);
    expect(isWaitMet({ type: "route", includes: "/tables/" }, 0, false, "/query")).toBe(false);
  });

  test("click-Wartebedingung braucht den Klick", () => {
    expect(isWaitMet({ type: "click", selector: "[data-tour='x']" }, 0, false, "/")).toBe(false);
    expect(isWaitMet({ type: "click", selector: "[data-tour='x']" }, 0, true, "/")).toBe(true);
  });
});

describe("tour skip", () => {
  test("editor-open ist ohne DOM falsch", () => {
    expect(shouldSkipStep("editor-open")).toBe(false);
  });

  test("ohne DOM existiert kein Selektor und kein Klick", () => {
    expect(selectorExists("[data-tour='connection-editor']")).toBe(false);
    expect(clickSelector("[data-tour='connection-add']")).toBe(false);
  });
});

describe("MCP-Einführung", () => {
  const steps = flattenTour(MCP_CHAPTERS).map((entry) => entry.step);

  test("führt durch Server, Datenbank, KI-Programm und alle MCP-Bereiche", () => {
    const waits = steps.filter((step) => step.wait).map((step) => step.id);
    expect(waits).toEqual(["mcp-server", "mcp-add-connection", "mcp-connections", "mcp-clients"]);
    for (const tab of MCP_TABS)
      expect(steps.some((step) => step.route === `/mcp?tab=${tab}`)).toBe(true);
  });

  test("teilt keine IDs mit der Produkttour und zählt eigenständig", () => {
    const ids = [...flattenTour(), ...flattenTour(MCP_CHAPTERS)].map((entry) => entry.step.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const chapter of MCP_CHAPTERS) expect(chapter.id.startsWith("mcp-")).toBe(true);
    const last = MCP_CHAPTERS.length - 1;
    const lastStep = MCP_CHAPTERS[last].steps.length - 1;
    expect(tourProgress(last, lastStep, MCP_CHAPTERS)).toEqual({
      current: steps.length,
      total: steps.length,
    });
    expect(nextTourPosition(last, lastStep, MCP_CHAPTERS)).toBeNull();
    expect(prevTourPosition(1, 0, MCP_CHAPTERS)).toEqual({
      chapterIndex: 0,
      stepIndex: MCP_CHAPTERS[0].steps.length - 1,
    });
  });

  test("Beenden lässt die Produkttour unberührt", () => {
    useSettingsStore.setState({ tourFinished: false });
    useTourStore.setState({ completedChapterIds: ["welcome", "mcp-intro"], autoPilot: true });
    useTourStore.getState().startMcpGuide();
    expect(useTourStore.getState()).toMatchObject({
      active: true,
      track: "mcp",
      mcpGuideSeen: true,
      autoPilot: false,
      completedChapterIds: ["welcome"],
    });
    useTourStore.getState().stop();
    expect(useSettingsStore.getState().tourFinished).toBe(false);
    useTourStore.getState().startFromBeginning();
    expect(useTourStore.getState()).toMatchObject({ track: "app", mcpGuideSeen: true });
    useTourStore.getState().stop();
    expect(useSettingsStore.getState().tourFinished).toBe(true);
  });
});

describe("tour script vollständig", () => {
  test("jeder Schritt hat Titel und Body", () => {
    for (const entry of ALL_STEPS) {
      expect(entry.step.title.trim().length).toBeGreaterThan(0);
      expect(entry.step.body.trim().length).toBeGreaterThan(0);
      expect(entry.step.action.trim().length).toBeGreaterThan(0);
    }
  });

  test("jeder Warte-Schritt erklärt das Warten", () => {
    for (const entry of ALL_STEPS) {
      if (entry.step.wait) expect(entry.step.waitHint?.trim().length).toBeGreaterThan(0);
    }
  });

  test("alle Targets sind data-tour-Selektoren", () => {
    for (const entry of ALL_STEPS) {
      if (entry.step.target) expect(entry.step.target.startsWith("[data-tour=")).toBe(true);
      if (entry.step.autoClick) expect(entry.step.autoClick.startsWith("[data-tour=")).toBe(true);
    }
  });

  test("Info-Schritte ohne Target blockieren nichts", () => {
    const over = ALL_STEPS.filter((entry) => !entry.step.target || entry.step.side === "over");
    expect(over.length).toBeGreaterThan(0);
    for (const entry of over) expect(entry.step.wait?.type).not.toBe("element");
  });
});

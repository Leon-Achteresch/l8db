import { beforeEach, describe, expect, mock, test } from "bun:test";
import { Glob } from "bun";
import { toast } from "sonner";
import "../src/components/ui/sonner";
import { toast as automationToast } from "../src/lib/automation/toast";
import { resultToast } from "../src/lib/result-toast";
import { DEFAULT_SETTINGS, useSettingsStore } from "../src/lib/settings";

mock.module("@tauri-apps/api/core", () => ({ invoke: async () => null }));

const { checkSql } = await import("../src/features/query/query-view/check-sql");

globalThis.requestAnimationFrame ??= (callback: FrameRequestCallback) => {
  callback(0);
  return 0;
};
globalThis.cancelAnimationFrame ??= () => {};

beforeEach(() => {
  useSettingsStore.setState(structuredClone(DEFAULT_SETTINGS));
  toast.dismiss();
});

const active = () => toast.getToasts().filter((entry) => !("dismiss" in entry));

describe("success toasts", () => {
  test("are hidden by default", () => {
    toast.success("Kopiert");
    expect(active()).toHaveLength(0);
  });

  test("with an action stay visible", () => {
    toast.success("Gelöscht", { action: { label: "Rückgängig", onClick: () => {} } });
    expect(active().map((entry) => entry.title)).toContain("Gelöscht");
  });

  test("replacing a loading toast dismisses it", () => {
    const id = toast.loading("Exportiere …");
    toast.success("Exportiert", { id });
    expect(active().some((entry) => entry.id === id)).toBe(false);
  });

  test("show again when enabled", () => {
    useSettingsStore.setState({ successToasts: true });
    toast.success("Gespeichert");
    expect(active().map((entry) => entry.title)).toContain("Gespeichert");
  });

  test("hiding 10k success toasts stays fast and creates none", () => {
    const start = performance.now();
    for (let index = 0; index < 10_000; index++) toast.success(`Kopiert ${index}`);
    expect(performance.now() - start).toBeLessThan(200);
    expect(active()).toHaveLength(0);
  });

  test("results the user asked for stay visible by default", () => {
    resultToast("Fehlerfrei geprüft");
    automationToast.result("Testnachricht gesendet");
    expect(active().map((entry) => entry.title)).toEqual([
      "Fehlerfrei geprüft",
      "Testnachricht gesendet",
    ]);
  });

  test("a passed SQL check reports its result by default", async () => {
    const outcome = await checkSql({
      sql: "select 1",
      selectedSql: "",
      cursorOffset: 0,
      runTarget: "all",
      blankLines: false,
      connection: {
        id: "check",
        name: "Check",
        kind: "postgres",
        connectionString: "postgres://app:pw@localhost:5432/app",
      },
      database: null,
    });
    expect(outcome).toEqual({ status: "ok" });
    expect(active().map((entry) => entry.title)).toEqual([
      "Fehlerfrei geprüft — nichts wurde übernommen.",
    ]);
  });

  test("no check or test verdict goes through the hidden success toast", async () => {
    const verdict =
      /toast\.success\(\s*[`"'][^`"'\n]*(geprüft|valide|Testnachricht|Test-Mail|ist aktuell|Keine [^`"'\n]* gefunden)/i;
    const offenders: string[] = [];
    let files = 0;
    const start = performance.now();
    for await (const path of new Glob("src/**/*.{ts,tsx}").scan(".")) {
      files++;
      if (verdict.test(await Bun.file(path).text())) offenders.push(path);
    }
    expect(files).toBeGreaterThan(1000);
    expect(offenders).toEqual([]);
    expect(performance.now() - start).toBeLessThan(5000);
  });
});

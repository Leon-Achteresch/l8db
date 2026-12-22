import { beforeEach, describe, expect, test } from "bun:test";
import { reportScenario } from "../scripts/performance-report";
import { createEditorKeydown } from "../src/features/query/query-editor-pane/create-editor-keydown";
import {
  activeHotkeyProfile,
  detectHotkeyConflicts,
  functionKeys,
  HOTKEY_PROFILES,
  hotkeyProfileKeys,
  resolveHotkey,
  useHotkeysStore,
  validateHotkeyInput,
} from "../src/lib/hotkeys";
import { reviewScript } from "../src/lib/script-guard";

globalThis.Element ??= class {} as never;

const store = () => useHotkeysStore.getState();

beforeEach(() => useHotkeysStore.setState({ overrides: {} }));

describe("hotkey profiles", () => {
  test("every profile is valid, conflict free and recognised", () => {
    for (const { id, hotkeys } of HOTKEY_PROFILES) {
      expect(detectHotkeyConflicts(hotkeys)).toEqual([]);
      expect(activeHotkeyProfile(hotkeys)).toBe(id);
      for (const hotkey of Object.values(hotkeys))
        expect(validateHotkeyInput(hotkey).valid).toBe(true);
    }
  });

  test("existing users keep F5 and F9 until they pick a profile", () => {
    expect(activeHotkeyProfile({})).toBe("l8db");
    expect(resolveHotkey("query.runScript")).not.toBe("F5");
    expect(resolveHotkey("query.runStatement")).not.toBe("F9");
    store().applyProfile("toad");
    expect(resolveHotkey("query.runScript")).toBe("F5");
    expect(resolveHotkey("query.runStatement")).toBe("F9");
    store().applyProfile("l8db");
    expect(store().overrides).toEqual({});
  });

  test("own keys survive switching, clearing and resetting", () => {
    store().setOverride("query.save", "Mod+Alt+S");
    store().applyProfile("toad");
    store().applyProfile("sqldeveloper");
    expect(resolveHotkey("query.save")).toBe("Mod+Alt+S");
    expect(resolveHotkey("tab.newQuery")).toBe("Mod+T");
    store().setOverride("query.history", "F7");
    expect(activeHotkeyProfile(store().overrides)).toBe("sqldeveloper");
    store().setOverride("query.history", null);
    expect(resolveHotkey("query.history")).toBe("F8");
    store().resetAll();
    expect(store().overrides).toEqual(hotkeyProfileKeys("sqldeveloper"));
  });

  test("function key bar shows the profile", () => {
    const labels = Object.fromEntries(
      functionKeys(hotkeyProfileKeys("toad")).map((key) => [key.key, key.label]),
    );
    expect(labels).toMatchObject({ F4: "Objekt", F5: "Skript", F8: "Verlauf", F9: "Cursor" });
    expect(functionKeys(hotkeyProfileKeys("sqldeveloper"))[3].modifier).toBe("Shift");
  });
});

describe("editor keys", () => {
  const press = (key: string) => {
    const calls: string[] = [];
    const call = (name: string) => () => void calls.push(name);
    createEditorKeydown({
      editor: { trigger: (_: string, id: string) => calls.push(id) } as never,
      setSlotAtCursor: call("slot"),
      gotoSlotLine: call("slotLine"),
      toggleBookmarkAtCursor: call("bookmark"),
      gotoBookmarkLine: call("gotoBookmark"),
      onRun: call("run"),
      onRunSelection: call("selection"),
      onRunStatement: call("statement"),
      onCheck: call("check"),
      onPreview: call("preview"),
      onRunScript: call("script"),
      onExplain: call("explain"),
      onHistory: call("history"),
      onSave: call("save"),
    })({
      key,
      code: key,
      preventDefault: call("prevented"),
      stopPropagation: () => undefined,
    } as unknown as KeyboardEvent);
    return calls.filter((name) => name !== "prevented");
  };

  test("F-keys follow the profile", () => {
    expect([press("F5"), press("F9"), press("F8")]).toEqual([["run"], ["selection"], []]);
    expect(press("F4")).toEqual(["editor.action.revealDefinition"]);
    store().applyProfile("toad");
    expect([press("F5"), press("F9"), press("F8")]).toEqual([
      ["script"],
      ["statement"],
      ["history"],
    ]);
  });
});

describe("F5 guard", () => {
  test("reads run at once, everything else asks", () => {
    const asks = (sql: string, kind = "oracle") => reviewScript(sql, kind).needsConfirmation;
    expect(asks("SELECT * FROM ORDERS;\nSELECT 1 FROM DUAL;")).toBe(false);
    expect(asks("SET PAGESIZE 0 LINESIZE 100\nPROMPT hi\nDESC ORDERS\nSELECT 1 FROM DUAL;")).toBe(
      false,
    );
    for (const sql of [
      "SELECT 1 FROM DUAL;\nUPDATE ORDERS SET TOTAL = 0;",
      "DROP TABLE ORDERS;",
      "BEGIN NULL; END;\n/",
      "COMMIT;",
      "@install.sql",
      "EXEC P_CLEANUP",
      "EXIT COMMIT",
      "SET AUTOCOMMIT ON",
      "HOST ls",
      "SELECT 'offen FROM DUAL",
    ])
      expect([sql, asks(sql)]).toEqual([sql, true]);
    expect(asks("WITH x AS (DELETE FROM orders RETURNING *) SELECT * FROM x", "postgres")).toBe(
      true,
    );
    expect(reviewScript("SELECT 1; DELETE FROM a; DELETE FROM b;", "postgres").writes).toBe(2);
  });
});

test("performance: profile lookup and guard stay cheap", () => {
  const measure = (runs: number, run: () => void) => {
    const times = Array.from({ length: runs }, () => {
      const start = performance.now();
      run();
      return performance.now() - start;
    }).sort((a, b) => a - b);
    return { medianMs: times[runs >> 1], p95Ms: times[Math.floor(runs * 0.95)] };
  };
  const toad = hotkeyProfileKeys("toad");
  const bar = measure(500, () => {
    functionKeys(toad);
    activeHotkeyProfile(toad);
  });
  const script = "SELECT ID, TOTAL FROM ORDERS WHERE ID = 1;\n".repeat(2_000);
  const guard = measure(20, () => reviewScript(script, "oracle"));
  reportScenario("hotkey-profiles", { bar, guard, statements: 2_000 });
  expect(bar.p95Ms).toBeLessThan(5);
  expect(guard.p95Ms).toBeLessThan(250);
});

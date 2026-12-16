import { describe, expect, test } from "bun:test";
import { lazyRead } from "../src/features/query/query-editor-pane/lazy-read";
import {
  createEditorStateSync,
  type EditorStateSnapshot,
} from "../src/features/query/query-view/use-editor-state-sync";

function mockEditor(size: number) {
  const chunks = Array.from({ length: size / 1024 }, (_, i) =>
    `SELECT ${i} FROM ORDERS;`.padEnd(1024, " "),
  );
  let getValueCalls = 0;
  let rangeCalls = 0;
  return {
    edit(index: number, text: string) {
      chunks[index % chunks.length] = text.padEnd(1024, " ");
    },
    getValue() {
      getValueCalls += 1;
      return chunks.join("");
    },
    getValueInRange(start: number, end: number) {
      rangeCalls += 1;
      return chunks.join("").slice(start, end);
    },
    get calls() {
      return { getValueCalls, rangeCalls };
    },
  };
}

describe("Performancebudget: Editor-Synchronisation", () => {
  test("200 schnelle Änderungen an 2 MB lesen den Text nur beim Debounce-Flush", async () => {
    const editor = mockEditor(2 * 1024 * 1024);
    const applied: EditorStateSnapshot[] = [];
    const sync = createEditorStateSync((snapshot) => applied.push(snapshot));
    const start = performance.now();
    for (let edit = 0; edit < 200; edit++) {
      editor.edit(edit * 37, `UPDATE ORDERS SET n = ${edit};`);
      sync.schedule({ tabId: "tab-1", sql: lazyRead(() => editor.getValue()) });
      const from = edit * 10;
      sync.schedule({
        tabId: "tab-1",
        selectedSql: lazyRead(() => editor.getValueInRange(from, from + 500)),
        cursorOffset: from,
      });
    }
    const typing = performance.now() - start;
    expect(editor.calls).toEqual({ getValueCalls: 0, rangeCalls: 0 });
    await Bun.sleep(320);
    expect(editor.calls).toEqual({ getValueCalls: 1, rangeCalls: 1 });
    expect(applied).toHaveLength(1);
    const expected = editor.getValue();
    expect(applied[0].sql).toBe(expected);
    expect(applied[0].selectedSql).toBe(expected.slice(1990, 2490));
    expect(applied[0].cursorOffset).toBe(1990);

    const eager = mockEditor(2 * 1024 * 1024);
    const eagerStart = performance.now();
    for (let edit = 0; edit < 200; edit++) {
      eager.edit(edit * 37, `UPDATE ORDERS SET n = ${edit};`);
      eager.getValue();
    }
    const eagerElapsed = performance.now() - eagerStart;
    console.info(
      `Editor-Sync 200 × 2 MB: lazy ${typing.toFixed(1)} ms (1 getValue), eager ${eagerElapsed.toFixed(1)} ms (200 getValue)`,
    );
    expect(typing).toBeLessThan(50);
  });

  test("expliziter Flush liest genau einmal und liefert den aktuellen Text", () => {
    const editor = mockEditor(256 * 1024);
    const applied: EditorStateSnapshot[] = [];
    const sync = createEditorStateSync((snapshot) => applied.push(snapshot));
    for (let edit = 0; edit < 100; edit++) {
      editor.edit(edit, `SELECT ${edit} FROM SCOTT.ORDERS;`);
      sync.schedule({ tabId: "tab-1", sql: lazyRead(() => editor.getValue()) });
    }
    sync.flush(false);
    const first = editor.getValue();
    for (let edit = 100; edit < 200; edit++) {
      editor.edit(edit, `SELECT ${edit} FROM SCOTT.ORDERS;`);
      sync.schedule({ tabId: "tab-1", sql: lazyRead(() => editor.getValue()) });
    }
    sync.flush(false);
    sync.flush(false);
    expect(editor.calls.getValueCalls).toBe(3);
    expect(applied.map((snapshot) => snapshot.sql)).toEqual([first, editor.getValue()]);
  });

  test("eingefrorener Lesevorgang behält den Stand vor einem Tabwechsel", () => {
    const editor = mockEditor(64 * 1024);
    const applied: EditorStateSnapshot[] = [];
    const sync = createEditorStateSync((snapshot) => applied.push(snapshot));
    editor.edit(0, "SELECT * FROM ORDERS;");
    let reported = "";
    const read = lazyRead(
      () => editor.getValue(),
      (text) => {
        reported = text;
      },
    );
    sync.schedule({ tabId: "tab-a", sql: read });
    const before = read();
    editor.edit(0, "SELECT * FROM SCOTT.EMP;");
    sync.schedule({ tabId: "tab-b", cursorOffset: 0 });
    expect(applied).toEqual([{ tabId: "tab-a", sql: before }]);
    expect(reported).toBe(before);
    expect(before.startsWith("SELECT * FROM ORDERS;")).toBe(true);
    sync.flush(false);
    expect(applied[1]).toEqual({ tabId: "tab-b", cursorOffset: 0 });
  });
});

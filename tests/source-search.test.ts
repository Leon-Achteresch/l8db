import { describe, expect, test } from "bun:test";
import type { SourceMatch } from "@/lib/db";
import {
  centerHit,
  groupSourceHits,
  locateSourceLine,
  markText,
  sourcePattern,
  sourceTarget,
} from "@/lib/source-search";

const US = "\u001f";
const match = (name: string, type: string, lines: [number, string][]): SourceMatch => ({
  schema: "SCOTT",
  name,
  oid: ["SCOTT", name, type.toUpperCase().replace("_", " ")].join(US),
  identity: "",
  object_type: type,
  table_schema: null,
  table: null,
  line: lines[0][0],
  snippet: lines[0][1],
  occurrences: lines.length,
  lines: lines.map(([line, text]) => ({ line, text })),
});

describe("source search", () => {
  test("marks every hit and treats the term literally", () => {
    expect(markText("FROM ORDERS o, orders$x", sourcePattern("orders$"))).toEqual([
      { text: "FROM ORDERS o, ", hit: false },
      { text: "orders$", hit: true },
      { text: "x", hit: false },
    ]);
    expect(markText("a1 b22", sourcePattern("", /\d+/i)).filter((part) => part.hit)).toEqual([
      { text: "1", hit: true },
      { text: "22", hit: true },
    ]);
    expect(markText("abc", sourcePattern("", /x*/))).toEqual([{ text: "abc", hit: false }]);
  });

  test("moves a late hit into view", () => {
    const text = `${"x".repeat(100)}ORDERS`;
    expect(centerHit(text, sourcePattern("orders"))).toBe(`…${"x".repeat(24)}ORDERS`);
    expect(centerHit("FROM ORDERS", sourcePattern("orders"))).toBe("FROM ORDERS");
  });

  test("keeps one row per hit, applies the regex per line and bounds the rows", () => {
    const matches = [
      match("ORDER_API", "package_body", [
        [3, "UPDATE ORDERS"],
        [9, "FROM ORDERS o"],
      ]),
      match("CLEANUP", "procedure", [[5, "DELETE FROM ORDERS"]]),
    ];
    const all = groupSourceHits(matches, undefined, 2);
    expect(all.hits.map((hit) => hit.line)).toEqual([3, 9]);
    expect([all.total, all.objects, all.groups.length]).toEqual([3, 2, 1]);
    const from = groupSourceHits(matches, /from\s+orders/i, 10);
    expect(from.hits.map((hit) => [hit.match.name, hit.line])).toEqual([
      ["ORDER_API", 9],
      ["CLEANUP", 5],
    ]);
  });

  test("finds the line again when the shown definition starts with extra lines", () => {
    const hit = { line: 2, text: "FROM orders" };
    expect(locateSourceLine("SELECT 1\n  FROM orders", hit)).toBe(2);
    expect(locateSourceLine("CREATE VIEW v\nAS\nSELECT 1\n  FROM orders\nFROM orders", hit)).toBe(
      4,
    );
    expect(locateSourceLine("one line", hit)).toBe(1);
  });

  test("opens each object type at the line", () => {
    const at = (type: string, extra: Partial<SourceMatch> = {}) =>
      sourceTarget({ ...match("X", type, [[7, "x"]]), ...extra }, 7);
    expect(at("package_body")).toMatchObject({
      to: "/packages/$schema/$name",
      search: { part: "body", line: 7 },
    });
    expect(at("package")).toMatchObject({ search: { part: "spec", line: 7 } });
    expect(at("procedure").to).toBe("/procedures/$schema/$name");
    expect(at("function").to).toBe("/functions/$schema/$name");
    expect(at("view")).toMatchObject({ to: "/view-editor/$schema/$view", search: { line: 7 } });
    expect(at("trigger", { table_schema: "SCOTT", table: "ORDERS" })).toMatchObject({
      to: "/triggers/$schema/$table/$trigger",
      params: { table: "ORDERS", trigger: "X" },
      search: { line: 7 },
    });
    expect(at("trigger").to).toBe("/functions/$schema/$name");
  });

  test("stays fast with a full answer and a very large package", () => {
    const matches = Array.from({ length: 200 }, (_, object) =>
      match(
        `PKG_${object}`,
        "package_body",
        Array.from({ length: 100 }, (_, line) => [line + 1, `SELECT ${line} FROM ORDERS o`]),
      ),
    );
    const definition = Array.from({ length: 50_000 }, (_, line) => `  l_${line} := ${line};`)
      .concat("  FROM ORDERS o")
      .join("\n");
    const pattern = sourcePattern("orders");
    const samples = Array.from({ length: 20 }, () => {
      const start = performance.now();
      const { hits, total } = groupSourceHits(matches, /from\s+orders/i, 100);
      for (const hit of hits) markText(centerHit(hit.text, pattern), pattern);
      locateSourceLine(definition, { line: 3, text: "FROM ORDERS o" });
      expect([hits.length, total]).toEqual([100, 20_000]);
      return performance.now() - start;
    }).sort((a, b) => a - b);
    console.log("Quelltextsuche 20.000 Fundstellen, 50.000 Zeilen", {
      medianMs: samples[10].toFixed(1),
      p95Ms: samples[18].toFixed(1),
    });
    expect(samples[18]).toBeLessThan(100);
  });
});

import { describe, expect, test } from "bun:test";
import {
  addFavorite,
  favoriteId,
  favoritesFor,
  moveFavorite,
  type ObjectFavorite,
  pinFavorites,
  removeFavorite,
  toggleFavorite,
} from "../src/lib/object-favorites";

function fav(name: string, overrides: Partial<ObjectFavorite> = {}): ObjectFavorite {
  return {
    connectionId: "c1",
    database: "app",
    schema: "public",
    name,
    type: "table",
    addedAt: 1,
    ...overrides,
  };
}

describe("favoriteId", () => {
  test("unterscheidet Verbindung, Datenbank, Schema und Typ", () => {
    const base = fav("kunde");
    expect(favoriteId(base)).not.toBe(favoriteId({ ...base, connectionId: "c2" }));
    expect(favoriteId(base)).not.toBe(favoriteId({ ...base, database: "other" }));
    expect(favoriteId(base)).not.toBe(favoriteId({ ...base, schema: "billing" }));
    expect(favoriteId(base)).not.toBe(favoriteId({ ...base, type: "view" }));
  });
});

describe("Mutationen", () => {
  test("addFavorite ignoriert Duplikate", () => {
    const list = addFavorite([], fav("kunde"));
    expect(addFavorite(list, fav("kunde"))).toHaveLength(1);
  });

  test("toggleFavorite fügt hinzu und entfernt", () => {
    const added = toggleFavorite([], fav("kunde"));
    expect(added).toHaveLength(1);
    expect(toggleFavorite(added, fav("kunde"))).toHaveLength(0);
  });

  test("removeFavorite entfernt nur den Treffer", () => {
    const list = [fav("a"), fav("b")];
    const next = removeFavorite(list, favoriteId(fav("a")));
    expect(next.map((item) => item.name)).toEqual(["b"]);
  });
});

describe("Reihenfolge", () => {
  const list = [fav("a"), fav("x", { connectionId: "c2" }), fav("b"), fav("c")];

  test("moveFavorite tauscht innerhalb derselben Verbindung", () => {
    const next = moveFavorite(list, favoriteId(fav("b")), -1);
    expect(favoritesFor(next, "c1", "app").map((item) => item.name)).toEqual(["b", "a", "c"]);
  });

  test("moveFavorite überspringt andere Objekttypen", () => {
    const mixed = [fav("a"), fav("v", { type: "view" }), fav("b")];
    const next = moveFavorite(mixed, favoriteId(fav("b")), -1);
    expect(next.map((item) => item.name)).toEqual(["b", "v", "a"]);
  });

  test("moveFavorite überschreitet Grenzen nicht", () => {
    expect(moveFavorite(list, favoriteId(fav("a")), -1)).toBe(list);
    expect(moveFavorite(list, favoriteId(fav("c")), 1)).toBe(list);
    expect(moveFavorite(list, "unbekannt", 1)).toBe(list);
  });
});

describe("Anpinnen in der Liste", () => {
  const items = ["a", "b", "c"].map((name) => ({ schema: "public", name }));
  const names = (list: { name: string }[]) => list.map((item) => item.name);

  test("stellt Favoriten in ihrer Reihenfolge ohne Duplikate nach oben", () => {
    expect(names(pinFavorites(items, [fav("c"), fav("b")], []))).toEqual(["c", "b", "a"]);
    expect(pinFavorites(items, [], [])).toBe(items);
  });

  test("zeigt fremde Schemas und lässt gelöschte Tabellen weg", () => {
    const other = fav("rechnung", { schema: "billing" });
    expect(names(pinFavorites(items, [other, fav("weg"), fav("b")], [other]))).toEqual([
      "rechnung",
      "b",
      "a",
      "c",
    ]);
  });

  test("bleibt bei 12.000 Tabellen und 50 Favoriten schnell", () => {
    const many = Array.from({ length: 12_000 }, (_, i) => ({ schema: "public", name: `t${i}` }));
    const pins = Array.from({ length: 50 }, (_, i) => fav(`t${i * 200}`));
    const times = Array.from({ length: 30 }, () => {
      const start = performance.now();
      expect(pinFavorites(many, pins, [])).toHaveLength(many.length);
      return performance.now() - start;
    }).sort((a, b) => a - b);
    console.info("pinFavorites ms", { median: times[15], p95: times[28] });
    expect(times[15]).toBeLessThan(20);
    expect(times[28]).toBeLessThan(50);
  });
});

describe("favoritesFor", () => {
  test("filtert nach Verbindung und Datenbank", () => {
    const list = [fav("a"), fav("b", { database: "other" }), fav("c", { connectionId: "c2" })];
    expect(favoritesFor(list, "c1", "app").map((item) => item.name)).toEqual(["a"]);
    expect(favoritesFor(list, null, "app")).toEqual([]);
    expect(favoritesFor([fav("a", { database: null })], "c1", null).map((i) => i.name)).toEqual([
      "a",
    ]);
  });
});

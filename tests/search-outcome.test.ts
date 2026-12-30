import { expect, test } from "bun:test";
import { createSearchOutcome } from "../src/lib/hooks/use-search-outcome";
import type { SearchResult } from "../src/lib/telemetry";

function fixture(initial = "") {
  const results: SearchResult[] = [];
  return { results, search: createSearchOutcome(initial, (result) => results.push(result)) };
}

test("a search ends once as opened, ai, abandoned or empty", () => {
  const { results, search } = fixture();
  for (const query of ["d", "du", "dun", "dunkel"]) search.update(query, 3);
  expect(results).toEqual([]);
  search.decide("opened");
  search.update("", 0);
  search.update("dunkel", 2);
  search.decide("ai");
  search.update("", 0);
  search.update("dunkel", 2);
  search.update("", 0);
  search.update("dunkel", 2);
  search.update("dunkelx", 0);
  search.decide("opened");
  search.update("dunkelxy", 0);
  search.end();
  search.end();
  expect(results).toEqual(["opened", "ai", "abandoned", "empty"]);
});

test("single letters, an idle field and a query kept from the last visit do not count", () => {
  const { results, search } = fixture("schrift");
  search.update("schrift", 4);
  search.decide("opened");
  search.end();
  search.update("s", 9);
  search.update("", 0);
  search.end();
  expect(results).toEqual([]);
  search.update("schriftart", 0);
  search.update("schrift", 4);
  search.end();
  expect(results).toEqual(["abandoned"]);
});

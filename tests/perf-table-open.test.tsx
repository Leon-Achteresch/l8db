import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { TableDataSkeleton } from "../src/features/table/table-data-skeleton";

test("Tabellen-Platzhalter pulsiert als eine Fläche statt je Zelle", () => {
  const html = renderToStaticMarkup(<TableDataSkeleton />);
  expect(html.match(/data-slot="skeleton"/g)?.length).toBe(64);
  expect(html.match(/animate-pulse/g)?.length).toBe(1);
});

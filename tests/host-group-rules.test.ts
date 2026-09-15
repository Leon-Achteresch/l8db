import { expect, test } from "bun:test";
import { groupByServer, matchesConnectionQuery, suggestHostPattern } from "@/lib/connection-groups";
import type { SavedConnection } from "@/lib/connections";

const c = (id: string, host: string) =>
  ({
    id,
    name: id,
    kind: "postgres",
    sslMode: "disable",
    connectionString: `postgres://u@${host}:5432/db`,
  }) as unknown as SavedConnection;
test("rules", () => {
  const conns = [c("a", "dbsrv01.corp"), c("b", "dbsrv02.corp"), c("d", "other")];
  const groups = groupByServer(conns, [{ id: "r", name: "SRV", pattern: "x*, dbsrv*" }]);
  expect(groups.map((g) => [g.label, g.connections.length])).toEqual([
    ["SRV", 2],
    ["other:5432/db", 1],
  ]);
  expect(suggestHostPattern(conns[0])).toBe("dbsrv*");
});

test("search", () => {
  const connection = c("hr", "dbsrv01.corp");
  expect(matchesConnectionQuery(connection, "HR")).toBe(true);
  expect(matchesConnectionQuery(connection, "dbsrv")).toBe(true);
  expect(matchesConnectionQuery(connection, "missing")).toBe(false);
});

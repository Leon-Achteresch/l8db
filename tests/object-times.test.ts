import { expect, test } from "bun:test";
import {
  formatOracleTimestamp,
  MATVIEW_TYPES,
  objectTimesRows,
  PACKAGE_TYPES,
  TABLE_TYPES,
} from "@/lib/object-times";

const row = (object_type: string, created: string, last_ddl: string, status = "VALID") => ({
  object_type,
  created,
  last_ddl,
  status,
});

test("formats Oracle catalog timestamps and keeps unknown values", () => {
  expect(formatOracleTimestamp("2026-03-04T09:05:59")).toBe("04.03.2026 09:05");
  expect(formatOracleTimestamp("")).toBe("");
});

test("packages list spec before body, single objects stay unlabeled", () => {
  const times = [
    row("PACKAGE BODY", "2026-01-02T10:00:00", "2026-02-03T11:00:00", "INVALID"),
    row("PACKAGE", "2026-01-01T10:00:00", "2026-01-01T10:00:00"),
  ];
  expect(objectTimesRows(times, PACKAGE_TYPES)).toEqual([
    { label: "Spec", created: "01.01.2026 10:00", lastDdl: "01.01.2026 10:00", invalid: false },
    { label: "Body", created: "02.01.2026 10:00", lastDdl: "03.02.2026 11:00", invalid: true },
  ]);
  expect(objectTimesRows([times[1]], PACKAGE_TYPES)[0].label).toBeNull();
});

test("only requested object types are shown", () => {
  const mv = [
    row("MATERIALIZED VIEW", "2026-01-01T00:00:00", "2026-01-05T00:00:00"),
    row("TABLE", "2026-01-01T00:00:00", "2026-01-01T00:00:00"),
  ];
  expect(objectTimesRows(mv, MATVIEW_TYPES).map((r) => r.lastDdl)).toEqual(["05.01.2026 00:00"]);
  expect(objectTimesRows([], TABLE_TYPES)).toEqual([]);
});

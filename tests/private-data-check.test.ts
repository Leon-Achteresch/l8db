import { expect, test } from "bun:test";
import { findPrivateData, parseTerms, scanPatch } from "../scripts/private-data-check.mjs";

const leak = ["172", "30", "9", "8"].join(".");
const terms = parseTerms("# Kommentar\n\nGeheimHost\n");

test("blocks private addresses and listed terms but allows placeholders", () => {
  expect(findPrivateData(`oracle://DEV@${leak}:1521/X`, terms)).toHaveLength(1);
  expect(findPrivateData("SELECT 1 FROM geheimhost.orders", terms)).toHaveLength(1);
  for (const ok of ["10.0.0.5", "192.168.1.20", "172.17.0.2", "192.0.2.10", "10.0.17763.0"])
    expect(findPrivateData(ok, terms)).toEqual([]);
});

test("reports added lines, file names and commit messages without repeating the value", () => {
  const patch = [
    "commit 0123456789abcdef",
    `fix ${leak}`,
    "diff --git a/geheimhost.sql b/geheimhost.sql",
    "--- a/geheimhost.sql",
    "+++ b/geheimhost.sql",
    "@@ -3,2 +7,2 @@",
    `-${leak}`,
    "-old",
    "+clean",
    `+${leak}`,
  ].join("\n");
  const hits = scanPatch(patch, terms);
  expect(hits).toEqual([
    "Commit-Message 012345678: private IP-Adresse",
    "Dateiname: Begriff aus der privaten Sperrliste",
    "geheimhost.sql:8: private IP-Adresse",
  ]);
  expect(hits.join()).not.toContain(leak);
});

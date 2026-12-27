import { expect, test } from "bun:test";
import { toolsetFallback } from "../scripts/cargo";

const toolset = (edition: string, version: string) =>
  `C:\\Program Files (x86)\\Microsoft Visual Studio\\${edition}\\BuildTools\\VC\\Tools\\MSVC\\${version}`;

test("a newest toolset without its libraries falls back to the newest complete one", () => {
  const complete = [toolset("2019", "14.9.30000"), toolset("2022", "14.44.35207")];
  expect(toolsetFallback([...complete, toolset("18", "14.52.37025")], complete)).toBe(complete[1]);
});

test("an incomplete toolset of the same version is avoided too", () => {
  const complete = toolset("2022", "14.44.35207");
  expect(toolsetFallback([toolset("18", "14.44.35207"), complete], [complete])).toBe(complete);
});

test("a complete newest toolset is left to cargo", () => {
  const complete = toolset("18", "14.52.37025");
  expect(toolsetFallback([toolset("2022", "14.44.35207"), complete], [complete])).toBeUndefined();
  expect(toolsetFallback([complete], [complete])).toBeUndefined();
  expect(toolsetFallback([complete], [])).toBeUndefined();
  expect(toolsetFallback([], [])).toBeUndefined();
});

import { expect, test } from "bun:test";
import { Glob } from "bun";

const WRAPPER_RING =
  /((?:has-)?[^\s"'`]*focus-(?:within|visible\]):(?:after:)?)ring-(?:[1-9]|\[\d+px\])(?=[\s"'`])/g;

test("focus rings on wrappers are drawn inside so scroll containers cannot clip them", async () => {
  const outside: string[] = [];
  for await (const path of new Glob("src/**/*.tsx").scan(".")) {
    const source = await Bun.file(path).text();
    for (const match of source.matchAll(WRAPPER_RING)) {
      const before = source.slice(0, match.index).split(/["'`]/).at(-1);
      const after = source.slice(match.index).split(/["'`]/, 1)[0];
      if (!`${before}${after}`.includes(`${match[1]}ring-inset`))
        outside.push(`${path}: ${match[0]}`);
    }
  }
  expect(outside).toEqual([]);
});

test("focused elements draw rings and outlines inside by default", async () => {
  const css = await Bun.file("src/index.css").text();
  expect(css).toMatch(/\n:focus-visible \{\s*--tw-ring-inset: inset;\s*outline-offset: -2px;/);
});

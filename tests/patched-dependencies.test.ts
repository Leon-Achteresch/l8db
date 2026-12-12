import { expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dir, "..");
const manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as {
  patchedDependencies?: Record<string, string>;
};
const lock = readFileSync(join(root, "bun.lock"), "utf8");

test("every patch targets the version the lockfile installs", () => {
  const stale = Object.entries(manifest.patchedDependencies ?? {}).flatMap(([target, file]) => {
    const at = target.lastIndexOf("@");
    const name = target.slice(0, at);
    const installed = lock.match(
      new RegExp(
        `^\\s*"${name.replace(/[/.]/g, "\\$&")}": \\["${name.replace(/[/.]/g, "\\$&")}@([^"]+)"`,
        "m",
      ),
    )?.[1];
    return installed === target.slice(at + 1) && existsSync(join(root, file))
      ? []
      : [`${target} -> installed ${installed ?? "nothing"}`];
  });
  expect(stale).toEqual([]);
});

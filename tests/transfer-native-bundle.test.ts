import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { bundlePath, sourceHash } from "../scripts/build-transfer-native";

test("transfer_native.js is built from the current TypeScript sources", () => {
  expect(readFileSync(bundlePath, "utf8")).toContain(sourceHash());
});

import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";

const script = readFileSync("scripts/install-windows.ps1", "utf8");
const rust = readFileSync("src-tauri/src/organization.rs", "utf8");

const listed = (name: string) =>
  [...(script.match(new RegExp(`\\$${name} = @\\(([^)]*)\\)`))?.[1] ?? "").matchAll(/'([^']+)'/g)]
    .map((match) => match[1])
    .sort();

const fields = (struct: string) =>
  [
    ...(rust.match(new RegExp(`pub struct ${struct} \\{([^}]*)\\}`))?.[1] ?? "").matchAll(
      /pub (\w+):/g,
    ),
  ]
    .map((match) => match[1].replace(/_(\w)/g, (_, letter: string) => letter.toUpperCase()))
    .sort();

test("install script knows exactly the policy fields the app accepts", () => {
  expect(listed("PolicyKeys")).toEqual(fields("Policy"));
  expect(listed("SettingKeys")).toEqual(fields("ManagedSettings"));
  expect(listed("PolicyKeys").length).toBeGreaterThan(5);
});

test("install script stays ASCII so Windows PowerShell 5.1 reads it without a BOM", () => {
  expect(script.match(/[^\r\n -~]/)).toBeNull();
});

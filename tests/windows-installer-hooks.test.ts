import { afterEach, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const hooks = resolve(import.meta.dir, "../src-tauri/windows/installer-hooks.nsh");
const source = readFileSync(hooks, "utf8");
const preinstall = source.split("!macro NSIS_HOOK_PREINSTALL")[1]?.split("!macroend")[0] ?? "";
const makensis = Bun.which("makensis");
const directories: string[] = [];

afterEach(() => {
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

function define(name: string) {
  return Number(source.match(new RegExp(`!define ${name} (\\d+)`))?.[1]);
}

test("update installer waits for every l8db process and offers a retry instead of aborting silently", () => {
  expect(preinstall).toContain("$$_.ExecutablePath -eq $$env:L8DB_INSTALLED_EXE");
  expect(preinstall).toContain("!insertmacro L8dbCheckRunning");
  expect(source).toContain("RSTRTMGR::RmGetList");
  expect(source).toContain("RmRebootReasonPermissionDenied");
  expect(define("L8DB_CLOSE_POLLS") * define("L8DB_CLOSE_POLL_MS")).toBeLessThanOrEqual(15000);
  expect(preinstall).toMatch(
    /MessageBox MB_RETRYCANCEL[^\n]*\/SD IDCANCEL IDRETRY l8db_close_retry/,
  );
  expect(preinstall).toMatch(/Abort "[^"]+"/);
  expect(preinstall.indexOf("/ENABLE")).toBeLessThan(preinstall.indexOf("Abort"));
});

test.skipIf(!makensis)(
  "installer hooks compile into a Unicode NSIS installer like Tauri's template",
  () => {
    const directory = mkdtempSync(join(tmpdir(), "l8db-nsis-hooks-"));
    directories.push(directory);
    const script = join(directory, "harness.nsi");
    writeFileSync(
      script,
      [
        "Unicode true",
        "!include LogicLib.nsh",
        "!include FileFunc.nsh",
        '!include "Win\\RestartManager.nsh"',
        `!include "${hooks}"`,
        '!define MAINBINARYNAME "l8db"',
        'Name "l8db"',
        `OutFile "${join(directory, "harness.exe")}"`,
        "RequestExecutionLevel user",
        "Var PassiveMode",
        "Function .onInit",
        "  StrCpy $PassiveMode 1",
        "FunctionEnd",
        "Section Install",
        '  WriteUninstaller "$INSTDIR\\uninstall.exe"',
        "  !insertmacro NSIS_HOOK_PREINSTALL",
        "  !insertmacro NSIS_HOOK_POSTINSTALL",
        "SectionEnd",
        "Section Uninstall",
        "  !insertmacro NSIS_HOOK_POSTUNINSTALL",
        "SectionEnd",
      ].join("\n"),
    );
    const result = spawnSync(makensis as string, ["-INPUTCHARSET", "UTF8", "-WX", "-V2", script], {
      encoding: "utf8",
    });
    expect(result.status, `${result.stdout}\n${result.stderr}`).toBe(0);
  },
);

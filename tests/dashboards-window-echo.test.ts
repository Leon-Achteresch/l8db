import { expect, test } from "bun:test";
import { resolve } from "node:path";

test.each([
  ["dashboards stay consistent between two windows without stale echoes", "dashboards-window-echo"],
  ["the AI files are written by one window only", "mcp-dashboards-window"],
])(
  "%s",
  async (_name, fixture) => {
    const child = Bun.spawn(
      [process.execPath, "test", resolve(import.meta.dir, `fixtures/${fixture}.check.ts`)],
      { stdout: "pipe", stderr: "pipe" },
    );
    const [code, stdout, stderr] = await Promise.all([
      child.exited,
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
    ]);
    expect(code, `${stdout}\n${stderr}`).toBe(0);
  },
  30000,
);

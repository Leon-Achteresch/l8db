import { expect, test } from "bun:test";
import type { McpConnection } from "@/lib/mcp";
import { guideStep } from "@/lib/mcp-guide";

const connections = (exposed: boolean) => [{ exposed }] as McpConnection[];

test("guide resumes at the first unfinished step", () => {
  const ready = { enabled: true, connections: connections(true) };
  expect(guideStep(ready, { registered: false, lastSeen: null })).toBe(0);
  expect(guideStep(ready, { registered: true, lastSeen: null })).toBe(1);
  expect(guideStep(ready, { registered: true, lastSeen: 1 })).toBe(2);
});

test("a paused server or no shared database leads back to the first step", () => {
  const client = { registered: true, lastSeen: 1 };
  expect(guideStep({ enabled: false, connections: connections(true) }, client)).toBe(0);
  expect(guideStep({ enabled: true, connections: connections(false) }, client)).toBe(0);
});

import { expect, mock, test } from "bun:test";

class Channel {
  onmessage: (event: unknown) => void = () => undefined;
}
type Sender = { onmessage: (event: unknown) => void };
let respond: (events: Sender) => unknown = () => undefined;
mock.module("@tauri-apps/api/core", () => ({
  Channel,
  invoke: async (_command: string, args: { events: Sender }) => respond(args.events),
}));
const { aiLearnedRun, aiRun } = await import("../src/lib/db/ai");
const request = { profile: { id: "p", provider: "ollama" } } as Parameters<typeof aiRun>[0];

test("results that arrive after the command returned are still shown", async () => {
  respond = (events) => {
    setTimeout(() => {
      events.onmessage({ kind: "tool", data: { name: "visualize" } });
      events.onmessage({ kind: "metadata", data: { learned: { id: "a" } } });
    }, 30);
    return true;
  };
  const kinds: string[] = [];
  expect(await aiLearnedRun(request, (event) => kinds.push(event.kind))).toBe(true);
  expect(kinds).toEqual(["tool", "metadata"]);
  respond = (events) => {
    events.onmessage({ kind: "status", data: { status: "running" } });
    setTimeout(() => {
      events.onmessage({ kind: "text", data: { delta: "42" } });
      events.onmessage({ kind: "status", data: { status: "idle" } });
    }, 30);
  };
  kinds.length = 0;
  await aiRun(request, (event) => kinds.push(event.kind), false);
  expect(kinds).toEqual(["status", "text", "status"]);
});

test("an unanswered question returns at once", async () => {
  respond = () => false;
  const started = performance.now();
  expect(await aiLearnedRun(request, () => undefined)).toBe(false);
  expect(performance.now() - started).toBeLessThan(500);
});

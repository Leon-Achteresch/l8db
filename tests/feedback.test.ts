import { afterAll, afterEach, beforeEach, expect, mock, test } from "bun:test";

mock.module("@tauri-apps/api/core", () => ({ invoke: async () => "0.25.0" }));

const realFetch = globalThis.fetch;
const sent: { url: string; body: string }[] = [];
let reply: () => Promise<Response> = async () => new Response("{}");
globalThis.fetch = (async (url: string, init: { body: string | Uint8Array }) => {
  sent.push({
    url: String(url),
    body: typeof init.body === "string" ? init.body : new TextDecoder().decode(init.body),
  });
  return reply();
}) as unknown as typeof fetch;

const { feedbackAvailable, sendFeedback } = await import("../src/lib/feedback");
const { useOrganizationStore } = await import("../src/lib/organization-state");
const { useSettingsStore } = await import("../src/lib/settings");
const { trackRoute } = await import("../src/lib/telemetry");
const { addBreadcrumb } = await import("@sentry/browser");

const policy = (usageMetrics: boolean | null) => ({
  policy: {
    path: "",
    managed: usageMetrics !== null,
    organization: "Example",
    support: "",
    settings: { usageMetrics },
    allowAi: true,
    allowExtensions: true,
    allowPersonalSync: true,
    allowMcp: true,
    allowMcpWrites: true,
    allowMaskingChanges: true,
  },
});

beforeEach(() => useOrganizationStore.setState(policy(null)));
afterEach(() => {
  sent.length = 0;
  reply = async () => new Response("{}");
  useOrganizationStore.setState({ policy: null });
  useSettingsStore.setState({ usageMetrics: false });
  trackRoute("/");
});
afterAll(() => {
  globalThis.fetch = realFetch;
});

test("sends exactly the text, the area and the version in one request, without metrics consent", async () => {
  trackRoute("/_app/_workspace/tables/$schema/$table", "/tables/private/customer");
  addBreadcrumb({ category: "tauri.invoke", message: "execute_query private" });
  await sendFeedback("Nicht gefunden: Dunkelmodus", { source: "search-palette" });
  expect(sent).toHaveLength(1);
  expect(sent[0].url).toContain("ingest.de.sentry.io");
  const lines = sent[0].body.split("\n").map((line) => JSON.parse(line));
  expect(lines[1].type).toBe("feedback");
  expect(lines[2]).toMatchObject({
    contexts: { feedback: { message: "Nicht gefunden: Dunkelmodus", source: "search-palette" } },
    tags: { source: "search-palette", route: "tables" },
  });
  expect(lines[0].sdk?.settings?.infer_ip).not.toBe("auto");
  expect(lines[2].request).toBeUndefined();
  expect(lines[2].user).toBeUndefined();
  expect(lines[2].breadcrumbs).toBeUndefined();
  expect(sent[0].body).not.toMatch(/customer|private/);
});

test("reports a refused or lost request instead of claiming success", async () => {
  reply = async () => new Response("{}", { status: 500 });
  await expect(sendFeedback("x", { source: "search-palette" })).rejects.toThrow("nicht gesendet");
  reply = async () => {
    throw new TypeError("offline");
  };
  await expect(sendFeedback("x", { source: "search-palette" })).rejects.toThrow("nicht gesendet");
  reply = () => new Promise(() => undefined);
  await expect(sendFeedback("x", { source: "search-palette" }, 20)).rejects.toThrow(
    "nicht gesendet",
  );
});

test("without a readable policy nothing is sent", async () => {
  useOrganizationStore.setState({ policy: null });
  expect(feedbackAvailable()).toBe(false);
  await expect(sendFeedback("x", { source: "search-palette" })).rejects.toThrow("gesperrt");
  expect(sent).toEqual([]);
});

test("a company policy that turns usage data off also blocks feedback", async () => {
  useOrganizationStore.setState(policy(false));
  expect(feedbackAvailable()).toBe(false);
  await expect(sendFeedback("x", { source: "search-palette" })).rejects.toThrow("gesperrt");
  expect(sent).toEqual([]);
  useOrganizationStore.setState(policy(true));
  useSettingsStore.setState({ usageMetrics: true });
  expect(feedbackAvailable()).toBe(true);
});

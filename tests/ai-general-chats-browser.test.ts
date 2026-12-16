import { expect, test } from "bun:test";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { chromium, type Page, webkit } from "playwright";
import { seedAiWorkspace } from "./fixtures/ai-workspace";
import { serveBuiltApp } from "./fixtures/demo-app";

type Stored = { id: string; connectionId?: unknown; connectionIds: string[]; updatedAt: number };

const legacy = [
  ["chat-perf", "Umsätze perf", "perf", ["perf"], 3_000],
  ["chat-analytics", "Kohorten Analytics", "mentioned", ["mentioned"], 2_000],
  ["chat-none", "Allgemeine Frage", null, [], 1_000],
] as const;

const history = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<Stored[]>((resolve, reject) => {
        const request = indexedDB.open("l8db.ai", 1);
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const all = request.result.transaction("sessions").objectStore("sessions").getAll();
          all.onsuccess = () => {
            request.result.close();
            resolve(all.result);
          };
        };
      }),
  );

async function waitForHistory(page: Page, done: (sessions: Stored[]) => boolean) {
  const deadline = Date.now() + 10_000;
  for (;;) {
    const sessions = await history(page);
    if (done(sessions)) return sessions;
    if (Date.now() > deadline) throw new Error("AI-Verlauf wurde nicht gespeichert");
    await Bun.sleep(100);
  }
}

async function switchTo(page: Page, name: string) {
  const trigger = page.locator('[data-tour="sidebar-connection"]');
  await trigger.click();
  await page
    .getByRole("listbox", { name: "Gespeicherte Verbindungen" })
    .getByText(name, { exact: true })
    .click();
  const password = page.getByRole("dialog").filter({ hasText: "Passwort erforderlich" });
  const active = trigger.filter({ hasText: name });
  await password.or(active).first().waitFor();
  if (await password.isVisible()) {
    await password.getByLabel("Passwort", { exact: true }).fill("fixture");
    await password.getByRole("button", { name: "Verbinden", exact: true }).click();
  }
  await active.waitFor();
}

const enabled = process.env.L8DB_AI_BROWSER ?? process.env.L8DB_PRODUCTION_BROWSER;
test.skipIf(!enabled)(
  "AI chats bound to connections become general chats on startup and survive a connection switch",
  async () => {
    const server = serveBuiltApp();
    const browser = await (enabled === "webkit" ? webkit : chromium).launch();
    try {
      const page = await browser.newPage();
      const errors: string[] = [];
      page.on("pageerror", (error) => errors.push(error.message));
      const consent = page.getByRole("alertdialog").filter({ hasText: "freigeben?" });
      await page.addLocatorHandler(consent, () =>
        consent.getByRole("button", { name: "Erlauben", exact: true }).click(),
      );
      await seedAiWorkspace(page);
      await page.goto(`http://localhost:${server.port}/third-party-licenses.txt`);
      await page.evaluate(
        (sessions) =>
          new Promise<void>((resolve, reject) => {
            const request = indexedDB.open("l8db.ai", 1);
            request.onupgradeneeded = () =>
              request.result.createObjectStore("sessions", { keyPath: "id" });
            request.onerror = () => reject(request.error);
            request.onsuccess = () => {
              const transaction = request.result.transaction("sessions", "readwrite");
              for (const [id, title, connectionId, connectionIds, updatedAt] of sessions)
                transaction.objectStore("sessions").put({
                  id,
                  title,
                  profileId: "codex",
                  nativeId: null,
                  cwd: "/tmp/ai-fixture",
                  connectionId,
                  connectionIds,
                  updatedAt,
                  messages: [
                    { id: `${id}-q`, role: "user", text: `Frage ${title}` },
                    {
                      id: `${id}-a`,
                      parentId: `${id}-q`,
                      role: "assistant",
                      text: `Antwort ${title}`,
                    },
                  ],
                  leafId: `${id}-a`,
                });
              transaction.oncomplete = () => {
                request.result.close();
                resolve();
              };
              transaction.onerror = () => reject(transaction.error);
            };
          }),
        legacy as unknown as [string, string, string | null, string[], number][],
      );
      await page.goto(`http://localhost:${server.port}/`);
      await page.getByRole("button", { name: "AI-Arbeitsbereich", exact: true }).click();
      const panel = page.getByRole("complementary", { name: "AI-Arbeitsbereich", exact: true });
      const openHistory = () =>
        panel.getByRole("button", { name: "Gesprächsverlauf", exact: true }).click();
      await openHistory();
      for (const [, title] of legacy)
        await panel.getByRole("button", { name: new RegExp(`^${title}`) }).waitFor();
      const migrated = await waitForHistory(page, (sessions) =>
        sessions.every((entry) => !("connectionId" in entry)),
      );
      expect(
        Object.fromEntries(
          migrated.map((entry) => [entry.id, [entry.connectionIds, entry.updatedAt]]),
        ),
      ).toEqual({
        "chat-perf": [["perf"], 3_001],
        "chat-analytics": [["mentioned"], 2_001],
        "chat-none": [[], 1_001],
      });

      await panel.getByRole("button", { name: /^Kohorten Analytics/ }).click();
      await panel.getByText("Antwort Kohorten Analytics", { exact: true }).waitFor();
      await panel.getByLabel("Nachricht an AI").fill("Was steht im Bericht?");
      await panel.getByRole("button", { name: "Nachricht senden", exact: true }).click();
      await panel.getByText("Drei Prüfpunkte.", { exact: true }).waitFor();
      const request = await page.evaluate(() =>
        (
          window as unknown as {
            aiFixture: { requests: { connections: { id: string }[]; messages: unknown[] }[] };
          }
        ).aiFixture.requests.at(-1),
      );
      expect(request?.connections.map((entry) => entry.id).sort()).toEqual(["mentioned", "perf"]);
      expect(request?.messages).toHaveLength(3);

      await switchTo(page, "Analytics");
      await panel.getByText("Drei Prüfpunkte.", { exact: true }).waitFor();
      await openHistory();
      for (const [, title] of legacy)
        expect(await panel.getByRole("button", { name: new RegExp(`^${title}`) }).count()).toBe(1);
      await page.screenshot({ path: resolve(tmpdir(), "l8db-ai-general-chats.png") });
      await panel.getByRole("button", { name: "Zurück zum Gespräch", exact: true }).click();
      await panel.getByText("Antwort Kohorten Analytics", { exact: true }).waitFor();

      await panel.getByRole("button", { name: "Neues Gespräch", exact: true }).click();
      await panel.getByLabel("Nachricht an AI").fill("Was steht im Bericht?");
      await panel.getByRole("button", { name: "Nachricht senden", exact: true }).click();
      await panel.getByText("Drei Prüfpunkte.", { exact: true }).waitFor();
      const stored = await waitForHistory(page, (sessions) => sessions.length === 4);
      const created = stored.find((entry) => !legacy.some(([id]) => id === entry.id));
      expect(created && "connectionId" in created).toBe(false);
      expect(created?.connectionIds).toEqual(["mentioned"]);

      await switchTo(page, "perf");
      await openHistory();
      await panel.getByRole("button", { name: /^Umsätze perf/ }).waitFor();
      expect(await panel.getByRole("button", { name: /^Was steht im Bericht/ }).count()).toBe(1);
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
      server.stop(true);
    }
  },
  90_000,
);

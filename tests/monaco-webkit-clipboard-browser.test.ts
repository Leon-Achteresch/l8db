import { afterAll, beforeAll, expect, test } from "bun:test";
import { type Browser, webkit } from "playwright";
import { seedSupabaseStudio } from "./fixtures/supabase-studio-mock";

const enabled = Boolean(process.env.L8DB_WEBKIT_CLIPBOARD_BROWSER);
const appUrl = process.env.L8DB_WEBKIT_CLIPBOARD_URL ?? "http://localhost:1420";
let browser: Browser;

type ClipboardWindow = { __rejections: string[]; __clipboardWrites: number };

beforeAll(async () => {
  if (enabled) browser = await webkit.launch();
});

afterAll(async () => {
  await browser?.close();
});

test.skipIf(!enabled)(
  "Klicks nach dem Laden des SQL-Editors lösen in WebKit keine unbehandelte Rejection aus",
  async () => {
    const page = await browser.newPage({ viewport: { width: 1470, height: 831 } });
    page.setDefaultTimeout(20_000);
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await seedSupabaseStudio(page);
    await page.addInitScript(() => {
      localStorage.setItem(
        "l8db.connections",
        JSON.stringify({
          state: {
            connections: [
              {
                id: "acme-db",
                name: "acme-db",
                kind: "postgres",
                connectionString:
                  "postgresql://postgres:secret@db.abcdefghijklmnopqrst.supabase.co:5432/postgres",
                sslMode: "require",
              },
            ],
            activeId: null,
            favoriteServerKeys: [],
            serverOrder: [],
          },
          version: 0,
        }),
      );
      const state = window as unknown as ClipboardWindow;
      state.__rejections = [];
      state.__clipboardWrites = 0;
      Object.defineProperty(navigator.clipboard, "write", {
        configurable: true,
        value: () => {
          state.__clipboardWrites++;
          return Promise.reject(new DOMException("Clipboard write denied", "NotAllowedError"));
        },
      });
      window.addEventListener("unhandledrejection", (event) => {
        const reason = event.reason as { message?: string } | undefined;
        state.__rejections.push(reason?.message ?? String(event.reason));
      });
    });
    const read = () =>
      page.evaluate(() => {
        const state = window as unknown as ClipboardWindow;
        return { rejections: state.__rejections, writes: state.__clipboardWrites };
      });
    const openDatabase = page.getByRole("button", { name: /acme-db öffnen/ });

    await page.goto(`${appUrl}/baas?provider=supabase`);
    await openDatabase.click();
    await page.waitForURL(/\/$/);
    await page.locator("a[href='/query']").first().click();
    await page.locator(".monaco-editor .view-lines").first().waitFor();
    const before = await read();

    await page.locator("button:has(svg.lucide-command)").first().click();
    await page.getByText("acme-prod").first().click();
    await page.waitForURL(/\/baas\?/);
    await openDatabase.click();
    await page.waitForURL(/\/$/);
    for (let click = 0; click < 20; click++) await page.mouse.click(4, 4);
    await page.waitForTimeout(300);

    const after = await read();
    expect(after.writes - before.writes).toBeGreaterThanOrEqual(23);
    expect(after.writes - before.writes).toBeLessThanOrEqual(30);
    expect(after.rejections).toEqual([]);
    expect(errors).toEqual([]);
    await page.close();
  },
  120_000,
);

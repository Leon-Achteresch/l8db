import { expect, test } from "bun:test";
import { type Browser, type BrowserType, chromium, type Page, webkit } from "playwright";

const url = process.env.L8DB_FILTER_BROWSER_URL;
const shots = process.env.L8DB_FILTER_SCREENSHOTS;
const STYLES = ["classic", "omnibar", "pills"] as const;
type Style = (typeof STYLES)[number];

async function open(browser: Browser, query: string): Promise<{ page: Page; errors: string[] }> {
  const page = await browser.newPage({ viewport: { width: 1280, height: 640 } });
  const errors: string[] = [];
  page.on("pageerror", (error) => {
    if (error.message !== "ResizeObserver loop completed with undelivered notifications.")
      errors.push(error.message);
  });
  await page.addInitScript(() => {
    const state = window as unknown as Record<string, unknown> & { __invokes: string[] };
    state.__invokes = [];
    let next = 1;
    state.__TAURI_INTERNALS__ = {
      transformCallback: (callback: unknown) => {
        const id = next++;
        state[`_${id}`] = callback;
        return id;
      },
      invoke: async (cmd: string) => {
        state.__invokes.push(cmd);
        if (cmd === "count_table_rows_capped") return { count: 4, exact: true, estimate: null };
        return [];
      },
    };
  });
  await page.goto(`${url}/tests/fixtures/filter-bar.html?${query}`);
  return { page, errors };
}

const where = (page: Page) => page.locator("[data-filter-sql] .cm-content");
const orderBy = (page: Page) => page.getByRole("textbox", { name: "ORDER BY" });
const alert = (page: Page) => page.getByRole("alert");
const header = (page: Page, name: string) =>
  page.getByRole("columnheader").getByRole("button", { name, exact: true });
const output = async (page: Page, label: string) =>
  (await page.getByLabel(label).textContent()) ?? "";
const editorText = (field: ReturnType<typeof orderBy>) =>
  field.evaluate((element) => {
    const copy = element.cloneNode(true) as HTMLElement;
    for (const hint of copy.querySelectorAll(".cm-placeholder")) hint.remove();
    return [...copy.querySelectorAll(".cm-line")].map((line) => line.textContent).join("\n");
  });
const focusedIn = (page: Page, selector: string) =>
  page.evaluate((target) => Boolean(document.activeElement?.closest(target)), selector);

async function eventually(read: () => Promise<unknown>, expected: unknown) {
  for (let attempt = 0; attempt < 60; attempt++) {
    if (JSON.stringify(await read()) === JSON.stringify(expected)) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  expect(await read()).toEqual(expected);
}

const sorting = async (page: Page) => JSON.parse((await output(page, "Applied sorting")) || "null");
const expectSorting = (page: Page, expected: unknown) => eventually(() => sorting(page), expected);
const expectOrder = (page: Page, expected: string) =>
  eventually(() => editorText(orderBy(page)), expected);

async function closeCompletion(page: Page) {
  await page.waitForTimeout(150);
  if (await page.locator(".cm-tooltip-autocomplete").isVisible())
    await page.keyboard.press("Escape");
}

async function replace(page: Page, field: ReturnType<typeof orderBy>, text: string) {
  await field.click();
  await page.keyboard.press("ControlOrMeta+A");
  if (text) await page.keyboard.type(text);
  else await page.keyboard.press("Backspace");
  await closeCompletion(page);
}

const submitKey = (style: Style) => (style === "classic" ? "ControlOrMeta+Enter" : "Enter");

async function openSql(page: Page, style: Style) {
  if (style === "classic") {
    const tab = page.getByRole("tab", { name: "SQL" });
    if (!(await tab.isVisible()))
      await page.getByRole("button", { name: "Filter", exact: true }).click();
    await tab.click();
  } else {
    await page
      .getByRole("group", { name: "Filtermodus" })
      .getByRole("button", { name: "SQL" })
      .click();
  }
  await where(page).waitFor();
}

async function switchToSimple(page: Page, style: Style) {
  if (style === "classic") await page.getByRole("tab", { name: "Einfach" }).click();
  else
    await page
      .getByRole("group", { name: "Filtermodus" })
      .getByRole("button", { name: "Einfach" })
      .click();
}

async function shot(page: Page, name: string, engine: string) {
  if (shots && engine === "chromium") await page.screenshot({ path: `${shots}/${name}.png` });
}

for (const style of STYLES) {
  test.skipIf(!url)(
    `${style}: without the setting there is no ORDER BY field`,
    async () => {
      const browser = await chromium.launch({ headless: true });
      try {
        const { page, errors } = await open(browser, `style=${style}&filterMode=sql`);
        await page.getByRole("columnheader").first().waitFor();
        expect(await page.locator("[data-order-by]").count()).toBe(0);
        expect(errors).toEqual([]);
      } finally {
        await browser.close();
      }
    },
    30_000,
  );
}

for (const engine of [chromium, webkit] as BrowserType[]) {
  for (const style of STYLES) {
    test.skipIf(!url)(
      `${engine.name()}: ${style} WHERE, Tab, ORDER BY and the column headers stay in sync`,
      async () => {
        const browser = await engine.launch({ headless: true });
        try {
          const { page, errors } = await open(browser, `style=${style}&orderBy`);
          await openSql(page, style);
          await orderBy(page).waitFor();
          expect(await editorText(orderBy(page))).toBe("");

          await where(page).click();
          await page.keyboard.type("status = 'error'");
          await closeCompletion(page);
          await page.keyboard.press("Tab");
          expect(await focusedIn(page, "[data-order-by]")).toBe(true);
          await page.keyboard.type("tokens desc");
          await closeCompletion(page);
          await page.keyboard.press("Enter");
          await expectSorting(page, [{ id: "tokens", desc: true }]);
          expect(await output(page, "Applied filter")).toBe("status = 'error'");
          expect(await output(page, "Raw SQL")).toBe("true");
          await expectOrder(page, "tokens DESC");
          await shot(page, `order-by-${style}`, engine.name());

          await page.keyboard.press("Shift+Tab");
          expect(await focusedIn(page, "[data-filter-sql]")).toBe(true);

          await header(page, "message_id").click();
          await expectSorting(page, [{ id: "message_id", desc: false }]);
          await expectOrder(page, "message_id ASC");
          await header(page, "message_id").click();
          await expectOrder(page, "message_id DESC");

          await replace(page, where(page), "status = 'ok' ORDER BY id DESC");
          await page.keyboard.press(submitKey(style));
          await expectSorting(page, [{ id: "id", desc: true }]);
          await eventually(() => output(page, "Applied filter"), "status = 'ok'");
          await eventually(() => editorText(where(page)), "status = 'ok'");
          await expectOrder(page, "id DESC");

          await replace(page, where(page), "status = 'ok' order by ID asc");
          await page.keyboard.press(submitKey(style));
          await expectSorting(page, [{ id: "id", desc: false }]);
          await eventually(() => editorText(where(page)), "status = 'ok'");

          await replace(page, where(page), "tokens > 1 ORDER BY status");
          await replace(page, orderBy(page), "tokens DESC");
          await page.keyboard.press("Enter");
          await expectSorting(page, [{ id: "tokens", desc: true }]);
          await eventually(() => output(page, "Applied filter"), "tokens > 1");
          await eventually(() => editorText(where(page)), "tokens > 1");

          await replace(page, orderBy(page), "status");
          await where(page).click();
          await page.keyboard.press(submitKey(style));
          await expectSorting(page, [{ id: "status", desc: false }]);
          await expectOrder(page, "status ASC");

          await replace(page, where(page), "tokens > 1 ORDER BY status, id");
          await page.keyboard.press(submitKey(style));
          await eventually(() => output(page, "Applied filter"), "tokens > 1 ORDER BY status, id");
          expect(await sorting(page)).toEqual([{ id: "status", desc: false }]);

          await replace(page, orderBy(page), "nope");
          await page.keyboard.press("Enter");
          await alert(page).filter({ hasText: "Spalte „nope“ gibt es nicht." }).waitFor();
          expect(await sorting(page)).toEqual([{ id: "status", desc: false }]);
          expect(await page.locator("[data-order-by][aria-invalid]").count()).toBe(1);
          await shot(page, `order-by-${style}-error`, engine.name());
          await header(page, "created_at").click();
          await expectSorting(page, [{ id: "created_at", desc: false }]);
          await expectOrder(page, "created_at ASC");
          await eventually(() => alert(page).filter({ hasText: "nope" }).count(), 0);

          await replace(page, orderBy(page), "id, status");
          await page.keyboard.press("Enter");
          await alert(page).filter({ hasText: "eine Spalte" }).waitFor();
          await replace(page, orderBy(page), "");
          await page.keyboard.press("Enter");
          await expectSorting(page, []);
          await expectOrder(page, "");

          expect(errors).toEqual([]);
        } finally {
          await browser.close();
        }
      },
      90_000,
    );
  }
}

for (const style of STYLES) {
  test.skipIf(!url)(
    `${style}: simple mode sorts without filtering and mode switches move ORDER BY out of the SQL`,
    async () => {
      const browser = await chromium.launch({ headless: true });
      try {
        const { page, errors } = await open(browser, `style=${style}&orderBy`);
        await orderBy(page).waitFor();
        if (style === "omnibar") {
          await page.getByRole("combobox", { name: "Filter eingeben oder KI fragen" }).click();
          await page.keyboard.press("Tab");
          expect(await focusedIn(page, "[data-order-by]")).toBe(true);
          await page.keyboard.type("tokens");
          await closeCompletion(page);
        } else {
          await replace(page, orderBy(page), "tokens");
        }
        await page.keyboard.press("Enter");
        await expectSorting(page, [{ id: "tokens", desc: false }]);
        expect(await output(page, "Apply count")).toBe("0");

        await openSql(page, style);
        await replace(page, where(page), "status = 'error' ORDER BY id DESC");
        await switchToSimple(page, style);
        if (style === "classic") {
          await expectOrder(page, "id DESC");
          expect(await sorting(page)).toEqual([{ id: "tokens", desc: false }]);
          await page.getByRole("button", { name: "Filter anwenden" }).click();
        }
        await expectSorting(page, [{ id: "id", desc: true }]);
        await eventually(() => output(page, "Applied filter"), `"status" = 'error'`);
        await expectOrder(page, "id DESC");

        await openSql(page, style);
        await replace(page, where(page), "status = 'ok' ORDER BY id, tokens");
        await switchToSimple(page, style);
        await alert(page).first().waitFor();
        expect(await sorting(page)).toEqual([{ id: "id", desc: true }]);
        expect(errors).toEqual([]);
      } finally {
        await browser.close();
      }
    },
    60_000,
  );
}

test.skipIf(!url)(
  "Tab accepts an open column completion before it jumps to ORDER BY",
  async () => {
    const browser = await chromium.launch({ headless: true });
    try {
      const { page, errors } = await open(browser, "style=omnibar&filterMode=sql&orderBy");
      await where(page).click();
      await page.keyboard.type("tok");
      await page.locator(".cm-tooltip-autocomplete").waitFor();
      await page.keyboard.press("Tab");
      await eventually(() => editorText(where(page)), "tokens");
      expect(await focusedIn(page, "[data-filter-sql]")).toBe(true);
      await closeCompletion(page);
      await page.keyboard.press("Tab");
      expect(await focusedIn(page, "[data-order-by]")).toBe(true);
      await page.keyboard.type("crea");
      await page.locator(".cm-tooltip-autocomplete").waitFor();
      await page.keyboard.press("Enter");
      await expectOrder(page, "created_at");
      await page.keyboard.press("Enter");
      await expectSorting(page, [{ id: "created_at", desc: false }]);
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  },
  30_000,
);

test.skipIf(!url)(
  "only sortable columns are offered and accepted",
  async () => {
    const browser = await chromium.launch({ headless: true });
    try {
      const { page, errors } = await open(
        browser,
        "style=pills&filterMode=sql&orderBy&sortable=id,status",
      );
      await replace(page, orderBy(page), "tokens");
      await page.keyboard.press("Enter");
      await alert(page).filter({ hasText: "Nach „tokens“ lässt sich nicht sortieren." }).waitFor();
      expect(await sorting(page)).toEqual([]);
      await replace(page, where(page), "id > 1 ORDER BY tokens");
      await page.keyboard.press("Enter");
      await eventually(() => output(page, "Applied filter"), "id > 1 ORDER BY tokens");
      expect(await sorting(page)).toEqual([]);
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  },
  30_000,
);

for (const kind of ["mongodb", "redis"]) {
  test.skipIf(!url)(
    `${kind}: the ORDER BY field stays off and the sort control remains`,
    async () => {
      const browser = await chromium.launch({ headless: true });
      try {
        const { page, errors } = await open(browser, `style=pills&kind=${kind}&orderBy&sorting`);
        await page.getByRole("columnheader").first().waitFor();
        await page.waitForTimeout(300);
        expect(await page.locator("[data-order-by]").count()).toBe(0);
        if (kind === "mongodb")
          expect(await page.getByRole("button", { name: "Sortierung hinzufügen" }).count()).toBe(1);
        expect(errors).toEqual([]);
      } finally {
        await browser.close();
      }
    },
    30_000,
  );
}

import { expect, test } from "bun:test";
import { chromium, type Page, webkit } from "playwright";

const url = process.env.L8DB_SELECT_BROWSER_URL;
const engines = process.env.L8DB_BROWSER_ENGINES === "chromium" ? [chromium] : [chromium, webkit];

const SCROLL_BUTTON = 25;
const focused = (page: Page) => page.evaluate(() => document.activeElement?.textContent ?? "");

async function openLarge(page: Page, query: string) {
  await page.goto(`${url}/tests/fixtures/select-search.html?${query}`);
  await page.getByRole("button", { name: "Vergleich einrichten" }).click();
  await page.locator('[data-slot="select-trigger"]').click();
  await page.getByPlaceholder("Suchen…").waitFor();
  await page.waitForFunction(() => document.activeElement?.matches("input"));
  await page.waitForTimeout(350);
}

async function visible(page: Page, name: string, hidden = 1) {
  const match = page.getByRole("option", { name, exact: true });
  if ((await match.count()) === 0) return false;
  const option = await match.boundingBox();
  const view = await page.locator("[data-radix-select-viewport]").boundingBox();
  if (!option || !view) return false;
  return option.y >= view.y - hidden && option.y + option.height <= view.y + view.height + hidden;
}

for (const engine of engines) {
  test.skipIf(!url)(
    `${engine.name()}: only plain lists from 200 items are windowed`,
    async () => {
      const browser = await engine.launch({ headless: true });
      try {
        const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
        const options = page.locator('[data-slot="select-item"]');
        await openLarge(page, "count=199");
        expect(await options.count()).toBe(199);
        await openLarge(page, "count=250&grouped");
        expect(await options.count()).toBe(250);
        await openLarge(page, "count=200");
        expect(await options.count()).toBeLessThan(60);
      } finally {
        await browser.close();
      }
    },
    30_000,
  );

  test.skipIf(!url)(
    `${engine.name()}: search keeps focus when the open list grows and stays while closing`,
    async () => {
      const browser = await engine.launch({ headless: true });
      try {
        const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
        const warnings: string[] = [];
        page.on("console", (message) => {
          if (message.text().includes("Missing attribute")) warnings.push(message.text());
        });
        await openLarge(page, "count=150&auto&value=ITEM_5");
        const search = page.getByPlaceholder("Suchen…");
        await page.keyboard.type("ITEM_2");
        await page.evaluate(() => window.dispatchEvent(new Event("grow")));
        await page.waitForTimeout(200);
        await page.keyboard.type("999");
        expect(await search.inputValue()).toBe("ITEM_2999");
        await page.keyboard.press("Backspace");
        expect(await search.inputValue()).toBe("ITEM_299");
        await page.waitForTimeout(100);
        const lostHeader = await page
          .getByRole("option", { name: "ITEM_2999", exact: true })
          .evaluate(async (element: HTMLElement) => {
            element.click();
            for (let frame = 0; frame < 60; frame++) {
              await new Promise((next) => requestAnimationFrame(next));
              const content = document.querySelector('[data-slot="select-content"]');
              if (!content) return false;
              if (!content.querySelector("input")) return true;
            }
            return false;
          });
        expect(lostHeader).toBe(false);
        expect(await page.locator('[data-slot="select-trigger"]').textContent()).toBe("ITEM_2999");
        expect(warnings).toEqual([]);
      } finally {
        await browser.close();
      }
    },
    30_000,
  );

  for (const count of [150, 3000]) {
    test.skipIf(!url)(
      `${engine.name()}: select with ${count} items keeps keyboard, scroll, search and width`,
      async () => {
        const browser = await engine.launch({ headless: true });
        const last = `ITEM_${count - 1}`;
        const near = `ITEM_${count - 40}`;
        try {
          const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
          const errors: string[] = [];
          page.on("pageerror", (error) => {
            if (!error.message.startsWith("ResizeObserver loop")) errors.push(error.message);
          });
          const trigger = page.locator('[data-slot="select-trigger"]');
          const search = page.getByPlaceholder("Suchen…");
          const rendered = () => page.locator('[data-slot="select-item"]').count();

          await openLarge(page, `count=${count}`);
          expect(await rendered()).toBeLessThanOrEqual(count === 150 ? 150 : 60);
          await search.press("ArrowDown");
          await page.waitForFunction(() => document.activeElement?.textContent === "ITEM_0");
          await page.keyboard.press("ArrowDown");
          await page.waitForFunction(() => document.activeElement?.textContent === "ITEM_1");
          await page.keyboard.press("ArrowDown");
          await page.waitForFunction(() => document.activeElement?.textContent === "ITEM_3");
          await page.keyboard.press("End");
          await page.waitForFunction((name) => document.activeElement?.textContent === name, last);
          await page.waitForTimeout(100);
          expect(await visible(page, last)).toBe(true);
          await page.keyboard.press("ArrowDown");
          await page.waitForTimeout(50);
          expect(await focused(page)).toBe(last);
          await page.keyboard.press("ArrowUp");
          await page.waitForFunction(
            (name) => document.activeElement?.textContent === name,
            `ITEM_${count - 2}`,
          );
          await page.keyboard.press("Home");
          await page.waitForFunction(() => document.activeElement?.textContent === "ITEM_0");
          for (let index = 1; index <= 81; index++) {
            if (index === 2) continue;
            await page.keyboard.press("ArrowDown");
            await page.waitForFunction(
              (prefix) => document.activeElement?.textContent?.startsWith(prefix),
              `ITEM_${index}`,
            );
          }
          expect(await visible(page, "ITEM_81")).toBe(true);
          await page.keyboard.press("Enter");
          await search.waitFor({ state: "hidden" });
          expect(await trigger.textContent()).toBe("ITEM_81");

          await trigger.click();
          await search.waitFor();
          await page.waitForTimeout(350);
          expect(await visible(page, "ITEM_81", SCROLL_BUTTON)).toBe(true);
          expect(await search.evaluate((element) => document.activeElement === element)).toBe(true);
          await search.press("ArrowUp");
          await page.waitForFunction((name) => document.activeElement?.textContent === name, last);
          await search.click();

          const box = await page.locator("[data-radix-select-viewport]").boundingBox();
          if (!box) throw new Error("Select viewport is unavailable");
          const widest = page.getByRole("option", { name: /^ITEM_60_W/ });
          await search.fill("ITEM_60_");
          await widest.waitFor();
          expect(
            await widest.evaluate((element) => {
              const text = element.lastElementChild as HTMLElement;
              const view = element.closest("[data-radix-select-viewport]") as HTMLElement;
              return (
                text.getBoundingClientRect().right <= view.getBoundingClientRect().right &&
                element.scrollWidth <= element.clientWidth
              );
            }),
          ).toBe(true);
          for (const term of ["missing", "", `ITEM_${count - 1}`, "item_8", ""]) {
            await search.fill(term);
            await page.waitForTimeout(80);
            expect(await search.evaluate((element) => document.activeElement === element)).toBe(
              true,
            );
            expect(await page.getByText("Keine Treffer").isVisible()).toBe(term === "missing");
            expect(await trigger.textContent()).toBe("ITEM_81");
          }

          await page.mouse.move(box.x + 40, box.y + box.height / 2);
          for (let step = 0; step < 100 && !(await visible(page, last)); step++) {
            await page.mouse.wheel(0, 3000);
            await page.waitForTimeout(30);
          }
          expect(await visible(page, last)).toBe(true);
          expect(await trigger.textContent()).toBe("ITEM_81");
          await page.getByRole("option", { name: last, exact: true }).click();
          await search.waitFor({ state: "hidden" });
          expect(await trigger.textContent()).toBe(last);

          await openLarge(page, `count=${count}&value=${near}`);
          expect(await visible(page, near, SCROLL_BUTTON)).toBe(true);
          expect(await page.getByRole("option", { name: near }).getAttribute("data-state")).toBe(
            "checked",
          );
          expect(await trigger.textContent()).toBe(near);
          if (count > 200) {
            await page.getByRole("option", { name: near, exact: true }).hover();
            await page.keyboard.type("item_7");
            expect(await search.inputValue()).toBe("item_7");
          }
          await page.screenshot({ path: `/tmp/l8db-select-${engine.name()}-${count}.png` });
          await page.keyboard.press("Escape");
          await search.waitFor({ state: "hidden" });
          expect(await trigger.textContent()).toBe(near);
          expect(errors).toEqual([]);
        } finally {
          await browser.close();
        }
      },
      60_000,
    );
  }

  for (const query of ["", "?selected", "?auto"]) {
    test.skipIf(!url)(
      `${engine.name()}: morphing dialog select stays anchored during search ${query}`,
      async () => {
        const browser = await engine.launch({ headless: true });
        try {
          const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
          await page.goto(`${url}/tests/fixtures/select-search.html${query}`);
          await page.getByRole("button", { name: "Vergleich einrichten" }).click();
          const trigger = page.locator('[data-slot="select-trigger"]');
          await trigger.click();
          const search = page.getByPlaceholder("Suchen…");
          await search.waitFor();
          await page.waitForTimeout(200);
          expect(await search.evaluate((element) => document.activeElement === element)).toBe(true);
          await page.keyboard.type("Lo");
          expect(await search.inputValue()).toBe("Lo");
          for (const term of ["L", "Lobex", "missing", ""]) {
            await search.fill(term);
            await page.waitForTimeout(200);
            const anchor = await trigger.boundingBox();
            const content = await page.locator('[data-slot="select-content"]').boundingBox();
            if (!anchor || !content) throw new Error("Select geometry is unavailable");
            expect(Math.abs(content.x - anchor.x)).toBeLessThan(2);
            expect(content.x + content.width).toBeLessThanOrEqual(1280);
            if (term === "Lobex") expect(await page.getByRole("option").count()).toBe(2);
            if (term === "missing")
              expect(await page.getByText("Keine Treffer").isVisible()).toBe(true);
          }
          await search.fill("Lobex");
          await page.screenshot({
            path: `/tmp/l8db-select-${engine.name()}${query ? "-selected" : ""}.png`,
          });
          await page.getByRole("option", { name: "GLOBEX_TEST", exact: true }).click();
          expect(await trigger.textContent()).toContain("GLOBEX_TEST");
          await search.waitFor({ state: "hidden" });
          await trigger.click();
          await search.waitFor();
          await page.waitForTimeout(200);
          expect(await search.evaluate((element) => document.activeElement === element)).toBe(true);
          expect(await search.inputValue()).toBe("");
          await page.keyboard.type("HOP");
          await page.getByRole("option", { name: "SHOP_TEST", exact: true }).click();
          expect(await trigger.textContent()).toContain("SHOP_TEST");
        } finally {
          await browser.close();
        }
      },
      30_000,
    );
  }

  test.skipIf(!url)(`${engine.name()}: non-searchable select aligns with its trigger`, async () => {
    const browser = await engine.launch({ headless: true });
    try {
      const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
      await page.goto(`${url}/tests/fixtures/select-search.html?plain`);
      await page.getByRole("button", { name: "Vergleich einrichten" }).click();
      const trigger = page.locator('[data-slot="select-trigger"]');
      await trigger.click();
      await page.locator('[data-slot="select-content"]').waitFor();
      await page.waitForTimeout(200);
      expect(await page.getByPlaceholder("Suchen…").count()).toBe(0);
      const anchor = await trigger.boundingBox();
      const content = await page.locator('[data-slot="select-content"]').boundingBox();
      if (!anchor || !content) throw new Error("Select geometry is unavailable");
      expect(Math.abs(content.x - anchor.x)).toBeLessThan(2);
    } finally {
      await browser.close();
    }
  });
}

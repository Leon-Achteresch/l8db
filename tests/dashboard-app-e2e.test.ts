import { expect, test } from "bun:test";
import { openSalesDashboard, SALES_DB, salesRows } from "./fixtures/dash-browser";
import { appDashboard } from "./fixtures/dashboard-app";

const digits = (text: string | null) => Number((text ?? "").replace(/\D/g, ""));

test.skipIf(!process.env.L8DB_DASH_E2E)(
  "React and HTML apps run sandboxed with live Postgres data",
  async () => {
    const { browser, page, log, errors, shot } = await openSalesDashboard(appDashboard(SALES_DB));
    try {
      const app = page.frameLocator('[data-widget-id="Cockpit"] iframe');
      await app.locator("[data-month]").first().waitFor();
      expect(await app.locator("[data-month]").count()).toBe(18);
      await page.waitForTimeout(1200);
      await shot("1-cockpit");
      expect(log).toHaveLength(2);

      const month = app.locator('[data-month][aria-pressed="true"]');
      const key = await month.getAttribute("data-month");
      const [{ total }] = salesRows(
        `select sum(total) as total from orders where date_trunc('month', created_at)::date = '${key}'`,
      );
      expect(digits(await month.getAttribute("title"))).toBe(Math.round(Number(total)));

      await app.locator("[data-month]").nth(5).click();
      await app
        .getByRole("button", { name: /^Kunde / })
        .nth(1)
        .click();
      await app.getByRole("complementary", { name: "Kundendetails" }).waitFor();
      await page.waitForTimeout(800);
      await shot("2-detail");
      expect(log).toHaveLength(2);

      await app.getByRole("button", { name: "Schließen" }).click();
      await app.getByRole("button", { name: "Industrie", exact: true }).click();
      await page.waitForTimeout(900);
      expect(log).toHaveLength(4);
      const chosen = app.locator("[data-month]").nth(5);
      const [{ part }] = salesRows(
        `select sum(o.total) as part from orders o join customers c on c.id = o.customer_id where c.segment = 'Industrie' and date_trunc('month', o.created_at)::date = '${await chosen.getAttribute("data-month")}'`,
      );
      expect(digits(await chosen.getAttribute("title"))).toBe(Math.round(Number(part)));
      await shot("3-industrie");

      const toolbar = page.locator(".dashboard-toolbar");
      const overlaps = () =>
        toolbar.evaluate((bar) => {
          const boxes = [...bar.querySelectorAll("button,input")]
            .map((node) => node.getBoundingClientRect())
            .filter((box) => box.width > 2)
            .sort((a, b) => a.left - b.left);
          return (
            boxes.some((box, index) => index > 0 && boxes[index - 1].right - box.left > 1) ||
            boxes[boxes.length - 1].right > bar.getBoundingClientRect().right
          );
        });
      for (const mode of ["Dashboard bearbeiten", "Fertig"]) {
        for (const width of [1400, 1000, 780, 640]) {
          await toolbar.evaluate((bar, value) => {
            bar.style.width = `${value}px`;
          }, width);
          await page.waitForTimeout(150);
          expect([mode, width, await overlaps()]).toEqual([mode, width, false]);
        }
        await toolbar.evaluate((bar) => {
          bar.style.width = "";
        });
        await toolbar.getByRole("button", { name: mode, exact: true }).click();
        await page.waitForTimeout(400);
      }

      await page.evaluate(() => document.documentElement.classList.add("dark"));
      await page.waitForTimeout(600);
      await shot("4-dunkel");
      expect(
        await app
          .locator("html")
          .evaluate((node) => [
            node.classList.contains("dark"),
            getComputedStyle(node.ownerDocument.body).backgroundColor,
          ]),
      ).toEqual([true, "rgba(0, 0, 0, 0)"]);

      await page.getByRole("button", { name: "Länder", exact: true }).click();
      const html = page.frameLocator('[data-widget-id="Länder"] iframe');
      await html.locator("[data-land]").first().waitFor();
      const countries = () =>
        html
          .locator("[data-land]")
          .evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-land")));
      expect(await countries()).toEqual(["DE", "AT", "CH", "NL"]);
      await html.getByRole("button", { name: "Sortierung" }).click();
      expect(await countries()).toEqual(["NL", "CH", "AT", "DE"]);

      const probe = page.frameLocator('[data-widget-id="Probe"] iframe').locator("output");
      await probe.filter({ hasText: "image" }).waitFor();
      expect(await probe.textContent()).toBe(
        "fetch:zu parent:zu storage:zu cookie:zu tauri:zu rtc:zu image:zu",
      );
      const broken = page.locator('[data-widget-id="Defekt"]').getByRole("alert");
      await broken.waitFor();
      expect(await broken.textContent()).toContain("useDaten");
      await page.waitForTimeout(500);
      await shot("5-html");
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  },
  90_000,
);

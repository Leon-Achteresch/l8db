import { expect, test } from "bun:test";
import { chromium } from "playwright";

const url = process.env.L8DB_MCP_BROWSER_URL;

test.skipIf(!url)(
  "rule inputs keep focus while typing",
  async () => {
    const browser = await chromium.launch({ channel: process.env.L8DB_BROWSER_CHANNEL });
    try {
      const page = await browser.newPage();
      await page.goto(`${url}/tests/fixtures/mcp-rule-list.html`);
      await page.getByRole("button", { name: "Regel" }).click();
      const name = page.getByLabel("Regelname").last();
      await name.click();
      await name.press("ControlOrMeta+a");
      await page.keyboard.type("Telefon");
      expect(await name.inputValue()).toBe("Telefon");
      const pattern = page.getByLabel("Regex-Muster").last();
      await pattern.click();
      await page.keyboard.type("\\d+");
      expect(await pattern.inputValue()).toBe("\\d+");
      await page.getByLabel("Regelname").first().click();
      await page.keyboard.type("X");
      expect(await page.getByLabel("Regelname").first().inputValue()).toBe("E-MailX");
      await page.getByRole("button", { name: "Telefon löschen" }).click();
      expect(await page.getByLabel("Regelname").count()).toBe(1);
      await page.getByRole("button", { name: "Leeren" }).click();
      await page.getByRole("button", { name: "Regel" }).click();
      await page.getByLabel("Regelname").click();
      await page.keyboard.press("End");
      await page.keyboard.type("ab");
      expect(await page.getByLabel("Regelname").inputValue()).toBe("Neue Regelab");
    } finally {
      await browser.close();
    }
  },
  30_000,
);

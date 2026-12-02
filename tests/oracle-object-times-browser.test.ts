import { afterAll, beforeAll, expect, test } from "bun:test";
import { type Browser, chromium } from "playwright";
import {
  openOracleApp,
  oracleBridge,
  oracleCalls,
  oracleFailures,
} from "./fixtures/oracle-browser";

const enabled = Boolean(process.env.L8DB_ORACLE_BROWSER);
const lab = "oracle://l8db:l8dbtest@127.0.0.1:15219/FREEPDB1";
const system = "oracle://system:l8dbtest@127.0.0.1:15219/FREEPDB1";
const cleanup = `BEGIN
  FOR o IN (SELECT object_name, object_type FROM user_objects
            WHERE object_name IN ('L8OT_PKG', 'L8OT_T') AND object_type IN ('PACKAGE', 'TABLE')) LOOP
    EXECUTE IMMEDIATE 'DROP ' || o.object_type || ' ' || o.object_name;
  END LOOP;
END;`;
let browser: Browser;

async function sql(connectionString: string, statement: string) {
  const response = await fetch(oracleBridge, {
    method: "POST",
    body: JSON.stringify({
      command: "execute_query",
      args: { kind: "oracle", connectionString, sql: statement },
    }),
  });
  const value = await response.json();
  if (value.error !== undefined) throw new Error(value.error);
  return value.result as { rows: Record<string, string>[] };
}

function display(iso: string) {
  const [date, time] = iso.split("T");
  const [y, m, d] = date.split("-");
  return `${d}.${m}.${y} ${time.slice(0, 5)}`;
}

beforeAll(async () => {
  if (!enabled) return;
  await sql(
    system,
    `DECLARE n NUMBER; BEGIN SELECT COUNT(*) INTO n FROM dba_users WHERE username = 'L8DB';
     IF n = 0 THEN EXECUTE IMMEDIATE 'CREATE USER l8db IDENTIFIED BY l8dbtest QUOTA 50M ON users'; END IF;
     EXECUTE IMMEDIATE 'GRANT CREATE SESSION, CREATE TABLE, CREATE PROCEDURE TO l8db'; END;`,
  );
  await sql(lab, cleanup);
  await sql(lab, "CREATE PACKAGE l8ot_pkg AS PROCEDURE p; END;");
  await Bun.sleep(61_000);
  await sql(lab, "CREATE PACKAGE BODY l8ot_pkg AS PROCEDURE p IS BEGIN NULL; END; END;");
  await sql(lab, "CREATE TABLE l8ot_t (id NUMBER)");
  browser = await chromium.launch();
}, 120_000);

afterAll(async () => {
  if (!enabled) return;
  await browser?.close();
  await sql(lab, cleanup);
});

test.skipIf(!enabled)(
  "package and table context menus end with created and last DDL from the catalog",
  async () => {
    const page = await browser.newPage({ viewport: { width: 1500, height: 950 } });
    page.setDefaultTimeout(20_000);
    try {
      const errors = await openOracleApp(page);
      const { rows } = await sql(
        lab,
        `SELECT object_type AS t, TO_CHAR(created, 'YYYY-MM-DD"T"HH24:MI:SS') AS c,
         TO_CHAR(last_ddl_time, 'YYYY-MM-DD"T"HH24:MI:SS') AS d
         FROM user_objects WHERE object_name IN ('L8OT_PKG', 'L8OT_T') ORDER BY object_type`,
      );
      const expected = Object.fromEntries(rows.map((r) => [r.T, r]));
      expect(display(expected.PACKAGE.C)).not.toBe(display(expected["PACKAGE BODY"].C));

      await page.getByRole("tab", { name: "Packages", exact: true }).click();
      await page
        .locator("[data-sidebar=menu-button]")
        .filter({ hasText: /^L8OT_PKG$/ })
        .click({ button: "right" });
      const footer = page.locator("[data-slot=object-times]");
      await footer.waitFor();
      const text = (await footer.innerText()).replace(/\s+/g, " ").trim();
      expect(text).toBe(
        [
          "Spec Erstellt",
          display(expected.PACKAGE.C),
          "Letzte DDL",
          display(expected.PACKAGE.D),
          "Body Erstellt",
          display(expected["PACKAGE BODY"].C),
          "Letzte DDL",
          display(expected["PACKAGE BODY"].D),
        ].join(" "),
      );
      const menu = page.getByRole("menu");
      const box = await menu.boundingBox();
      const footerBox = await footer.boundingBox();
      expect(footerBox!.y + footerBox!.height).toBeGreaterThan(box!.y + box!.height - 16);
      await page.screenshot({ path: "test-artifacts/oracle-ui/object-times-package.png" });
      await page.keyboard.press("Escape");

      await page.getByRole("tab", { name: "Tabellen", exact: true }).click();
      await page
        .locator("[data-sidebar=menu-button]")
        .filter({ hasText: /^L8OT_T$/ })
        .click({ button: "right" });
      await footer.waitFor();
      expect((await footer.innerText()).replace(/\s+/g, " ").trim()).toBe(
        `Erstellt ${display(expected.TABLE.C)} Letzte DDL ${display(expected.TABLE.D)}`,
      );
      await page.keyboard.press("Escape");

      const calls = (await oracleCalls(page)).filter((c) => c.command === "object_times");
      expect(calls.map((c) => c.args.name)).toEqual(["L8OT_PKG", "L8OT_T"]);
      expect(
        (await oracleFailures(page)).filter((failure) => failure.error !== "not available"),
      ).toEqual([]);
      expect(errors).toEqual([]);
    } catch (error) {
      await page.screenshot({ path: "test-artifacts/oracle-ui/object-times-failure.png" });
      throw error;
    } finally {
      await page.close();
    }
  },
  120_000,
);

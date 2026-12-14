import { afterAll, beforeAll, expect, test } from "bun:test";
import { type Browser, chromium } from "playwright";
import { openOracleApp, oracleBridge, oracleFailures } from "./fixtures/oracle-browser";

const enabled = Boolean(process.env.L8DB_ORACLE_BROWSER);
const lab = (user: string) => `oracle://${user}:l8dbtest@127.0.0.1:15219/FREEPDB1`;
const OWNER = "L8DB_SPLIT_A";
const COLLEAGUE = "L8DB_SPLIT_B";
let browser: Browser;

async function oracle(user: string, sql: string) {
  const response = await fetch(oracleBridge, {
    method: "POST",
    body: JSON.stringify({
      command: "execute_query",
      args: { kind: "oracle", connectionString: lab(user), sql },
    }),
  });
  const value = await response.json();
  if (value.error !== undefined) throw Error(value.error);
  return value.result as { rows: Record<string, unknown>[] };
}

async function dropTables() {
  for (const user of [OWNER, COLLEAGUE]) {
    await oracle(user, "DROP TABLE IF EXISTS T2 PURGE");
    await oracle(user, "DROP TABLE IF EXISTS T1 PURGE");
  }
}

beforeAll(async () => {
  if (!enabled) return;
  browser = await chromium.launch();
  for (const user of [OWNER, COLLEAGUE]) {
    await oracle(
      "system",
      `CREATE USER IF NOT EXISTS ${user} IDENTIFIED BY l8dbtest QUOTA UNLIMITED ON USERS`,
    );
    await oracle("system", `GRANT CREATE SESSION, CREATE TABLE TO ${user}`);
  }
  await dropTables();
  for (const user of [OWNER, COLLEAGUE]) {
    await oracle(user, "CREATE TABLE T1 (ID NUMBER PRIMARY KEY, NAME VARCHAR2(40))");
    await oracle(
      user,
      "CREATE TABLE T2 (ID NUMBER PRIMARY KEY, A_ID NUMBER REFERENCES T1 (ID), INFO VARCHAR2(40))",
    );
    await oracle(
      user,
      `BEGIN FOR i IN 1..5 LOOP INSERT INTO T1 VALUES (i, '${user} Kopf ' || i); FOR j IN 1..3 LOOP INSERT INTO T2 VALUES (i * 10 + j, i, '${user} Pos ' || i || '.' || j); END LOOP; END LOOP; COMMIT; END;`,
    );
  }
});

afterAll(async () => {
  if (!enabled) return;
  await dropTables().catch(() => {});
  await browser?.close();
});

test.skipIf(!enabled)(
  "a shared Oracle split view keeps its master-detail link in another user's schema",
  async () => {
    const page = await browser.newPage({ viewport: { width: 1700, height: 1000 } });
    page.setDefaultTimeout(20_000);
    try {
      await page.addInitScript(
        ({ owner, colleague }) => {
          if (localStorage.getItem("l8db.connections")) return;
          const connection = (id: string, user: string) => ({
            id,
            name: user,
            kind: "oracle",
            connectionString: `oracle://${user}@127.0.0.1:15219/FREEPDB1`,
            sslMode: "disable",
            ssh: null,
          });
          localStorage.setItem(
            "l8db.settings",
            JSON.stringify({
              state: { tourFinished: true, onboardingDone: true, usageMetricsAsked: 3 },
              version: 0,
            }),
          );
          localStorage.setItem(
            "l8db.connections",
            JSON.stringify({
              state: {
                connections: [
                  connection("oracle-lab", owner),
                  connection("oracle-debug", colleague),
                ],
                activeId: "oracle-lab",
              },
              version: 0,
            }),
          );
          localStorage.setItem(
            "l8db.table-tabs",
            JSON.stringify({
              state: {
                tabsByConnection: {
                  "oracle-lab": ["T1", "T2"].map((table) => ({
                    kind: "table",
                    schema: owner,
                    table,
                    entityType: "table",
                  })),
                },
              },
              version: 4,
            }),
          );
        },
        { owner: OWNER, colleague: COLLEAGUE },
      );
      const errors = await openOracleApp(page, `/tables/${OWNER}/T1`);
      await page.getByRole("tab", { name: /T2/ }).click({ button: "right" });
      await page.getByRole("menuitem", { name: "Rechts teilen" }).click();
      const master = page.locator("#split-0");
      const detail = page.locator("#split-1");
      await master.getByText(`${OWNER} Kopf 2`, { exact: true }).click();
      await page.getByRole("button", { name: /Master-Detail-SQL bearbeiten/ }).click();
      const dialog = page.getByRole("dialog");
      await dialog.getByRole("button", { name: "Speichern & anwenden" }).click();
      await detail.getByText(`${OWNER} Pos 2.1`, { exact: true }).waitFor();
      expect(await detail.getByText(`${OWNER} Pos 1.1`, { exact: true }).count()).toBe(0);

      await page.getByRole("button", { name: /^Tab-Gruppen/ }).click();
      await page.getByRole("menuitem", { name: /allgemein verfügbar machen$/ }).click();
      await page.keyboard.press("Escape");

      await page.locator('[data-tour="sidebar-connection"]').click();
      await page.getByRole("option", { name: new RegExp(COLLEAGUE) }).click();
      await page.getByText(`Schema: ${COLLEAGUE}`).waitFor();
      await page.getByRole("button", { name: /^Tab-Gruppen/ }).click();
      await page.getByRole("menuitem", { name: "Ansicht 1 T1 | T2", exact: true }).click();
      await master.getByText(`${COLLEAGUE} Kopf 2`, { exact: true }).click();
      await detail.getByText(`${COLLEAGUE} Pos 2.1`, { exact: true }).waitFor();
      await detail.getByText(`${COLLEAGUE} Pos 2.3`, { exact: true }).waitFor();
      expect(await detail.getByText(`${COLLEAGUE} Pos 1.1`, { exact: true }).count()).toBe(0);
      expect(await detail.getByText(OWNER).count()).toBe(0);
      await page.screenshot({ path: "test-artifacts/oracle-ui/split-share-colleague.png" });
      expect(errors).toEqual([]);
      expect(
        (await oracleFailures(page)).filter(
          (failure) => !failure.error.startsWith("Unsupported browser lab command"),
        ),
      ).toEqual([]);
    } catch (error) {
      await page.screenshot({ path: "test-artifacts/oracle-ui/split-share-failure.png" });
      throw error;
    } finally {
      await page.close();
    }
  },
  120_000,
);

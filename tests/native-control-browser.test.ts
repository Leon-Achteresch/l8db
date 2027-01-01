import { afterAll, beforeAll, expect, test } from "bun:test";
import { type Browser, chromium, type Page, webkit } from "playwright";
import { createServer, type ViteDevServer } from "vite";
import { seedApp } from "./fixtures/perf-app";

const ENABLED = process.env.L8DB_KEYBOARD_BROWSER === "1";
const engines = [chromium, webkit].filter((engine) =>
  (process.env.L8DB_BROWSER_ENGINES ?? "chromium,webkit").split(",").includes(engine.name()),
);
const browsers = new Map<string, Promise<Browser>>();
let server: ViteDevServer | undefined;
let base = "";

beforeAll(async () => {
  if (!ENABLED) return;
  base = process.env.L8DB_KEYBOARD_BROWSER_URL ?? "";
  if (base) return;
  server = await createServer({
    cacheDir: "node_modules/.vite-native-control-browser",
    logLevel: "error",
    server: { host: "127.0.0.1", port: 0, strictPort: false, watch: null, hmr: false },
  });
  await server.listen();
  const address = server.httpServer?.address();
  if (!address || typeof address === "string") throw new Error("Vite-Server ohne Port");
  base = `http://127.0.0.1:${address.port}`;
}, 120_000);

afterAll(async () => {
  for (const browser of browsers.values()) await (await browser).close();
  await server?.close();
});

function scenario(name: string, run: (page: Page) => Promise<void>, tables = 50, connections = 1) {
  for (const engine of engines) {
    test.skipIf(!ENABLED)(
      `${engine.name()}: ${name}`,
      async () => {
        const started = browsers.get(engine.name()) ?? engine.launch({ headless: true });
        browsers.set(engine.name(), started);
        const page = await (await started).newPage({ viewport: { width: 1440, height: 900 } });
        const errors: string[] = [];
        page.on("pageerror", (error) => errors.push(error.message));
        try {
          await seedApp(page, tables);
          await page.addInitScript(() => {
            const internals = (
              window as unknown as {
                __TAURI_INTERNALS__: { invoke: (name: string, args?: unknown) => unknown };
              }
            ).__TAURI_INTERNALS__;
            const { invoke } = internals;
            internals.invoke = async (name, args) => {
              if (name === "preview_object_ddl") return "DROP TABLE public.orders";
              if (name === "object_audit_info") return { dependents: [] };
              return invoke(name, args);
            };
          });
          await page.addInitScript((count) => {
            const saved = JSON.parse(localStorage.getItem("l8db.connections") ?? "{}");
            const [first] = saved.state.connections;
            for (let index = saved.state.connections.length; index < count; index++) {
              const number = String(index).padStart(2, "0");
              saved.state.connections.push({
                ...first,
                id: `demo-${number}`,
                name: `Lager ${number}`,
                connectionString: `postgresql://demo@db${index % 3}.example.com:5432/lager`,
              });
            }
            localStorage.setItem("l8db.connections", JSON.stringify(saved));
          }, connections);
          await page.goto(`${base}/`, { waitUntil: "domcontentloaded" });
          await row(page, "table_0000").waitFor({ timeout: 60_000 });
          await run(page);
          expect(errors).toEqual([]);
        } finally {
          await page.close();
        }
      },
      120_000,
    );
  }
}

const row = (page: Page, name: string) => page.locator(`a[data-name="${name}"]`);
const tab = (page: Page, name: string) =>
  page.locator('[data-drop-zone="master"] [role="tab"]', { hasText: name });
const selectedTab = (page: Page) =>
  page.locator('[data-drop-zone="master"] [role="tab"][aria-selected="true"]');
const focusedName = (page: Page) =>
  page.evaluate(() => (document.activeElement as HTMLElement | null)?.dataset.name ?? null);
const inGrid = (page: Page) =>
  page.waitForFunction(() => Boolean(document.activeElement?.closest('[role="grid"]')), undefined, {
    timeout: 5000,
  });
const scroller = (page: Page) =>
  page.locator('[data-focus-region="sidebar"] [data-slot="sidebar-content"]');

async function frames(page: Page, count = 3) {
  await page.evaluate(
    (left) =>
      new Promise<void>((resolve) => {
        const step = (rest: number) =>
          rest ? requestAnimationFrame(() => step(rest - 1)) : resolve();
        step(left);
      }),
    count,
  );
}

async function pressMod(page: Page, key: string) {
  const mac = await page.evaluate(() => /mac/i.test(navigator.userAgent));
  await page.keyboard.press(`${mac ? "Meta" : "Control"}+${key}`);
  await frames(page);
}

async function hold(page: Page, name: string) {
  const box = await row(page, name).boundingBox();
  if (!box) throw new Error(`${name} ist nicht sichtbar`);
  await page.mouse.move(box.x + 60, box.y + box.height / 2);
  await page.mouse.down();
}

async function openTables(page: Page, count: number) {
  for (let index = 0; index < count; index++) {
    await row(page, `table_000${index}`).click();
    await tab(page, `table_000${index}`).waitFor({ timeout: 5000 });
    await expectSelected(page, `table_000${index}`);
  }
}

async function expectSelected(page: Page, name: string) {
  await page.waitForFunction(
    (wanted) =>
      document
        .querySelector('[data-drop-zone="master"] [role="tab"][aria-selected="true"]')
        ?.textContent?.trim() === wanted,
    name,
    { timeout: 5000 },
  );
}

async function recordSaves(page: Page, valueOptions: object[] = []) {
  await page.evaluate((options) => {
    const internals = (
      window as unknown as { __TAURI_INTERNALS__: { invoke: (...args: unknown[]) => unknown } }
    ).__TAURI_INTERNALS__;
    const { invoke } = internals;
    const saved: unknown[] = [];
    Object.assign(window, { __saved: saved });
    internals.invoke = (...args: unknown[]) => {
      if (args[0] === "column_value_options") return Promise.resolve(options);
      if (String(args[0]).startsWith("update_row")) saved.push(args[0]);
      return invoke(...args);
    };
  }, valueOptions);
}

const savedOnce = (page: Page) =>
  page.waitForFunction(
    () => (window as unknown as { __saved: unknown[] }).__saved.length === 1,
    undefined,
    { timeout: 3000 },
  );

async function openDropDialog(page: Page, name: string) {
  await row(page, name).click();
  await expectSelected(page, name);
  await frames(page, 4);
  await row(page, name).click({ button: "right" });
  await page.getByRole("menuitem", { name: /^(Tabelle )?löschen/i }).click();
  const dialog = page.getByRole("dialog");
  await dialog.waitFor({ timeout: 5000 });
  return dialog;
}

scenario("Zeile öffnet beim Drücken und behält die Tastatur", async (page) => {
  await hold(page, "table_0002");
  await expectSelected(page, "table_0002");
  await page.mouse.up();
  await page.locator('[role="grid"]').first().waitFor({ timeout: 5000 });
  await frames(page, 6);
  expect(await page.locator('[data-drop-zone="master"] [role="tab"]').count()).toBe(1);
  expect(await focusedName(page)).toBe("table_0002");
  await page.keyboard.press("ArrowDown");
  expect(await focusedName(page)).toBe("table_0003");
  await page.keyboard.type("table_0007");
  expect(await focusedName(page)).toBe("table_0007");
  await page.keyboard.press("Enter");
  await expectSelected(page, "table_0007");
  await frames(page, 6);
  expect(await focusedName(page)).toBe("table_0007");
});

scenario("Rechte Taste, Strg und Knöpfe in der Zeile öffnen beim Drücken nichts", async (page) => {
  const tabs = page.locator('[data-drop-zone="master"] [role="tab"]');
  const box = await row(page, "table_0001").boundingBox();
  if (!box) throw new Error("Zeile fehlt");
  await page.mouse.move(box.x + 60, box.y + box.height / 2);
  await page.mouse.down({ button: "right" });
  await frames(page, 6);
  expect(await tabs.count()).toBe(0);
  await page.mouse.up({ button: "right" });
  await page.keyboard.press("Escape");
  await page.keyboard.down("Control");
  await page.mouse.down();
  await frames(page, 6);
  expect(await tabs.count()).toBe(0);
  await page.mouse.move(5, 5);
  await page.mouse.up();
  await page.keyboard.up("Control");
  await page.keyboard.press("Escape");
  const expander = row(page, "table_0001").locator("xpath=../button").first();
  const inner = await expander.boundingBox();
  if (!inner) throw new Error("Aufklapper fehlt");
  await page.mouse.move(inner.x + inner.width / 2, inner.y + inner.height / 2);
  await page.mouse.down();
  await frames(page, 6);
  expect(await tabs.count()).toBe(0);
  expect(await row(page, "table_0001").getAttribute("aria-expanded")).toBe("false");
  await page.mouse.up();
  await frames(page, 6);
  expect(await row(page, "table_0001").getAttribute("aria-expanded")).toBe("true");
});

scenario("Tab wechselt beim Drücken, lässt sich ziehen und gibt den Fokus weiter", async (page) => {
  await openTables(page, 3);
  const box = await tab(page, "table_0000").boundingBox();
  const last = await tab(page, "table_0002").boundingBox();
  if (!box || !last) throw new Error("Tabs fehlen");
  await page.mouse.move(box.x + 40, box.y + box.height / 2);
  await page.mouse.down();
  await expectSelected(page, "table_0000");
  const from = box.x + 40;
  const to = last.x + last.width - 10;
  for (let step = 1; step <= 24; step++) {
    await page.mouse.move(from + ((to - from) * step) / 24, box.y + box.height / 2);
    await page.waitForTimeout(14);
  }
  await page.waitForTimeout(150);
  await page.mouse.up();
  await page.waitForTimeout(250);
  const names = await page.locator('[data-drop-zone="master"] [role="tab"]').allInnerTexts();
  expect(names.map((name) => name.trim())).toEqual(["table_0001", "table_0002", "table_0000"]);
  await expectSelected(page, "table_0000");
  await tab(page, "table_0001").click();
  await expectSelected(page, "table_0001");
  await inGrid(page);
  await row(page, "table_0001").focus();
  await tab(page, "table_0001").click();
  await inGrid(page);
});

scenario("Abgebrochenes Ziehen von der Startseite bleibt auf der Startseite", async (page) => {
  await openTables(page, 2);
  await page.locator('nav[aria-label="Bereiche"] a[aria-label="Übersicht"]').click();
  const home = page.locator('a[aria-label="Übersicht"][aria-current="page"]');
  await home.waitFor({ timeout: 5000 });
  const box = await tab(page, "table_0000").boundingBox();
  if (!box) throw new Error("Tab fehlt");
  await page.mouse.move(box.x + 40, box.y + box.height / 2);
  await page.mouse.down();
  await expectSelected(page, "table_0000");
  await page.mouse.move(box.x + 120, box.y + box.height / 2, { steps: 12 });
  await page.keyboard.press("Escape");
  await page.mouse.up();
  await home.waitFor({ timeout: 5000 });
  await frames(page, 6);
  expect(await selectedTab(page).count()).toBe(0);
});

scenario("Bereich wechselt beim Drücken und nur einmal", async (page) => {
  await openTables(page, 1);
  const visited = await page.evaluate(() => history.length);
  const home = page.locator('nav[aria-label="Bereiche"] a[aria-label="Übersicht"]');
  const box = await home.boundingBox();
  if (!box) throw new Error("Bereich fehlt");
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.locator('a[aria-label="Übersicht"][aria-current="page"]').waitFor({ timeout: 5000 });
  await page.mouse.up();
  await frames(page, 6);
  expect(await page.evaluate(() => history.length)).toBe(visited + 1);
});

scenario("Schließen-Knopf im Tab wirkt erst beim Loslassen", async (page) => {
  await openTables(page, 2);
  const close = page.getByRole("button", { name: "table_0000 schließen" });
  const box = await close.boundingBox();
  if (!box) throw new Error("Knopf fehlt");
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await frames(page, 6);
  await expectSelected(page, "table_0001");
  expect(await tab(page, "table_0000").count()).toBe(1);
  await page.mouse.up();
  await tab(page, "table_0000").waitFor({ state: "detached", timeout: 5000 });
});

scenario("Alles Anklickbare bekommt in WebKit den Fokus", async (page) => {
  await openTables(page, 1);
  const missing = await page.evaluate(() =>
    [
      ...document.querySelectorAll(
        '[data-press], [data-sidebar="menu-button"], [data-sidebar="menu-sub-button"]',
      ),
    ]
      .filter((element) => !element.hasAttribute("tabindex"))
      .map((element) => element.outerHTML.slice(0, 120)),
  );
  expect(missing).toEqual([]);
});

scenario(
  "Große Liste: Ende, Pos1 und Buchstaben erreichen Zeilen außerhalb des Fensters",
  async (page) => {
    await row(page, "table_0001").click();
    await expectSelected(page, "table_0001");
    const reach = async (name: string) => {
      await page.waitForFunction(
        (wanted) => (document.activeElement as HTMLElement | null)?.dataset.name === wanted,
        name,
        { timeout: 3000 },
      );
    };
    await page.keyboard.type("table_3456");
    await reach("table_3456");
    await page.keyboard.press("ArrowDown");
    await reach("table_3457");
    await page.keyboard.press("ArrowUp");
    await page.keyboard.press("ArrowUp");
    await reach("table_3455");
  },
  5000,
);

scenario(
  "Große Liste: Wegscrollen verliert weder Scrollstand noch Tastatur",
  async (page) => {
    await row(page, "table_0003").click();
    await expectSelected(page, "table_0003");
    await frames(page, 6);
    await row(page, "table_0003").hover();
    for (let step = 0; step < 12; step++) {
      await page.mouse.wheel(0, 900);
      await frames(page, 2);
    }
    await frames(page, 6);
    const before = await scroller(page).evaluate((element) => element.scrollTop);
    expect(before).toBeGreaterThan(5000);
    await page.waitForTimeout(300);
    expect(await scroller(page).evaluate((element) => element.scrollTop)).toBe(before);
    await page.keyboard.press("ArrowDown");
    await page.waitForFunction(
      () => (document.activeElement as HTMLElement | null)?.dataset.name === "table_0004",
      undefined,
      { timeout: 3000 },
    );
  },
  5000,
);

scenario("Kürzel wirken nicht hinter einem Dialog", async (page) => {
  await openTables(page, 2);
  const dialog = await openDropDialog(page, "table_0001");
  const tabs = page.locator('[data-drop-zone="master"] [role="tab"]');
  const before = await tabs.count();
  for (const key of ["t", "w", "1", "b", "k", "e", "f"]) await pressMod(page, key);
  await page.waitForTimeout(300);
  expect(await tabs.count()).toBe(before);
  expect((await selectedTab(page).innerText()).trim()).toBe("table_0001");
  expect(await page.getByRole("dialog").count()).toBe(1);
  expect(await dialog.evaluate((element) => element.contains(document.activeElement))).toBe(true);
  expect(
    await page.evaluate(
      () =>
        document
          .querySelector<HTMLElement>('[data-focus-region="sidebar"]')
          ?.getBoundingClientRect().width ?? 0,
    ),
  ).toBeGreaterThan(100);
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "detached", timeout: 5000 });
  await pressMod(page, "t");
  await page.waitForFunction(
    (count) =>
      document.querySelectorAll('[data-drop-zone="master"] [role="tab"]').length === count + 1,
    before,
    { timeout: 5000 },
  );
});

scenario("Nach dem Schließen ist der Fokus sofort wieder auf der Zeile", async (page) => {
  const dialog = await openDropDialog(page, "table_0004");
  await page.keyboard.press("Escape");
  await frames(page, 1);
  expect(await focusedName(page)).toBe("table_0004");
  await dialog.waitFor({ state: "detached", timeout: 5000 });
  await frames(page, 4);
  expect(await focusedName(page)).toBe("table_0004");
});

scenario("Pfeil ab im Eingabefeld eines Dialogs bleibt im Dialog", async (page) => {
  const dialog = await openDropDialog(page, "table_0004");
  const input = dialog.getByRole("textbox").first();
  await input.fill("x");
  await page.evaluate(() =>
    window.addEventListener("keydown", (event) =>
      Object.assign(window, { __prevented: event.defaultPrevented }),
    ),
  );
  await page.keyboard.press("ArrowDown");
  expect(
    await page.evaluate(() => (window as unknown as { __prevented: boolean }).__prevented),
  ).toBe(false);
  expect(await input.evaluate((element) => element === document.activeElement)).toBe(true);
});

scenario("Meldungen bleiben bei offenem Dialog klickbar", async (page) => {
  const dialog = await openDropDialog(page, "table_0004");
  await dialog.getByRole("textbox").first().fill("halb");
  await page.evaluate(async () => {
    const path = "/src/lib/result-toast.ts";
    const { resultToast } = (await import(path)) as {
      resultToast: (text: string, options: object) => void;
    };
    resultToast("Verbindung steht", {
      duration: 20_000,
      action: {
        label: "Details",
        onClick: () => Object.assign(window, { __toastUsed: true }),
      },
    });
  });
  await page.locator("[data-sonner-toast]").getByRole("button", { name: "Details" }).click({
    timeout: 5000,
  });
  await page.waitForTimeout(300);
  expect(
    await page.evaluate(() => (window as unknown as { __toastUsed?: boolean }).__toastUsed),
  ).toBe(true);
  expect(await dialog.count()).toBe(1);
  expect(await dialog.getByRole("textbox").first().inputValue()).toBe("halb");
});

scenario("Strg+A markiert nur in Textfeldern", async (page) => {
  const taken = async () => {
    const prevented = page.evaluate(
      () =>
        new Promise<boolean>((resolve) =>
          document.addEventListener(
            "keydown",
            function read(event) {
              if (event.key.toLowerCase() !== "a") return;
              document.removeEventListener("keydown", read, true);
              setTimeout(() => resolve(event.defaultPrevented));
            },
            true,
          ),
        ),
    );
    const mac = await page.evaluate(() => /mac/i.test(navigator.platform));
    await page.keyboard.press(`${mac ? "Meta" : "Control"}+a`);
    return prevented;
  };
  await row(page, "table_0001").focus();
  expect(await taken()).toBe(true);
  expect(await page.evaluate(() => window.getSelection()?.toString() ?? "")).toBe("");
  await page.locator('[data-focus-region="sidebar"] input').first().fill("abc");
  expect(await taken()).toBe(false);
});

scenario(
  "Pfeil auf lässt die Zeile unter der festen Kopfzeile hervorkommen",
  async (page) => {
    await row(page, "table_0030").click();
    await expectSelected(page, "table_0030");
    for (let step = 0; step < 25; step++) await page.keyboard.press("ArrowUp");
    await frames(page, 6);
    expect(await focusedName(page)).toBe("table_0005");
    expect(
      await page.evaluate(() => {
        const box = (document.activeElement as HTMLElement).getBoundingClientRect();
        const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
        return document.activeElement?.contains(hit);
      }),
    ).toBe(true);
  },
  400,
);

scenario("Kachel der Startseite öffnet beim Drücken", async (page) => {
  const tile = page.locator("[data-atlas-index='0']");
  await tile.waitFor({ timeout: 10_000 });
  const name = ((await tile.getAttribute("aria-label")) ?? "").split(",")[0];
  const box = await tile.boundingBox();
  if (!box) throw new Error("Kachel fehlt");
  await page.mouse.move(box.x + 20, box.y + 20);
  await page.mouse.down();
  await expectSelected(page, name);
  await page.mouse.up();
  await inGrid(page);
});

scenario(
  "Verbindungen: Gruppe wählt beim Drücken, Karten folgen der Tastatur",
  async (page) => {
    await page.goto(`${base}/connections`, { waitUntil: "domcontentloaded" });
    const groups = page.getByRole("navigation", { name: "Servergruppen" }).locator("button");
    await groups.nth(1).waitFor({ timeout: 20_000 });
    const box = await groups.nth(1).boundingBox();
    if (!box) throw new Error("Gruppe fehlt");
    await page.mouse.move(box.x + 30, box.y + box.height / 2);
    await page.mouse.down();
    await page.waitForFunction(
      () =>
        document
          .querySelectorAll("nav[aria-label='Servergruppen'] button")[1]
          ?.className.includes("bg-accent font-semibold"),
      undefined,
      { timeout: 3000 },
    );
    await page.mouse.up();
    const focusedGroup = () =>
      page.evaluate(() =>
        [...document.querySelectorAll("nav[aria-label='Servergruppen'] button")].indexOf(
          document.activeElement as Element,
        ),
      );
    expect(await focusedGroup()).toBe(1);
    await page.keyboard.press("ArrowDown");
    expect(await focusedGroup()).toBe(2);
    await page.keyboard.press("Home");
    await page.keyboard.press("Enter");
    const card = () =>
      page.evaluate(() => (document.activeElement as HTMLElement | null)?.dataset.card ?? null);
    const reach = (name: string) =>
      page.waitForFunction(
        (wanted) => (document.activeElement as HTMLElement | null)?.dataset.card === wanted,
        name,
        { timeout: 4000 },
      );
    const first = page.locator("article[data-card]").first();
    await first.locator("h3").click();
    const start = await first.getAttribute("data-card");
    expect(await card()).toBe(start);
    await page.keyboard.press("ArrowRight");
    expect(await card()).not.toBe(start);
    await page.keyboard.type("lager 58");
    await reach("Lager 58");
    await page.keyboard.press("Home");
    await reach(start ?? "");
  },
  50,
  60,
);

scenario(
  "Erweiterte Suche: Treffer wählt beim Drücken, Ende erreicht den letzten",
  async (page) => {
    await page.getByRole("button", { name: "Erweiterte Suche" }).click();
    const hits = page.getByRole("region", { name: "Suchergebnisse" }).locator("button");
    await hits.nth(3).waitFor({ timeout: 20_000 });
    const box = await hits.nth(2).boundingBox();
    if (!box) throw new Error("Treffer fehlt");
    await page.mouse.move(box.x + 40, box.y + box.height / 2);
    await page.mouse.down();
    await page.waitForFunction(
      () =>
        document
          .querySelectorAll("section[aria-label='Suchergebnisse'] button")[2]
          ?.classList.contains("bg-muted"),
      undefined,
      { timeout: 3000 },
    );
    await page.mouse.up();
    const text = () => page.evaluate(() => document.activeElement?.textContent ?? "");
    const third = await text();
    await page.keyboard.press("ArrowDown");
    expect(await text()).not.toBe(third);
    await page.keyboard.press("End");
    await page.waitForFunction(
      () => {
        const active = document.activeElement?.closest<HTMLElement>("[data-index]");
        return Number(active?.dataset.index) > 1000;
      },
      undefined,
      { timeout: 4000 },
    );
  },
  2000,
);

scenario(
  "Leistung: Drücken, Pfeile, Buchstaben und Dialogsperre bleiben bei 5000 Zeilen billig",
  async (page) => {
    await row(page, "table_0001").click();
    await expectSelected(page, "table_0001");
    await page.locator('[role="grid"]').first().waitFor({ timeout: 5000 });
    await page.waitForTimeout(500);
    const result = await page.evaluate(async () => {
      const internals = (
        window as unknown as { __TAURI_INTERNALS__: { invoke: (name: string) => unknown } }
      ).__TAURI_INTERNALS__;
      const original = internals.invoke;
      const reads: string[] = [];
      internals.invoke = (name: string, ...rest: unknown[]) => {
        if (name === "fetch_table_rows") reads.push(name);
        return (original as (...args: unknown[]) => unknown)(name, ...rest);
      };
      const spread = (values: number[]) => {
        const sorted = [...values].sort((a, b) => a - b);
        return {
          median: Number(sorted[Math.floor(sorted.length / 2)].toFixed(2)),
          p95: Number(sorted[Math.ceil(sorted.length * 0.95) - 1].toFixed(2)),
        };
      };
      const press = (key: string, ctrlKey = false) => {
        const start = performance.now();
        document.activeElement?.dispatchEvent(
          new KeyboardEvent("keydown", { key, ctrlKey, bubbles: true, cancelable: true }),
        );
        return performance.now() - start;
      };
      const frame = () => new Promise(requestAnimationFrame);
      const arrows: number[] = [];
      const letters: number[] = [];
      const chords: number[] = [];
      for (let index = 0; index < 60; index++) {
        arrows.push(press("ArrowDown"));
        await frame();
      }
      for (let index = 0; index < 20; index++) {
        letters.push(press(index % 2 ? "v" : "t"));
        await frame();
        await frame();
      }
      for (let index = 0; index < 40; index++) chords.push(press("F19", true));
      const rows = document.querySelectorAll('[data-sidebar="menu-item"]').length;
      return {
        arrow: spread(arrows),
        letter: spread(letters),
        chord: spread(chords),
        rows,
        reads: reads.length,
      };
    });
    console.log(`native-control: ${JSON.stringify(result)}`);
    expect(result.arrow.p95).toBeLessThan(40);
    expect(result.letter.p95).toBeLessThan(40);
    expect(result.chord.p95).toBeLessThan(10);
    expect(result.rows).toBeLessThan(200);
    expect(result.reads).toBe(0);
  },
  5000,
);

scenario(
  "Inaktiver Tab landet neben dem aktiven, Zelleneingabe übersteht den Tabwechsel",
  async (page) => {
    await openTables(page, 3);
    await recordSaves(page);
    const start = await tab(page, "table_0000").boundingBox();
    const target = await page.locator('[data-focus-region="content"]').last().boundingBox();
    if (!start || !target) throw new Error("Tab oder Inhalt fehlt");
    const from = { x: start.x + 40, y: start.y + start.height / 2 };
    const to = { x: target.x + target.width - 30, y: target.y + target.height / 2 };
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    for (let step = 1; step <= 24; step++) {
      await page.mouse.move(
        from.x + ((to.x - from.x) * step) / 24,
        from.y + ((to.y - from.y) * step) / 24,
      );
      await page.waitForTimeout(16);
    }
    await page.waitForTimeout(250);
    await page.mouse.up();
    const panes = () =>
      page.evaluate(() =>
        [...document.querySelectorAll("[data-pane-strip]")].map((strip) =>
          [...strip.querySelectorAll<HTMLElement>("[data-tab-key]")].map((entry) =>
            entry.dataset.tabKey?.slice(-4),
          ),
        ),
      );
    await page.locator("[data-pane-strip='1'] [data-tab-key]").waitFor({ timeout: 5000 });
    expect(await panes()).toEqual([["0002"], ["0000"]]);
    await page.evaluate(async () => {
      const path = "/src/lib/split-view.ts";
      const { useSplitView } = (await import(path)) as {
        useSplitView: { getState: () => { moveTab: (key: string, pane: number) => void } };
      };
      useSplitView.getState().moveTab("table:public.table_0001", 0);
    });
    const pane = page.locator('[data-drop-zone="pane:0"]');
    const cell = pane.locator('tbody tr[data-index="1"] td[data-col="col_1"]').first();
    await cell.waitFor({ timeout: 5000 });
    await page.waitForTimeout(400);
    await cell.click();
    await page.keyboard.press("F2");
    await pane.locator("tbody input").first().fill("geändert");
    await page.locator('[data-pane-strip="0"] [role="tab"][aria-selected="false"]').click();
    await savedOnce(page);
  },
);

scenario("Esc setzt ohne vorherigen Fokus keinen Rahmen auf eine Schaltfläche", async (page) => {
  await page.locator('[data-atlas-index="0"]').waitFor();
  await pressMod(page, "k");
  await page.waitForFunction(() => document.activeElement?.closest('[role="dialog"]'));
  await page.keyboard.press("Escape");
  await page.locator('[role="dialog"]').waitFor({ state: "detached" });
  await frames(page);
  expect(await page.evaluate(() => document.activeElement === document.body)).toBe(true);
});

scenario("Kachel nach dem Suchfeld der Startseite gibt dem Raster die Tastatur", async (page) => {
  await page.getByPlaceholder("Tabelle finden").click();
  await page.locator('[data-atlas-index="0"]').click();
  await inGrid(page);
});

scenario("Befehl aus der Menüleiste speichert eine offene Zelleneingabe", async (page) => {
  await recordSaves(page);
  await openTables(page, 1);
  await page.locator('tbody tr[data-index="1"] td[data-col="col_1"]').first().click();
  await page.keyboard.press("F2");
  const input = page.locator("tbody input").first();
  await input.fill("geändert");
  const run = (command: string) =>
    page.evaluate(async (id) => {
      const path = "/src/lib/app-menu.ts";
      const { runMenuCommand } = (await import(path)) as { runMenuCommand: (id: string) => void };
      runMenuCommand(id);
    }, command);
  await run("view.zoomIn");
  await frames(page, 4);
  expect(await input.inputValue({ timeout: 1000 })).toBe("geändert");
  await run("tab.newQuery");
  await savedOnce(page);
});

scenario("Auswahl in einer Werteliste übersteht den Klick auf eine andere Zelle", async (page) => {
  await recordSaves(page, [{ column: "col_1", values: ["offen", "bezahlt"] }]);
  await openTables(page, 1);
  await page.locator('tbody tr[data-index="1"] td[data-col="col_1"]').first().click();
  await page.keyboard.press("F2");
  await page.locator("tbody select").first().selectOption("bezahlt");
  await page.locator('tbody tr[data-index="4"] td[data-col="col_2"]').first().click();
  await savedOnce(page);
});

scenario("Strg+A markiert im Datengitter alle Zellen", async (page) => {
  await openTables(page, 1);
  const cell = page.locator('tbody tr[data-index="1"] td[data-col="col_1"]').first();
  await cell.click();
  await page.evaluate(() =>
    Object.assign(window, {
      __idle: document.querySelector('tr[data-index="5"] td[data-col="col_2"]')?.className,
    }),
  );
  const mac = await page.evaluate(() => /mac/i.test(navigator.platform));
  await page.keyboard.press(`${mac ? "Meta" : "Control"}+a`);
  await frames(page);
  expect(
    await page.evaluate(
      () =>
        document.querySelector('tr[data-index="5"] td[data-col="col_2"]')?.className ===
        (window as unknown as { __idle: string }).__idle,
    ),
  ).toBe(false);
  expect(await page.evaluate(() => window.getSelection()?.toString() ?? "")).toBe("");
});

scenario(
  "Klick ins Leere gibt die Tastatur ab, Scrollen holt sie nicht zurück",
  async (page) => {
    await row(page, "table_0003").click();
    await expectSelected(page, "table_0003");
    await frames(page, 6);
    await page.evaluate(() => (document.activeElement as HTMLElement).blur());
    await row(page, "table_0003").hover();
    for (let step = 0; step < 6; step++) {
      await page.mouse.wheel(0, 900);
      await frames(page, 2);
    }
    await frames(page, 6);
    expect(await page.evaluate(() => document.activeElement?.tagName)).not.toBe("UL");
  },
  5000,
);

scenario(
  "In der Schublade mit verknüpften Daten bleibt nur deren Gitter bedienbar",
  async (page) => {
    await openTables(page, 1);
    await page.evaluate(async () => {
      const path = "/src/lib/fk-drawer-stack.ts";
      const { useFkDrawerStack } = (await import(path)) as {
        useFkDrawerStack: { getState: () => { push: (entry: object) => void } };
      };
      useFkDrawerStack.getState().push({ schema: "public", table: "table_0002", filter: "id = 1" });
    });
    const drawer = page.locator("[data-fk-drawer]");
    await drawer.locator('td[data-col="col_1"]').first().click({ timeout: 10_000 });
    const tabs = page.locator('[data-drop-zone="master"] [role="tab"]');
    await pressMod(page, "t");
    await page.waitForTimeout(300);
    expect(await tabs.count()).toBe(1);
    await pressMod(page, "f");
    const search = page.locator('input[placeholder$="suchen…"]:visible');
    await drawer.locator('input[placeholder$="suchen…"]').first().waitFor({ timeout: 4000 });
    expect(await search.count()).toBe(
      await drawer.locator('input[placeholder$="suchen…"]:visible').count(),
    );
  },
);

import { expect, test } from "bun:test";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { chromium, type Page, webkit } from "playwright";
import manifest from "../package.json";
import { featureStorageKey, NEW_FEATURES } from "../src/lib/new-features";
import config from "../src-tauri/tauri.conf.json";
import { seedAiWorkspace } from "./fixtures/ai-workspace";

type StoredSession = { messages: { text: string; rich?: { type: string }[] }[] };

const aiHistory = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<string>((resolve) => {
        const request = indexedDB.open("l8db.ai");
        request.onupgradeneeded = () => request.transaction?.abort();
        request.onerror = () => resolve("[]");
        request.onsuccess = () => {
          const database = request.result;
          const all = database.transaction("sessions").objectStore("sessions").getAll();
          all.onsuccess = () => {
            database.close();
            resolve(JSON.stringify(all.result));
          };
        };
      }),
  );

async function waitForHistory(page: Page, check: (sessions: StoredSession[]) => boolean) {
  const deadline = Date.now() + 10_000;
  while (!check(JSON.parse(await aiHistory(page)))) {
    if (Date.now() > deadline) throw new Error("AI-Verlauf wurde nicht gespeichert");
    await Bun.sleep(100);
  }
}

const enabled = process.env.L8DB_AI_BROWSER ?? process.env.L8DB_PRODUCTION_BROWSER;
test.skipIf(!enabled)(
  "AI island supports native context, streaming, approval, cancellation and safe API persistence under CSP",
  async () => {
    const root = resolve("dist");
    const policy = Object.entries(config.app.security.csp)
      .map(([name, value]) => `${name} ${value}`)
      .join("; ");
    const server = Bun.serve({
      port: 0,
      async fetch(request) {
        const pathname = new URL(request.url).pathname;
        const path = resolve(root, `.${pathname}`);
        if (!path.startsWith(`${root}/`) && path !== root)
          return new Response(null, { status: 403 });
        const file = Bun.file(path);
        if (pathname !== "/" && (await file.exists())) return new Response(file);
        return new Response(Bun.file(resolve(root, "index.html")), {
          headers: { "Content-Type": "text/html", "Content-Security-Policy": policy },
        });
      },
    });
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
      await page.goto(`http://localhost:${server.port}/`);
      await page.getByRole("button", { name: "AI-Arbeitsbereich", exact: true }).click();
      const panel = page.getByRole("complementary", { name: "AI-Arbeitsbereich", exact: true });
      await page.waitForFunction(() => document.fonts.status === "loaded");
      await page.screenshot({ path: resolve(tmpdir(), "l8db-ai-panel-redesign.png") });
      expect(await page.getByLabel("AI-Anbieter auswählen", { exact: true }).count()).toBe(0);
      expect(await panel.getByText("Native Fähigkeiten & Konfiguration").count()).toBe(0);
      const resize = page.getByRole("separator", { name: "AI-Panelbreite anpassen" });
      await resize.focus();
      const oldWidth = Number(await resize.getAttribute("aria-valuenow"));
      await resize.press("ArrowLeft");
      expect(Number(await resize.getAttribute("aria-valuenow"))).toBe(oldWidth + 16);
      const bounds = await resize.boundingBox();
      if (!bounds) throw new Error("Resize handle is not visible");
      expect(bounds.height).toBeGreaterThan(100);
      expect(bounds.width).toBeGreaterThanOrEqual(8);
      await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
      await page.mouse.down();
      await page.mouse.move(bounds.x + bounds.width / 2 - 60, bounds.y + bounds.height / 2, {
        steps: 6,
      });
      await page.mouse.up();
      expect(Number(await resize.getAttribute("aria-valuenow"))).toBe(oldWidth + 76);
      expect(await page.evaluate(() => window.getSelection()?.toString())).toBe("");

      const fastToggle = panel.getByRole("button", { name: "Fast-Modus", exact: true });
      expect(await fastToggle.getAttribute("aria-pressed")).toBe("false");
      await fastToggle.click();
      expect(await fastToggle.getAttribute("aria-pressed")).toBe("true");
      await fastToggle.click();
      const composer = panel.getByLabel("Nachricht an AI");
      const growth = await composer.evaluate((node) => {
        const textarea = node as HTMLTextAreaElement;
        const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
        const type = (value: string) => {
          const start = performance.now();
          setter?.call(textarea, value);
          textarea.dispatchEvent(new Event("input", { bubbles: true }));
          return { ms: performance.now() - start, height: textarea.offsetHeight };
        };
        const base = textarea.offsetHeight;
        const steps = Array.from({ length: 200 }, (_, line) =>
          type(
            Array.from({ length: line + 1 }, (_, row) => `SELECT ${row} FROM orders`).join("\n"),
          ),
        );
        const paste = type(Array.from({ length: 5000 }, (_, row) => `-- row ${row}`).join("\n"));
        const scrolls = textarea.scrollHeight > textarea.clientHeight;
        type("");
        const ms = steps.map((step) => step.ms).sort((a, b) => a - b);
        return {
          base,
          third: steps[2].height,
          capped: steps.at(-1)?.height ?? 0,
          paste,
          scrolls,
          reset: textarea.offsetHeight,
          median: ms[Math.floor(ms.length / 2)],
          p95: ms[Math.floor(ms.length * 0.95)],
          viewport: window.innerHeight,
        };
      });
      console.info("AI composer growth", growth);
      expect(growth.third).toBeGreaterThan(growth.base);
      expect(growth.capped).toBeLessThanOrEqual(Math.min(8 * 24 + 6, growth.viewport * 0.4) + 1);
      expect(growth.capped).toBeGreaterThan(growth.third);
      expect(growth.paste.height).toBe(growth.capped);
      expect(growth.scrolls).toBe(true);
      expect(growth.reset).toBe(growth.base);
      expect(growth.median).toBeLessThan(8);
      expect(growth.p95).toBeLessThan(16);
      expect(growth.paste.ms).toBeLessThan(50);

      await panel.getByRole("button", { name: "Anbieter und Modell auswählen" }).click();
      await page.getByRole("radio", { name: "Gemini CLI", exact: true }).click();
      await page.getByRole("radio", { name: "Eigene Modell-ID …", exact: true }).click();
      await page.getByLabel("Modell-ID", { exact: true }).fill("private-model");
      expect(await page.getByLabel("Modell-ID", { exact: true }).inputValue()).toBe(
        "private-model",
      );
      await page.getByRole("radio", { name: "Fixture model", exact: true }).click();
      await page.keyboard.press("Escape");
      await panel.getByRole("button", { name: "Reasoning auswählen" }).click();
      await page.getByRole("menuitemradio", { name: "high" }).click();
      await panel.getByLabel("Nachricht an AI").fill("@Anal");
      await panel.getByRole("option", { name: "Analytics Verbindung", exact: true }).click();
      await panel.getByRole("button", { name: "Kontext", exact: true }).click();
      expect(
        await page
          .getByRole("menuitemcheckbox", { name: /^Analytics/ })
          .getAttribute("aria-checked"),
      ).toBe("true");
      const skillsSeenKey = featureStorageKey("ai.context.skills");
      const skillsAreNew = manifest.version === NEW_FEATURES["ai.context.skills"];
      if (skillsAreNew)
        expect(await page.evaluate((key) => localStorage.getItem(key), skillsSeenKey)).toBeNull();
      await page.keyboard.press("Escape");
      await panel
        .getByRole("button", { name: "Anhänge, Wissen, Skills und MCP-Server", exact: true })
        .click();
      const skill = page.getByRole("menuitemcheckbox", { name: /^SQL review/ });
      await skill.click();
      if (skillsAreNew)
        await page.waitForFunction((key) => localStorage.getItem(key) === "1", skillsSeenKey);
      expect(await skill.getAttribute("aria-checked")).toBe("true");
      await page.keyboard.press("Escape");
      await panel.getByLabel("Nachricht an AI").fill("Inspect the selected databases");
      await panel.getByRole("button", { name: "Nachricht senden", exact: true }).click();
      await panel.getByText("Read fixture schema", { exact: true }).waitFor();
      expect(await panel.getByText("Streamed schema", { exact: true }).isVisible()).toBe(true);
      const first = await page.evaluate(
        () =>
          (window as unknown as { aiFixture: { requests: Record<string, unknown>[] } }).aiFixture
            .requests[0],
      );
      expect(first.profile).toMatchObject({
        provider: "gemini-cli",
        model: "fixture-model",
        effort: "high",
      });
      expect((first.connections as { id: string }[]).map((entry) => entry.id)).toEqual([
        "perf",
        "mentioned",
      ]);
      expect(first.skills).toEqual(["/tmp/ai-fixture/.agents/skills/sql/SKILL.md"]);
      expect(first).toMatchObject({ allowWrites: false, allowDdl: false });
      await panel.getByRole("button", { name: "Weitere Aktionen", exact: true }).click();
      await page.getByRole("menuitem", { name: "Im Arbeitsbereich öffnen" }).click();
      await page.waitForURL("**/ai");
      await page
        .getByRole("separator", { name: "AI-Panelbreite anpassen" })
        .waitFor({ state: "hidden" });
      await panel.getByRole("button", { name: "Agent stoppen" }).waitFor();
      await page.screenshot({ path: resolve(tmpdir(), "l8db-ai-workspace-redesign.png") });
      await panel.getByRole("button", { name: "Erlauben", exact: true }).click();
      await panel
        .getByLabel("Describe schema focus", { exact: true })
        .fill("Users and relationships");
      await panel.getByRole("button", { name: "Antwort senden", exact: true }).click();
      await panel.getByText("complete.", { exact: true }).waitFor();
      expect(
        await page.evaluate(
          () =>
            (window as unknown as { aiFixture: { responses: Record<string, unknown>[] } }).aiFixture
              .responses[0].answer,
        ),
      ).toEqual({ answers: { goal: { answers: ["Users and relationships"] } } });
      await waitForHistory(page, (sessions) =>
        sessions.some(
          (session) => session.messages.at(-1)?.text === "Streamed schema \n\ncomplete.",
        ),
      );
      const usagePanel = panel.getByRole("region", { name: "Kontext, Tokens und Kosten" });
      expect(await usagePanel.textContent()).toBe("4%");
      expect(await usagePanel.textContent()).not.toContain("Eingabe");
      await usagePanel.getByRole("button", { name: "Nutzungsdetails anzeigen" }).click();
      const usageDetails = page.getByRole("dialog", { name: "Nutzungsdetails" });
      expect(await usageDetails.textContent()).toContain("1.234 / 32.000");
      await usageDetails.getByText("Berechnung & weitere Details", { exact: true }).click();
      expect(await usageDetails.textContent()).toContain("20 Tokens");
      const usageBounds = await usageDetails.boundingBox();
      expect(usageBounds?.height).toBeLessThan(600);
      expect((usageBounds?.y ?? 0) + (usageBounds?.height ?? 0)).toBeLessThan(
        (page.viewportSize()?.height ?? 720) + 1,
      );
      await page.keyboard.press("Escape");
      const persisted =
        (await page.evaluate(() => localStorage.getItem("l8db.ai"))) + (await aiHistory(page));
      expect(persisted).not.toContain("postgresql://");
      expect(persisted).not.toContain("connectionString");
      expect(persisted).toContain("totalTokens");
      await panel.getByLabel("Nachricht an AI").fill("Continue");
      await panel.getByRole("button", { name: "Nachricht senden", exact: true }).click();
      await panel.getByRole("button", { name: "Agent stoppen", exact: true }).click();
      await page.waitForFunction(
        () =>
          (window as unknown as { aiFixture: { cancels: string[] } }).aiFixture.cancels.length ===
          1,
      );
      await panel.getByRole("button", { name: "Anbieter und Modell auswählen" }).click();
      await page.getByRole("radio", { name: "OpenAI · API", exact: true }).click();
      await page.keyboard.press("Escape");
      await page.getByRole("button", { name: "KI-Einstellungen", exact: true }).click();
      await panel
        .getByLabel("API-Schlüssel", { exact: true })
        .fill("fixture-api-key-never-persist");
      await panel.getByRole("button", { name: "Schlüssel speichern", exact: true }).click();
      await page.waitForFunction(() =>
        (window as unknown as { aiFixture: { keys: string[] } }).aiFixture.keys.includes("openai"),
      );
      expect(
        (await page.evaluate(() => localStorage.getItem("l8db.ai"))) + (await aiHistory(page)),
      ).not.toContain("fixture-api-key-never-persist");
      await page.getByRole("button", { name: "KI-Einstellungen", exact: true }).click();
      await panel.getByRole("button", { name: "Anbieter und Modell auswählen" }).click();
      await page.getByRole("radio", { name: "OpenAI-compatible · API", exact: true }).click();
      await page.keyboard.press("Escape");
      await page.getByRole("button", { name: "KI-Einstellungen", exact: true }).click();
      await panel.getByLabel("API-Endpoint", { exact: true }).fill("http://localhost:11434/v1");
      await page.getByRole("button", { name: "KI-Einstellungen", exact: true }).click();
      await panel.getByLabel("Nachricht an AI").fill("Test local model without API key");
      await panel.getByRole("button", { name: "Nachricht senden", exact: true }).click();
      await panel.getByText("Local compatible response", { exact: true }).waitFor();
      expect(await panel.getByText("complete.", { exact: true }).count()).toBe(0);
      expect(
        await panel.getByText("Inspect the selected databases", { exact: true }).isVisible(),
      ).toBe(true);
      await page.goto(`http://localhost:${server.port}/ai`);
      await page
        .getByRole("complementary", { name: "AI-Arbeitsbereich", exact: true })
        .getByLabel("Nachricht an AI")
        .waitFor();
      expect(await page.locator("#ai-page-surface").getByRole("complementary").isVisible()).toBe(
        true,
      );
      await panel.getByLabel("Nachricht an AI").fill("empty-schema");
      await panel.getByRole("button", { name: "Nachricht senden", exact: true }).click();
      const approval = panel.getByRole("group", { name: "Agent benötigt eine Entscheidung" });
      await approval.getByText("MCP-Zugriff bestätigen", { exact: true }).last().waitFor();
      expect(await approval.getByRole("textbox").count()).toBe(0);
      expect(await approval.getByText("Demo", { exact: true }).isVisible()).toBe(true);
      await approval.getByRole("button", { name: "Erlauben", exact: true }).click();
      await panel.getByRole("button", { name: "Nachricht senden", exact: true }).waitFor();
      await panel.getByLabel("Nachricht an AI").fill("schema-form");
      await panel.getByRole("button", { name: "Nachricht senden", exact: true }).click();
      await approval.getByRole("button", { name: "Schema", exact: true }).click();
      await approval.getByLabel("Begründung", { exact: false }).fill("Explore structure");
      await approval.getByRole("button", { name: "Antwort senden", exact: true }).click();
      await page.waitForFunction(
        () =>
          (
            window as unknown as {
              aiFixture: { responses: { answer: { content?: { scope?: string } } }[] };
            }
          ).aiFixture.responses.at(-1)?.answer.content?.scope === "Schema",
      );
      await panel.getByLabel("Nachricht an AI").fill("choice-fixture");
      await panel.getByRole("button", { name: "Nachricht senden", exact: true }).click();
      await approval.getByRole("button", { name: /^Schema.*Inspect structure/ }).click();
      await approval.getByRole("button", { name: "Antwort senden", exact: true }).click();
      await page.waitForFunction(
        () =>
          (
            window as unknown as {
              aiFixture: {
                responses: { answer: { answers?: { scope?: { answers: string[] } } } }[];
              };
            }
          ).aiFixture.responses.at(-1)?.answer.answers?.scope?.answers[0] === "Schema",
      );
      await panel.getByLabel("Nachricht an AI").fill("rich-fixture");
      await panel.getByRole("button", { name: "Nachricht senden", exact: true }).click();
      await approval.getByText("Write fixture row", { exact: true }).waitFor();
      await panel.getByAltText("Bild aus Agent-Ergebnis").waitFor();
      expect(await panel.getByText("SQL proposal", { exact: true }).isVisible()).toBe(true);
      const answerTable = panel.getByRole("table");
      expect(
        await answerTable.getByRole("columnheader", { name: "Column", exact: true }).isVisible(),
      ).toBe(true);
      expect(await answerTable.getByRole("cell", { name: "id", exact: true }).isVisible()).toBe(
        true,
      );
      expect(
        await answerTable.getByRole("cell", { name: "name|alias", exact: true }).isVisible(),
      ).toBe(true);
      expect(
        await answerTable
          .getByRole("cell", { name: "text | value", exact: true })
          .locator("code")
          .count(),
      ).toBe(1);
      expect(
        await answerTable
          .getByRole("cell", { name: "a`|b", exact: true })
          .locator("code")
          .textContent(),
      ).toBe("a`|b");
      expect(
        await answerTable.getByRole("cell", { name: "`unfinished", exact: true }).isVisible(),
      ).toBe(true);
      expect(
        await answerTable.getByRole("cell", { name: "retained", exact: true }).isVisible(),
      ).toBe(true);
      expect(await answerTable.getByRole("row").count()).toBe(5);
      expect(await answerTable.textContent()).not.toContain("---");
      expect(await panel.getByText("Plan", { exact: true }).count()).toBeGreaterThan(0);
      expect(await panel.getByText("query.sql", { exact: true }).count()).toBeGreaterThan(0);
      expect(await panel.getByText("Tool verwendet", { exact: false }).count()).toBe(0);
      expect(
        await panel.getByText("execute_query ausgeführt", { exact: true }).count(),
      ).toBeGreaterThan(0);
      const toolResultLabel = await panel
        .getByRole("button")
        .filter({ hasText: "execute_query" })
        .last()
        .innerText();
      expect(toolResultLabel.match(/execute_query/g)).toHaveLength(1);
      await approval.getByRole("button", { name: "Ablehnen", exact: true }).click();
      await approval.getByLabel("Describe schema focus", { exact: true }).fill("Keep read only");
      await approval.getByRole("button", { name: "Antwort senden", exact: true }).click();
      await page.waitForFunction(
        () =>
          (
            window as unknown as { aiFixture: { approvals: { allow: boolean }[] } }
          ).aiFixture.approvals.at(-1)?.allow === false,
      );
      await waitForHistory(page, (sessions) =>
        sessions.some((session) =>
          session.messages.some((message) => message.rich?.some((block) => block.type === "image")),
        ),
      );
      await waitForHistory(page, (sessions) =>
        JSON.stringify(sessions).includes('"outcome":"denied"'),
      );
      await page.reload();
      await panel.getByRole("button", { name: /^empty-schema/ }).click();
      await panel.getByAltText("Bild aus Agent-Ergebnis").waitFor();
      expect(await panel.getByText("SQL proposal", { exact: true }).isVisible()).toBe(true);
      await panel
        .getByRole("button", { name: /Schritte/ })
        .last()
        .click();
      expect(await panel.getByText("Write fixture row", { exact: true }).last().isVisible()).toBe(
        true,
      );
      expect(await panel.getByText("Abgelehnt", { exact: true }).last().isVisible()).toBe(true);
      const savedHistory = await aiHistory(page);
      await page.evaluate(() => {
        const original = IDBObjectStore.prototype.put;
        Object.assign(window, { aiStorageFull: true });
        IDBObjectStore.prototype.put = function (...args: Parameters<IDBObjectStore["put"]>) {
          if ((window as unknown as { aiStorageFull: boolean }).aiStorageFull)
            throw new DOMException("Quota exceeded", "QuotaExceededError");
          return original.apply(this, args);
        };
      });
      await panel.getByRole("button", { name: "Neues Gespräch", exact: true }).click();
      await panel.getByLabel("Nachricht an AI").fill("quota-fixture");
      await panel.getByRole("button", { name: "Nachricht senden", exact: true }).click();
      const storageError = panel
        .getByRole("alert")
        .filter({ hasText: "AI-Daten konnten nicht lokal gespeichert werden" });
      await storageError.waitFor();
      expect(await aiHistory(page)).toBe(savedHistory);
      await page.evaluate(() => Object.assign(window, { aiStorageFull: false }));
      await panel.getByRole("button", { name: "Aktionen für quota-fixture", exact: true }).click();
      await page.getByRole("menuitem", { name: "quota-fixture löschen", exact: true }).click();
      await waitForHistory(page, (sessions) => JSON.stringify(sessions).includes('"deleted":true'));
      await storageError.waitFor({ state: "hidden" });
      const recoveredHistory = await aiHistory(page);
      expect(recoveredHistory).toContain('"deleted":true');
      expect(recoveredHistory).toContain("SQL proposal");
      expect(recoveredHistory).not.toContain("persistenceError");
      await panel.getByRole("button", { name: "Neues Gespräch", exact: true }).click();
      await panel.getByLabel("Nachricht an AI").fill("Benenne das Gespräch.");
      await panel.getByRole("button", { name: "Nachricht senden", exact: true }).click();
      await panel.getByText("Titel gesetzt.", { exact: true }).waitFor();
      expect(
        await page.evaluate(
          () =>
            (
              window as unknown as { aiFixture: { responses: { answer: unknown }[] } }
            ).aiFixture.responses.at(-1)?.answer,
        ),
      ).toEqual({ ok: true, text: "Titel gesetzt: Umsatz je Kunde" });
      const heading = panel.getByRole("heading", { name: "Umsatz je Kunde", exact: true });
      await heading.waitFor();
      await heading.locator("svg").waitFor();
      await waitForHistory(page, (sessions) =>
        sessions.some(
          (session) =>
            (session as unknown as { title: string; icon?: string }).title === "Umsatz je Kunde" &&
            (session as unknown as { icon?: string }).icon === "chart-line",
        ),
      );
      await page.screenshot({ path: resolve(tmpdir(), "l8db-ai-chat-title.png") });
      const label = page.getByText("Umsatz je Kunde", { exact: true });
      await label.nth(1).waitFor();
      expect(
        await label.evaluateAll((nodes) =>
          nodes.map((node) => Boolean(node.parentElement?.querySelector("svg.lucide, svg"))),
        ),
      ).toEqual([true, true]);
      await panel.getByRole("button", { name: "Neues Gespräch", exact: true }).click();
      const imageComposer = panel.getByLabel("Nachricht an AI");
      await imageComposer.fill("Was zeigt das Bild?");
      const pasted = await imageComposer.evaluate(async (node) => {
        const canvas = document.createElement("canvas");
        canvas.width = 3200;
        canvas.height = 1800;
        const context = canvas.getContext("2d");
        if (!context) throw new Error("Canvas fehlt");
        context.fillStyle = "#0a7";
        context.fillRect(0, 0, canvas.width, canvas.height);
        const blob = await new Promise<Blob | null>((resolve) =>
          canvas.toBlob(resolve, "image/png"),
        );
        if (!blob) throw new Error("PNG fehlt");
        const data = new DataTransfer();
        data.items.add(new File([blob], "screenshot.png", { type: "image/png" }));
        data.setData("text/plain", "");
        const event = new ClipboardEvent("paste", {
          clipboardData: data,
          bubbles: true,
          cancelable: true,
        });
        node.dispatchEvent(event);
        return event.defaultPrevented;
      });
      expect(pasted).toBe(true);
      const imageList = panel.getByRole("list", { name: "Angehängte Bilder" });
      await imageList.getByRole("img", { name: "screenshot.png" }).waitFor();
      await panel.getByRole("button", { name: "Nachricht senden", exact: true }).click();
      await panel.getByText("Ein grünes Rechteck.", { exact: true }).waitFor();
      const imageRun = await page.evaluate(async () => {
        const fixture = (
          window as unknown as {
            aiFixture: {
              requests: { messages: { images?: { id: string; name: string }[] }[] }[];
              images: Map<string, Uint8Array>;
            };
          }
        ).aiFixture;
        const images = fixture.requests.at(-1)?.messages.at(-1)?.images ?? [];
        const bytes = fixture.images.get(images[0]?.id ?? "");
        const bitmap = bytes ? await createImageBitmap(new Blob([bytes.slice()])) : null;
        return { images, width: bitmap?.width, height: bitmap?.height, size: bytes?.length };
      });
      expect(imageRun.images).toHaveLength(1);
      expect(imageRun.images[0]).toEqual({ id: expect.any(String), name: "screenshot.png" });
      expect({ width: imageRun.width, height: imageRun.height }).toEqual({
        width: 2000,
        height: 1125,
      });
      expect(imageRun.size).toBeLessThan(3_000_000);
      await panel
        .getByRole("article", { name: "Deine Nachricht" })
        .last()
        .getByRole("img", { name: "screenshot.png" })
        .waitFor();
      expect(await panel.getByLabel("Angehängte Bilder").count()).toBe(1);
      await waitForHistory(page, (sessions) =>
        JSON.stringify(sessions).includes(`"images":[{"id":"${imageRun.images[0].id}"`),
      );
      const imageSession = JSON.stringify(
        (JSON.parse(await aiHistory(page)) as { title: string }[]).find(
          (session) => session.title === "Was zeigt das Bild?",
        ),
      );
      expect(imageSession).toContain('"thumb":"data:image/jpeg;base64,');
      expect(imageSession.length).toBeLessThan(20_000);
      await page.screenshot({ path: resolve(tmpdir(), "l8db-ai-image-paste.png") });
      await panel.getByRole("button", { name: "Neues Gespräch", exact: true }).click();
      const documentComposer = panel.getByLabel("Nachricht an AI");
      await documentComposer.fill("Was steht im Bericht?");
      const pastedDocument = await documentComposer.evaluate((node) => {
        const data = new DataTransfer();
        data.items.add(
          new File(["%PDF-1.7 Prüfbericht"], "Prüfbericht Q3.pdf", { type: "application/pdf" }),
        );
        const event = new ClipboardEvent("paste", {
          clipboardData: data,
          bubbles: true,
          cancelable: true,
        });
        node.dispatchEvent(event);
        return event.defaultPrevented;
      });
      expect(pastedDocument).toBe(true);
      const documentList = panel.getByRole("list", { name: "Angehängte Dokumente" });
      await documentList.getByText("Prüfbericht Q3.pdf", { exact: true }).waitFor();
      await documentList.getByText("3 Seiten", { exact: true }).waitFor();
      await panel.getByRole("button", { name: "Nachricht senden", exact: true }).click();
      await panel.getByText("Drei Prüfpunkte.", { exact: true }).waitFor();
      const documentRun = await page.evaluate(() => {
        const fixture = (
          window as unknown as {
            aiFixture: {
              requests: {
                messages: {
                  images?: unknown[];
                  documents?: { id: string; name: string }[];
                }[];
              }[];
              documents: Map<string, { name: string; size: number }>;
            };
          }
        ).aiFixture;
        const last = fixture.requests.at(-1)?.messages.at(-1);
        return {
          documents: last?.documents ?? [],
          images: last?.images,
          saved: fixture.documents.get(last?.documents?.[0]?.id ?? ""),
        };
      });
      expect(documentRun.documents).toEqual([
        { id: expect.stringMatching(/^[0-9]{32}\.txt$/), name: "Prüfbericht Q3.pdf" },
      ]);
      expect(documentRun.images).toBeUndefined();
      expect(documentRun.saved).toEqual({ name: "Prüfbericht Q3.pdf", size: 21 });
      await panel
        .getByRole("article", { name: "Deine Nachricht" })
        .last()
        .getByText("Prüfbericht Q3.pdf", { exact: true })
        .waitFor();
      expect(await panel.getByLabel("Angehängte Dokumente").count()).toBe(1);
      await waitForHistory(page, (sessions) =>
        JSON.stringify(sessions).includes(`"documents":[{"id":"${documentRun.documents[0].id}"`),
      );
      await page.screenshot({ path: resolve(tmpdir(), "l8db-ai-document-paste.png") });
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
      server.stop(true);
    }
  },
  120_000,
);

import { expect, test } from "bun:test";
import { readdir, readFile, stat } from "node:fs/promises";
import { resolve } from "node:path";

test.skipIf(!process.env.L8DB_PERF_BROWSER)(
  "start package is preloaded as a few files without editors and reports",
  async () => {
    const root = resolve(import.meta.dir, "../dist");
    const assets = resolve(root, "assets");
    const html = await readFile(resolve(root, "index.html"), "utf8");
    const entry = html.match(/<script type="module"[^>]* src="\/assets\/([^"]+\.js)"/)?.[1];
    if (!entry) throw new Error("Einstiegsskript fehlt in index.html");
    const preloads = [
      ...html.matchAll(/rel="modulepreload"[^>]* href="\/assets\/([^"]+\.js)"/g),
    ].map((match) => match[1]);
    const startup = preloads.filter((name) => name.startsWith("startup"));
    expect(startup.length).toBeGreaterThanOrEqual(1);
    const closure = async (names: string[]) => {
      const visited = new Set<string>();
      let bytes = 0;
      const visit = async (name: string) => {
        if (visited.has(name)) return;
        visited.add(name);
        const path = resolve(assets, name);
        const source = await readFile(path, "utf8");
        bytes += (await stat(path)).size;
        for (const match of source.matchAll(/(?:from|import)\s*["']\.\/([^"']+\.js)["']/g))
          await visit(match[1]);
      };
      for (const name of names) await visit(name);
      return { visited, bytes };
    };
    const early = await closure([entry]);
    expect([...early.visited].filter((name) => name.startsWith("startup"))).toEqual([]);
    const { visited, bytes } = await closure([entry, ...startup]);
    expect([...visited].sort()).toEqual([...new Set([entry, ...preloads])].sort());
    expect([...visited].some((name) => name.startsWith("monaco-"))).toBe(false);
    expect([...visited].some((name) => name.startsWith("ai-view-"))).toBe(false);
    expect([...visited].some((name) => name.startsWith("iconsAndAliases-"))).toBe(false);
    const files = await readdir(assets);
    for (const feature of [
      "home-grid",
      "transaction-panel",
      "split-workspace",
      "usage-consent-dialog",
    ]) {
      const file = files.find((name) => name.startsWith(`${feature}-`) && name.endsWith(".js"));
      expect(file).toBeDefined();
      expect([...visited]).not.toContain(file);
    }
    expect(visited.size).toBeLessThanOrEqual(6);
    console.log(`start package: ${(bytes / 1_000_000).toFixed(2)} MB, ${visited.size} chunks`);
  },
);

test.skipIf(!process.env.L8DB_PERF_BROWSER)(
  "PDF export, crash reporting and the AI page only ship the code they use",
  async () => {
    const assets = resolve(import.meta.dir, "../dist/assets");
    const files = await readdir(assets);
    const size = async (prefix: string) => {
      const matches = files.filter((name) => name.startsWith(`${prefix}-`) && name.endsWith(".js"));
      expect(matches.length).toBeGreaterThan(0);
      let bytes = 0;
      for (const name of matches) bytes += (await stat(resolve(assets, name))).size;
      return bytes;
    };
    const er = await size("er-diagram-view");
    const sentry = await size("sentry");
    const ai = await size("ai-view");
    expect(er).toBeLessThan(100_000);
    expect(sentry).toBeLessThan(250_000);
    expect(ai).toBeLessThan(400_000);
    console.log(
      `er-diagram-view: ${(er / 1000).toFixed(0)} kB, sentry: ${(sentry / 1000).toFixed(0)} kB`,
    );
  },
);

test.skipIf(!process.env.L8DB_PERF_BROWSER)(
  "monitor, live and log charts reuse the dashboard SVG charts without recharts",
  async () => {
    const root = resolve(import.meta.dir, "..");
    const assets = resolve(root, "dist/assets");
    const files = (await readdir(assets)).filter((name) => name.endsWith(".js"));
    const manifest = JSON.parse(await readFile(resolve(root, "package.json"), "utf8"));
    expect(manifest.dependencies.recharts).toBeUndefined();
    for (const name of files)
      expect(await readFile(resolve(assets, name), "utf8")).not.toContain("recharts-");
    const chunk = async (prefix: string) => {
      const name = files.find((file) => file.startsWith(`${prefix}-`));
      expect(name).toBeDefined();
      return (await stat(resolve(assets, name as string))).size;
    };
    const charts = (await chunk("area-stacked")) + (await chunk("columns"));
    expect(charts).toBeLessThan(20_000);
    console.log(`area-stacked + columns: ${(charts / 1000).toFixed(1)} kB, recharts: 0 chunks`);
  },
);

test.skipIf(!process.env.L8DB_PERF_BROWSER)(
  "every script and worker chunk stays ASCII so WebKit runs it without a decoded copy",
  async () => {
    const assets = resolve(import.meta.dir, "../dist/assets");
    const files = (await readdir(assets)).filter((name) => name.endsWith(".js"));
    let characters = 0;
    const wide: string[] = [];
    for (const name of files) {
      const source = await readFile(resolve(assets, name), "utf8");
      characters += source.length;
      if (/[\u0080-\uffff]/.test(source)) wide.push(name);
    }
    expect(files.length).toBeGreaterThan(100);
    expect(files.some((name) => name.startsWith("sql-format-worker-"))).toBe(true);
    expect(wide).toEqual([]);
    console.log(
      `${files.length} chunks, ${(characters / 1_000_000).toFixed(1)} M characters, 0 non-ASCII`,
    );
  },
);

test.skipIf(!process.env.L8DB_PERF_BROWSER)(
  "Tailwind sibling utilities can be rejected by ancestor instead of matching every element",
  async () => {
    const assets = resolve(import.meta.dir, "../dist/assets");
    const files = (await readdir(assets)).filter((name) => name.endsWith(".css"));
    let siblings = 0;
    for (const name of files) {
      const css = await readFile(resolve(assets, name), "utf8");
      expect(css.match(/:where\([^()]*>:not\(:last-child\)\)/g) ?? []).toEqual([]);
      siblings += css.split(">:where(:not(:last-child))").length - 1;
    }
    expect(siblings).toBeGreaterThan(20);
    console.log(`${siblings} sibling utilities with an ancestor key`);
  },
);

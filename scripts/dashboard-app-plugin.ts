import path from "node:path";
import tailwindcss from "@tailwindcss/vite";
import { build, normalizePath, type Plugin } from "vite";

const root = path.resolve(import.meta.dirname, "..");
const source = (file: string) => path.resolve(root, "src", file);
const ID = "virtual:dashboard-app";
const RESOLVED = `\0${ID}`;
const PARTS = { runtime: "index.tsx", icons: "icons.ts" } as const;
const WATCHED = ["lib/dashboard-app", "features/dashboard/charts", "lib/dashboards"].map((dir) =>
  normalizePath(source(dir)),
);
type Part = keyof typeof PARTS;

async function bundle(part: Part): Promise<string> {
  const result = await build({
    configFile: false,
    root,
    mode: "production",
    logLevel: "error",
    publicDir: false,
    plugins: part === "runtime" ? [tailwindcss()] : [],
    oxc: { jsx: { runtime: "automatic", development: false } },
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
    resolve: {
      alias: [
        {
          find: /^@\/lib\/dashboards$/,
          replacement: source("lib/dashboard-app/runtime/dashboards.ts"),
        },
        { find: "@", replacement: source("") },
      ],
    },
    build: {
      write: false,
      minify: true,
      assetsInlineLimit: Number.MAX_SAFE_INTEGER,
      rolldownOptions: {
        input: source(`lib/dashboard-app/runtime/${PARTS[part]}`),
        external: part === "icons" ? ["react"] : [],
        output: {
          format: "iife",
          charset: "ascii",
          globals: { react: "__l8modules.react" },
        },
      },
    },
  });
  const outputs = Array.isArray(result) ? result : [result];
  for (const output of outputs)
    if ("output" in output)
      for (const chunk of output.output) if (chunk.type === "chunk") return chunk.code;
  throw new Error(`Dashboard-App-Laufzeit ${part} fehlt`);
}

export function dashboardApp(): Plugin {
  const cache = new Map<Part, Promise<string>>();
  const code = (part: Part) => {
    let entry = cache.get(part);
    if (!entry) {
      entry = bundle(part);
      entry.catch(() => cache.delete(part));
      cache.set(part, entry);
    }
    return entry;
  };
  let serving = false;
  return {
    name: "dashboard-app",
    configResolved(config) {
      serving = config.command === "serve";
    },
    configureServer(server) {
      server.watcher.on("change", (file) => {
        if (WATCHED.some((dir) => normalizePath(file).startsWith(dir))) cache.clear();
      });
      for (const part of Object.keys(PARTS) as Part[])
        server.middlewares.use(`/@dashboard-app/${part}.js`, (_request, response, next) => {
          code(part).then((text) => {
            response.setHeader("Content-Type", "text/javascript");
            response.end(text);
          }, next);
        });
    },
    resolveId: (id) => (id === ID ? RESOLVED : null),
    async load(id) {
      if (id !== RESOLVED) return null;
      if (serving)
        return `export const runtimeUrl = "/@dashboard-app/runtime.js"; export const iconsUrl = "/@dashboard-app/icons.js";`;
      const [runtime, icons] = await Promise.all(
        (Object.keys(PARTS) as Part[]).map(async (part) =>
          this.emitFile({
            type: "asset",
            name: `dashboard-app-${part}.js`,
            source: await code(part),
          }),
        ),
      );
      return `export const runtimeUrl = import.meta.ROLLUP_FILE_URL_${runtime}; export const iconsUrl = import.meta.ROLLUP_FILE_URL_${icons};`;
    },
  };
}

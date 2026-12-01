import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";

const root = resolve(import.meta.dir, "..");
const entry = resolve(root, "src/lib/transfer/native-bundle.ts");
export const bundlePath = resolve(root, "src-tauri/src/db/transfer_native.js");

function locate(from: string, specifier: string): string | null {
  const base = specifier.startsWith("@/")
    ? resolve(root, "src", specifier.slice(2))
    : specifier.startsWith(".")
      ? resolve(dirname(from), specifier)
      : null;
  if (!base) return null;
  return (
    [`${base}.ts`, `${base}.tsx`, resolve(base, "index.ts")].find((path) => existsSync(path)) ??
    null
  );
}

export function sourceHash(): string {
  const transpiler = new Bun.Transpiler({ loader: "ts" });
  const seen = new Set<string>();
  const queue = [entry];
  while (queue.length > 0) {
    const file = queue.pop() as string;
    if (seen.has(file)) continue;
    seen.add(file);
    for (const { path } of transpiler.scanImports(readFileSync(file, "utf8"))) {
      const next = locate(file, path);
      if (next) queue.push(next);
    }
  }
  const hash = createHash("sha256");
  for (const file of [...seen].sort()) {
    hash.update(relative(root, file));
    hash.update(readFileSync(file));
  }
  return hash.digest("hex");
}

if (import.meta.main) {
  const result = await Bun.build({
    entrypoints: [entry],
    format: "iife",
    target: "browser",
    minify: true,
    define: { __SOURCES__: JSON.stringify(sourceHash()) },
  });
  if (!result.success) throw new AggregateError(result.logs, "Bundle fehlgeschlagen.");
  await Bun.write(bundlePath, await result.outputs[0].text());
  console.log(`${relative(root, bundlePath)} geschrieben.`);
}

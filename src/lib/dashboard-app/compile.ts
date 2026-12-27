import { transform } from "sucrase";
import type { AppProgram } from "./protocol";

const COMPONENT = /(?:^|[\n;])\s*export\s+default\b|\bexport\s*\{[^}]*\bdefault\b/;
const ICONS = /\bfrom\s*["']lucide-react["']/;
const TAILWIND_CDN = /cdn\.tailwindcss\.com|@tailwindcss\/browser/;
const MAX_CANDIDATE = 200;

export function isComponent(code: string): boolean {
  return !code.trimStart().startsWith("<") && COMPONENT.test(code);
}

function transpile(code: string): string {
  try {
    return transform(code, {
      transforms: ["typescript", "jsx", "imports"],
      jsxRuntime: "automatic",
      production: true,
      filePath: "app.tsx",
    }).code;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const at = message.match(/\((\d+):(\d+)\)\s*$/);
    const text = message
      .replace(/^Error transforming app\.tsx:\s*/, "")
      .replace(/\s*\(\d+:\d+\)$/, "");
    throw new Error(at ? `Zeile ${at[1]}, Spalte ${at[2]}: ${text}` : text);
  }
}

function compileHtml(source: string): AppProgram {
  const doc = new DOMParser().parseFromString(source, "text/html");
  const warnings: string[] = [];
  const classic: string[] = [];
  const modules: string[] = [];
  for (const script of doc.querySelectorAll("script")) {
    const src = script.getAttribute("src");
    const type = script.type.toLowerCase();
    if (type && type !== "module" && !type.includes("javascript")) continue;
    script.remove();
    if (src) {
      if (!TAILWIND_CDN.test(src))
        throw new Error(
          `Skripte aus dem Internet sind gesperrt: ${src}. Den Code direkt einfügen oder React mit den eingebauten Modulen nutzen.`,
        );
    } else (type === "module" ? modules : classic).push(script.textContent ?? "");
  }
  const onload = doc.body.getAttribute("onload");
  if (onload) classic.push(`addEventListener("load",function(event){${onload}\n});`);
  for (const link of doc.querySelectorAll("link")) {
    if (link.rel.includes("stylesheet"))
      warnings.push(`Stylesheet aus dem Internet wird nicht geladen: ${link.getAttribute("href")}`);
    link.remove();
  }
  const code = [
    ...(classic.length ? [`(0,eval)(${JSON.stringify(classic.join("\n;\n"))});`] : []),
    ...modules.map((module) => `(async()=>{${transpile(module)}\n})().catch(__l8fail);`),
  ].join("\n");
  const styles = [...doc.head.querySelectorAll("style")].map((style) => style.outerHTML);
  return {
    kind: "html",
    code,
    html: styles.join("") + doc.body.innerHTML,
    bodyClass: doc.body.className,
    bodyStyle: doc.body.getAttribute("style") ?? "",
    icons: ICONS.test(source),
    warnings,
  };
}

export function compileApp(source: string): AppProgram {
  if (!source.trim()) throw new Error("Die App hat noch keinen Code.");
  if (!isComponent(source)) {
    if (!source.trimStart().startsWith("<"))
      throw new Error(
        "Der Code braucht „export default function App()“ (React) oder muss mit HTML beginnen.",
      );
    return compileHtml(source);
  }
  return {
    kind: "react",
    code: transpile(source),
    html: "",
    bodyClass: "",
    bodyStyle: "",
    icons: ICONS.test(source),
    warnings: [],
  };
}

export function classCandidates(source: string): string[] {
  const found = new Set<string>(source.match(/--[a-z][a-z0-9-]*/g));
  for (const token of source.split(/[\s"'`]+/))
    if (token.length > 1 && token.length < MAX_CANDIDATE && /^[a-z@!*[-]/i.test(token))
      found.add(token);
  return [...found];
}

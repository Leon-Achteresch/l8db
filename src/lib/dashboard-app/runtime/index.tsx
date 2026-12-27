import * as motion from "motion/react";
import * as React from "react";
import * as jsxRuntime from "react/jsx-runtime";
import * as ReactDOM from "react-dom";
import { createRoot } from "react-dom/client";
import { AnimatedNumber } from "@/components/animated-number";
import type { AppInit, AppTheme, HostMessage } from "../protocol";
import { AppBoundary } from "./app-boundary";
import { Chart } from "./chart";
import { inspectDom, watchDom } from "./dom";
import styles from "./runtime.css?inline";
import {
  call,
  connect,
  current,
  dataOf,
  filterOf,
  openUrl,
  patch,
  post,
  setFilter,
  subscribe,
  useData,
  useFilter,
  usePage,
  usePeriod,
  useTheme,
} from "./store";

const l8db = {
  useData,
  useFilter,
  usePeriod,
  usePage,
  useTheme,
  openUrl,
  Chart,
  AnimatedNumber,
};

const modules: Record<string, unknown> = {
  react: React,
  "react/jsx-runtime": jsxRuntime,
  "react-dom": ReactDOM,
  "motion/react": motion,
  "framer-motion": motion,
  l8db,
};

const scope = globalThis as unknown as Record<string, unknown>;
scope.__l8modules = modules;

const PACKAGES = ["react", "react-dom", "motion/react", "lucide-react", "l8db"];

function load(name: string): unknown {
  if (Object.hasOwn(modules, name)) return modules[name];
  throw new Error(`Das Modul „${name}“ gibt es hier nicht. Möglich: ${PACKAGES.join(", ")}`);
}

function text(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function fail(error: unknown, fatal = false): void {
  post({ type: "error", message: text(error), fatal });
}

function evaluate(code: string): Record<string, unknown> {
  const module = { exports: {} as Record<string, unknown> };
  new Function("require", "module", "exports", code)(load, module, module.exports);
  return module.exports;
}

function sheet(css: string): HTMLStyleElement {
  const style = document.createElement("style");
  style.textContent = css;
  document.head.append(style);
  return style;
}

function plainApi() {
  const watch = (listener: () => void) => {
    listener();
    return subscribe(listener);
  };
  return {
    data: (name: string) => dataOf(name).rows,
    onData: (name: string, listener: (rows: unknown[], data: unknown) => void) => {
      let last: unknown = null;
      return watch(() => {
        const data = dataOf(name);
        if (data === last) return;
        last = data;
        listener(data.rows, data);
      });
    },
    onChange: (listener: (state: unknown) => void) => watch(() => listener(current().state)),
    filter: (name: string) => filterOf(name).value,
    setFilter,
    setPeriod: (period: string | null) => call({ method: "setPeriod", period }),
    goToPage: (page: string) => call({ method: "goToPage", page }),
    openUrl,
  };
}

function rendered(): void {
  setTimeout(() => post({ type: "rendered" }), 0);
}

scope.__l8fail = fail;
scope.__l8start = (port: MessagePort, init: AppInit) => {
  connect(port, { data: init.data, state: init.state, dark: init.theme.dark });
  sheet(styles);
  const user = sheet(init.css);
  const theme = sheet("");
  const applyTheme = (next: AppTheme) => {
    theme.textContent = next.css;
    document.documentElement.classList.toggle("dark", next.dark);
  };
  applyTheme(init.theme);
  addEventListener("error", (event) => fail(event.error ?? event.message));
  addEventListener("unhandledrejection", (event) => fail(event.reason));
  port.onmessage = ({ data: message }: MessageEvent<HostMessage>) => {
    if (message.type === "data")
      patch({ data: { ...current().data, [message.name]: message.value } });
    else if (message.type === "state") patch({ state: message.state });
    else if (message.type === "css") user.textContent = message.css;
    else if (message.type === "inspect") post({ type: "report", report: inspectDom() });
    else if (message.type === "theme") {
      applyTheme(message.theme);
      patch({ dark: message.theme.dark });
    }
  };
  const root = document.getElementById("root") as HTMLElement;
  const { program } = init;
  if (program.kind === "html") {
    scope.l8db = plainApi();
    scope.require = load;
    document.body.className = program.bodyClass;
    if (program.bodyStyle) document.body.style.cssText = program.bodyStyle;
    root.innerHTML = program.html;
    watchDom(true);
    new Function(program.code)();
    document.dispatchEvent(new Event("DOMContentLoaded", { bubbles: true }));
    dispatchEvent(new Event("load"));
    rendered();
    return;
  }
  const App = evaluate(program.code).default;
  if (typeof App !== "function" && typeof App !== "object")
    throw new Error("„export default“ muss eine React-Komponente sein.");
  watchDom(false);
  createRoot(root, { onCaughtError: () => undefined }).render(
    <AppBoundary onReady={rendered} onError={(error) => fail(error, true)}>
      {React.createElement(App as React.ComponentType)}
    </AppBoundary>,
  );
};

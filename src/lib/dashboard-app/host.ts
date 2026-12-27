import { iconsUrl, runtimeUrl } from "virtual:dashboard-app";
import { classCandidates, compileApp } from "./compile";
import frameScript from "./frame.js?raw";
import type {
  AppData,
  AppInit,
  AppProgram,
  AppState,
  AppTheme,
  FrameMessage,
  HostMessage,
} from "./protocol";
import { createStyler } from "./tailwind";

const POLICY = [
  "default-src 'none'",
  "script-src 'unsafe-inline' 'unsafe-eval'",
  "style-src 'unsafe-inline'",
  "img-src data: blob:",
  "media-src data: blob:",
  "font-src data:",
  "connect-src 'none'",
  "frame-src 'none'",
  "worker-src 'none'",
  "form-action 'none'",
  "base-uri 'none'",
].join("; ");
const DOCUMENT = `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${POLICY}"></head><body><div id="root"></div><script>${frameScript}</script></body></html>`;
const MAX_MESSAGES = 400;

const texts = new Map<string, Promise<string>>();

function load(url: string): Promise<string> {
  let text = texts.get(url);
  if (!text) {
    text = fetch(url).then((response) => {
      if (!response.ok) throw new Error("Die App-Laufzeit konnte nicht geladen werden.");
      return response.text();
    });
    text.catch(() => texts.delete(url));
    texts.set(url, text);
  }
  return text;
}

export interface AppHandle {
  program: AppProgram;
  setData: (name: string, value: AppData) => void;
  setState: (state: AppState) => void;
  setTheme: (theme: AppTheme) => void;
  inspect: () => void;
  dispose: () => void;
}

export async function mountApp(
  container: HTMLElement,
  code: string,
  init: Pick<AppInit, "data" | "state" | "theme">,
  onMessage: (message: FrameMessage) => void,
  signal?: AbortSignal,
): Promise<AppHandle> {
  const program = compileApp(code);
  const [runtime, icons, style] = await Promise.all([
    load(runtimeUrl),
    program.icons ? load(iconsUrl) : null,
    createStyler(),
  ]);
  signal?.throwIfAborted();
  const css = style(classCandidates(code));
  const frame = document.createElement("iframe");
  frame.sandbox.add("allow-scripts", "allow-forms");
  frame.title = "Dashboard-App";
  frame.style.cssText = `display:block;width:100%;height:100%;border:0;background:transparent;color-scheme:${init.theme.dark ? "dark" : "light"}`;
  const channel = new MessageChannel();
  const port = channel.port1;
  let current = css;
  let disposed = false;
  let count = 0;
  let windowStart = Date.now();
  const send = (message: HostMessage) => {
    if (!disposed) port.postMessage(message);
  };
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    port.close();
    frame.remove();
  };
  const fail = (message: string) => {
    if (disposed) return;
    dispose();
    onMessage({ type: "error", message, fatal: true });
  };
  port.onmessage = ({ data }: MessageEvent<FrameMessage>) => {
    if (disposed || !data || typeof data !== "object") return;
    if (Date.now() - windowStart > 1000) {
      count = 0;
      windowStart = Date.now();
    }
    if (++count > MAX_MESSAGES) {
      fail("Die App sendet zu viele Nachrichten und wurde beendet.");
      return;
    }
    if (data.type === "classes" && Array.isArray(data.classes)) {
      const next = style(data.classes.filter((name) => typeof name === "string"));
      if (next === current) return;
      current = next;
      send({ type: "css", css: next });
      return;
    }
    if (data.type !== "moved") onMessage(data);
  };
  let view: Window | null = null;
  frame.onload = () => {
    if (view && view !== frame.contentWindow) {
      dispose();
      onMessage({ type: "moved" });
      return;
    }
    if (view) {
      fail("Die App hat versucht, eine andere Seite zu laden, und wurde beendet.");
      return;
    }
    view = frame.contentWindow;
    view?.postMessage(
      {
        scripts: icons ? [runtime, icons] : [runtime],
        init: { ...init, program, css } satisfies AppInit,
      },
      "*",
      [channel.port2],
    );
  };
  frame.srcdoc = DOCUMENT;
  container.append(frame);
  return {
    program,
    setData: (name, value) => send({ type: "data", name, value }),
    setState: (state) => send({ type: "state", state }),
    setTheme: (theme) => {
      frame.style.colorScheme = theme.dark ? "dark" : "light";
      send({ type: "theme", theme });
    },
    inspect: () => send({ type: "inspect" }),
    dispose,
  };
}

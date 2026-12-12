import type { ProblemSignal } from "./detector";
import { PROBLEM_PAYLOAD_LIMIT } from "./settings";

export interface DescribableElement {
  tagName: string;
  textContent: string | null;
  getAttribute(name: string): string | null;
  closest(selector: string): DescribableElement | null;
  querySelector(selector: string): DescribableElement | null;
}

const LABEL_ROLES = new Set([
  "button",
  "a",
  "summary",
  "menuitem",
  "menuitemcheckbox",
  "menuitemradio",
  "switch",
  "checkbox",
  "radio",
]);
const REGION =
  '[role="dialog"],[role="alertdialog"],[role="menu"],[role="toolbar"],[role="tablist"],[role="tree"],nav,aside,header,footer,form';
const TOKEN = /^[\w.:-]{1,60}$/;

const token = (value: string | null | undefined) => (value && TOKEN.test(value) ? value : "");

export function describeElement(element: DescribableElement, labels: boolean): string {
  const tag = element.tagName.toLowerCase();
  const role = token(element.getAttribute("role")) || tag;
  const parts = [role];
  if (labels && LABEL_ROLES.has(role)) {
    const label = (element.getAttribute("aria-label") ?? element.textContent ?? "")
      .replace(/["\s]+/g, " ")
      .trim()
      .slice(0, 40);
    if (label) parts.push(`"${label}"`);
  }
  const icon = (element.querySelector('svg[class*="lucide-"]')?.getAttribute("class") ?? "")
    .split(/\s+/)
    .find((name) => name.startsWith("lucide-"));
  if (token(icon)) parts.push(`icon=${icon?.slice(7)}`);
  for (const name of ["data-feature", "data-setting-id", "data-slot"]) {
    const value = token(element.closest(`[${name}]`)?.getAttribute(name));
    if (value) parts.push(`${name.slice(5)}=${value}`);
  }
  const region = element.closest(REGION);
  if (region && region !== element)
    parts.push(`in ${token(region.getAttribute("role")) || region.tagName.toLowerCase()}`);
  return parts.join(" ");
}

const DATABASE_ERROR =
  /SQLSTATE|\b(ORA|PLS|TNS|SP2)-\d|\b(relation|table|column|schema|database|constraint|tablespace|duplicate key|syntax error|permission denied|access denied|connection|timeout|socket|host|login|password|authentication|deadlock|foreign key|unique)\b/i;

export const isDatabaseError = (message: string) => DATABASE_ERROR.test(message);

export const scrubProblemError = (message: string) =>
  message
    .replace(/'(?:[^']|'')*'/g, "'…'")
    .replace(/"[^"\n]*"/g, '"…"')
    .replace(/=\s*\([^)]*\)/g, "=(…)")
    .replace(/\b\d{1,3}(?:\.\d{1,3}){3}(?::\d{2,5})?\b/g, "<host>")
    .replace(/\b[\w-]+(?:\.[\w-]+)+:\d{2,5}\b/g, "<host>");

export interface ProblemStep {
  at: number;
  text: string;
}

export interface ProblemContext {
  signal: ProblemSignal<string>;
  route: string;
  split?: string;
  steps: ProblemStep[];
  errors: string[];
  system: string;
  now: number;
}

const SIGNAL_TEXT = {
  error: () => "Programmfehler (nicht abgefangen)",
  "dead-click": (signal: ProblemSignal<string>) =>
    `Klicks ohne Reaktion (${signal.count} Klicks in ${seconds(signal.spanMs)}, weder sichtbare Änderung noch Hintergrundaufruf)`,
  "rage-click": (signal: ProblemSignal<string>) =>
    `Hektisches Mehrfachklicken (${signal.count} Klicks in ${seconds(signal.spanMs)}, Oberfläche ${signal.reacted ? "hat reagiert" : "hat nicht reagiert"})`,
};

const seconds = (ms: number) => `${(Math.max(0, ms) / 1000).toFixed(1).replace(".", ",")} s`;

type SplitShape = { dir: string; children: SplitShape[] } | null;

const splitShape = (tree: SplitShape): string =>
  tree ? `${tree.dir}[${tree.children.map(splitShape).join(",")}]` : "·";

export function describeSplit(state: {
  panes: unknown[];
  paneTabs: unknown[][];
  layout: SplitShape;
  focusedPane: number;
  masters: (number | null)[];
  away: boolean;
}): string {
  if (state.panes.length < 2) return "";
  const parts = [
    `${state.panes.length} Bereiche`,
    `Layout ${splitShape(state.layout)}`,
    `Tabs je Bereich ${state.panes.map((_, index) => state.paneTabs[index]?.length ?? 0).join("/")}`,
    `Fokus ${state.focusedPane + 1}`,
  ];
  const links = state.masters.filter((master) => master !== null).length;
  if (links) parts.push(`${links} Master-Detail`);
  if (state.away) parts.push("ausgeblendet");
  return parts.join(", ");
}

export function problemContextLines(context: Omit<ProblemContext, "signal">): string[] {
  const lines = [`Ansicht: ${context.route || "unbekannt"}`];
  if (context.split) lines.push(`Splitview: ${context.split}`);
  if (context.steps.length) {
    lines.push("Letzte Schritte (älteste zuerst):");
    for (const step of context.steps)
      lines.push(`- vor ${seconds(context.now - step.at)}: ${step.text.slice(0, 160)}`);
  }
  if (context.errors.length) {
    lines.push("Letzte Fehlermeldungen:");
    for (const error of context.errors.slice(0, 5)) lines.push(`- ${error.slice(0, 300)}`);
  }
  lines.push(`Umgebung: ${context.system}`);
  return lines;
}

export function buildProblemPayload(context: ProblemContext): string {
  const { signal } = context;
  const lines = [`Signal: ${SIGNAL_TEXT[signal.kind](signal)}`];
  if (signal.target) lines.push(`Bedienelement: ${signal.target}`);
  lines.push(...problemContextLines(context));
  return lines.join("\n").slice(0, PROBLEM_PAYLOAD_LIMIT);
}

export const PROBLEM_SYSTEM_PROMPT = `You are the background problem reporter of l8db, a desktop database client. l8db noticed a possible defect from interaction signals while the user was working. You only get redacted technical signals, never user data, and you cannot ask questions.

Decide whether the signals most likely show a defect in l8db itself. Report only a concrete malfunction: an uncaught program error raised by l8db, or a control that repeatedly did not react. Do not report: database, SQL, permission, network, driver or server errors; errors about the user's own input; fast clicking on a control that reacted every time (paging, steppers, toggles); anything you cannot describe concretely from the signals. When unsure, do not report.

Answer with exactly one JSON object and nothing else.
Not reporting: {"report": false, "reason": "<one short German sentence>"}
Reporting: {"report": true, "title": "...", "body": "..."}
Title: under 80 characters, German, "<Bereich>: <Symptom und Auslöser>", no prefixes like Bug:, no emoji.
Body: GitHub-flavored Markdown in German, no top-level heading, exactly these sections in order:
### Beschreibung: one or two sentences on what fails and where.
### Schritte: numbered, derived only from the listed steps and the signal.
### Erwartet: one sentence.
### Tatsächlich: what happened instead; exact error messages verbatim in a \`\`\`text block.
Facts from the signals only: no guesses about causes, no invented steps, no names of tables, columns, schemas, connections or customers, no values.`;

export interface ProblemVerdict {
  report: boolean;
  title: string;
  body: string;
  reason: string;
}

export function parseProblemVerdict(text: string): ProblemVerdict | null {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try {
    const value = JSON.parse(text.slice(start, end + 1)) as Record<string, unknown>;
    const title = typeof value.title === "string" ? value.title.trim() : "";
    const body = typeof value.body === "string" ? value.body.trim() : "";
    const reason = typeof value.reason === "string" ? value.reason.trim().slice(0, 300) : "";
    if (value.report !== true) return { report: false, title: "", body: "", reason };
    if (!title || !body) return null;
    return { report: true, title: title.slice(0, 150), body: body.slice(0, 8000), reason };
  } catch {
    return null;
  }
}

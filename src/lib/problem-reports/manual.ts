import { type ProblemContext, parseProblemVerdict, problemContextLines } from "./context";
import { PROBLEM_PAYLOAD_LIMIT } from "./settings";

export const MANUAL_SENTENCE_LIMIT = 2000;
export const MANUAL_MAX_TOKENS = 2000;

export const MANUAL_SYSTEM_PROMPT = `You turn a short problem note from a user of l8db, a desktop database client, into a GitHub issue. You get the user's note and redacted technical context (view, split view layout, last clicks, last errors). You cannot ask questions.

Answer with exactly one JSON object and nothing else: {"report": true, "title": "...", "body": "..."}
Title: under 80 characters, German, "<Bereich>: <Symptom und Auslöser>", no prefixes like Bug:, no emoji.
Body: GitHub-flavored Markdown in German, no top-level heading, exactly these sections in order:
### Beschreibung: one or two sentences on what fails and where, from the note.
### Schritte: numbered, derived only from the note and the listed steps; omit the section when neither gives any.
### Erwartet: one sentence, only if the note or the context makes it clear; otherwise omit the section.
### Tatsächlich: what happened instead; exact error messages verbatim in a \`\`\`text block.
Facts from the note and the context only: no guesses about causes, no invented steps, no "unknown" notes, no names of tables, columns, schemas, connections or customers, no values.`;

export interface ManualDraft {
  title: string;
  body: string;
}

export type ManualContext = Omit<ProblemContext, "signal">;

export function buildManualPayload(sentence: string, context: ManualContext): string {
  return [
    `Meldung des Nutzers: ${sentence.trim().slice(0, MANUAL_SENTENCE_LIMIT)}`,
    ...problemContextLines(context),
  ]
    .join("\n")
    .slice(0, MANUAL_SENTENCE_LIMIT + PROBLEM_PAYLOAD_LIMIT);
}

export function buildManualAttachment(context: ManualContext): string {
  return problemContextLines({
    ...context,
    steps: context.steps.map((step) => ({ ...step, text: step.text.replace(/ "[^"]*"/g, "") })),
  })
    .join("\n")
    .slice(0, PROBLEM_PAYLOAD_LIMIT);
}

export function fallbackManualDraft(sentence: string): ManualDraft {
  const text = sentence.trim().slice(0, MANUAL_SENTENCE_LIMIT);
  const line = text.split("\n")[0].trim();
  return {
    title: line.length > 80 ? `${line.slice(0, 79)}…` : line,
    body: `### Beschreibung\n${text}`,
  };
}

export async function draftManualReport(
  sentence: string,
  context: ManualContext,
  complete: ((payload: string) => Promise<string>) | null,
): Promise<ManualDraft> {
  if (complete) {
    try {
      const verdict = parseProblemVerdict(await complete(buildManualPayload(sentence, context)));
      if (verdict?.report) return { title: verdict.title, body: verdict.body };
    } catch {}
  }
  return fallbackManualDraft(sentence);
}

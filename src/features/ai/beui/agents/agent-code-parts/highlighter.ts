import { createHighlighterCore, type HighlighterCore } from "shiki/core";
import dark from "shiki/dist/themes/github-dark-high-contrast.mjs";
import light from "shiki/dist/themes/github-light-high-contrast.mjs";
import { createJavaScriptRegexEngine } from "shiki/engine/javascript";
import type { AgentCodeLanguage } from "./shared";

const GRAMMARS = {
  bash: () => import("shiki/dist/langs/bash.mjs"),
  diff: () => import("shiki/dist/langs/diff.mjs"),
  json: () => import("shiki/dist/langs/json.mjs"),
  sql: () => import("shiki/dist/langs/sql.mjs"),
  tsx: () => import("shiki/dist/langs/tsx.mjs"),
  typescript: () => import("shiki/dist/langs/typescript.mjs"),
};

let core: Promise<HighlighterCore> | undefined;

export async function createAgentCodeHighlighter(language: AgentCodeLanguage) {
  core ??= createHighlighterCore({
    engine: createJavaScriptRegexEngine(),
    themes: [light, dark],
    langs: [],
  });
  const highlighter = await core;
  if (language !== "text") await highlighter.loadLanguage(GRAMMARS[language]());
  return highlighter;
}

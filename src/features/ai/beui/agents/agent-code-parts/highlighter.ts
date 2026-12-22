import { createHighlighterCore } from "shiki/core";
import bash from "shiki/dist/langs/bash.mjs";
import diff from "shiki/dist/langs/diff.mjs";
import json from "shiki/dist/langs/json.mjs";
import sql from "shiki/dist/langs/sql.mjs";
import tsx from "shiki/dist/langs/tsx.mjs";
import typescript from "shiki/dist/langs/typescript.mjs";
import dark from "shiki/dist/themes/github-dark-high-contrast.mjs";
import light from "shiki/dist/themes/github-light-high-contrast.mjs";
import { createJavaScriptRegexEngine } from "shiki/engine/javascript";

export const createAgentCodeHighlighter = () =>
  createHighlighterCore({
    engine: createJavaScriptRegexEngine(),
    themes: [light, dark],
    langs: [bash, diff, json, tsx, typescript, sql],
  });

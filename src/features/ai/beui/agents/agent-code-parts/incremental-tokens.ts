import type { GrammarState, HighlighterCore } from "shiki/core";
import type { AgentCodeLanguage, AgentCodeTokenLines } from "./shared";

const THEMES = { light: "github-light-high-contrast", dark: "github-dark-high-contrast" };
const MAX_CHARS = 64_000;
const MAX_LINES = 2_000;

export function createAgentCodeTokenizer(
  highlighter: HighlighterCore,
  language: AgentCodeLanguage,
) {
  let done = "";
  let lines: AgentCodeTokenLines = [];
  let state: GrammarState | undefined;
  const tokenize = (code: string, base: number) => {
    const raw = highlighter.codeToTokensWithThemes(code, {
      lang: language,
      themes: THEMES,
      grammarState: state,
    });
    const mapped: AgentCodeTokenLines = raw.map((line) =>
      line.map((token) => ({
        content: token.content,
        offset: token.offset + base,
        light: token.variants.light?.color,
        dark: token.variants.dark?.color,
      })),
    );
    return { raw, mapped };
  };
  return (code: string): AgentCodeTokenLines | null => {
    if (!code.startsWith(done)) {
      done = "";
      lines = [];
      state = undefined;
    }
    const end = code.lastIndexOf("\n") + 1;
    const added = end > done.length ? code.slice(done.length, end - 1).replace(/\r$/, "") : null;
    const count = lines.length + (added === null ? 0 : added.split("\n").length);
    if (code.length > MAX_CHARS || count >= MAX_LINES) return lines.length ? lines : null;
    if (added !== null) {
      const { raw, mapped } = tokenize(added, done.length);
      state = highlighter.getLastGrammarState(raw);
      lines = lines.concat(mapped);
      done = code.slice(0, end);
    }
    return [...lines, ...tokenize(code.slice(end), end).mapped];
  };
}

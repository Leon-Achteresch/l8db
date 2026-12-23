import { expect, test } from "bun:test";
import type { HighlighterCore } from "shiki/core";
import { reportScenario } from "../scripts/performance-report";
import { createAgentCodeHighlighter } from "../src/features/ai/beui/agents/agent-code-parts/highlighter";
import { createAgentCodeTokenizer } from "../src/features/ai/beui/agents/agent-code-parts/incremental-tokens";
import type { AgentCodeLanguage } from "../src/features/ai/beui/agents/agent-code-parts/shared";
import {
  cachedTokens,
  cacheTokens,
} from "../src/features/ai/beui/agents/agent-code-parts/token-cache";

const repeat = (count: number, line: (index: number) => string) =>
  Array.from({ length: count }, (_, index) => line(index)).join("");

const statement = (index: number) =>
  `/* Bericht ${index}\n   Zeile */\nSELECT o.id, SUM(o.amount) AS total_${index}, 'offen; --\n kein Kommentar'\r\nFROM ORDERS o -- Filter\nWHERE o.region IN ('EU', 'US')\nGROUP BY o.id;\n\n`;

const samples: Record<AgentCodeLanguage, string> = {
  text: repeat(20, () => "abc def\n\n  x <b>\n"),
  sql: repeat(12, statement),
  typescript: repeat(
    15,
    (index) =>
      `export function f${index}<T>(a: T, b = \`x \${a}\n mehr\`): string {\n  /* c\n */ return b;\n}\n`,
  ),
  tsx: repeat(
    15,
    (index) =>
      `export const C${index} = () => (\n  <div className="a" {...p}>\n    {x ? <b>hi</b> : null}\n  </div>\n);\n`,
  ),
  bash: repeat(
    15,
    (index) =>
      `for f in *.sql; do\n  cat <<EOT > out${index}\n$f "text"\nEOT\n  psql -f "$f"\ndone\n`,
  ),
  json: JSON.stringify(
    Array.from({ length: 20 }, (_, id) => ({ id, name: 'ä"x', nested: [1, null, true] })),
    null,
    2,
  ),
  diff: repeat(30, (index) => `@@ -${index} +${index} @@\n-alt ${index}\n+neu ${index}\n gleich\n`),
};

function fullTokens(highlighter: HighlighterCore, code: string, lang: AgentCodeLanguage) {
  return highlighter
    .codeToTokensWithThemes(code, {
      lang,
      themes: { light: "github-light-high-contrast", dark: "github-dark-high-contrast" },
    })
    .map((line) =>
      line.map((token) => ({
        content: token.content,
        offset: token.offset,
        light: token.variants.light?.color,
        dark: token.variants.dark?.color,
      })),
    );
}

function counting(highlighter: HighlighterCore) {
  const seen = { calls: 0, chars: 0 };
  const wrapped = {
    ...highlighter,
    codeToTokensWithThemes: ((code, options) => {
      seen.calls++;
      seen.chars += code.length;
      return highlighter.codeToTokensWithThemes(code, options);
    }) as HighlighterCore["codeToTokensWithThemes"],
  };
  return { seen, wrapped };
}

test("opening an SQL answer loads only the SQL grammar", async () => {
  const highlighter = await createAgentCodeHighlighter("sql");
  expect(highlighter.getLoadedLanguages()).toContain("sql");
  for (const language of ["typescript", "tsx", "shellscript", "json", "diff"])
    expect(highlighter.getLoadedLanguages()).not.toContain(language);
});

test("streamed code gets the same tokens as a full highlight in every language", async () => {
  let steps = 0;
  for (const [name, code] of Object.entries(samples)) {
    const language = name as AgentCodeLanguage;
    const highlighter = await createAgentCodeHighlighter(language);
    const tokenize = createAgentCodeTokenizer(highlighter, language);
    for (let end = 0; end <= code.length; end += 41) {
      steps++;
      expect(tokenize(code.slice(0, end))).toEqual(
        fullTokens(highlighter, code.slice(0, end), language),
      );
    }
    const other = samples.sql.slice(5, 300);
    expect(tokenize(other)).toEqual(fullTokens(highlighter, other, language));
  }
  expect(steps).toBeGreaterThan(200);
});

test("streaming a long SQL block highlights each line once and stays bounded", async () => {
  const { seen, wrapped } = counting(await createAgentCodeHighlighter("sql"));
  const code = repeat(60, statement);
  const delta = 24;
  const tokenize = createAgentCodeTokenizer(wrapped, "sql");
  const durations: number[] = [];
  let previous = tokenize("");
  let reused = 0;
  let finished = 0;
  for (let end = delta; end < code.length + delta; end += delta) {
    const start = performance.now();
    const lines = tokenize(code.slice(0, end));
    durations.push(performance.now() - start);
    for (let index = 0; index < (previous?.length ?? 0) - 1; index++) {
      finished++;
      if (lines?.[index] === previous?.[index]) reused++;
    }
    previous = lines;
  }
  durations.sort((left, right) => left - right);
  const medianMs = durations[Math.floor(durations.length / 2)];
  const p95Ms = durations[Math.ceil(durations.length * 0.95) - 1];
  const fullChars = (durations.length * code.length) / 2;
  await reportScenario("ai-stream-highlight", {
    codeChars: code.length,
    deltas: durations.length,
    tokenizedChars: seen.chars,
    fullChars,
    finishedLines: finished,
    reusedLines: reused,
    medianMs,
    p95Ms,
  });
  expect(reused).toBe(finished);
  expect(seen.chars).toBeLessThan(code.length * 4);
  expect(medianMs).toBeLessThan(2);
  expect(p95Ms).toBeLessThan(8);
});

test("oversized code blocks are never tokenized", async () => {
  const { seen, wrapped } = counting(await createAgentCodeHighlighter("sql"));
  expect(createAgentCodeTokenizer(wrapped, "sql")("x\n".repeat(2_100))).toBeNull();
  expect(createAgentCodeTokenizer(wrapped, "sql")("x".repeat(64_001))).toBeNull();
  expect(seen.calls).toBe(0);
  const tokenize = createAgentCodeTokenizer(wrapped, "sql");
  const shown = tokenize("SELECT 1;\nSELECT 2;\n");
  expect(tokenize(`SELECT 1;\nSELECT 2;\n${"x".repeat(64_000)}`)).toEqual(
    (shown ?? []).slice(0, -1),
  );
});

test("tokens of closed code blocks are kept within a fixed budget", () => {
  const code = (index: number) => `${index}`.padEnd(10_000, "x");
  for (let index = 0; index < 200; index++) cacheTokens("sql", code(index), [[]]);
  const kept = Array.from({ length: 200 }, (_, index) => index).filter((index) =>
    cachedTokens("sql", code(index)),
  );
  expect(kept).toEqual(Array.from({ length: 25 }, (_, index) => 175 + index));
  for (let index = 0; index < 200; index++) cacheTokens("json", `${index}`, [[]]);
  expect(
    Array.from({ length: 200 }, (_, index) => cachedTokens("json", `${index}`)).filter(Boolean),
  ).toHaveLength(80);
});

import { expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AiLearnedBar } from "../src/features/ai/ai-learned-bar";
import type { AiLearned } from "../src/lib/db/ai";

const render = (learned: Partial<AiLearned>) =>
  renderToStaticMarkup(
    createElement(AiLearnedBar, {
      learned: { id: "a", connectionId: "c", state: "answer", ...learned },
      disabled: false,
      onAskAi: () => undefined,
      onChange: () => undefined,
    }),
  );

test("an answer without the model says so and offers the model and a correction", () => {
  const html = render({ ms: 7 });
  expect(html).toContain("Ohne KI · 0 Tokens · 7 ms");
  expect(html).toContain("Mit KI neu fragen");
  expect(html).toContain("Stimmt nicht");
  expect(html).not.toContain("künftig ohne KI");
});

test("a solved question needs consent before it is answered without the model", () => {
  const candidate = render({ state: "candidate" });
  expect(candidate).toContain("Stimmt, künftig ohne KI");
  expect(candidate).not.toContain("0 Tokens");
  expect(render({ state: "active" })).toContain("Gemerkt");
  const blocked = render({ state: "blocked" });
  expect(blocked).toContain("Gesperrt");
  expect(blocked).not.toContain("Stimmt nicht");
});

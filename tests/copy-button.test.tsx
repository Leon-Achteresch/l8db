import { afterEach, expect, test } from "bun:test";
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { CopyButton } from "../src/components/copy-button";

const original = Object.getOwnPropertyDescriptor(window, "__TAURI_INTERNALS__");
afterEach(() => {
  if (original) Object.defineProperty(window, "__TAURI_INTERNALS__", original);
  else Reflect.deleteProperty(window, "__TAURI_INTERNALS__");
});

function clipboard() {
  const writes: unknown[] = [];
  Object.defineProperty(window, "__TAURI_INTERNALS__", {
    configurable: true,
    value: {
      invoke(command: string, args: unknown) {
        if (command !== "plugin:clipboard-manager|write_text") throw new Error(command);
        writes.push(args);
        return null;
      },
    },
  });
  return writes;
}

const workload = JSON.stringify(
  Array.from({ length: 20_000 }, (_, i) => ({ sql: `select * from orders where id = ${i}` })),
);

test("500 Kopieren-Buttons mit großem Inhalt serialisieren beim Rendern nichts", () => {
  let serialized = 0;
  const text = () => {
    serialized += 1;
    return workload;
  };
  const times: number[] = [];
  for (let run = 0; run < 5; run += 1) {
    const start = performance.now();
    const html = renderToStaticMarkup(
      <div>
        {Array.from({ length: 500 }, (_, i) => (
          <CopyButton key={`copy-${i}`} text={text} label="Workload" />
        ))}
      </div>,
    );
    times.push(performance.now() - start);
    expect(html.split('aria-label="Workload kopieren"').length - 1).toBe(500);
  }
  times.sort((a, b) => a - b);
  expect(serialized).toBe(0);
  if (!process.env.CI) expect(times[2]).toBeLessThan(100);
});

test("leerer Inhalt deaktiviert den Button", () => {
  expect(renderToStaticMarkup(createElement(CopyButton, { text: "", label: "SQL" }))).toContain(
    "disabled",
  );
});

test("Klick kopiert den lazy erzeugten Text genau einmal", async () => {
  const writes = clipboard();
  let serialized = 0;
  const button = CopyButton({
    text: () => {
      serialized += 1;
      return "select 1";
    },
    label: "SQL",
  }) as ReactElement<{ onClick: () => void }>;
  button.props.onClick();
  await Bun.sleep(0);
  expect(serialized).toBe(1);
  expect(JSON.stringify(writes)).toContain("select 1");
});

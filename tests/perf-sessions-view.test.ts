import { describe, expect, mock, test } from "bun:test";
import { createElement, createRef, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { SessionInfo } from "../src/lib/db";
import { computeBlocking, groupSessions, type SessionGrouping } from "../src/lib/session-filters";

const realRow = (await import("../src/features/sessions/session-row")).SessionRow;
const realBody = (await import("../src/features/sessions/sessions-view/sessions-table-body"))
  .SessionsTableBody;

const captured: Record<string, unknown>[] = [];

async function capturingBody() {
  mock.module("../src/features/sessions/session-row", () => ({
    SessionRow: (props: Record<string, unknown> & { session: SessionInfo }) => {
      captured.push(props);
      return createElement("tr", { id: `session-row-${props.session.pid}` });
    },
  }));
  const module = await import(
    `../src/features/sessions/sessions-view/sessions-table-body?capture=${Date.now()}`
  );
  return module.SessionsTableBody as (props: never) => ReactNode;
}

function sessions(count: number): SessionInfo[] {
  return Array.from({ length: count }, (_, index) => ({
    pid: 10_000 + index,
    user: `SCOTT_${index % 7}`,
    database: "ORCL",
    application: `app-${index % 5}`,
    client_addr: "10.0.0.1",
    state: index % 3 === 0 ? "active" : "idle",
    query: `SELECT * FROM ORDERS WHERE id = ${index}`,
    query_start: null,
    transaction_start: null,
    wait_event: null,
    is_self: index === 0,
    blocked_by: index % 50 === 1 ? [10_000 + index - 1] : [],
  }));
}

const callbacks = {
  onToggleGroup: () => undefined,
  onJump: () => undefined,
  onCancel: () => undefined,
  onTerminate: () => undefined,
};

function render(
  body: (props: never) => ReactNode,
  list: SessionInfo[],
  grouping: SessionGrouping = "none",
  collapsedGroups: string[] = [],
) {
  return renderToStaticMarkup(
    createElement(
      "table",
      null,
      createElement(body, {
        groups: groupSessions(list, grouping),
        grouping,
        collapsedGroups,
        blocking: computeBlocking(list),
        highlightedPid: null,
        actingPid: null,
        ...callbacks,
        scrollRef: createRef<HTMLDivElement>(),
        scrollToPid: createRef<(pid: number) => void>(),
      } as never),
    ),
  );
}

const rowCount = (html: string) => html.split("<tr").length - 1;

describe("Performancebudget: Sitzungsliste", () => {
  test("rendert bei 5.000 Sitzungen höchstens 250 Tabellenzeilen", () => {
    const list = sessions(5_000);
    render(realBody, list);
    const timings: number[] = [];
    let html = "";
    for (let run = 0; run < 5; run++) {
      const start = performance.now();
      html = render(realBody, list);
      timings.push(performance.now() - start);
    }
    timings.sort((a, b) => a - b);
    console.info(
      `Sitzungen 5.000: ${rowCount(html)} <tr> im DOM, median ${timings[2].toFixed(1)} ms`,
    );
    expect(rowCount(html)).toBeLessThanOrEqual(250);
    expect(html).toContain("session-row-10000");
    expect(html).toContain("SELECT * FROM ORDERS WHERE id = 0");
    expect(html).not.toContain("session-row-14999");
    expect(timings[2]).toBeLessThan(100);
    expect(rowCount(render(realBody, list, "user"))).toBeLessThanOrEqual(250);
    expect(rowCount(render(realBody, list.slice(0, 150), "user"))).toBe(157);
  });

  test("Zeilen sind memoisiert und erhalten stabile Callbacks statt Inline-Funktionen", async () => {
    expect((realRow as unknown as { $$typeof: symbol }).$$typeof).toBe(Symbol.for("react.memo"));
    const body = await capturingBody();
    captured.length = 0;
    render(body, sessions(120));
    expect(captured).toHaveLength(120);
    for (const props of captured) {
      expect(props.onJump).toBe(callbacks.onJump);
      expect(props.onCancel).toBe(callbacks.onCancel);
      expect(props.onTerminate).toBe(callbacks.onTerminate);
    }
  });
});

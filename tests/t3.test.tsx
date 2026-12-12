import { expect, mock, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { T3Item, T3ThreadSummary } from "../src/lib/db/t3";

if (!("addEventListener" in window))
  Object.assign(window, { addEventListener() {}, removeEventListener() {} });

const calls: { command: string; args: Record<string, unknown> }[] = [];
mock.module("@tauri-apps/api/core", () => ({
  invoke: async (command: string, args: Record<string, unknown>) => {
    calls.push({ command, args });
    return command === "t3_launch" || command === "t3_handoff" ? "thread-new" : null;
  },
}));

const { applyT3Shell, appendOlderT3Threads, EMPTY_T3_SHELL, T3_MAX_THREADS } = await import(
  "../src/lib/t3/shell"
);
const { applyT3Thread, EMPTY_T3_THREAD, T3_MAX_ITEMS } = await import("../src/lib/t3/thread");
const t3 = await import("../src/lib/db/t3");
const { T3ItemView } = await import("../src/features/t3/t3-item-view");
const { T3ThreadList } = await import("../src/features/t3/t3-thread-list");
const { AI_PROVIDERS } = await import("../src/lib/ai/store");
const { aiReady } = await import("../src/lib/ai/setup");
const { aiProviderSvg } = await import("../src/features/ai/ai-provider-icons");

function summary(id: string, extra: Partial<T3ThreadSummary> = {}): T3ThreadSummary {
  return {
    id,
    projectId: "p1",
    title: `Thread ${id}`,
    status: "completed",
    running: false,
    waiting: false,
    model: "claude-haiku-5-5",
    provider: "claude",
    updatedAt: "2026-12-01T00:00:00Z",
    settledAt: null,
    pinned: false,
    error: null,
    ...extra,
  };
}

function item(id: string, ordinal: number, extra: Partial<T3Item> = {}): T3Item {
  return {
    id,
    runId: "run:thread:t:ordinal:1",
    ordinal,
    kind: "assistant",
    status: "completed",
    title: "",
    text: "",
    detail: "",
    open: false,
    ...extra,
  };
}

test("Shell-Snapshot sortiert wartende und laufende Threads nach oben", () => {
  const state = applyT3Shell(EMPTY_T3_SHELL, {
    kind: "snapshot",
    projects: [
      { id: "p2", title: "Zeta", root: "/z" },
      { id: "p1", title: "Alpha", root: "/a" },
    ],
    threads: [
      summary("old", { updatedAt: "2026-11-01T00:00:00Z" }),
      summary("run", { running: true, updatedAt: "2026-10-01T00:00:00Z" }),
      summary("wait", { waiting: true, updatedAt: "2026-09-01T00:00:00Z" }),
      summary("new", { updatedAt: "2026-12-05T00:00:00Z" }),
      summary("pin", { pinned: true, updatedAt: "2026-01-01T00:00:00Z" }),
    ],
    older: "2026-08-01T00:00:00Z",
  });
  expect(state.ready).toBe(true);
  expect(state.projects.map((project) => project.title)).toEqual(["Alpha", "Zeta"]);
  expect(state.threads.map((thread) => thread.id)).toEqual(["pin", "wait", "run", "new", "old"]);
  expect(state.older).toEqual({ settledAt: "2026-08-01T00:00:00Z" });

  const updated = applyT3Shell(state, {
    kind: "thread",
    thread: summary("old", { title: "Neu", running: true, updatedAt: "2026-12-10T00:00:00Z" }),
  });
  expect(updated.threads.map((thread) => thread.id)).toEqual(["pin", "wait", "old", "run", "new"]);
  expect(updated.threads.find((thread) => thread.id === "old")?.title).toBe("Neu");
  const removed = applyT3Shell(updated, { kind: "removed", id: "run" });
  expect(removed.threads).toHaveLength(4);
  const renamed = applyT3Shell(removed, {
    kind: "projects",
    projects: [{ id: "p2", title: "Beta", root: "/z" }],
  });
  expect(renamed.projects.map((project) => project.title)).toEqual(["Alpha", "Beta"]);
  expect(
    applyT3Shell(renamed, { kind: "projectRemoved", id: "p1" }).projects.map((p) => p.id),
  ).toEqual(["p2"]);
  expect(applyT3Shell(renamed, { kind: "resync" })).toBe(renamed);
  const older = appendOlderT3Threads(renamed, [summary("pin"), summary("archived")]);
  expect(older.threads.filter((thread) => thread.id === "pin")).toHaveLength(1);
  expect(older.threads.some((thread) => thread.id === "archived")).toBe(true);
});

test("Thread-Zustand fügt Einträge geordnet ein, streamt Text und bleibt begrenzt", () => {
  let state = applyT3Thread(EMPTY_T3_THREAD, {
    kind: "snapshot",
    thread: {
      id: "t",
      projectId: "p1",
      title: "Bestellungen",
      status: "running",
      model: "m",
      provider: "claude",
      runtimeMode: "full-access",
      running: true,
    },
    items: [item("a", 1, { kind: "user", text: "Hallo" }), item("c", 3)],
    hidden: 2,
  });
  state = applyT3Thread(state, { kind: "item", item: item("b", 2, { text: "Grüße 😀" }) });
  expect(state.items.map((entry) => entry.id)).toEqual(["a", "b", "c"]);
  state = applyT3Thread(state, { kind: "text", id: "b", offset: 8, chunk: " und mehr" });
  expect(state.items[1].text).toBe("Grüße 😀 und mehr");
  state = applyT3Thread(state, { kind: "text", id: "b", offset: 6, chunk: "!" });
  expect(state.items[1].text).toBe("Grüße !");
  const same = applyT3Thread(state, { kind: "text", id: "b", offset: 99, chunk: "x" });
  expect(same).toBe(state);
  expect(applyT3Thread(state, { kind: "text", id: "missing", offset: 0, chunk: "x" })).toBe(state);
  state = applyT3Thread(state, {
    kind: "item",
    item: item("b", 2, { text: "Fertig", status: "completed" }),
  });
  expect(state.items[1].text).toBe("Fertig");
  const meta = state.meta;
  if (!meta) throw new Error("meta fehlt");
  state = applyT3Thread(state, {
    kind: "thread",
    thread: { ...meta, running: false, status: "completed" },
  });
  expect(state.meta?.running).toBe(false);
  for (let index = 0; index < T3_MAX_ITEMS + 10; index++)
    state = applyT3Thread(state, { kind: "item", item: item(`n${index}`, 100 + index) });
  expect(state.items).toHaveLength(T3_MAX_ITEMS);
  expect(state.hidden).toBe(2 + 13);
});

test("Befehle an T3 Code senden die richtigen Argumente", async () => {
  calls.length = 0;
  await t3.t3Send("thread-1", "Weiter");
  await t3.t3Send("thread-1", "Danach", true);
  await t3.t3Respond("thread-1", "req-1", { decision: "accept" });
  await t3.t3Respond("thread-1", "req-2", { answers: { "Welches Schema?": "SCOTT" } });
  await t3.t3Respond("thread-1", "req-3", null);
  expect(await t3.t3Launch("p1", "Zähle ORDERS")).toBe("thread-new");
  await t3.t3Open();
  expect(calls).toEqual([
    { command: "t3_send", args: { threadId: "thread-1", text: "Weiter", queue: false } },
    { command: "t3_send", args: { threadId: "thread-1", text: "Danach", queue: true } },
    {
      command: "t3_respond",
      args: { threadId: "thread-1", requestId: "req-1", decision: "accept", answers: null },
    },
    {
      command: "t3_respond",
      args: {
        threadId: "thread-1",
        requestId: "req-2",
        decision: null,
        answers: { "Welches Schema?": "SCOTT" },
      },
    },
    {
      command: "t3_respond",
      args: { threadId: "thread-1", requestId: "req-3", decision: null, answers: null },
    },
    {
      command: "t3_launch",
      args: { projectId: "p1", text: "Zähle ORDERS", title: null, plan: false },
    },
    { command: "t3_open", args: { threadId: null } },
  ]);
});

test("T3 Code ist ein Agent-Anbieter mit eigenem Logo", () => {
  const entry = AI_PROVIDERS.find((provider) => provider.id === "t3");
  expect(entry).toEqual({ id: "t3", name: "T3 Code", binary: "", cli: true });
  expect(aiProviderSvg("t3")).toContain("T3");
  const profile = {
    id: "t3",
    provider: "t3" as const,
    binary: "",
    home: "",
    endpoint: "",
    model: "",
    effort: "",
    mode: "",
  };
  const status = { provider: "t3", installed: true, version: "0.1", keyStored: false };
  expect(aiReady(profile, status)).toBe(true);
  expect(aiReady(profile, { ...status, installed: false })).toBe(false);
});

test("Einträge rendern Freigaben, Rückfragen, Werkzeuge und Antworten", () => {
  const render = (entry: T3Item) =>
    renderToStaticMarkup(createElement(T3ItemView, { item: entry, threadId: "t" }));
  const approval = render(
    item("ap", 1, {
      kind: "approval",
      open: true,
      title: "Befehl ausführen?",
      text: "rm -rf build",
      requestId: "req",
      options: [
        { decision: "accept", label: "Ja" },
        { decision: "decline", label: "Nein" },
        { decision: "bogus", label: "Nie" },
      ],
    }),
  );
  expect(approval).toContain("Befehl ausführen?");
  expect(approval).toContain("rm -rf build");
  expect(approval).toContain(">Ja<");
  expect(approval).toContain(">Nein<");
  expect(approval).not.toContain(">Nie<");
  const question = render(
    item("q", 2, {
      kind: "question",
      open: true,
      requestId: "req-q",
      questions: [{ question: "Welches Schema?", options: [{ label: "SCOTT" }, { label: "HR" }] }],
    }),
  );
  expect(question).toContain("Welches Schema?");
  expect(question).toContain("SCOTT");
  expect(question).toContain('aria-pressed="false"');
  expect(question).toContain("Antworten");
  const answered = render(
    item("q", 2, { kind: "question", open: false, answer: { "Welches Schema?": "HR" } }),
  );
  expect(answered).toContain("Rückfrage beantwortet");
  expect(answered).toContain("HR");
  const command = render(
    item("c", 3, {
      kind: "command",
      title: "Befehl",
      text: "ls -la",
      detail: "a.sql",
      status: "running",
    }),
  );
  expect(command).toContain("ls -la");
  expect(command).toContain("a.sql");
  expect(command).toContain("Arbeitet");
  const answer = render(item("a", 4, { text: "Es gibt **42** Zeilen." }));
  expect(answer).toMatch(/<strong[^>]*><span>42<\/span><\/strong>/);
  const user = render(item("u", 5, { kind: "user", text: "<script>x</script>" }));
  expect(user).not.toContain("<script>");
  expect(render(item("e", 6, { kind: "error", text: "Limit erreicht" }))).toContain(
    "Limit erreicht",
  );
  expect(render(item("r", 7, { kind: "reasoning", text: "" }))).toBe("");
});

function list(threads: T3ThreadSummary[], project: string | null = null) {
  return renderToStaticMarkup(
    createElement(T3ThreadList, {
      shell: {
        ready: true,
        projects: [
          { id: "p1", title: "Shop", root: "/work/shop" },
          { id: "p2", title: "Lager", root: "/work/lager" },
        ],
        threads,
        older: { settledAt: "2026-01-01T00:00:00Z" },
      },
      project,
      activeId: "t1",
      loadingOlder: false,
      onProject: () => {},
      onPick: () => {},
      onNew: () => {},
      onOlder: () => {},
    }),
  );
}

test("Thread-Liste zeigt Projekte, wartende Threads und lädt Ältere nach", () => {
  const markup = list([
    summary("t1", { waiting: true }),
    summary("t2", { projectId: "p2", running: true }),
  ]);
  expect(markup).toContain("Thread t1");
  expect(markup).toContain("Shop · ");
  expect(markup).toContain("Lager · ");
  expect(markup).toContain("1 warten");
  expect(markup).toContain('aria-current="true"');
  expect(markup).toContain("Wartet auf dich");
  expect(markup).toContain("Ältere laden");
  const filtered = list([summary("t1"), summary("t2", { projectId: "p2" })], "p2");
  expect(filtered).not.toContain("Thread t1");
  expect(filtered).not.toContain("Lager · ");
});

test("Performance: Shell, Text-Deltas und Thread-Liste bleiben schnell und begrenzt", () => {
  const threads = Array.from({ length: 5000 }, (_, index) =>
    summary(`t${index}`, {
      projectId: `p${index % 20}`,
      updatedAt: `2026-12-${String(1 + (index % 28)).padStart(2, "0")}T00:00:00Z`,
    }),
  );
  let start = performance.now();
  let shell = applyT3Shell(EMPTY_T3_SHELL, {
    kind: "snapshot",
    projects: [],
    threads,
    older: null,
  });
  const snapshotMs = performance.now() - start;
  expect(shell.threads).toHaveLength(T3_MAX_THREADS);
  const updates: number[] = [];
  for (let index = 0; index < 300; index++) {
    start = performance.now();
    shell = applyT3Shell(shell, {
      kind: "thread",
      thread: summary(`t${index}`, { running: index % 2 === 0, updatedAt: "2026-12-30T00:00:00Z" }),
    });
    updates.push(performance.now() - start);
  }
  updates.sort((a, b) => a - b);
  const median = updates[150];
  const p95 = updates[285];

  let thread = applyT3Thread(EMPTY_T3_THREAD, {
    kind: "snapshot",
    thread: {
      id: "t",
      projectId: "p",
      title: "",
      status: "running",
      model: "",
      provider: "",
      runtimeMode: "",
    },
    items: Array.from({ length: T3_MAX_ITEMS }, (_, index) =>
      item(`i${index}`, index, { text: "x" }),
    ),
    hidden: 0,
  });
  start = performance.now();
  let offset = 1;
  for (let index = 0; index < 5000; index++) {
    thread = applyT3Thread(thread, {
      kind: "text",
      id: `i${T3_MAX_ITEMS - 1}`,
      offset,
      chunk: "token ",
    });
    offset += 6;
  }
  const deltaMs = performance.now() - start;
  expect(thread.items.at(-1)?.text.length).toBe(1 + 5000 * 6);

  const renders: number[] = [];
  let markup = "";
  for (let index = 0; index < 20; index++) {
    start = performance.now();
    markup = list(shell.threads);
    renders.push(performance.now() - start);
  }
  renders.sort((a, b) => a - b);
  const rows = markup.split("Thread t").length - 1;
  console.log(
    `t3 shell snapshot 5000: ${snapshotMs.toFixed(1)}ms, update median ${median.toFixed(2)}ms p95 ${p95.toFixed(2)}ms, 5000 deltas ${deltaMs.toFixed(1)}ms, list render median ${renders[10].toFixed(1)}ms rows ${rows}`,
  );
  expect(snapshotMs).toBeLessThan(150);
  expect(median).toBeLessThan(5);
  expect(p95).toBeLessThan(15);
  expect(deltaMs).toBeLessThan(1500);
  expect(rows).toBe(150);
  expect(renders[10]).toBeLessThan(150);
});

import { expect, test } from "bun:test";
import { reportScenario } from "../scripts/performance-report";
import { useAiAccess } from "../src/lib/ai/access";
import { useAiStore } from "../src/lib/ai/store";
import type { AiProfile } from "../src/lib/db/ai";
import {
  buildProblemPayload,
  type DescribableElement,
  describeElement,
  describeSplit,
  isDatabaseError,
  parseProblemVerdict,
  scrubProblemError,
} from "../src/lib/problem-reports/context";
import {
  createProblemDetector,
  DEAD_CLICKS,
  type ProblemSignal,
  RAGE_CLICKS,
  REACTION_MS,
} from "../src/lib/problem-reports/detector";
import {
  buildManualAttachment,
  buildManualPayload,
  draftManualReport,
  fallbackManualDraft,
  MANUAL_SENTENCE_LIMIT,
} from "../src/lib/problem-reports/manual";
import {
  problemReportBase,
  problemReportModelLabel,
  problemReportProfile,
} from "../src/lib/problem-reports/profile";
import {
  createProblemReporter,
  PROBLEM_COOLDOWN_MS,
  PROBLEM_SEEN_LIMIT,
  type ProblemReporterDeps,
} from "../src/lib/problem-reports/reporter";
import {
  PROBLEM_HISTORY_LIMIT,
  PROBLEM_PAYLOAD_LIMIT,
  type ProblemReportEntry,
  useProblemReports,
} from "../src/lib/problem-reports/settings";

import {
  clearProblemSteps,
  problemSteps,
  recordProblemStep,
  STEP_LIMIT,
} from "../src/lib/problem-reports/steps";

function element(
  attributes: Record<string, string>,
  text: string,
  options: { tag?: string; icon?: string; region?: DescribableElement } = {},
): DescribableElement {
  const self: DescribableElement = {
    tagName: options.tag ?? "BUTTON",
    textContent: text,
    getAttribute: (name) => attributes[name] ?? null,
    closest: (selector) => {
      const attribute = selector.match(/^\[([\w-]+)\]$/)?.[1];
      if (attribute) return attributes[attribute] ? self : null;
      return options.region ?? null;
    },
    querySelector: () =>
      options.icon ? element({ class: `lucide ${options.icon}` }, "", { tag: "svg" }) : null,
  };
  return self;
}

const profile = { id: "anthropic", provider: "anthropic", model: "small" } as AiProfile;
const dead: ProblemSignal<string> = {
  kind: "dead-click",
  count: 3,
  spanMs: 4200,
  reacted: false,
  target: "button icon=download",
};

function harness(overrides: Partial<ProblemReporterDeps> = {}) {
  const state = { now: 0, completions: 0, peak: 0, active: 0, submitted: [] as string[] };
  const entries: ProblemReportEntry[] = [];
  const reporter = createProblemReporter({
    now: () => state.now,
    id: () => `id-${entries.length}`,
    enabled: () => true,
    profile: () => profile,
    context: () => ({ route: "/_app/query", steps: [], errors: [], system: "l8db test" }),
    complete: async () => {
      state.completions++;
      state.peak = Math.max(state.peak, ++state.active);
      await Promise.resolve();
      state.active--;
      return {
        text: '```json\n{"report": true, "title": "Export: Schaltfläche reagiert nicht", "body": "### Beschreibung\\nx"}\n```',
        model: "small-1",
        input: 700,
        output: 120,
      };
    },
    submit: async (title) => {
      state.submitted.push(title);
      return "Issue erstellt: https://github.com/Leon-Achteresch/l8db/issues/1";
    },
    record: (entry) => entries.push(entry),
    ...overrides,
  });
  return { reporter, state, entries };
}

test("dead clicks need three unanswered clicks on one control; reactions and other targets reset", () => {
  const signals: ProblemSignal<string>[] = [];
  const detector = createProblemDetector<string>((signal) => signals.push(signal));
  for (const at of [0, 1000, 2000]) {
    detector.click("save", at);
    detector.settle("save", at);
  }
  expect(signals.map((signal) => [signal.kind, signal.count, signal.spanMs])).toEqual([
    ["dead-click", DEAD_CLICKS, 2000],
  ]);
  signals.length = 0;
  for (const at of [10_000, 11_000, 12_000]) {
    detector.click("next", at);
    detector.reaction(at + 50);
    detector.settle("next", at);
  }
  for (const [index, target] of ["a", "b", "a", "b", "a", "b"].entries()) {
    detector.click(target, 20_000 + index * 500);
    detector.settle(target, 20_000 + index * 500);
  }
  for (const at of [30_000, 34_000, 38_000]) {
    detector.click("slow", at);
    detector.settle("slow", at);
  }
  expect(signals).toEqual([]);
  for (let index = 0; index < RAGE_CLICKS; index++) {
    detector.click("page", 50_000 + index * 200);
    detector.reaction(50_000 + index * 200 + 20);
  }
  expect(signals).toEqual([
    { kind: "rage-click", count: RAGE_CLICKS, spanMs: 1400, reacted: true, target: "page" },
  ]);
});

test("payload carries technical signals only: labels are opt-in and never read from data regions", () => {
  const button = element({ "data-feature": "export.csv" }, "  KUNDEN_2024 exportieren  ", {
    icon: "lucide-download",
    region: element({ role: "dialog" }, "", { tag: "DIV" }),
  });
  expect(describeElement(button, false)).toBe("button icon=download feature=export.csv in dialog");
  expect(describeElement(button, true)).toBe(
    'button "KUNDEN_2024 exportieren" icon=download feature=export.csv in dialog',
  );
  const treeitem = element({ role: "treeitem" }, "geheime_tabelle", { tag: "DIV" });
  expect(describeElement(treeitem, true)).toBe("treeitem");
  const hostile = element({ role: 'x" onload', "data-feature": "a b" }, "x".repeat(500));
  expect(describeElement(hostile, true)).toBe(`button "${"x".repeat(40)}"`);

  expect(
    scrubProblemError(
      "x = 'Max' in \"Kunden\" Key (mail)=(a@b.de) auf 203.0.113.7 und db.intern:5432",
    ),
  ).toBe("x = '…' in \"…\" Key (mail)=(…) auf <host> und <host>");
  for (const message of [
    "no such table: kunden",
    "ORA-00942: Tabelle oder View nicht vorhanden",
    "ERROR: relation kunden does not exist (SQLSTATE 42P01)",
    "connection refused",
    "permission denied for schema intern",
  ])
    expect(isDatabaseError(message)).toBe(true);
  expect(isDatabaseError("Cannot read properties of undefined (reading 'map')")).toBe(false);
  const payload = buildProblemPayload({
    signal: dead,
    route: "/_app/query",
    steps: Array.from({ length: 8 }, (_, index) => ({ at: index, text: "x".repeat(5000) })),
    errors: Array.from({ length: 50 }, () => "e".repeat(5000)),
    system: "l8db 0.21.0 · macOS",
    now: 9000,
  });
  expect(payload.length).toBeLessThanOrEqual(PROBLEM_PAYLOAD_LIMIT);
  expect(payload.startsWith("Signal: Klicks ohne Reaktion (3 Klicks in 4,2 s")).toBe(true);
  expect(payload).toContain("Bedienelement: button icon=download\nAnsicht: /_app/query");

  expect(parseProblemVerdict('{"report": false, "reason": "SQL-Fehler"}')).toEqual({
    report: false,
    title: "",
    body: "",
    reason: "SQL-Fehler",
  });
  expect(parseProblemVerdict('{"report": true, "title": "", "body": "x"}')).toBeNull();
  expect(parseProblemVerdict("kein JSON")).toBeNull();
});

test("reporter runs one AI call per cooldown, never repeats a problem and stops when switched off", async () => {
  const { reporter, state, entries } = harness();
  const results = await Promise.all(
    Array.from({ length: 10_000 }, (_, index) => reporter.handle(dead, `sig-${index % 100}`)),
  );
  expect(results.filter(Boolean).length).toBe(1);
  expect([state.completions, state.peak, state.submitted.length]).toEqual([1, 1, 1]);
  expect(entries[0]).toMatchObject({
    outcome: "reported",
    kind: "dead-click",
    provider: "anthropic",
    model: "small-1",
    input: 700,
    output: 120,
  });
  expect(entries[0].payload).toContain("Bedienelement: button icon=download");

  state.now = PROBLEM_COOLDOWN_MS - 1;
  expect(await reporter.handle(dead, "other")).toBe(false);
  state.now = PROBLEM_COOLDOWN_MS;
  expect(await reporter.handle(dead, "sig-0")).toBe(false);
  expect(await reporter.handle(dead, "other")).toBe(true);
  expect(state.completions).toBe(2);
  for (let index = 0; index < 200; index++) {
    state.now += PROBLEM_COOLDOWN_MS;
    await reporter.handle(dead, `later-${index}`);
  }
  expect(reporter.remembered).toBeLessThanOrEqual(PROBLEM_SEEN_LIMIT);
  expect(reporter.busy).toBe(false);

  const off = harness({ enabled: () => false });
  expect(await off.reporter.handle(dead, "x")).toBe(false);
  const unconsented = harness({ profile: () => null });
  expect(await unconsented.reporter.handle(dead, "x")).toBe(false);
  expect([off.state.completions, unconsented.state.completions]).toEqual([0, 0]);
  expect([off.entries.length, unconsented.entries.length]).toEqual([0, 0]);

  let aborted = false;
  const cancelled = harness({
    complete: (_profile, _system, _payload, _max, signal) =>
      new Promise((_resolve, reject) => {
        signal.addEventListener("abort", () => {
          aborted = true;
          reject(new Error("Abgebrochen"));
        });
      }),
  });
  const pending = cancelled.reporter.handle(dead, "x");
  cancelled.reporter.cancel();
  expect(await pending).toBe(false);
  expect(aborted).toBe(true);
  expect(cancelled.state.submitted).toEqual([]);
  expect(cancelled.entries[0]).toMatchObject({ outcome: "failed", detail: "Abgebrochen" });
  expect(cancelled.reporter.remembered).toBe(0);

  const declined = harness({
    complete: async () => ({
      text: '{"report": false, "reason": "Datenbankfehler"}',
      model: "",
      input: 1,
      output: 1,
    }),
  });
  expect(await declined.reporter.handle(dead, "x")).toBe(false);
  expect(declined.state.submitted).toEqual([]);
  expect(declined.entries[0]).toMatchObject({ outcome: "dismissed", detail: "Datenbankfehler" });
});

test("without an own choice the last chat provider and model are used, otherwise an approved one", () => {
  const session = (id: string, profileId: string, updatedAt: number, usageModel?: string) => ({
    id,
    title: "",
    profileId,
    nativeId: null,
    cwd: "",
    messages: [],
    connectionIds: [],
    updatedAt,
    usageModel,
  });
  const profiles = useAiStore.getState().profiles;
  const withModel = (id: string, model: string) =>
    profiles.map((entry) => (entry.id === id ? { ...entry, model } : entry));
  useAiAccess.setState({ enabled: true, consent: [] });
  useProblemReports.getState().update({ profileId: "", model: "", modelProfileId: "" });

  useAiStore.setState({ profiles, profileId: "gemini-cli", sessions: [] });
  expect(problemReportBase("")?.provider).toMatch(/^(ollama|lmstudio)$/);

  useAiAccess.getState().grant("anthropic");
  expect(problemReportBase("")?.provider).toBe("anthropic");

  useAiAccess.getState().grant("claude");
  useAiStore.setState({
    profiles: withModel("claude", "sonnet"),
    profileId: "anthropic",
    sessions: [
      session("old", "anthropic", 10),
      session("new", "claude", 20, "claude-sonnet-5-5"),
      session("cli", "gemini-cli", 30),
    ],
  });
  expect(problemReportBase("")?.provider).toBe("anthropic");
  useAiStore.setState({ sessions: [session("new", "claude", 20, "claude-sonnet-5-5")] });
  expect(problemReportProfile()).toMatchObject({ provider: "claude", model: "sonnet", effort: "" });
  useAiStore.setState({ profiles });
  const claude = problemReportBase("");
  expect(claude && problemReportModelLabel(claude)).toBe("claude-sonnet-5-5");
  expect(problemReportProfile()?.model).toBe("");

  useProblemReports.getState().update({ model: "gpt-mini", modelProfileId: "openai" });
  expect(problemReportProfile()?.model).toBe("");
  useProblemReports.getState().update({ profileId: "openai" });
  expect(problemReportBase("openai")?.provider).toBe("openai");
  expect(problemReportProfile()).toBeNull();
  useAiAccess.getState().grant("openai");
  expect(problemReportProfile()).toMatchObject({ provider: "openai", model: "gpt-mini" });

  useProblemReports.getState().update({ profileId: "", model: "", modelProfileId: "" });
  useAiAccess.setState({ consent: [] });
  useAiStore.setState({ profiles, profileId: "codex", sessions: [] });
});

test("problem report performance: 200k interaction events stay constant in time and memory", async () => {
  let signals = 0;
  const detector = createProblemDetector<number>(() => signals++);
  const samples: number[] = [];
  let peak = 0;
  for (let batch = 0; batch < 200; batch++) {
    const start = performance.now();
    for (let index = 0; index < 1000; index++) {
      const at = (batch * 1000 + index) * 120;
      const target = index % 7 === 0 ? index : 1;
      detector.click(target, at);
      if (index % 3) detector.reaction(at + 10);
      detector.settle(target, at);
      peak = Math.max(peak, detector.retained);
    }
    samples.push(performance.now() - start);
  }
  samples.sort((a, b) => a - b);
  const medianMs = samples[100];
  const p95Ms = samples[190];
  expect(peak).toBeLessThanOrEqual(RAGE_CLICKS + DEAD_CLICKS);
  expect(medianMs).toBeLessThan(5);
  expect(p95Ms).toBeLessThan(20);

  const store = useProblemReports.getState();
  for (let index = 0; index < 500; index++)
    store.record({
      id: `entry-${index}`,
      at: index,
      kind: "error",
      outcome: "failed",
      detail: "d".repeat(5000),
      provider: "anthropic",
      model: "m",
      payload: "p".repeat(50_000),
      input: 1,
      output: 1,
    });
  const history = useProblemReports.getState().history;
  expect(history.length).toBe(PROBLEM_HISTORY_LIMIT);
  expect(history[0].id).toBe("entry-499");
  expect(JSON.stringify(history).length).toBeLessThan(PROBLEM_HISTORY_LIMIT * 4000);
  expect(useProblemReports.getState().enabled).toBe(false);
  store.clearHistory();

  await reportScenario("problem-reports", {
    events: 200_000,
    batchOf1000MedianMs: medianMs,
    batchOf1000P95Ms: p95Ms,
    signals,
    retainedClickTimes: peak,
    reactionWindowMs: REACTION_MS,
    historyEntries: PROBLEM_HISTORY_LIMIT,
    aiRequestsPer10000Signals: 1,
    aiConcurrency: 1,
    idleObservers: 0,
    databaseRequests: 0,
  });
});

test("manual report: one sentence becomes a draft, context is attached without labels", async () => {
  const context = {
    route: "/_app/tables/$name",
    split: describeSplit({
      panes: ["a", "b", "c"],
      paneTabs: [["a", "x"], ["b"], ["c"]],
      layout: { dir: "row", children: [null, { dir: "column", children: [null, null] }] },
      focusedPane: 1,
      masters: [null, 0, null],
      away: false,
    }),
    steps: [{ at: 1000, text: 'Klick button "Kundenliste" icon=columns-2 in toolbar' }],
    errors: ["grid: boom"],
    system: "l8db 1.0.0 · macOS · Fenster 1200x800",
    now: 3000,
  };
  expect(context.split).toBe(
    "3 Bereiche, Layout row[·,column[·,·]], Tabs je Bereich 2/1/1, Fokus 2, 1 Master-Detail",
  );
  expect(
    describeSplit({
      panes: ["a"],
      paneTabs: [["a"]],
      layout: null,
      focusedPane: 0,
      masters: [],
      away: false,
    }),
  ).toBe("");

  const payload = buildManualPayload("Splitview springt zurück", context);
  expect(payload).toContain("Meldung des Nutzers: Splitview springt zurück");
  expect(payload).toContain("Splitview: 3 Bereiche");
  expect(payload).toContain('"Kundenliste"');
  const attachment = buildManualAttachment(context);
  expect(attachment).not.toContain("Kundenliste");
  expect(attachment).toContain("Klick button icon=columns-2 in toolbar");
  expect(buildManualPayload("x".repeat(50_000), context).length).toBeLessThanOrEqual(
    MANUAL_SENTENCE_LIMIT + PROBLEM_PAYLOAD_LIMIT,
  );

  let calls = 0;
  const drafted = await draftManualReport("Splitview springt zurück", context, async (sent) => {
    calls++;
    expect(sent).toBe(payload);
    return '{"report": true, "title": "Splitview: Fokus springt", "body": "### Beschreibung\\nx"}';
  });
  expect(drafted).toEqual({ title: "Splitview: Fokus springt", body: "### Beschreibung\nx" });
  expect(calls).toBe(1);

  const fallback = {
    title: "Splitview springt zurück",
    body: "### Beschreibung\nSplitview springt zurück",
  };
  expect(await draftManualReport(" Splitview springt zurück ", context, null)).toEqual(fallback);
  expect(
    await draftManualReport("Splitview springt zurück", context, async () => {
      throw new Error("offline");
    }),
  ).toEqual(fallback);
  expect(
    await draftManualReport("Splitview springt zurück", context, async () => "kaputt"),
  ).toEqual(fallback);
  expect(fallbackManualDraft("a".repeat(200)).title.length).toBe(80);
});

test("manual report performance: 200k recorded steps stay bounded and constant in time", async () => {
  clearProblemSteps();
  const samples: number[] = [];
  let peak = 0;
  for (let batch = 0; batch < 200; batch++) {
    const start = performance.now();
    for (let index = 0; index < 1000; index++) {
      recordProblemStep(
        `Klick button icon=${(batch * 1000 + index) % 37} ${"x".repeat(400)}`,
        index,
      );
      peak = Math.max(peak, problemSteps().length);
    }
    samples.push(performance.now() - start);
  }
  samples.sort((a, b) => a - b);
  const medianMs = samples[100];
  const p95Ms = samples[190];
  const steps = problemSteps();
  expect(peak).toBe(STEP_LIMIT);
  expect(steps.every((step) => step.text.length <= 160)).toBe(true);
  expect(medianMs).toBeLessThan(5);
  expect(p95Ms).toBeLessThan(20);
  recordProblemStep("Ansicht /a", 1);
  recordProblemStep("Ansicht /a", 2);
  expect(problemSteps().filter((step) => step.text === "Ansicht /a")).toEqual([
    { at: 2, text: "Ansicht /a" },
  ]);
  const start = performance.now();
  for (let index = 0; index < 1000; index++)
    buildManualAttachment({
      route: "/_app/query",
      split: "",
      steps: problemSteps(),
      errors: ["e".repeat(5000)],
      system: "s",
      now: 10,
    });
  const attachmentMs = (performance.now() - start) / 1000;
  expect(attachmentMs).toBeLessThan(1);
  clearProblemSteps();
  expect(problemSteps().length).toBe(0);

  await reportScenario("problem-reports-manual", {
    steps: 200_000,
    batchOf1000MedianMs: medianMs,
    batchOf1000P95Ms: p95Ms,
    retainedSteps: STEP_LIMIT,
    retainedStepChars: 160,
    attachmentBuildMs: attachmentMs,
    aiRequestsPerReport: 1,
    idleTimers: 0,
    idleObservers: 0,
    databaseRequests: 0,
  });
});

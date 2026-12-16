import { afterAll, beforeEach, describe, expect, mock, test } from "bun:test";
import { createElement, isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { TelemetrySample } from "../src/lib/telemetry-example";

const SAMPLES: TelemetrySample[] = [
  {
    name: "process.memory",
    value: 412.34,
    unit: "megabyte",
    attributes: { os: "macos", ram: "16-32", cores: "8-15", db: "postgres" },
    live: true,
  },
  { name: "process.cpu", value: 3.21, unit: "percent", attributes: { os: "macos" }, live: true },
  { name: "startup.shell", value: 184, unit: "millisecond", attributes: {}, live: true },
  { name: "dom.nodes", value: 2312, unit: "none", attributes: { tabs: "3" }, live: true },
  {
    name: "db.command",
    value: 84,
    unit: "millisecond",
    attributes: { family: "postgres", outcome: "ok" },
    live: false,
  },
  {
    name: "ui.stall",
    value: 120,
    unit: "millisecond",
    attributes: { view: "table" },
    live: false,
  },
];

mock.module("@/lib/telemetry-example", () => ({ telemetryExample: async () => SAMPLES }));

const { USAGE_METRICS_CONSENT, useSettingsStore } = await import("../src/lib/settings");
const { useOrganizationStore } = await import("../src/lib/organization-state");
const { usageConsentDue } = await import("../src/features/usage-consent/usage-consent-due");
const { UsageConsentDialog } = await import("../src/features/usage-consent/usage-consent-dialog");
const { TelemetryExampleList } = await import(
  "../src/features/usage-consent/telemetry-example-list"
);
const { finishOnboarding } = await import("../src/features/onboarding/finish-onboarding");
const { telemetryExample } = await import("@/lib/telemetry-example");
const { Button } = await import("../src/components/ui/button");
const { DialogContent } = await import("../src/components/ui/dialog");

const storage = new Map<string, string>();
const persistOptions = useSettingsStore.persist.getOptions();
useSettingsStore.persist.setOptions({
  storage: {
    getItem: (key) => JSON.parse(storage.get(key) ?? "null"),
    setItem: (key, value) => void storage.set(key, JSON.stringify(value)),
    removeItem: (key) => void storage.delete(key),
  },
});

afterAll(() => {
  useSettingsStore.persist.setOptions(persistOptions);
  useOrganizationStore.setState({ policy: null });
});

beforeEach(() => {
  storage.clear();
  useOrganizationStore.setState({ policy: null });
  useSettingsStore.setState({
    onboardingDone: true,
    crashReports: true,
    usageMetrics: false,
    usageMetricsConsent: 0,
    usageMetricsAsked: 0,
  });
});

const app = { main: true, dev: false, locked: false };

function elements(node: ReactNode): ReactElement<Record<string, unknown>>[] {
  if (Array.isArray(node)) return node.flatMap(elements);
  if (!isValidElement<Record<string, unknown>>(node)) return [];
  return [node, ...elements(node.props.children as ReactNode)];
}

function dialogParts(onOpenChange?: (open: boolean) => void) {
  const tree = elements(UsageConsentDialog({ open: true, onOpenChange }));
  const buttons = tree.filter((node) => node.type === Button);
  const button = (label: string) => {
    const match = buttons.find((node) => node.props.children === label);
    if (!match) throw new Error(`Button ${label} fehlt`);
    return match.props.onClick as () => void;
  };
  const content = tree.find((node) => node.type === DialogContent);
  if (!content) throw new Error("DialogContent fehlt");
  return { yes: button("Senden"), no: button("Nicht senden"), content: content.props };
}

describe("usage consent is due", () => {
  test("after onboarding in the main production window until answered", () => {
    expect(USAGE_METRICS_CONSENT).toBe(3);
    expect(usageConsentDue(useSettingsStore.getState(), app)).toBe(true);
    useSettingsStore.setState({ usageMetricsAsked: 2 });
    expect(usageConsentDue(useSettingsStore.getState(), app)).toBe(true);
    useSettingsStore.setState({ usageMetricsAsked: USAGE_METRICS_CONSENT });
    expect(usageConsentDue(useSettingsStore.getState(), app)).toBe(false);
  });

  test("not before onboarding, in other windows, in dev builds or under a policy lock", () => {
    const state = () => useSettingsStore.getState();
    expect(usageConsentDue({ ...state(), onboardingDone: false }, app)).toBe(false);
    expect(usageConsentDue(state(), { ...app, main: false })).toBe(false);
    expect(usageConsentDue(state(), { ...app, dev: true })).toBe(false);
    expect(usageConsentDue(state(), { ...app, locked: true })).toBe(false);
    useOrganizationStore.setState({
      policy: {
        path: "",
        managed: true,
        organization: "Example",
        support: "",
        settings: { usageMetrics: false },
        allowAi: true,
        allowExtensions: true,
        allowPersonalSync: true,
        allowMcp: true,
        allowMcpWrites: true,
      },
    });
    expect(usageConsentDue(state(), { main: true, dev: false })).toBe(false);
  });
});

describe("usage consent dialog", () => {
  test("yes turns usage metrics on with the current consent and keeps crash reports", () => {
    dialogParts().yes();
    expect(useSettingsStore.getState()).toMatchObject({
      usageMetrics: true,
      usageMetricsConsent: USAGE_METRICS_CONSENT,
      usageMetricsAsked: USAGE_METRICS_CONSENT,
      crashReports: true,
    });
    expect(JSON.parse(storage.get("l8db.settings") ?? "{}").state.usageMetricsAsked).toBe(
      USAGE_METRICS_CONSENT,
    );
  });

  test("no turns usage metrics off, records the answer and keeps crash reports", () => {
    useSettingsStore.setState({ usageMetrics: true, usageMetricsConsent: 2, crashReports: false });
    dialogParts().no();
    expect(useSettingsStore.getState()).toMatchObject({
      usageMetrics: false,
      usageMetricsConsent: 0,
      usageMetricsAsked: USAGE_METRICS_CONSENT,
      crashReports: false,
    });
    expect(usageConsentDue(useSettingsStore.getState(), app)).toBe(false);
  });

  test("the startup dialog cannot be dismissed, the settings dialog can", () => {
    const required = dialogParts().content;
    expect(required.showCloseButton).toBe(false);
    const event = new Event("keydown", { cancelable: true });
    (required.onEscapeKeyDown as (event: Event) => void)(event);
    expect(event.defaultPrevented).toBe(true);
    const outside = new Event("pointerdown", { cancelable: true });
    (required.onInteractOutside as (event: Event) => void)(outside);
    expect(outside.defaultPrevented).toBe(true);

    const changes: boolean[] = [];
    const manual = dialogParts((open) => changes.push(open));
    expect(manual.content.showCloseButton).toBe(true);
    expect(manual.content.onEscapeKeyDown).toBeUndefined();
    expect(manual.content.onInteractOutside).toBeUndefined();
    manual.yes();
    expect(changes).toEqual([false]);
    expect(useSettingsStore.getState().usageMetrics).toBe(true);
  });
});

describe("persisted consent", () => {
  const rehydrate = async (state?: Record<string, unknown>) => {
    if (state) storage.set("l8db.settings", JSON.stringify({ state, version: 2 }));
    await useSettingsStore.persist.rehydrate();
    return useSettingsStore.getState();
  };

  test("earlier opt-ins, opt-outs and toast declines are asked once more", async () => {
    for (const earlier of [
      { usageMetrics: true, usageMetricsConsent: 2 },
      { usageMetrics: false, usageMetricsConsent: 0 },
      { usageMetrics: true, usageMetricsConsent: 1 },
    ]) {
      const state = await rehydrate({ onboardingDone: true, ...earlier });
      expect(state.usageMetricsAsked).toBe(0);
      expect(state.usageMetrics).toBe(earlier.usageMetrics);
      expect(usageConsentDue(state, app)).toBe(true);
    }
  });

  test("fresh installs wait for onboarding and answered users stay answered", async () => {
    useSettingsStore.setState({ onboardingDone: false });
    const fresh = await rehydrate();
    expect(fresh.usageMetricsAsked).toBe(0);
    expect(usageConsentDue(fresh, app)).toBe(false);
    const answered = await rehydrate({ onboardingDone: true, usageMetricsAsked: 3 });
    expect(usageConsentDue(answered, app)).toBe(false);
    const broken = await rehydrate({ onboardingDone: true, usageMetricsAsked: "3" });
    expect(broken.usageMetricsAsked).toBe(0);
  });

  test("resetting settings keeps the answer", () => {
    useSettingsStore.getState().setUsageMetrics(true);
    useSettingsStore.getState().resetToDefaults();
    expect(useSettingsStore.getState().usageMetricsAsked).toBe(USAGE_METRICS_CONSENT);
    expect(useSettingsStore.getState().usageMetrics).toBe(false);
  });
});

describe("onboarding", () => {
  test("finishing after the telemetry step stores the answer", () => {
    useSettingsStore.setState({
      onboardingDone: false,
      usageMetrics: true,
      usageMetricsConsent: 0,
    });
    finishOnboarding(true);
    expect(useSettingsStore.getState()).toMatchObject({
      onboardingDone: true,
      usageMetrics: true,
      usageMetricsConsent: USAGE_METRICS_CONSENT,
      usageMetricsAsked: USAGE_METRICS_CONSENT,
    });
    expect(usageConsentDue(useSettingsStore.getState(), app)).toBe(false);
  });

  test("skipping before the telemetry step leaves the question for the dialog", () => {
    useSettingsStore.setState({ onboardingDone: false });
    finishOnboarding(false);
    expect(useSettingsStore.getState().usageMetricsAsked).toBe(0);
    expect(usageConsentDue(useSettingsStore.getState(), app)).toBe(true);
  });
});

describe("telemetry example list", () => {
  test("previews one row per metric group from telemetryExample() and expands to all", async () => {
    const samples = await telemetryExample();
    const collapsed = renderToStaticMarkup(createElement(TelemetryExampleList, { samples }));
    for (const name of ["process.memory", "startup.shell", "dom.nodes", "db.command"])
      expect(collapsed).toContain(`data-telemetry-sample="${name}"`);
    expect(collapsed).not.toContain('data-telemetry-sample="process.cpu"');
    expect(collapsed).not.toContain('data-telemetry-sample="ui.stall"');
    expect(collapsed).toContain("412,3");
    expect(collapsed).toContain("MB");
    expect(collapsed).toContain("os=");
    expect(collapsed).toContain("macos");
    expect(collapsed).toContain("Alle 6 Messwerte");
    expect(collapsed).toContain("gerade gemessen");
    expect(collapsed).toContain("Beispielwert");

    const expanded = renderToStaticMarkup(
      createElement(TelemetryExampleList, { samples, defaultExpanded: true }),
    );
    for (const sample of samples)
      expect(expanded).toContain(`data-telemetry-sample="${sample.name}"`);
    expect(expanded).toContain("family=");
    expect(expanded).toContain("Weniger");
  });

  test("shows placeholders while loading and nothing without samples", () => {
    expect(renderToStaticMarkup(createElement(TelemetryExampleList, { samples: null }))).toContain(
      'aria-busy="true"',
    );
    expect(renderToStaticMarkup(createElement(TelemetryExampleList, { samples: [] }))).toBe("");
  });
});

import { appRows, type DashboardVariable, type Dataset } from "@/lib/dashboards";
import { answerAppCheck } from "@/lib/db/mcp-open";
import { arm, codeKey, isStuck, release } from "./guard";
import type { AppHandle } from "./host";
import type { AppData, AppReport, FrameMessage } from "./protocol";
import { readTheme } from "./theme";

const WIDE = 1280;
const NARROW = 760;
const HEIGHT = 800;
const START_MS = 8000;
const SETTLE_MS = 900;
const RESIZE_MS = 300;
const REPORT_MS = 2000;
const MAX_ERRORS = 5;

interface Sample {
  dataset: Dataset;
  columns: string[];
  rows: Record<string, unknown>[];
}

export interface AppCheckRequest {
  kind: "check_app";
  id: string;
  code: string;
  data: Record<string, Sample>;
  variables: DashboardVariable[];
}

export interface AppCheckReport extends AppReport {
  errors: string[];
  warnings: string[];
}

export function isAppCheck(value: unknown): value is AppCheckRequest {
  const request = value as AppCheckRequest | null;
  return (
    request?.kind === "check_app" &&
    typeof request.id === "string" &&
    typeof request.code === "string" &&
    Boolean(request.data) &&
    Array.isArray(request.variables)
  );
}

const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export async function checkApp({
  code,
  data,
  variables,
}: Pick<AppCheckRequest, "code" | "data" | "variables">): Promise<AppCheckReport> {
  const report: AppCheckReport = {
    errors: [],
    warnings: [],
    overflow: [],
    text: "",
    elements: 0,
    height: 0,
  };
  const fail = (error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    if (report.errors.length < MAX_ERRORS && !report.errors.includes(message))
      report.errors.push(message);
  };
  const key = codeKey(code);
  if (isStuck(key)) {
    fail("Dieser Code hat l8db zuletzt blockiert (Endlosschleife).");
    return report;
  }
  const holder = document.createElement("div");
  holder.inert = true;
  holder.ariaHidden = "true";
  holder.style.cssText = `position:fixed;top:0;left:0;z-index:-1;width:${WIDE}px;height:${HEIGHT}px;opacity:0;pointer-events:none;overflow:hidden`;
  document.body.append(holder);
  let handle: AppHandle | null = null;
  let onReport: ((value: AppReport) => void) | null = null;
  let onStart: (alive: boolean) => void = () => {};
  const started = new Promise<boolean>((resolve) => {
    onStart = resolve;
  });
  const onMessage = (message: FrameMessage) => {
    if (message.type === "rendered") onStart(true);
    else if (message.type === "report") onReport?.(message.report);
    else if (message.type === "error") {
      fail(message.message);
      if (message.fatal) onStart(false);
    }
  };
  const inspect = () =>
    new Promise<AppReport | null>((resolve) => {
      onReport = resolve;
      handle?.inspect();
      setTimeout(() => resolve(null), REPORT_MS);
    });
  try {
    const { mountApp } = await import("./host");
    await arm(key);
    const loading: AppData = {
      columns: [],
      rows: [],
      loading: true,
      error: null,
      truncated: false,
    };
    handle = await mountApp(
      holder,
      code,
      {
        data: Object.fromEntries(Object.keys(data).map((name) => [name, loading])),
        state: {
          filters: variables.map((variable) => ({
            name: variable.name,
            label: variable.label,
            type: variable.type,
            options: variable.options,
            multiple: variable.multiple,
            value: variable.defaultValue ?? "",
          })),
          period: "all",
          page: "1",
          pages: [{ id: "1", name: "Seite 1" }],
          presenting: false,
        },
        theme: readTheme(holder),
      },
      onMessage,
    );
    report.warnings.push(...handle.program.warnings);
    const alive = await Promise.race([started, pause(START_MS).then(() => null)]);
    if (alive === null) fail("Die App hat nach 8 Sekunden noch nichts gerendert.");
    if (!alive) return report;
    for (const [name, sample] of Object.entries(data))
      handle.setData(name, {
        ...appRows(sample.dataset, sample),
        loading: false,
        error: null,
        truncated: false,
      });
    await pause(SETTLE_MS);
    const wide = await inspect();
    if (!wide) {
      fail("Die App antwortet nicht mehr.");
      return report;
    }
    Object.assign(report, wide);
    holder.style.width = `${NARROW}px`;
    await pause(RESIZE_MS);
    const narrow = await inspect();
    for (const entry of narrow?.overflow ?? [])
      report.overflow.push(`bei ${NARROW} px Breite: ${entry}`);
  } catch (error) {
    fail(error);
  } finally {
    handle?.dispose();
    holder.remove();
    release(key);
  }
  return report;
}

export async function answerCheck(request: AppCheckRequest): Promise<void> {
  await answerAppCheck(request.id, await checkApp(request));
}

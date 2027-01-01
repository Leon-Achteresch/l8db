import { getCurrentWindow } from "@tauri-apps/api/window";
import { type StartupState, startupLeaving, startupRemember } from "@/lib/db/windows";
import { IS_MAC } from "@/lib/platform";
import { currentHoliday } from "@/lib/seasonal";
import { leaveCapture, serializeView } from "@/lib/startup-view";

const SETTLE_LIMIT_MS = 700;
const QUIET_MS = 50;
const SAVE_LIMIT_MS = 2000;
const PAINT_LIMIT_MS = 500;
const DAYS_AHEAD = 366;

function pageColor(): [number, number, number] | null {
  const context = document.createElement("canvas").getContext("2d");
  if (!context) return null;
  context.fillStyle = getComputedStyle(document.documentElement).backgroundColor;
  context.fillRect(0, 0, 1, 1);
  const [red, green, blue] = context.getImageData(0, 0, 1, 1).data;
  return [red, green, blue];
}

export function nextHolidayChange(now = new Date(), holidayAt = currentHoliday): number | null {
  const today = holidayAt(now);
  for (let day = 1; day <= DAYS_AHEAD; day++) {
    const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate() + day);
    if (today || holidayAt(midnight)) return midnight.getTime();
  }
  return null;
}

function startupState(view: string): StartupState {
  return {
    view,
    dark: document.documentElement.classList.contains("dark"),
    followsSystem: (localStorage.getItem("theme") ?? "system") === "system",
    background: pageColor(),
    expires: nextHolidayChange(),
  };
}

function quiet(root: Element): Promise<void> {
  return new Promise((resolve) => {
    let idle: ReturnType<typeof setTimeout> | undefined;
    const done = () => {
      clearTimeout(idle);
      clearTimeout(limit);
      observer.disconnect();
      resolve();
    };
    const wait = () => {
      clearTimeout(idle);
      idle = setTimeout(done, QUIET_MS);
    };
    const limit = setTimeout(done, SETTLE_LIMIT_MS);
    const observer = new MutationObserver(wait);
    observer.observe(root, {
      subtree: true,
      childList: true,
      attributes: true,
      characterData: true,
    });
    wait();
  });
}

function painted(): Promise<boolean> {
  return new Promise((resolve) => {
    setTimeout(() => resolve(false), PAINT_LIMIT_MS);
    requestAnimationFrame(() =>
      requestAnimationFrame(() => setTimeout(() => resolve(true), QUIET_MS)),
    );
  });
}

async function saveStart() {
  const root = document.getElementById("root") as HTMLElement;
  const hidden = IS_MAC && document.hidden;
  if (!hidden) {
    await new Promise(requestAnimationFrame);
    await quiet(root);
  }
  const unfit = hidden || document.querySelector('[role="dialog"],[role="alertdialog"]');
  let html = unfit ? null : serializeView(root);
  if (html) {
    document.body.replaceChildren();
    window.__L8DB_COVER__?.(html);
    if (!IS_MAC && !(await painted())) html = null;
  }
  await startupRemember(startupState(html ? crypto.randomUUID() : ""), html);
}

export async function captureStart() {
  const limit = new Promise<void>((resolve) => setTimeout(resolve, SAVE_LIMIT_MS));
  await Promise.race([saveStart(), limit]).catch(() => undefined);
  if (await startupLeaving()) await getCurrentWindow().destroy();
  else leaveCapture();
}

export function forgetStart() {
  return startupRemember(startupState(""), null);
}

import { isTauri } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { appRouter } from "@/lib/app-router";
import { activateConnectionWithToast, useConnectionSwitch } from "@/lib/ssh/activation";

export const SWITCH_CONNECTION_EVENT = "switch-connection";

let pending = false;

export async function switchConnection(id: string): Promise<void> {
  if (pending || useConnectionSwitch.getState().isSwitching) return;
  pending = true;
  try {
    if (await activateConnectionWithToast(id)) await appRouter()?.navigate({ to: "/" });
  } finally {
    pending = false;
  }
}

export function initWindowSwitch(): () => void {
  if (!isTauri()) return () => undefined;
  const unlisten = Promise.resolve()
    .then(() =>
      getCurrentWindow().listen<string>(SWITCH_CONNECTION_EVENT, (event) => {
        void switchConnection(event.payload);
      }),
    )
    .catch(() => null);
  return () => {
    void unlisten.then((stop) => stop?.());
  };
}

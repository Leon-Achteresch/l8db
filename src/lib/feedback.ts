import { getVersion } from "@tauri-apps/api/app";
import { SENTRY_DSN } from "@/lib/crash-reporting";
import { lockedSetting, useOrganizationStore } from "@/lib/organization-state";
import { useSettingsStore } from "@/lib/settings";
import { currentRoute, osName } from "@/lib/telemetry";

export const FEEDBACK_TIMEOUT_MS = 15_000;

export function feedbackAvailable(): boolean {
  if (!useOrganizationStore.getState().policy) return false;
  return !lockedSetting("usageMetrics") || useSettingsStore.getState().usageMetrics;
}

export async function sendFeedback(
  message: string,
  tags: Record<string, string>,
  timeoutMs = FEEDBACK_TIMEOUT_MS,
): Promise<void> {
  if (!feedbackAvailable()) throw new Error("Feedback ist durch die Organisation gesperrt.");
  const context = { ...tags, route: currentRoute(), os: osName() };
  const [sentry, version] = await Promise.all([
    import("@/lib/sentry"),
    getVersion().catch(() => "unknown"),
  ]);
  const client = new sentry.BrowserClient({
    dsn: SENTRY_DSN,
    release: `l8db@${version}`,
    environment: import.meta.env.DEV ? "development" : "production",
    integrations: [],
    dataCollection: { userInfo: false },
    transport: sentry.makeFetchTransport,
    stackParser: sentry.defaultStackParser,
  });
  const scope = new sentry.Scope();
  scope.setClient(client);
  scope.addEventProcessor((event) => ({ ...event, breadcrumbs: undefined }));
  client.init();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await new Promise<void>((resolve, reject) => {
      const fail = () => reject(new Error("Feedback konnte nicht gesendet werden."));
      timer = setTimeout(fail, timeoutMs);
      client.on("afterSendEvent", (_event, { statusCode }) =>
        statusCode && statusCode >= 200 && statusCode < 300 ? resolve() : fail(),
      );
      sentry.captureFeedback({ message, source: tags.source, tags: context }, {}, scope);
    });
  } finally {
    clearTimeout(timer);
    void client.close(0);
  }
}

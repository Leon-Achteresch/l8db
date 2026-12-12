import type { Page } from "playwright";

export async function seedReportIssueVideo(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const internals = (
      window as unknown as {
        __TAURI_INTERNALS__: {
          invoke: (command: string, args?: Record<string, unknown>) => Promise<unknown>;
        };
      }
    ).__TAURI_INTERNALS__;
    const original = internals.invoke;
    const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
    internals.invoke = async (command, args) => {
      if (command === "issue_reports_available") return true;
      if (command === "ai_complete") {
        await wait(1600);
        return {
          truncated: false,
          model: "demo",
          text: JSON.stringify({
            report: true,
            title: "Splitview: Fokus springt beim Tabwechsel in den ersten Bereich",
            body: [
              "### Beschreibung",
              "Im geteilten Arbeitsbereich springt der Fokus nach einem Tabwechsel zurück in den ersten Bereich.",
              "",
              "### Schritte",
              "1. Tab an den rechten Rand ziehen, um zwei Bereiche zu öffnen.",
              "2. Im zweiten Bereich einen anderen Tab wählen.",
              "",
              "### Erwartet",
              "Der zweite Bereich bleibt aktiv.",
              "",
              "### Tatsächlich",
              "Der erste Bereich wird aktiv.",
            ].join("\n"),
          }),
        };
      }
      if (command === "issue_report_manual") {
        await wait(1100);
        return "Issue erstellt: https://github.com/Leon-Achteresch/l8db/issues/431";
      }
      return original(command, args);
    };
  });
}

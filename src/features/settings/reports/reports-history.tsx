import { Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ReportsHistoryEntry } from "@/features/settings/reports/reports-history-entry";
import { useProblemReports } from "@/lib/problem-reports/settings";

export function ReportsHistory() {
  const history = useProblemReports((state) => state.history);
  const clearHistory = useProblemReports((state) => state.clearHistory);

  if (history.length === 0) return null;

  return (
    <section className="space-y-2 py-2" data-feature="settings.reports.history">
      <div className="flex items-center justify-between">
        <h3 className="text-sm font-medium">Verlauf</h3>
        <Button variant="ghost" size="sm" onClick={clearHistory}>
          <Trash2 />
          Leeren
        </Button>
      </div>
      <ul className="space-y-1.5">
        {history.map((entry) => (
          <ReportsHistoryEntry key={entry.id} entry={entry} />
        ))}
      </ul>
    </section>
  );
}

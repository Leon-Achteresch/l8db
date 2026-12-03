import { Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ReportsHistoryEntry } from "@/features/settings/reports/reports-history-entry";
import { useProblemReports } from "@/lib/problem-reports/settings";

export function ReportsHistory() {
  const history = useProblemReports((state) => state.history);
  const clearHistory = useProblemReports((state) => state.clearHistory);

  return (
    <section className="space-y-2" data-feature="settings.reports.history">
      <div className="flex items-center justify-between">
        <h3 className="text-sm font-medium">Verlauf</h3>
        {history.length ? (
          <Button variant="ghost" size="sm" onClick={clearHistory}>
            <Trash2 />
            Leeren
          </Button>
        ) : null}
      </div>
      {history.length ? (
        <ul className="space-y-1.5">
          {history.map((entry) => (
            <ReportsHistoryEntry key={entry.id} entry={entry} />
          ))}
        </ul>
      ) : (
        <p className="text-xs text-muted-foreground">Noch kein Lauf.</p>
      )}
    </section>
  );
}

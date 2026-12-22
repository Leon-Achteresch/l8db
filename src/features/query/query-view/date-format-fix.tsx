import { useEffect, useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import type { SavedConnection } from "@/lib/connections";
import { formatProblem, germanFormat, setDateFormat } from "@/lib/oracle-format";

interface Props {
  connection: SavedConnection;
  error: string;
  source: { text: string; base: number };
  script: boolean;
  onReplace: (start: number, end: number, text: string) => void;
  onRun: (sql: string) => void;
}

export function DateFormatFix({ connection, error, source, script, onReplace, onRun }: Props) {
  const [switched, setSwitched] = useState(false);
  const german = germanFormat(connection);
  const problem = useMemo(
    () => formatProblem(connection, source.text, error),
    [connection, source.text, error],
  );
  useEffect(() => {
    if (!switched || !german || script) return;
    setSwitched(false);
    onRun(source.text);
  }, [switched, german, script, source.text, onRun]);

  if (switched && script)
    return (
      <p role="status" className="px-4 py-3 text-sm font-medium">
        Umgestellt. Das Skript ab hier erneut ausführen.
      </p>
    );
  if (!problem) return null;
  const { literal, expected, canSwitch, fixed, run } = problem;
  return (
    <div className="flex shrink-0 flex-wrap items-center justify-between gap-x-6 gap-y-3 px-4 py-3">
      <div className="min-w-0 text-sm tabular-nums">
        <p className="font-medium">{literal} passt hier nicht.</p>
        <p className="text-muted-foreground">Diese Abfrage erwartet {expected}.</p>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button
          size="sm"
          variant={canSwitch ? "ghost" : "default"}
          onClick={() => {
            onReplace(source.base, source.base + source.text.length, fixed);
            if (run && !script) onRun(fixed);
          }}
        >
          Nur diese Abfrage ändern
        </Button>
        {canSwitch && (
          <Button
            size="sm"
            onClick={() => {
              setSwitched(true);
              setDateFormat([connection.id], "de");
            }}
          >
            Verbindung auf {literal} umstellen
          </Button>
        )}
      </div>
    </div>
  );
}

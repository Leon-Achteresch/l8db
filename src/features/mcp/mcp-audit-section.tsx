import { History, RefreshCw, Search, Trash2 } from "lucide-react";
import { useMemo, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { McpAuditRow } from "@/features/mcp/mcp-audit-row";
import { McpEmptyState } from "@/features/mcp/mcp-empty-state";
import { McpSectionHeader } from "@/features/mcp/mcp-section-header";
import { clearMcpAudit, type McpAuditEntry } from "@/lib/mcp";

interface McpAuditSectionProps {
  audit: McpAuditEntry[];
  onRefresh: () => void;
}

export function McpAuditSection({ audit, onRefresh }: McpAuditSectionProps) {
  const [query, setQuery] = useState("");
  const [clearing, setClearing] = useState(false);

  const filtered = useMemo(() => {
    if (!query.trim()) return audit;
    const q = query.toLowerCase();
    return audit.filter(
      (entry) =>
        entry.connection.toLowerCase().includes(q) ||
        entry.tool.toLowerCase().includes(q) ||
        entry.sql.toLowerCase().includes(q) ||
        (entry.error ?? "").toLowerCase().includes(q),
    );
  }, [audit, query]);

  const handleClear = async () => {
    setClearing(true);
    try {
      await clearMcpAudit();
      onRefresh();
      toast.success("Audit-Protokoll wurde geleert.");
    } catch (error) {
      toast.error(String(error));
    } finally {
      setClearing(false);
    }
  };

  return (
    <section data-tour="mcp-audit" className="space-y-4">
      <McpSectionHeader title="Audit">
        <div className="relative w-full sm:w-56">
          <Search className="absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Suchen…"
            aria-label="Protokoll durchsuchen"
            className="h-8 pl-8 text-xs"
          />
        </div>
        <Button
          variant="ghost"
          size="icon-sm"
          onClick={onRefresh}
          aria-label="Protokoll neu laden"
          title="Neu laden"
        >
          <RefreshCw className="size-3.5" />
        </Button>
        <Button
          variant="ghost"
          size="icon-sm"
          className="text-muted-foreground hover:text-destructive"
          onClick={handleClear}
          disabled={clearing || audit.length === 0}
          aria-label="Protokoll leeren"
          title="Leeren"
        >
          <Trash2 className="size-3.5" />
        </Button>
      </McpSectionHeader>

      {audit.length === 0 ? (
        <McpEmptyState icon={History} title="Noch keine Aufrufe" />
      ) : filtered.length === 0 ? (
        <McpEmptyState
          icon={Search}
          title="Keine Treffer"
          action={
            <Button variant="outline" size="sm" onClick={() => setQuery("")}>
              Suche zurücksetzen
            </Button>
          }
        />
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-left">
            <thead>
              <tr className="font-mono text-[10px] tracking-wider text-muted-foreground uppercase">
                <th className="w-0 py-2 pr-3 pl-2.5 font-normal">
                  <span className="sr-only">Status</span>
                </th>
                <th className="py-2 pr-3 font-normal">Zeit</th>
                <th className="py-2 pr-3 font-normal">Verbindung</th>
                <th className="py-2 pr-3 font-normal">Tool</th>
                <th className="py-2 pr-3 font-normal">Befehl</th>
                <th className="py-2 pr-2.5 text-right font-normal">Dauer</th>
              </tr>
            </thead>
            <tbody>
              {filtered.map((entry) => (
                <McpAuditRow
                  key={`${entry.ts}-${entry.connection}-${entry.tool}-${entry.sql.slice(0, 16)}`}
                  entry={entry}
                />
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

import { AlignLeft, Clock, FileText, Table } from "lucide-react";
import { McpLimitField } from "@/features/mcp/mcp-limit-field";
import { McpSectionHeader } from "@/features/mcp/mcp-section-header";
import type { McpConfig } from "@/lib/mcp";

interface McpLimitsSectionProps {
  config: McpConfig;
  onUpdateConfig: (patch: (current: McpConfig) => McpConfig) => void;
}

export function McpLimitsSection({ config, onUpdateConfig }: McpLimitsSectionProps) {
  return (
    <section data-tour="mcp-limits" className="space-y-4">
      <McpSectionHeader title="Limits" />
      <div className="grid gap-2 sm:grid-cols-2 2xl:grid-cols-4">
        <McpLimitField
          label="Zeilen pro Abfrage"
          value={config.maxRows}
          unit="Zeilen"
          min={1}
          max={1000}
          icon={Table}
          onChange={(maxRows) => onUpdateConfig((current) => ({ ...current, maxRows }))}
        />
        <McpLimitField
          label="Zeichen pro Zelle"
          value={config.maxCellChars}
          unit="Zeichen"
          min={10}
          max={10000}
          icon={AlignLeft}
          onChange={(maxCellChars) => onUpdateConfig((current) => ({ ...current, maxCellChars }))}
        />
        <McpLimitField
          label="Zeichen pro Antwort"
          value={config.maxChars}
          unit="Zeichen"
          min={500}
          max={200000}
          icon={FileText}
          onChange={(maxChars) => onUpdateConfig((current) => ({ ...current, maxChars }))}
        />
        <McpLimitField
          label="Abfrage-Timeout"
          value={config.queryTimeout}
          unit="Sek."
          min={5}
          max={300}
          icon={Clock}
          onChange={(queryTimeout) => onUpdateConfig((current) => ({ ...current, queryTimeout }))}
        />
      </div>
    </section>
  );
}

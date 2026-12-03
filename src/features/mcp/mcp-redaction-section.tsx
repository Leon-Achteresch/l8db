import { RotateCcw } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { McpRedactionTester } from "@/features/mcp/mcp-redaction-tester";
import { McpRuleList } from "@/features/mcp/mcp-rule-list";
import { McpSectionHeader } from "@/features/mcp/mcp-section-header";
import { defaultRedaction, type McpConfig, type RedactRule } from "@/lib/mcp";

interface McpRedactionSectionProps {
  config: McpConfig;
  onUpdateConfig: (patch: (current: McpConfig) => McpConfig) => void;
}

export function McpRedactionSection({ config, onUpdateConfig }: McpRedactionSectionProps) {
  const resetToDefault = async () => {
    try {
      const standard = await defaultRedaction();
      onUpdateConfig((current) => ({ ...current, redaction: standard }));
      toast.success("Standard-Maskierungsregeln wiederhergestellt.");
    } catch (error) {
      toast.error(String(error));
    }
  };

  const updateColumns = (columns: RedactRule[]) => {
    onUpdateConfig((current) => ({
      ...current,
      redaction: { ...current.redaction, columns },
    }));
  };

  const updateValues = (values: RedactRule[]) => {
    onUpdateConfig((current) => ({
      ...current,
      redaction: { ...current.redaction, values },
    }));
  };

  const updateReplacement = (replacement: string) => {
    onUpdateConfig((current) => ({
      ...current,
      redaction: { ...current.redaction, replacement },
    }));
  };

  return (
    <section className="space-y-5">
      <McpSectionHeader title="Datenschutz">
        <label htmlFor="mcp-replacement-val" className="text-xs text-muted-foreground">
          Ersatztext
        </label>
        <Input
          id="mcp-replacement-val"
          className="h-8 w-40 font-mono text-xs"
          value={config.redaction.replacement}
          onChange={(event) => updateReplacement(event.target.value)}
          placeholder="[GESCHWÄRZT]"
        />
        <Button variant="ghost" size="sm" className="h-8 text-xs" onClick={resetToDefault}>
          <RotateCcw className="size-3.5" />
          Standard
        </Button>
      </McpSectionHeader>

      <div className="grid gap-4 xl:grid-cols-2">
        <McpRuleList
          title="Spaltennamen"
          rules={config.redaction.columns}
          onChange={updateColumns}
        />
        <McpRuleList title="Zellwerte" rules={config.redaction.values} onChange={updateValues} />
      </div>

      <McpRedactionTester config={config} />
    </section>
  );
}

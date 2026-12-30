import { Terminal } from "lucide-react";
import { McpClientTile } from "@/features/mcp/mcp-client-tile";
import { McpCommandBox } from "@/features/mcp/mcp-command-box";
import { McpEmptyState } from "@/features/mcp/mcp-empty-state";
import { McpSectionHeader } from "@/features/mcp/mcp-section-header";
import type { McpClient } from "@/lib/mcp";
import { GUIDED_CLIENT } from "@/lib/mcp-guide";

interface McpClientsSectionProps {
  clients: McpClient[];
  command: string;
  onToggleClient: (client: McpClient) => void;
  onGuide: () => void;
}

const rank = (client: McpClient) => (client.installed || client.registered ? 0 : 1);

export function McpClientsSection({
  clients,
  command,
  onToggleClient,
  onGuide,
}: McpClientsSectionProps) {
  const sorted = [...clients].sort((a, b) => rank(a) - rank(b));
  return (
    <section
      data-tour="mcp-clients"
      data-tour-ready={clients.some((client) => client.registered) || undefined}
      className="space-y-4"
    >
      <McpSectionHeader title="Clients" />
      {clients.length === 0 ? (
        <McpEmptyState icon={Terminal} title="Keine MCP-Clients gefunden" />
      ) : (
        <div className="grid grid-cols-[repeat(auto-fill,minmax(17rem,1fr))] gap-2">
          {sorted.map((client) => (
            <McpClientTile
              key={client.id}
              client={client}
              onToggle={() => onToggleClient(client)}
              onGuide={client.id === GUIDED_CLIENT ? onGuide : undefined}
            />
          ))}
        </div>
      )}
      {command ? <McpCommandBox command={command} /> : null}
    </section>
  );
}

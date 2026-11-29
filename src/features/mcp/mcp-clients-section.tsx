import { Terminal } from "lucide-react";
import { McpClientTile } from "@/features/mcp/mcp-client-tile";
import { McpCommandBox } from "@/features/mcp/mcp-command-box";
import { McpEmptyState } from "@/features/mcp/mcp-empty-state";
import { McpSectionHeader } from "@/features/mcp/mcp-section-header";
import type { McpClient } from "@/lib/mcp";

interface McpClientsSectionProps {
  clients: McpClient[];
  command: string;
  onToggleClient: (client: McpClient) => void;
}

const rank = (client: McpClient) => (client.installed || client.registered ? 0 : 1);

export function McpClientsSection({ clients, command, onToggleClient }: McpClientsSectionProps) {
  const sorted = [...clients].sort((a, b) => rank(a) - rank(b));
  return (
    <section className="space-y-4">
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
            />
          ))}
        </div>
      )}
      {command ? <McpCommandBox command={command} /> : null}
    </section>
  );
}

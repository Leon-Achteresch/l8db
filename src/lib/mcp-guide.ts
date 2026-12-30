import type { McpClient, McpConfig } from "@/lib/mcp";

export const GUIDED_CLIENT = "deutschlandgpt";
export const GUIDED_CLIENT_URL = "de.deutschlandgpt.desktop://open";
export const GUIDE_POLL_MS = 2000;

export const GUIDE_STEPS = ["Datenbanken", "Freigeben", "Loslegen"] as const;

export const GUIDE_PROMPTS = [
  "Welche Datenbanken siehst du über l8db?",
  "Zeig mir mit l8db die zehn größten Tabellen.",
  "Suche mit l8db nach Tabellen zu Kunden und erkläre sie mir.",
] as const;

export function mcpSetUp(
  config: Pick<McpConfig, "enabled" | "connections">,
  clients: Pick<McpClient, "registered">[],
): boolean {
  return (
    config.enabled &&
    config.connections.some((connection) => connection.exposed) &&
    clients.some((client) => client.registered)
  );
}

export function guideStep(
  config: Pick<McpConfig, "enabled" | "connections">,
  client: Pick<McpClient, "registered" | "lastSeen">,
): number {
  const ready = config.enabled && config.connections.some((connection) => connection.exposed);
  if (!ready || !client.registered) return 0;
  return client.lastSeen ? 2 : 1;
}

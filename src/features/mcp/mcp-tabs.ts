export const MCP_TABS = [
  "connections",
  "clients",
  "security",
  "limits",
  "audit",
  "advanced",
] as const;

export type McpTab = (typeof MCP_TABS)[number];

export function parseMcpTab(value: unknown): McpTab | undefined {
  return MCP_TABS.find((tab) => tab === value);
}

import { createFileRoute } from "@tanstack/react-router";
import { type McpTab, parseMcpTab } from "@/features/mcp/mcp-tabs";
import { McpView } from "@/features/mcp/mcp-view";

export const Route = createFileRoute("/mcp")({
  validateSearch: (search: Record<string, unknown>): { tab?: McpTab } => ({
    tab: parseMcpTab(search.tab),
  }),
  component: McpView,
});

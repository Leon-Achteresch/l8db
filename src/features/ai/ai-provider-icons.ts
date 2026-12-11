import anthropic from "thesvg/anthropic";
import gemini from "thesvg/gemini";
import openai from "thesvg/openai";
import { mcpClientSvg } from "@/features/mcp/mcp-client-icons";

const API_ICONS: Record<string, string> = {
  openai: openai.svg,
  anthropic: anthropic.svg.replace('fill="#ffff"', 'fill="currentColor"'),
  google: gemini.svg,
};
const T3_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><rect width="24" height="24" rx="6" fill="currentColor"/><text x="12" y="16.2" text-anchor="middle" font-family="ui-monospace,monospace" font-size="11" font-weight="700" style="fill:var(--background)">T3</text></svg>';
const CLI_ICONS: Record<string, string> = {
  codex: "codex",
  claude: "claude-code",
  "gemini-cli": "gemini",
  opencode: "opencode",
  copilot: "copilot",
};

export function aiProviderSvg(id: string): string | null {
  if (id === "t3") return T3_SVG;
  return API_ICONS[id] ?? (CLI_ICONS[id] ? mcpClientSvg(CLI_ICONS[id]) : null);
}

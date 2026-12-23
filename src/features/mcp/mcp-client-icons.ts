import claudeDesktop from "thesvg/claude";
import claudeCode from "thesvg/claude-code";
import codex from "thesvg/codex";
import cursor from "thesvg/cursor";
import geminiCli from "thesvg/gemini-cli";
import githubCopilot from "thesvg/github-copilot";
import opencode from "thesvg/opencode";
import vscode from "thesvg/visual-studio-code";
import windsurf from "thesvg/windsurf";

const DEUTSCHLANDGPT =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="1.5" y="6.5" width="21" height="11" rx="5.5"/><circle cx="7" cy="12" r="2.5"/></svg>';

const CLIENT_ICONS: Record<string, string> = {
  deutschlandgpt: DEUTSCHLANDGPT,
  "claude-code": claudeCode.svg,
  "claude-desktop": claudeDesktop.svg,
  codex: codex.svg.replace('fill="#111"', 'fill="currentColor"'),
  copilot: githubCopilot.svg,
  gemini: geminiCli.svg,
  cursor: cursor.svg.replace("fill: #edecec", "fill: currentColor"),
  windsurf: windsurf.svg,
  opencode: opencode.svg,
  vscode: vscode.svg,
};

export function mcpClientSvg(id: string): string | null {
  return CLIENT_ICONS[id] ?? null;
}

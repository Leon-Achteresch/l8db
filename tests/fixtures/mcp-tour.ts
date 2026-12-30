import type { Page } from "playwright";
import { seedApp } from "./perf-app";

export async function seedMcp(page: Page, connections: number, ready = false): Promise<void> {
  await seedApp(page, 4);
  await page.addInitScript(
    ({ count, ready }) => {
      const saved = Array.from({ length: count }, (_, index) => ({
        id: `mcp-${index}`,
        name: index === 0 ? "Demo Shop" : `Projekt ${String(index).padStart(3, "0")}`,
        kind: index === 1 ? "postgres" : "sqlite",
        connectionString:
          index === 1 ? "postgresql://demo@db.example.com:5432/demo" : `/data/projekt-${index}.db`,
        sslMode: "disable",
      }));
      localStorage.setItem(
        "l8db.connections",
        JSON.stringify({
          state: { connections: saved, activeId: null, favoriteServerKeys: [], serverOrder: [] },
          version: 0,
        }),
      );
      const rule = (name: string, pattern: string) => ({ name, pattern, enabled: true });
      const redaction = {
        columns: [
          rule("Passwörter", "pass(word|wd)?"),
          rule("Bankdaten", "iban"),
          rule("E-Mail", "e[_-]?mail"),
          rule("Telefon", "phone|telefon"),
        ],
        values: [rule("E-Mail-Adressen", "[^@ ]+@[^@ ]+"), rule("IBAN", "[A-Z]{2}[0-9]{2}")],
        replacement: "[redacted]",
      };
      let config: Record<string, unknown> = {
        enabled: ready,
        maxRows: 50,
        maxCellChars: 200,
        maxChars: 20000,
        queryTimeout: 30,
        redaction,
        connections: ready ? [{ id: "mcp-0", exposed: true, readOnly: true }] : [],
        workflows: false,
        testViews: false,
        autoIssueReports: false,
        autoImprovementReports: false,
      };
      let clients = [
        { id: "claude-code", name: "Claude Code", configPath: "~/.claude.json", installed: true },
        { id: "cursor", name: "Cursor", configPath: "~/.cursor/mcp.json", installed: true },
        { id: "codex", name: "Codex", configPath: "~/.codex/config.toml", installed: false },
      ].map((client) => ({
        ...client,
        registered: ready && client.id === "cursor",
        lastSeen: null,
      }));
      const calls: string[] = [];
      const runtime = window as unknown as {
        __mcpCalls: string[];
        __TAURI_INTERNALS__: { invoke: (cmd: string, args?: never) => Promise<unknown> };
      };
      runtime.__mcpCalls = calls;
      const original = runtime.__TAURI_INTERNALS__.invoke;
      runtime.__TAURI_INTERNALS__.invoke = async (cmd, args) => {
        calls.push(cmd);
        const input = (args ?? {}) as Record<string, unknown>;
        if (cmd === "mcp_config") return structuredClone(config);
        if (cmd === "mcp_save_config") {
          config = structuredClone(input.config) as Record<string, unknown>;
          return null;
        }
        if (cmd === "mcp_clients") return clients;
        if (cmd === "mcp_register") {
          clients = clients.map((client) =>
            client.id === input.id ? { ...client, registered: input.on === true } : client,
          );
          return clients;
        }
        if (cmd === "mcp_server_command") return "/Applications/l8db.app/Contents/MacOS/l8db --mcp";
        if (cmd === "mcp_audit_tail") return [];
        if (cmd === "mcp_redact_preview") return input.text;
        return original(cmd, args);
      };
    },
    { count: connections, ready },
  );
}

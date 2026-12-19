import { describe, expect, mock, test } from "bun:test";
import manifest from "../extention/tnsnames/l8db-extension.json";
import type { Json, L8dbApi, TreeItem, VaultConnection } from "../packages/extension-api/src";
import { validateManifest } from "../packages/extension-api/src/manifest";

mock.module("@tauri-apps/api/core", () => ({
  invoke: async () => null,
  Resource: class {},
  Channel: class {},
  transformCallback: () => 0,
}));
const local = new Map<string, string>();
Object.defineProperty(globalThis, "window", {
  value: {
    localStorage: {
      getItem: (key: string) => local.get(key) ?? null,
      setItem: (key: string, value: string) => local.set(key, value),
      removeItem: (key: string) => local.delete(key),
    },
  },
  configurable: true,
});

const { mergeVaultConnections } = await import("../src/lib/connection-export/vault");
const { parseConnectionUrl, oracleConnectString } = await import("../src/lib/connection-url");
const {
  activate,
  parseTnsNames,
  connectionUrl,
  describe: summary,
  toTree,
} = await import("../extention/tnsnames/src/extension");

const SAMPLE = `
# Kommentar mit ORCL = (DESCRIPTION=)
ORCL, ORCL.EXAMPLE.COM =
  (DESCRIPTION =
    (ADDRESS = (PROTOCOL = TCP)(HOST = db.example.com)(PORT = 1521))
    (CONNECT_DATA = (SERVER = DEDICATED) (SERVICE_NAME = orcl.example.com))
  )

LEGACY=(DESCRIPTION=(ADDRESS=(PROTOCOL=TCP)(HOST=legacy.example.com)(PORT=1522))(CONNECT_DATA=(SID=SCOTT)))

SECURE =
  (DESCRIPTION =
    (ADDRESS_LIST =
      (ADDRESS = (PROTOCOL = TCPS)(HOST = a.example.com)(PORT = 2484))
      (ADDRESS = (PROTOCOL = TCPS)(HOST = b.example.com)(PORT = 2484))
    )
    (CONNECT_DATA = (SERVICE_NAME = secure))
  )

IFILE = /etc/oracle/extra.ora
broken = (DESCRIPTION = (ADDRESS = (HOST = x
`;

describe("tnsnames extension", () => {
  test("manifest passes the host validation", () => {
    expect(validateManifest(manifest).id).toBe("l8db.tnsnames");
  });

  test("parses aliases, alias lists, SID, TCPS and address lists", () => {
    const entries = parseTnsNames(SAMPLE);
    expect(entries.map((entry) => entry.alias)).toEqual([
      "LEGACY",
      "ORCL",
      "ORCL.EXAMPLE.COM",
      "SECURE",
    ]);
    const orcl = entries.find((entry) => entry.alias === "ORCL")!;
    expect(orcl).toMatchObject({ host: "db.example.com", port: 1521, service: "orcl.example.com" });
    expect(orcl.descriptor.startsWith("(DESCRIPTION=(ADDRESS=(PROTOCOL=TCP)")).toBe(true);
    expect(summary(orcl)).toBe("db.example.com:1521/orcl.example.com");
    expect(summary(entries[0]!)).toBe("legacy.example.com:1522/SID SCOTT");
    const secure = entries.find((entry) => entry.alias === "SECURE")!;
    expect(secure).toMatchObject({ host: "a.example.com", port: 2484, service: "secure" });
    expect(toTree([secure])[0]).toMatchObject({
      icon: "database",
      command: "tns.connect",
      commandArguments: "SECURE",
    });
  });

  test("builds a URL the app accepts and keeps the full descriptor", () => {
    const [legacy] = parseTnsNames(SAMPLE);
    const url = parseConnectionUrl(connectionUrl(legacy!, "SCOTT"), "oracle");
    expect(url.hostname).toBe("legacy.example.com");
    expect(url.port).toBe("1522");
    expect(url.username).toBe("SCOTT");
    expect(oracleConnectString(url)).toBe(legacy!.descriptor);
  });

  test("activation renders the tree, loads a file and saves a connection the app imports", async () => {
    const store = new Map<string, Json>();
    const commands = new Map<string, (payload?: Json) => unknown>();
    const trees: TreeItem[][] = [];
    const saved: VaultConnection[] = [];
    const inputs = ["SCOTT", "tiger"];
    const api = {
      commands: {
        registerCommand: (id: string, run: (payload?: Json) => unknown) => {
          commands.set(id, run);
          return { dispose() {} };
        },
      },
      storage: {
        get: async (key: string) => store.get(key) ?? null,
        set: async (key: string, value: Json) => void store.set(key, value),
      },
      views: { setTreeData: async (_: string, items: TreeItem[]) => void trees.push(items) },
      workspace: {
        showOpenDialog: async () => "/picked/tnsnames.ora",
        readTextFile: async () => SAMPLE,
      },
      window: { showInputBox: async () => inputs.shift(), showQuickPick: async () => undefined },
      notifications: {
        showInfo: async () => undefined,
        showWarning: async () => undefined,
        showError: async () => undefined,
      },
      connections: {
        save: async (items: VaultConnection[]) => {
          saved.push(...items);
          return { added: items.length, updated: 0, skipped: [] };
        },
      },
    } as unknown as L8dbApi;
    await activate(
      { extensionId: "l8db.tnsnames", extensionPath: "", storagePath: "", subscriptions: [] },
      api,
    );
    expect(trees[0]?.[0]?.command).toBe("tns.load");
    await commands.get("tns.load")!();
    expect(trees.at(-1)).toHaveLength(4);
    await commands.get("tns.connect")!("ORCL");
    expect(saved).toHaveLength(1);
    expect(saved[0]!.password).toBe("tiger");
    expect(saved[0]!.connectionString).not.toContain("tiger");
    const merge = mergeVaultConnections(saved, []);
    expect(merge.skipped).toEqual([]);
    expect(merge.added[0]).toMatchObject({ kind: "oracle", name: "ORCL (SCOTT)" });
    expect(merge.passwords.get(saved[0]!.id)).toBe("tiger");
  });

  test("parses a large tnsnames.ora quickly and caps the tree", () => {
    const block = (i: number) =>
      `DB${i} = (DESCRIPTION = (ADDRESS = (PROTOCOL = TCP)(HOST = h${i}.example.com)(PORT = 1521)) (CONNECT_DATA = (SERVICE_NAME = s${i})))\n`;
    const text = Array.from({ length: 5000 }, (_, i) => block(i)).join("");
    const times: number[] = [];
    for (let run = 0; run < 15; run++) {
      const start = performance.now();
      const entries = parseTnsNames(text);
      times.push(performance.now() - start);
      expect(entries).toHaveLength(500);
    }
    times.sort((a, b) => a - b);
    const median = times[7]!;
    const p95 = times[14]!;
    console.log(
      `tnsnames parse 5000 entries (${(text.length / 1024).toFixed(0)} KiB): median ${median.toFixed(1)} ms, p95 ${p95.toFixed(1)} ms`,
    );
    expect(median).toBeLessThan(150);
    expect(p95).toBeLessThan(400);
  });
});

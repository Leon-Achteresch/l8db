import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createTestDatabase } from "../extention/table-json-viewer/create-test-database";
import manifest from "../extention/table-json-viewer/l8db-extension.json";
import { assembleTableJson, detectMapping } from "../extention/table-json-viewer/src/assemble";
import { activate } from "../extention/table-json-viewer/src/extension";
import type {
  ExtensionContext,
  Json,
  JsonPanelOptions,
  L8dbApi,
  TableSnapshot,
} from "../packages/extension-api/src";
import { validateArchive, validateManifest } from "../packages/extension-api/src/manifest";
import { readTableSnapshot } from "../src/lib/extensions/table-snapshot";

const columns = [
  "REF",
  "DOCUMENT_ID",
  "POSITION_NO",
  "LEVEL",
  "IS_OBJECT",
  "NODE_NAME",
  "NODE_VALUE",
  "NODE_ATTR",
  "NODE_CONTENT",
];
const fields = [
  ["Location", "Musterstadt"],
  ["Warehouse", "Musterstadt"],
  ["Client", "demo"],
  ["OrderStatus", "planned"],
  ["OrderNumber", "2026XX0000001"],
  ["OrderReference", null],
  ["OrderNoteNumber", null],
  ["PurchaseNumber", null],
  ["DeliveryNoteNumber", "LS000000001"],
  ["DeliveryDate", "2026-09-30"],
  ["ProcessTimestamp", "2026-01-02T13:00:00+01:00"],
] as const;

function row(
  name: string,
  level: number,
  position: number,
  value: string | null = null,
  group = "10271",
) {
  return {
    REF: String(100000100 + position),
    DOCUMENT_ID: group,
    POSITION_NO: String(position),
    LEVEL: String(level),
    IS_OBJECT: "0",
    NODE_NAME: name,
    NODE_VALUE: value,
    NODE_ATTR: null,
    NODE_CONTENT: null,
  };
}

function snapshot(
  rows = [
    ...fields.map(([name, value], index) => row(name, 2, index + 2, value)),
    { ...row("OrderResponse", 1, 1), IS_OBJECT: "1" },
  ],
): TableSnapshot {
  return {
    connectionId: "fixture",
    database: "test",
    schema: "public",
    table: "responses",
    filter: "DOCUMENT_ID = 10271",
    columns,
    rows,
  };
}

function assemble(table: TableSnapshot) {
  const mapping = detectMapping(table.columns);
  if (!mapping) throw new Error("Missing mapping");
  return assembleTableJson(table, mapping);
}

function harness(picks: (string | undefined)[] = [], entrypoint = activate) {
  type Handler = Parameters<L8dbApi["commands"]["registerCommand"]>[1];
  const commands = new Map<string, Handler>();
  const storage = new Map<string, Json>();
  const panels: { id: string; options: JsonPanelOptions }[] = [];
  const notifications: string[] = [];
  const api = {
    commands: {
      registerCommand: (id: string, handler: Handler) => {
        commands.set(id, handler);
        return { dispose: () => commands.delete(id) };
      },
    },
    storage: {
      get: async (key: string) => storage.get(key) ?? null,
      set: async (key: string, value: Json) => {
        storage.set(key, value);
      },
    },
    window: {
      showQuickPick: async () => {
        const label = picks.shift();
        return label === undefined ? undefined : [{ label }];
      },
    },
    notifications: {
      showInfo: async (message: string) => {
        notifications.push(message);
      },
    },
    panels: {
      openJson: async (id: string, options: JsonPanelOptions) => {
        panels.push({ id, options });
      },
    },
  } as unknown as L8dbApi;
  entrypoint({ subscriptions: [] } as unknown as ExtensionContext, api);
  return { commands, storage, panels, notifications };
}

async function packagedEntrypoint() {
  const archive = validateArchive(
    JSON.parse(
      await readFile(
        new URL(
          "../extention/table-json-viewer/leon-achteresch.table-json-viewer-0.1.0.l8db-extension",
          import.meta.url,
        ),
        "utf8",
      ),
    ),
  );
  const module = { exports: {} as { activate: typeof activate } };
  new Function("module", "exports", archive.files[archive.manifest.main])(module, module.exports);
  return module.exports.activate;
}

describe("TableJSONViewer", () => {
  test("reconstructs the supplied table with the root row last", () => {
    expect(assemble(snapshot())).toEqual({
      documents: 1,
      value: { OrderResponse: Object.fromEntries(fields) },
    });
  });

  test("keeps values intact, uses CLOB for NULL, and preserves empty objects", () => {
    const table = snapshot([
      { ...row("LongText", 1, 1), NODE_CONTENT: "a".repeat(2000) },
      { ...row("EmptyString", 1, 2, ""), NODE_CONTENT: "fallback" },
      row("Number", 1, 3, "9007199254740993"),
      row("NullText", 1, 4, "NULL"),
      { ...row("EmptyObject", 1, 5), IS_OBJECT: "1" },
    ]);
    expect(assemble(table).value).toEqual({
      LongText: "a".repeat(2000),
      EmptyString: "",
      Number: "9007199254740993",
      NullText: "NULL",
      EmptyObject: {},
    });
  });

  test("repeated nested names form arrays and document groups stay separate", () => {
    const table = snapshot([
      row("Response", 1, 1),
      row("Item", 2, 2),
      row("Name", 3, 3, "First"),
      row("Item", 2, 4),
      row("Name", 3, 5, "Second"),
      row("Response", 1, 1, null, "10272"),
      row("Name", 2, 2, "Other", "10272"),
    ]);
    expect(assemble(table)).toEqual({
      documents: 2,
      value: [
        { Response: { Item: [{ Name: "First" }, { Name: "Second" }] } },
        { Response: { Name: "Other" } },
      ],
    });
  });

  test("supports a filtered subtree and safely handles special JSON keys", () => {
    const table = snapshot([row("__proto__", 2, 1, "safe"), row("constructor", 2, 2, "also safe")]);
    expect(JSON.stringify(assemble(table).value)).toBe(
      '{"__proto__":"safe","constructor":"also safe"}',
    );
    expect(Object.getPrototypeOf(assemble(table).value)).toBe(Object.prototype);
    expect(assemble(snapshot([]))).toEqual({ value: {}, documents: 0 });
  });

  test("rejects missing parents, invalid positions, and mixed scalar/container nodes", () => {
    expect(() => assemble(snapshot([row("Root", 1, 1), row("Child", 3, 2)]))).toThrow(
      "Übergeordneter",
    );
    expect(() => assemble(snapshot([{ ...row("Root", 1, 1), POSITION_NO: "no" }]))).toThrow("Position");
    expect(() => assemble(snapshot([{ ...row("Root", 1, 1), LEVEL: "129" }]))).toThrow("Ebene");
    expect(() => assemble(snapshot([row("Root", 1, 1, "value"), row("Child", 2, 2)]))).toThrow(
      "sowohl",
    );
    expect(() => assemble(snapshot([row("", 1, 1)]))).toThrow("Name fehlt");
  });

  test("detects common column names without requiring the example schema", () => {
    expect(detectMapping(["level", "position", "name", "value", "content"])).toEqual({
      level: "level",
      position: "position",
      name: "name",
      value: "value",
      content: "content",
      group: null,
      container: null,
    });
    expect(detectMapping(["x"])).toBeNull();
  });

  test("opens the native viewer from the table command", async () => {
    const { commands, panels } = harness();
    await commands.get("tablejson.show")?.(snapshot() as unknown as Json);
    expect(panels).toHaveLength(1);
    expect(panels[0].id).toBe("tablejson.document");
    expect(JSON.parse(panels[0].options.text)).toEqual({
      OrderResponse: Object.fromEntries(fields),
    });
    expect(panels[0].options.description).toContain("12 Zeilen · 1 Dokument");
    expect(panels[0].options.description).toContain("DOCUMENT_ID = 10271");
  });

  test("saves an explicit mapping per table and cancellation leaves no panel", async () => {
    const configured = harness([
      "LEVEL",
      "POSITION_NO",
      "NODE_NAME",
      "NODE_VALUE",
      "Keine Spalte",
      "DOCUMENT_ID",
      "IS_OBJECT",
    ]);
    await configured.commands.get("tablejson.configure")?.(snapshot() as unknown as Json);
    expect(configured.storage.get("mappings")).toBeDefined();
    await configured.commands.get("tablejson.show")?.(snapshot() as unknown as Json);
    expect(configured.panels).toHaveLength(2);
    const cancelled = harness();
    await cancelled.commands.get("tablejson.configure")?.(snapshot() as unknown as Json);
    expect(cancelled.storage.size).toBe(0);
    expect(cancelled.panels).toHaveLength(0);
  });

  test("empty filters and invalid payloads do not open a viewer", async () => {
    const { commands, panels, notifications } = harness();
    await commands.get("tablejson.show")?.(snapshot([]) as unknown as Json);
    expect(notifications).toEqual(["Keine Zeilen für diesen Filter."]);
    await expect(Promise.resolve(commands.get("tablejson.show")?.({ rows: [] }))).rejects.toThrow(
      "Tabellendaten",
    );
    expect(panels).toHaveLength(0);
  });

  test("is a locally installable community extension with minimal permissions", () => {
    const validated = validateManifest(manifest);
    expect(validated.publisher).toBe("leon-achteresch");
    expect(validated.permissions).toEqual(["database:read", "filesystem:extension-storage"]);
    expect(validated.contributes?.menus?.every((menu) => menu.location === "table/toolbar")).toBe(
      true,
    );
  });

  test("the packaged extension executes without imports or access to app internals", async () => {
    const { commands, panels } = harness([], await packagedEntrypoint());
    await commands.get("tablejson.show")?.(snapshot() as unknown as Json);
    expect(JSON.parse(panels[0].options.text)).toEqual({
      OrderResponse: Object.fromEntries(fields),
    });
  });

  test("assembles the supplied SQL from a real filtered database into the native panel", async () => {
    const directory = await mkdtemp(join(tmpdir(), "l8db-table-json-"));
    let db: Database | undefined;
    try {
      const result = await createTestDatabase(join(directory, "test.sqlite"));
      expect(result.rows).toBe(12);
      db = new Database(result.path);
      const database = db;
      const read = async (filter: string) =>
        readTableSnapshot(
          {
            connectionId: "test-sqlite",
            database: null,
            schema: "main",
            table: "MESSAGE_ITEMS",
            filter,
          },
          {
            count: async () =>
              database
                .query<{ count: number }, []>(
                  `SELECT COUNT(*) AS count FROM MESSAGE_ITEMS WHERE ${filter}`,
                )
                .get()?.count ?? 0,
            fetch: async (limit) => ({
              columns,
              rows: database
                .query<Record<string, string | number | null>, [number]>(
                  `SELECT * FROM MESSAGE_ITEMS WHERE ${filter} ORDER BY POSITION_NO DESC LIMIT ?`,
                )
                .all(limit),
            }),
          },
        );
      const table = await read("DOCUMENT_ID = 8292");
      expect(table.rows.at(-1)?.NODE_NAME).toBe("OrderResponse");
      const { commands, panels, notifications } = harness([], await packagedEntrypoint());
      await commands.get("tablejson.show")?.(table as unknown as Json);
      expect(JSON.parse(panels[0].options.text)).toEqual({
        OrderResponse: {
          Location: "Musterstadt",
          Warehouse: "Musterstadt",
          Client: "demo",
          OrderStatus: "planned",
          OrderNumber: "10000001",
          OrderReference: null,
          OrderNoteNumber: null,
          PurchaseNumber: null,
          DeliveryNoteNumber: "LS000000002",
          DeliveryDate: "2026-10-03",
          ProcessTimestamp: "2026-01-02T12:00:00+01:00",
        },
      });
      expect(panels[0].options.description).toContain("DOCUMENT_ID = 8292");
      expect(panels[0].options.description).toContain("12 Zeilen · 1 Dokument");
      await commands.get("tablejson.show")?.((await read("DOCUMENT_ID = 9999")) as unknown as Json);
      expect(panels).toHaveLength(1);
      expect(notifications).toEqual(["Keine Zeilen für diesen Filter."]);
      await expect(createTestDatabase(result.path)).rejects.toThrow("EEXIST");
      expect(
        database.query<{ count: number }, []>("SELECT COUNT(*) AS count FROM MESSAGE_ITEMS").get()
          ?.count,
      ).toBe(12);
    } finally {
      db?.close();
      await rm(directory, { recursive: true, force: true });
    }
  });
});

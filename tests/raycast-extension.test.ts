import { expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, win32 } from "node:path";
import manifest from "../raycast/package.json";
import { APP_ACTIONS, errorMessage, findBinary } from "../raycast/src/lib/binary";
import { keywords, parseConnections } from "../raycast/src/lib/connections";

const row = {
  id: "11111111-2222-3333-4444-555555555555",
  name: "APP@DEMO",
  kind: "oracle",
  environment: "production",
  address: "APP@db-host.example.test:1521/DEMO.example.test",
  tunnel: "",
  readOnly: true,
  tags: ["erp", "team-a"],
  default: true,
};

test("parses the JSON of l8db conn list", () => {
  expect(parseConnections(JSON.stringify([row]))).toEqual([
    {
      id: row.id,
      name: "APP@DEMO",
      kind: "oracle",
      environment: "production",
      address: row.address,
      readOnly: true,
      tags: ["erp", "team-a"],
      default: true,
    },
  ]);
});

test("normalizes missing and malformed fields", () => {
  const [connection] = parseConnections(
    JSON.stringify([{ id: "a", name: "local", environment: null, tags: ["x", 1, null] }]),
  );
  expect(connection).toEqual({
    id: "a",
    name: "local",
    kind: "",
    environment: null,
    address: "",
    readOnly: false,
    tags: ["x"],
    default: false,
  });
});

test("drops rows without id or name and keeps the order", () => {
  const rows = [{ ...row, id: "" }, null, "text", { ...row, name: 7 }, { ...row, id: "b" }, row];
  expect(parseConnections(JSON.stringify(rows)).map((connection) => connection.id)).toEqual([
    "b",
    row.id,
  ]);
  expect(parseConnections("[]")).toEqual([]);
});

test("rejects output that is no connection list", () => {
  for (const output of ["", "Fehler: keine Verbindung", "{}", "null", '"text"']) {
    expect(() => parseConnections(output)).toThrow("l8db returned no valid connection list.");
  }
});

test("search keywords cover type, environment, tags and address parts", () => {
  const [connection] = parseConnections(JSON.stringify([row]));
  expect(keywords(connection)).toEqual([
    "oracle",
    "production",
    "erp",
    "team-a",
    "APP",
    "db-host",
    "example",
    "test",
    "1521",
    "DEMO",
  ]);
  expect(keywords({ ...connection, kind: "", environment: null, tags: [], address: "" })).toEqual(
    [],
  );
});

const unix = test.skipIf(process.platform === "win32");

unix("a configured binary is used as is and never replaced by a fallback", () => {
  expect(findBinary(" /opt/l8db ", (path) => path === "/opt/l8db")).toBe("/opt/l8db");
  expect(findBinary("/opt/missing", () => false)).toBeNull();
  expect(findBinary("/opt/missing", (path) => path.startsWith("/Applications"))).toBeNull();
  expect(findBinary("/opt/l8db.app", (path) => path === "/opt/l8db.app/Contents/MacOS/l8db")).toBe(
    "/opt/l8db.app/Contents/MacOS/l8db",
  );
  expect(findBinary("/opt/l8db.app/", (path) => path === "/opt/l8db.app")).toBeNull();
  expect(findBinary("~/bin/l8db", (path) => path === join(homedir(), "bin/l8db"))).toBe(
    join(homedir(), "bin/l8db"),
  );
});

unix("without a configured binary the installed app wins over the CLI link", () => {
  const app = "/Applications/l8db.app/Contents/MacOS/l8db";
  const userApp = join(homedir(), "Applications/l8db.app/Contents/MacOS/l8db");
  const link = "/usr/local/bin/l8db";
  expect(findBinary(undefined, () => true)).toBe(app);
  expect(findBinary("  ", (path) => path !== app)).toBe(userApp);
  expect(findBinary("", (path) => path === link)).toBe(link);
  expect(findBinary(undefined, () => false)).toBeNull();
});

test("on Windows the per-user install wins over the machine-wide one", () => {
  const env = { LOCALAPPDATA: "C:\\Users\\me\\AppData\\Local", ProgramFiles: "C:\\Program Files" };
  const user = "C:\\Users\\me\\AppData\\Local\\l8db\\l8db.exe";
  const machine = "C:\\Program Files\\l8db\\l8db.exe";
  const custom = "D:\\tools\\l8db.exe";
  expect(findBinary(undefined, () => true, "win32", env)).toBe(user);
  expect(findBinary("", (path) => path === machine, "win32", env)).toBe(machine);
  expect(findBinary(undefined, () => false, "win32", env)).toBeNull();
  expect(findBinary(custom, (path) => path === custom, "win32", env)).toBe(custom);
  expect(findBinary(custom, (path) => path === user, "win32", env)).toBeNull();
});

test("on Windows the install is found without the variables Raycast withholds", () => {
  const user = win32.join(homedir(), "AppData", "Local", "l8db", "l8db.exe");
  const machine = "C:\\Program Files\\l8db\\l8db.exe";
  expect(findBinary(undefined, () => true, "win32", {})).toBe(user);
  expect(findBinary(undefined, (path) => path === machine, "win32", {})).toBe(machine);
  expect(findBinary(undefined, () => false, "win32", {})).toBeNull();
});

test("error messages prefer what the CLI wrote to stderr", () => {
  expect(
    errorMessage({ stderr: " Verbindung „x“ nicht gefunden.\n", message: "Command failed" }),
  ).toBe("Verbindung „x“ nicht gefunden.");
  expect(errorMessage(new Error("spawn ENOENT"))).toBe("spawn ENOENT");
  expect(errorMessage({ stderr: "", message: "timeout" })).toBe("timeout");
  expect(errorMessage("plain")).toBe("plain");
});

test("launch arguments match what the app accepts", () => {
  const windows = readFileSync("src-tauri/src/windows.rs", "utf8");
  expect(windows).toContain('const MENU_ARG: &str = "--menu=";');
  expect(windows).toContain(`const NEW_WINDOW_ARG: &str = "${APP_ACTIONS.newWindow}";`);
  for (const action of [APP_ACTIONS.newQuery, APP_ACTIONS.manageConnections]) {
    expect(action.startsWith("--menu=dock.")).toBe(true);
    expect(windows).toContain(`"${action.slice("--menu=".length)}"`);
  }
  const cli = readFileSync("src-tauri/src/cli/run.rs", "utf8");
  for (const field of ["id", "name", "kind", "environment", "address", "readOnly", "tags"]) {
    expect(cli).toContain(`"${field}": `);
  }
});

test("every manifest command has an entry point", () => {
  expect(manifest.commands.map((command) => command.name)).toEqual([
    "open-connection",
    "new-query",
    "new-window",
    "manage-connections",
  ]);
  for (const command of manifest.commands) {
    expect(
      ["ts", "tsx"].some((extension) => existsSync(`raycast/src/${command.name}.${extension}`)),
    ).toBe(true);
  }
  expect(existsSync(`raycast/assets/${manifest.icon}`)).toBe(true);
});

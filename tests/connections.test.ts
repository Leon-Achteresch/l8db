import { beforeEach, describe, expect, mock, test } from "bun:test";
import type { DatabaseKind } from "../src/lib/db";
import readOnlyMarkers from "./fixtures/read-only-markers.json";

const calls: string[] = [];
let rejectConnection = false;
let keychainUnavailable = false;
let sequence = 6000;
const keychain = new Map<string, string>();
let pausedSecretAccount: string | null = null;
let resumeSecretLoad: (() => void) | null = null;

function provider(
  id: string,
  kind: string,
  schemes: string[],
  hosts: string[],
  extra: Record<string, unknown> = {},
) {
  return {
    id,
    name: id,
    group: kind,
    kind,
    default_port: 5432,
    file_based: false,
    url_schemes: schemes,
    placeholder: "",
    hint: "",
    hosts,
    driver: { type: "builtin" },
    capabilities: {
      ssl: true,
      ssh: true,
      views: true,
      read_only_mode: kind === "postgres",
      proxy_user: ["postgres", "mssql", "oracle"].includes(kind),
    },
    driver_status: { available: true, detail: "", install: [] },
    ...extra,
  };
}

const PROVIDERS = [
  provider("postgres", "postgres", ["postgresql", "postgres"], ["localhost", "127.0.0.1"]),
  provider("supabase", "postgres", ["postgresql", "postgres"], [".supabase.co", ".supabase.com"]),
  provider("neon", "postgres", ["postgresql", "postgres"], [".neon.tech"]),
  provider("cloud-postgres", "postgres", ["postgresql", "postgres"], [".rds.amazonaws.com"]),
  provider("cockroachdb", "postgres", ["postgresql", "postgres"], [".cockroachlabs.cloud"], {
    default_port: 26257,
  }),
  provider("yugabyte", "postgres", ["postgresql", "postgres"], [], { default_port: 5433 }),
  provider("mysql", "mysql", ["mysql", "mariadb"], ["localhost"], { default_port: 3306 }),
  provider("mongodb", "mongodb", ["mongodb", "mongodb+srv"], ["localhost"], {
    default_port: 27017,
  }),
  provider("atlas", "mongodb", ["mongodb", "mongodb+srv"], [".mongodb.net"], {
    default_port: null,
  }),
  provider("sqlite", "sqlite", ["sqlite", "file"], [], { default_port: null, file_based: true }),
  provider("duckdb", "duckdb", ["duckdb"], [], { default_port: null, file_based: true }),
  provider("redis", "redis", ["redis", "rediss"], ["localhost"], { default_port: 6379 }),
  provider("oracle", "oracle", ["oracle"], ["localhost"], { default_port: 1521 }),
  provider("dynamodb", "dynamodb", ["dynamodb"], [], { default_port: null }),
  provider("athena", "athena", ["athena"], [], { default_port: null }),
];

mock.module("@tauri-apps/api/core", () => ({
  invoke: async (command: string, args: Record<string, unknown>) => {
    calls.push(command);
    if (command === "list_providers") return PROVIDERS;
    if (command === "test_connection_string" && rejectConnection)
      throw new Error("password authentication failed");
    if (command === "open_ssh_tunnel") return { local_port: ++sequence };
    if (command === "list_ssh_tunnels") return [];
    if (command === "release_connection_pools") released.push(String(args.connectionString));
    if (command.endsWith("secret")) {
      if (keychainUnavailable) throw new Error("Keychain unavailable");
      if (command === "store_secret") keychain.set(String(args.account), String(args.secret));
      if (command === "load_secret") {
        if (args.account === pausedSecretAccount)
          await new Promise<void>((resolve) => {
            resumeSecretLoad = resolve;
          });
        return keychain.get(String(args.account)) ?? null;
      }
      if (command === "delete_secret") keychain.delete(String(args.account));
    }
  },
}));

const storage = new Map<string, string>();
Object.defineProperty(globalThis, "window", {
  value: {
    localStorage: {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
      removeItem: (key: string) => storage.delete(key),
    },
  },
  configurable: true,
});
Object.defineProperty(globalThis, "localStorage", {
  value: window.localStorage,
  configurable: true,
});

const { loadProviders } = await import("../src/lib/providers");
await loadProviders();
const { initConnectionSecrets, useConnectionsStore, visibleSchemas } = await import(
  "../src/lib/connections"
);
const { restorableActiveId } = await import("../src/lib/connections/store");
const { useSettingsStore } = await import("../src/lib/settings");
const { useTransactionStore } = await import("../src/lib/transactions");
const {
  parseConnectionUrl,
  detectProvider,
  connectionError,
  queryErrorMessage,
  connectionSummary,
  kindFromUrl,
  isOracleKeyValue,
  isTrustedConnection,
  updateOracleConnectionEndpoint,
  sslModeFromUrl,
  connectionUrlString,
} = await import("../src/lib/connection-url");
const {
  withSslModeParam,
  extractUrlPassword,
  injectUrlPassword,
  scrubUrlPassword,
  storeSecret,
  loadSecret,
  deleteSecret,
} = await import("../src/lib/secrets");
const {
  effectiveConnectionString,
  activateConnection,
  restoreSshTunnel,
  releaseTemporaryConnections,
  tunneledConnectionString,
  readOnlyConnectionString,
} = await import("../src/lib/ssh");
const { truncateTable, executeQuery } = await import("../src/lib/db");

const released: string[] = [];
const direct = {
  id: "direct",
  name: "Local",
  kind: "postgres" as const,
  connectionString: "postgresql://user:p%40ss@localhost:5432/app?sslmode=disable",
  sslMode: "disable" as const,
};
const tunneled = {
  ...direct,
  id: "ssh",
  ssh: {
    host: "bastion.example.com",
    port: 22,
    user: "root",
    auth: "key" as const,
    keyFile: "/tmp/test-key",
    remoteHost: "db.internal",
    remotePort: 5434,
  },
};

beforeEach(() => {
  calls.length = 0;
  rejectConnection = false;
  keychainUnavailable = false;
  pausedSecretAccount = null;
  resumeSecretLoad = null;
  useConnectionsStore.setState({
    connections: [direct, tunneled],
    activeId: null,
    hostGroupRules: [],
  });
  useTransactionStore.setState({ transactions: [] });
  released.length = 0;
});

describe("PostgreSQL URLs", () => {
  test("replaces SSL while preserving encoded options and credentials", () => {
    const url = withSslModeParam(
      "postgres://user:p+ass@host/app?sslmode=disable&options=-c%20search_path%3Dpublic&application_name=a+b",
      "verify-full",
    );
    expect(url).toContain("sslmode=verify-full");
    expect(url).not.toContain("sslmode=disable");
    expect(url).toContain("options=-c%20search_path%3Dpublic");
    expect(url).toContain("application_name=a+b");
    expect(extractUrlPassword(url)).toBe("p+ass");
  });
  test("rejects malformed URLs, unsafe endpoint overrides and invalid SSL", () => {
    for (const url of [
      "https://host/app",
      "postgres://user@host",
      "postgres://user@host/app?hostaddr=10.0.0.1",
      "postgres://user@host/app?sslmode=wrong",
      "postgres://user:p%ZZ@host/app",
    ])
      expect(() => parseConnectionUrl(url)).toThrow();
  });
  test("identifies actual provider domains", () => {
    expect(detectProvider("postgres://user@db.example.supabase.co/postgres")).toBe("supabase");
    expect(detectProvider("postgres://user@ep-example.neon.tech/neondb")).toBe("neon");
    expect(detectProvider("postgres://user@fake-supabase.co/app")).toBe("cloud-postgres");
    expect(detectProvider("postgres://dwh.firma.intern:5432/app")).toBe("postgres");
    expect(detectProvider("postgres://10.0.0.5/app")).toBe("postgres");
    expect(detectProvider("postgres://dbserver/app")).toBe("postgres");
    expect(detectProvider("postgres://user@localhost/app")).toBe("postgres");
    expect(detectProvider("postgresql://root@127.0.0.1:26257/defaultdb")).toBe("cockroachdb");
    expect(detectProvider("postgresql://root@127.0.0.1:5433/app")).toBe("postgres");
  });
  test("preserves the hostname for TLS and all URL options through SSH", () => {
    const result = tunneledConnectionString(
      "postgres://user@db.internal:5434/app?sslmode=verify-full&options=-c%20search_path%3Dpublic",
      6500,
    );
    expect(result).toContain("@db.internal:6500/");
    expect(result).toContain("hostaddr=127.0.0.1");
    expect(result).toContain("options=-c%20search_path%3Dpublic");
    expect(() => effectiveConnectionString(tunneled)).toThrow("SSH-Tunnel");
  });
});

describe("AWS providers", () => {
  test("parses region hosts, catalogs and keychain secrets", () => {
    const dynamo =
      "dynamodb://AKID:se%2Fcret%3Atoken@eu-central-1?endpoint=http%3A%2F%2Flocalhost%3A8000";
    expect(kindFromUrl(dynamo)).toBe("dynamodb");
    expect(parseConnectionUrl(dynamo).hostname).toBe("eu-central-1");
    expect(extractUrlPassword(dynamo)).toBe("se/cret:token");
    expect(scrubUrlPassword(dynamo)).toBe(
      "dynamodb://AKID@eu-central-1?endpoint=http%3A%2F%2Flocalhost%3A8000",
    );
    expect(extractUrlPassword(injectUrlPassword(scrubUrlPassword(dynamo), "se/cret:token"))).toBe(
      "se/cret:token",
    );
    const athena = "athena://auto/AwsDataCatalog?profile=dev&workgroup=primary";
    expect(kindFromUrl(athena)).toBe("athena");
    expect(connectionSummary(athena)).toEqual({
      host: "auto",
      port: "",
      database: "AwsDataCatalog",
      user: "",
    });
    expect(() => parseConnectionUrl("athena:///AwsDataCatalog")).toThrow();
  });

  test("keeps AWS auth mode and secrets in URL parameters", async () => {
    const { awsAuthMode, joinAwsSecret, splitAwsSecret, withAwsParam, awsParam } = await import(
      "../src/lib/aws"
    );
    expect(awsAuthMode("AKID", "")).toBe("keys");
    expect(awsAuthMode("", "?profile=")).toBe("profile");
    expect(awsAuthMode("", "?endpoint=x")).toBe("env");
    expect(splitAwsSecret("a/b:tok")).toEqual({ secret: "a/b", token: "tok" });
    expect(joinAwsSecret("a/b", " ")).toBe("a/b");
    const search = withAwsParam("?workgroup=wg", "output", "s3://bucket/out/");
    expect(awsParam(search, "output")).toBe("s3://bucket/out/");
    expect(withAwsParam(search, "output", "")).toBe("?workgroup=wg");
    expect(withAwsParam("", "profile", "", true)).toBe("?profile=");
  });
});

describe("Temporary connections", () => {
  const input = {
    name: "app.db",
    kind: "sqlite" as const,
    connectionString: "/tmp/app.db",
    sslMode: "disable" as const,
    ssh: null,
  };
  const persisted = () =>
    JSON.parse(storage.get("l8db.connections") ?? "null") as {
      state: { connections: { id: string }[]; activeId: string | null };
    };

  test("keeps opened files in memory only and reuses them", () => {
    const store = useConnectionsStore.getState();
    const first = store.addTemporaryConnection(input);
    expect(first.temporary).toBe(true);
    expect(store.addTemporaryConnection(input).id).toBe(first.id);
    useConnectionsStore.getState().setActiveId(first.id);
    expect(useConnectionsStore.getState().connections).toHaveLength(3);
    expect(persisted().state.connections.map((c) => c.id)).toEqual(["direct", "ssh"]);
    expect(persisted().state.activeId).toBeNull();
  });

  test("persists after Verbindung speichern and keeps the flag while editing", () => {
    const temp = useConnectionsStore.getState().addTemporaryConnection(input);
    useConnectionsStore.getState().updateConnection(temp.id, { ...input, name: "Umbenannt" });
    expect(useConnectionsStore.getState().connections.at(-1)?.temporary).toBe(true);
    useConnectionsStore.getState().saveTemporaryConnection(temp.id);
    useConnectionsStore.getState().setActiveId(temp.id);
    expect(persisted().state.connections.map((c) => c.id)).toContain(temp.id);
    expect(persisted().state.activeId).toBe(temp.id);
  });
});

describe("Other providers", () => {
  test("uses the native file-open families for pasted data paths and shows their filenames", () => {
    for (const path of [
      "/tmp/bericht.tsv",
      "~/Export.JSON",
      "../out/log.jsonl",
      String.raw`C:\Exporte\Daten.NDJSON`,
      "./export.CSV",
      "./sales.parquet",
      "/tmp/db.DDB",
      "/tmp/report.duckdb",
    ]) {
      expect(kindFromUrl(path)).toBe("duckdb");
      expect(detectProvider(path)).toBe("duckdb");
      expect(parseConnectionUrl(path).protocol).toBe("duckdb:");
    }
    const windowsPath = String.raw`C:\Exporte\Daten.NDJSON`;
    expect(connectionSummary(windowsPath)).toEqual({
      host: "Daten.NDJSON",
      port: "",
      database: windowsPath,
      user: "",
    });
    for (const path of ["/tmp/app.db3", "/tmp/archiv.json/datei.db", "/tmp/app", ":memory:"]) {
      expect(kindFromUrl(path)).toBe("sqlite");
    }
    expect(parseConnectionUrl("sqlite:///tmp/datei.json").protocol).toBe("sqlite:");
  });

  test("recognizes 4096 local database and data paths without constructing network URLs", () => {
    const extensions = ["tsv", "db", "json", "ddb", "ndjson", "sqlite", "jsonl", "csv"];
    const paths = Array.from(
      { length: 4096 },
      (_, i) =>
        `/imports/Abteilung ${i % 90}/${"historisch/".repeat(i % 20)}export-${i}.${extensions[i % extensions.length]}`,
    );
    const NativeURL = globalThis.URL;
    let urls = 0;
    const samples: number[] = [];
    let duckdb = 0;
    try {
      globalThis.URL = class extends NativeURL {
        constructor(input: string | URL, base?: string | URL) {
          urls++;
          super(input, base);
        }
      };
      for (let run = 0; run < 22; run++) {
        duckdb = 0;
        const started = performance.now();
        for (const path of paths) if (detectProvider(path) === "duckdb") duckdb++;
        if (run) samples.push(performance.now() - started);
      }
    } finally {
      globalThis.URL = NativeURL;
    }
    samples.sort((a, b) => a - b);
    console.log(
      `Dateipfade: Median ${samples[10].toFixed(3)} ms, p95 ${samples[19].toFixed(3)} ms, ${urls} URL-Konstruktionen`,
    );
    expect(duckdb).toBe(3072);
    expect(urls).toBe(0);
    expect(calls).toEqual([]);
    expect(samples[10]).toBeLessThan(12);
    expect(samples[19]).toBeLessThan(32);
  });

  test("detects the driver family from the URL scheme or a file path", () => {
    expect(kindFromUrl("mysql://root@localhost/db")).toBe("mysql");
    const atlas = "mongodb+srv://cs-admin:XXX@cXXX.mongodb.net/";
    expect(kindFromUrl(atlas)).toBe("mongodb");
    expect(detectProvider(atlas)).toBe("atlas");
    expect(kindFromUrl("redis://localhost:6379/0")).toBe("redis");
    expect(kindFromUrl("/tmp/app.db")).toBe("sqlite");
    expect(kindFromUrl("C:\\data\\app.sqlite")).toBe("sqlite");
    expect(kindFromUrl("/tmp/sales.parquet")).toBe("duckdb");
    expect(kindFromUrl("/tmp/export.CSV")).toBe("duckdb");
    expect(kindFromUrl("nope://x")).toBeUndefined();
  });
  test("validates per family and normalizes file paths", () => {
    const atlas = "mongodb+srv://cs-admin:XXX@cXXX.mongodb.net/";
    expect(parseConnectionUrl(atlas).toString()).toBe(atlas);
    expect(parseConnectionUrl("redis://localhost:6379/0").hostname).toBe("localhost");
    expect(() => parseConnectionUrl("mysql://localhost/db")).toThrow("Benutzer");
    expect(() => parseConnectionUrl("mysql://root@localhost/db", "postgres")).toThrow(
      "postgresql://",
    );
    expect(parseConnectionUrl("/tmp/app.db").toString()).toBe("sqlite:/tmp/app.db");
    expect(parseConnectionUrl("sqlite:///tmp/app.db").toString()).toBe("sqlite:/tmp/app.db");
    expect(parseConnectionUrl(":memory:", "sqlite").toString()).toBe("sqlite::memory:");
    expect(() => parseConnectionUrl("relative.db", "sqlite")).toThrow("absoluten");
  });
  test("summarizes endpoints and file databases", () => {
    expect(connectionSummary("mysql://root@db.example.com/shop")).toEqual({
      host: "db.example.com",
      port: "3306",
      database: "shop",
      user: "root",
    });
    expect(connectionSummary("/tmp/app.db", "sqlite")).toEqual({
      host: "app.db",
      port: "",
      database: "/tmp/app.db",
      user: "",
    });
  });
  test("accepts multi-host URLs with ports and keeps every host", () => {
    const mongo = "mongodb://u:p@h1:27017,h2:27018/db?replicaSet=rs";
    expect(parseConnectionUrl(mongo).hostname).toBe("h1");
    expect(connectionUrlString(mongo)).toBe(mongo);
    expect(connectionSummary(mongo).host).toBe("h1");
    const pg = "postgresql://u@h1:5432,h2:5433/app";
    expect(connectionUrlString(pg, "postgres")).toBe(pg);
    expect(withSslModeParam(pg, "require")).toBe(`${pg}?sslmode=require`);
    expect(() => parseConnectionUrl("mongodb://u@h1:27017,h2:99999/db")).toThrow("Port");
    expect(() => parseConnectionUrl("mongodb://u@h1:27017,/db")).toThrow("leeren");
  });
  test("keeps own PostgreSQL options when forcing read-only", () => {
    const result = readOnlyConnectionString(
      "postgresql://u@h/db?options=-c%20search_path%3Dfoo&application_name=x",
    );
    expect(decodeURIComponent(new URL(result).searchParams.get("options") ?? "")).toBe(
      "-c search_path=foo -c default_transaction_read_only=on",
    );
    expect(result).toContain("application_name=x");
    expect(readOnlyConnectionString(result)).toBe(result);
    expect(readOnlyConnectionString("postgresql://u@h/db")).toBe(
      "postgresql://u@h/db?options=-c%20default_transaction_read_only%3Don",
    );
  });
  test("forces read-only sessions for MySQL and SQLite and leaves other families alone", () => {
    expect(readOnlyConnectionString("mysql://u@h:3306/db", "mysql")).toBe(
      "mysql://u@h:3306/db?read_only=true",
    );
    const mysql = readOnlyConnectionString("mysql://u@h/db?ssl-mode=REQUIRED", "mysql");
    expect(mysql).toBe("mysql://u@h/db?ssl-mode=REQUIRED&read_only=true");
    expect(readOnlyConnectionString(mysql, "mysql")).toBe(mysql);
    expect(readOnlyConnectionString("/data/a?b.db", "sqlite")).toBe("/data/a?b.db?mode=ro");
    expect(readOnlyConnectionString("sqlite:///data/a.db?cache=shared", "sqlite")).toBe(
      "sqlite:///data/a.db?cache=shared&mode=ro",
    );
    expect(readOnlyConnectionString("sqlserver://u@h/db", "mssql")).toBe("sqlserver://u@h/db");
  });
  test("every read-only family gets the marker the Rust guards detect", () => {
    for (const [kind, pairs] of Object.entries(readOnlyMarkers))
      for (const [input, output] of pairs) {
        expect(readOnlyConnectionString(input, kind as DatabaseKind)).toBe(output);
        expect(readOnlyConnectionString(output, kind as DatabaseKind)).toBe(output);
      }
  });
  test("connects tunneled MongoDB directly to the forwarded member", () => {
    expect(tunneledConnectionString("mongodb://u@db:27017", 6502, "mongodb")).toBe(
      "mongodb://u@127.0.0.1:6502/?directConnection=true",
    );
    expect(tunneledConnectionString("mongodb://db/app?replicaSet=rs", 6502, "mongodb")).toBe(
      "mongodb://127.0.0.1:6502/app?replicaSet=rs&directConnection=true",
    );
    expect(
      tunneledConnectionString("mongodb://db/app?directConnection=false", 6502, "mongodb"),
    ).toBe("mongodb://127.0.0.1:6502/app?directConnection=false");
  });
  test("rewrites host and port for tunneled non-PostgreSQL URLs", () => {
    expect(
      tunneledConnectionString("mysql://u:p@db.internal:3306/app?ssl-mode=required", 6500, "mysql"),
    ).toBe("mysql://u:p@127.0.0.1:6500/app?ssl-mode=required");
    expect(tunneledConnectionString("redis://db.internal/0", 6501, "redis")).toBe(
      "redis://127.0.0.1:6501/0",
    );
  });
  test("keeps own SSH, proxy and validation messages instead of guessing", () => {
    for (const message of [
      "Der SSL-Modus in der URL wird nicht unterstützt.",
      "SSH-Server bastion:22: TCP-Verbindung fehlgeschlagen: Connection refused",
      "Weiterleitung zur Datenbank abgelehnt: Connection refused",
      "Proxy: SOCKS5 connect timed out",
    ])
      expect(connectionError(new Error(message))).toBe(message);
    expect(connectionError("SSL error: certificate verify failed")).toContain("TLS-Verbindung");
  });
  test("redacts credentials of any scheme and maps foreign auth errors", () => {
    expect(connectionError("Failed mysql://user:secret@host/app")).not.toContain("secret");
    expect(connectionError("Access denied for user 'root'@'localhost'")).toContain("Anmeldung");
    expect(connectionError("ORA-01017: invalid username/password")).toContain("Anmeldung");
    expect(
      connectionError(
        "Oracle-Verbindung fehlgeschlagen: OCI Error: ORA-01005: Login denied due to invalid password. Help: https://docs.oracle.com/error-help/db/ora-01005/",
      ),
    ).toContain("Anmeldung");
    expect(
      connectionError({
        message:
          "Oracle-Verbindung fehlgeschlagen: OCI Error: ORA-01005: Login denied due to invalid password.",
      }),
    ).toContain("Anmeldung");
    expect(
      queryErrorMessage(
        "Oracle-Verbindung fehlgeschlagen: OCI Error: ORA-01005: Login denied due to invalid password.",
      ),
    ).toBeNull();
  });
  test("keeps MongoDB server-selection details actionable", () => {
    const message = connectionError(
      "MongoDB: Server selection timeout: No available servers for mongodb+srv://user:secret@cluster.mongodb.net/",
    );
    expect(message).toContain("Atlas-IP-Allowlist");
    expect(message).toContain("No available servers");
    expect(message).not.toContain("secret");
  });
});

describe("Connection lifecycle", () => {
  test("restores development connections but never restores production automatically", () => {
    const prod = { ...direct, id: "prod", environment: "production" as const };
    const rules = [
      {
        id: "prod-host",
        name: "Production",
        pattern: "localhost",
        environment: "production" as const,
      },
    ];
    expect(
      restorableActiveId({ connections: [direct], activeId: direct.id, hostGroupRules: [] }),
    ).toBe(direct.id);
    expect(
      restorableActiveId({ connections: [prod], activeId: prod.id, hostGroupRules: [] }),
    ).toBeNull();
    expect(
      restorableActiveId({ connections: [direct], activeId: direct.id, hostGroupRules: rules }),
    ).toBeNull();
    expect(
      restorableActiveId({
        connections: [{ ...direct, environment: "test" }],
        activeId: direct.id,
        hostGroupRules: rules,
      }),
    ).toBe(direct.id);
    expect(
      restorableActiveId({ connections: [direct], activeId: "missing", hostGroupRules: [] }),
    ).toBeNull();
  });

  test("old saved production selection starts disconnected", async () => {
    const prod = { ...direct, environment: "production" as const };
    storage.set(
      "l8db.connections",
      JSON.stringify({
        state: { connections: [prod], activeId: prod.id, hostGroupRules: [] },
        version: 0,
      }),
    );
    await useConnectionsStore.persist.rehydrate();
    expect(useConnectionsStore.getState().connections[0].id).toBe(prod.id);
    expect(useConnectionsStore.getState().activeId).toBeNull();
    useConnectionsStore.getState().setActiveId(prod.id);
    const persisted = JSON.parse(storage.get("l8db.connections") ?? "null");
    expect(persisted.state.activeId).toBeNull();
  });

  test("old settings enable production protection while new choices remain explicit", async () => {
    const options = useSettingsStore.persist.getOptions();
    useSettingsStore.persist.setOptions({
      storage: {
        getItem: (key) => JSON.parse(storage.get(key) ?? "null"),
        setItem: (key, value) => storage.set(key, JSON.stringify(value)),
        removeItem: (key) => storage.delete(key),
      },
    });
    try {
      storage.set(
        "l8db.settings",
        JSON.stringify({ state: { productionReadOnly: false, rowLimit: 500 }, version: 0 }),
      );
      await useSettingsStore.persist.rehydrate();
      expect(useSettingsStore.getState().productionReadOnly).toBe(true);
      expect(useSettingsStore.getState().rowLimit).toBe(500);
      storage.set(
        "l8db.settings",
        JSON.stringify({ state: { productionReadOnly: false }, version: 1 }),
      );
      await useSettingsStore.persist.rehydrate();
      expect(useSettingsStore.getState().productionReadOnly).toBe(false);
    } finally {
      useSettingsStore.persist.setOptions(options);
    }
  });

  test("saving never activates an untested connection or persists a password", () => {
    useConnectionsStore.getState().addConnection({ ...direct, name: "New" });
    expect(useConnectionsStore.getState().activeId).toBeNull();
    const persisted = storage.get("l8db.connections")!;
    expect(persisted).not.toContain("p%40ss");
    expect(scrubUrlPassword(direct.connectionString)).toContain("user@localhost");
  });
  test("activation tests credentials before setting the active connection", async () => {
    expect((await activateConnection("direct")).ok).toBe(true);
    expect(calls).toContain("test_connection_string");
    expect(useConnectionsStore.getState().activeId).toBe("direct");
  });
  test("failed authentication preserves the previous selection", async () => {
    useConnectionsStore.setState({ activeId: "direct" });
    rejectConnection = true;
    expect((await activateConnection("ssh")).ok).toBe(false);
    expect(useConnectionsStore.getState().activeId).toBe("direct");
    expect(calls).toContain("close_ssh_tunnel");
    expect(
      useConnectionsStore.getState().connections.find((entry) => entry.id === "ssh")?.tunnelPort,
    ).toBeNull();
  });
  test("a new SSH connection opens its tunnel before testing PostgreSQL", async () => {
    expect((await activateConnection("ssh")).ok).toBe(true);
    expect(calls.indexOf("open_ssh_tunnel")).toBeLessThan(calls.indexOf("test_connection_string"));
    expect(
      useConnectionsStore.getState().connections.find((entry) => entry.id === "ssh")?.tunnelPort,
    ).toBeGreaterThan(0);
    expect(storage.get("l8db.connections")).toContain('"tunnelPort":null');
  });
  test("a window claims a tunneled connection before opening its tunnel", async () => {
    useConnectionsStore.setState({ activeId: "direct" });
    expect((await activateConnection("ssh")).ok).toBe(true);
    expect(calls.indexOf("claim_window_connection")).toBeGreaterThanOrEqual(0);
    expect(calls.indexOf("claim_window_connection")).toBeLessThan(calls.indexOf("open_ssh_tunnel"));
    expect(calls).not.toContain("set_window_connection");
    calls.length = 0;
    useConnectionsStore.setState({ activeId: "direct" });
    rejectConnection = true;
    expect((await activateConnection("ssh")).ok).toBe(false);
    expect(calls.filter((command) => command === "set_window_connection")).toHaveLength(1);
    expect(calls.indexOf("set_window_connection")).toBeGreaterThan(
      calls.indexOf("test_connection_string"),
    );
  });
  test("changed or removed connections release their pooled sessions", async () => {
    const store = useConnectionsStore.getState();
    const saved = store.connections.find((entry) => entry.id === "direct")!;
    const before = effectiveConnectionString(saved);
    store.updateConnection("direct", { ...saved, name: "Renamed" });
    expect(released).toEqual([]);
    const renamed = useConnectionsStore.getState().connections.find((e) => e.id === "direct")!;
    effectiveConnectionString({ ...renamed, connectionString: "postgresql://draft@localhost/x" });
    expect(released).toEqual([]);
    store.updateConnection("direct", {
      ...renamed,
      connectionString: "postgresql://user:changed@localhost:5432/app",
    });
    expect(released).toEqual([before]);
    const changed = useConnectionsStore.getState().connections.find((e) => e.id === "direct")!;
    const after = effectiveConnectionString(changed);
    store.removeConnection("direct");
    expect(released).toEqual([before, after]);
    const unused = useConnectionsStore.getState().connections.find((e) => e.id === "ssh")!;
    store.removeConnection(unused.id);
    expect(released).toEqual([before, after]);
  });
  test("a duplicate this window never resolved still keeps the shared pool", () => {
    const copy = { ...direct, id: "copy" };
    useConnectionsStore.setState({ connections: [direct, copy] });
    const shared = effectiveConnectionString(direct);
    useConnectionsStore.getState().removeConnection("direct");
    expect(released).toEqual([]);
    useConnectionsStore.getState().removeConnection("copy");
    expect(released).toEqual([]);
    effectiveConnectionString(copy);
    expect(released).toEqual([]);
    expect(shared).toContain("localhost");
  });
  test("duplicates keep a shared pool and closing a window releases temporary ones", async () => {
    const copy = { ...direct, id: "copy" };
    const temp = {
      ...direct,
      id: "temp",
      connectionString: "duckdb:///tmp/a.duckdb",
      temporary: true,
    };
    useConnectionsStore.setState({ connections: [direct, copy, temp] });
    const shared = effectiveConnectionString(direct);
    effectiveConnectionString(copy);
    const file = effectiveConnectionString(temp);
    useConnectionsStore.getState().removeConnection("direct");
    expect(released).toEqual([]);
    await releaseTemporaryConnections();
    expect(released).toEqual([file]);
    useConnectionsStore.getState().removeConnection("copy");
    expect(released).toEqual([file, shared]);
  });
  test("a tunneled connection leaves its sessions to the tunnel close", async () => {
    expect((await activateConnection("ssh")).ok).toBe(true);
    const find = () => useConnectionsStore.getState().connections.find((e) => e.id === "ssh")!;
    const open = find();
    const before = effectiveConnectionString(open);
    released.length = 0;
    useConnectionsStore.getState().updateConnection("ssh", {
      ...open,
      connectionString: "postgresql://user:changed@localhost:5432/app?sslmode=disable",
    });
    expect(released).toEqual([before]);
    effectiveConnectionString(find());
    released.length = 0;
    useConnectionsStore.setState((state) => ({
      connections: state.connections.map((entry) =>
        entry.id === "ssh" ? { ...entry, tunnelPort: null } : entry,
      ),
    }));
    expect(released).toEqual([]);
  });
  test("pool release stays bounded with many saved connections", () => {
    const many = Array.from({ length: 2000 }, (_, index) => ({
      ...direct,
      id: `c${index}`,
      connectionString: `postgresql://user:pw@db${index}.example.com:5432/app?sslmode=disable`,
    }));
    useConnectionsStore.setState({ connections: many, activeId: null });
    for (const entry of many) effectiveConnectionString(entry);
    released.length = 0;
    calls.length = 0;
    const idle: number[] = [];
    const edits: number[] = [];
    for (let run = 0; run < 21; run++) {
      let started = performance.now();
      useConnectionsStore.setState({ recentIds: [`c${run}`] });
      useConnectionsStore.getState().toggleFavorite(`c${run}`);
      idle.push(performance.now() - started);
      const target = useConnectionsStore.getState().connections[run];
      effectiveConnectionString(target);
      started = performance.now();
      useConnectionsStore.getState().updateConnection(target.id, {
        ...target,
        connectionString: `postgresql://user:next@db${run}.example.com:5432/app?sslmode=disable`,
      });
      edits.push(performance.now() - started);
    }
    idle.sort((a, b) => a - b);
    edits.sort((a, b) => a - b);
    console.log(
      `Pool-Freigabe: 2000 Verbindungen, Änderung ohne Endpunktwechsel Median ${idle[10].toFixed(3)} ms, p95 ${idle[19].toFixed(3)} ms, 0 Aufrufe; Endpunktwechsel Median ${edits[10].toFixed(3)} ms, p95 ${edits[19].toFixed(3)} ms, 1 Aufruf je Änderung`,
    );
    expect(released).toHaveLength(21);
    expect(calls.filter((command) => command === "release_connection_pools")).toHaveLength(21);
    expect(idle[19]).toBeLessThan(25);
    expect(edits[19]).toBeLessThan(25);
  });
  test("restores an SSH tunnel while the database password is still loading", async () => {
    const connection = {
      ...tunneled,
      id: "startup-pw",
      connectionString: "postgresql://user@localhost:5432/app?sslmode=disable",
    };
    keychain.set(connection.id, "saved-password");
    pausedSecretAccount = connection.id;
    useConnectionsStore.setState({ connections: [connection], activeId: connection.id });
    const secretsReady = initConnectionSecrets();
    try {
      await restoreSshTunnel();
      expect(resumeSecretLoad).toBeTruthy();
      expect(useConnectionsStore.getState().connections[0].tunnelPort).toBeGreaterThan(0);
      resumeSecretLoad?.();
      await secretsReady;
      const restored = useConnectionsStore.getState().connections[0];
      expect(restored.tunnelPort).toBeGreaterThan(0);
      expect(extractUrlPassword(restored.connectionString)).toBe("saved-password");
      expect(effectiveConnectionString(restored)).toContain("127.0.0.1");
    } finally {
      resumeSecretLoad?.();
      pausedSecretAccount = null;
    }
  });
  test("open transactions prevent a disconnect", async () => {
    useConnectionsStore.setState({ activeId: "direct" });
    useTransactionStore.setState({
      transactions: [
        {
          txId: "tx_1",
          connectionId: "direct",
          connectionName: "Local",
          changes: [],
          startedAt: 0,
        },
      ],
    });
    expect((await activateConnection(null)).ok).toBe(false);
    expect(useConnectionsStore.getState().activeId).toBe("direct");
  });
  test("serializes competing activation requests", async () => {
    await Promise.all([activateConnection("ssh"), activateConnection("direct")]);
    expect(useConnectionsStore.getState().activeId).toBe("direct");
    expect(calls).toContain("close_ssh_tunnel");
  });
  test("keeps secrets in memory when the keychain is unavailable", async () => {
    keychainUnavailable = true;
    await expect(storeSecret("session-test", "secret")).rejects.toThrow();
    expect(await loadSecret("session-test")).toBe("secret");
    keychainUnavailable = false;
    await deleteSecret("session-test");
    expect(await loadSecret("session-test")).toBeNull();
  });
  test("error messages redact credentials", () => {
    expect(connectionError("Failed postgres://user:secret@host/app")).not.toContain("secret");
  });
});

describe("Oracle Key-Value", () => {
  const kv = "User Id=DEV_USER;Password=XXX;Data Source=db01.example.com:1521/smtest.example.com";
  test("detects ODP.NET strings as Oracle", () => {
    expect(isOracleKeyValue(kv)).toBe(true);
    expect(kindFromUrl(kv)).toBe("oracle");
    expect(detectProvider(kv, "oracle")).toBe("oracle");
  });
  test("normalizes to an oracle:// URL", () => {
    const url = parseConnectionUrl(kv);
    expect(url.protocol).toBe("oracle:");
    expect(url.hostname).toBe("db01.example.com");
    expect(url.port).toBe("1521");
    expect(url.pathname).toBe("/smtest.example.com");
    expect(decodeURIComponent(url.username)).toBe("DEV_USER");
    expect(extractUrlPassword(url.toString())).toBe("XXX");
  });
  test("accepts lowercase keys and defaults the port", () => {
    const raw = "user id=scott;pwd=tiger;data source=db.example.com/ORCLPDB";
    const url = parseConnectionUrl(raw);
    expect(url.hostname).toBe("db.example.com");
    expect(url.port).toBe("");
    expect(connectionSummary(raw)).toEqual({
      host: "db.example.com",
      port: "1521",
      database: "ORCLPDB",
      user: "scott",
    });
  });
  test("keeps quoted passwords with semicolons intact", () => {
    const url = parseConnectionUrl('User Id=scott;Password="a;b";Data Source=db:1521/svc');
    expect(url.password).toBe("a%3Bb");
    expect(extractUrlPassword(url.toString())).toBe("a;b");
  });
  test("extracts endpoints from TNS descriptors", () => {
    const descriptor =
      "(DESCRIPTION=(ADDRESS=(PROTOCOL=TCP)(HOST=db.example.com)(PORT=1521))(CONNECT_DATA=(SERVICE_NAME=ORCLPDB)))";
    const url = parseConnectionUrl(`User Id=scott;Password=tiger;Data Source=${descriptor}`);
    expect(url.hostname).toBe("db.example.com");
    expect(url.pathname).toBe("/ORCLPDB");
  });
  test("keeps TNS aliases via connect_string with explicit kind", () => {
    const url = parseConnectionUrl("User Id=scott;Password=tiger;Data Source=ORCL", "oracle");
    expect(url.searchParams.get("connect_string")).toBe("ORCL");
  });
  test("updates the host and service name without changing credentials or parameters", () => {
    const updated = updateOracleConnectionEndpoint(
      "oracle://SCOTT:p%40ss@old.example.com:1521/OLD?sslmode=require",
      "new.example.com",
      "NEWPDB",
    );
    expect(updated).toBe("oracle://SCOTT:p%40ss@new.example.com:1521/NEWPDB?sslmode=require");
    expect(extractUrlPassword(updated)).toBe("p@ss");
    expect(connectionSummary(updated, "oracle")).toEqual({
      host: "new.example.com",
      port: "1521",
      database: "NEWPDB",
      user: "SCOTT",
    });
  });
  test("converts an Oracle alias to an explicit bulk-edit endpoint", () => {
    const updated = updateOracleConnectionEndpoint(
      "oracle://SCOTT@ORCL/?connect_string=ORCL",
      "db.example.com",
      "ORCLPDB",
    );
    expect(updated).toBe("oracle://SCOTT@db.example.com/ORCLPDB");
  });
  test("supports IPv6 hosts in bulk-edit endpoints", () => {
    const updated = updateOracleConnectionEndpoint(
      "oracle://SCOTT@old.example.com:1521/ORCL",
      "2001:db8::10",
      "ORCLPDB",
    );
    expect(updated).toBe("oracle://SCOTT@[2001:db8::10]:1521/ORCLPDB");
  });
  test("accepts a host with an explicit port", () => {
    const updated = updateOracleConnectionEndpoint(
      "oracle://SCOTT@old.example.com:1521/ORCL",
      "new.example.com:1541",
      "ORCLPDB",
    );
    expect(updated).toBe("oracle://SCOTT@new.example.com:1541/ORCLPDB");
  });
  test("rejects MSSQL-style strings and incomplete input", () => {
    expect(
      kindFromUrl("Server=db.internal;Database=shop;User Id=sa;Password=secret"),
    ).toBeUndefined();
    expect(isOracleKeyValue("Server=db.internal;Database=shop;User Id=sa;Password=secret")).toBe(
      false,
    );
    expect(() => parseConnectionUrl("User Id=scott;Password=tiger")).toThrow();
    expect(() => parseConnectionUrl("Password=tiger;Data Source=db/svc")).toThrow();
  });
  test("redacts key-value passwords", () => {
    expect(connectionError(`Oracle: ${kv}`)).not.toContain("XXX");
    expect(connectionError(`Oracle: ${kv}`)).toContain("Password=***");
    expect(scrubUrlPassword(kv)).toBe(
      "User Id=DEV_USER;Password=***;Data Source=db01.example.com:1521/smtest.example.com",
    );
    expect(extractUrlPassword(kv)).toBe("XXX");
  });
  test("maps Oracle network errors to actionable messages", () => {
    expect(
      connectionError(
        "Oracle-Verbindung fehlgeschlagen: ORA-12514: TNS:listener does not know of service",
      ),
    ).toContain("ORA-12514");
    expect(
      connectionError("Oracle-Verbindung fehlgeschlagen: ORA-12541: TNS:no listener"),
    ).toContain("ORA-12541");
    expect(
      connectionError(
        "Oracle-Verbindung fehlgeschlagen: ORA-12545: Connect failed because target host does not exist",
      ),
    ).toContain("ORA-12545");
    expect(
      connectionError(
        "Oracle-Host db01.example.com:1521 antwortet nicht (TCP-Timeout nach 8 s). Prüfe VPN, Firewall und Hostnamen.",
      ),
    ).toContain("TCP-Timeout nach 8 s");
    expect(
      connectionError(
        "Oracle-Host db.internal kann nicht aufgelöst werden (DNS). Prüfe Hostnamen und VPN.",
      ),
    ).toContain("DNS");
  });
});

const { buildConnectionExport, parseConnectionImport, resolveImport, stripConnectionSecrets } =
  await import("../src/lib/connection-export");

describe("Connection profiles export/import", () => {
  test("export strips passwords, tokens, SSH secrets and tunnel ports", () => {
    const file = buildConnectionExport([
      {
        ...direct,
        connectionString:
          "postgresql://user:p%40ss@localhost:5432/app?sslmode=disable&token=abc&application_name=x",
        tunnelPort: 6011,
        tags: [{ name: "Prod", color: "#ef4444" }],
        favorite: true,
        color: "#ef4444",
      },
      { ...tunneled, tunnelPort: 6012, ssh: { ...tunneled.ssh, auth: "password" as const } },
      {
        id: "ora",
        name: "Oracle",
        kind: "oracle" as const,
        connectionString: "user id=scott;password=tiger;data source=localhost/xe",
        sslMode: "disable" as const,
      },
    ]);
    expect(file.format).toBe("l8db-connections");
    expect(file.version).toBe(1);
    const text = JSON.stringify(file);
    expect(text).not.toContain("p%40ss");
    expect(text).not.toContain("token=abc");
    expect(text).not.toContain("tiger");
    expect(text).not.toContain("tunnelPort");
    expect(file.connections[0].connectionString).toBe(
      "postgresql://user@localhost:5432/app?sslmode=disable&application_name=x",
    );
    expect(file.connections[0].tags).toEqual([{ name: "Prod", color: "#ef4444" }]);
    expect(file.connections[0].favorite).toBe(true);
    expect(file.connections[0].color).toBe("#ef4444");
    expect(file.connections[1].ssh?.host).toBe("bastion.example.com");
    expect(file.connections[1].ssh?.keyFile).toBe("");
    expect(file.connections[2].connectionString).toBe("user id=scott;data source=localhost/xe");
    expect(stripConnectionSecrets("redis://:secret@localhost:6379/0")).toBe(
      "redis://localhost:6379/0",
    );
  });
  test("import rejects unknown formats and versions with a readable message", () => {
    expect(parseConnectionImport("nicht json", []).error).toContain("JSON");
    expect(parseConnectionImport(JSON.stringify({ format: "x", version: 1 }), []).error).toContain(
      "l8db",
    );
    expect(
      parseConnectionImport(
        JSON.stringify({ format: "l8db-connections", version: 99, connections: [] }),
        [],
      ).error,
    ).toContain("99");
  });
  test("import flags invalid profiles and duplicates, resolves skip or copy", () => {
    const payload = JSON.stringify({
      format: "l8db-connections",
      version: 1,
      connections: [
        { ...direct, connectionString: "postgresql://user@localhost:5432/app?sslmode=disable" },
        { id: "n", name: "Neu", kind: "mysql", connectionString: "mysql://root@localhost/db" },
        { id: "bad", name: "Kaputt", kind: "foo", connectionString: "x" },
        { id: "nix", kind: "postgres", connectionString: "postgres://u@h/db" },
      ],
    });
    const parsed = parseConnectionImport(payload, [direct]);
    expect(parsed.error).toBeNull();
    expect(parsed.candidates).toHaveLength(4);
    expect(parsed.candidates[0].duplicateOf?.id).toBe("direct");
    expect(parsed.candidates[1].duplicateOf).toBeNull();
    expect(parsed.candidates[2].error).toContain("foo");
    expect(parsed.candidates[3].error).toContain("Name");
    const all = new Set([0, 1, 2, 3]);
    const skipped = resolveImport(parsed.candidates, all, "skip");
    expect(skipped.map((connection) => connection.id)).toEqual(["n"]);
    const copied = resolveImport(parsed.candidates, all, "copy");
    expect(copied).toHaveLength(2);
    expect(copied[0].id).not.toBe("direct");
    expect(copied[0].name).toBe("Local (Kopie)");
    expect(copied[0].tunnelPort).toBeNull();
  });
  test("addImported never overwrites existing profiles or activates a connection", () => {
    useConnectionsStore.setState({ connections: [direct], activeId: null });
    useConnectionsStore.getState().addImported([
      { ...direct, name: "Überschrieben" },
      { ...direct, id: "fresh", name: "Frisch" },
    ]);
    const state = useConnectionsStore.getState();
    expect(state.activeId).toBeNull();
    expect(state.connections.map((connection) => connection.name)).toEqual(["Local", "Frisch"]);
  });
});

describe("Favorites and profile color", () => {
  test("toggleFavorite persists without changing the active connection", () => {
    useConnectionsStore.getState().toggleFavorite("direct");
    expect(useConnectionsStore.getState().activeId).toBeNull();
    expect(useConnectionsStore.getState().connections[0].favorite).toBe(true);
    const stored = JSON.parse(storage.get("l8db.connections") ?? "{}");
    expect(stored.state.connections[0].favorite).toBe(true);
    useConnectionsStore.getState().toggleFavorite("direct");
    expect(useConnectionsStore.getState().connections[0].favorite).toBe(false);
  });
  test("color is persisted and secrets stay scrubbed in storage", () => {
    useConnectionsStore.getState().updateConnection("direct", { ...direct, color: "#3b82f6" });
    const stored = JSON.parse(storage.get("l8db.connections") ?? "{}");
    expect(stored.state.connections[0].color).toBe("#3b82f6");
    expect(stored.state.connections[0].connectionString).not.toContain("p%40ss");
  });
});

describe("Lesemodus", () => {
  test("read-only postgres connections carry the server-side option", () => {
    const readOnly = { ...direct, readOnly: true };
    const url = new URL(effectiveConnectionString(readOnly));
    expect(url.searchParams.get("options")).toBe("-c default_transaction_read_only=on");
    expect(effectiveConnectionString({ ...direct, readOnly: false })).toBe(direct.connectionString);
  });

  test("providers without the capability ignore the flag", () => {
    const mysql = {
      ...direct,
      id: "mysql-ro",
      kind: "mysql" as const,
      connectionString: "mysql://root:pw@localhost:3306/app",
      readOnly: true,
    };
    expect(effectiveConnectionString(mysql)).toBe(mysql.connectionString);
  });

  test("write commands are blocked while a read-only connection is active", async () => {
    useConnectionsStore.setState({
      connections: [{ ...direct, readOnly: true }],
      activeId: "direct",
    });
    calls.length = 0;
    await expect(truncateTable("postgres", direct.connectionString, "public", "t")).rejects.toThrow(
      "Lesemodus",
    );
    expect(calls).not.toContain("truncate_table");
    await executeQuery("postgres", direct.connectionString, "SELECT 1").catch(() => undefined);
    expect(calls).toContain("execute_query");
    useConnectionsStore.setState({
      connections: [{ ...direct, readOnly: false }],
      activeId: null,
    });
  });
});

describe("Proxy-User", () => {
  test("postgres connections carry the proxy user next to the read-only option", () => {
    const url = new URL(
      effectiveConnectionString({ ...direct, readOnly: true, proxyUser: " app user " }),
    );
    expect(url.searchParams.get("proxy_user")).toBe("app user");
    expect(url.searchParams.get("options")).toBe("-c default_transaction_read_only=on");
    expect(effectiveConnectionString({ ...direct, proxyUser: "  " })).toBe(direct.connectionString);
  });

  test("the selected proxy user replaces one already in the URL", () => {
    const stale = { ...direct, connectionString: `${direct.connectionString}&proxy_user=old` };
    const url = new URL(effectiveConnectionString({ ...stale, proxyUser: "alice" }));
    expect(url.searchParams.getAll("proxy_user")).toEqual(["alice"]);
    expect(new URL(effectiveConnectionString(stale)).searchParams.has("proxy_user")).toBe(false);
  });

  test("tunneled connections keep the proxy user", () => {
    const url = new URL(
      effectiveConnectionString({ ...tunneled, tunnelPort: 40000, proxyUser: "alice" }),
    );
    expect(url.searchParams.get("proxy_user")).toBe("alice");
    expect(url.searchParams.get("hostaddr")).toBe("127.0.0.1");
  });

  test("providers without impersonation ignore the proxy user", () => {
    const mysql = {
      ...direct,
      kind: "mysql" as const,
      connectionString: "mysql://root:pw@localhost:3306/app",
      proxyUser: "alice",
    };
    expect(effectiveConnectionString(mysql)).toBe(mysql.connectionString);
  });
});

describe("Lesemodus pro Verbindung", () => {
  test("debug execution respects read-only connections while stop remains available", async () => {
    const { debugLaunch, debugAction, debugStop } = await import("../src/lib/db/debugger");
    useConnectionsStore.setState({
      connections: [{ ...direct, readOnly: true }],
      activeId: "direct",
    });
    const context = {
      kind: direct.kind,
      connectionString: effectiveConnectionString({ ...direct, readOnly: true }),
    };
    await expect(
      debugLaunch(context, {
        id: "read-only-debug-session",
        oid: "1",
        sql: "SELECT f()",
        breakpoints: [],
      }),
    ).rejects.toThrow("Lesemodus");
    await expect(
      debugAction(context, "read-only-debug-session", { type: "continue" }),
    ).rejects.toThrow("Lesemodus");
    expect(calls).not.toContain("debug_launch");
    expect(calls).not.toContain("debug_action");
    await debugStop(context, "read-only-debug-session");
    expect(calls).toContain("debug_stop");
  });
  const other = {
    ...direct,
    id: "other",
    name: "Other",
    connectionString: "postgresql://user:pw@localhost:5432/other",
  };

  test("the connection string decides, not the active connection", async () => {
    useConnectionsStore.setState({
      connections: [{ ...direct, readOnly: true }, other],
      activeId: "other",
    });
    calls.length = 0;
    await expect(
      truncateTable(
        "postgres",
        effectiveConnectionString({ ...direct, readOnly: true }),
        "public",
        "t",
      ),
    ).rejects.toThrow("Lesemodus");
    expect(calls).not.toContain("truncate_table");
    useConnectionsStore.setState({ activeId: "direct" });
    await truncateTable("postgres", effectiveConnectionString(other), "public", "t").catch(
      () => undefined,
    );
    expect(calls).toContain("truncate_table");
    useConnectionsStore.setState({ connections: [direct], activeId: null });
  });
});

describe("Sichtbare Schemas", () => {
  test("filter keeps only selected schemas and falls back to all without a selection", () => {
    const all = ["HR", "SCOTT", "SYS", "APP"];
    expect(visibleSchemas({ schemas: ["APP", "HR", "GONE"] }, all)).toEqual(["HR", "APP"]);
    expect(visibleSchemas({ schemas: [] }, all)).toBe(all);
    expect(visibleSchemas({ schemas: null }, all)).toBe(all);
    expect(visibleSchemas(null, all)).toBe(all);
  });

  test("export and import round-trip the schema selection", () => {
    const file = buildConnectionExport([
      { ...direct, schemas: ["HR", "APP"], showSingleSchemaSwitcher: false },
      direct,
    ]);
    expect(file.connections[0].schemas).toEqual(["HR", "APP"]);
    expect(file.connections[1].schemas).toBeNull();
    expect(file.connections.map((connection) => connection.showSingleSchemaSwitcher)).toEqual([
      false,
      true,
    ]);
    const parsed = parseConnectionImport(JSON.stringify(file), []);
    const [withFilter, without] = resolveImport(parsed.candidates, new Set([0, 1]), "skip");
    expect(withFilter.schemas).toEqual(["HR", "APP"]);
    expect(without.schemas).toBeNull();
    expect(withFilter.showSingleSchemaSwitcher).toBe(false);
    expect(without.showSingleSchemaSwitcher).toBe(true);
  });

  test("the single-schema switcher setting persists per connection", () => {
    useConnectionsStore.getState().updateConnection("direct", {
      ...direct,
      showSingleSchemaSwitcher: false,
    });
    const stored = JSON.parse(storage.get("l8db.connections") ?? "{}");
    expect(stored.state.connections[0].showSingleSchemaSwitcher).toBe(false);
    expect(stored.state.connections[1].showSingleSchemaSwitcher).toBeUndefined();
  });

  test("older imports default to showing the single-schema switcher", () => {
    const file = buildConnectionExport([direct]);
    delete (file.connections[0] as { showSingleSchemaSwitcher?: boolean }).showSingleSchemaSwitcher;
    const parsed = parseConnectionImport(JSON.stringify(file), []);
    expect(parsed.candidates[0].profile?.showSingleSchemaSwitcher).toBe(true);
  });
});

describe("Server groups", () => {
  test("groups connections by kind and endpoint, siblings share a server", async () => {
    const { groupByServer, siblingConnections, connectionUser, serverLabel } = await import(
      "../src/lib/connection-groups"
    );
    const base = { sslMode: "prefer" as const, ssh: null };
    const hr = {
      ...base,
      id: "hr",
      name: "HR",
      kind: "oracle" as const,
      connectionString: "oracle://HR@db1.example.com:1521/ORCL",
    };
    const sales = {
      ...base,
      id: "sales",
      name: "Sales",
      kind: "oracle" as const,
      connectionString: "oracle://SALES@DB1.example.com:1521/ORCL",
    };
    const other = {
      ...base,
      id: "other",
      name: "Other",
      kind: "oracle" as const,
      connectionString: "oracle://HR@db2.example.com:1521/ORCL",
    };
    const pg = {
      ...base,
      id: "pg",
      name: "PG",
      kind: "postgres" as const,
      connectionString: "postgresql://app@db1.example.com:1521/ORCL",
    };
    const groups = groupByServer([hr, sales, other, pg]);
    expect(groups.map((group) => group.connections.map((entry) => entry.id))).toEqual([
      ["hr", "sales"],
      ["other"],
      ["pg"],
    ]);
    expect(serverLabel(hr)).toBe("db1.example.com:1521/ORCL");
    expect(connectionUser(sales)).toBe("SALES");
    expect(siblingConnections([hr, sales, other, pg], hr).map((entry) => entry.id)).toEqual([
      "sales",
    ]);
    expect(siblingConnections([hr], null)).toEqual([]);
  });
});

describe("Passwort-Abfrage", () => {
  const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

  test("lädt gespeicherte Passwörter auch nach der Startinitialisierung", async () => {
    const { ensurePassword, usePasswordPrompt } = await import("../src/lib/password-prompt");
    const connection = {
      ...direct,
      id: "late-keychain-password",
      connectionString: scrubUrlPassword(direct.connectionString),
    };
    useConnectionsStore.setState({ connections: [connection] });
    keychain.set(connection.id, "saved@password");
    const pending = ensurePassword(connection.id);
    await tick();
    const prompted = usePasswordPrompt.getState().connection;
    usePasswordPrompt.getState().resolve?.(null);
    expect(await pending).toBe(true);
    expect(prompted).toBeNull();
    expect(extractUrlPassword(useConnectionsStore.getState().connections[0].connectionString)).toBe(
      "saved@password",
    );
    expect(storage.get("l8db.connections")).not.toContain("saved");
  });

  test("nutzt Sitzungspasswörter ohne erneuten Schlüsselbundzugriff", async () => {
    const { ensurePassword, usePasswordPrompt } = await import("../src/lib/password-prompt");
    const id = "cached-prompt-password";
    await storeSecret(id, "session-password");
    useConnectionsStore.setState({
      connections: [{ ...direct, id, connectionString: scrubUrlPassword(direct.connectionString) }],
    });
    calls.length = 0;
    const pending = ensurePassword(id);
    await tick();
    usePasswordPrompt.getState().resolve?.(null);
    expect(await pending).toBe(true);
    expect(calls).not.toContain("load_secret");
    expect(extractUrlPassword(useConnectionsStore.getState().connections[0].connectionString)).toBe(
      "session-password",
    );
  });

  test("fragt bei Schlüsselbundfehlern und versucht beim nächsten Verbinden erneut zu laden", async () => {
    const { ensurePassword, usePasswordPrompt } = await import("../src/lib/password-prompt");
    const id = "transient-keychain-password";
    useConnectionsStore.setState({
      connections: [{ ...direct, id, connectionString: scrubUrlPassword(direct.connectionString) }],
    });
    keychain.set(id, "recovered-password");
    keychainUnavailable = true;
    const first = ensurePassword(id);
    await tick();
    expect(usePasswordPrompt.getState().connection?.id).toBe(id);
    usePasswordPrompt.getState().resolve?.(null);
    expect(await first).toBe(false);
    keychainUnavailable = false;
    const retry = ensurePassword(id);
    await tick();
    usePasswordPrompt.getState().resolve?.(null);
    expect(await retry).toBe(true);
    expect(extractUrlPassword(useConnectionsStore.getState().connections[0].connectionString)).toBe(
      "recovered-password",
    );
  });

  test("fragt bei fehlendem gespeicherten Passwort weiterhin nach", async () => {
    const { ensurePassword, usePasswordPrompt } = await import("../src/lib/password-prompt");
    const id = "missing-keychain-password";
    useConnectionsStore.setState({
      connections: [{ ...direct, id, connectionString: scrubUrlPassword(direct.connectionString) }],
    });
    const pending = ensurePassword(id);
    await tick();
    expect(usePasswordPrompt.getState().connection?.id).toBe(id);
    usePasswordPrompt.getState().resolve?.({ password: "entered-password", save: false });
    expect(await pending).toBe(true);
    expect(extractUrlPassword(useConnectionsStore.getState().connections[0].connectionString)).toBe(
      "entered-password",
    );
    expect(keychain.has(id)).toBe(false);
  });

  test("speichert das Passwort für MCP im Schlüsselbund, auch wenn es nur im Speicher liegt", async () => {
    const { ensureStoredPassword, usePasswordPrompt } = await import("../src/lib/password-prompt");
    const id = "mcp-keychain-password";
    const connection = { ...direct, id };
    useConnectionsStore.setState({ connections: [connection] });
    const pending = ensureStoredPassword(connection);
    await tick();
    expect(usePasswordPrompt.getState().connection?.id).toBe(id);
    expect(usePasswordPrompt.getState().store).toBe(true);
    usePasswordPrompt.getState().resolve?.({ password: "mcp-password", save: false });
    expect(await pending).toBe(true);
    expect(keychain.get(id)).toBe("mcp-password");
    expect(await ensureStoredPassword(connection)).toBe(true);
    expect(usePasswordPrompt.getState().connection).toBeNull();
  });

  test.each(["abort", "remove", "retarget"] as const)(
    "verwirft verspätete Passwortantworten nach %s",
    async (action) => {
      const { ensurePassword, usePasswordPrompt } = await import("../src/lib/password-prompt");
      const id = `late-password-${action}`;
      const url = scrubUrlPassword(direct.connectionString);
      useConnectionsStore.setState({ connections: [{ ...direct, id, connectionString: url }] });
      keychain.set(id, "old-target-password");
      pausedSecretAccount = id;
      const controller = new AbortController();
      let settled = false;
      const pending = ensurePassword(id, undefined, controller.signal).then((result) => {
        settled = true;
        return result;
      });
      await tick();
      expect(resumeSecretLoad).toBeTruthy();
      if (action === "abort") {
        controller.abort();
        await tick();
      }
      if (action === "remove") useConnectionsStore.setState({ connections: [] });
      if (action === "retarget")
        useConnectionsStore.setState({
          connections: [{ ...direct, id, connectionString: "postgresql://user@other-host/app" }],
        });
      const settledBeforeResume = settled;
      resumeSecretLoad?.();
      await tick();
      const prompted = usePasswordPrompt.getState().connection;
      usePasswordPrompt.getState().resolve?.(null);
      expect(await pending).toBe(false);
      if (action === "abort") expect(settledBeforeResume).toBe(true);
      expect(prompted).toBeNull();
      expect(useConnectionsStore.getState().connections[0]?.connectionString ?? "").not.toContain(
        "old-target-password",
      );
    },
  );

  test("bewahrt ein Passwort, das während des Ladens eingegeben wurde", async () => {
    const { ensurePassword, usePasswordPrompt } = await import("../src/lib/password-prompt");
    const id = "concurrent-password-entry";
    useConnectionsStore.setState({
      connections: [{ ...direct, id, connectionString: scrubUrlPassword(direct.connectionString) }],
    });
    keychain.set(id, "stored-password");
    pausedSecretAccount = id;
    const pending = ensurePassword(id);
    await tick();
    useConnectionsStore.setState({
      connections: [{ ...direct, id, connectionString: "postgresql://user:typed@localhost/app" }],
    });
    resumeSecretLoad?.();
    expect(await pending).toBe(true);
    expect(usePasswordPrompt.getState().connection).toBeNull();
    expect(extractUrlPassword(useConnectionsStore.getState().connections[0].connectionString)).toBe(
      "typed",
    );
  });

  test("fragt nur bei Benutzer ohne Passwort", async () => {
    const { needsPassword } = await import("../src/lib/password-prompt");
    const base = { id: "1", name: "x", kind: "postgres" } as const;
    const withUrl = (connectionString: string) =>
      ({ ...base, connectionString }) as Parameters<typeof needsPassword>[0];
    expect(needsPassword(withUrl("postgresql://alice@localhost:5432/db"))).toBe(true);
    expect(
      needsPassword({
        ...withUrl("postgresql://postgres.abcdefghijklmnopqrst@pooler.example.com/db"),
        cloudAuth: { mode: "supabase" },
      }),
    ).toBe(false);
    expect(needsPassword(withUrl("postgresql://alice:pw@localhost/db"))).toBe(false);
    expect(needsPassword(withUrl("postgresql://localhost/db"))).toBe(false);
    expect(needsPassword(withUrl("/tmp/app.sqlite"))).toBe(false);
    expect(
      needsPassword({
        ...base,
        kind: "oracle",
        connectionString: "oracle://scott@db.example.com:1521/ORCL",
      } as Parameters<typeof needsPassword>[0]),
    ).toBe(true);
    expect(extractUrlPassword("oracle://scott:@db.example.com:1521/ORCL")).toBeNull();
    expect(injectUrlPassword("oracle://scott:@db.example.com:1521/ORCL", "tiger")).toBe(
      "oracle://scott:tiger@db.example.com:1521/ORCL",
    );
    expect(injectUrlPassword("postgresql://alice:old@localhost/db", "neu")).toBe(
      "postgresql://alice:neu@localhost/db",
    );
  });

  test("ersetzt gespeichertes Passwort nach fehlgeschlagener Anmeldung", async () => {
    const { ensurePassword, usePasswordPrompt } = await import("../src/lib/password-prompt");
    useConnectionsStore.setState({
      connections: [
        {
          ...direct,
          id: "retry-pw",
          connectionString: "postgresql://user:alt@localhost:5432/app?sslmode=disable",
        },
      ],
      activeId: "retry-pw",
    });
    await storeSecret("retry-pw", "alt");
    const pending = ensurePassword("retry-pw", "Anmeldung fehlgeschlagen");
    const resolve = usePasswordPrompt.getState().resolve;
    expect(resolve).toBeTruthy();
    resolve?.({ password: "neu", save: false });
    expect(await pending).toBe(true);
    expect(extractUrlPassword(useConnectionsStore.getState().connections[0].connectionString)).toBe(
      "neu",
    );
    expect(await loadSecret("retry-pw")).toBe("neu");
  });
});

describe("Passwort-Fallback aus dem Session-Cache", () => {
  test("injiziert das gecachte Passwort, wenn es im String fehlt", async () => {
    await storeSecret("cache-pw", "tiger");
    const stripped = {
      ...direct,
      id: "cache-pw",
      kind: "oracle" as const,
      connectionString: "oracle://scott@db.example.com:1521/ORCL",
    };
    expect(effectiveConnectionString(stripped)).toBe(
      "oracle://scott:tiger@db.example.com:1521/ORCL",
    );
    expect(
      effectiveConnectionString({
        ...stripped,
        connectionString: "oracle://scott:eigen@db.example.com:1521/ORCL",
      }),
    ).toBe("oracle://scott:eigen@db.example.com:1521/ORCL");
    await deleteSecret("cache-pw");
    expect(effectiveConnectionString(stripped)).toBe(stripped.connectionString);
  });
});

describe("mssql windows auth", () => {
  test("trusted connection needs no user", () => {
    const url = parseConnectionUrl("mssql://sqlhost:1433/master?trusted_connection=true", "mssql");
    expect(url.hostname).toBe("sqlhost");
    expect(isTrustedConnection(url)).toBe(true);
  });

  test("plain mssql url still needs a user", () => {
    expect(() => parseConnectionUrl("mssql://sqlhost/master", "mssql")).toThrow();
  });
});

test("ADO encrypt keeps certificate verification unless the server certificate is trusted", () => {
  expect(sslModeFromUrl("mssql://sa@db/master?encrypt=true")).toBe("verify-full");
  expect(
    sslModeFromUrl("mssql://sa@db/master?encrypt=true&TrustServerCertificate=true".toLowerCase()),
  ).toBe("require");
  expect(sslModeFromUrl("mssql://sa@db/master?encrypt=false")).toBe("disable");
  expect(sslModeFromUrl("postgres://u@h/db?sslmode=verify-ca")).toBe("verify-ca");
});

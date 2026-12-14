import type { Page } from "playwright";

export const CHART_KINDS = [
  "kpi",
  "area",
  "line",
  "column",
  "bars",
  "donut",
  "radar",
  "scatter",
  "treemap",
  "heatmap",
  "table",
  "gauge",
];

export async function seedApp(
  page: Page,
  tables: number,
  grid = { rows: 500, columns: 24 },
  password: string | null = null,
  overviewSchemas = 8,
): Promise<void> {
  await page.addInitScript(
    ({ count, rowCount, columnCount, password, overviewSchemas }) => {
      const names = Array.from({ length: count }, (_, i) => `table_${String(i).padStart(4, "0")}`);
      const columns = Array.from({ length: columnCount }, (_, i) => ({
        name: i === 0 ? "id" : `col_${i}`,
        data_type: i === 0 ? "integer" : i % 3 === 0 ? "text" : "numeric",
        is_nullable: i !== 0,
        column_default: null,
        is_primary_key: i === 0,
        ordinal_position: i + 1,
        character_maximum_length: null,
      }));
      const rowAt = (row: number) => {
        const record: Record<string, unknown> = { __ctid__: `(0,${row})` };
        for (const column of columns)
          record[column.name] = column.name === "id" ? row : `value ${row * 13}`;
        return record;
      };
      const rows =
        rowCount <= 10_000 ? Array.from({ length: rowCount }, (_, row) => rowAt(row)) : [];
      const invoke = async (command: string, args: Record<string, unknown> | undefined) => {
        switch (command) {
          case "organization_policy":
            return {
              managed: false,
              path: "/etc/l8db/policy.json",
              organization: "",
              support: "",
              settings: {},
              allowAi: true,
              allowExtensions: true,
              allowPersonalSync: true,
              allowMcp: true,
              allowMcpWrites: true,
              connections: [],
            };
          case "list_databases":
            return ["l8db_perf"];
          case "list_schemas":
            return ["public", ...Array.from({ length: overviewSchemas }, (_, i) => `schema_${i}`)];
          case "list_tables":
            return names.map((name) => ({ schema: "public", name }));
          case "get_schema_map":
            return {
              tables: names.map((name, i) => ({
                name,
                rows: (i * 7919) % 5_000_000,
                bytes: ((i * 7919) % 5_000_000) * 120 + 8192,
                comment: null,
              })),
              links: names.flatMap((name, i) =>
                i % 3 === 0 ? [] : [{ from: ["public", name], to: ["public", names[i - 1]] }],
              ),
            };
          case "list_views":
            return names.slice(0, 400).map((name) => ({ schema: "public", name: `v_${name}` }));
          case "list_materialized_views":
            return names.slice(0, 300).map((name) => ({
              schema: "public",
              name: `mv_${name}`,
              is_populated: true,
            }));
          case "list_functions":
          case "list_procedures":
            return names.slice(0, 900).map((name, i) => ({
              schema: "public",
              name: `fn_${name}`,
              identity_args: "integer, text",
              return_type: "integer",
              language: "plpgsql",
              oid: String(10000 + i),
            }));
          case "list_sequences":
            return names.slice(0, 800).map((name) => ({
              schema: "public",
              name: `${name}_id_seq`,
              data_type: "bigint",
              start_value: "1",
              min_value: "1",
              max_value: "9223372036854775807",
              increment_by: "1",
              cycle: false,
              last_value: "42",
            }));
          case "list_roles":
            return Array.from({ length: 600 }, (_, i) => ({
              name: `role_${i}`,
              oid: String(20000 + i),
              superuser: false,
              can_login: i % 2 === 0,
              create_db: false,
              create_role: false,
              replication: false,
              bypass_rls: false,
              conn_limit: -1,
              valid_until: null,
              member_of: [],
              members: [],
            }));
          case "list_all_columns":
            return names.slice(0, 500).flatMap((table) =>
              columns.map((column) => ({
                schema: "public",
                table,
                name: column.name,
                data_type: column.data_type,
              })),
            );
          case "list_proxy_users":
            return [
              { name: "reader", category: "role", bypasses_rls: false },
              { name: "writer", category: "role", bypasses_rls: false },
              ...Array.from({ length: 3000 }, (_, index) => ({
                name: `role_${String(index).padStart(4, "0")}`,
                category: "role",
                bypasses_rls: false,
              })),
            ];
          case "list_table_columns_detailed":
            return columns;
          case "fetch_table_rows": {
            const offset = Number(args?.offset ?? 0);
            const end = Math.min(rowCount, offset + Number(args?.limit ?? rowCount));
            return {
              columns: columns.map((column) => column.name),
              rows: Array.from(
                { length: Math.max(0, end - offset) },
                (_, index) => rows[offset + index] ?? rowAt(offset + index),
              ),
            };
          }
          case "count_table_rows":
            return rowCount;
          case "count_table_rows_capped":
            return rowCount > 100_000
              ? { count: 100_001, exact: false, estimate: rowCount }
              : { count: rowCount, exact: true, estimate: null };
          case "get_database_overview":
            return {
              database: "l8db_perf",
              size_bytes: 123456789,
              size_pretty: "118 MB",
              schemas: Array.from({ length: overviewSchemas }, (_, i) => ({
                schema: `schema_${i}`,
                size_bytes: 10000000 - i * 9000,
                table_count: 40,
              })),
            };
          case "execute_query":
            if (String(args?.sql ?? "").includes("perf wide"))
              return {
                columns: columns.map((column) => column.name),
                rows: rows.length ? rows : Array.from({ length: rowCount }, (_, row) => rowAt(row)),
                rows_affected: rowCount,
                execution_time_ms: 4,
              };
            return String(args?.sql ?? "").includes("perf")
              ? {
                  columns: ["label", "value", "value2"],
                  rows: Array.from({ length: 200 }, (_, i) => ({
                    label: `bucket ${i}`,
                    value: String(1000 + ((i * 37) % 900)),
                    value2: String(500 + ((i * 17) % 400)),
                  })),
                  rows_affected: 200,
                  execution_time_ms: 4,
                }
              : { columns: [], rows: [], rows_affected: 0, execution_time_ms: 1 };
          case "get_view_definition":
            return `SELECT id, col_1, col_2\nFROM public.${String(args?.view ?? "").replace(/^v_/, "")}\nWHERE id > 0`;
          case "list_role_privileges":
            return {
              schemas: [{ schema: "public", usage: true, create: false }],
              tables: names.slice(0, 200).map((table, i) => ({
                schema: "public",
                table,
                object_type: "table",
                select: true,
                insert: i % 2 === 0,
                update: i % 3 === 0,
                delete: false,
                truncate: false,
                references: false,
                trigger: false,
              })),
            };
          case "get_er_schema": {
            const erCount = Number(localStorage.getItem("l8db.perf.erTables") ?? 150);
            const erNames = Array.from(
              { length: erCount },
              (_, i) => names[i] ?? `table_${String(i).padStart(4, "0")}`,
            );
            const foreignKey = (name: string, column: string, target: string) => ({
              constraint_name: `${name}_${column}_fk`,
              from_schema: "public",
              from_table: name,
              from_column: column,
              to_schema: "public",
              to_table: target,
              to_column: "id",
            });
            return {
              tables: erNames.map((name) => ({
                schema: "public",
                name,
                columns: [
                  "id",
                  "parent_id",
                  "ref_id",
                  ...Array.from({ length: 5 }, (_, i) => `col_${i}`),
                ].map((column) => ({
                  name: column,
                  data_type: column.endsWith("id") ? "integer" : "text",
                  is_primary_key: column === "id",
                  is_nullable: column !== "id",
                })),
              })),
              foreign_keys: erNames
                .slice(1)
                .flatMap((name, i) => [
                  foreignKey(name, "parent_id", erNames[Math.floor(i / 3)]),
                  ...(erCount > 150 && i % 2 === 1
                    ? [foreignKey(name, "ref_id", erNames[(i * 7919) % (i + 1)])]
                    : []),
                ]),
            };
          }
          case "load_secret":
            return args?.account === "perf" ? password : null;
          case "live_metrics": {
            const tick = Math.floor(Date.now() / 1000);
            const record = window as unknown as { __liveMetricsCalls?: number };
            record.__liveMetricsCalls = (record.__liveMetricsCalls ?? 0) + 1;
            return {
              connections: 18,
              max_connections: 100,
              active_sessions: 12,
              waiting_locks: 3,
              database_size_bytes: args?.includeDetails ? 2_576_980_378 : null,
              commits: tick * 1480,
              rollbacks: tick * 2,
              queries_read: tick * 1500,
              queries_write: tick * 500,
              queries_other: tick * 100,
              rows_read: tick * 90_000,
              rows_written: tick * 2_000,
              blocks_read: tick * 12,
              blocks_hit: tick * 40_000,
              temp_bytes: 0,
              deadlocks: 0,
              cpu_busy: tick * 28,
              cpu_total: tick * 100,
              server_version: "18.0",
              uptime_seconds: 3600,
              timezone: "Europe/Berlin",
              default_isolation: "read committed",
              in_recovery: false,
              replay_delay_ms: null,
              replication: [],
              table_io: [],
            };
          }
          case "list_sessions": {
            const count = Number(localStorage.getItem("l8db.perf.sessions") ?? 0);
            const now = Date.now();
            return Array.from({ length: count }, (_, index) => ({
              pid: 8000 + index,
              user: `user_${index % 7}`,
              database: "l8db_perf",
              application: `app_${index % 5}`,
              client_addr: `192.168.1.${index % 250}`,
              state: index % 4 === 0 ? "idle" : "active",
              query: `SELECT o.id, o.total FROM orders o WHERE o.id = ${index}`,
              query_start: new Date(now - index * 1000).toISOString(),
              transaction_start: null,
              wait_event: null,
              is_self: index === 0,
              blocked_by: index % 50 === 1 ? [8000] : [],
              client_port: 50000 + index,
              backend_start: new Date(now - 3_600_000).toISOString(),
              state_change: new Date(now - index * 1000).toISOString(),
              backend_xid: null,
              wait_event_type: null,
              backend_type: "client backend",
            }));
          }
          case "list_locks": {
            const count = Number(localStorage.getItem("l8db.perf.sessions") ?? 0);
            return Array.from({ length: count }, (_, index) => ({
              pid: 8000 + index,
              lock_type: "relation",
              relation: `public.table_${String(index % 100).padStart(4, "0")}`,
              mode: "AccessShareLock",
              granted: index % 50 !== 1,
            }));
          }
          default:
            return [];
        }
      };
      Object.assign(window, {
        __TAURI_EVENT_PLUGIN_INTERNALS__: {
          unregisterListener: () => {},
        },
        __TAURI_INTERNALS__: {
          metadata: {
            currentWindow: { label: "main" },
            currentWebview: { windowLabel: "main", label: "main" },
          },
          transformCallback: (callback: unknown) => {
            const id = Math.random();
            Object.assign(window, { [`_${id}`]: callback });
            return id;
          },
          convertFileSrc: (path: string) => path,
          invoke,
        },
      });
    },
    { count: tables, rowCount: grid.rows, columnCount: grid.columns, password, overviewSchemas },
  );

  await page.addInitScript((charts: string[]) => {
    localStorage.setItem(
      "l8db.connections",
      JSON.stringify({
        state: {
          connections: [
            {
              id: "perf",
              name: "perf",
              kind: "postgres",
              connectionString: "postgresql://leon@localhost:5432/l8db_perf",
              sslMode: "disable",
            },
          ],
          activeId: "perf",
          favoriteServerKeys: [],
          serverOrder: [],
        },
        version: 0,
      }),
    );
    localStorage.setItem(
      "l8db.settings",
      JSON.stringify({
        state: { tourFinished: true, onboardingDone: true, usageMetricsAsked: 3 },
        version: 0,
      }),
    );
    localStorage.setItem(
      "l8db.db-selection",
      JSON.stringify({ state: { database: "l8db_perf", schema: "public" }, version: 0 }),
    );
    localStorage.setItem(
      "l8db-dashboards",
      JSON.stringify({
        state: {
          dashboards: [
            {
              id: "dash1",
              connectionId: "perf",
              database: "l8db_perf",
              name: "Perf",
              datasets: [
                {
                  id: "ds1",
                  name: "Perf",
                  mode: "expert",
                  simple: {
                    schema: "public",
                    table: "table_0000",
                    join: null,
                    dimension: null,
                    dimension2: null,
                    metrics: [],
                    filters: [],
                    dateColumn: null,
                    sort: "none",
                    limit: 100,
                  },
                  sql: "select label, value from perf",
                  mapping: {
                    dimension: "label",
                    dimension2: null,
                    metrics: ["value", "value2"],
                    dateColumn: null,
                  },
                },
              ],
              widgets: charts.map((chart, i) => ({
                id: `w${i}`,
                chart,
                datasetId: "ds1",
                title: chart,
                period: "all",
                x: (i % 2) * 6,
                y: Math.floor(i / 2) * 7,
                w: 6,
                h: 7,
              })),
              refreshSec: 0,
              locked: false,
              createdAt: 1,
            },
          ],
          active: { perf: "dash1" },
        },
        version: 0,
      }),
    );
  }, CHART_KINDS);
}

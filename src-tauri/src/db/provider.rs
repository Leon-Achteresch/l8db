use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DatabaseKind {
    Postgres,
    Mysql,
    Sqlite,
    Mssql,
    Clickhouse,
    Mongodb,
    Redis,
    Oracle,
    Cassandra,
    Duckdb,
    Odbc,
    Elasticsearch,
    Influxdb,
    SqliteHttp,
    Dynamodb,
    Athena,
    Bigquery,
    Snowflake,
    S3,
    Jdbc,
    Workspace,
    Spacetimedb,
    Convex,
}

#[derive(Debug, Clone, Copy, Serialize)]
pub struct Capabilities {
    pub databases: bool,
    pub schemas: bool,
    pub views: bool,
    pub view_editor: bool,
    pub materialized_views: bool,
    pub functions: bool,
    pub extensions: bool,
    pub roles: bool,
    pub principals: bool,
    pub privileges: bool,
    pub sequences: bool,
    pub enums: bool,
    pub triggers: bool,
    pub indexes: bool,
    pub constraints: bool,
    pub foreign_keys: bool,
    pub rls: bool,
    pub proxy_user: bool,
    pub partitions: bool,
    pub replication: bool,
    pub sessions: bool,
    pub locks: bool,
    pub live_monitor: bool,
    pub transactions: bool,
    pub table_transactions: bool,
    pub row_edit: bool,
    pub ddl: bool,
    pub alter_columns: bool,
    pub explain: bool,
    pub query_stats: bool,
    pub overview: bool,
    pub sql_filter: bool,
    pub read_only_mode: bool,
    pub csv_import: bool,
    pub import_conflicts: bool,
    pub table_copy: bool,
    pub test_data: bool,
    pub column_search: bool,
    pub source_search: bool,
    pub schema_snapshot: bool,
    pub full_table_export: bool,
    pub data_compare: bool,
    pub table_snapshots: bool,
    pub schema_object_copy: bool,
    pub table_script: bool,
    pub migration_script: bool,
    pub procedures: bool,
    pub compile_objects: bool,
    pub invalid_objects: bool,
    pub object_times: bool,
    pub debugger: bool,
    pub bind_parameters: bool,
    pub server_output: bool,
    pub query_cancel: bool,
    pub server_info: bool,
    pub dashboard_parallelism: u8,
    pub used_by: bool,
    pub object_grants: bool,
    pub synonyms: bool,
    pub scheduler_jobs: bool,
    pub object_admin: bool,
    pub ssl: bool,
    pub ssh: bool,
    pub backup: bool,
    pub object_storage: bool,
    pub health_advisor: bool,
    pub dml_preview: bool,
    pub multi_target_query: bool,
    pub multi_target_schemas: bool,
    pub explain_analyze: bool,
    pub packages: bool,
    pub insert_sql: bool,
    pub query_builder: bool,
    pub database_is_schema: bool,
    pub query_language: &'static str,
    pub sort: &'static str,
    pub query_label: &'static str,
    pub filter_hint: &'static str,
    pub table_template: TableTemplate,
    pub terms: Terms,
}

#[derive(Debug, Clone, Copy, Serialize)]
pub struct TableTemplate {
    pub schema: &'static str,
    pub id_type: &'static str,
    pub timestamp_type: &'static str,
    pub now: &'static str,
    pub types: &'static [&'static str],
}

#[derive(Debug, Clone, Copy, Serialize)]
pub struct Terms {
    pub database: &'static str,
    pub schema: &'static str,
    pub table: &'static str,
    pub tables: &'static str,
    pub row: &'static str,
    pub rows: &'static str,
    pub column: &'static str,
    pub columns: &'static str,
    pub primary_key: &'static str,
}

const TERMS: Terms = Terms {
    database: "Datenbank",
    schema: "Schema",
    table: "Tabelle",
    tables: "Tabellen",
    row: "Zeile",
    rows: "Zeilen",
    column: "Spalte",
    columns: "Spalten",
    primary_key: "Primärschlüssel",
};

const NO_TEMPLATE: TableTemplate = TableTemplate {
    schema: "",
    id_type: "",
    timestamp_type: "",
    now: "",
    types: &[],
};

const POSTGRES_TEMPLATE: TableTemplate = TableTemplate {
    schema: "public",
    id_type: "bigserial",
    timestamp_type: "timestamptz",
    now: "now()",
    types: &[
        "bigint",
        "bigserial",
        "boolean",
        "bytea",
        "date",
        "double precision",
        "integer",
        "jsonb",
        "numeric",
        "real",
        "serial",
        "smallint",
        "text",
        "time",
        "timestamp",
        "timestamptz",
        "uuid",
        "varchar(255)",
    ],
};

const MYSQL_TEMPLATE: TableTemplate = TableTemplate {
    schema: "",
    id_type: "bigint auto_increment",
    timestamp_type: "datetime",
    now: "CURRENT_TIMESTAMP",
    types: &[
        "bigint",
        "bigint auto_increment",
        "int",
        "smallint",
        "tinyint(1)",
        "decimal(18,4)",
        "double",
        "float",
        "varchar(255)",
        "text",
        "longtext",
        "json",
        "blob",
        "date",
        "time",
        "datetime",
        "timestamp",
    ],
};

const SQLITE_TEMPLATE: TableTemplate = TableTemplate {
    schema: "main",
    id_type: "INTEGER",
    timestamp_type: "TEXT",
    now: "CURRENT_TIMESTAMP",
    types: &["INTEGER", "REAL", "TEXT", "BLOB", "NUMERIC"],
};

const DUCKDB_TEMPLATE: TableTemplate = TableTemplate {
    schema: "main",
    id_type: "BIGINT",
    timestamp_type: "TIMESTAMPTZ",
    now: "current_timestamp",
    types: &[
        "BIGINT",
        "INTEGER",
        "SMALLINT",
        "BOOLEAN",
        "DECIMAL(18,4)",
        "DOUBLE",
        "VARCHAR",
        "BLOB",
        "UUID",
        "DATE",
        "TIME",
        "TIMESTAMP",
        "TIMESTAMPTZ",
        "JSON",
    ],
};

const MSSQL_TEMPLATE: TableTemplate = TableTemplate {
    schema: "dbo",
    id_type: "bigint IDENTITY",
    timestamp_type: "datetime2",
    now: "SYSDATETIME()",
    types: &[
        "bigint",
        "bigint IDENTITY",
        "int",
        "smallint",
        "bit",
        "decimal(18,4)",
        "float",
        "nvarchar(255)",
        "nvarchar(max)",
        "varchar(255)",
        "varbinary(max)",
        "uniqueidentifier",
        "date",
        "time",
        "datetime2",
        "datetimeoffset",
    ],
};

const ORACLE_TEMPLATE: TableTemplate = TableTemplate {
    schema: "",
    id_type: "NUMBER GENERATED BY DEFAULT AS IDENTITY",
    timestamp_type: "TIMESTAMP WITH TIME ZONE",
    now: "SYSTIMESTAMP",
    types: &[
        "NUMBER",
        "NUMBER GENERATED BY DEFAULT AS IDENTITY",
        "NUMBER(10)",
        "NUMBER(18,4)",
        "BINARY_DOUBLE",
        "VARCHAR2(255 CHAR)",
        "NVARCHAR2(255)",
        "CLOB",
        "BLOB",
        "RAW(16)",
        "DATE",
        "TIMESTAMP",
        "TIMESTAMP WITH TIME ZONE",
    ],
};

const CLICKHOUSE_TEMPLATE: TableTemplate = TableTemplate {
    schema: "default",
    id_type: "UInt64",
    timestamp_type: "DateTime",
    now: "now()",
    types: &[
        "UInt8",
        "UInt32",
        "UInt64",
        "Int32",
        "Int64",
        "Float64",
        "Decimal(18, 4)",
        "String",
        "LowCardinality(String)",
        "UUID",
        "Date",
        "DateTime",
        "DateTime64(3)",
        "Bool",
        "Array(String)",
        "Map(String, String)",
    ],
};

const CASSANDRA_TEMPLATE: TableTemplate = TableTemplate {
    schema: "",
    id_type: "uuid",
    timestamp_type: "timestamp",
    now: "",
    types: &[
        "uuid",
        "timeuuid",
        "bigint",
        "int",
        "smallint",
        "boolean",
        "decimal",
        "double",
        "float",
        "text",
        "blob",
        "date",
        "time",
        "timestamp",
        "list<text>",
        "set<text>",
        "map<text, text>",
    ],
};

const ODBC_TEMPLATE: TableTemplate = TableTemplate {
    schema: "",
    id_type: "INTEGER",
    timestamp_type: "TIMESTAMP",
    now: "CURRENT_TIMESTAMP",
    types: &[
        "INTEGER",
        "BIGINT",
        "SMALLINT",
        "DECIMAL(18,4)",
        "DOUBLE PRECISION",
        "REAL",
        "VARCHAR(255)",
        "CHAR(10)",
        "DATE",
        "TIME",
        "TIMESTAMP",
    ],
};

const NONE: Capabilities = Capabilities {
    databases: true,
    schemas: true,
    views: false,
    view_editor: false,
    materialized_views: false,
    functions: false,
    extensions: false,
    roles: false,
    principals: false,
    privileges: false,
    sequences: false,
    enums: false,
    triggers: false,
    indexes: false,
    constraints: false,
    foreign_keys: false,
    rls: false,
    proxy_user: false,
    partitions: false,
    replication: false,
    sessions: false,
    locks: false,
    live_monitor: false,
    transactions: false,
    table_transactions: false,
    row_edit: false,
    ddl: false,
    alter_columns: false,
    explain: false,
    query_stats: false,
    overview: false,
    sql_filter: true,
    read_only_mode: false,
    csv_import: false,
    import_conflicts: false,
    table_copy: false,
    test_data: false,
    column_search: false,
    source_search: false,
    schema_snapshot: false,
    full_table_export: false,
    data_compare: false,
    table_snapshots: false,
    schema_object_copy: false,
    table_script: false,
    migration_script: false,
    procedures: false,
    compile_objects: false,
    invalid_objects: false,
    object_times: false,
    debugger: false,
    bind_parameters: false,
    used_by: false,
    object_grants: false,
    synonyms: false,
    scheduler_jobs: false,
    object_admin: false,
    server_output: false,
    query_cancel: false,
    server_info: false,
    dashboard_parallelism: 0,
    ssl: true,
    ssh: true,
    backup: false,
    object_storage: false,
    health_advisor: false,
    dml_preview: false,
    multi_target_query: false,
    multi_target_schemas: false,
    explain_analyze: false,
    packages: false,
    insert_sql: false,
    query_builder: false,
    database_is_schema: false,
    query_language: "sql",
    sort: "columns",
    query_label: "SQL",
    filter_hint: "z. B. status = 'active' AND created_at > '2024-01-01'",
    table_template: NO_TEMPLATE,
    terms: TERMS,
};

const SQL_COMMON: Capabilities = Capabilities {
    views: true,
    view_editor: true,
    functions: true,
    triggers: true,
    indexes: true,
    constraints: true,
    foreign_keys: true,
    ddl: true,
    alter_columns: true,
    explain: true,
    overview: true,
    table_script: true,
    csv_import: true,
    import_conflicts: true,
    table_copy: true,
    test_data: true,
    dml_preview: true,
    multi_target_query: true,
    insert_sql: true,
    query_builder: true,
    ..NONE
};

impl DatabaseKind {
    #[cfg(test)]
    pub const ALL: [DatabaseKind; 23] = [
        DatabaseKind::Postgres,
        DatabaseKind::Mysql,
        DatabaseKind::Sqlite,
        DatabaseKind::Mssql,
        DatabaseKind::Clickhouse,
        DatabaseKind::Mongodb,
        DatabaseKind::Redis,
        DatabaseKind::Oracle,
        DatabaseKind::Cassandra,
        DatabaseKind::Duckdb,
        DatabaseKind::Odbc,
        DatabaseKind::Elasticsearch,
        DatabaseKind::Influxdb,
        DatabaseKind::SqliteHttp,
        DatabaseKind::Dynamodb,
        DatabaseKind::Athena,
        DatabaseKind::Bigquery,
        DatabaseKind::Snowflake,
        DatabaseKind::S3,
        DatabaseKind::Jdbc,
        DatabaseKind::Workspace,
        DatabaseKind::Spacetimedb,
        DatabaseKind::Convex,
    ];

    pub fn capabilities(self) -> Capabilities {
        match self {
            DatabaseKind::Jdbc => Capabilities {
                query_builder: true,
                databases: false,
                schemas: true,
                views: true,
                bind_parameters: true,
                query_cancel: true,
                read_only_mode: false,
                insert_sql: true,
                ssl: false,
                ssh: false,
                ..NONE
            },
            DatabaseKind::Workspace => Capabilities {
                query_builder: true,
                databases: false,
                schemas: true,
                read_only_mode: false,
                query_cancel: true,
                ssl: false,
                ssh: false,
                ..NONE
            },
            DatabaseKind::Spacetimedb => Capabilities {
                query_builder: true,
                databases: false,
                schemas: false,
                read_only_mode: false,
                ssl: false,
                ssh: false,
                dashboard_parallelism: 1,
                ..NONE
            },
            DatabaseKind::Convex => Capabilities {
                databases: false,
                schemas: false,
                row_edit: true,
                ddl: true,
                indexes: true,
                read_only_mode: true,
                ssl: false,
                ssh: false,
                dashboard_parallelism: 2,
                query_language: "json",
                query_label: "Convex",
                sort: "creation_time",
                filter_hint: "Feldvergleich als JSON, z. B. {\"status\": \"active\"}",
                ..NONE
            },
            DatabaseKind::Postgres => Capabilities {
                multi_target_schemas: true,
                health_advisor: true,
                backup: true,
                query_stats: true,
                debugger: true,
                query_cancel: true,
                object_admin: true,
                bind_parameters: true,
                server_output: true,
                used_by: true,
                scheduler_jobs: true,
                read_only_mode: true,
                csv_import: true,
                column_search: true,
                source_search: true,
                schema_snapshot: true,
                full_table_export: true,
                data_compare: true,
                schema_object_copy: true,
                migration_script: true,
                procedures: true,
                compile_objects: true,
                materialized_views: true,
                extensions: true,
                roles: true,
                privileges: true,
                sequences: true,
                enums: true,
                rls: true,
                proxy_user: true,
                partitions: true,
                replication: true,
                sessions: true,
                locks: true,
                live_monitor: true,
                transactions: true,
                table_transactions: true,
                row_edit: true,
                explain_analyze: true,
                table_template: POSTGRES_TEMPLATE,
                ..SQL_COMMON
            },
            DatabaseKind::Mysql => Capabilities {
                query_cancel: true,
                server_output: true,
                read_only_mode: true,
                live_monitor: true,
                backup: true,
                query_stats: true,
                sessions: true,
                transactions: true,
                table_transactions: true,
                row_edit: true,
                data_compare: true,
                schema_snapshot: true,
                explain_analyze: true,
                database_is_schema: true,
                locks: true,
                partitions: true,
                column_search: true,
                source_search: true,
                scheduler_jobs: true,
                table_template: MYSQL_TEMPLATE,
                terms: Terms {
                    schema: "Datenbank",
                    ..TERMS
                },
                ..SQL_COMMON
            },
            DatabaseKind::Sqlite => Capabilities {
                backup: true,
                read_only_mode: true,
                query_cancel: true,
                databases: false,
                ssl: false,
                ssh: false,
                functions: false,
                transactions: true,
                table_transactions: false,
                row_edit: true,
                data_compare: true,
                schema_snapshot: true,
                table_template: SQLITE_TEMPLATE,
                ..SQL_COMMON
            },
            DatabaseKind::Duckdb => Capabilities {
                query_cancel: true,
                test_data: false,
                sequences: true,
                transactions: true,
                row_edit: true,
                databases: false,
                ssl: false,
                ssh: false,
                functions: false,
                triggers: false,
                explain_analyze: true,
                table_template: DUCKDB_TEMPLATE,
                ..SQL_COMMON
            },
            DatabaseKind::Mssql => Capabilities {
                server_output: true,
                backup: true,
                query_stats: true,
                proxy_user: true,
                sessions: true,
                sequences: true,
                transactions: true,
                table_transactions: true,
                row_edit: true,
                data_compare: true,
                schema_snapshot: true,
                synonyms: true,
                locks: true,
                table_template: MSSQL_TEMPLATE,
                ..SQL_COMMON
            },
            DatabaseKind::Clickhouse => Capabilities {
                query_builder: true,
                multi_target_query: true,
                query_cancel: true,
                dashboard_parallelism: 2,
                csv_import: true,
                table_copy: true,
                query_stats: true,
                ssl: false,
                views: true,
                view_editor: true,
                functions: true,
                ddl: true,
                alter_columns: true,
                explain: true,
                overview: true,
                table_script: true,
                explain_analyze: true,
                insert_sql: true,
                database_is_schema: true,
                table_template: CLICKHOUSE_TEMPLATE,
                terms: Terms {
                    primary_key: "Sortierschlüssel",
                    ..TERMS
                },
                ..NONE
            },
            DatabaseKind::Oracle => Capabilities {
                query_cancel: true,
                column_search: true,
                source_search: true,
                principals: true,
                server_info: true,
                locks: true,
                data_compare: true,
                query_stats: true,
                object_grants: true,
                proxy_user: true,
                bind_parameters: true,
                schema_object_copy: true,
                databases: false,
                ssl: false,
                procedures: true,
                compile_objects: true,
                invalid_objects: true,
                object_times: true,
                debugger: true,
                server_output: true,
                used_by: true,
                synonyms: true,
                scheduler_jobs: true,
                sequences: true,
                sessions: true,
                transactions: true,
                table_transactions: true,
                row_edit: true,
                schema_snapshot: true,
                explain_analyze: true,
                packages: true,
                table_template: ORACLE_TEMPLATE,
                ..SQL_COMMON
            },
            DatabaseKind::Cassandra => Capabilities {
                databases: false,
                server_output: true,
                ssl: false,
                indexes: true,
                ddl: true,
                alter_columns: true,
                insert_sql: true,
                table_template: CASSANDRA_TEMPLATE,
                terms: Terms {
                    schema: "Keyspace",
                    ..TERMS
                },
                query_label: "CQL",
                query_language: "cql",
                filter_hint: "CQL WHERE-Ausdruck (Partition Key, ALLOW FILTERING wird ergänzt)",
                ..NONE
            },
            DatabaseKind::Mongodb => Capabilities {
                csv_import: true,
                full_table_export: true,
                import_conflicts: true,
                test_data: true,
                backup: true,
                ssl: false,
                indexes: true,
                ddl: true,
                database_is_schema: true,
                query_label: "MongoDB",
                terms: Terms {
                    schema: "Datenbank",
                    table: "Collection",
                    tables: "Collections",
                    row: "Dokument",
                    rows: "Dokumente",
                    column: "Feld",
                    columns: "Felder",
                    ..TERMS
                },
                query_language: "json",
                filter_hint: "MongoDB-Filter als JSON, z. B. {\"status\": \"active\"}",
                ..NONE
            },
            DatabaseKind::Redis => Capabilities {
                backup: true,
                schemas: false,
                ssl: false,
                query_language: "redis",
                query_label: "Redis",
                terms: Terms {
                    table: "Keys",
                    tables: "Keys",
                    row: "Key",
                    rows: "Keys",
                    column: "Feld",
                    columns: "Felder",
                    primary_key: "eindeutig",
                    ..TERMS
                },
                filter_hint: "Key-Pattern, z. B. user:*",
                ..NONE
            },
            DatabaseKind::Odbc => Capabilities {
                query_builder: true,
                server_output: true,
                databases: false,
                views: true,
                ddl: true,
                ssl: false,
                insert_sql: true,
                table_template: ODBC_TEMPLATE,
                ..NONE
            },
            DatabaseKind::Elasticsearch => Capabilities {
                query_builder: true,
                server_output: true,
                databases: false,
                query_label: "Elasticsearch",
                sort: "keyword",
                terms: Terms {
                    database: "Cluster",
                    schema: "Art",
                    table: "Index",
                    tables: "Indizes",
                    row: "Dokument",
                    rows: "Dokumente",
                    column: "Feld",
                    columns: "Felder",
                    primary_key: "Primärschlüssel",
                },
                filter_hint: "SQL-Bedingung, Lucene-Query (status:active AND age:>21) oder Query-DSL als JSON",
                ..NONE
            },
            DatabaseKind::Influxdb => Capabilities {
                server_output: true,
                schemas: false,
                query_label: "InfluxDB",
                terms: Terms {
                    database: "Bucket",
                    schema: "Bucket",
                    table: "Measurement",
                    tables: "Measurements",
                    row: "Punkt",
                    rows: "Punkte",
                    column: "Feld",
                    columns: "Felder",
                    primary_key: "Primärschlüssel",
                },
                filter_hint: "SQL-Bedingung auf Tags und Felder, z. B. \"host\" = 'a' AND \"usage\" > 50",
                ..NONE
            },
            DatabaseKind::SqliteHttp => Capabilities {
                ssl: false,
                ssh: false,
                view_editor: false,
                functions: false,
                constraints: false,
                overview: false,
                row_edit: true,
                table_copy: false,
                csv_import: false,
                import_conflicts: false,
                table_template: SQLITE_TEMPLATE,
                ..SQL_COMMON
            },
            DatabaseKind::S3 => Capabilities {
                databases: false,
                schemas: false,
                ssl: false,
                ssh: false,
                sql_filter: false,
                read_only_mode: true,
                object_storage: true,
                query_label: "S3 Select",
                terms: Terms {
                    table: "Bucket",
                    tables: "Buckets",
                    row: "Objekt",
                    rows: "Objekte",
                    column: "Feld",
                    columns: "Felder",
                    ..TERMS
                },
                filter_hint: "Schlüssel-Präfix, z. B. logs/2026/",
                ..NONE
            },
            DatabaseKind::Dynamodb => Capabilities {
                databases: false,
                schemas: false,
                ssl: false,
                ssh: false,
                indexes: true,
                transactions: true,
                row_edit: true,
                query_label: "PartiQL",
                sort: "none",
                terms: Terms {
                    database: "Region",
                    schema: "Region",
                    row: "Item",
                    rows: "Items",
                    column: "Attribut",
                    columns: "Attribute",
                    ..TERMS
                },
                filter_hint: "PartiQL-WHERE-Ausdruck, z. B. \"status\" = 'aktiv'",
                ..NONE
            },
            DatabaseKind::Athena => Capabilities {
                query_builder: true,
                ssl: false,
                ssh: false,
                query_cancel: true,
                server_output: true,
                query_label: "Trino-SQL",
                terms: Terms {
                    database: "Katalog",
                    schema: "Datenbank",
                    ..TERMS
                },
                filter_hint: "SQL-WHERE-Ausdruck (Trino), z. B. \"dt\" = '2026-01-01'",
                ..NONE
            },
            DatabaseKind::Bigquery | DatabaseKind::Snowflake => Capabilities {
                query_builder: true,
                databases: self == DatabaseKind::Snowflake,
                proxy_user: self == DatabaseKind::Snowflake,
                server_output: self == DatabaseKind::Bigquery,
                views: true,
                explain: true,
                explain_analyze: self == DatabaseKind::Bigquery,
                insert_sql: true,
                query_cancel: true,
                ssl: false,
                ssh: false,
                terms: if self == DatabaseKind::Bigquery {
                    Terms {
                        database: "Projekt",
                        schema: "Dataset",
                        ..TERMS
                    }
                } else {
                    TERMS
                },
                ..NONE
            },
        }
    }

    pub fn url_schemes(self) -> &'static [&'static str] {
        match self {
            DatabaseKind::Postgres => &["postgresql", "postgres"],
            DatabaseKind::Mysql => &["mysql", "mariadb"],
            DatabaseKind::Sqlite => &["sqlite", "file"],
            DatabaseKind::Mssql => &["mssql", "sqlserver"],
            DatabaseKind::Clickhouse => &["clickhouse", "http", "https"],
            DatabaseKind::Mongodb => &["mongodb", "mongodb+srv"],
            DatabaseKind::Redis => &["redis", "rediss", "valkey"],
            DatabaseKind::Oracle => &["oracle"],
            DatabaseKind::Cassandra => &["cassandra", "scylla"],
            DatabaseKind::Duckdb => &["duckdb"],
            DatabaseKind::Odbc => &["odbc"],
            DatabaseKind::Elasticsearch => &["elasticsearch", "opensearch", "https", "http"],
            DatabaseKind::Influxdb => &["influxdb", "https", "http"],
            DatabaseKind::SqliteHttp => &["libsql", "d1"],
            DatabaseKind::Dynamodb => &["dynamodb"],
            DatabaseKind::Athena => &["athena"],
            DatabaseKind::Bigquery => &["bigquery"],
            DatabaseKind::Snowflake => &["snowflake"],
            DatabaseKind::S3 => &["s3"],
            DatabaseKind::Jdbc => &["jdbc"],
            DatabaseKind::Workspace => &["workspace"],
            DatabaseKind::Spacetimedb => &["spacetimedb"],
            DatabaseKind::Convex => &["convex"],
        }
    }

    pub fn is_file_based(self) -> bool {
        matches!(self, DatabaseKind::Sqlite | DatabaseKind::Duckdb)
    }
}

#[derive(Debug, Clone, Copy, Serialize)]
#[serde(rename_all = "snake_case", tag = "type")]
pub enum Driver {
    Builtin,
    RuntimeLibrary { library: &'static str },
    Odbc { driver: &'static str },
    CargoFeature { feature: &'static str },
}

#[derive(Debug, Clone, Serialize)]
pub struct InstallHint {
    pub os: &'static str,
    pub command: &'static str,
    pub url: &'static str,
}

#[derive(Debug, Clone, Serialize)]
pub struct DriverStatus {
    pub available: bool,
    pub detail: String,
    pub install: Vec<InstallHint>,
    pub install_command: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct ProviderInfo {
    pub id: &'static str,
    pub name: &'static str,
    pub group: &'static str,
    pub kind: DatabaseKind,
    pub default_port: Option<u16>,
    pub file_based: bool,
    pub url_schemes: &'static [&'static str],
    pub placeholder: &'static str,
    pub hint: &'static str,
    pub hosts: &'static [&'static str],
    pub driver: Driver,
    pub capabilities: Capabilities,
    pub driver_status: DriverStatus,
}

struct Provider {
    id: &'static str,
    name: &'static str,
    group: &'static str,
    kind: DatabaseKind,
    port: Option<u16>,
    placeholder: &'static str,
    hint: &'static str,
    hosts: &'static [&'static str],
    driver: Driver,
}

const fn pg(
    id: &'static str,
    name: &'static str,
    port: u16,
    placeholder: &'static str,
    hint: &'static str,
    hosts: &'static [&'static str],
) -> Provider {
    Provider {
        id,
        name,
        group: "PostgreSQL-kompatibel",
        kind: DatabaseKind::Postgres,
        port: Some(port),
        placeholder,
        hint,
        hosts,
        driver: Driver::Builtin,
    }
}

const fn my(
    id: &'static str,
    name: &'static str,
    port: u16,
    placeholder: &'static str,
    hint: &'static str,
    hosts: &'static [&'static str],
) -> Provider {
    Provider {
        id,
        name,
        group: "MySQL-kompatibel",
        kind: DatabaseKind::Mysql,
        port: Some(port),
        placeholder,
        hint,
        hosts,
        driver: Driver::Builtin,
    }
}

const fn odbc(
    id: &'static str,
    name: &'static str,
    port: Option<u16>,
    driver: &'static str,
    placeholder: &'static str,
    hint: &'static str,
) -> Provider {
    Provider {
        id,
        name,
        group: "ODBC",
        kind: DatabaseKind::Odbc,
        port,
        placeholder,
        hint,
        hosts: &[],
        driver: Driver::Odbc { driver },
    }
}

const PROVIDERS: &[Provider] = &[
    Provider { id: "jdbc", name: "JDBC", group: "Weitere Treiber", kind: DatabaseKind::Jdbc, port: None, placeholder: "jdbc:l8db:profil-id", hint: "JDBC-Profil unter Treiber anlegen. Benötigt JDK 17 oder neuer und den JDBC-Treiber des Herstellers.", hosts: &[], driver: Driver::RuntimeLibrary { library: "JDK 17+ und JDBC-JAR" } },
    Provider { id: "workspace", name: "Team-Workspace", group: "Team", kind: DatabaseKind::Workspace, port: None, placeholder: "workspace://profil-id/verbindung-id", hint: "Gemeinsame Verbindung über Workspaces öffnen. Rechte und Zugangsdaten verwaltet der Workspace-Server.", hosts: &[], driver: Driver::Builtin },
    Provider { id: "convex", name: "Convex", group: "Echtzeit", kind: DatabaseKind::Convex, port: None, placeholder: "convex://profil-id/projekt-id/deployment", hint: "Convex-Deployments über das Convex-Studio öffnen. Zugang verwaltet das Convex-Profil.", hosts: &[], driver: Driver::Builtin },
    Provider { id: "spacetimedb", name: "SpacetimeDB", group: "Echtzeit", kind: DatabaseKind::Spacetimedb, port: None, placeholder: "spacetimedb://token:identity-token@maincloud.spacetimedb.com/datenbank", hint: "Identity-Token im Passwortfeld. Lokal: spacetimedb://token:identity-token@127.0.0.1:3000/db?tls=false. SQL-Abfragen sind schreibgeschützt; Änderungen über bestätigte Reducer.", hosts: &[".spacetimedb.com"], driver: Driver::Builtin },
    pg("postgres", "PostgreSQL", 5432, "postgresql://postgres:password@localhost:5432/postgres", "Lokaler Server oder eigener Host. Alle Funktionen des SQL-Arbeitsplatzes verfügbar.", &["localhost", "127.0.0.1"]),
    pg("supabase", "Supabase", 5432, "postgresql://postgres:password@db.project.supabase.co:5432/postgres", "Direkte URL aus Connect. In IPv4-Netzen eignet sich der Session Pooler auf Port 5432.", &[".supabase.co", ".supabase.com"]),
    pg("neon", "Neon", 5432, "postgresql://user:password@ep-project.eu-central-1.aws.neon.tech/neondb?sslmode=require", "URL aus dem Connect-Dialog des Branches. SSL und URL-Parameter bleiben erhalten.", &[".neon.tech"]),
    pg("cockroachdb", "CockroachDB", 26257, "postgresql://root@localhost:26257/defaultdb?sslmode=disable", "PostgreSQL-Wire-Protokoll. Ohne Publikationen, Proxy-Benutzer, Extensions und Zeilenbearbeitung.", &[".cockroachlabs.cloud"]),
    pg("redshift", "Amazon Redshift", 5439, "postgresql://awsuser:password@cluster.region.redshift.amazonaws.com:5439/dev", "Redshift spricht PostgreSQL 8.x. Einige Katalogabfragen liefern reduzierte Daten.", &[".redshift.amazonaws.com", ".redshift-serverless.amazonaws.com", ".redshift.amazonaws.com.cn"]),
    pg("timescale", "TimescaleDB", 5432, "postgresql://tsdbadmin:password@service.tsdb.cloud.timescale.com:5432/tsdb?sslmode=require", "PostgreSQL mit Hypertables als Tabellen. Komprimierte Chunks sind nur lesbar.", &[".timescale.com"]),
    pg("yugabyte", "YugabyteDB", 5433, "postgresql://yugabyte:yugabyte@localhost:5433/yugabyte", "YSQL-API über das PostgreSQL-Protokoll.", &[".yugabyte.cloud"]),
    pg("alloydb", "AlloyDB", 5432, "postgresql://postgres:password@10.0.0.2:5432/postgres", "Google AlloyDB über den Auth Proxy oder eine private IP.", &[]),
    pg("materialize", "Materialize", 6875, "postgresql://materialize@localhost:6875/materialize", "Streaming-SQL über das PostgreSQL-Protokoll.", &[".materialize.cloud"]),
    pg("cratedb", "CrateDB", 5432, "postgresql://crate@localhost:5432/doc", "PostgreSQL-Wire-Protokoll mit eigenem Katalog.", &[".cratedb.net"]),
    pg("questdb", "QuestDB", 8812, "postgresql://admin:quest@localhost:8812/qdb", "Zeitreihen-Datenbank über das PostgreSQL-Protokoll auf Port 8812.", &[]),
    pg("greenplum", "Greenplum", 5432, "postgresql://gpadmin:password@localhost:5432/gpadmin", "MPP-Datenbank auf PostgreSQL-Basis.", &[]),
    pg("cloud-postgres", "Cloud Postgres", 5432, "postgresql://user:password@db.example.com:5432/app?sslmode=require", "RDS, Railway, Render, Fly, Heroku und weitere Anbieter mit externem Endpunkt.", &[".rds.amazonaws.com", ".railway.app", ".render.com", ".fly.dev", ".herokuapp.com"]),
    my("mysql", "MySQL", 3306, "mysql://root:password@localhost:3306/mysql", "MySQL 5.7 und 8.x. Schemas entsprechen den Datenbanken.", &["localhost", "127.0.0.1"]),
    my("mariadb", "MariaDB", 3306, "mysql://root:password@localhost:3306/mysql", "MariaDB über das MySQL-Protokoll.", &[".mariadb.com"]),
    my("tidb", "TiDB", 4000, "mysql://root@localhost:4000/test", "TiDB Serverless und Self-Hosted über das MySQL-Protokoll.", &[".tidbcloud.com"]),
    my("planetscale", "PlanetScale", 3306, "mysql://user:password@aws.connect.psdb.cloud:3306/db?ssl-mode=required", "TLS ist Pflicht. Nutze die URL aus den Verbindungseinstellungen.", &[".psdb.cloud"]),
    my("singlestore", "SingleStore", 3306, "mysql://admin:password@svc.singlestore.com:3306/db", "SingleStore Helios und Self-Managed über das MySQL-Protokoll.", &[".singlestore.com"]),
    my("aurora-mysql", "Aurora MySQL", 3306, "mysql://admin:password@cluster.cluster-id.region.rds.amazonaws.com:3306/db", "Amazon Aurora mit MySQL-Kompatibilität.", &[]),
    my("vitess", "Vitess", 15306, "mysql://user@localhost:15306/keyspace", "Vitess VTGate über das MySQL-Protokoll.", &[]),
    my("doris", "Apache Doris", 9030, "mysql://root@localhost:9030/demo", "Doris und StarRocks über den MySQL-Port des Frontends.", &[]),
    my("oceanbase", "OceanBase", 2881, "mysql://root@localhost:2881/test", "OceanBase im MySQL-Modus.", &[]),
    Provider { id: "sqlite", name: "SQLite", group: "Dateibasiert", kind: DatabaseKind::Sqlite, port: None, placeholder: "/Users/name/daten/app.db", hint: "Pfad zu einer SQLite-Datei oder :memory:. Eingebetteter Treiber, keine Installation nötig.", hosts: &[], driver: Driver::Builtin },
    Provider { id: "libsql", name: "libSQL / Turso (lokal)", group: "Dateibasiert", kind: DatabaseKind::Sqlite, port: None, placeholder: "/Users/name/daten/local.db", hint: "Lokale libSQL-Dateien sind SQLite-kompatibel.", hosts: &[], driver: Driver::Builtin },
    Provider { id: "duckdb", name: "DuckDB", group: "Dateibasiert", kind: DatabaseKind::Duckdb, port: None, placeholder: "/Users/name/daten/analytics.duckdb", hint: "Analytische Datei-Datenbank, eingebettet. Öffnet auch CSV- und Parquet-Dateien.", hosts: &[], driver: Driver::CargoFeature { feature: "duckdb" } },
    Provider { id: "turso", name: "libSQL / Turso (remote)", group: "SQLite über HTTP", kind: DatabaseKind::SqliteHttp, port: None, placeholder: "libsql://token:AUTH_TOKEN@datenbank-org.turso.io", hint: "HTTP-Pipeline-API von libSQL/sqld. Auth-Token als Passwort; ?tls=false für lokale sqld-Server auf Port 8080.", hosts: &[".turso.io"], driver: Driver::Builtin },
    Provider { id: "d1", name: "Cloudflare D1", group: "SQLite über HTTP", kind: DatabaseKind::SqliteHttp, port: None, placeholder: "d1://ACCOUNT_ID:API_TOKEN@api.cloudflare.com/datenbank", hint: "Cloudflare-API mit Account-ID als Benutzer und API-Token (D1 Edit) als Passwort. Datenbank per Name oder UUID.", hosts: &["api.cloudflare.com"], driver: Driver::Builtin },
    Provider { id: "mssql", name: "SQL Server", group: "Microsoft", kind: DatabaseKind::Mssql, port: Some(1433), placeholder: "mssql://sa:Password1@localhost:1433/master?encrypt=false", hint: "TDS-Protokoll. Parameter: encrypt=true|false, trust_server_certificate=true.", hosts: &["localhost", "127.0.0.1"], driver: Driver::Builtin },
    Provider { id: "azure-sql", name: "Azure SQL", group: "Microsoft", kind: DatabaseKind::Mssql, port: Some(1433), placeholder: "mssql://user:password@server.database.windows.net:1433/db?encrypt=true", hint: "Azure erfordert Verschlüsselung. Login im Format user oder user@server.", hosts: &[".database.windows.net"], driver: Driver::Builtin },
    Provider { id: "clickhouse", name: "ClickHouse", group: "Analytisch", kind: DatabaseKind::Clickhouse, port: Some(8123), placeholder: "clickhouse://default:password@localhost:8123/default", hint: "HTTP-Schnittstelle auf Port 8123 (8443 mit ?secure=1).", hosts: &[".clickhouse.cloud"], driver: Driver::Builtin },
    Provider { id: "influxdb", name: "InfluxDB", group: "Analytisch", kind: DatabaseKind::Influxdb, port: Some(8086), placeholder: "influxdb://token:API_TOKEN@localhost:8086/bucket?org=meine-org", hint: "Token als Passwort. v2 (Flux/InfluxQL, Port 8086) und v3 (SQL/InfluxQL, Port 8181) werden erkannt, ?version=2|3 erzwingt. Zeitraum der Tabellenansicht mit ?range=7d (Standard 1h, all für alles).", hosts: &[".influxdata.com"], driver: Driver::Builtin },
    Provider { id: "elasticsearch", name: "Elasticsearch", group: "Suche", kind: DatabaseKind::Elasticsearch, port: Some(9200), placeholder: "elasticsearch://elastic:password@localhost:9200", hint: "Indizes erscheinen als Tabellen. Basic-Auth, API-Key (Benutzer apikey) oder ohne Anmeldung. Queries als SQL oder Dev-Tools-Request, z. B. GET index/_search {…}. HTTPS mit ?tls=true.", hosts: &[".elastic-cloud.com", ".found.io", ".elastic.cloud"], driver: Driver::Builtin },
    Provider { id: "opensearch", name: "OpenSearch", group: "Suche", kind: DatabaseKind::Elasticsearch, port: Some(9200), placeholder: "opensearch://admin:password@localhost:9200?sslmode=require", hint: "OpenSearch mit SQL-Plugin oder Dev-Tools-Requests. sslmode=require akzeptiert selbstsignierte Zertifikate.", hosts: &[".es.amazonaws.com", ".aoss.amazonaws.com"], driver: Driver::Builtin },
    Provider { id: "bigquery", name: "Google BigQuery", group: "Analytisch", kind: DatabaseKind::Bigquery, port: None, placeholder: "bigquery://my-project/my_dataset?location=EU", hint: "REST API v2. Anmeldung per Application Default Credentials (gcloud auth application-default login), Service-Account-JSON oder Zugriffstoken. Datasets erscheinen als Schemas.", hosts: &[], driver: Driver::Builtin },
    Provider { id: "snowflake", name: "Snowflake", group: "Analytisch", kind: DatabaseKind::Snowflake, port: None, placeholder: "snowflake://USER@myorg-account/DB/PUBLIC?warehouse=COMPUTE_WH&role=ANALYST", hint: "SQL API v2 mit Key-Pair (JWT), Programmatic Access Token oder OAuth. Rolle und Warehouse lassen sich wechseln.", hosts: &[".snowflakecomputing.com"], driver: Driver::Builtin },
    Provider { id: "mongodb", name: "MongoDB", group: "NoSQL", kind: DatabaseKind::Mongodb, port: Some(27017), placeholder: "mongodb://user:password@localhost:27017/app?authSource=admin", hint: "Collections erscheinen als Tabellen. Filter und Queries sind JSON-Dokumente.", hosts: &["localhost", "127.0.0.1"], driver: Driver::Builtin },
    Provider { id: "atlas", name: "MongoDB Atlas", group: "NoSQL", kind: DatabaseKind::Mongodb, port: None, placeholder: "mongodb+srv://user:password@cluster0.abcde.mongodb.net/app", hint: "SRV-URL aus dem Atlas-Connect-Dialog.", hosts: &[".mongodb.net"], driver: Driver::Builtin },
    Provider { id: "documentdb", name: "Amazon DocumentDB", group: "NoSQL", kind: DatabaseKind::Mongodb, port: Some(27017), placeholder: "mongodb://user:password@cluster.region.docdb.amazonaws.com:27017/app?tls=true&retryWrites=false", hint: "MongoDB-API. retryWrites=false ist erforderlich.", hosts: &[".docdb.amazonaws.com"], driver: Driver::Builtin },
    Provider { id: "cosmosdb-mongo", name: "Azure Cosmos DB (Mongo)", group: "NoSQL", kind: DatabaseKind::Mongodb, port: Some(10255), placeholder: "mongodb://account:key@account.mongo.cosmos.azure.com:10255/?ssl=true", hint: "MongoDB-API von Cosmos DB.", hosts: &[".mongo.cosmos.azure.com"], driver: Driver::Builtin },
    Provider { id: "ferretdb", name: "FerretDB", group: "NoSQL", kind: DatabaseKind::Mongodb, port: Some(27017), placeholder: "mongodb://user:password@localhost:27017/app", hint: "MongoDB-kompatibles Frontend auf PostgreSQL.", hosts: &[], driver: Driver::Builtin },
    Provider { id: "redis", name: "Redis", group: "Key-Value", kind: DatabaseKind::Redis, port: Some(6379), placeholder: "redis://default:password@localhost:6379/0", hint: "Keys erscheinen als Tabelle. Queries sind Redis-Befehle, z. B. HGETALL user:1.", hosts: &["localhost", "127.0.0.1"], driver: Driver::Builtin },
    Provider { id: "valkey", name: "Valkey", group: "Key-Value", kind: DatabaseKind::Redis, port: Some(6379), placeholder: "redis://localhost:6379/0", hint: "Redis-kompatibler Fork.", hosts: &[], driver: Driver::Builtin },
    Provider { id: "keydb", name: "KeyDB", group: "Key-Value", kind: DatabaseKind::Redis, port: Some(6379), placeholder: "redis://localhost:6379/0", hint: "Redis-kompatibel.", hosts: &[], driver: Driver::Builtin },
    Provider { id: "dragonfly", name: "Dragonfly", group: "Key-Value", kind: DatabaseKind::Redis, port: Some(6379), placeholder: "redis://localhost:6379/0", hint: "Redis-kompatibel.", hosts: &[], driver: Driver::Builtin },
    Provider { id: "oracle", name: "Oracle Database", group: "Enterprise", kind: DatabaseKind::Oracle, port: Some(1521), placeholder: "oracle://system:password@localhost:1521/FREEPDB1", hint: "Benötigt den Oracle Instant Client (wird zur Laufzeit geladen). Schemas entsprechen Benutzern.", hosts: &["localhost", "127.0.0.1"], driver: Driver::RuntimeLibrary { library: "Oracle Instant Client" } },
    Provider { id: "cassandra", name: "Apache Cassandra", group: "Wide-Column", kind: DatabaseKind::Cassandra, port: Some(9042), placeholder: "cassandra://cassandra:cassandra@localhost:9042/keyspace", hint: "CQL über das native Protokoll. Keyspaces erscheinen als Schemas.", hosts: &["localhost", "127.0.0.1"], driver: Driver::Builtin },
    Provider { id: "scylladb", name: "ScyllaDB", group: "Wide-Column", kind: DatabaseKind::Cassandra, port: Some(9042), placeholder: "cassandra://scylla:password@node.clusters.scylla.cloud:9042/keyspace", hint: "Cassandra-kompatibel.", hosts: &[".scylla.cloud"], driver: Driver::Builtin },
    Provider { id: "dynamodb", name: "Amazon DynamoDB", group: "AWS", kind: DatabaseKind::Dynamodb, port: None, placeholder: "dynamodb://eu-central-1?profile=default", hint: "Host ist die Region. Zugang über Access Key (Benutzer/Passwort), AWS-Profil (?profile=) oder Umgebung. Tabellen per Scan, Queries in PartiQL.", hosts: &[], driver: Driver::Builtin },
    Provider { id: "dynamodb-local", name: "DynamoDB Local / LocalStack", group: "AWS", kind: DatabaseKind::Dynamodb, port: None, placeholder: "dynamodb://local:local@us-east-1?endpoint=http%3A%2F%2Flocalhost%3A8000", hint: "Eigener Endpunkt über ?endpoint=. Beliebige Schlüssel genügen.", hosts: &[], driver: Driver::Builtin },
    Provider { id: "minio", name: "MinIO", group: "Objektspeicher", kind: DatabaseKind::S3, port: None, placeholder: "s3://minioadmin:minioadmin@us-east-1?endpoint=http%3A%2F%2Flocalhost%3A9000", hint: "S3-API von MinIO (Path-Style). Access Key als Benutzer, Secret Key als Passwort, Endpunkt über ?endpoint=. Buckets erscheinen in der Seitenleiste.", hosts: &[], driver: Driver::Builtin },
    Provider { id: "s3", name: "Amazon S3", group: "Objektspeicher", kind: DatabaseKind::S3, port: None, placeholder: "s3://eu-central-1?profile=default", hint: "Host ist die Region. Zugang über Access Key (s3://KEY:SECRET@region, mit Session-Token s3://KEY:SECRET:TOKEN@region), AWS-Profil (?profile=) oder Umgebung. Optional Pfad = fester Bucket, ?path_style=true für Path-Style.", hosts: &[".amazonaws.com"], driver: Driver::Builtin },
    Provider { id: "r2", name: "Cloudflare R2", group: "Objektspeicher", kind: DatabaseKind::S3, port: None, placeholder: "s3://ACCESS_KEY:SECRET_KEY@us-east-1?endpoint=https%3A%2F%2FACCOUNT_ID.r2.cloudflarestorage.com", hint: "S3-kompatible API von R2 (Region us-east-1 entspricht auto).", hosts: &[".r2.cloudflarestorage.com"], driver: Driver::Builtin },
    Provider { id: "gcs-s3", name: "Google Cloud Storage (S3)", group: "Objektspeicher", kind: DatabaseKind::S3, port: None, placeholder: "s3://HMAC_KEY:HMAC_SECRET@us-east-1?endpoint=https%3A%2F%2Fstorage.googleapis.com", hint: "XML-API mit HMAC-Schlüsseln (Interoperabilität).", hosts: &["storage.googleapis.com"], driver: Driver::Builtin },
    Provider { id: "b2", name: "Backblaze B2", group: "Objektspeicher", kind: DatabaseKind::S3, port: None, placeholder: "s3://KEY_ID:APP_KEY@us-west-004?endpoint=https%3A%2F%2Fs3.us-west-004.backblazeb2.com", hint: "S3-kompatible API von B2.", hosts: &[".backblazeb2.com"], driver: Driver::Builtin },
    Provider { id: "spaces", name: "DigitalOcean Spaces", group: "Objektspeicher", kind: DatabaseKind::S3, port: None, placeholder: "s3://KEY:SECRET@fra1?endpoint=https%3A%2F%2Ffra1.digitaloceanspaces.com", hint: "S3-kompatible API von Spaces.", hosts: &[".digitaloceanspaces.com"], driver: Driver::Builtin },
    Provider { id: "s3-compatible", name: "S3-kompatibel", group: "Objektspeicher", kind: DatabaseKind::S3, port: None, placeholder: "s3://KEY:SECRET@us-east-1?endpoint=https%3A%2F%2Fs3.example.com", hint: "Ceph RGW, Wasabi, Garage, SeaweedFS, LocalStack und andere S3-APIs.", hosts: &[], driver: Driver::Builtin },
    Provider { id: "athena", name: "Amazon Athena", group: "AWS", kind: DatabaseKind::Athena, port: None, placeholder: "athena://eu-central-1/AwsDataCatalog?profile=default&workgroup=primary", hint: "Nativ über die Athena-API. Host ist die Region, Pfad der Katalog. Optional ?output=s3://bucket/pfad/ und ?schema=default.", hosts: &[], driver: Driver::Builtin },
    odbc("odbc", "ODBC (generisch)", None, "", "odbc://?Driver=Name&Server=host&Database=db&UID=user&PWD=pass", "Beliebiger installierter ODBC-Treiber. Die Query-Parameter bilden den Connection String."),
    odbc("db2", "IBM Db2", Some(50000), "IBM DB2 ODBC DRIVER", "odbc://db2inst1:password@localhost:50000/SAMPLE?Driver=IBM%20DB2%20ODBC%20DRIVER", "Benötigt den IBM Data Server Driver (ODBC)."),
    odbc("ibmi", "IBM i (AS/400)", None, IBMI_DRIVER, "odbc://USER:password@as400.example.com/?Driver=IBM%20i%20Access%20ODBC%20Driver", "Db2 for i über den IBM i Access ODBC Driver. Der Host ist der Systemname, Bibliotheken über ?DBQ=LIB1,LIB2."),
    odbc("firebird", "Firebird", Some(3050), "Firebird/InterBase(r) driver", "odbc://SYSDBA:masterkey@localhost:3050/%2Fdata%2Fdb.fdb?Driver=Firebird%2FInterBase(r)%20driver", "Benötigt den Firebird ODBC-Treiber."),
    odbc("informix", "IBM Informix", Some(9088), "IBM INFORMIX ODBC DRIVER", "odbc://informix:password@localhost:9088/stores?Driver=IBM%20INFORMIX%20ODBC%20DRIVER&Server=ol_informix", "Benötigt das Informix Client SDK."),
    odbc("sybase", "SAP ASE (Sybase)", Some(5000), "Adaptive Server Enterprise", "odbc://sa:password@localhost:5000/master?Driver=Adaptive%20Server%20Enterprise", "Benötigt den SAP ASE ODBC-Treiber."),
    odbc("hana", "SAP HANA", Some(30015), "HDBODBC", "odbc://SYSTEM:password@localhost:30015/?Driver=HDBODBC", "Benötigt den SAP HANA Client (HDBODBC)."),
    odbc("teradata", "Teradata", Some(1025), "Teradata Database ODBC Driver", "odbc://dbc:dbc@localhost:1025/?Driver=Teradata%20Database%20ODBC%20Driver", "Benötigt Teradata Tools and Utilities."),
    odbc("snowflake-odbc", "Snowflake (ODBC)", Some(443), "SnowflakeDSIIDriver", "odbc://user:password@account.snowflakecomputing.com:443/DB?Driver=SnowflakeDSIIDriver&Warehouse=WH&Schema=PUBLIC", "Benötigt den Snowflake ODBC-Treiber."),
    odbc("bigquery-odbc", "Google BigQuery (ODBC)", None, "Simba ODBC Driver for Google BigQuery", "odbc://?Driver=Simba%20ODBC%20Driver%20for%20Google%20BigQuery&Catalog=project&OAuthMechanism=0&KeyFilePath=%2Fpath%2Fkey.json&Email=sa%40project.iam.gserviceaccount.com", "Benötigt den Simba BigQuery ODBC-Treiber."),
    odbc("databricks", "Databricks", Some(443), "Simba Spark ODBC Driver", "odbc://token:dapi...@adb-123.azuredatabricks.net:443/?Driver=Simba%20Spark%20ODBC%20Driver&HTTPPath=%2Fsql%2F1.0%2Fwarehouses%2Fabc&SSL=1&ThriftTransport=2&AuthMech=3", "Benötigt den Databricks (Simba Spark) ODBC-Treiber."),
    odbc("athena-odbc", "Amazon Athena (ODBC)", Some(443), "Simba Athena ODBC Driver", "odbc://?Driver=Simba%20Athena%20ODBC%20Driver&AwsRegion=eu-central-1&S3OutputLocation=s3%3A%2F%2Fbucket%2F&AuthenticationType=IAM%20Credentials&UID=key&PWD=secret", "Benötigt den Athena ODBC-Treiber."),
    odbc("vertica", "Vertica", Some(5433), "Vertica", "odbc://dbadmin:password@localhost:5433/VMart?Driver=Vertica", "Benötigt den Vertica ODBC-Treiber."),
    odbc("exasol", "Exasol", Some(8563), "EXASOL Driver", "odbc://sys:exasol@localhost:8563/?Driver=EXASOL%20Driver&EXAHOST=localhost%3A8563", "Benötigt den Exasol ODBC-Treiber."),
    odbc("trino", "Trino / Presto", Some(8080), "Trino ODBC Driver", "odbc://user@localhost:8080/hive?Driver=Trino%20ODBC%20Driver", "Benötigt den Starburst/Trino ODBC-Treiber."),
    odbc("hive", "Apache Hive / Impala", Some(10000), "Cloudera ODBC Driver for Apache Hive", "odbc://hive@localhost:10000/default?Driver=Cloudera%20ODBC%20Driver%20for%20Apache%20Hive", "Benötigt den Cloudera Hive- oder Impala-ODBC-Treiber."),
    odbc("netezza", "IBM Netezza", Some(5480), "NetezzaSQL", "odbc://admin:password@localhost:5480/SYSTEM?Driver=NetezzaSQL", "Benötigt den Netezza ODBC-Treiber."),
    odbc("access", "Microsoft Access", None, "Microsoft Access Driver (*.mdb, *.accdb)", "odbc://?Driver=Microsoft%20Access%20Driver%20(*.mdb%2C%20*.accdb)&DBQ=C%3A%5Cdaten%5Capp.accdb", "Nur unter Windows mit der Access Database Engine."),
];

fn unixodbc_hints() -> Vec<InstallHint> {
    vec![
        InstallHint {
            os: "macos",
            command: "brew install unixodbc",
            url: "https://www.unixodbc.org",
        },
        InstallHint {
            os: "linux",
            command: "sudo apt install unixodbc unixodbc-dev",
            url: "https://www.unixodbc.org",
        },
        InstallHint {
            os: "windows",
            command: "ODBC-Datenquellen-Administrator ist Teil von Windows",
            url: "https://learn.microsoft.com/sql/odbc/admin/odbc-data-source-administrator",
        },
    ]
}

fn odbc_driver_hints(driver: &'static str) -> Vec<InstallHint> {
    let url = match driver {
        "IBM DB2 ODBC DRIVER" => "https://www.ibm.com/support/pages/db2-odbc-cli-driver-download-and-installation-information",
        IBMI_DRIVER => "https://www.ibm.com/support/pages/ibm-i-access-client-solutions",
        "Firebird/InterBase(r) driver" => "https://firebirdsql.org/en/odbc-driver/",
        "IBM INFORMIX ODBC DRIVER" => "https://www.ibm.com/products/informix/client-sdk",
        "Adaptive Server Enterprise" => "https://help.sap.com/docs/SAP_ASE",
        "HDBODBC" => "https://tools.hana.ondemand.com/#hanatools",
        "Teradata Database ODBC Driver" => "https://downloads.teradata.com/download/connectivity/odbc-driver",
        "SnowflakeDSIIDriver" => "https://docs.snowflake.com/en/developer-guide/odbc/odbc-download",
        "Simba ODBC Driver for Google BigQuery" => "https://cloud.google.com/bigquery/docs/reference/odbc-jdbc-drivers",
        "Simba Spark ODBC Driver" => "https://www.databricks.com/spark/odbc-drivers-download",
        "Simba Athena ODBC Driver" => "https://docs.aws.amazon.com/athena/latest/ug/connect-with-odbc.html",
        "Vertica" => "https://www.vertica.com/download/vertica/client-drivers/",
        "EXASOL Driver" => "https://downloads.exasol.com/clients-and-drivers/odbc",
        "Trino ODBC Driver" => "https://docs.starburst.io/clients/odbc.html",
        "Cloudera ODBC Driver for Apache Hive" => "https://www.cloudera.com/downloads/connectors/hive/odbc.html",
        "NetezzaSQL" => "https://www.ibm.com/docs/en/netezza",
        "Microsoft Access Driver (*.mdb, *.accdb)" => "https://www.microsoft.com/download/details.aspx?id=54920",
        _ => "https://www.unixodbc.org",
    };
    let mut hints = unixodbc_hints();
    hints.push(InstallHint {
        os: "all",
        command: "Treiber des Herstellers installieren und in odbcinst.ini registrieren",
        url,
    });
    hints
}

pub const IBMI_DRIVER: &str = "IBM i Access ODBC Driver";

const IBMI_MACOS_INSTALL: &str = r#"brew install unixodbc && brew tap ibm/iaccess https://public.dhe.ibm.com/software/ibmi/products/odbc/macos/tap/ && { brew trust --cask ibm/iaccess/ibm-iaccess >/dev/null 2>&1 || true; } && brew fetch --cask ibm-iaccess && osascript -e 'on run argv' -e 'do shell script "/usr/sbin/installer -pkg " & quoted form of (item 1 of argv) & " -target /" with prompt "l8db installiert den IBM i Access ODBC Driver." with administrator privileges' -e 'end run' "$(brew --cache --cask ibm-iaccess)""#;

const IBMI_LINUX_INSTALL: &str = "if command -v apt-get >/dev/null; then sudo -n curl -fsSL -o /etc/apt/sources.list.d/ibmi-acs-1.1.0.list https://public.dhe.ibm.com/software/ibmi/products/odbc/debs/dists/1.1.0/ibmi-acs-1.1.0.list && sudo -n apt-get update && sudo -n apt-get install -y ibm-iaccess; elif command -v dnf >/dev/null; then sudo -n curl -fsSL -o /etc/yum.repos.d/ibmi-acs.repo https://public.dhe.ibm.com/software/ibmi/products/odbc/rpms/ibmi-acs.repo && sudo -n dnf install -y --refresh ibm-iaccess; elif command -v zypper >/dev/null; then sudo -n curl -fsSL -o /etc/zypp/repos.d/ibmi-acs.repo https://public.dhe.ibm.com/software/ibmi/products/odbc/rpms/ibmi-acs.repo && sudo -n zypper --non-interactive install ibm-iaccess; else echo 'Kein unterstützter Paketmanager (apt, dnf, zypper) gefunden.' >&2; exit 1; fi";

fn product_install_command(id: &str) -> Option<&'static str> {
    if !cfg!(feature = "odbc") {
        return None;
    }
    match (id, std::env::consts::OS) {
        ("ibmi", "macos") => Some(IBMI_MACOS_INSTALL),
        ("ibmi", "linux") if std::env::consts::ARCH == "x86_64" => Some(IBMI_LINUX_INSTALL),
        _ => None,
    }
}

const ORACLE_MACOS_INTEL_INSTALL: &str = "brew tap InstantClientTap/instantclient && brew trust instantclienttap/instantclient && brew install instantclient-basic";

const ORACLE_MACOS_ARM64_INSTALL: &str = "mkdir -p /tmp/l8db-ic && curl -fL -H \"Cookie: oraclelicense=accept-securebackup-cookie\" -o /tmp/l8db-ic/ic.dmg \"https://download.oracle.com/otn_software/mac/instantclient/instantclient-basic-macos-arm64.dmg\" && hdiutil attach -nobrowse -mountpoint /tmp/l8db-ic/mnt /tmp/l8db-ic/ic.dmg && lib=$(ls /tmp/l8db-ic/mnt/libclntsh.dylib /tmp/l8db-ic/mnt/*/libclntsh.dylib 2>/dev/null | head -1) && [ -n \"$lib\" ] && rm -rf \"$HOME/instantclient_macos_arm64\" && cp -R \"$(dirname \"$lib\")/\" \"$HOME/instantclient_macos_arm64\" && { find \"$HOME/lib\" -maxdepth 1 -type l -lname \"$HOME/Downloads/instantclient_*\" -delete 2>/dev/null || true; } && hdiutil detach /tmp/l8db-ic/mnt && rm -rf /tmp/l8db-ic";

const ORACLE_WINDOWS_INSTALL: &str = r#"powershell -NoProfile -ExecutionPolicy Bypass -Command "$ErrorActionPreference='Stop'; $ProgressPreference='SilentlyContinue'; $d=Join-Path $env:USERPROFILE 'l8db-ic'; New-Item -ItemType Directory -Force $d | Out-Null; $z=Join-Path $d 'ic.zip'; Invoke-WebRequest -UseBasicParsing -Uri 'https://download.oracle.com/otn_software/nt/instantclient/instantclient-basic-windows.zip' -OutFile $z; Expand-Archive -Force $z $d; Copy-Item -Recurse -Force (Join-Path $d 'instantclient_*') $env:USERPROFILE; Remove-Item -Recurse -Force $d; if (-not (Get-ItemProperty 'HKLM:\SOFTWARE\Microsoft\VisualStudio\14.0\VC\Runtimes\x64' -ErrorAction SilentlyContinue).Installed) { $v=Join-Path $env:TEMP 'vc_redist.x64.exe'; Invoke-WebRequest -UseBasicParsing -Uri 'https://aka.ms/vs/17/release/vc_redist.x64.exe' -OutFile $v; Start-Process -Wait -Verb RunAs $v -ArgumentList '/install','/quiet','/norestart' }; Get-ChildItem $env:USERPROFILE -Directory -Filter 'instantclient_*' | Select-Object -ExpandProperty FullName""#;

const ORACLE_LINUX_INSTALL: &str = "(sudo apt install -y unzip libaio1t64 || sudo apt install -y unzip libaio1) && ([ -e /usr/lib/x86_64-linux-gnu/libaio.so.1 ] || sudo ln -sf libaio.so.1t64 /usr/lib/x86_64-linux-gnu/libaio.so.1) && sudo mkdir -p /opt/oracle && sudo unzip -o \"$HOME\"/Downloads/instantclient-basic-linux*.zip -x 'META-INF/*' -d /opt/oracle && ls -d /opt/oracle/instantclient_* | sudo tee /etc/ld.so.conf.d/oracle.conf && sudo ldconfig && ldd /opt/oracle/instantclient_*/libclntsh.so | grep -E 'aio|not found'";

fn oracle_macos_command() -> &'static str {
    if std::env::consts::ARCH == "aarch64" {
        ORACLE_MACOS_ARM64_INSTALL
    } else {
        ORACLE_MACOS_INTEL_INSTALL
    }
}

pub(super) fn oracle_hints() -> Vec<InstallHint> {
    vec![
        InstallHint { os: "macos", command: oracle_macos_command(), url: "https://www.oracle.com/database/technologies/instant-client/macos-arm64-downloads.html" },
        InstallHint { os: "linux", command: ORACLE_LINUX_INSTALL, url: "https://www.oracle.com/database/technologies/instant-client/linux-x86-64-downloads.html" },
        InstallHint { os: "windows", command: ORACLE_WINDOWS_INSTALL, url: "https://www.oracle.com/database/technologies/instant-client/winx64-64-downloads.html" },
    ]
}

struct DriverProbeCache {
    oracle_found: Option<bool>,
    odbc_status: Option<Result<Vec<String>, String>>,
}

impl DriverProbeCache {
    fn new() -> Self {
        Self {
            oracle_found: None,
            odbc_status: None,
        }
    }

    fn oracle_available(&mut self) -> bool {
        *self
            .oracle_found
            .get_or_insert_with(|| super::oracle::find_client_lib_dir().is_some())
    }

    fn odbc_status(&mut self) -> &Result<Vec<String>, String> {
        self.odbc_status.get_or_insert_with(odbc_environment_status)
    }
}

fn driver_status(id: &str, kind: DatabaseKind, driver: Driver) -> DriverStatus {
    let mut cache = DriverProbeCache::new();
    driver_status_cached(id, kind, driver, &mut cache)
}

fn driver_status_cached(
    id: &str,
    kind: DatabaseKind,
    driver: Driver,
    cache: &mut DriverProbeCache,
) -> DriverStatus {
    if kind == DatabaseKind::Jdbc {
        return DriverStatus {
            available: false,
            detail: "Benötigt JDK 17 oder neuer und ein JDBC-Profil; Laufzeitprüfung über die Treiberübersicht.".into(),
            install: vec![InstallHint { os: "all", command: "JDK 17 oder neuer und einen JDBC-Treiber installieren", url: "https://adoptium.net/temurin/releases/" }],
            install_command: None,
        };
    }
    let install_command = install_command(kind).ok().map(str::to_string);
    match driver {
        Driver::Builtin => DriverStatus {
            available: true,
            detail: "Eingebetteter Treiber".to_string(),
            install: vec![],
            install_command,
        },
        Driver::RuntimeLibrary { .. } => {
            if cache.oracle_available() {
                DriverStatus {
                    available: true,
                    detail: "Oracle Instant Client gefunden; Prüfung beim Verbindungsaufbau"
                        .to_string(),
                    install: vec![],
                    install_command,
                }
            } else {
                DriverStatus {
                    available: false,
                    detail: "Oracle Instant Client nicht gefunden".to_string(),
                    install: oracle_hints(),
                    install_command,
                }
            }
        }
        Driver::Odbc { driver } => {
            let install_command = if driver.is_empty() {
                install_command
            } else {
                product_install_command(id).map(str::to_string)
            };
            let mut install = odbc_driver_hints(driver);
            match cache.odbc_status() {
                Ok(drivers) => {
                    if driver.is_empty() || drivers.iter().any(|d| d == driver) {
                        DriverStatus {
                            available: true,
                            detail: format!(
                                "Installierte ODBC-Treiber: {}",
                                if drivers.is_empty() {
                                    "keine".to_string()
                                } else {
                                    drivers.join(", ")
                                }
                            ),
                            install: vec![],
                            install_command,
                        }
                    } else {
                        install.retain(|h| h.os == "all");
                        DriverStatus {
                            available: false,
                            detail: format!(
                                "ODBC-Treiber \"{driver}\" ist nicht registriert. Installiert: {}",
                                if drivers.is_empty() {
                                    "keine".to_string()
                                } else {
                                    drivers.join(", ")
                                }
                            ),
                            install,
                            install_command,
                        }
                    }
                }
                Err(detail) => DriverStatus {
                    available: false,
                    detail: detail.clone(),
                    install,
                    install_command,
                },
            }
        }
        Driver::CargoFeature { feature } => {
            let compiled = feature == "duckdb" && cfg!(feature = "duckdb");
            DriverStatus {
                available: compiled,
                detail: if compiled {
                    "Eingebetteter Treiber".to_string()
                } else {
                    format!("Nicht in diesem Build enthalten. Build mit: cargo tauri build --features {feature}")
                },
                install: if compiled {
                    vec![]
                } else {
                    vec![InstallHint {
                        os: "all",
                        command: "bun run tauri build -- --features duckdb",
                        url: "https://duckdb.org",
                    }]
                },
                install_command,
            }
        }
    }
}

#[cfg(feature = "odbc")]
fn odbc_environment_status() -> Result<Vec<String>, String> {
    super::odbc::configure_system_ini();
    let env = odbc_api::Environment::new()
        .map_err(|e| format!("ODBC-Treibermanager nicht verfügbar: {e}"))?;
    Ok(env
        .drivers()
        .map_err(|e| format!("ODBC-Treiber konnten nicht gelesen werden: {e}"))?
        .into_iter()
        .map(|d| d.description)
        .collect())
}

#[cfg(not(feature = "odbc"))]
fn odbc_environment_status() -> Result<Vec<String>, String> {
    Err("ODBC ist in diesem Build nicht enthalten (mit --no-default-features gebaut). Build mit: cargo tauri build --features odbc".to_string())
}

fn product_capabilities(id: &str, mut caps: Capabilities) -> Capabilities {
    if id == "mariadb" {
        caps.sequences = true;
    }
    caps.table_snapshots = matches!(id, "postgres" | "supabase" | "neon" | "cloud-postgres");
    if id == "cockroachdb" {
        caps.replication = false;
        caps.proxy_user = false;
        caps.extensions = false;
        caps.query_stats = false;
        caps.row_edit = false;
    }
    caps
}

pub fn backslash_literals(kind: DatabaseKind, url: &str) -> bool {
    let url = url.to_lowercase();
    PROVIDERS
        .iter()
        .filter(|provider| provider.kind == kind && provider.id == "redshift")
        .flat_map(|provider| provider.hosts)
        .any(|host| url.contains(host))
}

pub fn list_providers() -> Vec<ProviderInfo> {
    let mut cache = DriverProbeCache::new();
    PROVIDERS
        .iter()
        .map(|p| ProviderInfo {
            id: p.id,
            name: p.name,
            group: p.group,
            kind: p.kind,
            default_port: p.port,
            file_based: p.kind.is_file_based(),
            url_schemes: p.kind.url_schemes(),
            placeholder: p.placeholder,
            hint: p.hint,
            hosts: p.hosts,
            driver: p.driver,
            capabilities: product_capabilities(p.id, p.kind.capabilities()),
            driver_status: driver_status_cached(p.id, p.kind, p.driver, &mut cache),
        })
        .collect()
}

pub fn kind_driver_status(kind: DatabaseKind) -> DriverStatus {
    PROVIDERS
        .iter()
        .find(|p| p.kind == kind)
        .map(product_status)
        .unwrap_or_else(|| driver_status("", kind, Driver::Builtin))
}

fn product_status(provider: &Provider) -> DriverStatus {
    driver_status(provider.id, provider.kind, provider.driver)
}

pub fn install_command(kind: DatabaseKind) -> Result<&'static str, String> {
    match kind {
        DatabaseKind::Oracle => match std::env::consts::OS {
            "macos" => Ok(oracle_macos_command()),
            "linux" => Err("Der Oracle Instant Client lässt sich unter Linux nicht automatisch installieren. Lade ihn von https://www.oracle.com/database/technologies/instant-client/linux-x86-64-downloads.html, entpacke ihn nach /opt/oracle und führe ldconfig aus.".to_string()),
            "windows" => Ok(ORACLE_WINDOWS_INSTALL),
            os => Err(format!("Automatische Installation wird auf {os} nicht unterstützt. Siehe https://www.oracle.com/database/technologies/instant-client/")),
        },
        DatabaseKind::Odbc => {
            if !cfg!(feature = "odbc") {
                return Err("ODBC ist in diesem Build nicht enthalten und kann nicht nachinstalliert werden. Erneut bauen mit: bun run tauri build -- --features odbc".to_string());
            }
            match std::env::consts::OS {
                "macos" => Ok("brew install unixodbc"),
                "linux" => Ok("sudo -n apt-get install -y unixodbc"),
                "windows" => Err("Der ODBC-Datenquellen-Administrator ist Teil von Windows. Hersteller-Treiber zusätzlich installieren, siehe https://learn.microsoft.com/sql/odbc/admin/odbc-data-source-administrator".to_string()),
                os => Err(format!("Automatische Installation wird auf {os} nicht unterstützt. Siehe https://www.unixodbc.org")),
            }
        }
        DatabaseKind::Duckdb if cfg!(feature = "duckdb") => {
            Err("Dieser Treiber ist eingebettet und bereits verfügbar.".to_string())
        }
        DatabaseKind::Duckdb => Err("DuckDB ist in diesem Build nicht enthalten und kann nicht nachinstalliert werden. Erneut bauen mit: bun run tauri build -- --features duckdb".to_string()),
        _ => Err("Dieser Treiber ist eingebettet und bereits verfügbar.".to_string()),
    }
}

fn shell(command: &str) -> tokio::process::Command {
    #[cfg(windows)]
    {
        let mut process = crate::process::command("cmd");
        process.arg("/C").raw_arg(command);
        process
    }
    #[cfg(not(windows))]
    {
        let mut process = crate::process::command("sh");
        process.arg("-c").arg(command);
        process
    }
}

pub async fn install_driver(kind: DatabaseKind, provider: Option<&str>) -> Result<String, String> {
    let product = provider.and_then(|id| PROVIDERS.iter().find(|p| p.id == id && p.kind == kind));
    let command = match product.and_then(|p| product_install_command(p.id)) {
        Some(command) => command,
        None => install_command(kind)?,
    };
    if std::env::consts::OS == "macos" && command.contains("brew ") {
        let brew = crate::process::command("sh")
            .arg("-c")
            .arg("command -v brew")
            .output()
            .await
            .map_err(|e| format!("Homebrew-Prüfung fehlgeschlagen: {e}"))?;
        if !brew.status.success() {
            return Err(
                "Homebrew wurde nicht gefunden. Installiere Homebrew von https://brew.sh und versuche es erneut.".to_string(),
            );
        }
    }
    let output = tokio::time::timeout(
        std::time::Duration::from_secs(600),
        shell(command)
            .stdin(std::process::Stdio::null())
            .env("HOMEBREW_NO_AUTO_UPDATE", "1")
            .env("HOMEBREW_NO_ENV_HINTS", "1")
            .output(),
    )
    .await
    .map_err(|_| "Die Installation hat das Zeitlimit von 10 Minuten überschritten.".to_string())?
    .map_err(|e| format!("Installation konnte nicht gestartet werden: {e}"))?;
    let mut log = String::from_utf8_lossy(&output.stdout).into_owned();
    let stderr = String::from_utf8_lossy(&output.stderr);
    if !stderr.trim().is_empty() {
        log.push_str(&stderr);
    }
    let trimmed = log.trim().to_string();
    let mut start = trimmed.len().saturating_sub(6000);
    while start < trimmed.len() && !trimmed.is_char_boundary(start) {
        start += 1;
    }
    let short = trimmed[start..].to_string();
    if output.status.success() {
        let mut result = short;
        let status = product
            .map(product_status)
            .unwrap_or_else(|| kind_driver_status(kind));
        let still_missing = !status.available
            && (kind == DatabaseKind::Oracle
                || (kind == DatabaseKind::Odbc && cfg!(feature = "odbc")));
        if still_missing {
            result.push_str(
                "\n\nHinweis: Die Installation war erfolgreich, der Treiber wird aber noch nicht erkannt. Starte l8db neu und prüfe den Status danach erneut.",
            );
        }
        Ok(result)
    } else {
        Err(format!(
            "Installation fehlgeschlagen ({}):\n{}",
            output.status, short
        ))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_read_only_family_has_a_marker_the_guards_detect() {
        let markers: std::collections::BTreeMap<String, Vec<(String, String)>> =
            serde_json::from_str(include_str!(
                "../../../tests/fixtures/read-only-markers.json"
            ))
            .unwrap();
        let mut families: Vec<String> = DatabaseKind::ALL
            .into_iter()
            .filter(|kind| kind.capabilities().read_only_mode)
            .map(|kind| {
                serde_json::to_value(kind)
                    .unwrap()
                    .as_str()
                    .unwrap()
                    .to_string()
            })
            .collect();
        families.sort();
        assert_eq!(markers.keys().cloned().collect::<Vec<_>>(), families);
        for (family, pairs) in &markers {
            for (input, output) in pairs {
                assert!(
                    !super::super::connection_string_is_read_only(input),
                    "{family}: {input}"
                );
                assert!(
                    super::super::connection_string_is_read_only(output),
                    "{family}: {output}"
                );
            }
        }
    }

    #[test]
    fn provider_ids_are_unique_and_kinds_covered() {
        let mut ids: Vec<&str> = PROVIDERS.iter().map(|p| p.id).collect();
        ids.sort_unstable();
        ids.dedup();
        assert_eq!(ids.len(), PROVIDERS.len());
        for kind in DatabaseKind::ALL {
            assert!(
                PROVIDERS.iter().any(|p| p.kind == kind),
                "{kind:?} hat keinen Provider"
            );
        }
    }

    #[test]
    fn kinds_serialize_snake_case() {
        assert_eq!(
            serde_json::to_string(&DatabaseKind::Mssql).unwrap(),
            "\"mssql\""
        );
        assert_eq!(
            serde_json::from_str::<DatabaseKind>("\"mongodb\"").unwrap(),
            DatabaseKind::Mongodb
        );
    }

    #[test]
    fn builtin_drivers_report_available() {
        for p in list_providers() {
            if matches!(p.driver, Driver::Builtin) {
                assert!(p.driver_status.available, "{}", p.id);
            }
        }
    }

    #[test]
    fn oracle_driver_detection_does_not_initialize_runtime() {
        let initialized = oracle::InitParams::is_initialized();
        let status = kind_driver_status(DatabaseKind::Oracle);
        assert_eq!(oracle::InitParams::is_initialized(), initialized);
        if status.available {
            assert!(status.detail.contains("Prüfung beim Verbindungsaufbau"));
        }
    }

    #[test]
    fn builtin_kinds_have_no_install_command() {
        assert!(install_command(DatabaseKind::Postgres).is_err());
        assert!(install_command(DatabaseKind::Sqlite).is_err());
        assert!(install_command(DatabaseKind::Mongodb).is_err());
        assert!(kind_driver_status(DatabaseKind::Postgres)
            .install_command
            .is_none());
    }

    #[test]
    fn copy_and_import_need_a_transfer_dialect() {
        for kind in DatabaseKind::ALL {
            let caps = kind.capabilities();
            if caps.table_copy || (caps.csv_import && caps.query_language != "json") {
                assert!(
                    super::super::import::Dialect::from_kind(kind).is_some(),
                    "{kind:?}"
                );
            }
        }
        assert!(!DatabaseKind::SqliteHttp.capabilities().table_copy);
    }

    #[test]
    fn cockroachdb_hides_what_its_server_lacks() {
        let providers = list_providers();
        let caps = |id: &str| providers.iter().find(|p| p.id == id).unwrap().capabilities;
        let (postgres, cockroach) = (caps("postgres"), caps("cockroachdb"));
        assert!(postgres.replication && postgres.proxy_user && postgres.row_edit);
        assert!(!cockroach.replication && !cockroach.proxy_user && !cockroach.extensions);
        assert!(!cockroach.query_stats && !cockroach.row_edit);
        assert!(cockroach.sessions && cockroach.live_monitor && cockroach.explain);
        assert_eq!(caps("timescale").row_edit, postgres.row_edit);
    }

    #[test]
    fn explain_analyze_only_where_the_adapter_runs_the_query() {
        for kind in DatabaseKind::ALL {
            let caps = kind.capabilities();
            assert!(!caps.explain_analyze || caps.explain, "{kind:?}");
        }
        for kind in [
            DatabaseKind::Sqlite,
            DatabaseKind::SqliteHttp,
            DatabaseKind::Mssql,
            DatabaseKind::Snowflake,
        ] {
            assert!(!kind.capabilities().explain_analyze, "{kind:?}");
        }
        assert!(DatabaseKind::Postgres.capabilities().explain_analyze);
        assert!(DatabaseKind::Bigquery.capabilities().explain_analyze);
    }

    #[test]
    fn create_table_template_matches_the_family() {
        for kind in DatabaseKind::ALL {
            let caps = kind.capabilities();
            let template = caps.table_template;
            if caps.ddl && caps.query_language != "json" {
                assert!(!template.id_type.is_empty(), "{kind:?}");
                assert!(template.types.contains(&template.id_type), "{kind:?}");
                assert!(
                    template.types.contains(&template.timestamp_type),
                    "{kind:?}"
                );
            }
            if kind != DatabaseKind::Postgres {
                assert_ne!(template.schema, "public", "{kind:?}");
                assert!(!template.types.contains(&"bigserial"), "{kind:?}");
            }
        }
    }

    #[test]
    fn non_sql_families_use_their_own_terms() {
        let terms = |kind: DatabaseKind| kind.capabilities().terms;
        assert_eq!(terms(DatabaseKind::Mongodb).table, "Collection");
        assert_eq!(terms(DatabaseKind::Mongodb).row, "Dokument");
        assert_eq!(terms(DatabaseKind::Redis).tables, "Keys");
        assert_eq!(terms(DatabaseKind::Elasticsearch).table, "Index");
        assert_eq!(terms(DatabaseKind::Influxdb).table, "Measurement");
        assert_eq!(terms(DatabaseKind::Dynamodb).row, "Item");
        assert_eq!(terms(DatabaseKind::Cassandra).schema, "Keyspace");
        assert_eq!(terms(DatabaseKind::S3).table, "Bucket");
        assert_eq!(terms(DatabaseKind::Postgres).table, "Tabelle");
        for kind in DatabaseKind::ALL {
            let caps = kind.capabilities();
            assert!(!caps.query_label.is_empty(), "{kind:?}");
            if caps.database_is_schema {
                assert!(caps.databases && caps.schemas, "{kind:?}");
            }
        }
    }

    #[test]
    fn dml_preview_is_gated_to_sql_families() {
        for kind in DatabaseKind::ALL {
            if kind.capabilities().dml_preview {
                assert_eq!(kind.capabilities().query_language, "sql", "{kind:?}");
            }
        }
        for kind in [
            DatabaseKind::Postgres,
            DatabaseKind::Mysql,
            DatabaseKind::Sqlite,
            DatabaseKind::Mssql,
            DatabaseKind::Oracle,
        ] {
            assert!(kind.capabilities().dml_preview, "{kind:?}");
        }
        assert!(!DatabaseKind::Mongodb.capabilities().dml_preview);
        assert!(!DatabaseKind::Clickhouse.capabilities().dml_preview);
    }

    #[test]
    fn query_builder_and_sequences_follow_the_query_model() {
        for kind in DatabaseKind::ALL {
            let caps = kind.capabilities();
            if caps.query_builder {
                assert_eq!(caps.query_language, "sql", "{kind:?}");
                assert!(!caps.object_storage, "{kind:?}");
            }
        }
        for kind in [
            DatabaseKind::Influxdb,
            DatabaseKind::Dynamodb,
            DatabaseKind::S3,
        ] {
            assert!(!kind.capabilities().query_builder, "{kind:?}");
        }
        assert!(DatabaseKind::Postgres.capabilities().query_builder);
        assert!(DatabaseKind::Clickhouse.capabilities().query_builder);
        let product = |id: &str| {
            list_providers()
                .into_iter()
                .find(|p| p.id == id)
                .unwrap()
                .capabilities
        };
        assert!(!product("mysql").sequences);
        assert!(product("mariadb").sequences);
    }

    #[test]
    fn multi_target_query_is_gated_to_tabular_sql_families() {
        for kind in DatabaseKind::ALL {
            let caps = kind.capabilities();
            if caps.multi_target_query {
                assert_eq!(caps.query_language, "sql", "{kind:?}");
            }
            assert!(
                !caps.multi_target_schemas || caps.multi_target_query,
                "{kind:?}"
            );
        }
        for kind in [
            DatabaseKind::Postgres,
            DatabaseKind::Mysql,
            DatabaseKind::Sqlite,
            DatabaseKind::Mssql,
            DatabaseKind::Oracle,
            DatabaseKind::Clickhouse,
        ] {
            assert!(kind.capabilities().multi_target_query, "{kind:?}");
        }
        assert!(DatabaseKind::Postgres.capabilities().multi_target_schemas);
        assert!(!DatabaseKind::Mysql.capabilities().multi_target_schemas);
        assert!(!DatabaseKind::Redis.capabilities().multi_target_query);
        assert!(!DatabaseKind::Mongodb.capabilities().multi_target_query);
    }

    #[test]
    fn duckdb_is_embedded_by_default() {
        let err = install_command(DatabaseKind::Duckdb).unwrap_err();
        if cfg!(feature = "duckdb") {
            assert!(err.contains("eingebettet"), "{err}");
            assert!(kind_driver_status(DatabaseKind::Duckdb).available);
        } else {
            assert!(err.contains("duckdb"), "{err}");
        }
    }

    #[cfg(feature = "odbc")]
    #[test]
    fn odbc_driver_manager_is_bundled() {
        let status = kind_driver_status(DatabaseKind::Odbc);
        assert!(status.available, "{}", status.detail);
    }

    #[test]
    fn linux_oracle_hint_survives_libaio_t64_rename() {
        let hint = oracle_hints()
            .into_iter()
            .find(|h| h.os == "linux")
            .unwrap();
        let cmd = hint.command;
        assert!(
            cmd.contains("libaio1t64 || sudo apt install -y unzip libaio1"),
            "{cmd}"
        );
        assert!(cmd.contains("ln -sf libaio.so.1t64"), "{cmd}");
        assert!(cmd.contains("sudo mkdir -p /opt/oracle"), "{cmd}");
        assert!(cmd.contains("sudo unzip"), "{cmd}");
        assert!(cmd.contains("instantclient-basic-linux*.zip"), "{cmd}");
        assert!(
            cmd.contains("ls -d /opt/oracle/instantclient_* | sudo tee"),
            "{cmd}"
        );
        assert!(!cmd.contains("echo /opt/oracle"), "{cmd}");
        assert!(
            cmd.contains("ldd /opt/oracle/instantclient_*/libclntsh.so"),
            "{cmd}"
        );
    }

    #[test]
    fn windows_oracle_install_downloads_and_unzips_to_profile() {
        let cmd = ORACLE_WINDOWS_INSTALL;
        assert!(
            cmd.starts_with("powershell -NoProfile -ExecutionPolicy Bypass -Command \""),
            "{cmd}"
        );
        assert!(cmd.contains("instantclient-basic-windows.zip"), "{cmd}");
        assert!(cmd.contains("Expand-Archive -Force $z $d;"), "{cmd}");
        assert!(
            cmd.contains(
                "Copy-Item -Recurse -Force (Join-Path $d 'instantclient_*') $env:USERPROFILE"
            ),
            "{cmd}"
        );
        assert!(cmd.contains("vc_redist.x64.exe"), "{cmd}");
        assert_eq!(cmd.matches('"').count(), 2, "{cmd}");
        if std::env::consts::OS == "windows" {
            assert_eq!(install_command(DatabaseKind::Oracle).unwrap(), cmd);
        }
    }

    #[cfg(windows)]
    #[tokio::test]
    async fn windows_shell_runs_powershell_script_instead_of_expanding_it() {
        let output = shell("powershell -NoProfile -Command \"$x='ok'; Write-Output $x\"")
            .output()
            .await
            .unwrap();
        assert_eq!(String::from_utf8_lossy(&output.stdout).trim(), "ok");
    }

    #[cfg(feature = "odbc")]
    #[test]
    fn ibmi_installs_its_own_driver_and_other_odbc_products_do_not() {
        let command = |id: &str| {
            list_providers()
                .into_iter()
                .find(|p| p.id == id)
                .unwrap()
                .driver_status
                .install_command
        };
        match std::env::consts::OS {
            "macos" => assert!(command("ibmi")
                .unwrap()
                .contains("brew fetch --cask ibm-iaccess")),
            "linux" if std::env::consts::ARCH == "x86_64" => assert!(command("ibmi")
                .unwrap()
                .contains("apt-get install -y ibm-iaccess")),
            _ => assert!(command("ibmi").is_none()),
        }
        assert!(command("firebird").is_none());
        assert!(product_install_command("odbc").is_none());
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn macos_install_commands_use_brew() {
        if std::env::consts::ARCH == "aarch64" {
            let oracle = install_command(DatabaseKind::Oracle).unwrap();
            assert!(
                oracle.contains("instantclient-basic-macos-arm64.dmg"),
                "{oracle}"
            );
            assert!(
                oracle.contains("$HOME/instantclient_macos_arm64"),
                "{oracle}"
            );
            assert!(!oracle.contains("install_ic.sh"), "{oracle}");
            assert!(
                oracle.contains("-lname \"$HOME/Downloads/instantclient_*\" -delete"),
                "{oracle}"
            );
            return;
        }
        let oracle = install_command(DatabaseKind::Oracle).unwrap();
        assert!(oracle.contains("brew tap InstantClientTap/instantclient"));
        assert!(oracle.contains("brew trust instantclienttap/instantclient"));
        assert!(oracle.contains("brew install instantclient-basic"));
        assert!(
            oracle.find("trust") < oracle.find("brew install"),
            "{oracle}"
        );
        assert!(kind_driver_status(DatabaseKind::Oracle)
            .install_command
            .is_some_and(|command| command.contains("brew")));
    }

    #[cfg(all(target_os = "macos", feature = "odbc"))]
    #[test]
    fn macos_odbc_install_command_targets_unixodbc() {
        assert!(install_command(DatabaseKind::Odbc)
            .unwrap()
            .contains("brew install unixodbc"));
    }

    #[cfg(all(target_os = "linux", feature = "odbc"))]
    #[test]
    fn linux_odbc_install_command_targets_unixodbc() {
        assert!(install_command(DatabaseKind::Odbc)
            .unwrap()
            .contains("unixodbc"));
        assert!(install_command(DatabaseKind::Oracle).is_err());
    }

    #[cfg(not(feature = "odbc"))]
    #[test]
    fn odbc_without_feature_reports_rebuild() {
        let err = install_command(DatabaseKind::Odbc).unwrap_err();
        assert!(err.contains("--features odbc"), "{err}");
        assert!(kind_driver_status(DatabaseKind::Odbc)
            .install_command
            .is_none());
    }
}

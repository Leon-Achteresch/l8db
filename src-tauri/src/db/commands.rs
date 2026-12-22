#[tauri::command]
pub fn configure_execution_defaults(
    query_timeout: u64,
    connection_timeout: u64,
    plsql_warnings: Option<super::oracle_warnings::PlsqlWarnings>,
) {
    super::execution::configure_defaults(query_timeout, connection_timeout);
    if let Some(warnings) = plsql_warnings {
        super::oracle_warnings::set(warnings);
    }
}

use super::pool::PoolState;
use super::transaction::TransactionState;
use super::{
    create_adapter_from_string, AddColumnRequest, AlterColumnRequest, AlterRoleOptions,
    AlterSequenceRequest, AvailableExtensionInfo, ColumnInfo, ColumnMatch, CompileErrorInfo,
    CompileResult, ConstraintInfo, CreateMatviewRequest, CreatePolicyRequest,
    CreatePublicationRequest, CreateRoleOptions, CreateSubscriptionRequest, CreateTableRequest,
    DatabaseKind, DependencyInfo, ERSchema, ExtensionInfo, ForeignKeyInfo, FunctionInfo,
    InvalidCompileOutcome, InvalidObjectInfo, ObjectGrantInfo, PackageMemberInfo, PrivilegeChange,
    ProxyUserInfo, QueryResult, RoleInfo, RolePrivileges, SchedulerJobInfo, ScriptStatementResult,
    SequenceInfo, SourceSearch, SynonymInfo, TableData, TableInfo, TriggerInfo,
};
use super::{ObjectAuditInfo, ObjectDdlRequest, ObjectTimes};

async fn run_schema_metadata<T>(
    kind: DatabaseKind,
    options: Option<super::execution::ExecutionOptions>,
    future: impl std::future::Future<Output = Result<T, String>>,
) -> Result<T, String> {
    super::execution::run(
        options,
        matches!(kind, DatabaseKind::Postgres | DatabaseKind::Sqlite),
        future,
    )
    .await
}

#[tauri::command]
pub async fn list_providers() -> Vec<super::provider::ProviderInfo> {
    let mut providers = tokio::task::spawn_blocking(super::provider::list_providers)
        .await
        .unwrap_or_else(|_| super::provider::list_providers());
    if let Some(available) = super::jdbc::cached_available() {
        for provider in &mut providers {
            if provider.kind == DatabaseKind::Jdbc {
                provider.driver_status.available = available;
                if available {
                    provider.driver_status.detail =
                        "JDK 17+ gefunden; JDBC-Profil unter Treiber einrichten.".into();
                }
            }
        }
    }
    providers
}

#[tauri::command]
pub async fn driver_status(kind: DatabaseKind) -> super::provider::DriverStatus {
    if let Ok(diagnosis) = super::driver_repair::diagnose(kind).await {
        return diagnosis.status;
    }
    let mut status = super::provider::kind_driver_status(kind);
    if kind == DatabaseKind::Jdbc {
        status.available = super::jdbc::refresh_available().await;
        if status.available {
            status.detail = "JDK 17+ gefunden; JDBC-Profil unter Treiber einrichten.".into();
        }
    }
    status
}

#[tauri::command(async)]
pub fn oracle_tns_names() -> super::oracle::TnsNames {
    super::oracle::tns_names()
}

#[tauri::command(async)]
pub fn oracle_open_tnsnames(app: tauri::AppHandle) -> Result<(), String> {
    use tauri_plugin_opener::OpenerExt;
    let path = super::oracle::tns_names()
        .path
        .ok_or("Keine tnsnames.ora gefunden. Setze TNS_ADMIN oder lege die Datei unter <Instant Client>/network/admin ab.")?;
    app.opener()
        .open_path(path, None::<&str>)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn install_driver(
    kind: DatabaseKind,
    provider: Option<String>,
) -> Result<String, String> {
    super::provider::install_driver(kind, provider.as_deref()).await
}

#[tauri::command]
pub async fn diagnose_driver(
    kind: DatabaseKind,
) -> Result<super::driver_repair::DriverDiagnosis, String> {
    super::driver_repair::diagnose(kind).await
}

#[tauri::command]
pub async fn repair_driver(
    kind: DatabaseKind,
) -> Result<super::driver_repair::DriverRepair, String> {
    super::driver_repair::repair(kind).await
}

#[tauri::command]
pub async fn test_connection_string(
    kind: DatabaseKind,
    connection_string: String,
    pool_state: tauri::State<'_, PoolState>,
    options: Option<super::execution::ExecutionOptions>,
) -> Result<(), String> {
    super::execution::run(
        options,
        matches!(kind, DatabaseKind::Postgres | DatabaseKind::Sqlite),
        async {
            super::execution::connect(async {
                create_adapter_from_string(
                    kind,
                    &connection_string,
                    None,
                    pool_state.inner().clone(),
                )?
                .test_connection()
                .await
            })
            .await
        },
    )
    .await
}

#[derive(serde::Serialize)]
#[serde(untagged)]
pub enum DatabaseListResponse {
    Names(Vec<String>),
    Buckets(super::influxdb::BucketCatalog),
}

#[tauri::command]
pub async fn list_databases(
    kind: DatabaseKind,
    connection_string: String,
    pool_state: tauri::State<'_, PoolState>,
    options: Option<super::execution::ExecutionOptions>,
    with_bucket_retention: Option<bool>,
) -> Result<DatabaseListResponse, String> {
    super::execution::run(
        options,
        matches!(kind, DatabaseKind::Postgres | DatabaseKind::Sqlite),
        async {
            super::execution::connect(async {
                if kind == DatabaseKind::Influxdb && with_bucket_retention == Some(true) {
                    return super::influxdb::InfluxAdapter::new(&connection_string, None)?
                        .database_catalog()
                        .await
                        .map(DatabaseListResponse::Buckets);
                }
                create_adapter_from_string(
                    kind,
                    &connection_string,
                    None,
                    pool_state.inner().clone(),
                )?
                .list_databases()
                .await
                .map(DatabaseListResponse::Names)
            })
            .await
        },
    )
    .await
}

#[tauri::command]
pub async fn list_schemas(
    kind: DatabaseKind,
    connection_string: String,
    database: Option<String>,
    pool_state: tauri::State<'_, PoolState>,
    options: Option<super::execution::ExecutionOptions>,
) -> Result<Vec<String>, String> {
    super::execution::run(
        options,
        matches!(kind, DatabaseKind::Postgres | DatabaseKind::Sqlite),
        async {
            super::execution::connect(async {
                create_adapter_from_string(
                    kind,
                    &connection_string,
                    database.as_deref(),
                    pool_state.inner().clone(),
                )?
                .list_schemas()
                .await
            })
            .await
        },
    )
    .await
}

#[tauri::command]
pub async fn list_tables(
    kind: DatabaseKind,
    connection_string: String,
    database: Option<String>,
    schema: Option<String>,
    pool_state: tauri::State<'_, PoolState>,
    options: Option<super::execution::ExecutionOptions>,
) -> Result<Vec<TableInfo>, String> {
    run_schema_metadata(kind, options, async {
        create_adapter_from_string(
            kind,
            &connection_string,
            database.as_deref(),
            pool_state.inner().clone(),
        )?
        .list_tables(schema.as_deref())
        .await
    })
    .await
}

fn unordered_filter(
    kind: DatabaseKind,
    filter: Option<String>,
    raw: Option<bool>,
) -> Option<String> {
    match filter {
        Some(filter) if raw == Some(true) && kind.capabilities().query_language == "sql" => {
            Some(super::without_filter_order(&filter).to_string()).filter(|rest| !rest.is_empty())
        }
        other => other,
    }
}

#[tauri::command]
pub async fn fetch_table_rows(
    kind: DatabaseKind,
    connection_string: String,
    database: Option<String>,
    schema: String,
    table: String,
    filter: Option<String>,
    limit: Option<i64>,
    offset: Option<i64>,
    order_by: Option<String>,
    order_desc: Option<bool>,
    is_view: Option<bool>,
    allow_raw: Option<bool>,
    tx_id: Option<String>,
    after: Option<super::PageBoundary>,
    tx_state: tauri::State<'_, TransactionState>,
    pool_state: tauri::State<'_, PoolState>,
    options: Option<super::execution::ExecutionOptions>,
) -> Result<tauri::ipc::Response, String> {
    let filter = if order_by.is_some() {
        unordered_filter(kind, filter, allow_raw)
    } else {
        filter
    };
    let json = super::execution::run(
        options,
        matches!(
            kind,
            DatabaseKind::Postgres | DatabaseKind::Sqlite | DatabaseKind::Athena
        ),
        async {
            let request = super::transaction::TransactionTableRead {
                schema,
                table,
                filter,
                limit: limit.unwrap_or(100),
                offset: offset.unwrap_or(0),
                order_by,
                order_desc: order_desc.unwrap_or(false),
                is_view: is_view.unwrap_or(false),
                allow_raw: allow_raw.unwrap_or(false),
            };
            if let Some(tx_id) = tx_id {
                let data = tx_state.fetch_rows(&tx_id, request).await?;
                return serde_json::to_string(&data).map_err(|e| e.to_string());
            }
            let adapter = create_adapter_from_string(
                kind,
                &connection_string,
                database.as_deref(),
                pool_state.inner().clone(),
            )?;
            if let Some(boundary) = after.filter(|a| {
                request.offset >= 4096
                    && (1..=1000).contains(&request.limit)
                    && !request.is_view
                    && request.filter.is_none()
                    && a.key.len() <= 512
                    && a.sort_text.as_ref().is_none_or(|v| v.len() <= 1024)
            }) {
                return adapter.fetch_rows_after_json(&request, &boundary).await;
            }
            adapter
                .fetch_rows_json(
                    &request.schema,
                    &request.table,
                    request.filter.as_deref(),
                    request.limit,
                    request.offset,
                    request.order_by.as_deref(),
                    request.order_desc,
                    request.is_view,
                    request.allow_raw,
                )
                .await
        },
    )
    .await?;
    Ok(tauri::ipc::Response::new(
        tauri::ipc::InvokeResponseBody::Json(json),
    ))
}

#[tauri::command]
pub async fn export_table_csv(
    kind: DatabaseKind,
    connection_string: String,
    database: Option<String>,
    request: super::export::TableExportRequest,
    app: tauri::AppHandle,
    pool_state: tauri::State<'_, PoolState>,
) -> Result<super::export::TableExportOutcome, String> {
    use tauri::Emitter;

    if !kind.capabilities().full_table_export {
        return Err(
            "Vollständiger Tabellenexport wird für diesen Datenbanktyp nicht unterstützt."
                .to_string(),
        );
    }
    let adapter = create_adapter_from_string(
        kind,
        &connection_string,
        database.as_deref(),
        pool_state.inner().clone(),
    )?;
    super::export::clear_cancel(&request.job_id);
    let job_id = request.job_id.clone();
    let handle = app.clone();
    let result = adapter
        .export_table_csv(&request, &move |rows| {
            let _ = handle.emit(
                "table-export-progress",
                super::export::TableExportProgress {
                    job_id: job_id.clone(),
                    rows,
                },
            );
        })
        .await;
    super::export::clear_cancel(&request.job_id);
    result
}

#[tauri::command]
pub fn cancel_table_export(job_id: String) {
    super::export::request_cancel(&job_id);
}

#[tauri::command]
pub async fn count_table_rows(
    kind: DatabaseKind,
    connection_string: String,
    database: Option<String>,
    schema: String,
    table: String,
    filter: Option<String>,
    allow_raw: Option<bool>,
    tx_id: Option<String>,
    tx_state: tauri::State<'_, TransactionState>,
    pool_state: tauri::State<'_, PoolState>,
    options: Option<super::execution::ExecutionOptions>,
) -> Result<i64, String> {
    let filter = unordered_filter(kind, filter, allow_raw);
    super::execution::run(
        options,
        matches!(
            kind,
            DatabaseKind::Postgres | DatabaseKind::Sqlite | DatabaseKind::Athena
        ),
        async {
            if let Some(tx_id) = tx_id {
                return tx_state
                    .count_rows(
                        &tx_id,
                        &schema,
                        &table,
                        filter.as_deref(),
                        allow_raw.unwrap_or(false),
                    )
                    .await;
            }
            create_adapter_from_string(
                kind,
                &connection_string,
                database.as_deref(),
                pool_state.inner().clone(),
            )?
            .count_rows(
                &schema,
                &table,
                filter.as_deref(),
                allow_raw.unwrap_or(false),
            )
            .await
        },
    )
    .await
}

#[tauri::command]
pub async fn count_table_rows_capped(
    kind: DatabaseKind,
    connection_string: String,
    database: Option<String>,
    schema: String,
    table: String,
    filter: Option<String>,
    allow_raw: Option<bool>,
    cap: i64,
    tx_id: Option<String>,
    tx_state: tauri::State<'_, TransactionState>,
    pool_state: tauri::State<'_, PoolState>,
    options: Option<super::execution::ExecutionOptions>,
) -> Result<super::RowCount, String> {
    let filter = unordered_filter(kind, filter, allow_raw);
    let cap = cap.clamp(1, super::MAX_ROW_COUNT_CAP);
    super::execution::run(
        options,
        matches!(
            kind,
            DatabaseKind::Postgres | DatabaseKind::Sqlite | DatabaseKind::Athena
        ),
        async {
            if let Some(tx_id) = tx_id {
                return tx_state
                    .count_rows_capped(
                        &tx_id,
                        &schema,
                        &table,
                        filter.as_deref(),
                        allow_raw.unwrap_or(false),
                        cap,
                    )
                    .await;
            }
            create_adapter_from_string(
                kind,
                &connection_string,
                database.as_deref(),
                pool_state.inner().clone(),
            )?
            .count_rows_capped(
                &schema,
                &table,
                filter.as_deref(),
                allow_raw.unwrap_or(false),
                cap,
            )
            .await
        },
    )
    .await
}

#[tauri::command]
pub async fn update_row(
    kind: DatabaseKind,
    connection_string: String,
    database: Option<String>,
    schema: String,
    table: String,
    ctid: String,
    updates: std::collections::HashMap<String, Option<String>>,
    pool_state: tauri::State<'_, PoolState>,
) -> Result<(), String> {
    create_adapter_from_string(
        kind,
        &connection_string,
        database.as_deref(),
        pool_state.inner().clone(),
    )?
    .update_row(&schema, &table, &ctid, &updates)
    .await
}

#[tauri::command]
pub async fn list_all_columns(
    kind: DatabaseKind,
    connection_string: String,
    database: Option<String>,
    schema: Option<String>,
    table_type: Option<String>,
    pool_state: tauri::State<'_, PoolState>,
) -> Result<Vec<ColumnInfo>, String> {
    create_adapter_from_string(
        kind,
        &connection_string,
        database.as_deref(),
        pool_state.inner().clone(),
    )?
    .list_columns(schema.as_deref(), None, table_type.as_deref())
    .await
}

#[tauri::command]
pub async fn search_columns(
    kind: DatabaseKind,
    connection_string: String,
    database: Option<String>,
    schema: Option<String>,
    term: String,
    limit: Option<i64>,
    pool_state: tauri::State<'_, PoolState>,
    options: Option<super::execution::ExecutionOptions>,
) -> Result<Vec<ColumnMatch>, String> {
    super::execution::run(options, kind.capabilities().query_cancel, async {
        create_adapter_from_string(
            kind,
            &connection_string,
            database.as_deref(),
            pool_state.inner().clone(),
        )?
        .search_columns(
            schema.as_deref(),
            &term,
            limit.unwrap_or(500).clamp(1, 2000),
        )
        .await
    })
    .await
}

#[tauri::command]
pub async fn search_source(
    kind: DatabaseKind,
    connection_string: String,
    database: Option<String>,
    schema: Option<String>,
    term: String,
    limit: Option<i64>,
    pool_state: tauri::State<'_, PoolState>,
    options: Option<super::execution::ExecutionOptions>,
) -> Result<SourceSearch, String> {
    super::execution::run(options, kind.capabilities().query_cancel, async {
        create_adapter_from_string(
            kind,
            &connection_string,
            database.as_deref(),
            pool_state.inner().clone(),
        )?
        .search_source(
            schema.as_deref(),
            &term,
            limit.unwrap_or(200).clamp(1, 1000),
        )
        .await
    })
    .await
}

#[tauri::command]
pub async fn list_object_grants(
    kind: DatabaseKind,
    connection_string: String,
    database: Option<String>,
    schema: String,
    name: String,
    pool_state: tauri::State<'_, PoolState>,
) -> Result<Vec<ObjectGrantInfo>, String> {
    create_adapter_from_string(
        kind,
        &connection_string,
        database.as_deref(),
        pool_state.inner().clone(),
    )?
    .list_object_grants(&schema, &name)
    .await
}

#[tauri::command]
pub async fn list_used_by(
    kind: DatabaseKind,
    connection_string: String,
    database: Option<String>,
    schema: String,
    name: String,
    pool_state: tauri::State<'_, PoolState>,
) -> Result<Vec<DependencyInfo>, String> {
    create_adapter_from_string(
        kind,
        &connection_string,
        database.as_deref(),
        pool_state.inner().clone(),
    )?
    .list_used_by(&schema, &name)
    .await
}

#[tauri::command]
pub async fn list_synonyms(
    kind: DatabaseKind,
    connection_string: String,
    database: Option<String>,
    schema: Option<String>,
    pool_state: tauri::State<'_, PoolState>,
) -> Result<Vec<SynonymInfo>, String> {
    create_adapter_from_string(
        kind,
        &connection_string,
        database.as_deref(),
        pool_state.inner().clone(),
    )?
    .list_synonyms(schema.as_deref())
    .await
}

#[tauri::command]
pub async fn list_scheduler_jobs(
    kind: DatabaseKind,
    connection_string: String,
    database: Option<String>,
    pool_state: tauri::State<'_, PoolState>,
) -> Result<Vec<SchedulerJobInfo>, String> {
    create_adapter_from_string(
        kind,
        &connection_string,
        database.as_deref(),
        pool_state.inner().clone(),
    )?
    .list_scheduler_jobs()
    .await
}

#[tauri::command]
pub async fn set_scheduler_job_enabled(
    kind: DatabaseKind,
    connection_string: String,
    database: Option<String>,
    job_id: String,
    enabled: bool,
    pool_state: tauri::State<'_, PoolState>,
) -> Result<(), String> {
    create_adapter_from_string(
        kind,
        &connection_string,
        database.as_deref(),
        pool_state.inner().clone(),
    )?
    .set_scheduler_job_enabled(&job_id, enabled)
    .await
}

#[tauri::command]
pub async fn run_scheduler_job(
    kind: DatabaseKind,
    connection_string: String,
    database: Option<String>,
    job_id: String,
    pool_state: tauri::State<'_, PoolState>,
) -> Result<(), String> {
    create_adapter_from_string(
        kind,
        &connection_string,
        database.as_deref(),
        pool_state.inner().clone(),
    )?
    .run_scheduler_job(&job_id)
    .await
}

pub const MAX_RESULT_ROWS: usize = 1000;

fn truncate_rows(mut result: QueryResult, cap: usize) -> QueryResult {
    result.truncated |= result.rows.len() > cap;
    result.rows.truncate(cap);
    result
}

pub(crate) async fn capped_query<F>(future: F) -> Result<QueryResult, String>
where
    F: std::future::Future<Output = Result<QueryResult, String>>,
{
    let cap = super::execution::result_row_cap(MAX_RESULT_ROWS);
    super::execution::with_row_limit(cap + 1, future)
        .await
        .map(|result| truncate_rows(result, cap))
}

#[tauri::command]
pub async fn read_duckdb_file_path_context(
    connection_string: String,
    database: Option<String>,
    pool_state: tauri::State<'_, PoolState>,
) -> Result<super::DuckdbFilePathContext, String> {
    #[cfg(feature = "duckdb")]
    return Ok(super::duckdb::file_path_context(
        pool_state.inner(),
        &connection_string,
        database.as_deref(),
    )
    .await);
    #[cfg(not(feature = "duckdb"))]
    {
        let _ = (connection_string, database, pool_state);
        Ok(super::DuckdbFilePathContext::Unknown)
    }
}

#[tauri::command]
pub async fn execute_query(
    kind: DatabaseKind,
    connection_string: String,
    database: Option<String>,
    sql: String,
    pool_state: tauri::State<'_, PoolState>,
    options: Option<super::execution::ExecutionOptions>,
    session: Option<String>,
    pooled: Option<bool>,
) -> Result<tauri::ipc::Response, String> {
    let raw = super::execution::run_query(options, kind.capabilities().query_cancel, async {
        let adapter = create_adapter_from_string(
            kind,
            &connection_string,
            database.as_deref(),
            pool_state.inner().clone(),
        )?;
        let cap = super::execution::result_row_cap(MAX_RESULT_ROWS);
        let run = super::server_output::capture(
            output_sink(&connection_string, database.as_deref()),
            super::execution::with_session(session, async {
                if pooled == Some(true) {
                    adapter.execute_pooled_query_json(&sql, Some(cap)).await
                } else {
                    adapter.execute_query_json(&sql, Some(cap)).await
                }
            }),
        );
        if kind == DatabaseKind::Oracle {
            return run.await;
        }
        super::sql_log::logged_async(
            "query",
            &sql,
            |r: &super::RawQueryResult| Some(r.rows_affected.unwrap_or(r.row_count)),
            run,
        )
        .await
    })
    .await?;
    Ok(tauri::ipc::Response::new(
        tauri::ipc::InvokeResponseBody::Json(raw.json),
    ))
}

#[tauri::command]
pub async fn execute_query_with_params(
    kind: DatabaseKind,
    connection_string: String,
    database: Option<String>,
    sql: String,
    params: Vec<Option<String>>,
    pool_state: tauri::State<'_, PoolState>,
    options: Option<super::execution::ExecutionOptions>,
) -> Result<QueryResult, String> {
    super::execution::run_query(options, kind.capabilities().query_cancel, async {
        let adapter = create_adapter_from_string(
            kind,
            &connection_string,
            database.as_deref(),
            pool_state.inner().clone(),
        )?;
        capped_query(super::server_output::capture(
            output_sink(&connection_string, database.as_deref()),
            adapter.execute_query_with_params(&sql, &params),
        ))
        .await
    })
    .await
}

fn output_key(connection_string: &str, database: Option<&str>) -> String {
    super::cloud_auth::pool_key(connection_string, database.filter(|db| !db.is_empty()))
}

pub(crate) fn output_sink(
    connection_string: &str,
    database: Option<&str>,
) -> super::server_output::Messages {
    super::server_output::messages(&output_key(connection_string, database))
}

#[tauri::command]
pub async fn describe_query_columns(
    kind: DatabaseKind,
    connection_string: String,
    database: Option<String>,
    sql: String,
    pool_state: tauri::State<'_, PoolState>,
) -> Result<Vec<super::QueryColumnSource>, String> {
    create_adapter_from_string(
        kind,
        &connection_string,
        database.as_deref(),
        pool_state.inner().clone(),
    )?
    .describe_query_columns(&sql)
    .await
}

#[tauri::command]
pub async fn list_views(
    kind: DatabaseKind,
    connection_string: String,
    database: Option<String>,
    schema: Option<String>,
    pool_state: tauri::State<'_, PoolState>,
    options: Option<super::execution::ExecutionOptions>,
) -> Result<Vec<TableInfo>, String> {
    run_schema_metadata(kind, options, async {
        create_adapter_from_string(
            kind,
            &connection_string,
            database.as_deref(),
            pool_state.inner().clone(),
        )?
        .list_views(schema.as_deref())
        .await
    })
    .await
}

#[tauri::command]
pub async fn get_view_definition(
    kind: DatabaseKind,
    connection_string: String,
    database: Option<String>,
    schema: String,
    view: String,
    pool_state: tauri::State<'_, PoolState>,
) -> Result<String, String> {
    create_adapter_from_string(
        kind,
        &connection_string,
        database.as_deref(),
        pool_state.inner().clone(),
    )?
    .get_view_definition(&schema, &view)
    .await
}

#[tauri::command]
pub async fn get_table_ddl(
    kind: DatabaseKind,
    connection_string: String,
    database: Option<String>,
    schema: String,
    table: String,
    pool_state: tauri::State<'_, PoolState>,
) -> Result<String, String> {
    create_adapter_from_string(
        kind,
        &connection_string,
        database.as_deref(),
        pool_state.inner().clone(),
    )?
    .get_table_ddl(&schema, &table)
    .await
}

#[tauri::command]
pub async fn update_view_definition(
    kind: DatabaseKind,
    connection_string: String,
    database: Option<String>,
    schema: String,
    view: String,
    body: String,
    dry_run: bool,
    pool_state: tauri::State<'_, PoolState>,
) -> Result<(), String> {
    create_adapter_from_string(
        kind,
        &connection_string,
        database.as_deref(),
        pool_state.inner().clone(),
    )?
    .update_view_definition(&schema, &view, &body, dry_run)
    .await
}

#[tauri::command]
pub async fn begin_transaction(
    kind: DatabaseKind,
    connection_string: String,
    database: Option<String>,
    editor_session: Option<bool>,
    pool_state: tauri::State<'_, PoolState>,
    tx_state: tauri::State<'_, TransactionState>,
    options: Option<super::execution::ExecutionOptions>,
) -> Result<String, String> {
    Box::pin(super::execution::run(
        options,
        matches!(kind, DatabaseKind::Postgres | DatabaseKind::Sqlite),
        async {
            super::execution::connect(async {
                if super::connection::connection_string_is_read_only(&connection_string) {
                    return Err(
            "Lesemodus: Transaktionen mit Schreibzugriff sind für diese Verbindung gesperrt."
                .to_string(),
        );
                }
                tx_state
                    .begin_session(
                        kind,
                        &connection_string,
                        database.as_deref(),
                        pool_state.inner(),
                        editor_session.unwrap_or(false),
                    )
                    .await
            })
            .await
        },
    ))
    .await
}

#[tauri::command]
pub async fn execute_in_transaction(
    tx_id: String,
    sql: String,
    tx_state: tauri::State<'_, TransactionState>,
    options: Option<super::execution::ExecutionOptions>,
) -> Result<QueryResult, String> {
    Box::pin(super::execution::run_query(
        options,
        tx_state.supports_cancel(&tx_id).await,
        async { tx_state.execute(&tx_id, &sql).await },
    ))
    .await
}

#[tauri::command]
pub async fn transaction_database_changes(
    tx_id: String,
    tx_state: tauri::State<'_, TransactionState>,
) -> Result<Vec<super::oracle::TxTableChanges>, String> {
    Box::pin(tx_state.oracle_changes(&tx_id)).await
}

#[tauri::command]
pub async fn transaction_server_output(
    tx_id: String,
    tx_state: tauri::State<'_, TransactionState>,
) -> Result<Vec<super::server_output::ServerMessage>, String> {
    Box::pin(tx_state.server_output(&tx_id)).await
}

#[tauri::command]
pub async fn execute_in_transaction_with_params(
    tx_id: String,
    sql: String,
    params: Vec<Option<String>>,
    tx_state: tauri::State<'_, TransactionState>,
    options: Option<super::execution::ExecutionOptions>,
) -> Result<QueryResult, String> {
    Box::pin(super::execution::run_query(
        options,
        tx_state.supports_cancel(&tx_id).await,
        async { tx_state.execute_with_params(&tx_id, &sql, &params).await },
    ))
    .await
}

#[tauri::command]
pub async fn update_row_in_transaction(
    tx_id: String,
    schema: String,
    table: String,
    ctid: String,
    updates: std::collections::HashMap<String, Option<String>>,
    tx_state: tauri::State<'_, TransactionState>,
) -> Result<String, String> {
    Box::pin(tx_state.update_row(&tx_id, &schema, &table, &ctid, &updates)).await
}

#[tauri::command]
pub async fn insert_row_in_transaction(
    tx_id: String,
    schema: String,
    table: String,
    values: std::collections::HashMap<String, Option<String>>,
    tx_state: tauri::State<'_, TransactionState>,
) -> Result<serde_json::Value, String> {
    Box::pin(tx_state.insert_row(&tx_id, &schema, &table, &values)).await
}

#[tauri::command]
pub async fn duplicate_row_in_transaction(
    tx_id: String,
    schema: String,
    table: String,
    ctid: String,
    tx_state: tauri::State<'_, TransactionState>,
) -> Result<serde_json::Value, String> {
    Box::pin(tx_state.duplicate_row(&tx_id, &schema, &table, &ctid)).await
}

#[tauri::command]
pub async fn apply_row_changes_in_transaction(
    tx_id: String,
    schema: String,
    table: String,
    changes: Vec<super::transaction::RowChange>,
    tx_state: tauri::State<'_, TransactionState>,
) -> Result<super::transaction::RowChangesOutcome, String> {
    Ok(Box::pin(tx_state.apply_row_changes(&tx_id, &schema, &table, &changes)).await)
}

#[tauri::command]
#[allow(
    clippy::too_many_arguments,
    reason = "Tauri command parameters mirror the frontend invoke payload"
)]
pub async fn preview_row_changes(
    kind: DatabaseKind,
    connection_string: String,
    database: Option<String>,
    schema: String,
    table: String,
    changes: Vec<super::transaction::RowChange>,
    pool_state: tauri::State<'_, PoolState>,
    tx_state: tauri::State<'_, TransactionState>,
    options: Option<super::execution::ExecutionOptions>,
) -> Result<Vec<super::transaction::RowChangeSql>, String> {
    Box::pin(super::execution::run(options, false, async {
        super::execution::connect(tx_state.preview_row_changes(
            kind,
            &connection_string,
            database.as_deref(),
            pool_state.inner(),
            &schema,
            &table,
            &changes,
        ))
        .await
    }))
    .await
}

#[tauri::command]
pub async fn delete_row_in_transaction(
    tx_id: String,
    schema: String,
    table: String,
    ctid: String,
    tx_state: tauri::State<'_, TransactionState>,
) -> Result<(), String> {
    Box::pin(tx_state.delete_row(&tx_id, &schema, &table, &ctid)).await
}

#[tauri::command]
#[allow(
    clippy::too_many_arguments,
    reason = "Tauri command parameters mirror the frontend invoke payload"
)]
pub async fn execute_with_binds(
    kind: DatabaseKind,
    connection_string: String,
    database: Option<String>,
    tx_id: Option<String>,
    sql: String,
    binds: Vec<super::BindVariable>,
    pool_state: tauri::State<'_, PoolState>,
    tx_state: tauri::State<'_, TransactionState>,
    options: Option<super::execution::ExecutionOptions>,
    session: Option<String>,
) -> Result<super::BoundResult, String> {
    let cap = super::execution::result_row_cap(MAX_RESULT_ROWS);
    Box::pin(super::execution::run_query(
        options,
        kind.capabilities().query_cancel,
        async {
            super::execution::with_row_limit(cap + 1, async {
                if let Some(tx_id) = tx_id {
                    return Box::pin(tx_state.execute_with_binds(&tx_id, &sql, &binds)).await;
                }
                let adapter = create_adapter_from_string(
                    kind,
                    &connection_string,
                    database.as_deref(),
                    pool_state.inner().clone(),
                )?;
                super::execution::with_session(session, adapter.execute_with_binds(&sql, &binds))
                    .await
            })
            .await
        },
    ))
    .await
    .map(|mut bound| {
        bound.result = truncate_rows(bound.result, cap);
        for bind in &mut bound.binds {
            bind.cursor = bind.cursor.take().map(|cursor| truncate_rows(cursor, cap));
        }
        bound
    })
}

#[tauri::command]
pub async fn commit_transaction(
    tx_id: String,
    tx_state: tauri::State<'_, TransactionState>,
) -> Result<(), String> {
    Box::pin(tx_state.commit(&tx_id)).await
}

#[tauri::command]
pub async fn rollback_transaction(
    tx_id: String,
    tx_state: tauri::State<'_, TransactionState>,
) -> Result<(), String> {
    Box::pin(tx_state.rollback(&tx_id)).await
}

#[tauri::command]
pub async fn list_transactions(
    tx_state: tauri::State<'_, TransactionState>,
) -> Result<Vec<String>, String> {
    Ok(tx_state.list_active_ids().await)
}

#[tauri::command]
pub async fn list_functions(
    kind: DatabaseKind,
    connection_string: String,
    database: Option<String>,
    schema: Option<String>,
    pool_state: tauri::State<'_, PoolState>,
    options: Option<super::execution::ExecutionOptions>,
) -> Result<Vec<FunctionInfo>, String> {
    run_schema_metadata(kind, options, async {
        create_adapter_from_string(
            kind,
            &connection_string,
            database.as_deref(),
            pool_state.inner().clone(),
        )?
        .list_functions(schema.as_deref())
        .await
    })
    .await
}

#[tauri::command]
pub async fn list_package_members(
    kind: DatabaseKind,
    connection_string: String,
    database: Option<String>,
    schema: Option<String>,
    pool_state: tauri::State<'_, PoolState>,
) -> Result<Vec<PackageMemberInfo>, String> {
    create_adapter_from_string(
        kind,
        &connection_string,
        database.as_deref(),
        pool_state.inner().clone(),
    )?
    .list_package_members(schema.as_deref())
    .await
}

#[tauri::command]
pub async fn get_function_definition(
    kind: DatabaseKind,
    connection_string: String,
    database: Option<String>,
    oid: String,
    pool_state: tauri::State<'_, PoolState>,
) -> Result<String, String> {
    create_adapter_from_string(
        kind,
        &connection_string,
        database.as_deref(),
        pool_state.inner().clone(),
    )?
    .get_function_definition(&oid)
    .await
}

#[tauri::command]
pub async fn list_procedures(
    kind: DatabaseKind,
    connection_string: String,
    database: Option<String>,
    schema: Option<String>,
    pool_state: tauri::State<'_, PoolState>,
    options: Option<super::execution::ExecutionOptions>,
) -> Result<Vec<FunctionInfo>, String> {
    run_schema_metadata(kind, options, async {
        create_adapter_from_string(
            kind,
            &connection_string,
            database.as_deref(),
            pool_state.inner().clone(),
        )?
        .list_procedures(schema.as_deref())
        .await
    })
    .await
}

#[tauri::command]
pub async fn compile_object(
    kind: DatabaseKind,
    connection_string: String,
    database: Option<String>,
    oid: String,
    object_type: String,
    pool_state: tauri::State<'_, PoolState>,
) -> Result<CompileResult, String> {
    create_adapter_from_string(
        kind,
        &connection_string,
        database.as_deref(),
        pool_state.inner().clone(),
    )?
    .compile_object(&oid, &object_type)
    .await
}

#[tauri::command]
pub async fn object_times(
    kind: DatabaseKind,
    connection_string: String,
    database: Option<String>,
    schema: String,
    name: String,
    pool_state: tauri::State<'_, PoolState>,
) -> Result<Vec<ObjectTimes>, String> {
    create_adapter_from_string(
        kind,
        &connection_string,
        database.as_deref(),
        pool_state.inner().clone(),
    )?
    .object_times(&schema, &name)
    .await
}

#[tauri::command]
pub async fn list_invalid_objects(
    kind: DatabaseKind,
    connection_string: String,
    database: Option<String>,
    schema: Option<String>,
    include_debug: Option<bool>,
    pool_state: tauri::State<'_, PoolState>,
) -> Result<Vec<InvalidObjectInfo>, String> {
    let adapter = create_adapter_from_string(
        kind,
        &connection_string,
        database.as_deref(),
        pool_state.inner().clone(),
    )?;
    let mut objects = adapter.list_invalid_objects(schema.as_deref()).await?;
    if include_debug == Some(true) {
        objects.extend(adapter.list_debug_compiled(schema.as_deref()).await?);
    }
    Ok(objects)
}

#[tauri::command]
pub async fn list_compile_errors(
    kind: DatabaseKind,
    connection_string: String,
    database: Option<String>,
    schema: Option<String>,
    pool_state: tauri::State<'_, PoolState>,
) -> Result<Vec<CompileErrorInfo>, String> {
    create_adapter_from_string(
        kind,
        &connection_string,
        database.as_deref(),
        pool_state.inner().clone(),
    )?
    .list_compile_errors(schema.as_deref())
    .await
}

#[tauri::command]
pub async fn compile_invalid_objects(
    kind: DatabaseKind,
    connection_string: String,
    database: Option<String>,
    schema: Option<String>,
    pool_state: tauri::State<'_, PoolState>,
) -> Result<Vec<InvalidCompileOutcome>, String> {
    create_adapter_from_string(
        kind,
        &connection_string,
        database.as_deref(),
        pool_state.inner().clone(),
    )?
    .compile_invalid_objects(schema.as_deref())
    .await
}

#[tauri::command]
pub async fn server_info(
    kind: DatabaseKind,
    connection_string: String,
    database: Option<String>,
    pool_state: tauri::State<'_, PoolState>,
) -> Result<super::oracle::info::ServerInfo, String> {
    create_adapter_from_string(
        kind,
        &connection_string,
        database.as_deref(),
        pool_state.inner().clone(),
    )?
    .server_info()
    .await
}

#[tauri::command]
pub async fn list_extensions(
    kind: DatabaseKind,
    connection_string: String,
    database: Option<String>,
    pool_state: tauri::State<'_, PoolState>,
) -> Result<Vec<ExtensionInfo>, String> {
    create_adapter_from_string(
        kind,
        &connection_string,
        database.as_deref(),
        pool_state.inner().clone(),
    )?
    .list_extensions()
    .await
}

#[tauri::command]
pub async fn validate_sql(
    kind: DatabaseKind,
    connection_string: String,
    database: Option<String>,
    sql: String,
    pool_state: tauri::State<'_, PoolState>,
) -> Result<(), String> {
    create_adapter_from_string(
        kind,
        &connection_string,
        database.as_deref(),
        pool_state.inner().clone(),
    )?
    .validate_sql(&sql)
    .await
}

#[tauri::command]
pub async fn list_proxy_users(
    kind: DatabaseKind,
    connection_string: String,
    database: Option<String>,
    pool_state: tauri::State<'_, PoolState>,
) -> Result<Vec<ProxyUserInfo>, String> {
    create_adapter_from_string(
        kind,
        &connection_string,
        database.as_deref(),
        pool_state.inner().clone(),
    )?
    .list_proxy_users()
    .await
}

#[tauri::command]
pub async fn list_principals(
    kind: DatabaseKind,
    connection_string: String,
    database: Option<String>,
    pool_state: tauri::State<'_, PoolState>,
) -> Result<super::principals::PrincipalList, String> {
    create_adapter_from_string(
        kind,
        &connection_string,
        database.as_deref(),
        pool_state.inner().clone(),
    )?
    .list_principals()
    .await
}

#[tauri::command]
pub async fn principal_detail(
    kind: DatabaseKind,
    connection_string: String,
    database: Option<String>,
    principal_kind: String,
    name: String,
    pool_state: tauri::State<'_, PoolState>,
) -> Result<super::principals::PrincipalDetail, String> {
    create_adapter_from_string(
        kind,
        &connection_string,
        database.as_deref(),
        pool_state.inner().clone(),
    )?
    .principal_detail(&principal_kind, &name)
    .await
}

#[tauri::command]
pub async fn principal_options(
    kind: DatabaseKind,
    connection_string: String,
    database: Option<String>,
    pool_state: tauri::State<'_, PoolState>,
) -> Result<super::principals::PrincipalOptions, String> {
    create_adapter_from_string(
        kind,
        &connection_string,
        database.as_deref(),
        pool_state.inner().clone(),
    )?
    .principal_options()
    .await
}

#[tauri::command]
pub async fn list_grantable_objects(
    kind: DatabaseKind,
    connection_string: String,
    database: Option<String>,
    owner: String,
    search: String,
    pool_state: tauri::State<'_, PoolState>,
) -> Result<Vec<super::principals::GrantableObject>, String> {
    create_adapter_from_string(
        kind,
        &connection_string,
        database.as_deref(),
        pool_state.inner().clone(),
    )?
    .list_grantable_objects(&owner, &search)
    .await
}

#[tauri::command]
pub async fn preview_principal_change(
    kind: DatabaseKind,
    connection_string: String,
    database: Option<String>,
    change: super::principals::PrincipalChange,
    pool_state: tauri::State<'_, PoolState>,
) -> Result<Vec<String>, String> {
    create_adapter_from_string(
        kind,
        &connection_string,
        database.as_deref(),
        pool_state.inner().clone(),
    )?
    .apply_principal_change(&change, true)
    .await
}

#[tauri::command]
pub async fn apply_principal_change(
    kind: DatabaseKind,
    connection_string: String,
    database: Option<String>,
    change: super::principals::PrincipalChange,
    pool_state: tauri::State<'_, PoolState>,
) -> Result<Vec<String>, String> {
    create_adapter_from_string(
        kind,
        &connection_string,
        database.as_deref(),
        pool_state.inner().clone(),
    )?
    .apply_principal_change(&change, false)
    .await
}

#[tauri::command]
pub async fn list_roles(
    kind: DatabaseKind,
    connection_string: String,
    database: Option<String>,
    pool_state: tauri::State<'_, PoolState>,
) -> Result<Vec<RoleInfo>, String> {
    create_adapter_from_string(
        kind,
        &connection_string,
        database.as_deref(),
        pool_state.inner().clone(),
    )?
    .list_roles()
    .await
}

#[tauri::command]
pub async fn create_role(
    kind: DatabaseKind,
    connection_string: String,
    database: Option<String>,
    options: CreateRoleOptions,
    pool_state: tauri::State<'_, PoolState>,
) -> Result<(), String> {
    create_adapter_from_string(
        kind,
        &connection_string,
        database.as_deref(),
        pool_state.inner().clone(),
    )?
    .create_role(&options)
    .await
}

#[tauri::command]
pub async fn alter_role(
    kind: DatabaseKind,
    connection_string: String,
    database: Option<String>,
    options: AlterRoleOptions,
    pool_state: tauri::State<'_, PoolState>,
) -> Result<(), String> {
    create_adapter_from_string(
        kind,
        &connection_string,
        database.as_deref(),
        pool_state.inner().clone(),
    )?
    .alter_role(&options)
    .await
}

#[tauri::command]
pub async fn drop_role(
    kind: DatabaseKind,
    connection_string: String,
    database: Option<String>,
    name: String,
    pool_state: tauri::State<'_, PoolState>,
) -> Result<(), String> {
    create_adapter_from_string(
        kind,
        &connection_string,
        database.as_deref(),
        pool_state.inner().clone(),
    )?
    .drop_role(&name)
    .await
}

#[tauri::command]
pub async fn list_role_privileges(
    kind: DatabaseKind,
    connection_string: String,
    database: Option<String>,
    role_name: String,
    pool_state: tauri::State<'_, PoolState>,
) -> Result<RolePrivileges, String> {
    create_adapter_from_string(
        kind,
        &connection_string,
        database.as_deref(),
        pool_state.inner().clone(),
    )?
    .list_role_privileges(&role_name)
    .await
}

#[tauri::command]
pub async fn modify_privilege(
    kind: DatabaseKind,
    connection_string: String,
    database: Option<String>,
    change: PrivilegeChange,
    pool_state: tauri::State<'_, PoolState>,
) -> Result<(), String> {
    create_adapter_from_string(
        kind,
        &connection_string,
        database.as_deref(),
        pool_state.inner().clone(),
    )?
    .modify_privilege(&change)
    .await
}

#[tauri::command]
pub async fn list_foreign_keys(
    kind: DatabaseKind,
    connection_string: String,
    database: Option<String>,
    schema: String,
    table: String,
    pool_state: tauri::State<'_, PoolState>,
    options: Option<super::execution::ExecutionOptions>,
) -> Result<Vec<ForeignKeyInfo>, String> {
    run_schema_metadata(kind, options, async {
        create_adapter_from_string(
            kind,
            &connection_string,
            database.as_deref(),
            pool_state.inner().clone(),
        )?
        .list_foreign_keys(&schema, &table)
        .await
    })
    .await
}

#[tauri::command]
pub async fn get_er_schema(
    kind: DatabaseKind,
    connection_string: String,
    database: Option<String>,
    schema: Option<String>,
    pool_state: tauri::State<'_, PoolState>,
    options: Option<super::execution::ExecutionOptions>,
) -> Result<ERSchema, String> {
    run_schema_metadata(kind, options, async {
        create_adapter_from_string(
            kind,
            &connection_string,
            database.as_deref(),
            pool_state.inner().clone(),
        )?
        .get_er_schema(schema.as_deref())
        .await
    })
    .await
}

#[tauri::command]
pub async fn drop_table(
    kind: DatabaseKind,
    connection_string: String,
    database: Option<String>,
    schema: String,
    table: String,
    pool_state: tauri::State<'_, PoolState>,
) -> Result<(), String> {
    create_adapter_from_string(
        kind,
        &connection_string,
        database.as_deref(),
        pool_state.inner().clone(),
    )?
    .drop_table(&schema, &table)
    .await
}

#[tauri::command]
pub async fn truncate_table(
    kind: DatabaseKind,
    connection_string: String,
    database: Option<String>,
    schema: String,
    table: String,
    pool_state: tauri::State<'_, PoolState>,
) -> Result<(), String> {
    create_adapter_from_string(
        kind,
        &connection_string,
        database.as_deref(),
        pool_state.inner().clone(),
    )?
    .truncate_table(&schema, &table)
    .await
}

#[tauri::command]
pub async fn list_triggers(
    kind: DatabaseKind,
    connection_string: String,
    database: Option<String>,
    schema: String,
    table: String,
    pool_state: tauri::State<'_, PoolState>,
) -> Result<Vec<TriggerInfo>, String> {
    create_adapter_from_string(
        kind,
        &connection_string,
        database.as_deref(),
        pool_state.inner().clone(),
    )?
    .list_triggers(&schema, &table)
    .await
}

#[tauri::command]
pub async fn list_table_columns_detailed(
    kind: DatabaseKind,
    connection_string: String,
    database: Option<String>,
    schema: String,
    table: String,
    with_table_context: Option<bool>,
    pool_state: tauri::State<'_, PoolState>,
) -> Result<super::column_metadata::ColumnDetailsResponse, String> {
    use super::column_metadata::ColumnDetailsResponse;
    let adapter = create_adapter_from_string(
        kind,
        &connection_string,
        database.as_deref(),
        pool_state.inner().clone(),
    )?;
    if with_table_context == Some(true) {
        adapter
            .describe_table_columns(&schema, &table)
            .await
            .map(ColumnDetailsResponse::Table)
    } else {
        adapter
            .list_table_column_metadata(&schema, &table)
            .await
            .map(ColumnDetailsResponse::Columns)
    }
}

#[tauri::command]
pub async fn list_import_columns(
    kind: DatabaseKind,
    connection_string: String,
    database: Option<String>,
    schema: String,
    table: String,
    pool_state: tauri::State<'_, PoolState>,
) -> Result<Vec<crate::db::ImportColumnInfo>, String> {
    let adapter = create_adapter_from_string(
        kind,
        &connection_string,
        database.as_deref(),
        pool_state.inner().clone(),
    )?;
    match super::import::Dialect::from_kind(kind) {
        Some(dialect) => {
            super::import::list_import_columns(dialect, adapter.as_ref(), &schema, &table).await
        }
        None => adapter.list_import_columns(&schema, &table).await,
    }
}

#[tauri::command]
pub async fn csv_import(
    kind: DatabaseKind,
    connection_string: String,
    database: Option<String>,
    request: crate::db::CsvImportRequest,
    app: tauri::AppHandle,
    options: Option<super::execution::ExecutionOptions>,
    pool_state: tauri::State<'_, PoolState>,
) -> Result<crate::db::CsvImportOutcome, String> {
    use tauri::Emitter;
    if let Some(source) = &request.file {
        use tauri_plugin_fs::FsExt;
        if !app.fs_scope().is_allowed(&source.path) {
            return Err(
                "CSV-Datei wurde nicht zum Zugriff freigegeben. Bitte erneut wählen.".into(),
            );
        }
    }
    let job_id = options.as_ref().and_then(|options| options.job_id.clone());
    super::execution::with_progress(
        move |rows| {
            let _ = app.emit(
                "csv-import-progress",
                serde_json::json!({ "jobId": job_id, "rows": rows }),
            );
        },
        super::execution::run(
            options,
            true,
            run_csv_import(
                kind,
                &connection_string,
                database.as_deref(),
                pool_state.inner().clone(),
                &request,
            ),
        ),
    )
    .await
}

pub async fn run_csv_import(
    kind: DatabaseKind,
    connection_string: &str,
    database: Option<&str>,
    pool: PoolState,
    request: &crate::db::CsvImportRequest,
) -> Result<crate::db::CsvImportOutcome, String> {
    if !kind.capabilities().csv_import {
        return Err("Dateiimport wird für diesen Datenbanktyp nicht unterstützt.".into());
    }
    match super::import::Dialect::from_kind(kind) {
        Some(super::import::Dialect::Postgres) | None => {
            create_adapter_from_string(kind, connection_string, database, pool)?
                .csv_import(request)
                .await
        }
        Some(_) => super::import::import(kind, connection_string, database, pool, request).await,
    }
}

#[tauri::command]
pub async fn add_column(
    kind: DatabaseKind,
    connection_string: String,
    database: Option<String>,
    schema: String,
    table: String,
    column: AddColumnRequest,
    pool_state: tauri::State<'_, PoolState>,
) -> Result<(), String> {
    create_adapter_from_string(
        kind,
        &connection_string,
        database.as_deref(),
        pool_state.inner().clone(),
    )?
    .add_column(&schema, &table, &column)
    .await
}

#[tauri::command]
pub async fn alter_column(
    kind: DatabaseKind,
    connection_string: String,
    database: Option<String>,
    schema: String,
    table: String,
    changes: AlterColumnRequest,
    pool_state: tauri::State<'_, PoolState>,
) -> Result<(), String> {
    create_adapter_from_string(
        kind,
        &connection_string,
        database.as_deref(),
        pool_state.inner().clone(),
    )?
    .alter_column(&schema, &table, &changes)
    .await
}

#[tauri::command]
pub async fn drop_column(
    kind: DatabaseKind,
    connection_string: String,
    database: Option<String>,
    schema: String,
    table: String,
    column: String,
    cascade: Option<bool>,
    pool_state: tauri::State<'_, PoolState>,
) -> Result<(), String> {
    let adapter = create_adapter_from_string(
        kind,
        &connection_string,
        database.as_deref(),
        pool_state.inner().clone(),
    )?;
    if cascade.unwrap_or(false) {
        adapter.drop_column_cascade(&schema, &table, &column).await
    } else {
        adapter.drop_column(&schema, &table, &column).await
    }
}

#[tauri::command]
pub async fn list_sequences(
    kind: DatabaseKind,
    connection_string: String,
    database: Option<String>,
    schema: Option<String>,
    pool_state: tauri::State<'_, PoolState>,
) -> Result<Vec<SequenceInfo>, String> {
    create_adapter_from_string(
        kind,
        &connection_string,
        database.as_deref(),
        pool_state.inner().clone(),
    )?
    .list_sequences(schema.as_deref())
    .await
}

#[tauri::command]
pub async fn alter_sequence(
    kind: DatabaseKind,
    connection_string: String,
    database: Option<String>,
    schema: String,
    name: String,
    changes: AlterSequenceRequest,
    pool_state: tauri::State<'_, PoolState>,
) -> Result<(), String> {
    create_adapter_from_string(
        kind,
        &connection_string,
        database.as_deref(),
        pool_state.inner().clone(),
    )?
    .alter_sequence(&schema, &name, &changes)
    .await
}

#[tauri::command]
pub async fn table_comment(
    kind: DatabaseKind,
    connection_string: String,
    database: Option<String>,
    schema: String,
    table: String,
    pool_state: tauri::State<'_, PoolState>,
) -> Result<Option<String>, String> {
    create_adapter_from_string(
        kind,
        &connection_string,
        database.as_deref(),
        pool_state.inner().clone(),
    )?
    .table_comment(&schema, &table)
    .await
}

#[tauri::command]
pub async fn list_indexes(
    kind: DatabaseKind,
    connection_string: String,
    database: Option<String>,
    schema: String,
    table: String,
    pool_state: tauri::State<'_, PoolState>,
) -> Result<Vec<super::index_metadata::IndexMetadata>, String> {
    create_adapter_from_string(
        kind,
        &connection_string,
        database.as_deref(),
        pool_state.inner().clone(),
    )?
    .list_index_metadata(&schema, &table)
    .await
}

#[tauri::command]
pub async fn list_constraints(
    kind: DatabaseKind,
    connection_string: String,
    database: Option<String>,
    schema: String,
    table: String,
    pool_state: tauri::State<'_, PoolState>,
) -> Result<Vec<ConstraintInfo>, String> {
    create_adapter_from_string(
        kind,
        &connection_string,
        database.as_deref(),
        pool_state.inner().clone(),
    )?
    .list_constraints(&schema, &table)
    .await
}

#[tauri::command]
pub async fn install_extension(
    kind: DatabaseKind,
    connection_string: String,
    database: Option<String>,
    name: String,
    schema: Option<String>,
    pool_state: tauri::State<'_, PoolState>,
) -> Result<(), String> {
    create_adapter_from_string(
        kind,
        &connection_string,
        database.as_deref(),
        pool_state.inner().clone(),
    )?
    .install_extension(&name, schema.as_deref())
    .await
}

#[tauri::command]
pub async fn uninstall_extension(
    kind: DatabaseKind,
    connection_string: String,
    database: Option<String>,
    name: String,
    cascade: Option<bool>,
    pool_state: tauri::State<'_, PoolState>,
) -> Result<(), String> {
    create_adapter_from_string(
        kind,
        &connection_string,
        database.as_deref(),
        pool_state.inner().clone(),
    )?
    .uninstall_extension(&name, cascade.unwrap_or(false))
    .await
}

#[tauri::command]
pub async fn list_available_extensions(
    kind: DatabaseKind,
    connection_string: String,
    database: Option<String>,
    pool_state: tauri::State<'_, PoolState>,
) -> Result<Vec<AvailableExtensionInfo>, String> {
    create_adapter_from_string(
        kind,
        &connection_string,
        database.as_deref(),
        pool_state.inner().clone(),
    )?
    .list_available_extensions()
    .await
}

#[tauri::command]
pub async fn execute_script(
    kind: DatabaseKind,
    connection_string: String,
    database: Option<String>,
    sql: String,
    pool_state: tauri::State<'_, PoolState>,
    options: Option<super::execution::ExecutionOptions>,
) -> Result<Vec<ScriptStatementResult>, String> {
    super::execution::run(
        options,
        matches!(
            kind,
            DatabaseKind::Postgres
                | DatabaseKind::Sqlite
                | DatabaseKind::Duckdb
                | DatabaseKind::Mysql
                | DatabaseKind::Athena
                | DatabaseKind::Jdbc
                | DatabaseKind::Workspace
        ),
        async {
            create_adapter_from_string(
                kind,
                &connection_string,
                database.as_deref(),
                pool_state.inner().clone(),
            )?
            .execute_script(&sql)
            .await
        },
    )
    .await
}

#[tauri::command]
pub async fn create_table(
    kind: DatabaseKind,
    connection_string: String,
    database: Option<String>,
    request: CreateTableRequest,
    pool_state: tauri::State<'_, PoolState>,
) -> Result<(), String> {
    create_adapter_from_string(
        kind,
        &connection_string,
        database.as_deref(),
        pool_state.inner().clone(),
    )?
    .create_table(&request)
    .await
}

#[tauri::command]
pub async fn preview_create_table_ddl(
    kind: DatabaseKind,
    connection_string: String,
    database: Option<String>,
    request: CreateTableRequest,
    pool_state: tauri::State<'_, PoolState>,
) -> Result<String, String> {
    create_adapter_from_string(
        kind,
        &connection_string,
        database.as_deref(),
        pool_state.inner().clone(),
    )?
    .preview_create_table_ddl(&request)
    .await
}

#[tauri::command]
pub async fn preview_constraint_change(
    kind: DatabaseKind,
    schema: String,
    table: String,
    change: super::constraints::ConstraintChange,
) -> Result<String, String> {
    super::constraints::preview_change(kind, &schema, &table, &change)
}

#[tauri::command]
pub async fn apply_constraint_change(
    kind: DatabaseKind,
    connection_string: String,
    database: Option<String>,
    schema: String,
    table: String,
    change: super::constraints::ConstraintChange,
    pool_state: tauri::State<'_, PoolState>,
) -> Result<String, String> {
    if super::connection::connection_string_is_read_only(&connection_string) {
        return Err(
            "Lesemodus: Diese Verbindung ist schreibgeschützt. Modus in den Verbindungseinstellungen ändern und neu verbinden."
                .to_string(),
        );
    }
    let sql = super::constraints::preview_change(kind, &schema, &table, &change)?;
    create_adapter_from_string(
        kind,
        &connection_string,
        database.as_deref(),
        pool_state.inner().clone(),
    )?
    .execute_query(&sql)
    .await?;
    Ok(sql)
}

#[tauri::command]
pub async fn column_value_options(
    kind: DatabaseKind,
    connection_string: String,
    database: Option<String>,
    schema: String,
    table: String,
    pool_state: tauri::State<'_, PoolState>,
) -> Result<Vec<super::constraints::ColumnValueOptions>, String> {
    create_adapter_from_string(
        kind,
        &connection_string,
        database.as_deref(),
        pool_state.inner().clone(),
    )?
    .column_value_options(&schema, &table)
    .await
}

#[tauri::command]
pub async fn explain_query(
    kind: DatabaseKind,
    connection_string: String,
    database: Option<String>,
    sql: String,
    analyze: bool,
    pool_state: tauri::State<'_, PoolState>,
    options: Option<super::execution::ExecutionOptions>,
) -> Result<serde_json::Value, String> {
    super::execution::run_query(options, kind.capabilities().query_cancel, async {
        create_adapter_from_string(
            kind,
            &connection_string,
            database.as_deref(),
            pool_state.inner().clone(),
        )?
        .explain_query(&sql, analyze)
        .await
    })
    .await
}

#[tauri::command]
pub async fn list_materialized_views(
    kind: DatabaseKind,
    connection_string: String,
    database: Option<String>,
    schema: Option<String>,
    pool_state: tauri::State<'_, PoolState>,
) -> Result<Vec<super::MatviewInfo>, String> {
    create_adapter_from_string(
        kind,
        &connection_string,
        database.as_deref(),
        pool_state.inner().clone(),
    )?
    .list_materialized_views(schema.as_deref())
    .await
}

#[tauri::command]
pub async fn refresh_materialized_view(
    kind: DatabaseKind,
    connection_string: String,
    database: Option<String>,
    schema: String,
    name: String,
    concurrently: bool,
    pool_state: tauri::State<'_, PoolState>,
) -> Result<(), String> {
    create_adapter_from_string(
        kind,
        &connection_string,
        database.as_deref(),
        pool_state.inner().clone(),
    )?
    .refresh_materialized_view(&schema, &name, concurrently)
    .await
}

#[tauri::command]
pub async fn drop_materialized_view(
    kind: DatabaseKind,
    connection_string: String,
    database: Option<String>,
    schema: String,
    name: String,
    pool_state: tauri::State<'_, PoolState>,
) -> Result<(), String> {
    create_adapter_from_string(
        kind,
        &connection_string,
        database.as_deref(),
        pool_state.inner().clone(),
    )?
    .drop_materialized_view(&schema, &name)
    .await
}

#[tauri::command]
pub async fn create_materialized_view(
    kind: DatabaseKind,
    connection_string: String,
    database: Option<String>,
    request: CreateMatviewRequest,
    pool_state: tauri::State<'_, PoolState>,
) -> Result<(), String> {
    create_adapter_from_string(
        kind,
        &connection_string,
        database.as_deref(),
        pool_state.inner().clone(),
    )?
    .create_materialized_view(&request)
    .await
}

#[tauri::command]
pub async fn get_table_rls(
    kind: DatabaseKind,
    connection_string: String,
    database: Option<String>,
    schema: String,
    table: String,
    pool_state: tauri::State<'_, PoolState>,
) -> Result<super::TableRlsInfo, String> {
    create_adapter_from_string(
        kind,
        &connection_string,
        database.as_deref(),
        pool_state.inner().clone(),
    )?
    .get_table_rls(&schema, &table)
    .await
}

#[tauri::command]
pub async fn set_table_rls(
    kind: DatabaseKind,
    connection_string: String,
    database: Option<String>,
    schema: String,
    table: String,
    enabled: bool,
    force: bool,
    pool_state: tauri::State<'_, PoolState>,
) -> Result<(), String> {
    create_adapter_from_string(
        kind,
        &connection_string,
        database.as_deref(),
        pool_state.inner().clone(),
    )?
    .set_table_rls(&schema, &table, enabled, force)
    .await
}

#[tauri::command]
pub async fn create_policy(
    kind: DatabaseKind,
    connection_string: String,
    database: Option<String>,
    schema: String,
    table: String,
    policy: CreatePolicyRequest,
    pool_state: tauri::State<'_, PoolState>,
) -> Result<(), String> {
    create_adapter_from_string(
        kind,
        &connection_string,
        database.as_deref(),
        pool_state.inner().clone(),
    )?
    .create_policy(&schema, &table, &policy)
    .await
}

#[tauri::command]
pub async fn drop_policy(
    kind: DatabaseKind,
    connection_string: String,
    database: Option<String>,
    schema: String,
    table: String,
    name: String,
    pool_state: tauri::State<'_, PoolState>,
) -> Result<(), String> {
    create_adapter_from_string(
        kind,
        &connection_string,
        database.as_deref(),
        pool_state.inner().clone(),
    )?
    .drop_policy(&schema, &table, &name)
    .await
}

#[tauri::command]
pub async fn get_partition_info(
    kind: DatabaseKind,
    connection_string: String,
    database: Option<String>,
    schema: String,
    table: String,
    pool_state: tauri::State<'_, PoolState>,
) -> Result<super::PartitionInfo, String> {
    create_adapter_from_string(
        kind,
        &connection_string,
        database.as_deref(),
        pool_state.inner().clone(),
    )?
    .get_partition_info(&schema, &table)
    .await
}

#[tauri::command]
pub async fn detach_partition(
    kind: DatabaseKind,
    connection_string: String,
    database: Option<String>,
    parent_schema: String,
    parent_table: String,
    child_schema: String,
    child_table: String,
    pool_state: tauri::State<'_, PoolState>,
) -> Result<(), String> {
    create_adapter_from_string(
        kind,
        &connection_string,
        database.as_deref(),
        pool_state.inner().clone(),
    )?
    .detach_partition(&parent_schema, &parent_table, &child_schema, &child_table)
    .await
}

#[tauri::command]
pub async fn attach_partition(
    kind: DatabaseKind,
    connection_string: String,
    database: Option<String>,
    parent_schema: String,
    parent_table: String,
    child_schema: String,
    child_table: String,
    bound: String,
    pool_state: tauri::State<'_, PoolState>,
) -> Result<(), String> {
    create_adapter_from_string(
        kind,
        &connection_string,
        database.as_deref(),
        pool_state.inner().clone(),
    )?
    .attach_partition(
        &parent_schema,
        &parent_table,
        &child_schema,
        &child_table,
        &bound,
    )
    .await
}

#[tauri::command]
pub async fn list_publications(
    kind: DatabaseKind,
    connection_string: String,
    database: Option<String>,
    pool_state: tauri::State<'_, PoolState>,
) -> Result<Vec<super::PublicationInfo>, String> {
    create_adapter_from_string(
        kind,
        &connection_string,
        database.as_deref(),
        pool_state.inner().clone(),
    )?
    .list_publications()
    .await
}

#[tauri::command]
pub async fn create_publication(
    kind: DatabaseKind,
    connection_string: String,
    database: Option<String>,
    request: CreatePublicationRequest,
    pool_state: tauri::State<'_, PoolState>,
) -> Result<(), String> {
    create_adapter_from_string(
        kind,
        &connection_string,
        database.as_deref(),
        pool_state.inner().clone(),
    )?
    .create_publication(&request)
    .await
}

#[tauri::command]
pub async fn drop_publication(
    kind: DatabaseKind,
    connection_string: String,
    database: Option<String>,
    name: String,
    pool_state: tauri::State<'_, PoolState>,
) -> Result<(), String> {
    create_adapter_from_string(
        kind,
        &connection_string,
        database.as_deref(),
        pool_state.inner().clone(),
    )?
    .drop_publication(&name)
    .await
}

#[tauri::command]
pub async fn list_subscriptions(
    kind: DatabaseKind,
    connection_string: String,
    database: Option<String>,
    pool_state: tauri::State<'_, PoolState>,
) -> Result<Vec<super::SubscriptionInfo>, String> {
    create_adapter_from_string(
        kind,
        &connection_string,
        database.as_deref(),
        pool_state.inner().clone(),
    )?
    .list_subscriptions()
    .await
}

#[tauri::command]
pub async fn create_subscription(
    kind: DatabaseKind,
    connection_string: String,
    database: Option<String>,
    request: CreateSubscriptionRequest,
    pool_state: tauri::State<'_, PoolState>,
) -> Result<(), String> {
    create_adapter_from_string(
        kind,
        &connection_string,
        database.as_deref(),
        pool_state.inner().clone(),
    )?
    .create_subscription(&request)
    .await
}

#[tauri::command]
pub async fn drop_subscription(
    kind: DatabaseKind,
    connection_string: String,
    database: Option<String>,
    name: String,
    pool_state: tauri::State<'_, PoolState>,
) -> Result<(), String> {
    create_adapter_from_string(
        kind,
        &connection_string,
        database.as_deref(),
        pool_state.inner().clone(),
    )?
    .drop_subscription(&name)
    .await
}

#[tauri::command]
pub async fn list_sessions(
    kind: DatabaseKind,
    connection_string: String,
    database: Option<String>,
    pool_state: tauri::State<'_, PoolState>,
) -> Result<Vec<super::SessionInfo>, String> {
    create_adapter_from_string(
        kind,
        &connection_string,
        database.as_deref(),
        pool_state.inner().clone(),
    )?
    .list_sessions()
    .await
}

#[tauri::command]
pub async fn cancel_session(
    kind: DatabaseKind,
    connection_string: String,
    database: Option<String>,
    pid: i32,
    pool_state: tauri::State<'_, PoolState>,
) -> Result<bool, String> {
    create_adapter_from_string(
        kind,
        &connection_string,
        database.as_deref(),
        pool_state.inner().clone(),
    )?
    .cancel_session(pid)
    .await
}

#[tauri::command]
pub async fn terminate_session(
    kind: DatabaseKind,
    connection_string: String,
    database: Option<String>,
    pid: i32,
    pool_state: tauri::State<'_, PoolState>,
) -> Result<bool, String> {
    create_adapter_from_string(
        kind,
        &connection_string,
        database.as_deref(),
        pool_state.inner().clone(),
    )?
    .terminate_session(pid)
    .await
}

#[tauri::command]
pub async fn list_locks(
    kind: DatabaseKind,
    connection_string: String,
    database: Option<String>,
    pool_state: tauri::State<'_, PoolState>,
) -> Result<Vec<super::LockInfo>, String> {
    create_adapter_from_string(
        kind,
        &connection_string,
        database.as_deref(),
        pool_state.inner().clone(),
    )?
    .list_locks()
    .await
}

#[tauri::command]
pub async fn live_metrics(
    kind: DatabaseKind,
    connection_string: String,
    database: Option<String>,
    include_details: bool,
    pool_state: tauri::State<'_, PoolState>,
) -> Result<super::LiveMetrics, String> {
    create_adapter_from_string(
        kind,
        &connection_string,
        database.as_deref(),
        pool_state.inner().clone(),
    )?
    .live_metrics(include_details)
    .await
}

#[tauri::command]
pub async fn list_enums(
    kind: DatabaseKind,
    connection_string: String,
    database: Option<String>,
    schema: Option<String>,
    pool_state: tauri::State<'_, PoolState>,
) -> Result<Vec<super::EnumInfo>, String> {
    create_adapter_from_string(
        kind,
        &connection_string,
        database.as_deref(),
        pool_state.inner().clone(),
    )?
    .list_enums(schema.as_deref())
    .await
}

#[tauri::command]
pub async fn create_schema(
    kind: DatabaseKind,
    connection_string: String,
    database: Option<String>,
    name: String,
    pool_state: tauri::State<'_, PoolState>,
) -> Result<(), String> {
    create_adapter_from_string(
        kind,
        &connection_string,
        database.as_deref(),
        pool_state.inner().clone(),
    )?
    .create_schema(&name)
    .await
}

#[tauri::command]
pub async fn drop_schema(
    kind: DatabaseKind,
    connection_string: String,
    database: Option<String>,
    name: String,
    cascade: bool,
    pool_state: tauri::State<'_, PoolState>,
) -> Result<(), String> {
    create_adapter_from_string(
        kind,
        &connection_string,
        database.as_deref(),
        pool_state.inner().clone(),
    )?
    .drop_schema(&name, cascade)
    .await
}

#[tauri::command]
pub async fn get_schema_map(
    kind: DatabaseKind,
    connection_string: String,
    database: Option<String>,
    schema: String,
    pool_state: tauri::State<'_, PoolState>,
) -> Result<crate::mcp::SchemaMap, String> {
    if !crate::mcp::schema_map_supported(kind) {
        return Ok(crate::mcp::SchemaMap::default());
    }
    let adapter = create_adapter_from_string(
        kind,
        &connection_string,
        database.as_deref(),
        pool_state.inner().clone(),
    )?;
    crate::mcp::schema_map(adapter.as_ref(), kind, &schema).await
}

#[tauri::command]
pub async fn get_database_overview(
    kind: DatabaseKind,
    connection_string: String,
    database: Option<String>,
    pool_state: tauri::State<'_, PoolState>,
) -> Result<super::DatabaseOverview, String> {
    create_adapter_from_string(
        kind,
        &connection_string,
        database.as_deref(),
        pool_state.inner().clone(),
    )?
    .get_database_overview()
    .await
}

#[tauri::command]
pub async fn set_server_output(
    kind: DatabaseKind,
    connection_string: String,
    database: Option<String>,
    enabled: bool,
    pool_state: tauri::State<'_, PoolState>,
) -> Result<(), String> {
    let adapter = create_adapter_from_string(
        kind,
        &connection_string,
        database.as_deref(),
        pool_state.inner().clone(),
    )?;
    super::server_output::set_enabled(
        &output_key(&connection_string, database.as_deref()),
        enabled,
    );
    adapter.set_server_output(enabled).await
}

#[tauri::command]
pub async fn take_server_output(
    kind: DatabaseKind,
    connection_string: String,
    database: Option<String>,
    pool_state: tauri::State<'_, PoolState>,
) -> Result<Vec<super::server_output::ServerMessage>, String> {
    take_output(
        kind,
        &connection_string,
        database.as_deref(),
        pool_state.inner().clone(),
    )
    .await
}

pub(crate) async fn take_output(
    kind: DatabaseKind,
    connection_string: &str,
    database: Option<&str>,
    pool: PoolState,
) -> Result<Vec<super::server_output::ServerMessage>, String> {
    let adapter = create_adapter_from_string(kind, connection_string, database, pool)?;
    let mut messages = super::server_output::take(&output_key(connection_string, database));
    messages.extend(adapter.take_server_output().await?);
    Ok(messages)
}

#[tauri::command]
pub async fn preview_object_ddl(
    kind: DatabaseKind,
    connection_string: String,
    database: Option<String>,
    request: ObjectDdlRequest,
    pool_state: tauri::State<'_, PoolState>,
) -> Result<String, String> {
    create_adapter_from_string(
        kind,
        &connection_string,
        database.as_deref(),
        pool_state.inner().clone(),
    )?
    .preview_object_ddl(&request)
    .await
}

#[tauri::command]
pub async fn execute_object_ddl(
    kind: DatabaseKind,
    connection_string: String,
    database: Option<String>,
    request: ObjectDdlRequest,
    pool_state: tauri::State<'_, PoolState>,
) -> Result<(), String> {
    create_adapter_from_string(
        kind,
        &connection_string,
        database.as_deref(),
        pool_state.inner().clone(),
    )?
    .execute_object_ddl(&request)
    .await
}

#[tauri::command]
pub async fn object_audit_info(
    kind: DatabaseKind,
    connection_string: String,
    database: Option<String>,
    schema: String,
    name: String,
    object_type: String,
    pool_state: tauri::State<'_, PoolState>,
) -> Result<ObjectAuditInfo, String> {
    create_adapter_from_string(
        kind,
        &connection_string,
        database.as_deref(),
        pool_state.inner().clone(),
    )?
    .object_audit_info(&schema, &name, &object_type)
    .await
}

#[tauri::command]
pub async fn list_schema_copy_objects(
    kind: DatabaseKind,
    connection_string: String,
    database: Option<String>,
    source_schema: String,
    target_schema: String,
    object_type: String,
    pool_state: tauri::State<'_, PoolState>,
) -> Result<Vec<super::SchemaObjectEntry>, String> {
    create_adapter_from_string(
        kind,
        &connection_string,
        database.as_deref(),
        pool_state.inner().clone(),
    )?
    .list_schema_copy_objects(&source_schema, &target_schema, &object_type)
    .await
}

#[tauri::command]
#[allow(
    clippy::too_many_arguments,
    reason = "Tauri command parameters mirror the frontend invoke payload"
)]
pub async fn preview_schema_object_copy(
    kind: DatabaseKind,
    connection_string: String,
    database: Option<String>,
    source_schema: String,
    target_schema: String,
    object_type: String,
    name: String,
    target_connection_string: Option<String>,
    target_database: Option<String>,
    pool_state: tauri::State<'_, PoolState>,
) -> Result<String, String> {
    let pool = pool_state.inner().clone();
    let adapter =
        create_adapter_from_string(kind, &connection_string, database.as_deref(), pool.clone())?;
    let Some(target_connection_string) = target_connection_string else {
        return adapter
            .preview_schema_object_copy(&source_schema, &target_schema, &object_type, &name)
            .await;
    };
    let target = create_adapter_from_string(
        kind,
        &target_connection_string,
        target_database.as_deref(),
        pool,
    )?;
    adapter
        .preview_schema_object_copy_into(
            target.as_ref(),
            &source_schema,
            &target_schema,
            &object_type,
            &name,
        )
        .await
}

#[tauri::command]
pub async fn execute_schema_object_copy(
    kind: DatabaseKind,
    connection_string: String,
    database: Option<String>,
    source_schema: String,
    target_schema: String,
    object_type: String,
    name: String,
    pool_state: tauri::State<'_, PoolState>,
) -> Result<String, String> {
    create_adapter_from_string(
        kind,
        &connection_string,
        database.as_deref(),
        pool_state.inner().clone(),
    )?
    .execute_schema_object_copy(&source_schema, &target_schema, &object_type, &name)
    .await
}

#[tauri::command]
pub async fn copy_schema_table_data(
    kind: DatabaseKind,
    connection_string: String,
    database: Option<String>,
    source_schema: String,
    target_schema: String,
    name: String,
    limit: i64,
    pool_state: tauri::State<'_, PoolState>,
) -> Result<crate::db::SchemaDataCopy, String> {
    create_adapter_from_string(
        kind,
        &connection_string,
        database.as_deref(),
        pool_state.inner().clone(),
    )?
    .copy_schema_table_data(&source_schema, &target_schema, &name, limit)
    .await
}

#[tauri::command]
pub async fn backup_probe(
    kind: DatabaseKind,
    connection_string: String,
    database: Option<String>,
    tool_paths: Option<std::collections::HashMap<String, String>>,
    pool_state: tauri::State<'_, PoolState>,
) -> Result<super::backup::BackupProbe, String> {
    Ok(super::backup::probe(
        kind,
        &connection_string,
        database.as_deref(),
        &tool_paths.unwrap_or_default(),
        pool_state.inner().clone(),
    )
    .await)
}

fn backup_emitter(app: tauri::AppHandle) -> super::backup::Emit {
    use tauri::Emitter;
    std::sync::Arc::new(move |event: &str, payload: serde_json::Value| {
        let _ = app.emit(event, payload);
    })
}

#[tauri::command]
pub async fn run_backup(
    kind: DatabaseKind,
    connection_string: String,
    database: Option<String>,
    request: super::backup::BackupRequest,
    options: Option<super::execution::ExecutionOptions>,
    app: tauri::AppHandle,
    pool_state: tauri::State<'_, PoolState>,
) -> Result<super::backup::BackupOutcome, String> {
    let job_id = options.as_ref().and_then(|options| options.job_id.clone());
    let pool = pool_state.inner().clone();
    super::execution::run(options, true, async {
        super::backup::backup(
            kind,
            &connection_string,
            database.as_deref(),
            &request,
            backup_emitter(app),
            job_id,
            pool,
        )
        .await
    })
    .await
}

#[tauri::command]
pub async fn run_restore(
    kind: DatabaseKind,
    connection_string: String,
    database: Option<String>,
    request: super::backup::BackupRequest,
    options: Option<super::execution::ExecutionOptions>,
    app: tauri::AppHandle,
    pool_state: tauri::State<'_, PoolState>,
) -> Result<super::backup::BackupOutcome, String> {
    let job_id = options.as_ref().and_then(|options| options.job_id.clone());
    let pool = pool_state.inner().clone();
    super::execution::run(options, true, async {
        super::backup::restore(
            kind,
            &connection_string,
            database.as_deref(),
            &request,
            backup_emitter(app),
            job_id,
            pool,
        )
        .await
    })
    .await
}

#[tauri::command]
pub fn cancel_state(job_id: String) -> Result<Option<super::execution::Stuck>, String> {
    super::execution::cancel_state(&job_id)
}

#[tauri::command]
pub fn cancel_execution(job_id: String) -> Result<bool, String> {
    super::execution::cancel(&job_id)
}

#[tauri::command]
pub async fn read_table_snapshot(
    kind: DatabaseKind,
    connection_string: String,
    database: Option<String>,
    request: super::snapshot::SnapshotRequest,
    options: Option<super::execution::ExecutionOptions>,
) -> Result<TableData, String> {
    if kind != DatabaseKind::Postgres {
        return Err("Ein konsistenter Export-Snapshot ist nur für PostgreSQL verfügbar.".into());
    }
    super::execution::run(
        options,
        true,
        super::snapshot::read(&connection_string, database.as_deref(), &request),
    )
    .await
}

#[tauri::command]
pub async fn compare_table_data(
    request: super::data_compare::CompareRequest,
    options: Option<super::execution::ExecutionOptions>,
    pool_state: tauri::State<'_, PoolState>,
    app: tauri::AppHandle,
) -> Result<super::data_compare::CompareResult, String> {
    let pool_state = pool_state.inner().clone();
    use tauri::Emitter;
    let job_id = options.as_ref().and_then(|options| options.job_id.clone());
    super::execution::with_progress(
        move |rows| {
            let _ = app.emit(
                "data-compare-progress",
                serde_json::json!({ "jobId": job_id, "rows": rows }),
            );
        },
        super::execution::run(
            options,
            true,
            super::data_compare::compare(&request, &pool_state),
        ),
    )
    .await
}

#[tauri::command(async)]
pub fn read_csv_preview(path: String, app: tauri::AppHandle) -> Result<serde_json::Value, String> {
    use tauri_plugin_fs::FsExt;
    if !app.fs_scope().is_allowed(&path) {
        return Err("CSV-Datei wurde nicht zum Zugriff freigegeben. Bitte erneut wählen.".into());
    }
    super::csv_stream::preview(&path)
}

#[tauri::command(async)]
pub fn read_import_preview(
    path: String,
    format: super::import_source::ImportFormat,
    sheet: Option<String>,
    skip_rows: Option<usize>,
    has_header: Option<bool>,
    app: tauri::AppHandle,
) -> Result<super::import_source::ImportPreview, String> {
    use tauri_plugin_fs::FsExt;
    if !app.fs_scope().is_allowed(&path) {
        return Err("Datei wurde nicht zum Zugriff freigegeben. Bitte erneut wählen.".into());
    }
    super::import_source::preview(
        &path,
        format,
        sheet.as_deref(),
        skip_rows.unwrap_or(0),
        has_header.unwrap_or(true),
    )
}

#[tauri::command(async)]
pub fn export_rows_file(
    request: super::export_formats::RowsExportRequest,
    app: tauri::AppHandle,
) -> Result<u64, String> {
    use tauri_plugin_fs::FsExt;
    if !app.fs_scope().is_allowed(&request.path) {
        return Err("Zieldatei wurde nicht zum Zugriff freigegeben. Bitte erneut wählen.".into());
    }
    super::export_formats::write_rows_file(&request)
}

#[tauri::command]
pub async fn copy_table_to_connection(
    kind: DatabaseKind,
    connection_string: String,
    database: Option<String>,
    request: super::table_copy::TableCopyRequest,
    app: tauri::AppHandle,
    options: Option<super::execution::ExecutionOptions>,
    pool_state: tauri::State<'_, PoolState>,
) -> Result<super::table_copy::TableCopyOutcome, String> {
    use tauri::Emitter;
    let job_id = options.as_ref().and_then(|options| options.job_id.clone());
    super::execution::with_progress(
        move |rows| {
            let _ = app.emit(
                "table-copy-progress",
                serde_json::json!({ "jobId": job_id, "rows": rows }),
            );
        },
        super::execution::run(
            options,
            true,
            super::table_copy::copy_table(
                kind,
                &connection_string,
                database.as_deref(),
                pool_state.inner().clone(),
                &request,
            ),
        ),
    )
    .await
}

#[cfg(test)]
mod metadata_performance_tests {
    use super::*;
    use std::sync::Arc;
    use std::time::Instant;

    fn options(id: String) -> Option<super::super::execution::ExecutionOptions> {
        Some(super::super::execution::ExecutionOptions {
            job_id: Some(id),
            ..Default::default()
        })
    }

    #[tokio::test]
    async fn metadata_dispatch_cancellation_stops_delayed_sqlite_reads() {
        let pool = Arc::new(super::super::pool::PoolManager::new());
        let mut durations = Vec::new();
        for index in 0..11 {
            let id = format!("metadata-delayed-{index}");
            let worker_id = id.clone();
            let worker_pool = pool.clone();
            let (ready_sender, ready_receiver) = tokio::sync::oneshot::channel();
            let (continue_sender, continue_receiver) = tokio::sync::oneshot::channel();
            let task = tokio::spawn(async move {
                run_schema_metadata(DatabaseKind::Sqlite, options(worker_id), async {
                    let _ = ready_sender.send(());
                    continue_receiver.await.map_err(|error| error.to_string())?;
                    create_adapter_from_string(DatabaseKind::Sqlite, ":memory:", None, worker_pool)?
                        .list_tables(None)
                        .await
                })
                .await
            });
            ready_receiver.await.unwrap();
            let start = Instant::now();
            assert!(super::super::execution::cancel(&id).unwrap());
            continue_sender.send(()).unwrap();
            let error = task.await.unwrap().unwrap_err();
            assert!(error.contains("bevor sie gestartet"), "{error}");
            assert!(!super::super::execution::cancel(&id).unwrap());
            if index >= 2 {
                durations.push(start.elapsed().as_secs_f64() * 1000.0);
            }
        }
        durations.sort_by(f64::total_cmp);
        eprintln!(
            "performance metadata-dispatch-cancellation: median_ms={:.3} p95_ms={:.3} runs={} catalog_reads_started=0 retained_jobs=0",
            durations[4], durations[8], durations.len()
        );
        assert!(durations[8] < 120.0, "{durations:?}");
    }

    #[tokio::test]
    async fn metadata_catalog_large_input_has_bounded_results_and_latency() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("metadata.sqlite");
        {
            let connection = rusqlite::Connection::open(&path).unwrap();
            connection.execute_batch("BEGIN").unwrap();
            for index in 0..3000 {
                connection
                    .execute_batch(&format!("CREATE TABLE t_{index}(id INTEGER)"))
                    .unwrap();
            }
            for index in 0..1000 {
                connection
                    .execute_batch(&format!("CREATE VIEW v_{index} AS SELECT id FROM t_0"))
                    .unwrap();
            }
            connection.execute_batch("COMMIT").unwrap();
        }
        let connection_string = path.to_string_lossy().into_owned();
        let pool = Arc::new(super::super::pool::PoolManager::new());
        let mut durations = Vec::new();
        let mut result_bytes = 0;
        for index in 0..11 {
            let start = Instant::now();
            let tables = run_schema_metadata(
                DatabaseKind::Sqlite,
                options(format!("metadata-tables-{index}")),
                async {
                    create_adapter_from_string(
                        DatabaseKind::Sqlite,
                        &connection_string,
                        None,
                        pool.clone(),
                    )?
                    .list_tables(None)
                    .await
                },
            )
            .await
            .unwrap();
            let views = run_schema_metadata(
                DatabaseKind::Sqlite,
                options(format!("metadata-views-{index}")),
                async {
                    create_adapter_from_string(
                        DatabaseKind::Sqlite,
                        &connection_string,
                        None,
                        pool.clone(),
                    )?
                    .list_views(None)
                    .await
                },
            )
            .await
            .unwrap();
            assert_eq!(tables.len(), 3000);
            assert_eq!(views.len(), 1000);
            result_bytes = (tables.capacity() + views.capacity())
                * std::mem::size_of::<TableInfo>()
                + tables
                    .iter()
                    .chain(&views)
                    .map(|row| row.name.capacity() + row.schema.capacity())
                    .sum::<usize>();
            assert!(!super::super::execution::cancel(&format!("metadata-tables-{index}")).unwrap());
            assert!(!super::super::execution::cancel(&format!("metadata-views-{index}")).unwrap());
            if index >= 2 {
                durations.push(start.elapsed().as_secs_f64() * 1000.0);
            }
        }
        durations.sort_by(f64::total_cmp);
        eprintln!(
            "performance metadata-catalog-sqlite: median_ms={:.3} p95_ms={:.3} tables=3000 views=1000 result_allocation_bytes={} requests_per_run=2 retained_jobs=0",
            durations[4], durations[8], result_bytes
        );
        assert!(durations[8] < 250.0, "{durations:?}");
        assert!(result_bytes < 2 * 1024 * 1024);
    }

    trait FutureSize<Args> {
        fn future_size(&self) -> usize;
    }

    macro_rules! future_size_for {
        ($($arg:ident),*) => {
            impl<F, Fut, $($arg),*> FutureSize<($($arg,)*)> for F
            where
                F: Fn($($arg),*) -> Fut,
            {
                fn future_size(&self) -> usize {
                    std::mem::size_of::<Fut>()
                }
            }
        };
    }

    future_size_for!(A, B);
    future_size_for!(A, B, C, D);
    future_size_for!(A, B, C, D, E);
    future_size_for!(A, B, C, D, E, G);
    future_size_for!(A, B, C, D, E, G, H);
    future_size_for!(A, B, C, D, E, G, H, I, J, K);

    #[test]
    fn transaction_command_futures_stay_small_for_the_windows_main_thread() {
        let sizes = [
            ("begin_transaction", begin_transaction.future_size()),
            (
                "execute_in_transaction",
                execute_in_transaction.future_size(),
            ),
            (
                "execute_in_transaction_with_params",
                execute_in_transaction_with_params.future_size(),
            ),
            (
                "insert_row_in_transaction",
                insert_row_in_transaction.future_size(),
            ),
            (
                "update_row_in_transaction",
                update_row_in_transaction.future_size(),
            ),
            (
                "duplicate_row_in_transaction",
                duplicate_row_in_transaction.future_size(),
            ),
            (
                "delete_row_in_transaction",
                delete_row_in_transaction.future_size(),
            ),
            (
                "transaction_database_changes",
                transaction_database_changes.future_size(),
            ),
            (
                "transaction_server_output",
                transaction_server_output.future_size(),
            ),
            ("execute_with_binds", execute_with_binds.future_size()),
            ("commit_transaction", commit_transaction.future_size()),
            ("rollback_transaction", rollback_transaction.future_size()),
        ];
        eprintln!("command future bytes: {sizes:?}");
        for (name, size) in sizes {
            assert!(size < 16 * 1024, "{name}: {size}");
        }
    }
}

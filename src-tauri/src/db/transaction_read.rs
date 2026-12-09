use super::{map_pg_err, ora, oracle, quote, DatabaseKind, TransactionEntry, TransactionManager};
use crate::db::execution::guarded;
use crate::db::postgres::{capped_count, capped_count_sql, relation_name, PgServer, TablePage};
use crate::db::{attach_row_keys, quote_ident, where_clause, DatabaseAdapter, RowCount, TableData};

#[derive(Clone)]
pub struct TransactionTableRead {
    pub schema: String,
    pub table: String,
    pub filter: Option<String>,
    pub limit: i64,
    pub offset: i64,
    pub order_by: Option<String>,
    pub order_desc: bool,
    pub is_view: bool,
    pub allow_raw: bool,
}

impl TransactionTableRead {
    pub fn order_sql(&self, columns: &[String], kind: DatabaseKind) -> String {
        match self.order_by.as_ref() {
            Some(column) if columns.contains(column) => format!(
                " ORDER BY {} {}",
                quote(kind, column),
                if self.order_desc { "DESC" } else { "ASC" }
            ),
            _ if kind == DatabaseKind::Mssql
                && self
                    .filter
                    .as_deref()
                    .and_then(crate::db::filter_order_start)
                    .is_none() =>
            {
                " ORDER BY (SELECT NULL)".to_string()
            }
            _ => String::new(),
        }
    }
}

impl TransactionManager {
    pub async fn fetch_rows(
        &self,
        tx_id: &str,
        request: TransactionTableRead,
    ) -> Result<TableData, String> {
        let entry = self.entry(tx_id).await?;
        let where_sql = match &*entry {
            TransactionEntry::Convex(_) => String::new(),
            _ => where_clause(request.filter.as_deref(), request.allow_raw)?,
        };
        match &*entry {
            TransactionEntry::Oracle(c) => {
                ora(c.clone(), move |c| oracle::tx_fetch_rows(c, &request)).await
            }
            TransactionEntry::Convex(c) => {
                c.adapter()
                    .fetch_rows(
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
            }
            TransactionEntry::Dynamo(d) => {
                d.adapter()
                    .fetch_rows(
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
            }
            TransactionEntry::Generic(g) => {
                let detailed = g
                    .adapter
                    .list_table_columns_detailed(&request.schema, &request.table)
                    .await?;
                let pk: Vec<String> = detailed
                    .iter()
                    .filter(|column| column.is_primary_key)
                    .map(|column| column.name.clone())
                    .collect();
                let columns: Vec<String> = detailed.into_iter().map(|column| column.name).collect();
                let order_sql = request.order_sql(&columns, g.kind);
                let pagination = if g.kind == DatabaseKind::Mssql {
                    format!(
                        " OFFSET {} ROWS FETCH NEXT {} ROWS ONLY",
                        request.offset.max(0),
                        request.limit.max(1)
                    )
                } else {
                    format!(
                        " LIMIT {} OFFSET {}",
                        request.limit.max(0),
                        request.offset.max(0)
                    )
                };
                let sql = format!(
                    "SELECT * FROM {}{}{}{}",
                    g.target(&request.schema, &request.table),
                    where_sql,
                    order_sql,
                    pagination
                );
                let mut result = g.execute(&sql).await?;
                if !request.is_view {
                    attach_row_keys(&mut result.rows, &pk);
                }
                Ok(TableData {
                    columns: if columns.is_empty() {
                        result.columns
                    } else {
                        columns
                    },
                    rows: result.rows,
                })
            }
            TransactionEntry::Pg(c, ssl) => {
                let conn = c.lock().await?;
                pg_read(&conn, ssl, async {
                    let server = PgServer::detect(&conn).await.unwrap_or_default();
                    TablePage {
                        after: None,
                        schema: &request.schema,
                        table: &request.table,
                        where_sql: &where_sql,
                        order_by: request.order_by.as_deref(),
                        order_desc: request.order_desc,
                        is_view: request.is_view,
                        limit: request.limit.max(0),
                        offset: request.offset.max(0),
                        server,
                    }
                    .read(&*conn, Some("ROLLBACK TO SAVEPOINT l8_read"))
                    .await
                })
                .await
            }
        }
    }

    pub async fn count_rows(
        &self,
        tx_id: &str,
        schema: &str,
        table: &str,
        filter: Option<&str>,
        allow_raw: bool,
    ) -> Result<i64, String> {
        let entry = self.entry(tx_id).await?;
        let where_sql = match &*entry {
            TransactionEntry::Convex(_) => String::new(),
            _ => where_clause(filter, allow_raw)?,
        };
        match &*entry {
            TransactionEntry::Oracle(c) => {
                let sql = format!(
                    "SELECT COUNT(*) AS N FROM {}.{}{}",
                    oracle::quote(schema),
                    oracle::quote(table),
                    where_sql
                );
                let result = ora(c.clone(), move |c| oracle::tx_execute(c, &sql)).await?;
                count_value(&result.rows)
            }
            TransactionEntry::Dynamo(d) => {
                d.adapter()
                    .count_rows(schema, table, filter, allow_raw)
                    .await
            }
            TransactionEntry::Convex(c) => {
                c.adapter()
                    .count_rows(schema, table, filter, allow_raw)
                    .await
            }
            TransactionEntry::Generic(g) => {
                let aggregate = if g.kind == DatabaseKind::Mssql {
                    "COUNT_BIG(*)"
                } else {
                    "COUNT(*)"
                };
                let sql = format!(
                    "SELECT {} AS N FROM {}{}",
                    aggregate,
                    g.target(schema, table),
                    where_sql
                );
                count_value(&g.execute(&sql).await?.rows)
            }
            TransactionEntry::Pg(c, ssl) => {
                let conn = c.lock().await?;
                let sql = format!(
                    "SELECT COUNT(*) FROM {}.{}{}",
                    quote_ident(schema),
                    quote_ident(table),
                    where_sql
                );
                pg_read(&conn, ssl, async {
                    conn.query_one(&sql, &[])
                        .await
                        .map(|row| row.get(0))
                        .map_err(map_pg_err)
                })
                .await
            }
        }
    }

    async fn entry_rows(
        &self,
        entry: &TransactionEntry,
        sql: String,
    ) -> Result<Vec<serde_json::Value>, String> {
        match entry {
            TransactionEntry::Oracle(c) => Ok(ora(c.clone(), move |c| oracle::tx_execute(c, &sql))
                .await?
                .rows),
            TransactionEntry::Generic(g) => Ok(g.execute(&sql).await?.rows),
            _ => Err("Zeilenanzahl konnte nicht gelesen werden".to_string()),
        }
    }

    pub async fn count_rows_capped(
        &self,
        tx_id: &str,
        schema: &str,
        table: &str,
        filter: Option<&str>,
        allow_raw: bool,
        cap: i64,
    ) -> Result<RowCount, String> {
        let entry = self.entry(tx_id).await?;
        if let TransactionEntry::Dynamo(d) = &*entry {
            return d
                .adapter()
                .count_rows_capped(schema, table, filter, allow_raw, cap)
                .await;
        }
        if let TransactionEntry::Convex(c) = &*entry {
            return c
                .adapter()
                .count_rows_capped(schema, table, filter, allow_raw, cap)
                .await;
        }
        if let TransactionEntry::Generic(g) = &*entry {
            if g.kind == DatabaseKind::Sqlite {
                if let Some(sql) = crate::db::sqlite::filtered_count_sql(
                    &g.target(schema, table),
                    filter,
                    allow_raw,
                    cap,
                )? {
                    let count = count_value(&g.execute(&sql).await?.rows)?;
                    return Ok(crate::db::sqlite::filtered_count(count, cap));
                }
            }
        }
        let capped = match &*entry {
            TransactionEntry::Oracle(_) => Some((
                DatabaseKind::Oracle,
                format!("{}.{}", oracle::quote(schema), oracle::quote(table)),
            )),
            TransactionEntry::Generic(g) => Some((g.kind, g.target(schema, table))),
            _ => None,
        };
        if let Some((kind, target)) = capped {
            let where_sql = where_clause(filter, allow_raw)?;
            if let Some(sql) = crate::db::capped_count_query(kind, &target, &where_sql, cap) {
                let count = count_value(&self.entry_rows(&entry, sql).await?)?;
                let mut estimate = None;
                if count > cap && where_sql.is_empty() {
                    if let Some(sql) = crate::db::row_estimate_query(kind, schema, table, &target) {
                        estimate = self
                            .entry_rows(&entry, sql)
                            .await
                            .ok()
                            .and_then(|rows| count_value(&rows).ok());
                    }
                }
                return Ok(capped_count(count, estimate, cap, !where_sql.is_empty()));
            }
        }
        let TransactionEntry::Pg(c, ssl) = &*entry else {
            return self
                .count_rows(tx_id, schema, table, filter, allow_raw)
                .await
                .map(RowCount::exact);
        };
        let where_sql = where_clause(filter, allow_raw)?;
        let sql = capped_count_sql(schema, table, &where_sql, cap);
        let name = relation_name(schema, table);
        let conn = c.lock().await?;
        pg_read(&conn, ssl, async {
            let row = conn.query_one(&sql, &[&name]).await.map_err(map_pg_err)?;
            Ok(capped_count(
                row.get(0),
                row.get(1),
                cap,
                !where_sql.is_empty(),
            ))
        })
        .await
    }
}

async fn pg_read<T, F>(
    conn: &tokio_postgres::Client,
    ssl: &crate::db::connection::PgTls,
    read: F,
) -> Result<T, String>
where
    F: std::future::Future<Output = Result<T, String>>,
{
    conn.batch_execute("SAVEPOINT l8_read")
        .await
        .map_err(map_pg_err)?;
    let result = guarded(conn.cancel_token(), ssl, None, read).await;
    if result.is_err() {
        conn.batch_execute("ROLLBACK TO SAVEPOINT l8_read")
            .await
            .map_err(map_pg_err)?;
    }
    conn.batch_execute("RELEASE SAVEPOINT l8_read")
        .await
        .map_err(map_pg_err)?;
    result
}

fn count_value(rows: &[serde_json::Value]) -> Result<i64, String> {
    rows.first()
        .and_then(serde_json::Value::as_object)
        .and_then(|row| row.values().next())
        .and_then(|value| value.as_i64().or_else(|| value.as_str()?.parse().ok()))
        .ok_or_else(|| "Zeilenanzahl konnte nicht gelesen werden".to_string())
}

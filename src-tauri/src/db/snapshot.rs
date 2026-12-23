use super::{
    connection, execution, json_stream::json_len, map_pg_err, quote_ident, where_clause, TableData,
};
use serde::Deserialize;
use serde_json::{Map, Value};
use tokio_util::sync::CancellationToken;

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SnapshotRequest {
    pub schema: String,
    pub table: String,
    pub filter: Option<String>,
    pub allow_raw_filter: bool,
    pub order_by: Option<String>,
    pub order_desc: bool,
    pub is_view: bool,
    pub max_rows: usize,
}

const MAX_BYTES: usize = 64 * 1024 * 1024;

pub struct Collector {
    limit: usize,
    bytes: usize,
    rows: Vec<Value>,
    cancel: CancellationToken,
}

impl Collector {
    pub fn new(max_rows: usize) -> Self {
        Self {
            limit: max_rows.min(1_048_576),
            bytes: 0,
            rows: Vec::new(),
            cancel: execution::cancellation_token(),
        }
    }

    pub fn push(&mut self, row: Map<String, Value>) -> Result<(), String> {
        if self.cancel.is_cancelled() {
            return Err("Vergleich abgebrochen; kein vollständiges Ergebnis.".into());
        }
        let value = Value::Object(row);
        self.bytes += json_len(&value)?;
        if self.bytes > MAX_BYTES {
            return Err("Der Lesevorgang überschreitet 64 MiB Rohdaten je Seite. Filter einschränken oder CSV verwenden.".into());
        }
        if self.rows.len() >= self.limit {
            return Err("Die Daten überschreiten das gewählte Zeilenlimit.".into());
        }
        self.rows.push(value);
        if self.rows.len().is_multiple_of(1000) {
            execution::progress(self.rows.len() as u64);
        }
        Ok(())
    }

    pub fn finish(self, columns: Vec<String>) -> Result<TableData, String> {
        if columns.is_empty() {
            return Err("Keine Exportspalten gefunden.".into());
        }
        execution::progress(self.rows.len() as u64);
        Ok(TableData {
            columns,
            rows: self.rows,
        })
    }
}

pub fn select_sql(
    request: &SnapshotRequest,
    object: &str,
    quote: fn(&str) -> String,
) -> Result<String, String> {
    let order = request
        .order_by
        .as_deref()
        .map(|column| {
            format!(
                " ORDER BY {} {}",
                quote(column),
                if request.order_desc { "DESC" } else { "ASC" }
            )
        })
        .unwrap_or_default();
    Ok(format!(
        "SELECT * FROM {object}{}{order}",
        where_clause(request.filter.as_deref(), request.allow_raw_filter)?
    ))
}

pub async fn read(
    connection_string: &str,
    database: Option<&str>,
    request: &SnapshotRequest,
) -> Result<TableData, String> {
    let (config, ssl) = connection::parse_connection(connection_string, database)?;
    let client = execution::connect_postgres(&config, &ssl).await?;
    let result = execution::postgres(&client, &ssl, None, async {
        client.batch_execute("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY").await.map_err(map_pg_err)?;
        let columns = client.query("SELECT column_name FROM information_schema.columns WHERE table_schema = $1 AND table_name = $2 ORDER BY ordinal_position", &[&request.schema, &request.table]).await.map_err(map_pg_err)?.iter().map(|row| row.get::<_, String>(0)).collect::<Vec<_>>();
        if columns.is_empty() { return Err("Keine Exportspalten gefunden.".into()); }
        let where_sql = super::where_clause_in(request.filter.as_deref(), request.allow_raw_filter, false)?;
        let mut order = Vec::new();
        if let Some(column) = &request.order_by {
            if !columns.contains(column) { return Err("Unbekannte Sortierspalte.".into()); }
            order.push(format!("{} {}", quote_ident(column), if request.order_desc { "DESC" } else { "ASC" }));
        }
        if !request.is_view { order.push("t.ctid".into()); }
        let sql = format!("DECLARE l8db_snapshot NO SCROLL CURSOR FOR SELECT to_jsonb(t) FROM {}.{} t{}{}", quote_ident(&request.schema), quote_ident(&request.table), where_sql, if order.is_empty() { String::new() } else { format!(" ORDER BY {}", order.join(", ")) });
        client.query(&sql, &[]).await.map_err(map_pg_err)?;
        let mut rows = Vec::new();
        let mut bytes = 0;
        loop {
            let page = client.query("FETCH FORWARD 1000 FROM l8db_snapshot", &[]).await.map_err(map_pg_err)?;
            if page.is_empty() { break; }
            for row in page {
                let value: Value = row.get::<_, super::exact_number::ExactJson>(0).0;
                bytes += json_len(&value)?;
                if bytes > 64 * 1024 * 1024 { return Err("Der Lesevorgang überschreitet 64 MiB Rohdaten je Seite. Filter einschränken oder CSV verwenden.".into()); }
                if rows.len() >= request.max_rows.min(1_048_576) { return Err("Die Daten überschreiten das gewählte Zeilenlimit.".into()); }
                rows.push(value);
            }
            execution::progress(rows.len() as u64);
        }
        Ok(TableData { columns, rows })
    }).await;
    let cleanup = client.batch_execute("ROLLBACK").await.map_err(map_pg_err);
    cleanup?;
    result
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn collecting_rows_measures_bytes_without_serializing_buffers() {
        use crate::db::row_path_perf_tests::thread_allocations;
        const ROWS: usize = 20_000;
        let rows: Vec<Map<String, Value>> = (0..ROWS)
            .map(|n| {
                (0..10)
                    .map(|c| (format!("c{c}"), Value::from(format!("Wert \"{n}\" ä {c}"))))
                    .collect()
            })
            .collect();
        let expected: usize = rows
            .iter()
            .map(|row| serde_json::to_vec(row).unwrap().len())
            .sum();
        let mut collector = Collector::new(ROWS);
        let before = thread_allocations();
        let start = std::time::Instant::now();
        for row in rows {
            collector.push(row).unwrap();
        }
        let elapsed = start.elapsed();
        let allocations = thread_allocations() - before;
        println!("Collector {ROWS} x 10: {elapsed:?}, {allocations} Allokationen");
        assert_eq!(collector.bytes, expected);
        assert!(allocations < 100, "{allocations}");
    }

    #[tokio::test]
    #[ignore]
    async fn snapshot_keeps_rows_during_concurrent_changes() {
        let url = std::env::var("L8DB_E2E_PG_URL").expect("PostgreSQL lab required");
        let (config, ssl) = connection::parse_connection(&url, None).unwrap();
        let client = execution::connect_postgres(&config, &ssl).await.unwrap();
        client.batch_execute("DROP TABLE IF EXISTS snapshot_test; CREATE TABLE snapshot_test AS SELECT n AS id FROM generate_series(1, 3000) n").await.unwrap();
        let writer = execution::connect_postgres(&config, &ssl).await.unwrap();
        let changed = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
        let signal = changed.clone();
        let request = SnapshotRequest {
            schema: "public".into(),
            table: "snapshot_test".into(),
            filter: None,
            allow_raw_filter: false,
            order_by: Some("id".into()),
            order_desc: false,
            is_view: false,
            max_rows: 4000,
        };
        let snapshot = execution::with_progress(
            move |_| {
                signal.store(true, std::sync::atomic::Ordering::SeqCst);
            },
            read(&url, None, &request),
        );
        let changes = async {
            while !changed.load(std::sync::atomic::Ordering::SeqCst) {
                tokio::task::yield_now().await;
            }
            writer.batch_execute("DELETE FROM snapshot_test WHERE id = 2000; UPDATE snapshot_test SET id = 0 WHERE id = 2500; INSERT INTO snapshot_test VALUES (4000)").await.unwrap();
        };
        let (result, _) = tokio::join!(snapshot, changes);
        let rows = result.unwrap().rows;
        assert_eq!(rows.len(), 3000);
        for (index, row) in rows.iter().enumerate() {
            assert_eq!(row["id"], index + 1);
        }
        client
            .batch_execute("DROP TABLE snapshot_test")
            .await
            .unwrap();
    }
}

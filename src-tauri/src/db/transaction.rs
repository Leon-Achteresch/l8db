use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;

use tokio::sync::Mutex;

use super::pool::PoolState;
use super::provider::DatabaseKind;
use super::server_output::{self, Messages, ServerMessage};
use super::{
    map_pg_err, mssql, mysql, oracle, quote_ident, sqlite, DatabaseAdapter, QueryResult, TxSession,
};

#[path = "transaction_read.rs"]
mod read;

pub use read::TransactionTableRead;

#[cfg(test)]
#[path = "transaction_table_tests.rs"]
mod table_tests;

#[cfg(test)]
#[path = "transaction_pg_row_tests.rs"]
mod pg_row_tests;

static TX_COUNTER: AtomicU64 = AtomicU64::new(1);

pub(crate) const PG_ROW_ID: &str = "ctid::text || '@' || tableoid::text || '@' || xmin::text";
const PG_INSERTED_ID: &str = "ctid::text || '@' || tableoid::text";

async fn pin_inserted(
    conn: &tokio_postgres::Client,
    target: &str,
    mut row: serde_json::Value,
) -> Result<serde_json::Value, tokio_postgres::Error> {
    let Some(id) = row
        .get("__ctid__")
        .and_then(|v| v.as_str())
        .map(str::to_string)
    else {
        return Ok(row);
    };
    let Some((ctid, tableoid)) = id.split_once('@') else {
        return Ok(row);
    };
    let found = conn
        .query_opt(
            &format!("SELECT xmin::text FROM {target} WHERE ctid = $1::text::tid AND tableoid = $2::text::oid"),
            &[&ctid, &tableoid],
        )
        .await?;
    if let Some(found) = found {
        row["__ctid__"] = serde_json::Value::String(format!("{id}@{}", found.get::<_, String>(0)));
    }
    Ok(row)
}

pub(crate) const PG_ROW_GONE: &str =
    "Zeile wurde inzwischen geändert oder gelöscht. Bitte neu laden.";

async fn pg_update_sql(
    conn: &tokio_postgres::Client,
    schema: &str,
    table: &str,
    row_id: &PgRowId,
    updates: &HashMap<String, Option<String>>,
) -> Result<Option<String>, String> {
    let col_rows = conn
        .query(super::postgres::arrays::COLUMNS_SQL, &[&schema, &table])
        .await
        .map_err(map_pg_err)?;
    if col_rows.is_empty() {
        return Err(format!("Tabelle {schema}.{table} nicht gefunden"));
    }
    let set_parts = super::postgres::arrays::update_assignments(
        &super::postgres::arrays::columns(&col_rows),
        updates,
    )?;
    if set_parts.is_empty() {
        return Ok(None);
    }
    Ok(Some(format!(
        "UPDATE {}.{} SET {} WHERE {} RETURNING {PG_ROW_ID}",
        quote_ident(schema),
        quote_ident(table),
        set_parts.join(", "),
        row_id.filter(schema, table),
    )))
}

async fn pg_insert_sql(
    conn: &tokio_postgres::Client,
    schema: &str,
    table: &str,
    values: &HashMap<String, Option<String>>,
) -> Result<String, String> {
    let col_rows = conn
        .query(
            "SELECT column_name FROM information_schema.columns \
             WHERE table_schema = $1 AND table_name = $2",
            &[&schema, &table],
        )
        .await
        .map_err(map_pg_err)?;
    if col_rows.is_empty() {
        return Err(format!("Tabelle {schema}.{table} nicht gefunden"));
    }
    let valid_columns: HashSet<String> = col_rows.iter().map(|r| r.get::<_, String>(0)).collect();
    let target = format!("{}.{}", quote_ident(schema), quote_ident(table));
    if values.is_empty() {
        return Ok(format!(
            "WITH ins AS (INSERT INTO {target} DEFAULT VALUES RETURNING *, {PG_INSERTED_ID} AS __l8_ctid) \
             SELECT (to_jsonb(ins) - '__l8_ctid') || jsonb_build_object('__ctid__', __l8_ctid::text) FROM ins",
        ));
    }
    let mut cols: Vec<String> = Vec::new();
    let mut vals: Vec<String> = Vec::new();
    for (col, val) in sorted(values) {
        if !valid_columns.contains(col) {
            return Err(format!("Unbekannte Spalte: {col}"));
        }
        cols.push(quote_ident(col));
        vals.push(match val {
            None => "NULL".to_string(),
            Some(s) => format!("'{}'", s.replace('\'', "''")),
        });
    }
    Ok(format!(
        "WITH ins AS (INSERT INTO {target} ({}) VALUES ({}) RETURNING *, {PG_INSERTED_ID} AS __l8_ctid) \
         SELECT (to_jsonb(ins) - '__l8_ctid') || jsonb_build_object('__ctid__', __l8_ctid::text) FROM ins",
        cols.join(", "),
        vals.join(", "),
    ))
}

fn pg_delete_sql(schema: &str, table: &str, row_id: &PgRowId) -> String {
    format!(
        "DELETE FROM {}.{} WHERE {}",
        quote_ident(schema),
        quote_ident(table),
        row_id.filter(schema, table),
    )
}

#[derive(Debug, PartialEq)]
pub(crate) struct PgRowId {
    ctid: String,
    tableoid: Option<u32>,
    xmin: Option<u32>,
}

impl PgRowId {
    pub(crate) fn parse(raw: &str) -> Result<Self, String> {
        let raw = raw.trim();
        let mut parts = raw.split('@');
        let ctid = parts.next().unwrap_or_default().trim();
        let number = |part: Option<&str>| {
            part.map(|value| {
                value
                    .trim()
                    .parse::<u32>()
                    .map_err(|_| "Ungültige ctid".to_string())
            })
            .transpose()
        };
        let tableoid = number(parts.next())?;
        let xmin = number(parts.next())?;
        if parts.next().is_some() {
            return Err("Ungültige ctid".to_string());
        }
        let parts = ctid
            .strip_prefix('(')
            .and_then(|rest| rest.strip_suffix(')'))
            .and_then(|inner| inner.split_once(','))
            .and_then(|(block, offset)| {
                Some((
                    block.trim().parse::<u32>().ok()?,
                    offset.trim().parse::<u16>().ok()?,
                ))
            });
        let Some((block, offset)) = parts else {
            return Err("Ungültige ctid".to_string());
        };
        Ok(Self {
            ctid: format!("({block},{offset})"),
            tableoid,
            xmin,
        })
    }

    pub(crate) fn filter(&self, schema: &str, table: &str) -> String {
        let relation = match self.tableoid {
            Some(oid) => format!("{oid}::oid"),
            None => format!(
                "{}::regclass",
                super::quote_literal(&format!("{}.{}", quote_ident(schema), quote_ident(table)))
            ),
        };
        let version = self
            .xmin
            .map(|xmin| format!(" AND xmin = '{xmin}'::xid"))
            .unwrap_or_default();
        format!(
            "ctid = '{}'::tid AND tableoid = {relation}{version}",
            self.ctid
        )
    }
}

type OracleConn = Arc<std::sync::Mutex<oracle::Connection>>;

enum TransactionEntry {
    Pg(Arc<super::execution::PgSession>, super::connection::PgTls),
    Oracle(OracleConn, Option<Arc<oracle::EditorSession>>),
    Generic(Generic),
    Dynamo(Box<super::dynamodb::DynamoTx>),
    Convex(Box<super::convex::ConvexTx>),
}

type TableShape = (Vec<String>, Vec<String>);

struct Generic {
    kind: DatabaseKind,
    adapter: Box<dyn DatabaseAdapter>,
    session: Mutex<Box<dyn TxSession>>,
    shapes: Mutex<(u64, HashMap<(String, String), TableShape>)>,
}

type Key = serde_json::Map<String, serde_json::Value>;

fn quote(kind: DatabaseKind, ident: &str) -> String {
    match kind {
        DatabaseKind::Mysql => mysql::quote(ident),
        DatabaseKind::Mssql => mssql::quote(ident),
        _ => sqlite::quote(ident),
    }
}

fn lit(kind: DatabaseKind, value: &str) -> String {
    match kind {
        DatabaseKind::Mysql => mysql::value_lit(value),
        DatabaseKind::Mssql => mssql::lit(value),
        _ => format!("'{}'", value.replace('\'', "''")),
    }
}

fn json_lit(kind: DatabaseKind, value: &serde_json::Value) -> String {
    match value {
        serde_json::Value::Null => "NULL".to_string(),
        serde_json::Value::Bool(b) => if *b { "1" } else { "0" }.to_string(),
        serde_json::Value::Number(n) => n.to_string(),
        serde_json::Value::String(t) => lit(kind, t),
        other => lit(kind, &other.to_string()),
    }
}

fn binary_lit(kind: DatabaseKind, value: &str) -> Option<String> {
    let hex = match value.get(..2) {
        Some("0x" | "0X") if matches!(kind, DatabaseKind::Mssql | DatabaseKind::Mysql) => {
            let body = &value[2..];
            (body.len() % 2 == 0 && body.bytes().all(|b| b.is_ascii_hexdigit())).then_some(body)?
        }
        _ => super::hex_blob_body(value)?,
    };
    match kind {
        DatabaseKind::Mysql | DatabaseKind::Sqlite | DatabaseKind::SqliteHttp => {
            Some(format!("X'{hex}'"))
        }
        DatabaseKind::Mssql => Some(format!("0x{hex}")),
        DatabaseKind::Duckdb => Some(format!("from_hex('{hex}')")),
        _ => None,
    }
}

fn value_lit(
    kind: DatabaseKind,
    binary: &HashSet<String>,
    col: &str,
    value: &Option<String>,
) -> String {
    match value.as_deref() {
        Some(v) if binary.contains(col) => binary_lit(kind, v).unwrap_or_else(|| lit(kind, v)),
        _ => opt_lit(kind, value),
    }
}

fn opt_lit(kind: DatabaseKind, value: &Option<String>) -> String {
    value
        .as_deref()
        .map(|v| lit(kind, v))
        .unwrap_or_else(|| "NULL".to_string())
}

fn parse_key(ctid: &str) -> Result<Key, String> {
    serde_json::from_str::<Key>(ctid)
        .ok()
        .filter(|k| !k.is_empty())
        .ok_or_else(|| {
            "Zeile hat keinen Primärschlüssel und kann nicht bearbeitet werden".to_string()
        })
}

fn key_lit(kind: DatabaseKind, binary: bool, value: &serde_json::Value) -> String {
    match value {
        serde_json::Value::String(text) if binary => {
            binary_lit(kind, text).unwrap_or_else(|| lit(kind, text))
        }
        other => json_lit(kind, other),
    }
}

fn where_key(kind: DatabaseKind, key: &Key, binary: &HashSet<String>) -> String {
    key.iter()
        .map(|(col, val)| match val {
            serde_json::Value::Null => format!("{} IS NULL", quote(kind, col)),
            other => format!(
                "{} = {}",
                quote(kind, col),
                key_lit(kind, binary.contains(col), other)
            ),
        })
        .collect::<Vec<_>>()
        .join(" AND ")
}

fn sorted(values: &HashMap<String, Option<String>>) -> Vec<(&String, &Option<String>)> {
    let mut entries: Vec<_> = values.iter().collect();
    entries.sort_by(|a, b| a.0.cmp(b.0));
    entries
}

fn json_to_text(value: &serde_json::Value) -> Option<String> {
    match value {
        serde_json::Value::Null => None,
        serde_json::Value::String(t) => Some(t.clone()),
        other => Some(other.to_string()),
    }
}

fn text_to_json(value: &Option<String>) -> serde_json::Value {
    value
        .clone()
        .map(serde_json::Value::String)
        .unwrap_or(serde_json::Value::Null)
}

impl Generic {
    fn target(&self, schema: &str, table: &str) -> String {
        if schema.is_empty() {
            quote(self.kind, table)
        } else {
            format!("{}.{}", quote(self.kind, schema), quote(self.kind, table))
        }
    }

    async fn primary_key(&self, schema: &str, table: &str) -> Result<Vec<String>, String> {
        Ok(self
            .adapter
            .list_table_columns_detailed(schema, table)
            .await?
            .into_iter()
            .filter(|c| c.is_primary_key)
            .map(|c| c.name)
            .collect())
    }

    async fn where_key(&self, schema: &str, table: &str, key: &Key) -> Result<String, String> {
        let values: HashMap<String, Option<String>> = key
            .iter()
            .map(|(col, value)| (col.clone(), json_to_text(value)))
            .collect();
        let binary = self.binary_columns(schema, table, &values).await?;
        Ok(where_key(self.kind, key, &binary))
    }

    async fn execute(&self, sql: &str) -> Result<QueryResult, String> {
        self.session.lock().await.execute(sql).await
    }

    async fn forget_shapes(&self) {
        let mut shapes = self.shapes.lock().await;
        shapes.0 = shapes.0.wrapping_add(1);
        shapes.1.clear();
    }

    async fn run_statement(&self, sql: &str) -> Result<QueryResult, String> {
        self.forget_shapes().await;
        let result = self.execute(sql).await;
        self.forget_shapes().await;
        result
    }

    async fn shape(&self, schema: &str, table: &str) -> Result<TableShape, String> {
        let key = (schema.to_string(), table.to_string());
        let generation = {
            let shapes = self.shapes.lock().await;
            if let Some(shape) = shapes.1.get(&key) {
                return Ok(shape.clone());
            }
            shapes.0
        };
        let detailed = self
            .adapter
            .list_table_columns_detailed(schema, table)
            .await?;
        let pk: Vec<String> = detailed
            .iter()
            .filter(|column| column.is_primary_key)
            .map(|column| column.name.clone())
            .collect();
        let columns: Vec<String> = detailed.into_iter().map(|column| column.name).collect();
        let shape = (columns, pk);
        let mut shapes = self.shapes.lock().await;
        if shapes.0 == generation {
            shapes.1.insert(key, shape.clone());
        }
        Ok(shape)
    }

    async fn single_row(&self, schema: &str, table: &str, key: &Key) -> Result<(), String> {
        if !key.values().any(serde_json::Value::is_null) {
            return Ok(());
        }
        let sql = format!(
            "SELECT COUNT(*) AS n FROM {} WHERE {}",
            self.target(schema, table),
            self.where_key(schema, table, key).await?
        );
        let matches = self.execute(&sql).await?.rows.first().and_then(|row| {
            let n = row.get("n")?;
            n.as_i64().or_else(|| n.as_str()?.parse().ok())
        });
        if matches.is_some_and(|n| n > 1) {
            return Err(
                "Zeile ist nicht eindeutig: Der Primärschlüssel enthält NULL und trifft mehrere Zeilen."
                    .to_string(),
            );
        }
        Ok(())
    }

    async fn binary_columns(
        &self,
        schema: &str,
        table: &str,
        values: &HashMap<String, Option<String>>,
    ) -> Result<HashSet<String>, String> {
        let needed = values.values().any(|v| {
            v.as_deref()
                .is_some_and(|v| binary_lit(self.kind, v).is_some())
        });
        if !needed {
            return Ok(HashSet::new());
        }
        Ok(self
            .adapter
            .list_table_columns_detailed(schema, table)
            .await?
            .into_iter()
            .filter(|c| super::is_binary_column_type(&c.data_type))
            .map(|c| c.name)
            .collect())
    }

    async fn update_sql(
        &self,
        schema: &str,
        table: &str,
        key: &Key,
        updates: &HashMap<String, Option<String>>,
    ) -> Result<String, String> {
        let binary = self.binary_columns(schema, table, updates).await?;
        let set_parts: Vec<String> = sorted(updates)
            .into_iter()
            .map(|(col, val)| {
                format!(
                    "{} = {}",
                    quote(self.kind, col),
                    value_lit(self.kind, &binary, col, val)
                )
            })
            .collect();
        Ok(format!(
            "UPDATE {} SET {} WHERE {}",
            self.target(schema, table),
            set_parts.join(", "),
            self.where_key(schema, table, key).await?
        ))
    }

    async fn insert_sql(
        &self,
        schema: &str,
        table: &str,
        values: &HashMap<String, Option<String>>,
    ) -> Result<String, String> {
        let target = self.target(schema, table);
        let binary = self.binary_columns(schema, table, values).await?;
        let entries = sorted(values);
        let cols: Vec<String> = entries.iter().map(|(c, _)| quote(self.kind, c)).collect();
        let vals: Vec<String> = entries
            .iter()
            .map(|(col, v)| value_lit(self.kind, &binary, col, v))
            .collect();
        let (col_sql, val_sql) = if values.is_empty() {
            match self.kind {
                DatabaseKind::Mysql => ("()".to_string(), "VALUES ()".to_string()),
                _ => (String::new(), "DEFAULT VALUES".to_string()),
            }
        } else {
            (
                format!("({})", cols.join(", ")),
                format!("VALUES ({})", vals.join(", ")),
            )
        };
        Ok(match self.kind {
            DatabaseKind::Mssql => {
                format!("INSERT INTO {target} {col_sql} OUTPUT INSERTED.* {val_sql}")
            }
            DatabaseKind::SqliteHttp | DatabaseKind::Duckdb => {
                format!("INSERT INTO {target} {col_sql} {val_sql} RETURNING *")
            }
            _ => format!("INSERT INTO {target} {col_sql} {val_sql}"),
        })
    }

    async fn delete_sql(&self, schema: &str, table: &str, key: &Key) -> Result<String, String> {
        Ok(format!(
            "DELETE FROM {} WHERE {}",
            self.target(schema, table),
            self.where_key(schema, table, key).await?
        ))
    }

    async fn change_sql(
        &self,
        schema: &str,
        table: &str,
        change: &RowChange,
    ) -> Result<Option<String>, String> {
        match change {
            RowChange::Update { ctid, updates } if updates.is_empty() => {
                parse_key(ctid)?;
                Ok(None)
            }
            RowChange::Update { ctid, updates } => self
                .update_sql(schema, table, &parse_key(ctid)?, updates)
                .await
                .map(Some),
            RowChange::Insert { values } => self.insert_sql(schema, table, values).await.map(Some),
            RowChange::Delete { ctid } => self
                .delete_sql(schema, table, &parse_key(ctid)?)
                .await
                .map(Some),
        }
    }

    async fn update_row(
        &self,
        schema: &str,
        table: &str,
        ctid: &str,
        updates: &HashMap<String, Option<String>>,
    ) -> Result<String, String> {
        let mut key = parse_key(ctid)?;
        if updates.is_empty() {
            return Ok(ctid.to_string());
        }
        self.single_row(schema, table, &key).await?;
        let sql = self.update_sql(schema, table, &key, updates).await?;
        if self.execute(&sql).await?.rows_affected == Some(0) {
            return Err("Zeile nicht gefunden".to_string());
        }
        for (col, val) in updates {
            if key.contains_key(col) {
                key.insert(col.clone(), text_to_json(val));
            }
        }
        Ok(serde_json::Value::Object(key).to_string())
    }

    async fn insert_row(
        &self,
        schema: &str,
        table: &str,
        values: &HashMap<String, Option<String>>,
    ) -> Result<serde_json::Value, String> {
        let target = self.target(schema, table);
        let pk = self.primary_key(schema, table).await?;
        let sql = self.insert_sql(schema, table, values).await?;
        let mut row = match self.kind {
            DatabaseKind::Mssql | DatabaseKind::SqliteHttp | DatabaseKind::Duckdb => {
                self.execute(&sql).await?.rows.into_iter().next()
            }
            _ => {
                self.execute(&sql).await?;
                let where_sql = match self.kind {
                    DatabaseKind::Sqlite => "rowid = last_insert_rowid()".to_string(),
                    _ if pk.len() == 1 && !values.contains_key(&pk[0]) => {
                        format!("{} = LAST_INSERT_ID()", quote(self.kind, &pk[0]))
                    }
                    _ => {
                        let key: Key = pk
                            .iter()
                            .filter_map(|c| values.get(c).map(|v| (c.clone(), text_to_json(v))))
                            .collect();
                        if key.len() != pk.len() {
                            let obj: Key = values
                                .iter()
                                .map(|(k, v)| (k.clone(), text_to_json(v)))
                                .collect();
                            return Ok(serde_json::Value::Object(obj));
                        }
                        self.where_key(schema, table, &key).await?
                    }
                };
                self.execute(&format!("SELECT * FROM {target} WHERE {where_sql}"))
                    .await?
                    .rows
                    .into_iter()
                    .next()
            }
        }
        .ok_or_else(|| "Zeile konnte nicht eingefügt werden".to_string())?;
        super::attach_row_keys(std::slice::from_mut(&mut row), &pk);
        Ok(row)
    }

    async fn duplicate_row(
        &self,
        schema: &str,
        table: &str,
        ctid: &str,
    ) -> Result<serde_json::Value, String> {
        let key = parse_key(ctid)?;
        let pk = self.primary_key(schema, table).await?;
        let sql = format!(
            "SELECT * FROM {} WHERE {}",
            self.target(schema, table),
            self.where_key(schema, table, &key).await?
        );
        let source = self
            .execute(&sql)
            .await?
            .rows
            .into_iter()
            .next()
            .ok_or_else(|| "Zeile nicht gefunden".to_string())?;
        let auto_pk = pk.len() == 1 && source.get(&pk[0]).is_some_and(|v| v.is_number());
        let values: HashMap<String, Option<String>> = source
            .as_object()
            .map(|obj| {
                obj.iter()
                    .filter(|(k, _)| !(auto_pk && *k == &pk[0]))
                    .map(|(k, v)| (k.clone(), json_to_text(v)))
                    .collect()
            })
            .unwrap_or_default();
        self.insert_row(schema, table, &values).await
    }

    async fn delete_row(&self, schema: &str, table: &str, ctid: &str) -> Result<(), String> {
        let key = parse_key(ctid)?;
        self.single_row(schema, table, &key).await?;
        let sql = self.delete_sql(schema, table, &key).await?;
        let res = self.execute(&sql).await?;
        if res.rows_affected == Some(0) {
            return Err("Zeile nicht gefunden".to_string());
        }
        Ok(())
    }
}

async fn ora<T, F>(conn: OracleConn, f: F) -> Result<T, String>
where
    T: Send + 'static,
    F: FnOnce(&mut oracle::Connection) -> Result<T, String> + Send + 'static,
{
    tokio::task::spawn_blocking(move || {
        let mut guard = conn
            .lock()
            .map_err(|_| "Oracle-Verbindung ist blockiert".to_string())?;
        f(&mut guard)
    })
    .await
    .map_err(|e| format!("Oracle-Task fehlgeschlagen: {e}"))?
}

#[derive(Debug, Clone, serde::Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum RowChange {
    Update {
        ctid: String,
        updates: HashMap<String, Option<String>>,
    },
    Insert {
        values: HashMap<String, Option<String>>,
    },
    Delete {
        ctid: String,
    },
}

#[derive(Debug, PartialEq, serde::Serialize)]
pub struct RowChangeSql {
    pub index: usize,
    pub sql: String,
    pub params: Vec<String>,
}

#[derive(Debug, PartialEq, serde::Serialize)]
pub struct RowChangesOutcome {
    pub applied: usize,
    pub failed: Option<usize>,
    pub error: Option<String>,
}

pub struct TransactionManager {
    transactions: Mutex<HashMap<String, (Arc<TransactionEntry>, Messages)>>,
}

pub type TransactionState = Arc<TransactionManager>;

pub fn create_transaction_state() -> TransactionState {
    Arc::new(TransactionManager {
        transactions: Mutex::new(HashMap::new()),
    })
}

impl TransactionManager {
    pub async fn supports_cancel(&self, tx_id: &str) -> bool {
        match self.entry(tx_id).await.as_deref() {
            Ok(TransactionEntry::Pg(..) | TransactionEntry::Oracle(..)) => true,
            Ok(TransactionEntry::Generic(g)) => {
                matches!(g.kind, DatabaseKind::Sqlite | DatabaseKind::Mysql)
            }
            _ => false,
        }
    }

    async fn insert_entry(&self, entry: TransactionEntry, output: Messages) -> String {
        let tx_id = format!("tx_{}", TX_COUNTER.fetch_add(1, Ordering::Relaxed));
        self.transactions
            .lock()
            .await
            .insert(tx_id.clone(), (Arc::new(entry), output));
        tx_id
    }

    async fn tx(&self, tx_id: &str) -> Result<(Arc<TransactionEntry>, Messages), String> {
        self.transactions
            .lock()
            .await
            .get(tx_id)
            .cloned()
            .ok_or_else(|| "Transaktion nicht gefunden".to_string())
    }

    async fn entry(&self, tx_id: &str) -> Result<Arc<TransactionEntry>, String> {
        self.tx(tx_id).await.map(|(entry, _)| entry)
    }

    pub async fn begin(
        &self,
        kind: DatabaseKind,
        connection_string: &str,
        database: Option<&str>,
        pool_state: &PoolState,
    ) -> Result<String, String> {
        self.begin_session(kind, connection_string, database, pool_state, false)
            .await
    }

    pub async fn begin_session(
        &self,
        kind: DatabaseKind,
        connection_string: &str,
        database: Option<&str>,
        pool_state: &PoolState,
        editor_session: bool,
    ) -> Result<String, String> {
        let output = Messages::default();
        let entry = server_output::capture(
            output.clone(),
            Self::open(
                kind,
                connection_string,
                database,
                pool_state,
                editor_session,
            ),
        )
        .await?;
        Ok(self.insert_entry(entry, output).await)
    }

    async fn open(
        kind: DatabaseKind,
        connection_string: &str,
        database: Option<&str>,
        pool_state: &PoolState,
        editor_session: bool,
    ) -> Result<TransactionEntry, String> {
        match kind {
            DatabaseKind::Postgres => {}
            DatabaseKind::Oracle => {
                let key = super::connection::connection_key(connection_string, database);
                let adapter =
                    oracle::OracleAdapter::new(connection_string, pool_state.clone(), key)?;
                let (conn, session) = adapter.open_transaction(editor_session).await?;
                return Ok(TransactionEntry::Oracle(Arc::new(conn), session));
            }
            DatabaseKind::Dynamodb => {
                let key = super::connection::connection_key(connection_string, database);
                let tx = Box::new(super::dynamodb::DynamoTx::new(connection_string, key)?);
                return Ok(TransactionEntry::Dynamo(tx));
            }
            DatabaseKind::Convex => {
                return Ok(TransactionEntry::Convex(Box::new(
                    super::convex::ConvexTx::new(connection_string)?,
                )));
            }
            kind => {
                let adapter = super::create_adapter_from_string(
                    kind,
                    connection_string,
                    database,
                    pool_state.clone(),
                )?;
                let session = adapter.begin_transaction().await?;
                return Ok(TransactionEntry::Generic(Generic {
                    kind,
                    adapter,
                    session: Mutex::new(session),
                    shapes: Mutex::new((0, HashMap::new())),
                }));
            }
        }
        let (config, ssl) = super::connection::parse_connection(connection_string, database)?;
        let conn = super::execution::connect_postgres(&config, &ssl).await?;
        super::postgres::begin_guarded(&conn, "BEGIN", &[super::postgres::TRANSACTION_IDLE_GUARD])
            .await
            .map_err(map_pg_err)?;
        Ok(TransactionEntry::Pg(
            Arc::new(super::execution::PgSession::new(conn)),
            ssl,
        ))
    }

    pub async fn execute_with_params(
        &self,
        tx_id: &str,
        sql: &str,
        params: &[Option<String>],
    ) -> Result<QueryResult, String> {
        let (entry, output) = self.tx(tx_id).await?;
        server_output::capture(output, self.run_with_params(entry, sql, params)).await
    }

    async fn run_with_params(
        &self,
        entry: Arc<TransactionEntry>,
        sql: &str,
        params: &[Option<String>],
    ) -> Result<QueryResult, String> {
        let (session, ssl) = match &*entry {
            TransactionEntry::Pg(c, ssl) => (c, ssl.clone()),
            _ => {
                return Err(super::unsupported("Bind-Parameter"));
            }
        };
        let conn = session.lock().await?;
        let outcome = super::execution::postgres(
            &conn,
            &ssl,
            Some(session),
            super::postgres::run_params_query(&conn, sql, params),
        )
        .await;
        session.finish(outcome)
    }

    pub async fn versioning_adapter(
        &self,
        tx_id: &str,
        pool: PoolState,
    ) -> Result<Box<dyn DatabaseAdapter>, String> {
        match &*self.entry(tx_id).await? {
            TransactionEntry::Pg(session, ssl) => Ok(Box::new(
                super::postgres::PostgresAdapter::from_session(session.clone(), ssl.clone(), pool),
            )),
            _ => Err("Transaktionsgebundene Metadaten benötigen PostgreSQL".into()),
        }
    }

    pub async fn versioning_oracle_timeout(
        &self,
        tx_id: &str,
        milliseconds: u64,
    ) -> Result<(), String> {
        if !(100..=3_600_000).contains(&milliseconds) {
            return Err("Ungültiges Oracle-Zeitlimit".into());
        }
        match &*self.entry(tx_id).await? {
            TransactionEntry::Oracle(c, _) => {
                ora(c.clone(), move |c| {
                    c.set_call_timeout(Some(std::time::Duration::from_millis(milliseconds)))
                        .map_err(|e| e.to_string())
                })
                .await
            }
            _ => Err("Zeitlimit benötigt eine Oracle-Sitzung".into()),
        }
    }

    pub async fn execute_with_binds(
        &self,
        tx_id: &str,
        sql: &str,
        binds: &[super::BindVariable],
    ) -> Result<super::BoundResult, String> {
        let TransactionEntry::Oracle(c, session) = &*self.entry(tx_id).await? else {
            return Err(super::unsupported("SQL*Plus-Bindvariablen"));
        };
        let session = session.clone();
        let sql = sql.to_string();
        let binds = binds.to_vec();
        let limit = super::execution::row_limit();
        let call = oracle::CallGuard::current("transaction");
        ora(c.clone(), move |c| {
            call.run(c, |c| {
                let run = || oracle::execute_binds(c, &sql, &binds, limit);
                match session {
                    Some(session) => session.follow(c, &sql, run),
                    None => run(),
                }
            })
        })
        .await
    }

    pub async fn oracle_changes(&self, tx_id: &str) -> Result<Vec<oracle::TxTableChanges>, String> {
        match &*self.entry(tx_id).await? {
            TransactionEntry::Oracle(c, _) => ora(c.clone(), |c| oracle::tx_table_changes(c)).await,
            _ => Err("Datenbank-Diff gibt es nur für Oracle-Transaktionen".into()),
        }
    }

    pub async fn server_output(&self, tx_id: &str) -> Result<Vec<ServerMessage>, String> {
        let (entry, output) = self.tx(tx_id).await?;
        let mut messages = output.take();
        if let TransactionEntry::Oracle(c, _) = &*entry {
            let lines = ora(c.clone(), |c| oracle::read_output(c)).await?;
            messages.extend(oracle::output_messages(lines));
        }
        Ok(messages)
    }

    pub async fn execute(&self, tx_id: &str, sql: &str) -> Result<QueryResult, String> {
        let (entry, output) = self.tx(tx_id).await?;
        server_output::capture(output, self.run(entry, sql)).await
    }

    async fn run(&self, entry: Arc<TransactionEntry>, sql: &str) -> Result<QueryResult, String> {
        let (session, ssl) = match &*entry {
            TransactionEntry::Pg(c, ssl) => (c, ssl.clone()),
            TransactionEntry::Oracle(c, session) => {
                let sql = sql.to_string();
                let session = session.clone();
                let call = oracle::CallGuard::current("transaction");
                return ora(c.clone(), move |c| {
                    call.run(c, |c| match session {
                        Some(session) => session.follow(c, &sql, || oracle::tx_execute(c, &sql)),
                        None => oracle::tx_execute(c, &sql),
                    })
                })
                .await;
            }
            TransactionEntry::Generic(g) => return g.run_statement(sql).await,
            TransactionEntry::Dynamo(d) => return d.execute(sql).await,
            TransactionEntry::Convex(c) => return c.execute(sql).await,
        };
        let conn = session.lock().await?;
        let outcome = super::execution::postgres(
            &conn,
            &ssl,
            Some(session),
            super::postgres::run_simple_query(&conn, sql),
        )
        .await;
        session.finish(outcome)
    }

    pub async fn update_row(
        &self,
        tx_id: &str,
        schema: &str,
        table: &str,
        ctid: &str,
        updates: &HashMap<String, Option<String>>,
    ) -> Result<String, String> {
        let entry = self.entry(tx_id).await?;
        let conn = match &*entry {
            TransactionEntry::Pg(c, _) => c,
            TransactionEntry::Oracle(c, _) => {
                let (schema, table, ctid, updates) = (
                    schema.to_string(),
                    table.to_string(),
                    ctid.to_string(),
                    updates.clone(),
                );
                return ora(c.clone(), move |c| {
                    oracle::tx_update_row(c, &schema, &table, &ctid, &updates)
                })
                .await;
            }
            TransactionEntry::Generic(g) => {
                return g.update_row(schema, table, ctid, updates).await
            }
            TransactionEntry::Dynamo(d) => return d.update_row(table, ctid, updates).await,
            TransactionEntry::Convex(c) => return c.update(table, ctid, updates).await,
        };

        let row_id = PgRowId::parse(ctid)?;
        let conn = conn.lock().await?;

        let Some(sql) = pg_update_sql(&conn, schema, table, &row_id, updates).await? else {
            return Ok(ctid.to_string());
        };

        conn.batch_execute("SAVEPOINT l8_op")
            .await
            .map_err(map_pg_err)?;
        match conn.query(sql.as_str(), &[]).await {
            Ok(rows) => {
                conn.batch_execute("RELEASE SAVEPOINT l8_op")
                    .await
                    .map_err(map_pg_err)?;
                match rows.first() {
                    Some(row) => Ok(row.get::<_, String>(0)),
                    None => Err(PG_ROW_GONE.to_string()),
                }
            }
            Err(e) => {
                let _ = conn.batch_execute("ROLLBACK TO SAVEPOINT l8_op").await;
                Err(map_pg_err(e))
            }
        }
    }

    pub async fn insert_row(
        &self,
        tx_id: &str,
        schema: &str,
        table: &str,
        values: &HashMap<String, Option<String>>,
    ) -> Result<serde_json::Value, String> {
        let entry = self.entry(tx_id).await?;
        let conn = match &*entry {
            TransactionEntry::Pg(c, _) => c,
            TransactionEntry::Oracle(c, _) => {
                let (schema, table, values) =
                    (schema.to_string(), table.to_string(), values.clone());
                return ora(c.clone(), move |c| {
                    oracle::tx_insert_row(c, &schema, &table, &values)
                })
                .await;
            }
            TransactionEntry::Generic(g) => return g.insert_row(schema, table, values).await,
            TransactionEntry::Dynamo(d) => return d.insert_row(table, values).await,
            TransactionEntry::Convex(c) => {
                return c.wrote(c.adapter().insert_row(table, values).await)
            }
        };
        let conn = conn.lock().await?;
        let target = format!("{}.{}", quote_ident(schema), quote_ident(table));
        let sql = pg_insert_sql(&conn, schema, table, values).await?;

        conn.batch_execute("SAVEPOINT l8_op")
            .await
            .map_err(map_pg_err)?;
        let result = match conn.query(sql.as_str(), &[]).await {
            Ok(rows) => match rows.first() {
                Some(row) => pin_inserted(
                    &conn,
                    &target,
                    row.get::<_, super::exact_number::ExactJson>(0).0,
                )
                .await
                .map(Some),
                None => Ok(None),
            },
            Err(e) => Err(e),
        };
        match result {
            Ok(row) => {
                conn.batch_execute("RELEASE SAVEPOINT l8_op")
                    .await
                    .map_err(map_pg_err)?;
                row.ok_or_else(|| "Zeile konnte nicht eingefügt werden".to_string())
            }
            Err(e) => {
                let _ = conn.batch_execute("ROLLBACK TO SAVEPOINT l8_op").await;
                Err(map_pg_err(e))
            }
        }
    }

    pub async fn duplicate_row(
        &self,
        tx_id: &str,
        schema: &str,
        table: &str,
        ctid: &str,
    ) -> Result<serde_json::Value, String> {
        let entry = self.entry(tx_id).await?;
        let conn = match &*entry {
            TransactionEntry::Pg(c, _) => c,
            TransactionEntry::Oracle(c, _) => {
                let (schema, table, ctid) =
                    (schema.to_string(), table.to_string(), ctid.to_string());
                return ora(c.clone(), move |c| {
                    oracle::tx_duplicate_row(c, &schema, &table, &ctid)
                })
                .await;
            }
            TransactionEntry::Generic(g) => return g.duplicate_row(schema, table, ctid).await,
            TransactionEntry::Dynamo(_) => {
                return Err("DynamoDB-Zeilen lassen sich nur mit neuem Schlüssel duplizieren. Nutze Zeile einfügen.".to_string())
            }
            TransactionEntry::Convex(c) => {
                return c.wrote(c.adapter().duplicate_row(table, ctid).await)
            }
        };

        let row_id = PgRowId::parse(ctid)?;
        let conn = conn.lock().await?;

        let col_rows = conn
            .query(
                "SELECT column_name FROM information_schema.columns \
                 WHERE table_schema = $1 AND table_name = $2 \
                 AND is_generated <> 'ALWAYS' AND is_identity <> 'YES' \
                 AND (column_default IS NULL OR column_default NOT LIKE 'nextval(%') \
                 ORDER BY ordinal_position",
                &[&schema, &table],
            )
            .await
            .map_err(map_pg_err)?;

        let cols: Vec<String> = col_rows
            .iter()
            .map(|r| quote_ident(&r.get::<_, String>(0)))
            .collect();

        let target = format!("{}.{}", quote_ident(schema), quote_ident(table));

        let sql = if cols.is_empty() {
            format!(
                "WITH ins AS (INSERT INTO {target} DEFAULT VALUES RETURNING *, {PG_INSERTED_ID} AS __l8_ctid) \
                 SELECT (to_jsonb(ins) - '__l8_ctid') || jsonb_build_object('__ctid__', __l8_ctid::text) FROM ins",
            )
        } else {
            let col_list = cols.join(", ");
            let row_filter = row_id.filter(schema, table);
            format!(
                "WITH ins AS (INSERT INTO {target} ({col_list}) \
                 SELECT {col_list} FROM {target} WHERE {row_filter} \
                 RETURNING *, {PG_INSERTED_ID} AS __l8_ctid) \
                 SELECT (to_jsonb(ins) - '__l8_ctid') || jsonb_build_object('__ctid__', __l8_ctid::text) FROM ins",
            )
        };

        conn.batch_execute("SAVEPOINT l8_op")
            .await
            .map_err(map_pg_err)?;
        let result = match conn.query(sql.as_str(), &[]).await {
            Ok(rows) => match rows.first() {
                Some(row) => pin_inserted(
                    &conn,
                    &target,
                    row.get::<_, super::exact_number::ExactJson>(0).0,
                )
                .await
                .map(Some),
                None => Ok(None),
            },
            Err(e) => Err(e),
        };
        match result {
            Ok(row) => {
                conn.batch_execute("RELEASE SAVEPOINT l8_op")
                    .await
                    .map_err(map_pg_err)?;
                row.ok_or_else(|| "Zeile konnte nicht dupliziert werden".to_string())
            }
            Err(e) => {
                let _ = conn.batch_execute("ROLLBACK TO SAVEPOINT l8_op").await;
                Err(map_pg_err(e))
            }
        }
    }

    pub async fn delete_row(
        &self,
        tx_id: &str,
        schema: &str,
        table: &str,
        ctid: &str,
    ) -> Result<(), String> {
        let entry = self.entry(tx_id).await?;
        let conn = match &*entry {
            TransactionEntry::Pg(c, _) => c,
            TransactionEntry::Oracle(c, _) => {
                let (schema, table, ctid) =
                    (schema.to_string(), table.to_string(), ctid.to_string());
                return ora(c.clone(), move |c| {
                    oracle::tx_delete_row(c, &schema, &table, &ctid)
                })
                .await;
            }
            TransactionEntry::Generic(g) => return g.delete_row(schema, table, ctid).await,
            TransactionEntry::Dynamo(d) => return d.delete_row(table, ctid).await,
            TransactionEntry::Convex(c) => return c.delete(table, ctid).await,
        };

        let row_id = PgRowId::parse(ctid)?;
        let conn = conn.lock().await?;

        let sql = pg_delete_sql(schema, table, &row_id);

        conn.batch_execute("SAVEPOINT l8_op")
            .await
            .map_err(map_pg_err)?;
        match conn.execute(sql.as_str(), &[]).await {
            Ok(affected) => {
                conn.batch_execute("RELEASE SAVEPOINT l8_op")
                    .await
                    .map_err(map_pg_err)?;
                if affected == 0 {
                    return Err(PG_ROW_GONE.to_string());
                }
                Ok(())
            }
            Err(e) => {
                let _ = conn.batch_execute("ROLLBACK TO SAVEPOINT l8_op").await;
                Err(map_pg_err(e))
            }
        }
    }

    pub async fn preview_row_changes(
        &self,
        kind: DatabaseKind,
        connection_string: &str,
        database: Option<&str>,
        pool_state: &PoolState,
        schema: &str,
        table: &str,
        changes: &[RowChange],
    ) -> Result<Vec<RowChangeSql>, String> {
        let tx_id = self
            .begin(kind, connection_string, database, pool_state)
            .await?;
        let mut statements = Vec::with_capacity(changes.len());
        let mut outcome = Ok(());
        for (index, change) in changes.iter().enumerate() {
            match self.row_change_sql(&tx_id, schema, table, change).await {
                Ok(Some((sql, params))) => statements.push(RowChangeSql { index, sql, params }),
                Ok(None) => {}
                Err(error) => {
                    outcome = Err(error);
                    break;
                }
            }
        }
        let _ = self.rollback(&tx_id).await;
        if self.entry(&tx_id).await.is_ok() {
            self.transactions.lock().await.remove(&tx_id);
        }
        outcome.map(|()| statements)
    }

    async fn row_change_sql(
        &self,
        tx_id: &str,
        schema: &str,
        table: &str,
        change: &RowChange,
    ) -> Result<Option<(String, Vec<String>)>, String> {
        let entry = self.entry(tx_id).await?;
        match &*entry {
            TransactionEntry::Pg(c, _) => {
                let conn = c.lock().await?;
                match change {
                    RowChange::Update { ctid, updates } => {
                        let row_id = PgRowId::parse(ctid)?;
                        pg_update_sql(&conn, schema, table, &row_id, updates).await
                    }
                    RowChange::Insert { values } => {
                        pg_insert_sql(&conn, schema, table, values).await.map(Some)
                    }
                    RowChange::Delete { ctid } => {
                        Ok(Some(pg_delete_sql(schema, table, &PgRowId::parse(ctid)?)))
                    }
                }
                .map(|sql| sql.map(|sql| (sql, Vec::new())))
            }
            TransactionEntry::Oracle(c, _) => {
                let (schema, table, change) =
                    (schema.to_string(), table.to_string(), change.clone());
                ora(c.clone(), move |c| {
                    oracle::tx_change_sql(c, &schema, &table, &change)
                })
                .await
            }
            TransactionEntry::Generic(g) => g
                .change_sql(schema, table, change)
                .await
                .map(|sql| sql.map(|sql| (sql, Vec::new()))),
            TransactionEntry::Dynamo(_) => {
                Err("Für DynamoDB gibt es keine SQL-Vorschau.".to_string())
            }
            TransactionEntry::Convex(_) => {
                Err("Für Convex gibt es keine SQL-Vorschau.".to_string())
            }
        }
    }

    pub async fn apply_row_changes(
        &self,
        tx_id: &str,
        schema: &str,
        table: &str,
        changes: &[RowChange],
    ) -> RowChangesOutcome {
        for (index, change) in changes.iter().enumerate() {
            let result = match change {
                RowChange::Update { updates, .. } if updates.is_empty() => Ok(()),
                RowChange::Update { ctid, updates } => self
                    .update_row(tx_id, schema, table, ctid, updates)
                    .await
                    .map(|_| ()),
                RowChange::Insert { values } => self
                    .insert_row(tx_id, schema, table, values)
                    .await
                    .map(|_| ()),
                RowChange::Delete { ctid } => self.delete_row(tx_id, schema, table, ctid).await,
            };
            if let Err(error) = result {
                return RowChangesOutcome {
                    applied: index,
                    failed: Some(index),
                    error: Some(error),
                };
            }
        }
        RowChangesOutcome {
            applied: changes.len(),
            failed: None,
            error: None,
        }
    }

    pub async fn commit(&self, tx_id: &str) -> Result<(), String> {
        let entry = self.entry(tx_id).await?;
        let outcome = match &*entry {
            TransactionEntry::Pg(c, _) => {
                let conn = c.lock().await?;
                conn.simple_query("SELECT 1").await.map_err(|error| {
                    if error.is_closed() {
                        return "Commit nicht möglich: Die Datenbank hat die Sitzung beendet (z. B. nach 30 Minuten Leerlauf in der Transaktion). Die Änderungen wurden verworfen; Transaktion zurückrollen, um sie zu schließen.".to_string();
                    }
                    format!(
                        "Commit nicht ausgeführt; Transaktion prüfen und zurückrollen: {}",
                        map_pg_err(error)
                    )
                })?;
                conn.simple_query("COMMIT").await.map_err(map_pg_err)?;
                Ok(())
            }
            TransactionEntry::Oracle(c, _) => ora(c.clone(), |c| oracle::tx_finish(c, true)).await,
            TransactionEntry::Generic(g) => g.session.lock().await.commit().await,
            TransactionEntry::Dynamo(d) => d.commit().await,
            TransactionEntry::Convex(c) => c.commit().await,
        };
        if outcome.is_ok() {
            self.transactions.lock().await.remove(tx_id);
        }
        outcome
    }

    pub async fn rollback(&self, tx_id: &str) -> Result<(), String> {
        let entry = self.entry(tx_id).await?;
        let outcome = match &*entry {
            TransactionEntry::Pg(c, _) => {
                match c.lock_for_cleanup().await.simple_query("ROLLBACK").await {
                    Err(error) if !error.is_closed() => Err(map_pg_err(error)),
                    _ => Ok(()),
                }
            }
            TransactionEntry::Oracle(c, _) => ora(c.clone(), |c| oracle::tx_finish(c, false)).await,
            TransactionEntry::Generic(g) => g.session.lock().await.rollback().await,
            TransactionEntry::Dynamo(d) => d.rollback().await,
            TransactionEntry::Convex(c) => c.rollback().await,
        };
        if outcome.is_ok() || matches!(&*entry, TransactionEntry::Convex(_)) {
            self.transactions.lock().await.remove(tx_id);
        }
        outcome
    }

    pub async fn list_active_ids(&self) -> Vec<String> {
        self.transactions.lock().await.keys().cloned().collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;

    #[test]
    fn key_helpers() {
        assert!(parse_key("").is_err());
        assert!(parse_key("{}").is_err());
        let key = parse_key(r#"{"id":1,"name":"a'b","x":null}"#).unwrap();
        assert_eq!(
            where_key(DatabaseKind::Sqlite, &key, &HashSet::new()),
            r#""id" = 1 AND "name" = 'a''b' AND "x" IS NULL"#
        );
        assert_eq!(quote(DatabaseKind::Mysql, "a`b"), "`a``b`");
        assert_eq!(lit(DatabaseKind::Mssql, "x"), "N'x'");
    }

    #[test]
    fn binary_key_columns_match_as_binary_literals() {
        let key = parse_key(r#"{"id":"\\x0a0B","name":"\\x41","n":7}"#).unwrap();
        let binary = HashSet::from(["id".to_string()]);
        for (kind, blob) in [
            (DatabaseKind::Mysql, "X'0a0B'"),
            (DatabaseKind::Sqlite, "X'0a0B'"),
            (DatabaseKind::SqliteHttp, "X'0a0B'"),
            (DatabaseKind::Mssql, "0x0a0B"),
        ] {
            let sql = where_key(kind, &key, &binary);
            for expected in [
                format!("{} = {blob}", quote(kind, "id")),
                format!("{} = {}", quote(kind, "name"), lit(kind, "\\x41")),
                format!("{} = 7", quote(kind, "n")),
            ] {
                assert!(sql.contains(&expected), "{kind:?}: {sql} lacks {expected}");
            }
        }
        let not_hex = parse_key(r#"{"id":"abc"}"#).unwrap();
        assert_eq!(
            where_key(DatabaseKind::Mysql, &not_hex, &binary),
            "`id` = 'abc'"
        );
    }

    #[tokio::test]
    async fn sqlite_blob_primary_keys_can_be_updated_and_deleted() {
        let path =
            std::env::temp_dir().join(format!("l8db-blob-key-{}.sqlite", std::process::id()));
        let _ = std::fs::remove_file(&path);
        let url = format!("sqlite://{}?mode=rwc", path.display());
        let pool = super::super::pool::create_pool_state();
        let adapter = super::super::create_adapter_from_string(
            DatabaseKind::Sqlite,
            &url,
            None,
            pool.clone(),
        )
        .unwrap();
        for sql in [
            "CREATE TABLE t (id BLOB PRIMARY KEY, note TEXT)",
            "INSERT INTO t VALUES (X'0102', 'a'), (X'0a0b', 'b')",
        ] {
            adapter.execute_query(sql).await.unwrap();
        }
        let tx = create_transaction_state();
        let id = tx
            .begin(DatabaseKind::Sqlite, &url, None, &pool)
            .await
            .unwrap();
        let updates = HashMap::from([("note".to_string(), Some("changed".to_string()))]);
        tx.update_row(&id, "main", "t", r#"{"id":"\\x0102"}"#, &updates)
            .await
            .unwrap();
        tx.delete_row(&id, "main", "t", r#"{"id":"\\x0a0b"}"#)
            .await
            .unwrap();
        let rows = tx
            .execute(&id, "SELECT hex(id) AS id, note FROM t ORDER BY id")
            .await
            .unwrap()
            .rows;
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0]["id"], "0102");
        assert_eq!(rows[0]["note"], "changed");
        tx.rollback(&id).await.unwrap();
        let _ = std::fs::remove_file(&path);
    }

    #[tokio::test]
    async fn sqlite_null_primary_keys_never_edit_several_rows() {
        let path =
            std::env::temp_dir().join(format!("l8db-null-key-{}.sqlite", std::process::id()));
        let _ = std::fs::remove_file(&path);
        let url = format!("sqlite://{}?mode=rwc", path.display());
        let pool = super::super::pool::create_pool_state();
        let adapter = super::super::create_adapter_from_string(
            DatabaseKind::Sqlite,
            &url,
            None,
            pool.clone(),
        )
        .unwrap();
        for sql in [
            "CREATE TABLE t (id TEXT PRIMARY KEY, note TEXT)",
            "INSERT INTO t VALUES (NULL, 'a'), (NULL, 'b'), ('k', 'c')",
        ] {
            adapter.execute_query(sql).await.unwrap();
        }
        let tx = create_transaction_state();
        let id = tx
            .begin(DatabaseKind::Sqlite, &url, None, &pool)
            .await
            .unwrap();
        let updates = HashMap::from([("note".to_string(), Some("changed".to_string()))]);
        let key = r#"{"id":null}"#;
        let error = tx
            .update_row(&id, "main", "t", key, &updates)
            .await
            .unwrap_err();
        assert!(error.contains("nicht eindeutig"), "{error}");
        let error = tx.delete_row(&id, "main", "t", key).await.unwrap_err();
        assert!(error.contains("nicht eindeutig"), "{error}");
        let notes = |rows: Vec<serde_json::Value>| -> Vec<String> {
            rows.iter()
                .map(|row| row["note"].as_str().unwrap().to_string())
                .collect()
        };
        let rows = tx
            .execute(&id, "SELECT note FROM t ORDER BY note")
            .await
            .unwrap()
            .rows;
        assert_eq!(notes(rows), ["a", "b", "c"]);
        tx.execute(&id, "DELETE FROM t WHERE note = 'b'")
            .await
            .unwrap();
        tx.update_row(&id, "main", "t", key, &updates)
            .await
            .unwrap();
        let rows = tx
            .execute(&id, "SELECT note FROM t ORDER BY note")
            .await
            .unwrap()
            .rows;
        assert_eq!(notes(rows), ["c", "changed"]);
        tx.rollback(&id).await.unwrap();
        let _ = std::fs::remove_file(&path);
    }

    #[test]
    fn pg_row_id_pins_the_physical_relation() {
        let partition = PgRowId::parse(" (0, 1)@16384 ").unwrap();
        assert_eq!(
            partition.filter("public", "orders"),
            "ctid = '(0,1)'::tid AND tableoid = 16384::oid"
        );
        assert_eq!(
            PgRowId::parse("(0,3)@26490@812")
                .unwrap()
                .filter("public", "t"),
            "ctid = '(0,3)'::tid AND tableoid = 26490::oid AND xmin = '812'::xid"
        );
        let legacy = PgRowId::parse("(12,7)").unwrap();
        assert_eq!(
            legacy.filter("my'schema", "Or\"ders"),
            r#"ctid = '(12,7)'::tid AND tableoid = '"my''schema"."Or""ders"'::regclass"#
        );
        for invalid in [
            "",
            "(0,1",
            "0,1",
            "(a,1)",
            "(0,1)@",
            "(0,1)@-1",
            "(0,1)@1 OR true",
            "(0,1)'; DROP TABLE x; --",
            "(0,70000)",
            "(0,1)@16384@1@2",
            "(0,1)@16384@x",
        ] {
            assert!(PgRowId::parse(invalid).is_err(), "{invalid}");
        }
        assert!(
            !crate::db::postgres::table_page_sql("s", "t", "", None, true, &[])
                .contains("t.ctid AS")
        );
        assert!(
            crate::db::postgres::table_page_sql("s", "t", "", None, true, &[])
                .contains("t.ctid::text || '@' || t.tableoid::text || '@' || t.xmin::text")
        );
        let keyed =
            |order| crate::db::postgres::table_page_sql("s", "t", "", order, true, &["id".into()]);
        assert!(keyed(None).contains("ORDER BY t.\"id\" LIMIT"));
        assert!(keyed(None).ends_with("ORDER BY p.\"id\""));
        assert!(keyed(Some(("name", true))).contains("ORDER BY t.\"name\" DESC, t.\"id\" LIMIT"));
        assert!(keyed(Some(("name", true))).ends_with("ORDER BY p.\"name\" DESC, p.\"id\""));
        assert!(
            !crate::db::postgres::table_page_sql("s", "t", "", None, true, &[])
                .contains("ORDER BY")
        );
        let ordered = crate::db::postgres::table_page_sql(
            "s",
            "t",
            " WHERE a = 1 ORDER BY b DESC\n",
            None,
            true,
            &["id".into()],
        );
        assert!(ordered.contains("ORDER BY b DESC\n, t.\"id\" LIMIT"));
        assert_eq!(ordered.matches("ORDER BY").count(), 1);
    }

    #[test]
    fn binary_literals_per_dialect() {
        assert_eq!(
            super::binary_lit(DatabaseKind::Mysql, "\\x00ff").as_deref(),
            Some("X'00ff'")
        );
        assert_eq!(
            super::binary_lit(DatabaseKind::Sqlite, "\\x").as_deref(),
            Some("X''")
        );
        assert_eq!(
            super::binary_lit(DatabaseKind::Mssql, "\\xab").as_deref(),
            Some("0xab")
        );
        assert_eq!(
            super::binary_lit(DatabaseKind::Mssql, "0x00FF").as_deref(),
            Some("0x00FF")
        );
        assert_eq!(
            super::binary_lit(DatabaseKind::Mssql, "0x").as_deref(),
            Some("0x")
        );
        assert_eq!(super::binary_lit(DatabaseKind::Mssql, "0x0G"), None);
        assert_eq!(
            super::binary_lit(DatabaseKind::Mysql, "0xC3A4").as_deref(),
            Some("X'C3A4'")
        );
        assert_eq!(super::binary_lit(DatabaseKind::Sqlite, "0x00"), None);
        assert_eq!(super::binary_lit(DatabaseKind::Mysql, "\\x0g"), None);
        assert_eq!(
            super::binary_lit(DatabaseKind::Duckdb, "\\x00ff").as_deref(),
            Some("from_hex('00ff')")
        );
        assert_eq!(super::binary_lit(DatabaseKind::Postgres, "\\x00"), None);
        let binary = std::collections::HashSet::from(["b".to_string()]);
        let value = Some("\\x0102".to_string());
        assert_eq!(
            super::value_lit(DatabaseKind::Mysql, &binary, "b", &value),
            "X'0102'"
        );
        assert_eq!(
            super::value_lit(DatabaseKind::Mysql, &binary, "t", &value),
            "_utf8mb4 X'5C7830313032'"
        );
    }

    #[test]
    fn transaction_path_fits_the_windows_main_thread_stack() {
        let dir = tempfile::tempdir().unwrap();
        let url = format!(
            "sqlite://{}?mode=rwc",
            dir.path().join("stack.sqlite").display()
        );
        std::thread::Builder::new()
            .stack_size(1 << 20)
            .spawn(move || {
                let runtime = tokio::runtime::Builder::new_current_thread()
                    .enable_all()
                    .build()
                    .unwrap();
                let pool = super::super::pool::create_pool_state();
                let tx = TransactionManager {
                    transactions: Mutex::new(HashMap::new()),
                };
                let begin = tx.begin(DatabaseKind::Sqlite, &url, None, &pool);
                let begin_size = std::mem::size_of_val(&begin);
                let id = runtime.block_on(begin).unwrap();
                runtime
                    .block_on(tx.execute(&id, "CREATE TABLE t (id INTEGER PRIMARY KEY, note TEXT)"))
                    .unwrap();
                let values = HashMap::from([("note".to_string(), Some("x".to_string()))]);
                let insert = tx.insert_row(&id, "main", "t", &values);
                let insert_size = std::mem::size_of_val(&insert);
                runtime.block_on(insert).unwrap();
                let execute = tx.execute(
                    &id,
                    "DELETE FROM t WHERE coalesce(note, '') = 'x' AND id IS NOT NULL",
                );
                let execute_size = std::mem::size_of_val(&execute);
                runtime.block_on(execute).unwrap();
                runtime.block_on(tx.commit(&id)).unwrap();
                eprintln!(
                    "future bytes: begin {begin_size}, insert_row {insert_size}, execute {execute_size}"
                );
                for size in [begin_size, insert_size, execute_size] {
                    assert!(size < 64 * 1024, "{size}");
                }
            })
            .unwrap()
            .join()
            .unwrap();
    }

    #[tokio::test]
    async fn sqlite_binary_roundtrip() {
        let dir = std::env::temp_dir().join(format!("l8db-bin-{}.sqlite", std::process::id()));
        let _ = std::fs::remove_file(&dir);
        let url = format!("sqlite://{}?mode=rwc", dir.display());
        let pool = super::super::pool::create_pool_state();
        let adapter = super::super::create_adapter_from_string(
            DatabaseKind::Sqlite,
            &url,
            None,
            pool.clone(),
        )
        .unwrap();
        adapter
            .execute_query("CREATE TABLE t (id INTEGER PRIMARY KEY, data BLOB, note TEXT)")
            .await
            .unwrap();
        let tx = TransactionManager {
            transactions: Mutex::new(HashMap::new()),
        };
        let id = tx
            .begin(DatabaseKind::Sqlite, &url, None, &pool)
            .await
            .unwrap();
        let values = HashMap::from([
            ("data".to_string(), Some("\\x89504e47".to_string())),
            ("note".to_string(), Some("\\x41".to_string())),
        ]);
        let row = tx.insert_row(&id, "main", "t", &values).await.unwrap();
        assert_eq!(row["data"], "\\x89504e47");
        assert_eq!(row["note"], "\\x41");
        let ctid = row["__ctid__"].as_str().unwrap().to_string();
        let updates = HashMap::from([("data".to_string(), Some("\\x00ff10".to_string()))]);
        tx.update_row(&id, "main", "t", &ctid, &updates)
            .await
            .unwrap();
        let res = tx
            .execute(
                &id,
                "SELECT typeof(data) AS kind, length(data) AS n, data, note FROM t",
            )
            .await
            .unwrap();
        assert_eq!(res.rows[0]["kind"], "blob");
        assert_eq!(res.rows[0]["n"], 3);
        assert_eq!(res.rows[0]["data"], "\\x00ff10");
        assert_eq!(res.rows[0]["note"], "\\x41");
        tx.rollback(&id).await.unwrap();
        let _ = std::fs::remove_file(&dir);
    }

    #[tokio::test]
    async fn duckdb_row_edits_commit_and_roll_back() {
        let dir = tempfile::tempdir().unwrap();
        let url = format!(
            "duckdb://{}?mode=rwc",
            dir.path().join("edit.duckdb").display()
        );
        let pool = super::super::pool::create_pool_state();
        let adapter = super::super::create_adapter_from_string(
            DatabaseKind::Duckdb,
            &url,
            None,
            pool.clone(),
        )
        .unwrap();
        adapter
            .execute_query("CREATE TABLE t (id INTEGER PRIMARY KEY, data BLOB, note VARCHAR)")
            .await
            .unwrap();
        let tx = TransactionManager {
            transactions: Mutex::new(HashMap::new()),
        };
        let id = tx
            .begin(DatabaseKind::Duckdb, &url, None, &pool)
            .await
            .unwrap();
        let values = HashMap::from([
            ("id".to_string(), Some("1".to_string())),
            ("data".to_string(), Some("\\x89504e47".to_string())),
            ("note".to_string(), Some("a".to_string())),
        ]);
        let row = tx.insert_row(&id, "main", "t", &values).await.unwrap();
        assert_eq!(row["data"], "\\x89504e47");
        let ctid = row["__ctid__"].as_str().unwrap().to_string();
        let updates = HashMap::from([("note".to_string(), Some("b".to_string()))]);
        tx.update_row(&id, "main", "t", &ctid, &updates)
            .await
            .unwrap();
        tx.commit(&id).await.unwrap();
        let rows = adapter
            .fetch_rows("main", "t", None, 10, 0, None, false, false, false)
            .await
            .unwrap();
        assert_eq!(rows.rows[0]["note"], "b");
        let id = tx
            .begin(DatabaseKind::Duckdb, &url, None, &pool)
            .await
            .unwrap();
        tx.delete_row(&id, "main", "t", &ctid).await.unwrap();
        tx.rollback(&id).await.unwrap();
        assert_eq!(
            adapter.count_rows("main", "t", None, false).await.unwrap(),
            1
        );
    }

    #[tokio::test]
    async fn staged_row_changes_preview_matches_apply_and_report_failures() {
        let dir = std::env::temp_dir().join(format!("l8db-staged-{}.sqlite", std::process::id()));
        let _ = std::fs::remove_file(&dir);
        let url = format!("sqlite://{}?mode=rwc", dir.display());
        let pool = super::super::pool::create_pool_state();
        let adapter = super::super::create_adapter_from_string(
            DatabaseKind::Sqlite,
            &url,
            None,
            pool.clone(),
        )
        .unwrap();
        adapter
            .execute_query("CREATE TABLE t (id INTEGER PRIMARY KEY, name TEXT, note TEXT)")
            .await
            .unwrap();
        adapter
            .execute_query("INSERT INTO t VALUES (1, 'a', 'x'), (2, 'b', 'y')")
            .await
            .unwrap();
        let tx = TransactionManager {
            transactions: Mutex::new(HashMap::new()),
        };
        let map = |pairs: &[(&str, Option<&str>)]| -> HashMap<String, Option<String>> {
            pairs
                .iter()
                .map(|(k, v)| (k.to_string(), v.map(str::to_string)))
                .collect()
        };
        let changes = vec![
            RowChange::Update {
                ctid: r#"{"id":1}"#.to_string(),
                updates: map(&[("note", Some("it's")), ("name", None)]),
            },
            RowChange::Insert {
                values: map(&[("id", Some("3")), ("name", Some("c"))]),
            },
            RowChange::Delete {
                ctid: r#"{"id":2}"#.to_string(),
            },
        ];
        let preview = tx
            .preview_row_changes(
                DatabaseKind::Sqlite,
                &url,
                None,
                &pool,
                "main",
                "t",
                &changes,
            )
            .await
            .unwrap();
        assert_eq!(
            preview.iter().map(|s| s.sql.as_str()).collect::<Vec<_>>(),
            vec![
                r#"UPDATE "main"."t" SET "name" = NULL, "note" = 'it''s' WHERE "id" = 1"#,
                r#"INSERT INTO "main"."t" ("id", "name") VALUES ('3', 'c')"#,
                r#"DELETE FROM "main"."t" WHERE "id" = 2"#,
            ]
        );
        assert!(tx.list_active_ids().await.is_empty());

        let id = tx
            .begin(DatabaseKind::Sqlite, &url, None, &pool)
            .await
            .unwrap();
        let outcome = tx.apply_row_changes(&id, "main", "t", &changes).await;
        assert_eq!(outcome.failed, None);
        assert_eq!(outcome.applied, 3);
        tx.commit(&id).await.unwrap();
        let rows = adapter
            .execute_query("SELECT id, name, note FROM t ORDER BY id")
            .await
            .unwrap()
            .rows;
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0]["note"], "it's");
        assert_eq!(rows[1]["name"], "c");

        let failing = vec![
            RowChange::Update {
                ctid: r#"{"id":1}"#.to_string(),
                updates: map(&[("name", Some("z"))]),
            },
            RowChange::Delete {
                ctid: r#"{"id":99}"#.to_string(),
            },
        ];
        let id = tx
            .begin(DatabaseKind::Sqlite, &url, None, &pool)
            .await
            .unwrap();
        let outcome = tx.apply_row_changes(&id, "main", "t", &failing).await;
        assert_eq!(outcome.failed, Some(1));
        assert_eq!(outcome.applied, 1);
        tx.rollback(&id).await.unwrap();
        let rows = adapter
            .execute_query("SELECT name FROM t WHERE id = 1")
            .await
            .unwrap()
            .rows;
        assert_eq!(rows[0]["name"], serde_json::Value::Null);
        let _ = std::fs::remove_file(&dir);
    }

    #[tokio::test]
    async fn sqlite_transaction_roundtrip() {
        let dir = std::env::temp_dir().join(format!("l8db-tx-{}.sqlite", std::process::id()));
        let _ = std::fs::remove_file(&dir);
        let url = format!("sqlite://{}?mode=rwc", dir.display());
        let pool = super::super::pool::create_pool_state();
        let adapter = super::super::create_adapter_from_string(
            DatabaseKind::Sqlite,
            &url,
            None,
            pool.clone(),
        )
        .unwrap();
        adapter
            .execute_query("CREATE TABLE t (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT)")
            .await
            .unwrap();
        let tx = TransactionManager {
            transactions: Mutex::new(HashMap::new()),
        };
        let id = tx
            .begin(DatabaseKind::Sqlite, &url, None, &pool)
            .await
            .unwrap();

        let mut values = HashMap::new();
        values.insert("name".to_string(), Some("a".to_string()));
        let row = tx.insert_row(&id, "main", "t", &values).await.unwrap();
        assert_eq!(row["__ctid__"], r#"{"id":1}"#);
        let ctid = row["__ctid__"].as_str().unwrap().to_string();

        let mut updates = HashMap::new();
        updates.insert("name".to_string(), Some("b".to_string()));
        assert_eq!(
            tx.update_row(&id, "main", "t", &ctid, &updates)
                .await
                .unwrap(),
            ctid
        );

        assert!(tx
            .update_row(&id, "main", "t", r#"{"id":99}"#, &updates)
            .await
            .is_err());

        let dup = tx.duplicate_row(&id, "main", "t", &ctid).await.unwrap();
        assert_eq!(dup["name"], "b");
        assert_eq!(dup["id"], 2);

        let empty = tx
            .insert_row(&id, "main", "t", &HashMap::new())
            .await
            .unwrap();
        assert_eq!(empty["id"], 3);

        let count = tx
            .count_rows_capped(&id, "main", "t", Some("id > 0"), false, 1)
            .await
            .unwrap();
        assert_eq!((count.count, count.exact), (2, false));

        tx.delete_row(&id, "main", "t", dup["__ctid__"].as_str().unwrap())
            .await
            .unwrap();
        assert!(tx
            .delete_row(&id, "main", "t", r#"{"id":99}"#)
            .await
            .is_err());
        let res = tx
            .execute(&id, "SELECT COUNT(*) AS n FROM t")
            .await
            .unwrap();
        assert_eq!(res.rows[0]["n"], 2);
        tx.rollback(&id).await.unwrap();

        let res = adapter
            .execute_query("SELECT COUNT(*) AS n FROM t")
            .await
            .unwrap();
        assert_eq!(res.rows[0]["n"], 0);

        let id = tx
            .begin(DatabaseKind::Sqlite, &url, None, &pool)
            .await
            .unwrap();
        tx.insert_row(&id, "main", "t", &values).await.unwrap();
        tx.commit(&id).await.unwrap();
        let data = adapter
            .fetch_rows("main", "t", None, 10, 0, None, false, false, false)
            .await
            .unwrap();
        assert_eq!(data.rows.len(), 1);
        assert_eq!(data.rows[0]["__ctid__"], r#"{"id":1}"#);
        assert!(!data.columns.iter().any(|c| c == "__ctid__"));
        let _ = std::fs::remove_file(&dir);
    }

    async fn generic_roundtrip(kind: DatabaseKind, var: &str, schema: &str, create: &str) {
        let Ok(url) = std::env::var(var) else {
            return;
        };
        let pool = super::super::pool::create_pool_state();
        let adapter =
            super::super::create_adapter_from_string(kind, &url, None, pool.clone()).unwrap();
        let _ = adapter.execute_query("DROP TABLE l8_tx_test").await;
        adapter.execute_query(create).await.unwrap();
        let tx = TransactionManager {
            transactions: Mutex::new(HashMap::new()),
        };
        let id = tx.begin(kind, &url, None, &pool).await.unwrap();

        let mut values = HashMap::new();
        values.insert("name".to_string(), Some("a'b".to_string()));
        let row = tx
            .insert_row(&id, schema, "l8_tx_test", &values)
            .await
            .unwrap();
        assert_eq!(row["name"], "a'b");
        let ctid = row["__ctid__"].as_str().unwrap().to_string();
        assert_eq!(ctid, format!(r#"{{"id":{}}}"#, row["id"]));

        let mut updates = HashMap::new();
        updates.insert("name".to_string(), Some("b".to_string()));
        assert_eq!(
            tx.update_row(&id, schema, "l8_tx_test", &ctid, &updates)
                .await
                .unwrap(),
            ctid
        );

        let dup = tx
            .duplicate_row(&id, schema, "l8_tx_test", &ctid)
            .await
            .unwrap();
        assert_eq!(dup["name"], "b");
        assert_ne!(dup["id"], row["id"]);

        let empty = tx
            .insert_row(&id, schema, "l8_tx_test", &HashMap::new())
            .await
            .unwrap();
        assert!(empty["__ctid__"].is_string());

        tx.delete_row(&id, schema, "l8_tx_test", dup["__ctid__"].as_str().unwrap())
            .await
            .unwrap();
        assert!(tx
            .delete_row(&id, schema, "l8_tx_test", r#"{"id":99999}"#)
            .await
            .is_err());
        let res = tx
            .execute(&id, "SELECT COUNT(*) AS n FROM l8_tx_test")
            .await
            .unwrap();
        assert_eq!(res.rows[0]["n"], 2);
        tx.rollback(&id).await.unwrap();

        let res = adapter
            .execute_query("SELECT COUNT(*) AS n FROM l8_tx_test")
            .await
            .unwrap();
        assert_eq!(res.rows[0]["n"], 0);

        let id = tx.begin(kind, &url, None, &pool).await.unwrap();
        tx.insert_row(&id, schema, "l8_tx_test", &values)
            .await
            .unwrap();
        tx.commit(&id).await.unwrap();
        let data = adapter
            .fetch_rows(schema, "l8_tx_test", None, 10, 0, None, false, false, false)
            .await
            .unwrap();
        assert_eq!(data.rows.len(), 1);
        assert!(data.rows[0]["__ctid__"]
            .as_str()
            .unwrap()
            .starts_with(r#"{"id":"#));
        assert!(!data.columns.iter().any(|c| c == "__ctid__"));
        adapter
            .execute_query("DROP TABLE l8_tx_test")
            .await
            .unwrap();
    }

    #[tokio::test]
    #[ignore]
    async fn mysql_transaction_roundtrip() {
        let Ok(url) = std::env::var("L8DB_SMOKE_MYSQL_URL") else {
            eprintln!("übersprungen: L8DB_SMOKE_MYSQL_URL fehlt");
            return;
        };
        let schema = std::env::var("L8DB_SMOKE_MYSQL_SCHEMA").unwrap_or_else(|_| {
            url::Url::parse(&url)
                .ok()
                .map(|u| u.path().trim_start_matches('/').to_string())
                .filter(|db| !db.is_empty())
                .unwrap_or_else(|| "test".into())
        });
        generic_roundtrip(
            DatabaseKind::Mysql,
            "L8DB_SMOKE_MYSQL_URL",
            &schema,
            &format!(
                "CREATE TABLE `{schema}`.l8_tx_test (id INT AUTO_INCREMENT PRIMARY KEY, name VARCHAR(50))"
            ),
        )
        .await;
    }

    #[tokio::test]
    #[ignore]
    async fn mysql_big_integer_and_binary_keys_hit_exactly_one_row() {
        let Ok(url) = std::env::var("L8DB_SMOKE_MYSQL_URL") else {
            return;
        };
        let schema = std::env::var("L8DB_SMOKE_MYSQL_SCHEMA").unwrap_or_else(|_| "test".into());
        let pool = super::super::pool::create_pool_state();
        let adapter =
            super::super::create_adapter_from_string(DatabaseKind::Mysql, &url, None, pool.clone())
                .unwrap();
        for sql in [
            "DROP TABLE IF EXISTS l8_tx_bigkey",
            "DROP TABLE IF EXISTS l8_tx_binkey",
            "CREATE TABLE l8_tx_bigkey (id BIGINT UNSIGNED PRIMARY KEY, note VARCHAR(20))",
            "INSERT INTO l8_tx_bigkey VALUES (9007199254740992, 'keep'), (9007199254740993, 'drop'), (9007199254740994, 'edit')",
            "CREATE TABLE l8_tx_binkey (id BINARY(2) PRIMARY KEY, note VARCHAR(20))",
            "INSERT INTO l8_tx_binkey VALUES (X'0102', 'a'), (X'0a0b', 'b')",
        ] {
            adapter.execute_query(sql).await.unwrap();
        }
        let rows = adapter
            .fetch_rows(
                &schema,
                "l8_tx_bigkey",
                None,
                10,
                0,
                Some("id"),
                false,
                false,
                false,
            )
            .await
            .unwrap()
            .rows;
        let key = |index: usize| rows[index]["__ctid__"].as_str().unwrap().to_string();
        assert_eq!(key(1), r#"{"id":"9007199254740993"}"#);
        let tx = create_transaction_state();
        let id = tx
            .begin(DatabaseKind::Mysql, &url, None, &pool)
            .await
            .unwrap();
        tx.delete_row(&id, &schema, "l8_tx_bigkey", &key(1))
            .await
            .unwrap();
        let updates = HashMap::from([("note".to_string(), Some("edited".to_string()))]);
        tx.update_row(&id, &schema, "l8_tx_bigkey", &key(2), &updates)
            .await
            .unwrap();
        let binary_rows = adapter
            .fetch_rows(
                &schema,
                "l8_tx_binkey",
                None,
                10,
                0,
                Some("id"),
                false,
                false,
                false,
            )
            .await
            .unwrap()
            .rows;
        let binary_key = binary_rows[0]["__ctid__"].as_str().unwrap().to_string();
        tx.update_row(&id, &schema, "l8_tx_binkey", &binary_key, &updates)
            .await
            .unwrap();
        tx.commit(&id).await.unwrap();
        let left = adapter
            .execute_query("SELECT CAST(id AS CHAR) AS id, note FROM l8_tx_bigkey ORDER BY id")
            .await
            .unwrap()
            .rows;
        assert_eq!(left.len(), 2);
        assert_eq!(left[0]["id"], "9007199254740992");
        assert_eq!(left[0]["note"], "keep");
        assert_eq!(left[1]["id"], "9007199254740994");
        assert_eq!(left[1]["note"], "edited");
        let edited = adapter
            .execute_query("SELECT HEX(id) AS id FROM l8_tx_binkey WHERE note = 'edited'")
            .await
            .unwrap()
            .rows;
        assert_eq!(edited.len(), 1);
        assert_eq!(edited[0]["id"], "0102");
        for sql in ["DROP TABLE l8_tx_bigkey", "DROP TABLE l8_tx_binkey"] {
            adapter.execute_query(sql).await.unwrap();
        }
    }

    async fn binary_cells_survive_row_edits(
        kind: DatabaseKind,
        var: &str,
        schema_sql: &str,
        binary_type: &str,
        hex: &str,
    ) {
        let Ok(url) = std::env::var(var) else {
            eprintln!("übersprungen: {var} fehlt");
            return;
        };
        let pool = super::super::pool::create_pool_state();
        let adapter =
            super::super::create_adapter_from_string(kind, &url, None, pool.clone()).unwrap();
        let schema = adapter.execute_query(schema_sql).await.unwrap().rows[0]["s"]
            .as_str()
            .unwrap()
            .to_string();
        let schema = schema.as_str();
        let _ = adapter.execute_query("DROP TABLE fixr_bin").await;
        adapter
            .execute_query(&format!(
                "CREATE TABLE fixr_bin (id INT PRIMARY KEY, data {binary_type}, note VARCHAR(20))"
            ))
            .await
            .unwrap();
        let big: Vec<u8> = (0..12000u32).map(|i| (i % 251) as u8).collect();
        let original = format!("\\x005c7841ff{}", &super::super::hex_blob(&big)[2..]);
        let insert = binary_lit(kind, &original).unwrap_or_else(|| format!("'{original}'::bytea"));
        adapter
            .execute_query(&format!("INSERT INTO fixr_bin VALUES (1, {insert}, 'a')"))
            .await
            .unwrap();
        let stored = |id: i32| {
            let sql = format!(
                "SELECT {} AS h FROM fixr_bin WHERE id = {id}",
                hex.replace("{c}", "data")
            );
            let adapter = &adapter;
            async move {
                let rows = adapter.execute_query(&sql).await.unwrap().rows;
                format!("\\x{}", rows[0]["h"].as_str().unwrap().to_ascii_lowercase())
            }
        };
        assert_eq!(stored(1).await, original);
        let rows = adapter
            .fetch_rows(
                schema,
                "fixr_bin",
                None,
                10,
                0,
                Some("id"),
                false,
                false,
                false,
            )
            .await
            .unwrap()
            .rows;
        let shown = rows[0]["data"].as_str().unwrap().to_string();
        let expected = match kind {
            DatabaseKind::Mssql | DatabaseKind::Mysql => {
                format!("0x{}", original[2..].to_ascii_uppercase())
            }
            _ => original.clone(),
        };
        assert_eq!(shown, expected, "{kind:?} zeigt den Binärwert anders an");
        let mut ctid = rows[0]["__ctid__"].as_str().unwrap().to_string();
        let tx = create_transaction_state();
        for updates in [
            HashMap::from([("note".to_string(), Some("b".to_string()))]),
            HashMap::from([("data".to_string(), Some(shown.clone()))]),
        ] {
            let id = tx.begin(kind, &url, None, &pool).await.unwrap();
            ctid = tx
                .update_row(&id, schema, "fixr_bin", &ctid, &updates)
                .await
                .unwrap();
            tx.commit(&id).await.unwrap();
            assert_eq!(stored(1).await, original, "{kind:?}");
        }
        let id = tx.begin(kind, &url, None, &pool).await.unwrap();
        let values = HashMap::from([
            ("id".to_string(), Some("2".to_string())),
            ("data".to_string(), Some(shown.clone())),
        ]);
        tx.insert_row(&id, schema, "fixr_bin", &values)
            .await
            .unwrap();
        let updates = HashMap::from([("data".to_string(), Some("\\x0102ff".to_string()))]);
        tx.update_row(&id, schema, "fixr_bin", &ctid, &updates)
            .await
            .unwrap();
        tx.commit(&id).await.unwrap();
        assert_eq!(stored(2).await, original, "{kind:?}");
        assert_eq!(stored(1).await, "\\x0102ff", "{kind:?}");
        adapter.execute_query("DROP TABLE fixr_bin").await.unwrap();
    }

    #[tokio::test]
    #[ignore]
    async fn binary_cells_survive_row_edits_on_labs() {
        binary_cells_survive_row_edits(
            DatabaseKind::Mysql,
            "L8DB_SMOKE_MYSQL_URL",
            "SELECT DATABASE() AS s",
            "LONGBLOB",
            "HEX({c})",
        )
        .await;
        binary_cells_survive_row_edits(
            DatabaseKind::Mssql,
            "L8DB_SMOKE_MSSQL_URL",
            "SELECT SCHEMA_NAME() AS s",
            "VARBINARY(MAX)",
            "CONVERT(VARCHAR(MAX), {c}, 2)",
        )
        .await;
        binary_cells_survive_row_edits(
            DatabaseKind::Postgres,
            "L8DB_E2E_PG_URL",
            "SELECT current_schema() AS s",
            "BYTEA",
            "encode({c}, 'hex')",
        )
        .await;
    }

    #[tokio::test]
    #[ignore]
    async fn mssql_transaction_roundtrip() {
        generic_roundtrip(
            DatabaseKind::Mssql,
            "L8DB_SMOKE_MSSQL_URL",
            "dbo",
            "CREATE TABLE l8_tx_test (id INT IDENTITY PRIMARY KEY, name NVARCHAR(50))",
        )
        .await;
    }

    #[tokio::test]
    #[ignore]
    async fn oracle_transaction_output_lines_are_server_messages() {
        let Ok(url) = std::env::var("L8DB_SMOKE_ORACLE_URL") else {
            return;
        };
        let pool = super::super::pool::create_pool_state();
        let tx = create_transaction_state();
        let id = tx
            .begin(DatabaseKind::Oracle, &url, None, &pool)
            .await
            .unwrap();
        tx.execute(
            &id,
            "BEGIN DBMS_OUTPUT.ENABLE(NULL); DBMS_OUTPUT.PUT_LINE('eins'); DBMS_OUTPUT.PUT_LINE('zwei'); END;",
        )
        .await
        .unwrap();
        let output = tx.server_output(&id).await.unwrap();
        let lines: Vec<_> = output
            .iter()
            .map(|m| (m.level.as_str(), m.message.as_str()))
            .collect();
        assert_eq!(lines, [("OUTPUT", "eins"), ("OUTPUT", "zwei")]);
        assert!(tx.server_output(&id).await.unwrap().is_empty());
        tx.execute(
            &id,
            "BEGIN FOR i IN 1 .. 4500 LOOP DBMS_OUTPUT.PUT_LINE('Zeile ' || i); END LOOP; END;",
        )
        .await
        .unwrap();
        let output = tx.server_output(&id).await.unwrap();
        assert_eq!(output.len(), 4500);
        assert_eq!(output[4499].message, "Zeile 4500");
        assert!(tx.server_output(&id).await.unwrap().is_empty());
        tx.rollback(&id).await.unwrap();
    }

    #[tokio::test]
    #[ignore]
    async fn oracle_transactions_follow_the_editor_schema() {
        let (Ok(url), Ok(admin_url)) = (
            std::env::var("L8DB_SMOKE_ORACLE_URL"),
            std::env::var("L8DB_SMOKE_ORACLE_ADMIN_URL"),
        ) else {
            panic!("Lab fehlt: L8DB_SMOKE_ORACLE_URL und L8DB_SMOKE_ORACLE_ADMIN_URL");
        };
        let kind = DatabaseKind::Oracle;
        let pool = super::super::pool::create_pool_state();
        let open = |url: &str| {
            super::super::create_adapter_from_string(kind, url, None, pool.clone()).unwrap()
        };
        let admin = open(&admin_url);
        let (own, other) = ("L8DB_SESSION_A", "L8DB_SESSION_B");
        for user in [own, other] {
            let _ = admin
                .execute_query(&format!("DROP USER {user} CASCADE"))
                .await;
            for sql in [
                format!("CREATE USER {user} IDENTIFIED BY l8dbtest QUOTA UNLIMITED ON USERS"),
                format!("GRANT CREATE SESSION TO {user}"),
                format!("CREATE TABLE {user}.ORDERS (ID NUMBER, V VARCHAR2(20))"),
                format!("INSERT INTO {user}.ORDERS VALUES (1, 'alt')"),
            ] {
                admin.execute_query(&sql).await.unwrap();
            }
        }
        admin
            .execute_query(&format!("GRANT SELECT, UPDATE ON {other}.ORDERS TO {own}"))
            .await
            .unwrap();
        let (_, host) = url.rsplit_once('@').unwrap();
        let url = format!("oracle://{own}:l8dbtest@{host}");
        let editor = open(&url);
        let tx = create_transaction_state();
        let value = |schema: &'static str| {
            let admin = &admin;
            async move {
                admin
                    .execute_query(&format!("SELECT V FROM {schema}.ORDERS"))
                    .await
                    .unwrap()
                    .rows[0]["V"]
                    .as_str()
                    .unwrap()
                    .to_string()
            }
        };
        let update = |editor_session: bool, text: &'static str| {
            let (tx, url, pool) = (&tx, &url, &pool);
            async move {
                let id = tx
                    .begin_session(kind, url, None, pool, editor_session)
                    .await?;
                tx.execute(&id, &format!("UPDATE ORDERS SET V = '{text}'"))
                    .await?;
                tx.commit(&id).await
            }
        };

        editor
            .execute_query(&format!(
                "/* Schema */ ALTER SESSION SET CURRENT_SCHEMA = {other}"
            ))
            .await
            .unwrap();
        editor
            .execute_query("ALTER SESSION SET NLS_NUMERIC_CHARACTERS = ',.'")
            .await
            .unwrap();
        update(false, "ohne").await.unwrap();
        assert_eq!(
            (value(own).await, value(other).await),
            ("ohne".to_string(), "alt".to_string())
        );
        update(true, "mit").await.unwrap();
        assert_eq!(
            (value(own).await, value(other).await),
            ("ohne".to_string(), "mit".to_string())
        );

        let id = tx
            .begin_session(kind, &url, None, &pool, true)
            .await
            .unwrap();
        let number = tx
            .execute(&id, "SELECT TO_CHAR(1.5) AS N FROM dual")
            .await
            .unwrap();
        assert_eq!(number.rows[0]["N"], "1.5");
        tx.execute(&id, &format!("ALTER SESSION SET CURRENT_SCHEMA = {own}"))
            .await
            .unwrap();
        tx.rollback(&id).await.unwrap();
        let seen = editor.execute_query("SELECT V FROM ORDERS").await.unwrap();
        assert_eq!(seen.rows[0]["V"], "ohne");
        update(true, "danach").await.unwrap();
        assert_eq!(
            (value(own).await, value(other).await),
            ("danach".to_string(), "mit".to_string())
        );

        let current = "SELECT SYS_CONTEXT('USERENV', 'CURRENT_SCHEMA') AS S FROM dual";
        let switch = |schema: &str| {
            format!("BEGIN EXECUTE IMMEDIATE 'ALTER SESSION SET CURRENT_SCHEMA = {schema}'; END;")
        };
        let id = tx
            .begin_session(kind, &url, None, &pool, true)
            .await
            .unwrap();
        tx.execute(&id, &switch(other)).await.unwrap();
        tx.commit(&id).await.unwrap();
        let seen = editor.execute_query(current).await.unwrap();
        assert_eq!(seen.rows[0]["S"], other);
        update(true, "block").await.unwrap();
        assert_eq!(value(other).await, "block");
        editor.execute_query(&switch(own)).await.unwrap();
        update(true, "zurück").await.unwrap();
        assert_eq!(
            (value(own).await, value(other).await),
            ("zurück".to_string(), "block".to_string())
        );

        for sql in [
            format!("ALTER SESSION SET NLS_SORT = BINARY CURRENT_SCHEMA = {other}"),
            "ALTER SESSION SET NLS_SORT = GERMAN".to_string(),
        ] {
            editor.execute_query(&sql).await.unwrap();
        }
        update(true, "mehrere").await.unwrap();
        assert_eq!(value(other).await, "mehrere");

        let sid = editor
            .execute_query("SELECT SYS_CONTEXT('USERENV', 'SID') AS S FROM dual")
            .await
            .unwrap()
            .rows[0]["S"]
            .as_str()
            .unwrap()
            .to_string();
        admin
            .execute_query(&format!("DROP USER {other} CASCADE"))
            .await
            .unwrap();
        let error = update(true, "falsch").await.unwrap_err();
        assert!(error.contains("CURRENT_SCHEMA"), "{error}");
        assert_eq!(value(own).await, "zurück");
        admin
            .execute_query(&format!(
                "BEGIN FOR s IN (SELECT sid, serial# FROM v$session WHERE sid = {sid}) LOOP EXECUTE IMMEDIATE 'ALTER SYSTEM KILL SESSION ''' || s.sid || ',' || s.serial# || ''' IMMEDIATE'; END LOOP; END;"
            ))
            .await
            .unwrap();
        editor.execute_query(current).await.unwrap_err();
        let error = editor
            .execute_query("UPDATE ORDERS SET V = 'falsch'")
            .await
            .unwrap_err();
        assert!(error.contains("CURRENT_SCHEMA"), "{error}");
        editor
            .execute_query(&format!("ALTER SESSION SET CURRENT_SCHEMA = {own}"))
            .await
            .unwrap();
        let seen = editor.execute_query(current).await.unwrap();
        assert_eq!(seen.rows[0]["S"], own);
        update(true, "repariert").await.unwrap();
        assert_eq!(value(own).await, "repariert");
        pool.remove_connection(&super::super::connection::connection_key(&url, None))
            .await;
        drop(editor);
        admin
            .execute_query(&format!("DROP USER {own} CASCADE"))
            .await
            .unwrap();
    }

    #[tokio::test]
    #[ignore]
    async fn oracle_transaction_roundtrip() {
        let Ok(url) = std::env::var("L8DB_SMOKE_ORACLE_URL") else {
            return;
        };
        let pool = super::super::pool::create_pool_state();
        let adapter = super::super::create_adapter_from_string(
            DatabaseKind::Oracle,
            &url,
            None,
            pool.clone(),
        )
        .unwrap();
        let _ = adapter.execute_query("DROP TABLE L8_TX_TEST").await;
        adapter
            .execute_query("CREATE TABLE L8_TX_TEST (ID NUMBER GENERATED BY DEFAULT AS IDENTITY, NAME VARCHAR2(50), AT_TS DATE)")
            .await
            .unwrap();
        let schema = adapter
            .execute_query("SELECT USER u FROM dual")
            .await
            .unwrap()
            .rows[0]["U"]
            .as_str()
            .unwrap()
            .to_string();

        let tx = TransactionManager {
            transactions: Mutex::new(HashMap::new()),
        };
        let id = tx
            .begin(DatabaseKind::Oracle, &url, None, &pool)
            .await
            .unwrap();

        let mut values = HashMap::new();
        values.insert("NAME".to_string(), Some("a".to_string()));
        values.insert("AT_TS".to_string(), Some("2024-01-02 03:04:05".to_string()));
        let row = tx
            .insert_row(&id, &schema, "L8_TX_TEST", &values)
            .await
            .unwrap();
        let rowid = row["__ctid__"].as_str().unwrap().to_string();
        assert_eq!(row["NAME"], "a");
        assert_eq!(row["AT_TS"], "2024-01-02 03:04:05");

        let mut updates = HashMap::new();
        updates.insert("NAME".to_string(), Some("b".to_string()));
        tx.update_row(&id, &schema, "L8_TX_TEST", &rowid, &updates)
            .await
            .unwrap();

        let dup = tx
            .duplicate_row(&id, &schema, "L8_TX_TEST", &rowid)
            .await
            .unwrap();
        assert_eq!(dup["NAME"], "b");
        assert_ne!(dup["ID"], row["ID"]);

        let res = tx
            .execute(&id, "SELECT COUNT(*) AS N FROM L8_TX_TEST")
            .await
            .unwrap();
        assert_eq!(res.rows[0]["N"], 2);

        tx.delete_row(
            &id,
            &schema,
            "L8_TX_TEST",
            dup["__ctid__"].as_str().unwrap(),
        )
        .await
        .unwrap();
        tx.rollback(&id).await.unwrap();

        let res = adapter
            .execute_query("SELECT COUNT(*) AS N FROM L8_TX_TEST")
            .await
            .unwrap();
        assert_eq!(res.rows[0]["N"], 0);

        let id = tx
            .begin(DatabaseKind::Oracle, &url, None, &pool)
            .await
            .unwrap();
        tx.insert_row(&id, &schema, "L8_TX_TEST", &values)
            .await
            .unwrap();
        tx.commit(&id).await.unwrap();
        let res = adapter
            .execute_query("SELECT COUNT(*) AS N FROM L8_TX_TEST")
            .await
            .unwrap();
        assert_eq!(res.rows[0]["N"], 1);
        assert!(tx.list_active_ids().await.is_empty());
        let data = adapter
            .fetch_rows(
                &schema,
                "L8_TX_TEST",
                None,
                10,
                0,
                None,
                false,
                false,
                false,
            )
            .await
            .unwrap();
        assert!(data.rows[0]["__ctid__"].is_string());
        assert!(!data.columns.iter().any(|c| c == "__ctid__"));

        adapter
            .execute_query("DROP TABLE L8_TX_TEST")
            .await
            .unwrap();
    }

    #[test]
    #[ignore]
    fn oracle_transaction_path_fits_the_windows_main_thread_stack() {
        let Ok(url) = std::env::var("L8DB_SMOKE_ORACLE_URL") else {
            return;
        };
        fn run<F: std::future::Future>(
            runtime: &tokio::runtime::Runtime,
            sizes: &mut Vec<(&'static str, usize)>,
            name: &'static str,
            future: F,
        ) -> F::Output {
            sizes.push((name, std::mem::size_of_val(&future)));
            runtime.block_on(future)
        }
        std::thread::Builder::new()
            .stack_size(1 << 20)
            .spawn(move || {
                let runtime = tokio::runtime::Builder::new_current_thread()
                    .enable_all()
                    .build()
                    .unwrap();
                let pool = super::super::pool::create_pool_state();
                let adapter = super::super::create_adapter_from_string(
                    DatabaseKind::Oracle,
                    &url,
                    None,
                    pool.clone(),
                )
                .unwrap();
                let _ = runtime.block_on(adapter.execute_query("DROP TABLE L8_STACK_TEST"));
                for sql in [
                    "CREATE TABLE L8_STACK_TEST (ID NUMBER PRIMARY KEY, A VARCHAR2(20), B VARCHAR2(20), C NUMBER)",
                    "INSERT INTO L8_STACK_TEST VALUES (1, 'x', NULL, NULL)",
                    "INSERT INTO L8_STACK_TEST VALUES (2, 'x', 'y', 5)",
                    "COMMIT",
                ] {
                    runtime.block_on(adapter.execute_query(sql)).unwrap();
                }
                let schema = runtime
                    .block_on(adapter.execute_query("SELECT USER AS U FROM dual"))
                    .unwrap()
                    .rows[0]["U"]
                    .as_str()
                    .unwrap()
                    .to_string();
                let tx = create_transaction_state();
                let mut sizes = Vec::new();
                let id = run(&runtime, &mut sizes, "begin", tx.begin(DatabaseKind::Oracle, &url, None, &pool)).unwrap();
                let deleted = run(
                    &runtime,
                    &mut sizes,
                    "execute delete",
                    tx.execute(&id, "DELETE FROM L8_STACK_TEST WHERE nvl(A, '-') = 'x' AND B IS NULL AND nvl(C, 0) = 0"),
                )
                .unwrap();
                assert_eq!(deleted.rows_affected, Some(1));
                run(
                    &runtime,
                    &mut sizes,
                    "execute insert",
                    tx.execute(&id, "INSERT INTO L8_STACK_TEST (ID, A, B, C) VALUES (10, 'n', NULL, 1)"),
                )
                .unwrap();
                run(
                    &runtime,
                    &mut sizes,
                    "execute update",
                    tx.execute(&id, "UPDATE L8_STACK_TEST SET C = NULL WHERE nvl(B, '-') = 'y'"),
                )
                .unwrap();
                let values = HashMap::from([
                    ("ID".to_string(), Some("20".to_string())),
                    ("A".to_string(), Some("grid".to_string())),
                    ("B".to_string(), None),
                ]);
                run(&runtime, &mut sizes, "insert_row", tx.insert_row(&id, &schema, "L8_STACK_TEST", &values)).unwrap();
                run(&runtime, &mut sizes, "oracle_changes", tx.oracle_changes(&id)).unwrap();
                run(&runtime, &mut sizes, "server_output", tx.server_output(&id)).unwrap();
                run(&runtime, &mut sizes, "rollback", tx.rollback(&id)).unwrap();
                runtime.block_on(adapter.execute_query("DROP TABLE L8_STACK_TEST")).unwrap();
                eprintln!("future bytes: {sizes:?}");
                for (name, size) in sizes {
                    assert!(size < 64 * 1024, "{name} {size}");
                }
            })
            .unwrap()
            .join()
            .unwrap();
    }
}

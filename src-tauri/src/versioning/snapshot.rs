use super::control::{hash, literal, quote};
use crate::db::{
    provider::DatabaseKind, DatabaseAdapter, DetailedColumnInfo, FunctionInfo, MatviewInfo,
    SequenceInfo, TableInfo,
};
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::future::Future;

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot {
    pub schema: String,
    pub source_schema: String,
    pub name: String,
    pub kind: String,
    pub metadata_version: Option<u32>,
    pub definition: String,
}

pub fn requalify(sql: &str, from: &str, to: &str) -> String {
    let chars: Vec<char> = sql.chars().collect();
    let mut output = String::new();
    let mut i = 0;
    while i < chars.len() {
        let start = i;
        if chars[i..].starts_with(&['-', '-']) {
            while i < chars.len() && chars[i] != '\n' {
                i += 1;
            }
        } else if chars[i..].starts_with(&['/', '*']) {
            i += 2;
            let mut depth = 1;
            while i < chars.len() && depth > 0 {
                if chars[i..].starts_with(&['/', '*']) {
                    depth += 1;
                    i += 2;
                } else if chars[i..].starts_with(&['*', '/']) {
                    depth -= 1;
                    i += 2;
                } else {
                    i += 1;
                }
            }
        } else if (chars[i..].starts_with(&['q', '\'']) || chars[i..].starts_with(&['Q', '\'']))
            && i + 3 < chars.len()
        {
            let close = match chars[i + 2] {
                '[' => ']',
                '(' => ')',
                '{' => '}',
                '<' => '>',
                c => c,
            };
            i += 3;
            while i < chars.len() && !chars[i..].starts_with(&[close, '\'']) {
                i += 1;
            }
            i = (i + 2).min(chars.len());
        } else if chars[i] == '\'' {
            i += 1;
            while i < chars.len() {
                if chars[i] == '\'' {
                    i += 1;
                    if i < chars.len() && chars[i] == '\'' {
                        i += 1;
                    } else {
                        break;
                    }
                } else if chars[i] == '\\' {
                    i = (i + 2).min(chars.len());
                } else {
                    i += 1;
                }
            }
        } else if chars[i] == '$' {
            let mut end = i + 1;
            while end < chars.len() && (chars[end].is_ascii_alphanumeric() || chars[end] == '_') {
                end += 1;
            }
            if end < chars.len() && chars[end] == '$' {
                let delimiter = &chars[i..=end];
                i = end + 1;
                while i < chars.len() && !chars[i..].starts_with(delimiter) {
                    i += 1;
                }
                i = (i + delimiter.len()).min(chars.len());
            } else {
                i += 1;
            }
        } else if chars[i] == '"' || chars[i].is_ascii_alphabetic() || chars[i] == '_' {
            let quoted = chars[i] == '"';
            i += 1;
            if quoted {
                while i < chars.len() {
                    if chars[i] == '"' {
                        i += 1;
                        if i < chars.len() && chars[i] == '"' {
                            i += 1;
                        } else {
                            break;
                        }
                    } else {
                        i += 1;
                    }
                }
            } else {
                while i < chars.len()
                    && (chars[i].is_ascii_alphanumeric() || "_$#".contains(chars[i]))
                {
                    i += 1;
                }
            }
            let token: String = chars[start..i].iter().collect();
            let name = if quoted {
                token[1..token.len() - 1].replace("\"\"", "\"")
            } else {
                token.clone()
            };
            let mut end = i;
            while end < chars.len() && chars[end].is_whitespace() {
                end += 1;
            }
            if end < chars.len()
                && chars[end] == '.'
                && (if quoted {
                    name == from
                } else {
                    name.eq_ignore_ascii_case(from)
                })
            {
                output.push_str(&quote(to));
                continue;
            }
        } else {
            i += 1;
        }
        output.extend(chars[start..i].iter());
    }
    output.replace("\r\n", "\n").trim_end().to_string()
}

fn value(row: &Value, key: &str) -> String {
    match &row[key] {
        Value::String(s) => s.clone(),
        Value::Null => String::new(),
        v => v.to_string(),
    }
}
fn columns(row: &Value) -> Vec<String> {
    row["columns"]
        .as_array()
        .map(|a| {
            a.iter()
                .filter_map(Value::as_str)
                .map(str::to_owned)
                .collect()
        })
        .unwrap_or_default()
}

pub(super) fn oracle_identity_default(row: &Value) -> Result<String, String> {
    let generation = row["generation"].as_str().unwrap_or("");
    let on_null = row["onNull"].as_str().unwrap_or("");
    let options = row["options"].as_str().unwrap_or("");
    if !["ALWAYS", "BY DEFAULT"].contains(&generation)
        || !["YES", "NO"].contains(&on_null)
        || (generation == "ALWAYS" && on_null == "YES")
        || options.trim().is_empty()
    {
        return Err("Identity-Metadaten unvollständig".into());
    }
    let mut keys = std::collections::HashSet::new();
    let mut normalized = Vec::new();
    for option in options.split(',') {
        let (key, value) = option
            .split_once(':')
            .ok_or("Identity-Option nicht eindeutig")?;
        let key = key.split_whitespace().collect::<Vec<_>>().join(" ");
        let value = value.split_whitespace().collect::<Vec<_>>().join(" ");
        if key.is_empty() || value.is_empty() || value.contains(':') || !keys.insert(key.clone()) {
            return Err("Identity-Option nicht eindeutig".into());
        }
        normalized.push(format!("{key}: {value}"));
    }
    normalized.sort();
    Ok(format!(
        "IDENTITY {generation}{} ({})",
        if on_null == "YES" { " ON NULL" } else { "" },
        normalized.join(", ")
    ))
}

pub(super) fn redundant_oracle_not_null(
    constraint: &Value,
    row: &Value,
    cols: &[DetailedColumnInfo],
) -> bool {
    if row["generated"] != "GENERATED NAME"
        || row["status"] != "ENABLED"
        || row["validated"] != "VALIDATED"
        || row["deferrable"] != "NOT DEFERRABLE"
        || row["deferred"] != "IMMEDIATE"
        || constraint["constraint_type"] != "CHECK"
    {
        return false;
    }
    let names = columns(constraint);
    if names.len() != 1 {
        return false;
    }
    cols.iter().any(|col| {
        col.name == names[0]
            && !col.is_nullable
            && value(constraint, "definition")
                .split_whitespace()
                .collect::<Vec<_>>()
                .join(" ")
                == format!("CHECK ({} IS NOT NULL)", quote(&col.name))
    })
}
fn section(lines: &mut Vec<String>, title: &str, mut entries: Vec<String>, expected: &str) {
    if entries.is_empty() {
        return;
    }
    entries.sort_by_key(|line| expected.find(line).unwrap_or(usize::MAX));
    lines.push(title.into());
    lines.extend(entries);
}

#[derive(Default)]
pub struct Listings {
    tables: HashMap<String, Vec<TableInfo>>,
    views: HashMap<String, Vec<TableInfo>>,
    materialized_views: HashMap<String, Vec<MatviewInfo>>,
    sequences: HashMap<String, Vec<SequenceInfo>>,
    functions: HashMap<String, Vec<FunctionInfo>>,
    procedures: HashMap<String, Vec<FunctionInfo>>,
}

async fn listed<'a, T, F>(
    cache: &'a mut HashMap<String, Vec<T>>,
    schema: &str,
    load: impl FnOnce() -> F,
) -> Result<&'a [T], String>
where
    F: Future<Output = Result<Vec<T>, String>>,
{
    if !cache.contains_key(schema) {
        let items = load().await?;
        cache.insert(schema.to_string(), items);
    }
    Ok(cache.get(schema).map(Vec::as_slice).unwrap_or_default())
}

#[cfg(test)]
pub async fn definition(
    adapter: &dyn DatabaseAdapter,
    kind: DatabaseKind,
    object: &Snapshot,
) -> Result<String, String> {
    definition_with(adapter, kind, object, &mut Listings::default()).await
}

pub async fn definition_with(
    adapter: &dyn DatabaseAdapter,
    kind: DatabaseKind,
    object: &Snapshot,
    cache: &mut Listings,
) -> Result<String, String> {
    let schema = &object.schema;
    let name = &object.name;
    let normalize = |s: &str| requalify(s, schema, &object.source_schema);
    let result = match object.kind.as_str() {
        "table" => {
            let mut cols = adapter.list_table_columns_detailed(schema, name).await?;
            if cols.is_empty() {
                return Err(format!(
                    "Tabelle {schema}.{name} fehlt oder ist nicht lesbar"
                ));
            }
            let mut constraints = json!(adapter.list_constraints(schema, name).await?)
                .as_array()
                .cloned()
                .unwrap_or_default();
            let mut indexes = json!(adapter.list_indexes(schema, name).await?)
                .as_array()
                .cloned()
                .unwrap_or_default();
            if kind == DatabaseKind::Oracle && matches!(object.metadata_version, Some(2 | 3)) {
                let sql = format!("SELECT c.constraint_name AS \"name\", c.generated AS \"generated\", c.status AS \"status\", c.validated AS \"validated\", c.deferrable AS \"deferrable\", c.deferred AS \"deferred\", c.delete_rule AS \"delete_rule\", p.owner AS \"referenced_schema\", p.table_name AS \"referenced_table\", (SELECT LISTAGG(cc.column_name, ',') WITHIN GROUP (ORDER BY cc.position) FROM all_cons_columns cc WHERE cc.owner = p.owner AND cc.constraint_name = p.constraint_name) AS \"referenced_columns\" FROM all_constraints c LEFT JOIN all_constraints p ON p.owner = c.r_owner AND p.constraint_name = c.r_constraint_name WHERE c.owner = {} AND c.table_name = {}",literal(schema),literal(name));
                let metadata = adapter.execute_query(&sql).await?;
                if object.metadata_version == Some(3) {
                    let mut retained = Vec::new();
                    for constraint in constraints {
                        let row = metadata
                            .rows
                            .iter()
                            .find(|r| r["name"] == constraint["name"])
                            .ok_or("Constraint-Metadaten unvollständig")?;
                        if !redundant_oracle_not_null(&constraint, row, &cols) {
                            retained.push(constraint);
                        }
                    }
                    constraints = retained;
                    let sql = format!("SELECT i.column_name AS \"column\", i.generation_type AS \"generation\", i.sequence_name AS \"sequence\", i.identity_options AS \"options\", c.default_on_null AS \"onNull\" FROM all_tab_identity_cols i JOIN all_tab_cols c ON c.owner = i.owner AND c.table_name = i.table_name AND c.column_name = i.column_name WHERE i.owner = {} AND i.table_name = {}",literal(schema),literal(name));
                    let identities = adapter.execute_query(&sql).await?;
                    let mut seen = std::collections::HashSet::new();
                    for row in identities.rows {
                        let column = row["column"].as_str().ok_or("Identity-Spalte fehlt")?;
                        if !seen.insert(column.to_owned()) {
                            return Err("Identity-Spalte nicht eindeutig".into());
                        }
                        let col = cols
                            .iter_mut()
                            .find(|col| col.name == column)
                            .ok_or("Identity-Spalte fehlt")?;
                        col.column_default = Some(oracle_identity_default(&row)?);
                    }
                }
                for constraint in &mut constraints {
                    let row = metadata
                        .rows
                        .iter()
                        .find(|r| r["name"] == constraint["name"])
                        .ok_or("Constraint-Metadaten unvollständig")?;
                    let mut definition = value(constraint, "definition");
                    if constraint["constraint_type"] == "FOREIGN KEY" {
                        let (Some(schema), Some(table), Some(referenced)) = (
                            row["referenced_schema"].as_str().filter(|v| !v.is_empty()),
                            row["referenced_table"].as_str().filter(|v| !v.is_empty()),
                            row["referenced_columns"].as_str().filter(|v| !v.is_empty()),
                        ) else {
                            return Err("Fremdschlüssel-Ziel nicht lesbar".into());
                        };
                        definition = format!(
                            "FOREIGN KEY ({}) REFERENCES {}.{} ({}) ON DELETE {}",
                            columns(constraint)
                                .iter()
                                .map(|v| quote(v))
                                .collect::<Vec<_>>()
                                .join(", "),
                            quote(schema),
                            quote(table),
                            referenced
                                .split(',')
                                .map(quote)
                                .collect::<Vec<_>>()
                                .join(", "),
                            row["delete_rule"].as_str().unwrap_or("")
                        );
                    }
                    definition.push_str(&format!(
                        " [{}; {}; {}; {}]",
                        row["status"].as_str().unwrap_or(""),
                        row["validated"].as_str().unwrap_or(""),
                        row["deferrable"].as_str().unwrap_or(""),
                        row["deferred"].as_str().unwrap_or("")
                    ));
                    if row["generated"] == "GENERATED NAME" {
                        let name = format!(
                            "L8DB_GENERATED_{}",
                            hash(
                                &json!([
                                    constraint["constraint_type"],
                                    constraint["columns"],
                                    normalize(&definition)
                                ])
                                .to_string()
                            )[..16]
                                .to_uppercase()
                        );
                        let old = value(constraint, "name");
                        for index in &mut indexes {
                            if index["name"] == old {
                                index["definition"] = json!(value(index, "definition").replacen(
                                    &format!("INDEX {} ON", quote(&old)),
                                    &format!("INDEX {} ON", quote(&name)),
                                    1
                                ));
                                index["name"] = json!(name);
                            }
                        }
                        constraint["name"] = json!(name);
                    }
                    constraint["definition"] = json!(definition);
                }
            }
            cols.sort_by_key(|c| c.ordinal_position);
            let mut lines = vec![
                normalize(&format!("TABLE {schema}.{name}")),
                "COLUMNS".into(),
            ];
            for col in cols {
                let width = col
                    .character_maximum_length
                    .filter(|n| *n != 0 && !col.data_type.contains('('))
                    .map(|n| format!("({n})"))
                    .unwrap_or_default();
                let default = col
                    .column_default
                    .filter(|s| !s.is_empty())
                    .map(|s| format!(" DEFAULT {s}"))
                    .unwrap_or_default();
                lines.push(normalize(&format!(
                    "  {} {}{} {}{}{}",
                    col.name,
                    col.data_type,
                    width,
                    if col.is_nullable { "NULL" } else { "NOT NULL" },
                    default,
                    if col.is_primary_key {
                        " PRIMARY KEY"
                    } else {
                        ""
                    }
                )));
            }
            section(
                &mut lines,
                "CONSTRAINTS",
                constraints
                    .iter()
                    .map(|c| {
                        normalize(
                            format!(
                                "{} {} ({}) {}",
                                value(c, "name"),
                                value(c, "constraint_type"),
                                columns(c).join(", "),
                                value(c, "definition")
                            )
                            .trim(),
                        )
                    })
                    .collect(),
                &object.definition,
            );
            section(
                &mut lines,
                "INDEXES",
                indexes
                    .iter()
                    .map(|v| {
                        let d = value(v, "definition");
                        normalize(&format!(
                            "  {}",
                            if d.is_empty() {
                                format!("{} {}", value(v, "name"), columns(v).join(", "))
                            } else {
                                d
                            }
                        ))
                    })
                    .collect(),
                &object.definition,
            );
            let triggers = adapter.list_triggers(schema, name).await?;
            section(
                &mut lines,
                "TRIGGERS",
                triggers
                    .iter()
                    .map(|t| {
                        normalize(&format!(
                            "  {}",
                            if t.definition.is_empty() {
                                format!("{} {} {}", t.timing, t.event, t.trigger_name)
                            } else {
                                t.definition.clone()
                            }
                        ))
                    })
                    .collect(),
                &object.definition,
            );
            lines.join("\n")
        }
        "package" => {
            let spec = adapter
                .get_function_definition(&format!("{schema}\u{1f}{name}\u{1f}PACKAGE"))
                .await?;
            let exists = adapter.execute_query(&format!("SELECT object_type FROM all_objects WHERE owner={} AND object_name={} AND object_type='PACKAGE BODY'",literal(schema),literal(name))).await?;
            let body = if exists.rows.is_empty() {
                String::new()
            } else {
                adapter
                    .get_function_definition(&format!("{schema}\u{1f}{name}\u{1f}PACKAGE BODY"))
                    .await?
            };
            format!(
                "PACKAGE SPEC {schema}.{name}\n\n{spec}\n\nPACKAGE BODY {schema}.{name}\n\n{body}"
            )
        }
        "sequence" => {
            let sequences = listed(&mut cache.sequences, schema, || {
                adapter.list_sequences(Some(schema))
            })
            .await?;
            let seq = sequences
                .iter()
                .find(|s| s.name == *name)
                .ok_or("Sequenz fehlt")?;
            format!("SEQUENCE {}.{}\n  data_type {}\n  start {}\n  min {}\n  max {}\n  increment {}\n  cycle {}",schema,name,seq.data_type,seq.start_value,seq.min_value,seq.max_value,seq.increment_by,if seq.cycle {"YES"}else{"NO"})
        }
        "view" | "materialized_view" => adapter.get_view_definition(schema, name).await?,
        "routine" | "procedure" => super::metadata::read(adapter, &object.kind, schema, name)
            .await?
            .as_str()
            .ok_or("Routinedefinition fehlt")?
            .to_string(),
        _ => return Err("Nicht unterstützter Objekttyp".into()),
    };
    Ok(normalize(&result))
}

#[cfg(test)]
pub async fn verify(
    adapter: &dyn DatabaseAdapter,
    kind: DatabaseKind,
    objects: &[Snapshot],
) -> Result<(), String> {
    verify_with(adapter, kind, objects, &mut Listings::default()).await
}

pub async fn verify_with(
    adapter: &dyn DatabaseAdapter,
    kind: DatabaseKind,
    objects: &[Snapshot],
    cache: &mut Listings,
) -> Result<(), String> {
    for object in objects {
        let actual = definition_with(adapter, kind, object, cache).await?;
        if actual != object.definition {
            return Err(format!(
                "Zielstruktur weicht vom Release ab: {}.{}",
                object.schema, object.name
            ));
        }
    }
    Ok(())
}

#[cfg(test)]
pub async fn exists(adapter: &dyn DatabaseAdapter, old: &Snapshot) -> Result<bool, String> {
    exists_with(adapter, old, &mut Listings::default()).await
}

pub async fn exists_with(
    adapter: &dyn DatabaseAdapter,
    old: &Snapshot,
    cache: &mut Listings,
) -> Result<bool, String> {
    let schema = old.schema.as_str();
    Ok(match old.kind.as_str() {
        "table" => listed(&mut cache.tables, schema, || {
            adapter.list_tables(Some(schema))
        })
        .await?
        .iter()
        .any(|v| v.name == old.name),
        "view" => listed(&mut cache.views, schema, || {
            adapter.list_views(Some(schema))
        })
        .await?
        .iter()
        .any(|v| v.name == old.name),
        "materialized_view" => listed(&mut cache.materialized_views, schema, || {
            adapter.list_materialized_views(Some(schema))
        })
        .await?
        .iter()
        .any(|v| v.name == old.name),
        "sequence" => listed(&mut cache.sequences, schema, || {
            adapter.list_sequences(Some(schema))
        })
        .await?
        .iter()
        .any(|v| v.name == old.name),
        "routine" | "procedure" | "package" => {
            let routines = if old.kind == "procedure" {
                listed(&mut cache.procedures, schema, || {
                    adapter.list_procedures(Some(schema))
                })
                .await?
            } else {
                listed(&mut cache.functions, schema, || {
                    adapter.list_functions(Some(schema))
                })
                .await?
            };
            routines.iter().any(|r| {
                if old.kind == "package" {
                    r.name == old.name && r.return_type == "PACKAGE"
                } else {
                    format!("{}({})", r.name, r.identity_args) == old.name
                }
            })
        }
        _ => return Err("Objekt hat unbekannten Typ".into()),
    })
}

pub async fn verify_absent(
    adapter: &dyn DatabaseAdapter,
    object: &Snapshot,
    cache: &mut Listings,
) -> Result<(), String> {
    if exists_with(adapter, object, cache).await? {
        return Err(format!(
            "Objekt existiert bereits, die Änderung erwartet es noch nicht: {}.{}",
            object.schema, object.name
        ));
    }
    Ok(())
}

pub async fn verify_removed(
    adapter: &dyn DatabaseAdapter,
    previous: &[Snapshot],
    next: &[Snapshot],
    cache: &mut Listings,
) -> Result<(), String> {
    for old in previous.iter().filter(|old| {
        !next
            .iter()
            .any(|new| new.schema == old.schema && new.kind == old.kind && new.name == old.name)
    }) {
        if exists_with(adapter, old, cache).await? {
            return Err(format!(
                "Entferntes Objekt existiert weiterhin: {}.{}",
                old.schema, old.name
            ));
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::{ColumnInfo, QueryResult, TableData};
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::time::{Duration, Instant};

    const OBJECTS: usize = 200;

    #[derive(Default)]
    struct Counting {
        tables: AtomicUsize,
        sequences: AtomicUsize,
    }

    impl Counting {
        fn calls(&self) -> (usize, usize) {
            (
                self.tables.load(Ordering::SeqCst),
                self.sequences.load(Ordering::SeqCst),
            )
        }
    }

    #[async_trait::async_trait]
    impl DatabaseAdapter for Counting {
        async fn test_connection(&self) -> Result<(), String> {
            Ok(())
        }
        async fn list_databases(&self) -> Result<Vec<String>, String> {
            Ok(Vec::new())
        }
        async fn list_schemas(&self) -> Result<Vec<String>, String> {
            Ok(vec!["SCOTT".into()])
        }
        async fn list_tables(&self, schema: Option<&str>) -> Result<Vec<TableInfo>, String> {
            self.tables.fetch_add(1, Ordering::SeqCst);
            tokio::time::sleep(Duration::from_millis(1)).await;
            Ok((0..OBJECTS)
                .map(|index| TableInfo {
                    schema: schema.unwrap_or_default().into(),
                    name: format!("ORDERS_{index}"),
                })
                .collect())
        }
        async fn list_columns(
            &self,
            _schema: Option<&str>,
            _table: Option<&str>,
            _table_type: Option<&str>,
        ) -> Result<Vec<ColumnInfo>, String> {
            Ok(Vec::new())
        }
        async fn fetch_rows(
            &self,
            _schema: &str,
            _table: &str,
            _filter: Option<&str>,
            _limit: i64,
            _offset: i64,
            _order_by: Option<&str>,
            _order_desc: bool,
            _is_view: bool,
            _allow_raw_filter: bool,
        ) -> Result<TableData, String> {
            Err("nicht benötigt".into())
        }
        async fn count_rows(
            &self,
            _schema: &str,
            _table: &str,
            _filter: Option<&str>,
            _allow_raw_filter: bool,
        ) -> Result<i64, String> {
            Ok(0)
        }
        async fn execute_query(&self, _sql: &str) -> Result<QueryResult, String> {
            Err("nicht benötigt".into())
        }
        async fn list_sequences(&self, schema: Option<&str>) -> Result<Vec<SequenceInfo>, String> {
            self.sequences.fetch_add(1, Ordering::SeqCst);
            tokio::time::sleep(Duration::from_millis(1)).await;
            Ok((0..OBJECTS)
                .map(|index| SequenceInfo {
                    schema: schema.unwrap_or_default().into(),
                    name: format!("ORDERS_SEQ_{index}"),
                    data_type: "bigint".into(),
                    start_value: index.to_string(),
                    min_value: "1".into(),
                    max_value: "9223372036854775807".into(),
                    increment_by: (index % 7 + 1).to_string(),
                    cycle: index % 2 == 0,
                    last_value: None,
                })
                .collect())
        }
    }

    fn snapshot(kind: &str, name: String) -> Snapshot {
        Snapshot {
            schema: "SCOTT".into(),
            source_schema: "SCOTT".into(),
            name,
            kind: kind.into(),
            metadata_version: None,
            definition: String::new(),
        }
    }

    #[tokio::test]
    async fn shared_listings_read_each_catalog_once_and_keep_definitions_identical() {
        let sequences: Vec<Snapshot> = (0..OBJECTS)
            .map(|index| snapshot("sequence", format!("ORDERS_SEQ_{index}")))
            .collect();
        let tables: Vec<Snapshot> = (0..OBJECTS)
            .map(|index| snapshot("table", format!("ORDERS_{index}")))
            .collect();
        let kind = DatabaseKind::Postgres;

        let uncached = Counting::default();
        let started = Instant::now();
        let mut expected = Vec::new();
        for object in &sequences {
            expected.push(definition(&uncached, kind, object).await.unwrap());
        }
        for object in &tables {
            assert!(exists(&uncached, object).await.unwrap());
        }
        let before = started.elapsed();
        assert_eq!(uncached.calls(), (OBJECTS, OBJECTS));

        let cached = Counting::default();
        let started = Instant::now();
        let mut listings = Listings::default();
        let mut actual = Vec::new();
        for object in &sequences {
            actual.push(
                definition_with(&cached, kind, object, &mut listings)
                    .await
                    .unwrap(),
            );
            assert!(exists_with(&cached, object, &mut listings).await.unwrap());
        }
        for object in &tables {
            assert!(exists_with(&cached, object, &mut listings).await.unwrap());
        }
        let after = started.elapsed();
        assert_eq!(cached.calls(), (1, 1));
        assert_eq!(actual, expected);
        assert!(actual[3].contains("increment 4"), "{}", actual[3]);

        let settled: Vec<Snapshot> = sequences
            .iter()
            .zip(&expected)
            .map(|(object, definition)| Snapshot {
                definition: definition.clone(),
                ..object.clone()
            })
            .collect();
        let gone: Vec<Snapshot> = (0..OBJECTS)
            .map(|index| snapshot("table", format!("ORDERS_OLD_{index}")))
            .collect();
        let verifier = Counting::default();
        let mut listings = Listings::default();
        verify_with(&verifier, kind, &settled, &mut listings)
            .await
            .unwrap();
        verify_removed(&verifier, &gone, &settled, &mut listings)
            .await
            .unwrap();
        assert_eq!(verifier.calls(), (1, 1));
        let error = verify_removed(&verifier, &tables[..1], &[], &mut listings)
            .await
            .unwrap_err();
        assert!(error.contains("ORDERS_0"), "{error}");

        eprintln!(
            "versioning listings: {OBJECTS} sequence definitions + {OBJECTS} table exists (1 ms per catalog call), catalog calls {} -> 2, total {before:?} -> {after:?}",
            OBJECTS * 2
        );
        assert!(after * 10 < before, "{after:?} vs {before:?}");
    }
}

use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use std::future::Future;

use futures_util::future::try_join_all;
use oracle::Connection;

use super::{
    binds, create_script, lit, map_err, quote, view_create_script, OracleAdapter, META_FETCH_ROWS,
};
use crate::db::schema_catalog::{attach_dependencies, CatalogObject, DependencyEdge};

fn plain_table(table: Option<&str>) -> &'static str {
    if table.is_some() {
        "table_name NOT LIKE 'MLOG$\\_%' ESCAPE '\\' AND table_name NOT IN (SELECT table_name FROM all_nested_tables WHERE owner = :owner)"
    } else {
        "table_name NOT LIKE 'MLOG$\\_%' ESCAPE '\\'"
    }
}

const SYSTEM_TYPE_OWNERS: [&str; 6] = ["SYS", "PUBLIC", "MDSYS", "XDB", "CTXSYS", "ORDSYS"];

const DEPENDENT_TYPES: [&str; 10] = [
    "view",
    "materialized_view",
    "type",
    "type_body",
    "function",
    "procedure",
    "package",
    "package_body",
    "trigger",
    "synonym",
];

fn dependency_type(oracle_type: &str) -> String {
    oracle_type.to_ascii_lowercase().replace(' ', "_")
}

type Objects = Result<Vec<CatalogObject>, String>;

const SOURCE_FETCH_ROWS: u32 = 5000;

type Line = Vec<String>;

fn col(row: &[String], index: usize) -> &str {
    row.get(index).map(String::as_str).unwrap_or("")
}

fn s(row: &[String], index: usize) -> String {
    col(row, index).to_string()
}

fn i(row: &[String], index: usize) -> i64 {
    col(row, index).trim().parse().unwrap_or(0)
}

fn fetch_lines(
    conn: &Connection,
    sql: &str,
    binds: &[(String, String)],
    array: u32,
) -> Result<Vec<Line>, String> {
    crate::db::sql_log::logged(
        "query",
        sql,
        |rows: &Vec<Line>| Some(rows.len() as u64),
        || {
            let mut stmt = conn
                .statement(sql)
                .fetch_array_size(array)
                .prefetch_rows(array + 1)
                .build()
                .map_err(map_err)?;
            let params: Vec<(&str, &dyn oracle::sql_type::ToSql)> = binds
                .iter()
                .map(|(name, value)| (name.as_str(), value as &dyn oracle::sql_type::ToSql))
                .collect();
            let mut out = Vec::new();
            let mut rows = stmt.query_named(&params).map_err(map_err)?;
            let width = rows.column_info().len();
            for row in rows.by_ref() {
                let row = row.map_err(map_err)?;
                let mut line = Vec::with_capacity(width);
                for index in 0..width {
                    line.push(
                        row.get::<usize, Option<String>>(index)
                            .ok()
                            .flatten()
                            .unwrap_or_default(),
                    );
                }
                out.push(line);
            }
            Ok(out)
        },
    )
}

fn fetch_folded_sources(
    conn: &Connection,
    sql: &str,
    array: u32,
) -> Result<Vec<(String, String, String)>, String> {
    crate::db::sql_log::logged(
        "query",
        sql,
        |items: &Vec<(String, String, String)>| Some(items.len() as u64),
        || {
            let mut stmt = conn
                .statement(sql)
                .fetch_array_size(array)
                .prefetch_rows(array + 1)
                .build()
                .map_err(map_err)?;
            let mut out: Vec<(String, String, String)> = Vec::new();
            for row in stmt.query(&[]).map_err(map_err)? {
                let row = row.map_err(map_err)?;
                let name = row
                    .get::<usize, Option<String>>(0)
                    .ok()
                    .flatten()
                    .unwrap_or_default();
                let source_type = row
                    .get::<usize, Option<String>>(1)
                    .ok()
                    .flatten()
                    .unwrap_or_default();
                let text = row
                    .get::<usize, Option<String>>(2)
                    .ok()
                    .flatten()
                    .unwrap_or_default();
                match out.last_mut() {
                    Some((n, t, buf)) if *n == name && *t == source_type => buf.push_str(&text),
                    _ => out.push((name, source_type, text)),
                }
            }
            Ok(out)
        },
    )
}

async fn when(enabled: bool, load: impl Future<Output = Objects>) -> Objects {
    if enabled {
        load.await
    } else {
        Ok(Vec::new())
    }
}

fn column_type(
    data_type: &str,
    type_owner: &str,
    length: &str,
    precision: &str,
    scale: &str,
    char_length: &str,
    char_used: &str,
) -> String {
    match data_type {
        "VARCHAR2" | "CHAR" => format!(
            "{data_type}({char_length} {})",
            if char_used == "C" { "CHAR" } else { "BYTE" }
        ),
        "NVARCHAR2" | "NCHAR" => format!("{data_type}({char_length})"),
        "RAW" | "UROWID" => format!("{data_type}({length})"),
        "FLOAT" if !precision.is_empty() => format!("FLOAT({precision})"),
        "NUMBER" => match (precision, scale) {
            ("", "") => "NUMBER".to_string(),
            ("", scale) => format!("NUMBER(*,{scale})"),
            (precision, "" | "0") => format!("NUMBER({precision})"),
            (precision, scale) => format!("NUMBER({precision},{scale})"),
        },
        _ if !type_owner.is_empty() && !SYSTEM_TYPE_OWNERS.contains(&type_owner) => {
            format!("{}.{}", quote(type_owner), quote(data_type))
        }
        _ => data_type.to_string(),
    }
}

fn identity_options(options: &str) -> String {
    let value = |key: &str| {
        options
            .split(',')
            .find_map(|part| part.trim().strip_prefix(key)?.strip_prefix(':'))
            .map(str::trim)
            .unwrap_or_default()
    };
    let flag = |key: &str| value(key) == "Y";
    let increment = value("INCREMENT BY");
    let descending = increment.starts_with('-');
    let (min, max) = if descending {
        ("-999999999999999999999999999", "-1")
    } else {
        ("1", "9999999999999999999999999999")
    };
    let mut parts = Vec::new();
    let start = value("START WITH");
    if !start.is_empty() && start != if descending { max } else { min } {
        parts.push(format!("START WITH {start}"));
    }
    if !increment.is_empty() && increment != "1" {
        parts.push(format!("INCREMENT BY {increment}"));
    }
    let min_value = value("MIN_VALUE");
    if !min_value.is_empty() && min_value != min {
        parts.push(format!("MINVALUE {min_value}"));
    }
    let max_value = value("MAX_VALUE");
    if !max_value.is_empty() && max_value != max {
        parts.push(format!("MAXVALUE {max_value}"));
    }
    if flag("CYCLE_FLAG") {
        parts.push("CYCLE".to_string());
    }
    match value("CACHE_SIZE") {
        "" | "20" => {}
        "0" => parts.push("NOCACHE".to_string()),
        cache => parts.push(format!("CACHE {cache}")),
    }
    if flag("ORDER_FLAG") {
        parts.push("ORDER".to_string());
    }
    if flag("SCALE_FLAG") {
        parts.push(
            if flag("EXTEND_FLAG") {
                "SCALE EXTEND"
            } else {
                "SCALE NOEXTEND"
            }
            .to_string(),
        );
    }
    if flag("KEEP_VALUE") {
        parts.push("KEEP".to_string());
    }
    if parts.is_empty() {
        String::new()
    } else {
        format!(" ({})", parts.join(" "))
    }
}

fn is_not_null_check(condition: &str) -> bool {
    condition
        .trim()
        .strip_prefix('"')
        .and_then(|rest| rest.strip_suffix("\" IS NOT NULL"))
        .is_some_and(|name| !name.is_empty() && !name.contains('"'))
}

fn partition_clause(ddl: &str) -> Option<&str> {
    ddl.match_indices("PARTITION BY")
        .find(|(index, _)| ddl[..*index].ends_with(char::is_whitespace))
        .map(|(index, _)| ddl[index..].trim_end())
}

fn only_table(column: &str, table: Option<&str>) -> String {
    table
        .map(|_| format!(" AND {column} = :tbl"))
        .unwrap_or_default()
}

fn scope(schema: &str, table: Option<&str>) -> Vec<(String, String)> {
    let mut values = vec![("owner", schema)];
    values.extend(table.map(|table| ("tbl", table)));
    binds(&values)
}

fn apply_nested_tables(objects: Vec<CatalogObject>, nested: &[Line]) -> Vec<CatalogObject> {
    let storage: HashSet<String> = nested.iter().map(|r| s(r, 2)).collect();
    let mut out: Vec<CatalogObject> = objects
        .into_iter()
        .filter(|object| {
            let on_storage = object
                .parent
                .as_ref()
                .is_some_and(|table| storage.contains(table));
            !(on_storage
                && (object.object_type == "index"
                    || object.ddl.starts_with("COMMENT ON TABLE ")
                    || object.ddl.starts_with("COMMENT ON COLUMN ")))
        })
        .collect();
    let positions: HashMap<String, usize> = out
        .iter()
        .enumerate()
        .filter(|(_, object)| object.object_type == "table")
        .map(|(index, object)| (object.name.clone(), index))
        .collect();
    for row in nested {
        if let Some(&index) = positions.get(&s(row, 0)) {
            out[index].ddl.push_str(&format!(
                "\nNESTED TABLE {} STORE AS {}",
                quote(&s(row, 1)),
                quote(&s(row, 2))
            ));
        }
    }
    out
}

pub(super) fn table_ddl(schema: &str, meta: &[String], lines: &[String]) -> String {
    let temporary = col(meta, 1) == "Y";
    let mut ddl = format!(
        "CREATE {}TABLE {}.{}\n(\n  {}\n)",
        if temporary { "GLOBAL TEMPORARY " } else { "" },
        quote(schema),
        quote(col(meta, 0)),
        lines.join(",\n  ")
    );
    if col(meta, 4) == "IOT" {
        ddl.push_str(" ORGANIZATION INDEX");
    }
    if temporary {
        ddl.push_str(if col(meta, 2) == "SYS$TRANSACTION" {
            " ON COMMIT DELETE ROWS"
        } else {
            " ON COMMIT PRESERVE ROWS"
        });
    }
    ddl
}

fn columns_list(columns: &[String]) -> String {
    columns
        .iter()
        .map(|column| quote(column))
        .collect::<Vec<_>>()
        .join(", ")
}

fn table_objects(
    schema: &str,
    meta: &[Line],
    columns: &[CatalogObject],
    primary_keys: &HashMap<String, String>,
) -> Vec<CatalogObject> {
    let mut by_table: HashMap<&str, Vec<String>> = HashMap::new();
    for column in columns {
        if let Some(table) = column.parent.as_deref() {
            by_table.entry(table).or_default().push(column.ddl.clone());
        }
    }
    meta.iter()
        .map(|r| {
            let table = s(r, 0);
            let temporary = s(r, 1) == "Y";
            let mut columns = by_table.remove(table.as_str()).unwrap_or_default();
            let iot_key = primary_keys.get(&table).filter(|_| s(r, 4) == "IOT");
            columns.extend(iot_key.cloned());
            let ddl = table_ddl(schema, r, &columns);
            let mut object = CatalogObject::new("table", table, None, ddl);
            if temporary {
                object = object.attr("temporary", s(r, 2));
            }
            if s(r, 3) == "YES" {
                object = object.attr("partitioned", "YES");
            }
            if s(r, 4) == "IOT" {
                object = object.attr("organization", "INDEX");
            }
            if !temporary && !s(r, 6).is_empty() {
                object = object.attr("tablespace", s(r, 6));
            }
            object
        })
        .collect()
}

impl OracleAdapter {
    async fn lines(&self, sql: String, binds: Vec<(String, String)>) -> Result<Vec<Line>, String> {
        self.run_meta(move |c| fetch_lines(c, &sql, &binds, META_FETCH_ROWS))
            .await
    }

    async fn plain_lines(&self, sql: String) -> Result<Vec<Line>, String> {
        self.lines(sql, Vec::new()).await
    }

    pub(super) async fn schema_catalog_impl(&self, schema: &str, types: &[String]) -> Objects {
        let want = |kind: &str| types.iter().any(|item| item == kind);
        let code: Vec<(&str, &str)> = [
            ("FUNCTION", "function"),
            ("PROCEDURE", "procedure"),
            ("PACKAGE", "package"),
            ("PACKAGE BODY", "package_body"),
            ("TYPE", "type"),
            ("TYPE BODY", "type_body"),
            ("TRIGGER", "trigger"),
        ]
        .into_iter()
        .filter(|(_, kind)| want(kind))
        .collect();
        let dependent = DEPENDENT_TYPES.iter().any(|kind| want(kind));
        let (
            relations,
            views,
            mviews,
            sequences,
            source,
            synonyms,
            comments,
            grants,
            edges,
            nested,
        ) = tokio::try_join!(
            self.catalog_relations(schema, want("table"), want("constraint"), want("index")),
            when(want("view"), self.catalog_views(schema)),
            when(want("materialized_view"), self.catalog_mviews(schema)),
            when(want("sequence"), self.catalog_sequences(schema, None)),
            when(!code.is_empty(), self.catalog_source(schema, &code)),
            when(want("synonym"), self.catalog_synonyms(schema)),
            when(want("comment"), self.catalog_comments(schema, None)),
            when(want("grant"), self.catalog_grants(schema)),
            self.catalog_dependencies(schema, dependent),
            async {
                if !(want("table") || want("index") || want("comment")) {
                    return Ok(Vec::new());
                }
                self.lines(
                    "SELECT parent_table_name, parent_table_column, table_name FROM all_nested_tables \
                     WHERE owner = :owner ORDER BY parent_table_name, table_name"
                        .to_string(),
                    scope(schema, None),
                )
                .await
            },
        )?;
        let mut out = apply_nested_tables(
            [
                relations, views, mviews, sequences, source, synonyms, comments, grants,
            ]
            .into_iter()
            .flatten()
            .collect(),
            &nested,
        );
        if dependent {
            attach_dependencies(&mut out, &DEPENDENT_TYPES, edges);
        }
        Ok(out)
    }

    async fn catalog_dependencies(
        &self,
        schema: &str,
        enabled: bool,
    ) -> Result<Vec<DependencyEdge>, String> {
        if !enabled {
            return Ok(Vec::new());
        }
        let rows = self
            .lines(
                "SELECT type, name, referenced_type, referenced_name FROM all_dependencies \
                 WHERE owner = :owner AND referenced_owner = :owner"
                    .to_string(),
                scope(schema, None),
            )
            .await?;
        Ok(rows
            .iter()
            .map(|r| {
                (
                    dependency_type(&s(r, 0)),
                    s(r, 1),
                    dependency_type(&s(r, 2)),
                    s(r, 3),
                )
            })
            .collect())
    }

    pub(super) async fn schema_partition_ddl_impl(
        &self,
        schema: &str,
        tables: &[String],
    ) -> Result<BTreeMap<String, String>, String> {
        let size = tables.len().div_ceil(3).clamp(1, 500);
        let parts = try_join_all(tables.chunks(size).map(|chunk| {
            let sql = format!(
                "SELECT table_name, DBMS_METADATA.GET_DDL('TABLE', table_name, owner) FROM all_tables \
                 WHERE owner = {} AND partitioned = 'YES' AND table_name IN ({})",
                lit(schema),
                chunk.iter().map(|table| lit(table)).collect::<Vec<_>>().join(", ")
            );
            self.run_meta(move |c| {
                let set = |name: &str, value: &str| {
                    format!("DBMS_METADATA.SET_TRANSFORM_PARAM(DBMS_METADATA.SESSION_TRANSFORM, '{name}', {value});")
                };
                let setup = format!(
                    "BEGIN {} {} {} {} END;",
                    set("SEGMENT_ATTRIBUTES", "FALSE"),
                    set("CONSTRAINTS", "FALSE"),
                    set("REF_CONSTRAINTS", "FALSE"),
                    set("SQLTERMINATOR", "FALSE"),
                );
                let rows = c
                    .execute(&setup, &[])
                    .map_err(|e| e.to_string())
                    .and_then(|_| fetch_lines(c, &sql, &[], META_FETCH_ROWS));
                let reset = format!("BEGIN {} END;", set("DEFAULT", "TRUE"));
                c.execute(&reset, &[]).map_err(|e| e.to_string())?;
                Ok(rows?
                    .iter()
                    .map(|r| (s(r, 0), s(r, 1)))
                    .collect::<Vec<_>>())
            })
        }))
        .await?;
        Ok(parts
            .into_iter()
            .flatten()
            .filter_map(|(table, ddl)| Some((table, partition_clause(&ddl)?.to_string())))
            .collect())
    }

    async fn catalog_relations(
        &self,
        schema: &str,
        tables_wanted: bool,
        constraints_wanted: bool,
        indexes_wanted: bool,
    ) -> Objects {
        if !(tables_wanted || constraints_wanted || indexes_wanted) {
            return Ok(Vec::new());
        }
        let (meta, (mut constraints, backing), mut columns, mut indexes) = tokio::try_join!(
            self.catalog_table_meta(schema, None),
            self.catalog_constraints(schema, None),
            when(tables_wanted, self.catalog_columns(schema, None)),
            when(indexes_wanted, self.catalog_indexes(schema, None)),
        )?;
        let tables: HashSet<String> = meta.iter().map(|r| s(r, 0)).collect();
        let in_tables = |object: &CatalogObject| {
            object
                .parent
                .as_ref()
                .is_some_and(|table| tables.contains(table))
        };
        constraints.retain(in_tables);
        columns.retain(in_tables);
        indexes.retain(|index| !backing.contains(&index.name));
        let mut out = Vec::new();
        if tables_wanted {
            let primary_keys: HashMap<String, String> = constraints
                .iter()
                .filter(|c| c.attributes.get("kind").is_some_and(|kind| kind == "P"))
                .filter_map(|c| {
                    let table = c.parent.clone()?;
                    let prefix = format!("ALTER TABLE {}.{} ADD ", quote(schema), quote(&table));
                    Some((table, c.ddl.strip_prefix(&prefix)?.to_string()))
                })
                .collect();
            out.extend(table_objects(schema, &meta, &columns, &primary_keys));
            out.extend(columns);
        }
        if constraints_wanted {
            out.extend(constraints);
        }
        out.extend(indexes);
        Ok(out)
    }

    pub(super) async fn catalog_table_meta(
        &self,
        schema: &str,
        table: Option<&str>,
    ) -> Result<Vec<Line>, String> {
        let owner = ":owner";
        let tables = only_table("table_name", table);
        let containers = only_table("container_name", table);
        let rows = self
            .lines(format!(
                "SELECT table_name, temporary, duration, partitioned, iot_type, 'T', tablespace_name FROM all_tables \
                 WHERE owner = {owner}{tables} AND nested = 'NO' AND secondary = 'N' AND dropped = 'NO' \
                 AND (iot_type IS NULL OR iot_type = 'IOT') \
                 AND table_name NOT LIKE 'BIN$%' AND table_name NOT LIKE 'MLOG$\\_%' ESCAPE '\\' \
                 AND table_name NOT LIKE 'RUPD$\\_%' ESCAPE '\\' AND table_name NOT LIKE 'AQ$%' \
                 UNION ALL SELECT container_name, NULL, NULL, NULL, NULL, 'X', NULL FROM all_mviews WHERE owner = {owner}{containers} \
                 UNION ALL SELECT table_name, NULL, NULL, NULL, NULL, 'X', NULL FROM all_external_tables WHERE owner = {owner}{tables}"
            ), scope(schema, table))
            .await?;
        let excluded: HashSet<String> = rows
            .iter()
            .filter(|r| s(r, 5) == "X")
            .map(|r| s(r, 0))
            .collect();
        Ok(rows
            .into_iter()
            .filter(|r| s(r, 5) == "T" && !excluded.contains(&s(r, 0)))
            .collect())
    }

    pub(super) async fn catalog_columns(&self, schema: &str, table: Option<&str>) -> Objects {
        let rows = self
            .lines(
                format!(
                    "SELECT c.table_name, c.column_name, c.data_type, c.data_type_owner, c.data_length, c.data_precision, \
                        c.data_scale, c.char_length, c.char_used, c.nullable, c.data_default, c.virtual_column, \
                        c.default_on_null, ic.generation_type, ic.identity_options, c.hidden_column, nn.column_name \
                 FROM all_tab_cols c \
                 LEFT JOIN all_tab_identity_cols ic ON ic.owner = c.owner AND ic.table_name = c.table_name AND ic.column_name = c.column_name \
                 LEFT JOIN (SELECT DISTINCT k.table_name, kc.column_name FROM all_constraints k \
                            JOIN all_cons_columns kc ON kc.owner = k.owner AND kc.constraint_name = k.constraint_name \
                            WHERE k.owner = :owner AND k.constraint_type = 'C' \
                            AND k.search_condition_vc = '\"' || kc.column_name || '\" IS NOT NULL') nn \
                   ON nn.table_name = c.table_name AND nn.column_name = c.column_name \
                 WHERE c.owner = :owner{} AND c.user_generated = 'YES' AND c.table_name NOT LIKE 'BIN$%' \
                 ORDER BY c.table_name, c.column_id NULLS LAST, c.internal_column_id",
                    only_table("c.table_name", table)
                ),
                scope(schema, table),
            )
            .await?;
        Ok(rows
            .iter()
            .map(|r| {
                let name = s(r, 1);
                let data_type = column_type(
                    &s(r, 2),
                    &s(r, 3),
                    &s(r, 4),
                    &s(r, 5),
                    &s(r, 6),
                    &s(r, 7),
                    &s(r, 8),
                );
                let nullable = s(r, 9);
                let default = s(r, 10).trim().to_string();
                let on_null = s(r, 12) == "YES";
                let identity = s(r, 13);
                let mut ddl = format!("{} {data_type}", quote(&name));
                if s(r, 15) == "YES" {
                    ddl.push_str(" INVISIBLE");
                }
                let mut object = CatalogObject::new("column", name, Some(s(r, 0)), "")
                    .attr("type", data_type)
                    .attr("nullable", if nullable == "N" { "NO" } else { "YES" });
                if s(r, 11) == "YES" && !default.is_empty() {
                    ddl.push_str(&format!(" GENERATED ALWAYS AS ({default}) VIRTUAL"));
                    object = object.attr("virtual", default);
                } else if !identity.is_empty() {
                    let identity = if on_null && identity == "BY DEFAULT" {
                        "BY DEFAULT ON NULL".to_string()
                    } else {
                        identity
                    };
                    ddl.push_str(&format!(
                        " GENERATED {identity} AS IDENTITY{}",
                        identity_options(&s(r, 14))
                    ));
                    object = object.attr("identity", identity);
                } else if !default.is_empty() {
                    let default = if on_null {
                        format!("ON NULL {default}")
                    } else {
                        default
                    };
                    ddl.push_str(&format!(" DEFAULT {default}"));
                    object = object.attr("default", default);
                }
                if nullable == "N" && (!s(r, 16).is_empty() || !s(r, 13).is_empty()) {
                    ddl.push_str(" NOT NULL");
                }
                object.ddl = ddl;
                object
            })
            .collect())
    }

    pub(super) async fn catalog_constraints(
        &self,
        schema: &str,
        table: Option<&str>,
    ) -> Result<(Vec<CatalogObject>, HashSet<String>), String> {
        let owner = ":owner";
        let only = only_table("table_name", table);
        let plain = plain_table(table);
        let (mut columns, rows) = tokio::try_join!(
            self.lines(format!(
                "SELECT owner, constraint_name, table_name, column_name FROM all_cons_columns \
                 WHERE owner = {owner}{only} ORDER BY constraint_name, position"
            ), scope(schema, table)),
            self.lines(format!(
                "SELECT table_name, constraint_name, constraint_type, search_condition_vc, r_owner, r_constraint_name, \
                        delete_rule, status, deferrable, deferred, generated, validated, index_owner, index_name, LENGTHB(search_condition_vc) \
                 FROM all_constraints \
                 WHERE owner = {owner}{only} AND constraint_type IN ('P', 'U', 'R', 'C') AND table_name NOT LIKE 'BIN$%' \
                 AND {plain} ORDER BY table_name, constraint_name"
            ), scope(schema, table)),
        )?;
        let loaded: HashSet<(String, String)> =
            columns.iter().map(|r| (s(r, 0), s(r, 1))).collect();
        let foreign: Vec<String> = rows
            .iter()
            .filter(|r| s(r, 2) == "R" && !loaded.contains(&(s(r, 4), s(r, 5))))
            .map(|r| format!("({}, {})", lit(&s(r, 4)), lit(&s(r, 5))))
            .collect::<BTreeSet<_>>()
            .into_iter()
            .collect();
        for chunk in try_join_all(foreign.chunks(500).map(|chunk| {
            self.plain_lines(format!(
                "SELECT owner, constraint_name, table_name, column_name FROM all_cons_columns \
                 WHERE (owner, constraint_name) IN ({}) ORDER BY constraint_name, position",
                chunk.join(", ")
            ))
        }))
        .await?
        {
            columns.extend(chunk);
        }
        let checks = if rows.iter().any(|r| i(r, 14) >= super::CHECK_VC_TRUNCATED) {
            self.check_conditions(schema, table).await?
        } else {
            HashMap::new()
        };
        let mut cols: HashMap<(String, String), (String, Vec<String>)> = HashMap::new();
        for r in &columns {
            cols.entry((s(r, 0), s(r, 1)))
                .or_insert_with(|| (s(r, 2), Vec::new()))
                .1
                .push(s(r, 3));
        }
        let mut out = Vec::new();
        let mut backing = HashSet::new();
        for r in &rows {
            let table = s(r, 0);
            let name = s(r, 1);
            let kind = s(r, 2);
            if matches!(kind.as_str(), "P" | "U") && s(r, 12) == schema {
                backing.insert(s(r, 13));
            }
            if cols
                .get(&(schema.to_string(), name.clone()))
                .is_some_and(|(_, columns)| {
                    columns
                        .iter()
                        .any(|c| c.starts_with("SYS_NC") && c.ends_with('$'))
                })
            {
                continue;
            }
            let own = || {
                columns_list(
                    cols.get(&(schema.to_string(), name.clone()))
                        .map(|(_, columns)| columns.as_slice())
                        .unwrap_or_default(),
                )
            };
            let referenced = cols.get(&(s(r, 4), s(r, 5)));
            let referenced_table = referenced
                .map(|(table, _)| table.clone())
                .unwrap_or_default();
            let mut body = match kind.as_str() {
                "P" => format!("PRIMARY KEY ({})", own()),
                "U" => format!("UNIQUE ({})", own()),
                "R" => {
                    let mut body = format!(
                        "FOREIGN KEY ({}) REFERENCES {}.{} ({})",
                        own(),
                        quote(&s(r, 4)),
                        quote(&referenced_table),
                        columns_list(
                            referenced
                                .map(|(_, columns)| columns.as_slice())
                                .unwrap_or_default()
                        )
                    );
                    match s(r, 6).as_str() {
                        "CASCADE" => body.push_str(" ON DELETE CASCADE"),
                        "SET NULL" => body.push_str(" ON DELETE SET NULL"),
                        _ => {}
                    }
                    body
                }
                _ => {
                    let condition = checks
                        .get(&(table.clone(), name.clone()))
                        .cloned()
                        .unwrap_or_else(|| s(r, 3));
                    if is_not_null_check(&condition) {
                        continue;
                    }
                    format!("CHECK ({})", condition.trim())
                }
            };
            if s(r, 8) == "DEFERRABLE" {
                body.push_str(if s(r, 9) == "DEFERRED" {
                    " DEFERRABLE INITIALLY DEFERRED"
                } else {
                    " DEFERRABLE"
                });
            }
            if s(r, 7) == "DISABLED" {
                body.push_str(" DISABLE");
            } else if s(r, 11) == "NOT VALIDATED" {
                body.push_str(" ENABLE NOVALIDATE");
            }
            let generated = s(r, 10) == "GENERATED NAME";
            let named = if generated {
                String::new()
            } else {
                format!("CONSTRAINT {} ", quote(&name))
            };
            let ddl = format!(
                "ALTER TABLE {}.{} ADD {named}{body}",
                quote(schema),
                quote(&table)
            );
            let mut object = CatalogObject::new("constraint", name, Some(table), ddl)
                .attr("kind", kind.clone())
                .attr("definition", body);
            if generated {
                object = object.attr("generated", "YES");
            }
            if kind == "R" && s(r, 4) == schema {
                object = object.attr("references", referenced_table);
            }
            out.push(object);
        }
        Ok((out, backing))
    }

    pub(super) async fn catalog_indexes(&self, schema: &str, table: Option<&str>) -> Objects {
        let owner = ":owner";
        let only = only_table("table_name", table);
        let plain = plain_table(table);
        let (expressions, columns, rows) = tokio::try_join!(
            self.lines(format!(
                "SELECT index_name, column_position, column_expression FROM all_ind_expressions WHERE index_owner = {owner}{only}"
            ), scope(schema, table)),
            self.lines(format!(
                "SELECT index_name, column_name, descend, column_position FROM all_ind_columns \
                 WHERE index_owner = {owner}{only} ORDER BY index_name, column_position"
            ), scope(schema, table)),
            self.lines(format!(
                "SELECT index_name, table_name, index_type, uniqueness, generated, ityp_owner, ityp_name, \
                        parameters, partitioned, tablespace_name, visibility \
                 FROM all_indexes \
                 WHERE owner = {owner} AND table_owner = {owner}{only} AND index_type NOT IN ('LOB', 'IOT - TOP', 'CLUSTER') \
                 AND table_name NOT LIKE 'BIN$%' AND index_name NOT LIKE 'BIN$%' AND table_type = 'TABLE' \
                 AND index_name NOT LIKE 'I\\_SNAP$\\_%' ESCAPE '\\' AND {plain} \
                 ORDER BY index_name"
            ), scope(schema, table)),
        )?;
        let expressions: HashMap<(String, String), String> = expressions
            .iter()
            .map(|r| ((s(r, 0), s(r, 1)), s(r, 2).trim().to_string()))
            .collect();
        let mut cols: HashMap<String, Vec<String>> = HashMap::new();
        for r in &columns {
            let index = s(r, 0);
            let expression = expressions.get(&(index.clone(), s(r, 3))).cloned();
            let mut part = expression.unwrap_or_else(|| quote(&s(r, 1)));
            if s(r, 2) == "DESC" {
                part.push_str(" DESC");
            }
            cols.entry(index).or_default().push(part);
        }
        let mut out = Vec::new();
        for r in &rows {
            let name = s(r, 0);
            let table = s(r, 1);
            let index_type = s(r, 2);
            let list = cols.get(&name).cloned().unwrap_or_default().join(", ");
            let kind = if s(r, 3) == "UNIQUE" {
                "UNIQUE "
            } else if index_type.contains("BITMAP") {
                "BITMAP "
            } else {
                ""
            };
            let mut body = format!("ON {}.{} ({list})", quote(schema), quote(&table));
            if index_type.contains("DOMAIN") {
                body.push_str(&format!(
                    " INDEXTYPE IS {}.{}",
                    quote(&s(r, 5)),
                    quote(&s(r, 6))
                ));
                let parameters = s(r, 7);
                if !parameters.trim().is_empty() {
                    body.push_str(&format!(" PARAMETERS ({})", lit(parameters.trim())));
                }
            }
            if index_type.ends_with("/REV") {
                body.push_str(" REVERSE");
            }
            if s(r, 8) == "YES" {
                body.push_str(" LOCAL");
            }
            if s(r, 10) == "INVISIBLE" {
                body.push_str(" INVISIBLE");
            }
            let ddl = format!(
                "CREATE {kind}INDEX {}.{} {body}",
                quote(schema),
                quote(&name)
            );
            let mut object = CatalogObject::new("index", name, Some(table), ddl)
                .attr("definition", format!("{kind}{body}"));
            if s(r, 4) == "Y" {
                object = object.attr("generated", "YES");
            }
            if !s(r, 9).is_empty() {
                object = object.attr("tablespace", s(r, 9));
            }
            out.push(object);
        }
        Ok(out)
    }

    async fn catalog_views(&self, schema: &str) -> Objects {
        let owner = lit(schema);
        let (columns, rows) = tokio::try_join!(
            self.plain_lines(format!(
                "SELECT c.table_name, c.column_name FROM all_tab_columns c \
                 WHERE c.owner = {owner} AND c.table_name IN (SELECT view_name FROM all_views WHERE owner = {owner}) \
                 ORDER BY c.table_name, c.column_id"
            )),
            self.plain_lines(format!(
                "SELECT view_name, text FROM all_views WHERE owner = {owner} AND view_name NOT LIKE 'BIN$%' ORDER BY view_name"
            )),
        )?;
        let mut cols: HashMap<String, Vec<String>> = HashMap::new();
        for r in &columns {
            cols.entry(s(r, 0)).or_default().push(s(r, 1));
        }
        Ok(rows
            .iter()
            .map(|r| {
                let name = s(r, 0);
                let columns = cols.get(&name).cloned().unwrap_or_default();
                let ddl = view_create_script(schema, &name, &columns, None, &s(r, 1));
                CatalogObject::new("view", name, None, ddl)
            })
            .collect())
    }

    async fn catalog_mviews(&self, schema: &str) -> Objects {
        let mut out = Vec::new();
        let rows = self
            .plain_lines(format!(
                "SELECT mview_name, query, refresh_mode, refresh_method, build_mode, rewrite_enabled \
                 FROM all_mviews WHERE owner = {} ORDER BY mview_name",
                lit(schema)
            ))
            .await?;
        for r in &rows {
            let name = s(r, 0);
            let refresh_method = col(r, 3);
            let refresh = if refresh_method == "NEVER" {
                "NEVER REFRESH".to_string()
            } else {
                format!("REFRESH {refresh_method} ON {}", col(r, 2))
            };
            let build = if col(r, 4) == "DEFERRED" {
                "DEFERRED"
            } else {
                "IMMEDIATE"
            };
            let rewrite = if col(r, 5) == "Y" {
                "\nENABLE QUERY REWRITE"
            } else {
                ""
            };
            let ddl = format!(
                "CREATE MATERIALIZED VIEW {}.{}\nBUILD {build}\n{refresh}{rewrite}\nAS\n{}",
                quote(schema),
                quote(&name),
                col(r, 1).trim().trim_end_matches(';').trim_end()
            );
            out.push(CatalogObject::new("materialized_view", name, None, ddl));
        }
        Ok(out)
    }

    pub(super) async fn catalog_sequences(
        &self,
        schema: &str,
        names: Option<&[String]>,
    ) -> Objects {
        let mut out = Vec::new();
        if names.is_some_and(<[String]>::is_empty) {
            return Ok(out);
        }
        let rows: Vec<Line> = self
            .lines(
                "SELECT sequence_name, TO_CHAR(min_value), TO_CHAR(max_value), TO_CHAR(increment_by), cycle_flag, \
                        order_flag, TO_CHAR(cache_size), TO_CHAR(last_number) \
                 FROM all_sequences WHERE sequence_owner = :owner AND sequence_name NOT LIKE 'ISEQ$$\\_%' ESCAPE '\\' \
                 ORDER BY sequence_name"
                    .to_string(),
                scope(schema, None),
            )
            .await?
            .into_iter()
            .filter(|r| names.is_none_or(|names| names.iter().any(|n| n == col(r, 0))))
            .collect();
        for r in &rows {
            let name = s(r, 0);
            let cache = col(r, 6);
            let cache_sql = if cache == "0" {
                "NOCACHE".to_string()
            } else {
                format!("CACHE {cache}")
            };
            let cycle = if col(r, 4) == "Y" { "CYCLE" } else { "NOCYCLE" };
            let order = if col(r, 5) == "Y" { "ORDER" } else { "NOORDER" };
            let ddl = format!(
                "CREATE SEQUENCE {}.{} START WITH {} INCREMENT BY {} MINVALUE {} MAXVALUE {} {cache_sql} {cycle} {order}",
                quote(schema),
                quote(&name),
                col(r, 7),
                col(r, 3),
                col(r, 1),
                col(r, 2)
            );
            out.push(
                CatalogObject::new("sequence", name, None, ddl)
                    .attr("current", s(r, 7))
                    .attr("increment", s(r, 3))
                    .attr("min", s(r, 1))
                    .attr("max", s(r, 2))
                    .attr("cache", cache_sql)
                    .attr("cycle", cycle)
                    .attr("order", order),
            );
        }
        Ok(out)
    }

    async fn catalog_source(&self, schema: &str, kinds: &[(&str, &str)]) -> Objects {
        let owner = lit(schema);
        let list = kinds
            .iter()
            .map(|(source, _)| lit(source))
            .collect::<Vec<_>>()
            .join(", ");
        let need_triggers = kinds.iter().any(|(_, k)| *k == "trigger");
        let sql = format!(
            "SELECT name, type, text FROM all_source WHERE owner = {owner} AND type IN ({list}) \
             AND name NOT LIKE 'BIN$%' AND name NOT LIKE 'SYS\\_PLSQL\\_%' ESCAPE '\\' AND name NOT LIKE 'SYSTP%' \
             ORDER BY type, name, line"
        );
        let (trigger_rows, folded) = tokio::try_join!(
            async {
                if need_triggers {
                    self.plain_lines(format!(
                        "SELECT trigger_name, table_name, status FROM all_triggers WHERE owner = {owner}"
                    ))
                    .await
                } else {
                    Ok(Vec::new())
                }
            },
            self.run_meta(move |c| fetch_folded_sources(c, &sql, SOURCE_FETCH_ROWS)),
        )?;
        let triggers: HashMap<String, (String, String)> = trigger_rows
            .into_iter()
            .map(|mut r| {
                let status = if r.len() > 2 {
                    std::mem::take(&mut r[2])
                } else {
                    String::new()
                };
                let table = if r.len() > 1 {
                    std::mem::take(&mut r[1])
                } else {
                    String::new()
                };
                let name = if !r.is_empty() {
                    std::mem::take(&mut r[0])
                } else {
                    String::new()
                };
                (name, (table, status))
            })
            .collect();
        let mut out = Vec::with_capacity(folded.len());
        for (name, source_type, text) in folded {
            let Some((_, kind)) = kinds.iter().find(|(source, _)| *source == source_type) else {
                continue;
            };
            let ddl = create_script(schema, &name, &source_type, &text)
                .trim_end()
                .to_string();
            let mut object = CatalogObject::new(kind, name.clone(), None, ddl);
            if *kind == "trigger" {
                if let Some((table, status)) = triggers.get(&name) {
                    if !table.is_empty() {
                        object.parent = Some(table.clone());
                    }
                    object = object.attr("status", status.clone());
                }
            }
            out.push(object);
        }
        Ok(out)
    }

    async fn catalog_synonyms(&self, schema: &str) -> Objects {
        let mut out = Vec::new();
        let rows = self
            .plain_lines(format!(
                "SELECT synonym_name, table_owner, table_name, db_link FROM all_synonyms WHERE owner = {} ORDER BY synonym_name",
                lit(schema)
            ))
            .await?;
        for r in &rows {
            let name = s(r, 0);
            let target_owner = col(r, 1);
            let mut target = if target_owner.is_empty() {
                quote(col(r, 2))
            } else {
                format!("{}.{}", quote(target_owner), quote(col(r, 2)))
            };
            let link = col(r, 3);
            if !link.is_empty() {
                target.push('@');
                target.push_str(link);
            }
            let ddl = format!(
                "CREATE OR REPLACE SYNONYM {}.{} FOR {target}",
                quote(schema),
                quote(&name)
            );
            out.push(CatalogObject::new("synonym", name, None, ddl));
        }
        Ok(out)
    }

    pub(super) async fn catalog_comments(&self, schema: &str, table: Option<&str>) -> Objects {
        let owner = ":owner";
        let only = only_table("table_name", table);
        let plain = plain_table(table);
        let mviews = only_table("mview_name", table);
        let (tables, columns) = tokio::try_join!(
            self.lines(
                format!(
                    "SELECT table_name, comments, 'TABLE' FROM all_tab_comments \
                     WHERE owner = {owner}{only} AND comments IS NOT NULL AND table_name NOT LIKE 'BIN$%' AND {plain} \
                     AND table_name NOT IN (SELECT mview_name FROM all_mviews WHERE owner = {owner}) \
                     UNION ALL SELECT mview_name, comments, 'MATERIALIZED VIEW' FROM all_mview_comments \
                     WHERE owner = {owner}{mviews} AND comments IS NOT NULL ORDER BY 1"
                ),
                scope(schema, table),
            ),
            self.lines(
                format!(
                    "SELECT table_name, column_name, comments FROM all_col_comments \
                     WHERE owner = {owner}{only} AND comments IS NOT NULL AND table_name NOT LIKE 'BIN$%' AND {plain} ORDER BY table_name, column_name"
                ),
                scope(schema, table),
            ),
        )?;
        let mut out = Vec::with_capacity(tables.len() + columns.len());
        for r in &tables {
            let table = s(r, 0);
            let on = col(r, 2);
            let ddl = format!(
                "COMMENT ON {on} {}.{} IS {}",
                quote(schema),
                quote(&table),
                lit(col(r, 1))
            );
            out.push(CatalogObject::new(
                "comment",
                table.clone(),
                Some(table),
                ddl,
            ));
        }
        for r in &columns {
            let table = s(r, 0);
            let column = col(r, 1);
            let ddl = format!(
                "COMMENT ON COLUMN {}.{}.{} IS {}",
                quote(schema),
                quote(&table),
                quote(column),
                lit(col(r, 2))
            );
            out.push(CatalogObject::new(
                "comment",
                format!("{table}.{column}"),
                Some(table),
                ddl,
            ));
        }
        Ok(out)
    }

    async fn catalog_grants(&self, schema: &str) -> Objects {
        let mut out = Vec::new();
        let owner = lit(schema);
        let query = |view: &str, owner_column: &str| {
            format!(
                "SELECT table_name, grantee, privilege, grantable FROM {view} \
                 WHERE grantor = {owner} AND {owner_column} = {owner} AND table_name NOT LIKE 'BIN$%' AND type <> 'USER' \
                 ORDER BY table_name, grantee, privilege"
            )
        };
        let rows = match self.plain_lines(query("dba_tab_privs", "owner")).await {
            Ok(rows) => rows,
            Err(e) if e.contains("ORA-00942") || e.contains("ORA-01031") => {
                self.plain_lines(query("all_tab_privs", "table_schema"))
                    .await?
            }
            Err(e) => return Err(e),
        };
        for r in &rows {
            let object = s(r, 0);
            let grantee = s(r, 1);
            let privilege = s(r, 2);
            let grantable = s(r, 3) == "YES";
            let ddl = format!(
                "GRANT {privilege} ON {}.{} TO {}{}",
                quote(schema),
                quote(&object),
                quote(&grantee),
                if grantable { " WITH GRANT OPTION" } else { "" }
            );
            out.push(
                CatalogObject::new(
                    "grant",
                    format!("{privilege} TO {grantee}"),
                    Some(object),
                    ddl,
                )
                .attr("privilege", privilege)
                .attr("grantee", grantee),
            );
        }
        Ok(out)
    }
}

#[cfg(test)]
mod tests {
    use super::{
        apply_nested_tables, column_type, dependency_type, is_not_null_check, partition_clause,
        DEPENDENT_TYPES,
    };
    use crate::db::schema_catalog::CatalogObject;

    #[test]
    fn hides_nested_storage_objects_and_appends_storage_clause() {
        let objects = vec![
            CatalogObject::new(
                "table",
                "CUSTOMER",
                None,
                "CREATE TABLE \"A\".\"CUSTOMER\" (X)",
            ),
            CatalogObject::new("table", "MV", None, "CREATE TABLE \"A\".\"MV\" (X)"),
            CatalogObject::new("index", "PHONES_IX", Some("PHONES".into()), "CREATE INDEX"),
            CatalogObject::new(
                "index",
                "CUSTOMER_IX",
                Some("CUSTOMER".into()),
                "CREATE INDEX",
            ),
            CatalogObject::new(
                "comment",
                "PHONES",
                Some("PHONES".into()),
                "COMMENT ON TABLE \"A\".\"PHONES\" IS 'x'",
            ),
            CatalogObject::new(
                "comment",
                "PHONES.COLUMN_VALUE",
                Some("PHONES".into()),
                "COMMENT ON COLUMN \"A\".\"PHONES\".\"COLUMN_VALUE\" IS 'x'",
            ),
            CatalogObject::new(
                "comment",
                "PHONES",
                Some("PHONES".into()),
                "COMMENT ON MATERIALIZED VIEW \"A\".\"PHONES\" IS 'x'",
            ),
            CatalogObject::new(
                "trigger",
                "PHONES_TRG",
                Some("PHONES".into()),
                "CREATE TRIGGER",
            ),
        ];
        let nested = vec![
            vec![
                "CUSTOMER".to_string(),
                "PHONES".to_string(),
                "PHONES".to_string(),
            ],
            vec![
                "CUSTOMER".to_string(),
                "MAILS".to_string(),
                "MAILS".to_string(),
            ],
        ];
        let out = apply_nested_tables(objects, &nested);
        let names: Vec<_> = out
            .iter()
            .map(|object| format!("{}:{}", object.object_type, object.name))
            .collect();
        assert_eq!(
            names,
            [
                "table:CUSTOMER",
                "table:MV",
                "index:CUSTOMER_IX",
                "comment:PHONES",
                "trigger:PHONES_TRG"
            ]
        );
        assert_eq!(
            out[0].ddl,
            "CREATE TABLE \"A\".\"CUSTOMER\" (X)\nNESTED TABLE \"PHONES\" STORE AS \"PHONES\"\nNESTED TABLE \"MAILS\" STORE AS \"MAILS\""
        );
        assert_eq!(out[1].ddl, "CREATE TABLE \"A\".\"MV\" (X)");
    }

    #[test]
    fn extracts_partition_clause() {
        let ddl = "CREATE TABLE \"A\".\"E\" (\"SUBPARTITION BY\" NUMBER) \n  PARTITION BY RANGE (\"D\") \n (PARTITION \"P\" VALUES LESS THAN (MAXVALUE) )\n";
        assert_eq!(
            partition_clause(ddl),
            Some("PARTITION BY RANGE (\"D\") \n (PARTITION \"P\" VALUES LESS THAN (MAXVALUE) )")
        );
        assert_eq!(
            partition_clause("CREATE TABLE \"A\".\"E\" (\"X\" NUMBER)"),
            None
        );
    }

    #[test]
    fn formats_oracle_column_types() {
        assert_eq!(
            column_type("VARCHAR2", "", "80", "", "", "20", "C"),
            "VARCHAR2(20 CHAR)"
        );
        assert_eq!(
            column_type("VARCHAR2", "", "20", "", "", "20", "B"),
            "VARCHAR2(20 BYTE)"
        );
        assert_eq!(column_type("NUMBER", "", "22", "", "", "0", ""), "NUMBER");
        assert_eq!(
            column_type("NUMBER", "", "22", "", "0", "0", ""),
            "NUMBER(*,0)"
        );
        assert_eq!(
            column_type("NUMBER", "", "22", "10", "0", "0", ""),
            "NUMBER(10)"
        );
        assert_eq!(
            column_type("NUMBER", "", "22", "12", "2", "0", ""),
            "NUMBER(12,2)"
        );
        assert_eq!(column_type("RAW", "", "16", "", "", "0", ""), "RAW(16)");
        assert_eq!(
            column_type("T_ADDR", "APP", "1", "", "", "0", ""),
            "\"APP\".\"T_ADDR\""
        );
        assert_eq!(
            column_type("XMLTYPE", "SYS", "2000", "", "", "0", ""),
            "XMLTYPE"
        );
    }

    #[test]
    fn detects_generated_not_null_checks() {
        assert!(is_not_null_check("\"ID\" IS NOT NULL"));
        assert!(!is_not_null_check("\"A\" IS NOT NULL AND \"B\" > 0"));
        assert!(!is_not_null_check("amount > 0"));
    }

    #[test]
    fn maps_dependency_types_to_catalog_types() {
        assert_eq!(dependency_type("PACKAGE BODY"), "package_body");
        assert_eq!(dependency_type("MATERIALIZED VIEW"), "materialized_view");
        assert_eq!(dependency_type("VIEW"), "view");
        assert!(DEPENDENT_TYPES.contains(&dependency_type("TYPE BODY").as_str()));
    }
}

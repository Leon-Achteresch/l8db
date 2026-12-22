use std::collections::{HashMap, HashSet};

use oracle::sql_type::ToSql;
use tokio_util::sync::CancellationToken;

use super::super::postgres::{like_pattern, source_hits, source_line_text, MAX_LINES_PER_OBJECT};
use super::super::{ColumnMatch, SourceLine, SourceMatch, SourceSearch};
use super::{fetch_bound, i, map_err, s, s_opt, Connection, Row, CANCELLED};

type ObjectKey = (String, String, String);

const FETCH_ROWS: u32 = 200;
const VIEW_TEXT_VC_LIMIT: u32 = 3997;

#[derive(Default)]
struct Hits {
    order: Vec<SourceMatch>,
    index: HashMap<ObjectKey, usize>,
    wrapped: HashSet<ObjectKey>,
    lines: i64,
    limit: i64,
    limited: bool,
    full: bool,
}

fn object_type(source_type: &str) -> String {
    match source_type {
        "FUNCTION" => "routine".to_string(),
        other => other.to_lowercase().replace(' ', "_"),
    }
}

impl Hits {
    fn new(limit: i64) -> Self {
        Self {
            limit,
            ..Self::default()
        }
    }

    fn entry(&mut self, key: ObjectKey) -> &mut SourceMatch {
        let index = *self
            .index
            .entry(key)
            .or_insert_with_key(|(owner, name, kind)| {
                self.order.push(SourceMatch {
                    schema: owner.clone(),
                    name: name.clone(),
                    oid: format!("{owner}\u{1f}{name}\u{1f}{kind}"),
                    identity: String::new(),
                    object_type: object_type(kind),
                    table_schema: None,
                    table: None,
                    line: 0,
                    snippet: String::new(),
                    occurrences: 0,
                    lines: Vec::new(),
                });
                self.order.len() - 1
            });
        &mut self.order[index]
    }

    fn mark_wrapped(&mut self, key: ObjectKey) {
        self.wrapped.insert(key);
    }

    fn push_line(&mut self, key: ObjectKey, line: i32, text: &str, term: &str) -> bool {
        if self.wrapped.contains(&key) {
            return true;
        }
        if self.lines >= self.limit {
            self.full = true;
            return false;
        }
        let occurrences = text.to_lowercase().matches(&term.to_lowercase()).count() as i32;
        let entry = self.entry(key);
        entry.occurrences += occurrences.max(1);
        if entry.lines.len() >= MAX_LINES_PER_OBJECT {
            self.limited = true;
            return true;
        }
        entry.lines.push(SourceLine {
            line,
            text: source_line_text(text, term),
        });
        self.lines += 1;
        true
    }

    fn push_text(&mut self, key: ObjectKey, text: &str, term: &str) -> bool {
        let Some((lines, occurrences)) = source_hits(text, term) else {
            return true;
        };
        if self.lines >= self.limit {
            self.full = true;
            return false;
        }
        self.limited |= lines.len() >= MAX_LINES_PER_OBJECT;
        self.lines += lines.len() as i64;
        let entry = self.entry(key);
        entry.occurrences = occurrences;
        entry.lines = lines;
        true
    }

    fn finish(self) -> SourceSearch {
        let wrapped = self.wrapped;
        let mut matches: Vec<SourceMatch> = self
            .order
            .into_iter()
            .filter(|found| {
                let mut parts = found.oid.split('\u{1f}').map(str::to_string);
                match (parts.next(), parts.next(), parts.next()) {
                    (Some(owner), Some(name), Some(kind)) => {
                        !wrapped.contains(&(owner, name, kind))
                    }
                    _ => true,
                }
            })
            .collect();
        for found in &mut matches {
            found.lines.sort_by_key(|hit| hit.line);
            if let Some(first) = found.lines.first() {
                found.line = first.line;
                found.snippet = first.text.clone();
            }
        }
        matches.sort_by(|a, b| {
            (&a.schema, &a.name, &a.object_type).cmp(&(&b.schema, &b.name, &b.object_type))
        });
        SourceSearch {
            matches,
            limited: self.limited || self.full,
            unreadable: wrapped.len(),
        }
    }
}

fn key(row: &Row) -> ObjectKey {
    (s(row, 0), s(row, 1), s(row, 2))
}

fn scan(
    c: &Connection,
    sql: &str,
    pattern: Option<&String>,
    cancel: Option<&CancellationToken>,
    mut visit: impl FnMut(&Row) -> bool,
) -> Result<(), String> {
    let stopped = || cancel.is_some_and(CancellationToken::is_cancelled);
    if stopped() {
        return Err(CANCELLED.to_string());
    }
    let mut statement = c
        .statement(sql)
        .fetch_array_size(FETCH_ROWS)
        .prefetch_rows(FETCH_ROWS)
        .build()
        .map_err(map_err)?;
    let binds: Vec<(&str, &dyn ToSql)> = pattern
        .map(|value| ("term", value as &dyn ToSql))
        .into_iter()
        .collect();
    for row in statement.query_named(&binds).map_err(map_err)? {
        if !visit(&row.map_err(map_err)?) {
            break;
        }
        if stopped() {
            return Err(CANCELLED.to_string());
        }
    }
    Ok(())
}

pub(super) fn source(
    c: &Connection,
    owner: &str,
    term: &str,
    limit: i64,
    cancel: Option<&CancellationToken>,
) -> Result<SourceSearch, String> {
    let pattern = like_pattern(term);
    let mut hits = Hits::new(limit);
    scan(
        c,
        &format!(
            "SELECT owner, name, type, line, CASE WHEN line = 1 AND LOWER(text) LIKE '%wrapped%' || CHR(10) || '_%' THEN NULL ELSE text END, \
             CASE WHEN line = 1 AND LOWER(text) LIKE '%wrapped%' || CHR(10) || '_%' THEN 1 ELSE 0 END \
             FROM all_source WHERE {owner} \
             AND (UPPER(text) LIKE UPPER(:term) ESCAPE '\\' OR (line = 1 AND LOWER(text) LIKE '%wrapped%' || CHR(10) || '_%'))"
        ),
        Some(&pattern),
        cancel,
        |row| {
            if i(row, 5) == 1 {
                hits.mark_wrapped(key(row));
                return true;
            }
            hits.push_line(key(row), i(row, 3) as i32, &s(row, 4), term)
        },
    )?;
    if !hits.full {
        let short = scan(
            c,
            &format!(
                "SELECT owner, view_name, 'VIEW', text_vc FROM all_views WHERE {owner} \
                 AND NVL(text_length, 0) < {VIEW_TEXT_VC_LIMIT} AND UPPER(text_vc) LIKE UPPER(:term) ESCAPE '\\'"
            ),
            Some(&pattern),
            cancel,
            |row| hits.push_text(key(row), &s(row, 3), term),
        );
        let long_only = match short {
            Ok(()) => format!(" AND text_length >= {VIEW_TEXT_VC_LIMIT}"),
            Err(error) if error.contains("ORA-00904") => String::new(),
            Err(error) => return Err(error),
        };
        for sql in [
            format!("SELECT owner, view_name, 'VIEW', text FROM all_views WHERE {owner}{long_only}"),
            format!("SELECT owner, mview_name, 'MATERIALIZED VIEW', query FROM all_mviews WHERE {owner}"),
        ] {
            if hits.full {
                break;
            }
            scan(c, &sql, None, cancel, |row| {
                hits.push_text(key(row), &s(row, 3), term)
            })?;
        }
    }
    let mut found = hits.finish();
    if found
        .matches
        .iter()
        .any(|entry| entry.object_type == "trigger")
    {
        let mut tables: HashMap<(String, String), (String, String)> = HashMap::new();
        scan(
            c,
            &format!(
                "SELECT owner, trigger_name, table_owner, table_name FROM all_triggers WHERE {owner} AND table_name IS NOT NULL"
            ),
            None,
            cancel,
            |row| {
                tables.insert((s(row, 0), s(row, 1)), (s(row, 2), s(row, 3)));
                true
            },
        )?;
        for entry in &mut found.matches {
            if entry.object_type != "trigger" {
                continue;
            }
            if let Some((schema, table)) =
                tables.remove(&(entry.schema.clone(), entry.name.clone()))
            {
                entry.table_schema = Some(schema);
                entry.table = Some(table);
            }
        }
    }
    Ok(found)
}

pub(super) fn columns(
    c: &Connection,
    owner: &str,
    term: &str,
    limit: i64,
) -> Result<Vec<ColumnMatch>, String> {
    let sql = format!(
        "SELECT f.owner, f.table_name, f.column_name, f.data_type, v.view_name FROM \
         (SELECT * FROM (SELECT owner, table_name, column_name, column_id, \
         data_type || CASE WHEN data_type IN ('VARCHAR2', 'CHAR', 'NVARCHAR2', 'NCHAR') THEN '(' || char_length || ')' \
         WHEN data_type = 'NUMBER' AND data_precision IS NOT NULL THEN '(' || data_precision || ',' || NVL(data_scale, 0) || ')' ELSE '' END AS data_type \
         FROM all_tab_columns WHERE {owner} AND UPPER(column_name) LIKE UPPER(:term) ESCAPE '\\' AND table_name NOT LIKE 'BIN$%' \
         ORDER BY owner, table_name, column_id) WHERE ROWNUM <= {limit}) f \
         LEFT JOIN all_views v ON v.owner = f.owner AND v.view_name = f.table_name \
         ORDER BY f.owner, f.table_name, f.column_id"
    );
    let rows = fetch_bound(c, &sql, &[("term".to_string(), like_pattern(term))])?;
    Ok(rows
        .iter()
        .map(|row| ColumnMatch {
            schema: s(row, 0),
            table: s(row, 1),
            column: s(row, 2),
            data_type: s(row, 3),
            object_type: if s_opt(row, 4).is_some() {
                "VIEW"
            } else {
                "BASE TABLE"
            }
            .to_string(),
        })
        .collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn object(name: &str, kind: &str) -> ObjectKey {
        ("SCOTT".to_string(), name.to_string(), kind.to_string())
    }

    #[test]
    fn groups_lines_by_object_and_skips_wrapped_sources() {
        let mut hits = Hits::new(10);
        assert!(hits.push_line(
            object("ORDER_API", "PACKAGE BODY"),
            9,
            "  FROM ORDERS o, orders x\n",
            "orders"
        ));
        assert!(hits.push_line(object("SECRET", "PACKAGE BODY"), 2, "ORDERSabc", "orders"));
        hits.mark_wrapped(object("SECRET", "PACKAGE BODY"));
        assert!(hits.push_line(
            object("ORDER_API", "PACKAGE BODY"),
            3,
            "\tUPDATE ORDERS\n",
            "orders"
        ));
        assert!(hits.push_line(object("OPEN_TOTAL", "FUNCTION"), 4, "ORDERS", "orders"));
        let found = hits.finish();
        assert_eq!(found.unreadable, 1);
        assert!(!found.limited);
        let names: Vec<_> = found
            .matches
            .iter()
            .map(|m| {
                (
                    m.name.as_str(),
                    m.object_type.as_str(),
                    m.line,
                    m.occurrences,
                )
            })
            .collect();
        assert_eq!(
            names,
            [
                ("OPEN_TOTAL", "routine", 4, 1),
                ("ORDER_API", "package_body", 3, 3)
            ]
        );
        assert_eq!(found.matches[1].lines.len(), 2);
        assert_eq!(found.matches[1].snippet, "UPDATE ORDERS");
    }

    #[test]
    fn stops_at_the_limit_and_reports_it() {
        let mut hits = Hits::new(2);
        assert!(hits.push_line(object("A", "PROCEDURE"), 1, "ORDERS", "orders"));
        assert!(hits.push_line(object("A", "PROCEDURE"), 2, "ORDERS", "orders"));
        assert!(!hits.push_line(object("A", "PROCEDURE"), 3, "ORDERS", "orders"));
        let found = hits.finish();
        assert!(found.limited);
        assert_eq!(found.matches[0].lines.len(), 2);
    }

    #[test]
    fn one_object_never_fills_the_whole_answer() {
        let mut hits = Hits::new(1000);
        for line in 1..=500 {
            assert!(hits.push_line(object("A", "PROCEDURE"), line, "ORDERS", "orders"));
        }
        assert!(!hits.full);
        assert!(hits.push_text(object("V", "VIEW"), "SELECT 1 FROM orders", "orders"));
        let found = hits.finish();
        assert!(found.limited);
        assert_eq!(found.matches.len(), 2);
        assert_eq!(found.matches[0].lines.len(), MAX_LINES_PER_OBJECT);
        assert_eq!(found.matches[0].occurrences, 500);
    }
}

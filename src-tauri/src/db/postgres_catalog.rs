use std::collections::BTreeMap;

use tokio_postgres::Transaction;

use super::{map_pg_err, quote_ident, quote_literal, PostgresAdapter};
use crate::db::schema_catalog::{attach_dependencies, CatalogObject, DependencyEdge};

const DEPENDENT_TYPES: [&str; 6] = [
    "table",
    "view",
    "materialized_view",
    "type",
    "function",
    "procedure",
];

const RELATION_KIND: &str =
    "CASE c.relkind WHEN 'v' THEN 'view' WHEN 'm' THEN 'materialized_view' \
                             WHEN 'c' THEN 'type' ELSE 'table' END";

async fn catalog_dependencies(
    tx: &Transaction<'_>,
    schema: &str,
) -> Result<Vec<DependencyEdge>, String> {
    let found = rows(
        tx,
        &format!(
            "WITH objects AS ( \
               SELECT 'pg_class'::regclass::oid AS cls, c.oid, c.relname::text AS name, {RELATION_KIND} AS kind \
               FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace \
               WHERE n.nspname = $1 AND c.relkind IN ('r', 'p', 'v', 'm', 'c') \
               UNION ALL \
               SELECT 'pg_type'::regclass::oid, c.reltype, c.relname::text, {RELATION_KIND} \
               FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace \
               WHERE n.nspname = $1 AND c.relkind IN ('r', 'p', 'v', 'm', 'c') AND c.reltype <> 0 \
               UNION ALL \
               SELECT 'pg_type'::regclass::oid, t.oid, t.typname::text, 'type' \
               FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace \
               WHERE n.nspname = $1 AND t.typtype IN ('e', 'd') \
               UNION ALL \
               SELECT 'pg_proc'::regclass::oid, p.oid, \
                      p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')', \
                      CASE p.prokind WHEN 'p' THEN 'procedure' ELSE 'function' END \
               FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace \
               WHERE n.nspname = $1 AND p.prokind IN ('f', 'p') \
             ) \
             SELECT DISTINCT s.kind, s.name, r.kind, r.name \
             FROM pg_depend d \
             LEFT JOIN pg_rewrite w ON d.classid = 'pg_rewrite'::regclass AND w.oid = d.objid \
             JOIN objects s ON s.cls = CASE WHEN w.oid IS NULL THEN d.classid ELSE 'pg_class'::regclass::oid END \
                           AND s.oid = COALESCE(w.ev_class, d.objid) \
             JOIN objects r ON r.cls = d.refclassid AND r.oid = d.refobjid \
             WHERE d.deptype = 'n'"
        ),
        schema,
    )
    .await?;
    Ok(found
        .iter()
        .map(|r| (r.get(0), r.get(1), r.get(2), r.get(3)))
        .collect())
}

fn not_extension(class: &str, oid: &str) -> String {
    format!(
        "NOT EXISTS (SELECT 1 FROM pg_depend dep WHERE dep.classid = '{class}'::regclass AND dep.objid = {oid} AND dep.deptype = 'e')"
    )
}

fn qualified(schema: &str, name: &str) -> String {
    format!("{}.{}", quote_ident(schema), quote_ident(name))
}

fn relation_keyword(relkind: &str) -> &'static str {
    match relkind {
        "v" => "VIEW",
        "m" => "MATERIALIZED VIEW",
        "S" => "SEQUENCE",
        _ => "TABLE",
    }
}

async fn rows(
    tx: &Transaction<'_>,
    sql: &str,
    schema: &str,
) -> Result<Vec<tokio_postgres::Row>, String> {
    tx.query(sql, &[&schema]).await.map_err(map_pg_err)
}

impl PostgresAdapter {
    pub(super) async fn schema_catalog_impl(
        &self,
        schema: &str,
        types: &[String],
    ) -> Result<Vec<CatalogObject>, String> {
        if self.session.is_some() {
            return Err(
                "Der Schema-Vergleich ist innerhalb einer offenen Transaktion nicht verfügbar."
                    .to_string(),
            );
        }
        let want = |kind: &str| types.iter().any(|item| item == kind);
        let mut conn = self.get_meta().await?;
        let token = conn.cancel_token();
        self.timed(token, async {
            let tx = conn.transaction().await.map_err(map_pg_err)?;
            tx.batch_execute("SET LOCAL search_path TO pg_catalog")
                .await
                .map_err(map_pg_err)?;
            let want_type = want("type");
            let want_seq = want("sequence");
            let want_table = want("table");
            let want_constraint = want("constraint");
            let want_index = want("index");
            let want_view = want("view");
            let want_matview = want("materialized_view");
            let want_func = want("function");
            let want_proc = want("procedure");
            let want_trigger = want("trigger");
            let want_policy = want("policy");
            let want_comment = want("comment");
            let want_grant = want("grant");
            let want_deps = DEPENDENT_TYPES.iter().any(|kind| want(kind));

            let (
                types_out,
                sequences_out,
                tables_out,
                constraints_out,
                indexes_out,
                views_out,
                routines_out,
                triggers_out,
                policies_out,
                comments_out,
                grants_out,
                deps_out,
            ) = tokio::try_join!(
                async {
                    let mut buf = Vec::new();
                    if want_type {
                        catalog_types(&tx, schema, &mut buf).await?;
                    }
                    Ok::<_, String>(buf)
                },
                async {
                    let mut buf = Vec::new();
                    if want_seq {
                        catalog_sequences(&tx, schema, &mut buf).await?;
                    }
                    Ok::<_, String>(buf)
                },
                async {
                    let mut buf = Vec::new();
                    if want_table {
                        catalog_tables(&tx, schema, &mut buf).await?;
                    }
                    Ok::<_, String>(buf)
                },
                async {
                    let mut buf = Vec::new();
                    if want_constraint {
                        catalog_constraints(&tx, schema, &mut buf).await?;
                    }
                    Ok::<_, String>(buf)
                },
                async {
                    let mut buf = Vec::new();
                    if want_index {
                        catalog_indexes(&tx, schema, &mut buf).await?;
                    }
                    Ok::<_, String>(buf)
                },
                async {
                    let mut buf = Vec::new();
                    if want_view || want_matview {
                        catalog_views(&tx, schema, want_view, want_matview, &mut buf).await?;
                    }
                    Ok::<_, String>(buf)
                },
                async {
                    let mut buf = Vec::new();
                    if want_func || want_proc {
                        catalog_routines(&tx, schema, want_func, want_proc, &mut buf).await?;
                    }
                    Ok::<_, String>(buf)
                },
                async {
                    let mut buf = Vec::new();
                    if want_trigger {
                        catalog_triggers(&tx, schema, &mut buf).await?;
                    }
                    Ok::<_, String>(buf)
                },
                async {
                    let mut buf = Vec::new();
                    if want_policy {
                        catalog_policies(&tx, schema, &mut buf).await?;
                    }
                    Ok::<_, String>(buf)
                },
                async {
                    let mut buf = Vec::new();
                    if want_comment {
                        catalog_comments(&tx, schema, &mut buf).await?;
                    }
                    Ok::<_, String>(buf)
                },
                async {
                    let mut buf = Vec::new();
                    if want_grant {
                        catalog_grants(&tx, schema, &mut buf).await?;
                    }
                    Ok::<_, String>(buf)
                },
                async {
                    if want_deps {
                        catalog_dependencies(&tx, schema).await.map(Some)
                    } else {
                        Ok(None)
                    }
                },
            )?;
            let mut out = Vec::with_capacity(
                types_out.len()
                    + sequences_out.len()
                    + tables_out.len()
                    + constraints_out.len()
                    + indexes_out.len()
                    + views_out.len()
                    + routines_out.len()
                    + triggers_out.len()
                    + policies_out.len()
                    + comments_out.len()
                    + grants_out.len(),
            );
            out.extend(types_out);
            out.extend(sequences_out);
            out.extend(tables_out);
            out.extend(constraints_out);
            out.extend(indexes_out);
            out.extend(views_out);
            out.extend(routines_out);
            out.extend(triggers_out);
            out.extend(policies_out);
            out.extend(comments_out);
            out.extend(grants_out);
            if let Some(edges) = deps_out {
                attach_dependencies(&mut out, &DEPENDENT_TYPES, edges);
            }
            tx.rollback().await.map_err(map_pg_err)?;
            Ok(out)
        })
        .await
    }
}

async fn catalog_tables(
    tx: &Transaction<'_>,
    schema: &str,
    out: &mut Vec<CatalogObject>,
) -> Result<(), String> {
    let columns_sql = format!(
        "SELECT c.relname, a.attname, format_type(a.atttypid, a.atttypmod), a.attnotnull, \
                pg_get_expr(d.adbin, d.adrelid), a.attidentity::text, a.attgenerated::text, \
                CASE WHEN a.attcollation <> 0 AND a.attcollation <> t.typcollation THEN \
                  (SELECT quote_ident(cn.nspname) || '.' || quote_ident(co.collname) FROM pg_collation co \
                   JOIN pg_namespace cn ON cn.oid = co.collnamespace WHERE co.oid = a.attcollation) END, \
                CASE WHEN a.attidentity <> '' THEN ( \
                  SELECT concat_ws(' ', CASE WHEN s.seqstart <> 1 THEN 'START WITH ' || s.seqstart END, \
                                        CASE WHEN s.seqincrement <> 1 THEN 'INCREMENT BY ' || s.seqincrement END) \
                  FROM pg_sequence s \
                  WHERE s.seqrelid = pg_get_serial_sequence(quote_ident(n.nspname) || '.' || quote_ident(c.relname), a.attname)::regclass) END \
         FROM pg_attribute a \
         JOIN pg_class c ON c.oid = a.attrelid \
         JOIN pg_namespace n ON n.oid = c.relnamespace \
         JOIN pg_type t ON t.oid = a.atttypid \
         LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum \
         WHERE n.nspname = $1 AND c.relkind IN ('r', 'p') AND a.attnum > 0 AND NOT a.attisdropped \
           AND a.attislocal AND {} \
         ORDER BY c.relname, a.attnum",
        not_extension("pg_class", "c.oid")
    );
    let tables_sql = format!(
        "SELECT c.relname, c.relkind::text, c.relpersistence::text, c.relispartition, \
                CASE WHEN c.relkind = 'p' THEN pg_get_partkeydef(c.oid) END, \
                CASE WHEN c.relispartition THEN (SELECT i.inhparent::regclass::text FROM pg_inherits i WHERE i.inhrelid = c.oid LIMIT 1) END, \
                CASE WHEN c.relispartition THEN pg_get_expr(c.relpartbound, c.oid) END, \
                array_to_string(c.reloptions, ', ') \
         FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace \
         WHERE n.nspname = $1 AND c.relkind IN ('r', 'p') AND {} \
         ORDER BY c.relname",
        not_extension("pg_class", "c.oid")
    );
    let (columns, tables) = tokio::try_join!(
        rows(tx, &columns_sql, schema),
        rows(tx, &tables_sql, schema)
    )?;
    let mut by_table: BTreeMap<String, Vec<String>> = BTreeMap::new();
    for r in &columns {
        let table: String = r.get(0);
        let name: String = r.get(1);
        let data_type: String = r.get(2);
        let not_null: bool = r.get(3);
        let default: Option<String> = r.get(4);
        let identity: String = r.get(5);
        let generated: String = r.get(6);
        let collation: Option<String> = r.get(7);
        let sequence: Option<String> = r.get::<_, Option<String>>(8).filter(|s| !s.is_empty());
        let mut ddl = format!("{} {data_type}", quote_ident(&name));
        let mut object = CatalogObject::new("column", name, Some(table.clone()), "")
            .attr("type", data_type)
            .attr("nullable", if not_null { "NO" } else { "YES" });
        if let Some(collation) = collation {
            ddl.push_str(&format!(" COLLATE {collation}"));
            object = object.attr("collation", collation);
        }
        if generated == "s" {
            let expression = default.unwrap_or_default();
            ddl.push_str(&format!(" GENERATED ALWAYS AS ({expression}) STORED"));
            object = object.attr("generated", expression);
        } else if !identity.is_empty() {
            let mode = if identity == "a" {
                "ALWAYS"
            } else {
                "BY DEFAULT"
            };
            ddl.push_str(&format!(" GENERATED {mode} AS IDENTITY"));
            if let Some(sequence) = sequence {
                ddl.push_str(&format!(" ({sequence})"));
            }
            object = object.attr("identity", mode);
        } else if let Some(default) = default {
            ddl.push_str(&format!(" DEFAULT {default}"));
            object = object.attr("default", default);
        }
        if not_null {
            ddl.push_str(" NOT NULL");
        }
        by_table.entry(table).or_default().push(ddl.clone());
        object.ddl = ddl;
        out.push(object);
    }
    for r in &tables {
        let name: String = r.get(0);
        let persistence: String = r.get(2);
        let is_partition: bool = r.get(3);
        let partition_key: Option<String> = r.get(4);
        let parent: Option<String> = r.get(5);
        let bound: Option<String> = r.get(6);
        let options: Option<String> = r.get::<_, Option<String>>(7).filter(|o| !o.is_empty());
        let unlogged = if persistence == "u" { "UNLOGGED " } else { "" };
        let columns = by_table.remove(&name).unwrap_or_default();
        let mut ddl = if is_partition {
            format!(
                "CREATE {unlogged}TABLE {} PARTITION OF {} {}",
                qualified(schema, &name),
                parent.clone().unwrap_or_default(),
                bound.unwrap_or_default()
            )
        } else {
            format!(
                "CREATE {unlogged}TABLE {} (\n  {}\n)",
                qualified(schema, &name),
                columns.join(",\n  ")
            )
        };
        let mut object = CatalogObject::new("table", name, None, "");
        if let Some(key) = partition_key {
            ddl.push_str(&format!(" PARTITION BY {key}"));
            object = object.attr("partition_key", key);
        }
        if let Some(parent) = parent {
            object = object.attr("partition_of", parent);
        }
        if !unlogged.is_empty() {
            object = object.attr("unlogged", "YES");
        }
        if let Some(options) = options {
            ddl.push_str(&format!(" WITH ({options})"));
            object = object.attr("options", options);
        }
        object.ddl = ddl;
        out.push(object);
    }
    Ok(())
}

async fn catalog_constraints(
    tx: &Transaction<'_>,
    schema: &str,
    out: &mut Vec<CatalogObject>,
) -> Result<(), String> {
    let found = rows(
        tx,
        &format!(
            "SELECT c.relname, con.conname, con.contype::text, pg_get_constraintdef(con.oid), \
                    CASE WHEN con.contype = 'f' AND rn.nspname = $1 THEN rc.relname END \
             FROM pg_constraint con \
             JOIN pg_class c ON c.oid = con.conrelid \
             JOIN pg_namespace n ON n.oid = c.relnamespace \
             LEFT JOIN pg_class rc ON rc.oid = con.confrelid \
             LEFT JOIN pg_namespace rn ON rn.oid = rc.relnamespace \
             WHERE n.nspname = $1 AND con.contype IN ('p', 'u', 'f', 'c', 'x') AND con.conislocal \
               AND con.conparentid = 0 AND c.relkind IN ('r', 'p') AND {} \
             ORDER BY c.relname, con.conname",
            not_extension("pg_class", "c.oid")
        ),
        schema,
    )
    .await?;
    for r in &found {
        let table: String = r.get(0);
        let name: String = r.get(1);
        let kind = match r.get::<_, String>(2).as_str() {
            "p" => "P",
            "u" => "U",
            "f" => "R",
            "x" => "X",
            _ => "C",
        };
        let definition: String = r.get(3);
        let references: Option<String> = r.get(4);
        let ddl = format!(
            "ALTER TABLE {} ADD CONSTRAINT {} {definition}",
            qualified(schema, &table),
            quote_ident(&name)
        );
        let mut object = CatalogObject::new("constraint", name, Some(table), ddl)
            .attr("kind", kind)
            .attr("definition", definition);
        if let Some(references) = references {
            object = object.attr("references", references);
        }
        out.push(object);
    }
    Ok(())
}

async fn catalog_indexes(
    tx: &Transaction<'_>,
    schema: &str,
    out: &mut Vec<CatalogObject>,
) -> Result<(), String> {
    let found = rows(
        tx,
        &format!(
            "SELECT t.relname, i.relname, pg_get_indexdef(i.oid), i.relkind::text \
             FROM pg_index x \
             JOIN pg_class i ON i.oid = x.indexrelid \
             JOIN pg_class t ON t.oid = x.indrelid \
             JOIN pg_namespace n ON n.oid = t.relnamespace \
             WHERE n.nspname = $1 AND t.relkind IN ('r', 'p', 'm') AND {} \
               AND NOT EXISTS (SELECT 1 FROM pg_constraint con WHERE con.conindid = x.indexrelid \
                               AND con.conrelid = x.indrelid AND con.contype IN ('p', 'u', 'x')) \
               AND NOT EXISTS (SELECT 1 FROM pg_inherits h WHERE h.inhrelid = x.indexrelid) \
             ORDER BY t.relname, i.relname",
            not_extension("pg_class", "t.oid")
        ),
        schema,
    )
    .await?;
    for r in &found {
        let table: String = r.get(0);
        let name: String = r.get(1);
        let mut ddl: String = r.get(2);
        if r.get::<_, String>(3) == "I" {
            ddl = ddl.replacen(" ON ONLY ", " ON ", 1);
        }
        out.push(CatalogObject::new("index", name, Some(table), ddl));
    }
    Ok(())
}

async fn catalog_views(
    tx: &Transaction<'_>,
    schema: &str,
    views: bool,
    materialized: bool,
    out: &mut Vec<CatalogObject>,
) -> Result<(), String> {
    let found = rows(
        tx,
        &format!(
            "SELECT c.relname, c.relkind::text, pg_get_viewdef(c.oid, true), array_to_string(c.reloptions, ', '), \
                    pg_get_userbyid(c.relowner) \
             FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace \
             WHERE n.nspname = $1 AND c.relkind IN ('v', 'm') AND {} \
             ORDER BY c.relname",
            not_extension("pg_class", "c.oid")
        ),
        schema,
    )
    .await?;
    for r in &found {
        let name: String = r.get(0);
        let kind: String = r.get(1);
        let definition: Option<String> = r.get(2);
        let options: Option<String> = r.get(3);
        let owner: String = r.get(4);
        let body = definition.unwrap_or_default();
        let body = body.trim().trim_end_matches(';').trim_end();
        if kind == "v" && views {
            let with = options
                .filter(|value| !value.is_empty())
                .map(|value| format!(" WITH ({value})"))
                .unwrap_or_default();
            let ddl = format!(
                "CREATE OR REPLACE VIEW {}{with} AS\n{body}",
                qualified(schema, &name)
            );
            out.push(CatalogObject::new("view", name, None, ddl).attr("owner", owner));
        } else if kind == "m" && materialized {
            let ddl = format!(
                "CREATE MATERIALIZED VIEW {} AS\n{body}",
                qualified(schema, &name)
            );
            out.push(CatalogObject::new("materialized_view", name, None, ddl).attr("owner", owner));
        }
    }
    Ok(())
}

async fn catalog_routines(
    tx: &Transaction<'_>,
    schema: &str,
    functions: bool,
    procedures: bool,
    out: &mut Vec<CatalogObject>,
) -> Result<(), String> {
    let found = rows(
        tx,
        &format!(
            "SELECT p.proname, pg_get_function_identity_arguments(p.oid), p.prokind::text, pg_get_functiondef(p.oid) \
             FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace \
             WHERE n.nspname = $1 AND p.prokind IN ('f', 'p') AND {} \
             ORDER BY p.proname, 2",
            not_extension("pg_proc", "p.oid")
        ),
        schema,
    )
    .await?;
    for r in &found {
        let name: String = r.get(0);
        let arguments: String = r.get(1);
        let kind = if r.get::<_, String>(2) == "p" {
            "procedure"
        } else {
            "function"
        };
        if (kind == "function" && !functions) || (kind == "procedure" && !procedures) {
            continue;
        }
        let ddl: String = r.get(3);
        out.push(
            CatalogObject::new(
                kind,
                format!("{name}({arguments})"),
                None,
                ddl.trim_end().to_string(),
            )
            .attr("routine", name)
            .attr("arguments", arguments),
        );
    }
    Ok(())
}

async fn catalog_triggers(
    tx: &Transaction<'_>,
    schema: &str,
    out: &mut Vec<CatalogObject>,
) -> Result<(), String> {
    let found = rows(
        tx,
        "SELECT c.relname, t.tgname, pg_get_triggerdef(t.oid, true), t.tgenabled::text \
         FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid JOIN pg_namespace n ON n.oid = c.relnamespace \
         WHERE n.nspname = $1 AND NOT t.tgisinternal AND t.tgparentid = 0 \
         ORDER BY c.relname, t.tgname",
        schema,
    )
    .await?;
    for r in &found {
        let table: String = r.get(0);
        let name: String = r.get(1);
        let ddl: String = r.get(2);
        let enabled: String = r.get(3);
        out.push(CatalogObject::new("trigger", name, Some(table), ddl).attr(
            "status",
            if enabled == "D" {
                "DISABLED"
            } else {
                "ENABLED"
            },
        ));
    }
    Ok(())
}

pub(super) fn policy_ddl(
    name: &str,
    target: &str,
    permissive: bool,
    command: &str,
    roles: &str,
    using: Option<&str>,
    check: Option<&str>,
) -> String {
    let command = match command {
        "r" => "SELECT",
        "a" => "INSERT",
        "w" => "UPDATE",
        "d" => "DELETE",
        _ => "ALL",
    };
    let mode = if permissive {
        "PERMISSIVE"
    } else {
        "RESTRICTIVE"
    };
    let mut ddl = format!(
        "CREATE POLICY {} ON {target} AS {mode} FOR {command} TO {roles}",
        quote_ident(name)
    );
    if let Some(using) = using {
        ddl.push_str(&format!(" USING ({using})"));
    }
    if let Some(check) = check {
        ddl.push_str(&format!(" WITH CHECK ({check})"));
    }
    ddl
}

async fn catalog_policies(
    tx: &Transaction<'_>,
    schema: &str,
    out: &mut Vec<CatalogObject>,
) -> Result<(), String> {
    let tables = rows(
        tx,
        &format!(
            "SELECT c.relname, c.relrowsecurity, c.relforcerowsecurity \
             FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace \
             WHERE n.nspname = $1 AND c.relkind IN ('r', 'p') \
               AND (c.relrowsecurity OR c.relforcerowsecurity) AND {} \
             ORDER BY c.relname",
            not_extension("pg_class", "c.oid")
        ),
        schema,
    )
    .await?;
    for r in &tables {
        let table: String = r.get(0);
        let target = qualified(schema, &table);
        for (on, kind, name) in [
            (r.get::<_, bool>(1), "enable", "ROW LEVEL SECURITY"),
            (r.get::<_, bool>(2), "force", "FORCE ROW LEVEL SECURITY"),
        ] {
            if on {
                let verb = if kind == "enable" { "ENABLE" } else { "FORCE" };
                out.push(
                    CatalogObject::new(
                        "policy",
                        name,
                        Some(table.clone()),
                        format!("ALTER TABLE {target} {verb} ROW LEVEL SECURITY"),
                    )
                    .attr("kind", kind),
                );
            }
        }
    }
    let policies = rows(
        tx,
        "SELECT c.relname, p.polname, p.polpermissive, p.polcmd::text, \
                (SELECT string_agg(role, ', ' ORDER BY role) FROM ( \
                   SELECT CASE WHEN u.r = 0 THEN 'PUBLIC' ELSE quote_ident(pg_get_userbyid(u.r)) END AS role \
                   FROM unnest(p.polroles) AS u(r)) roles), \
                pg_get_expr(p.polqual, p.polrelid), pg_get_expr(p.polwithcheck, p.polrelid) \
         FROM pg_policy p JOIN pg_class c ON c.oid = p.polrelid JOIN pg_namespace n ON n.oid = c.relnamespace \
         WHERE n.nspname = $1 ORDER BY c.relname, p.polname",
        schema,
    )
    .await?;
    for r in &policies {
        let table: String = r.get(0);
        let name: String = r.get(1);
        let roles: Option<String> = r.get(4);
        let using: Option<String> = r.get(5);
        let check: Option<String> = r.get(6);
        let ddl = policy_ddl(
            &name,
            &qualified(schema, &table),
            r.get(2),
            &r.get::<_, String>(3),
            roles.as_deref().unwrap_or("PUBLIC"),
            using.as_deref(),
            check.as_deref(),
        );
        out.push(CatalogObject::new("policy", name, Some(table), ddl));
    }
    Ok(())
}

async fn catalog_sequences(
    tx: &Transaction<'_>,
    schema: &str,
    out: &mut Vec<CatalogObject>,
) -> Result<(), String> {
    let found = rows(
        tx,
        "SELECT c.relname, format_type(s.seqtypid, NULL), s.seqstart::text, s.seqincrement::text, s.seqmin::text, \
                s.seqmax::text, s.seqcache::text, s.seqcycle, ps.last_value::text, t.relname, a.attname \
         FROM pg_sequence s \
         JOIN pg_class c ON c.oid = s.seqrelid \
         JOIN pg_namespace n ON n.oid = c.relnamespace \
         LEFT JOIN pg_sequences ps ON ps.schemaname = n.nspname AND ps.sequencename = c.relname \
         LEFT JOIN pg_depend d ON d.classid = 'pg_class'::regclass AND d.objid = c.oid AND d.deptype = 'a' \
                              AND d.refclassid = 'pg_class'::regclass \
         LEFT JOIN pg_class t ON t.oid = d.refobjid AND t.relnamespace = n.oid \
         LEFT JOIN pg_attribute a ON a.attrelid = t.oid AND a.attnum = d.refobjsubid \
         WHERE n.nspname = $1 AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_class'::regclass \
                                               AND d.objid = c.oid AND d.deptype IN ('i', 'e')) \
         ORDER BY c.relname",
        schema,
    )
    .await?;
    for r in &found {
        let name: String = r.get(0);
        let data_type: String = r.get(1);
        let start: String = r.get(2);
        let increment: String = r.get(3);
        let min: String = r.get(4);
        let max: String = r.get(5);
        let cache: String = r.get(6);
        let cycle = if r.get::<_, bool>(7) {
            "CYCLE"
        } else {
            "NO CYCLE"
        };
        let current: Option<String> = r.get(8);
        let ddl = format!(
            "CREATE SEQUENCE {} AS {data_type} INCREMENT BY {increment} MINVALUE {min} MAXVALUE {max} START WITH {start} CACHE {cache} {cycle}",
            qualified(schema, &name)
        );
        let owner: Option<String> = r.get(9);
        let column: Option<String> = r.get(10);
        let mut object =
            CatalogObject::new("sequence", name, owner.filter(|_| column.is_some()), ddl)
                .attr("type", data_type)
                .attr("start", start)
                .attr("increment", increment)
                .attr("min", min)
                .attr("max", max)
                .attr("cache", cache)
                .attr("cycle", cycle);
        if let Some(current) = current {
            object = object.attr("current", current);
        }
        if let (Some(column), Some(_)) = (column, &object.parent) {
            object = object.attr("owned_column", column);
        }
        out.push(object);
    }
    Ok(())
}

async fn catalog_types(
    tx: &Transaction<'_>,
    schema: &str,
    out: &mut Vec<CatalogObject>,
) -> Result<(), String> {
    let found = rows(
        tx,
        &format!(
            "SELECT t.typname, t.typtype::text, \
                    CASE WHEN t.typtype = 'e' THEN (SELECT array_to_json(array_agg(e.enumlabel ORDER BY e.enumsortorder))::text \
                                                   FROM pg_enum e WHERE e.enumtypid = t.oid) END, \
                    CASE t.typtype \
                      WHEN 'd' THEN format_type(t.typbasetype, t.typtypmod) \
                        || COALESCE(' DEFAULT ' || t.typdefault, '') \
                        || CASE WHEN t.typnotnull THEN ' NOT NULL' ELSE '' END \
                        || COALESCE((SELECT string_agg(' CONSTRAINT ' || quote_ident(con.conname) || ' ' || pg_get_constraintdef(con.oid), '' ORDER BY con.conname) \
                                     FROM pg_constraint con WHERE con.contypid = t.oid AND con.contype = 'c'), '') \
                      WHEN 'c' THEN (SELECT string_agg(quote_ident(a.attname) || ' ' || format_type(a.atttypid, a.atttypmod), ', ' ORDER BY a.attnum) \
                                     FROM pg_attribute a WHERE a.attrelid = t.typrelid AND a.attnum > 0 AND NOT a.attisdropped) \
                    END \
             FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace \
             WHERE n.nspname = $1 AND {} AND (t.typtype IN ('e', 'd') OR (t.typtype = 'c' AND EXISTS ( \
                   SELECT 1 FROM pg_class r WHERE r.oid = t.typrelid AND r.relkind = 'c'))) \
             ORDER BY t.typname",
            not_extension("pg_type", "t.oid")
        ),
        schema,
    )
    .await?;
    for r in &found {
        let name: String = r.get(0);
        let kind: String = r.get(1);
        let labels: Option<String> = r.get(2);
        let body: Option<String> = r.get(3);
        let target = qualified(schema, &name);
        let object = match kind.as_str() {
            "e" => {
                let labels = labels.unwrap_or_else(|| "[]".to_string());
                let values: Vec<String> = serde_json::from_str(&labels).unwrap_or_default();
                let list = values
                    .iter()
                    .map(|value| quote_literal(value))
                    .collect::<Vec<_>>()
                    .join(", ");
                CatalogObject::new(
                    "type",
                    name,
                    None,
                    format!("CREATE TYPE {target} AS ENUM ({list})"),
                )
                .attr("kind", "enum")
                .attr("labels", labels)
            }
            "d" => CatalogObject::new(
                "type",
                name,
                None,
                format!("CREATE DOMAIN {target} AS {}", body.unwrap_or_default()),
            )
            .attr("kind", "domain"),
            _ => CatalogObject::new(
                "type",
                name,
                None,
                format!("CREATE TYPE {target} AS ({})", body.unwrap_or_default()),
            )
            .attr("kind", "composite"),
        };
        out.push(object);
    }
    Ok(())
}

async fn catalog_comments(
    tx: &Transaction<'_>,
    schema: &str,
    out: &mut Vec<CatalogObject>,
) -> Result<(), String> {
    let found = rows(
        tx,
        &format!(
            "SELECT c.relname, a.attname, d.description, c.relkind::text \
             FROM pg_description d \
             JOIN pg_class c ON c.oid = d.objoid \
             JOIN pg_namespace n ON n.oid = c.relnamespace \
             LEFT JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum = d.objsubid AND d.objsubid > 0 \
             WHERE d.classoid = 'pg_class'::regclass AND n.nspname = $1 AND c.relkind IN ('r', 'p', 'v', 'm') \
               AND (d.objsubid = 0 OR a.attname IS NOT NULL) AND {} \
             ORDER BY c.relname, a.attname NULLS FIRST",
            not_extension("pg_class", "c.oid")
        ),
        schema,
    )
    .await?;
    for r in &found {
        let table: String = r.get(0);
        let column: Option<String> = r.get(1);
        let text: String = r.get(2);
        let relkind: String = r.get(3);
        let object = match column {
            Some(column) => CatalogObject::new(
                "comment",
                format!("{table}.{column}"),
                Some(table.clone()),
                format!(
                    "COMMENT ON COLUMN {}.{} IS {}",
                    qualified(schema, &table),
                    quote_ident(&column),
                    quote_literal(&text)
                ),
            ),
            None => CatalogObject::new(
                "comment",
                table.clone(),
                Some(table.clone()),
                format!(
                    "COMMENT ON {} {} IS {}",
                    relation_keyword(&relkind),
                    qualified(schema, &table),
                    quote_literal(&text)
                ),
            ),
        };
        out.push(object);
    }
    Ok(())
}

async fn catalog_grants(
    tx: &Transaction<'_>,
    schema: &str,
    out: &mut Vec<CatalogObject>,
) -> Result<(), String> {
    let found = rows(
        tx,
        &format!(
            "SELECT c.relname, c.relkind::text, \
                    CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee)::text END, \
                    a.privilege_type, a.is_grantable \
             FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace \
             CROSS JOIN LATERAL aclexplode(c.relacl) a \
             WHERE n.nspname = $1 AND c.relkind IN ('r', 'p', 'v', 'm', 'S') AND a.grantee <> c.relowner AND {} \
             ORDER BY 1, 3, 4",
            not_extension("pg_class", "c.oid")
        ),
        schema,
    )
    .await?;
    for r in &found {
        let object: String = r.get(0);
        let relkind: String = r.get(1);
        let grantee: String = r.get(2);
        let privilege: String = r.get(3);
        let grantable: bool = r.get(4);
        let keyword = if relkind == "S" { "SEQUENCE" } else { "TABLE" };
        let to = if grantee == "PUBLIC" {
            grantee.clone()
        } else {
            quote_ident(&grantee)
        };
        let ddl = format!(
            "GRANT {privilege} ON {keyword} {} TO {to}{}",
            qualified(schema, &object),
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
    Ok(())
}

#[cfg(test)]
mod tests {
    #[test]
    fn policy_ddl_keeps_mode_command_roles_and_expressions() {
        assert_eq!(
            super::policy_ddl("p_pos", "\"s\".\"item\"", true, "r", "PUBLIC", Some("price > 0"), None),
            "CREATE POLICY \"p_pos\" ON \"s\".\"item\" AS PERMISSIVE FOR SELECT TO PUBLIC USING (price > 0)"
        );
        assert_eq!(
            super::policy_ddl("Own", "t", false, "*", "a, \"B c\"", None, Some("true")),
            "CREATE POLICY \"Own\" ON t AS RESTRICTIVE FOR ALL TO a, \"B c\" WITH CHECK (true)"
        );
    }
}

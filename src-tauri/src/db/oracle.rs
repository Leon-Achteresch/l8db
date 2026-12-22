use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, AtomicU8, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

use async_trait::async_trait;
use oracle::sql_type::OracleType;
pub use oracle::Connection;
use oracle::{Connector, Row};
use tokio_util::sync::CancellationToken;

use super::column_metadata::ColumnMetadata;
use super::execution::Stuck;
use super::oracle_text_limit::oracle_text_limit;
use super::pool::{BlockingPool, PoolState, IDLE_CHECK_AFTER};
use super::server_output::ServerMessage;
use super::{
    create_table_ddl, rows_to_objects, where_clause, AddColumnRequest, AlterColumnRequest,
    ColumnInfo, CompileErrorInfo, CompileResult, ConstraintInfo, CreateTableRequest,
    DatabaseAdapter, DatabaseOverview, DependencyInfo, DetailedColumnInfo, ForeignKeyInfo,
    FunctionInfo, IndexInfo, InvalidCompileOutcome, InvalidObjectInfo, LockInfo, ObjectGrantInfo,
    ObjectTimes, PackageMemberInfo, ProxyUserInfo, QueryResult, SchedulerJobInfo, SchemaSize,
    SequenceInfo, SessionInfo, SynonymInfo, TableData, TableInfo, TriggerInfo,
};

pub struct OracleAdapter {
    user: String,
    password: String,
    connect_string: String,
    tcp: Option<(String, u16)>,
    pool_state: PoolState,
    key: String,
}

pub fn quote(ident: &str) -> String {
    format!("\"{}\"", ident.replace('"', "\"\""))
}

fn new_column_name(name: &str) -> String {
    let mut chars = name.chars();
    let plain = chars.next().is_some_and(|c| c.is_ascii_alphabetic())
        && chars.all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '$' | '#'));
    if plain {
        name.to_ascii_uppercase()
    } else {
        name.to_string()
    }
}

fn lit(value: &str) -> String {
    format!("'{}'", value.replace('\'', "''"))
}

fn requalify(sql: &str, from_schema: &str, to_schema: &str) -> String {
    super::requalify_schema_folding(sql, from_schema, to_schema, str::to_uppercase)
}

fn view_create_script(
    owner: &str,
    name: &str,
    columns: &[String],
    bequeath: Option<&str>,
    text: &str,
) -> String {
    let mut out = format!(
        "CREATE OR REPLACE FORCE VIEW {}.{}",
        quote(owner),
        quote(name)
    );
    if !columns.is_empty() {
        out.push_str("\n(\n  ");
        out.push_str(
            &columns
                .iter()
                .map(|c| quote(c))
                .collect::<Vec<_>>()
                .join(",\n  "),
        );
        out.push_str("\n)");
    }
    if let Some(b) = bequeath {
        out.push_str("\nBEQUEATH ");
        out.push_str(b);
    }
    out.push_str("\nAS\n");
    out.push_str(text.trim().trim_end_matches(';').trim_end());
    out.push(';');
    out
}

fn view_select_body(ddl: &str) -> &str {
    let bytes = ddl.as_bytes();
    let (mut depth, mut quoted, mut i) = (0usize, false, 0usize);
    while i < bytes.len() {
        match bytes[i] {
            b'"' => quoted = !quoted,
            b'(' if !quoted => depth += 1,
            b')' if !quoted => depth = depth.saturating_sub(1),
            b'A' | b'a' if !quoted && depth == 0 => {
                let at_start = i == 0 || bytes[i - 1].is_ascii_whitespace() || bytes[i - 1] == b')';
                let is_as = bytes
                    .get(i + 1)
                    .is_some_and(|c| c.eq_ignore_ascii_case(&b'S'));
                let ends = bytes
                    .get(i + 2)
                    .is_none_or(|c| c.is_ascii_whitespace() || *c == b'(');
                if at_start && is_as && ends {
                    return ddl[i + 2..].trim_start();
                }
            }
            _ => {}
        }
        i += 1;
    }
    ddl
}

fn push_script(
    out: &mut Vec<(String, String)>,
    owner: &str,
    name: String,
    kind: &str,
    source: &str,
) {
    let script = create_script(owner, &name, kind, source);
    match out.iter_mut().find(|(n, _)| *n == name) {
        Some((_, existing)) => {
            existing.push_str("\n/\n\n");
            existing.push_str(&script);
        }
        None => out.push((name, script)),
    }
}

fn create_script(owner: &str, name: &str, object_type: &str, source: &str) -> String {
    let mut rest = source.trim_start();
    for word in object_type.split_whitespace() {
        let Some(after) = rest
            .get(..word.len())
            .filter(|head| head.eq_ignore_ascii_case(word))
            .map(|_| rest[word.len()..].trim_start())
        else {
            return format!("CREATE OR REPLACE {source}");
        };
        rest = after;
    }
    let end = rest
        .find(|c: char| c.is_whitespace() || c == '(' || c == ';')
        .unwrap_or(rest.len());
    let head = &rest[..end];
    let is_name = head
        .rsplit('.')
        .next()
        .map(|n| n.trim_matches('"').eq_ignore_ascii_case(name))
        .unwrap_or(false);
    if !is_name {
        return format!("CREATE OR REPLACE {source}");
    }
    format!(
        "CREATE OR REPLACE {} {}.{}{}",
        object_type.to_uppercase(),
        quote(owner),
        quote(name),
        &rest[end..]
    )
}

fn connect_sync(user: &str, password: &str, connect_string: &str) -> Result<Connection, String> {
    if !user.is_empty() && password.is_empty() {
        return Err("Oracle-Passwort fehlt: Die Verbindung wurde ohne Passwort aufgebaut. Bitte Passwort erneut eingeben.".to_string());
    }
    let (user, privilege) = split_privilege(user);
    let mut connector = Connector::new(user, password, connect_string);
    if let Some(privilege) = privilege {
        connector.privilege(privilege);
    } else if user.eq_ignore_ascii_case("sys") {
        connector.privilege(oracle::Privilege::Sysdba);
    }
    let mut conn = connector.connect().map_err(|e| {
        with_hint(format!(
            "Oracle-Verbindung fehlgeschlagen: {}",
            error_text(&e)
        ))
    })?;
    conn.set_autocommit(true);
    let _ = conn.set_module(MODULE);
    conn.execute(NLS_SESSION, &[])
        .map_err(|e| format!("Oracle-Sitzungsformat fehlgeschlagen: {e}"))?;
    Ok(conn)
}

struct CompileMessage {
    line: String,
    position: String,
    error: bool,
    text: String,
}

fn is_follow_up(text: &str) -> bool {
    let text = text.trim_end();
    text.ends_with("tem ignored") || text.ends_with("ent ignored")
}

fn shown_messages(messages: &[CompileMessage]) -> Vec<&CompileMessage> {
    let shown: Vec<&CompileMessage> = messages.iter().filter(|m| !is_follow_up(&m.text)).collect();
    if shown.iter().any(|m| m.error) || !messages.iter().any(|m| m.error) {
        shown
    } else {
        messages.iter().collect()
    }
}

fn compile_details(messages: &[CompileMessage]) -> String {
    shown_messages(messages)
        .iter()
        .map(|m| format!("Zeile {}, Spalte {}: {}", m.line, m.position, m.text.trim()))
        .collect::<Vec<_>>()
        .join("\n")
}

fn error_text(e: &oracle::Error) -> String {
    let text = e.to_string();
    match text.strip_prefix("OCI Error: ") {
        Some(rest) => rest.to_string(),
        None => text,
    }
}

pub(super) fn map_err(e: oracle::Error) -> String {
    if let Some(kind) = unsupported_type(&e) {
        return format!("Oracle: Der Spaltentyp {kind} wird nicht unterstützt.");
    }
    with_hint(format!("Oracle: {}", error_text(&e)))
}

const HINTS: &[(&str, &str, &str)] = &[
    ("ORA-12154", "TNS-Alias unbekannt", "Der TNS-Alias ist unbekannt. TNS_ADMIN und tnsnames.ora prüfen oder Host:Port/Service direkt angeben."),
    ("ORA-12514", "Service unbekannt", "Der Listener kennt diesen Service nicht. Service-Namen prüfen; bei Multitenant ist es meist der PDB-Service (z. B. FREEPDB1 statt FREE)."),
    ("ORA-12505", "SID unbekannt", "Der Listener kennt diese SID nicht. Den Service-Namen statt der SID verwenden oder ?sid= prüfen."),
    ("ORA-12541", "Kein Listener", "Auf Host und Port läuft kein Listener. Port (Standard 1521), Listener-Status und Firewall prüfen."),
    ("ORA-12170", "Zeitüberschreitung", "Zeitüberschreitung beim Verbinden. Host, VPN, Firewall oder SSH-Tunnel prüfen."),
    ("ORA-12535", "Zeitüberschreitung", "Zeitüberschreitung beim Verbinden. Host, VPN, Firewall oder SSH-Tunnel prüfen."),
    ("ORA-01017", "Anmeldung fehlgeschlagen", "Benutzername oder Passwort ist falsch. Passwörter unterscheiden Groß- und Kleinschreibung; Benutzernamen mit Kleinbuchstaben in Anführungszeichen angeben (\"name\"); für Proxy-Logins Benutzer[Zielschema] verwenden."),
    ("ORA-28000", "Konto gesperrt", "Das Konto ist gesperrt. Ein DBA kann es mit ALTER USER <name> ACCOUNT UNLOCK entsperren."),
    ("ORA-28001", "Passwort abgelaufen", "Das Passwort ist abgelaufen. Ein DBA kann es mit ALTER USER <name> IDENTIFIED BY <neues Passwort> zurücksetzen."),
    ("ORA-03113", "Verbindung abgerissen", "Die Verbindung zum Server ist abgerissen (Netzwerk, Neustart oder Idle-Timeout). l8db baut die Sitzung beim nächsten Aufruf neu auf."),
    ("ORA-03114", "Verbindung abgerissen", "Die Verbindung zum Server ist abgerissen (Netzwerk, Neustart oder Idle-Timeout). l8db baut die Sitzung beim nächsten Aufruf neu auf."),
    ("ORA-04021", "Objekt gesperrt", "Das Objekt wird gerade von einer anderen Sitzung ausgeführt oder ist gesperrt. Unter Sitzungen & Locks prüfen, wer es benutzt."),
    ("ORA-01031", "Rechte fehlen", "Dafür fehlen Rechte. Welche Rechte die Verbindung hat, zeigt Sitzungen & Locks → Verbindung."),
    ("ORA-00942", "Tabelle oder View fehlt", "Tabelle oder View fehlt oder ist nicht freigegeben. Ohne Anführungszeichen schreibt Oracle Namen groß."),
    ("ORA-00904", "Spalte unbekannt", "Spalte oder Bezeichner unbekannt. Ohne Anführungszeichen schreibt Oracle Namen groß."),
    ("ORA-00900", "Anweisung unbekannt", "Oracle erkennt die Anweisung nicht. Das erste Wort prüfen."),
    ("ORA-00001", "Schlüssel verletzt", "Der Wert verletzt einen Primär- oder Eindeutigkeitsschlüssel."),
    ("ORA-01008", "Bindwert fehlt", "Für eine Bindvariable (:name) fehlt der Wert. In der CLI den Wert direkt ins SQL schreiben."),
    ("ORA-01843", "Datum nicht lesbar", "Das Datum passt nicht zum Format der Verbindung. Immer eindeutig ist DATE '2026-12-24'."),
    ("ORA-01861", "Datum nicht lesbar", "Das Datum passt nicht zum Format der Verbindung. Immer eindeutig ist DATE '2026-12-24'."),
    ("ORA-01830", "Datum nicht lesbar", "Hinter dem Datum steht mehr, als das Format erwartet. Immer eindeutig ist DATE '2026-12-24' oder TIMESTAMP '2026-12-24 09:14:00'."),
    ("ORA-01722", "Keine Zahl", "Ein Text lässt sich nicht als Zahl lesen. Zahlen ohne Anführungszeichen und mit Punkt schreiben, z. B. 1.5."),
    ("ORA-22913", "Speicherklausel fehlt", "Für die Nested-Table-Spalte fehlt NESTED TABLE … STORE AS."),
    ("DPI-1047", "Instant Client fehlt", "Der Oracle Instant Client fehlt oder passt nicht zur Architektur. Unter Treiber analysiert und repariert l8db das."),
];

fn with_hint(message: String) -> String {
    match HINTS.iter().find(|(code, _, _)| message.contains(code)) {
        Some((_, title, hint)) => match message.strip_prefix("Oracle: ") {
            Some(raw) => format!("{title}: {raw}\nHinweis: {hint}"),
            None => format!("{message}\nHinweis: {hint}"),
        },
        None => message,
    }
}

fn split_privilege(user: &str) -> (&str, Option<oracle::Privilege>) {
    use oracle::Privilege::*;
    let upper = user.to_ascii_uppercase();
    for (suffix, privilege) in [
        (" AS SYSDBA", Sysdba),
        (" AS SYSOPER", Sysoper),
        (" AS SYSBACKUP", Sysbackup),
        (" AS SYSDG", Sysdg),
        (" AS SYSKM", Syskm),
        (" AS SYSASM", Sysasm),
    ] {
        if upper.ends_with(suffix) {
            return (
                user[..user.len() - suffix.len()].trim_end(),
                Some(privilege),
            );
        }
    }
    (user, None)
}

fn legacy_paging(c: &Connection) -> bool {
    c.server_version().is_ok_and(|(v, _)| v.major() < 12)
}

fn page_sql(select: &str, offset: i64, limit: i64, legacy: bool) -> String {
    if legacy {
        format!(
            "SELECT * FROM (SELECT l8db_q.*, ROWNUM l8db_rn FROM ({select}) l8db_q WHERE ROWNUM <= {}) WHERE l8db_rn > {offset}",
            offset + limit
        )
    } else {
        format!("{select} OFFSET {offset} ROWS FETCH NEXT {limit} ROWS ONLY")
    }
}

fn browse_page_sql(
    target: &str,
    predicate: &str,
    sort: &str,
    rowid: bool,
    offset: i64,
    limit: i64,
    legacy: bool,
) -> String {
    if !legacy
        && rowid
        && predicate.is_empty()
        && !sort.is_empty()
        && offset >= 4096
        && (1..=1000).contains(&limit)
    {
        let ids = page_sql(
            &format!("SELECT t.ROWID AS rid FROM {target} t{sort}"),
            offset,
            limit,
            false,
        );
        return format!(
            "SELECT {ROWID_SELECT} FROM (SELECT rid FROM ({ids}) WHERE ROWNUM <= {limit}) page JOIN {target} t ON t.ROWID = page.rid{sort}"
        );
    }
    let projection = if rowid { ROWID_SELECT } else { "t.*" };
    page_sql(
        &format!("SELECT {projection} FROM {target} t{predicate}{sort}"),
        offset,
        limit,
        legacy,
    )
}

fn drop_page_column(legacy: bool, cols: &mut Vec<String>, rows: &mut [Vec<serde_json::Value>]) {
    if legacy {
        cols.pop();
        rows.iter_mut().for_each(|row| {
            row.pop();
        });
    }
}

fn map_sql_err(e: oracle::Error, sql: &str) -> String {
    let offset = e.db_error().map_or(0, |db| db.offset() as usize);
    let message = map_err(e);
    if offset == 0 || offset > sql.len() || !sql.is_char_boundary(offset) {
        return message;
    }
    format!("{message}\nPosition: {}", sql_position(&sql[..offset]))
}

fn sql_position(before: &str) -> String {
    let position = before.chars().count() + 1;
    match before.rsplit_once('\n') {
        None => position.to_string(),
        Some((_, last)) => format!(
            "{position} (Zeile {}, Spalte {})",
            before.matches('\n').count() + 1,
            last.chars().count() + 1
        ),
    }
}

fn invalid_object(message: &str) -> Option<(String, String, String)> {
    let rest = &message[message.find("ORA-04063: ")? + "ORA-04063: ".len()..];
    let (kind, rest) = rest.split_once(" \"")?;
    let (object, _) = rest.split_once('"')?;
    let (owner, name) = object.split_once('.')?;
    Some((
        owner.to_string(),
        name.to_string(),
        kind.trim().to_ascii_uppercase(),
    ))
}

fn explain_invalid(c: &Connection, message: String) -> String {
    let Some((owner, name, kind)) = invalid_object(&message) else {
        return message;
    };
    let rows = fetch(
        c,
        &format!(
            "SELECT line, position, attribute, text FROM all_errors WHERE owner = {} AND name = {} AND type = {} ORDER BY sequence",
            lit(&owner),
            lit(&name),
            lit(&kind)
        ),
    )
    .unwrap_or_default();
    let rows: Vec<CompileMessage> = rows
        .iter()
        .map(|r| CompileMessage {
            line: s(r, 0),
            position: s(r, 1),
            error: s(r, 2) == "ERROR",
            text: s(r, 3),
        })
        .collect();
    if rows.is_empty() {
        return message;
    }
    format!(
        "{message}\nKompilierfehler in {kind} {owner}.{name}:\n{}",
        compile_details(&rows)
    )
}

fn check_compile(c: &Connection, sql: &str, warnings: bool) -> Result<Option<String>, String> {
    let flagged = c.last_warning().and_then(|w| w.oci_code()) == Some(24344);
    if !flagged && !warnings {
        return Ok(None);
    }
    let Some((owner, name, kind)) = sql::created_object(sql) else {
        if !flagged {
            return Ok(None);
        }
        return Err("Oracle: ORA-24344: Objekt wurde mit Kompilierfehlern erstellt".to_string());
    };
    let owner = owner.map_or_else(
        || "SYS_CONTEXT('USERENV', 'CURRENT_SCHEMA')".to_string(),
        |o| lit(&o),
    );
    let rows = fetch(
        c,
        &format!(
            "SELECT line, position, attribute, text FROM all_errors WHERE owner = {owner} AND name = {} AND type = {} ORDER BY sequence",
            lit(&name),
            lit(&kind)
        ),
    )?;
    let rows: Vec<CompileMessage> = rows
        .iter()
        .map(|r| CompileMessage {
            line: s(r, 0),
            position: s(r, 1),
            error: s(r, 2) == "ERROR",
            text: s(r, 3),
        })
        .collect();
    if !rows.iter().any(|m| m.error) {
        return Ok((!rows.is_empty()).then(|| {
            format!(
                "{kind} {name} wurde mit Warnungen kompiliert\n{}",
                compile_details(&rows)
            )
        }));
    }
    if !flagged {
        return Ok(None);
    }
    let details = compile_details(&rows);
    Err(format!(
        "Oracle: ORA-24344: {kind} {name} wurde mit Kompilierfehlern erstellt\n{details}"
    ))
}

const PARSE_ONLY: &str = "DECLARE c INTEGER := DBMS_SQL.OPEN_CURSOR; BEGIN BEGIN DBMS_SQL.PARSE(c, :1, DBMS_SQL.NATIVE); EXCEPTION WHEN OTHERS THEN :2 := SQLERRM; :3 := DBMS_SQL.LAST_ERROR_POSITION; END; DBMS_SQL.CLOSE_CURSOR(c); END;";

fn parse_only(c: &Connection, statement: &str) -> Result<(), String> {
    let word = sql::first_word(statement);
    match word.as_str() {
        "SELECT" | "WITH" | "(" | "INSERT" | "UPDATE" | "DELETE" | "MERGE" | "BEGIN"
        | "DECLARE" | "CALL" => {}
        "COMMIT" | "ROLLBACK" | "SAVEPOINT" | "SET" => return Ok(()),
        _ => {
            return Err(format!(
                "Oracle kann {word}-Anweisungen nicht prüfen, ohne sie auszuführen. Prüfbar sind Abfragen, DML, PL/SQL-Blöcke, DROP, ALTER TABLE ADD/MODIFY/DROP, ALTER SEQUENCE sowie CREATE VIEW/FUNCTION/PROCEDURE/PACKAGE/TYPE/SEQUENCE/TABLE/SYNONYM."
            ))
        }
    }
    let text = (0..=64)
        .find_map(|count| sql::bind_statement(statement, count).ok())
        .map_or_else(|| statement.to_string(), |(bound, _)| bound);
    let mut stmt = c.statement(PARSE_ONLY).build().map_err(map_err)?;
    stmt.execute(&[&text, &OracleType::Varchar2(4000), &OracleType::Int64])
        .map_err(map_err)?;
    let message: Option<String> = stmt.bind_value(2).map_err(map_err)?;
    let Some(message) = message else {
        return Ok(());
    };
    let offset: Option<i64> = stmt.bind_value(3).map_err(map_err)?;
    let offset = offset.unwrap_or(0).max(0) as usize;
    if offset == 0 || offset > text.len() || !text.is_char_boundary(offset) {
        return Err(format!("Oracle: {message}"));
    }
    Err(format!(
        "Oracle: {message}\nPosition: {}",
        sql_position(&text[..offset])
    ))
}

fn plan_statement(
    c: &Connection,
    statement: &str,
    plan: &mut Vec<sql::TempObject>,
) -> Result<(), String> {
    if let Some((owner, name, kind)) = sql::drop_target(statement) {
        let owner = owner.as_ref().map_or_else(
            || "SYS_CONTEXT('USERENV', 'CURRENT_SCHEMA')".to_string(),
            |o| lit(o),
        );
        let found = fetch(
            c,
            &format!(
                "SELECT 1 FROM all_objects WHERE owner = {owner} AND object_name = {} AND object_type = {}",
                lit(&name),
                lit(&kind)
            ),
        )?;
        return if found.is_empty() {
            Err(format!("Oracle: {kind} {name} existiert nicht."))
        } else {
            Ok(())
        };
    }
    let Some(temp) = sql::temp_object(statement) else {
        return parse_only(c, statement);
    };
    let base = temp.kind.trim_end_matches(" BODY").to_string();
    let has_spec = plan
        .iter()
        .any(|p| p.kind == base && p.target() == temp.target());
    if temp.kind.ends_with(" BODY") && !has_spec {
        let owner = temp.owner.as_ref().map_or_else(
            || "SYS_CONTEXT('USERENV', 'CURRENT_SCHEMA')".to_string(),
            |o| lit(o),
        );
        let source: String = fetch(
            c,
            &format!(
                "SELECT text FROM all_source WHERE owner = {owner} AND name = {} AND type = {} ORDER BY line",
                lit(&temp.name),
                lit(&base)
            ),
        )?
        .iter()
        .map(|r| s(r, 0))
        .collect();
        if source.is_empty() {
            return Err(format!(
                "Prüfen nicht möglich: Spezifikation von {} nicht gefunden.",
                temp.name
            ));
        }
        let script = match &temp.owner {
            Some(o) => create_script(o, &temp.name, &base, &source),
            None => format!("CREATE OR REPLACE {source}"),
        };
        let mut spec = sql::temp_object(&prepare(&script))
            .ok_or_else(|| "Prüfen nicht möglich: Spezifikation nicht lesbar".to_string())?;
        spec.kind = format!("{base} (gespeicherte Spezifikation)");
        plan.push(spec);
    }
    plan.push(temp);
    Ok(())
}

const TEMP_BLOCK_HEAD: &str = "DECLARE
  o CLOB;
  PROCEDURE note(i PLS_INTEGER, l NUMBER, p NUMBER, t VARCHAR2) IS
  BEGIN
    o := o || i || CHR(31) || l || CHR(31) || p || CHR(31) || t || CHR(30);
  END;
  PROCEDURE rm(stmt VARCHAR2, quiet BOOLEAN) IS
  BEGIN
    EXECUTE IMMEDIATE stmt;
  EXCEPTION WHEN OTHERS THEN
    IF SQLCODE NOT IN (-4043, -942) AND NOT quiet THEN note(-1, 0, 0, stmt || ': ' || SQLERRM); END IF;
  END;
  PROCEDURE mk(i PLS_INTEGER, stmt CLOB, own VARCHAR2, nam VARCHAR2, typ VARCHAR2) IS
  BEGIN
    BEGIN
      EXECUTE IMMEDIATE stmt;
    EXCEPTION WHEN OTHERS THEN
      IF SQLCODE <> -24344 THEN note(i, 0, 0, SQLERRM); END IF;
    END;
    FOR e IN (SELECT line, position, text FROM all_errors
              WHERE owner = NVL(own, SYS_CONTEXT('USERENV', 'CURRENT_SCHEMA'))
                AND name = nam AND type = typ AND attribute = 'ERROR' ORDER BY sequence) LOOP
      note(i, e.line, e.position, e.text);
    END LOOP;
  END;
";

fn run_temps(c: &Connection, plan: &[sql::TempObject]) -> Result<(), String> {
    if plan.is_empty() {
        return Ok(());
    }
    let mut map: Vec<(String, String)> = Vec::new();
    for temp in plan.iter().filter(|t| t.kind.starts_with("PACKAGE")) {
        if map.iter().any(|(from, _)| *from == temp.name) {
            continue;
        }
        let owner = temp.owner.as_ref().map_or_else(
            || "SYS_CONTEXT('USERENV', 'CURRENT_SCHEMA')".to_string(),
            |o| lit(o),
        );
        let name = lit(&temp.name);
        let shadowed = !fetch(
            c,
            &format!(
                "SELECT 1 FROM all_objects WHERE owner IN ({owner}, 'PUBLIC') AND object_name = {name} AND object_type IN ('TABLE', 'VIEW', 'SYNONYM', 'MATERIALIZED VIEW') UNION ALL SELECT 1 FROM all_users WHERE username = {name}"
            ),
        )?
        .is_empty();
        if !shadowed {
            map.push((temp.name.clone(), temp.temp_name.clone()));
        }
    }
    let statements: Vec<String> = plan
        .iter()
        .map(|t| sql::rewrite_qualifiers(&t.sql, &map))
        .collect();
    let mut drops: Vec<String> = Vec::new();
    let mut owners: Vec<String> = vec!["SYS_CONTEXT('USERENV', 'CURRENT_SCHEMA')".to_string()];
    for temp in plan {
        let kind = temp.kind.split([' ', '(']).next().unwrap_or_default();
        let purge = if kind == "TABLE" { " PURGE" } else { "" };
        let drop = lit(&format!("DROP {kind} {}{purge}", temp.target()));
        if !drops.contains(&drop) {
            drops.push(drop);
        }
        if let Some(owner) = temp.owner.as_ref().map(|o| lit(o)) {
            if !owners.contains(&owner) {
                owners.push(owner);
            }
        }
    }
    let cleanup: String = drops
        .iter()
        .rev()
        .map(|drop| format!("    rm({drop}, FALSE);\n"))
        .collect();
    let creates: String = plan
        .iter()
        .enumerate()
        .map(|(i, temp)| {
            let kind = temp.kind.split(" (").next().unwrap_or_default();
            format!(
                "    mk({i}, :s{i}, {}, {}, {});\n",
                temp.owner.as_ref().map_or("NULL".to_string(), |o| lit(o)),
                lit(&temp.temp_name),
                lit(kind)
            )
        })
        .collect();
    let block = format!(
        "{TEMP_BLOCK_HEAD}  PROCEDURE cleanup IS
  BEGIN
{cleanup}  END;
BEGIN
  FOR x IN (SELECT owner, object_name, object_type FROM all_objects
            WHERE owner IN ({}) AND object_name LIKE '%\\_L8DB\\_TEMP' ESCAPE '\\'
              AND object_type IN ('VIEW', 'FUNCTION', 'PROCEDURE', 'PACKAGE', 'TYPE', 'SEQUENCE', 'SYNONYM')
              AND last_ddl_time < SYSDATE - 10 / 1440) LOOP
    rm('DROP ' || x.object_type || ' \"' || x.owner || '\".\"' || x.object_name || '\"', TRUE);
  END LOOP;
  cleanup;
  o := NULL;
  BEGIN
{creates}  EXCEPTION WHEN OTHERS THEN
    cleanup;
    RAISE;
  END;
  cleanup;
  :result := o;
END;",
        owners.join(", ")
    );
    let mut stmt = c.statement(&block).build().map_err(map_err)?;
    for (i, statement) in statements.iter().enumerate() {
        stmt.bind(format!("s{i}").as_str(), statement)
            .map_err(map_err)?;
    }
    stmt.bind("result", &OracleType::CLOB).map_err(map_err)?;
    stmt.execute(&[]).map_err(map_err)?;
    let output: Option<String> = stmt.bind_value("result").map_err(map_err)?;
    let mut messages: Vec<String> = Vec::new();
    let mut last = None;
    for record in output.unwrap_or_default().split('\u{1e}') {
        let fields: Vec<&str> = record.splitn(4, '\u{1f}').collect();
        let [index, line, position, text] = fields[..] else {
            continue;
        };
        let text = text.trim();
        let Some(temp) = index.parse::<usize>().ok().and_then(|i| plan.get(i)) else {
            messages.push(format!(
                "Temporäres Prüfobjekt konnte nicht gelöscht werden, bitte manuell entfernen: {text}"
            ));
            continue;
        };
        if last != Some(index) {
            last = Some(index);
            messages.push(format!(
                "Oracle: {} {} enthält Fehler",
                temp.kind, temp.name
            ));
        }
        let text = plan
            .iter()
            .fold(text.to_string(), |t, p| t.replace(&p.temp_name, &p.name));
        messages.push(if line == "0" {
            text
        } else {
            format!("Zeile {line}, Spalte {position}: {text}")
        });
    }
    if messages.is_empty() {
        Ok(())
    } else {
        Err(messages.join("\n"))
    }
}

fn check_alter_tables(c: &Connection, alters: &[(String, sql::AlterTable)]) -> Result<(), String> {
    let mut messages = Vec::new();
    let mut checked: Vec<(Option<String>, String)> = Vec::new();
    for (_, table) in alters {
        let key = (table.owner.clone(), table.name.clone());
        if checked.contains(&key) {
            continue;
        }
        checked.push(key);
        let temp = quote(&table.temp_name);
        let drop = format!("DROP TABLE {temp} PURGE");
        if let Ok(rows) = fetch(c, &format!("SELECT 1 FROM {temp} WHERE ROWNUM = 1")) {
            if !rows.is_empty() {
                return Err(format!(
                    "Prüfen nicht möglich: Die Tabelle {} existiert bereits und enthält Daten.",
                    table.temp_name
                ));
            }
            c.execute(&drop, &[]).map_err(map_err)?;
        }
        let real = match &table.owner {
            Some(owner) => format!("{}.{}", quote(owner), quote(&table.name)),
            None => quote(&table.name),
        };
        c.execute(
            &format!("CREATE TABLE {temp} AS SELECT * FROM {real} WHERE 1 = 0"),
            &[],
        )
        .map_err(|e| {
            format!(
                "Prüfen nicht möglich: Prüfkopie von {} konnte nicht angelegt werden.\n{e}",
                table.name
            )
        })?;
        let same = alters
            .iter()
            .filter(|(_, a)| a.owner == table.owner && a.name == table.name);
        let result = check_alter_table(c, table, &real, same);
        if let Err(e) = c.execute(&drop, &[]) {
            messages.push(format!(
                "Temporäres Prüfobjekt {} konnte nicht gelöscht werden, bitte manuell entfernen: {e}",
                table.temp_name
            ));
        }
        if let Err(e) = result {
            messages.push(e);
        }
    }
    if messages.is_empty() {
        Ok(())
    } else {
        Err(messages.join("\n"))
    }
}

fn check_alter_sequences(
    c: &Connection,
    alters: &[(String, sql::AlterTable)],
) -> Result<(), String> {
    for (statement, seq) in alters {
        let owner = seq.owner.as_ref().map_or_else(
            || "SYS_CONTEXT('USERENV', 'CURRENT_SCHEMA')".to_string(),
            |o| lit(o),
        );
        let rows = fetch(
            c,
            &format!(
                "SELECT TO_CHAR(last_number), TO_CHAR(increment_by), TO_CHAR(min_value), TO_CHAR(max_value), cycle_flag \
                 FROM all_sequences WHERE sequence_owner = {owner} AND sequence_name = {}",
                lit(&seq.name)
            ),
        )?;
        let Some(r) = rows.first() else {
            return Err(format!("Oracle: SEQUENCE {} existiert nicht.", seq.name));
        };
        let temp = quote(&seq.temp_name);
        let drop = format!("DROP SEQUENCE {temp}");
        let _ = c.execute(&drop, &[]);
        c.execute(
            &format!(
                "CREATE SEQUENCE {temp} START WITH {} INCREMENT BY {} MINVALUE {} MAXVALUE {} {} NOCACHE",
                s(r, 0),
                s(r, 1),
                s(r, 2),
                s(r, 3),
                if s(r, 4) == "Y" { "CYCLE" } else { "NOCYCLE" }
            ),
            &[],
        )
        .map_err(|e| {
            format!(
                "Prüfen nicht möglich: Prüfkopie von {} konnte nicht angelegt werden.\n{e}",
                seq.name
            )
        })?;
        let result = c.execute(&seq.on_temp(statement), &[]).map_err(|e| {
            format!(
                "Oracle: ALTER SEQUENCE {} enthält Fehler\n{}",
                seq.name,
                e.to_string().replace(&seq.temp_name, &seq.name)
            )
        });
        c.execute(&drop, &[]).map_err(|e| {
            format!(
                "Temporäres Prüfobjekt {} konnte nicht gelöscht werden, bitte manuell entfernen: {e}",
                seq.temp_name
            )
        })?;
        result?;
    }
    Ok(())
}

fn check_alter_table<'a>(
    c: &Connection,
    table: &sql::AlterTable,
    real: &str,
    statements: impl Iterator<Item = &'a (String, sql::AlterTable)>,
) -> Result<(), String> {
    for (statement, alter) in statements {
        c.execute(&alter.on_temp(statement), &[]).map_err(|e| {
            format!(
                "Oracle: ALTER TABLE {} enthält Fehler\n{}",
                table.name,
                e.to_string().replace(&table.temp_name, &table.name)
            )
        })?;
    }
    let owner = table.owner.as_ref().map_or_else(
        || "SYS_CONTEXT('USERENV', 'CURRENT_SCHEMA')".to_string(),
        |o| lit(o),
    );
    let columns = fetch(
        c,
        &format!(
            "SELECT t.column_name, t.nullable, r.nullable, NVL(t.default_length, 0), r.column_name, \
             t.data_type, r.data_type, t.char_length, r.char_length, t.char_used, \
             NVL(t.data_precision, 39), NVL(r.data_precision, 39), NVL(t.data_scale, 130), NVL(r.data_scale, 130) \
             FROM all_tab_columns t LEFT JOIN all_tab_columns r \
             ON r.owner = {owner} AND r.table_name = {} AND r.column_name = t.column_name \
             WHERE t.owner = SYS_CONTEXT('USERENV', 'CURRENT_SCHEMA') AND t.table_name = {} ORDER BY t.column_id",
            lit(&table.name),
            lit(&table.temp_name)
        ),
    )?;
    let exists = |condition: String| -> Result<bool, String> {
        Ok(!fetch(
            c,
            &format!("SELECT 1 FROM {real} WHERE {condition} AND ROWNUM = 1"),
        )?
        .is_empty())
    };
    let chars = ["CHAR", "VARCHAR2", "NCHAR", "NVARCHAR2"];
    let mut messages = Vec::new();
    for r in &columns {
        let name = s(r, 0);
        let column = quote(&name);
        if s(r, 4).is_empty() {
            if s(r, 1) == "N" && i(r, 3) == 0 && exists("1 = 1".to_string())? {
                messages.push(format!(
                    "Neue Spalte {name} ist NOT NULL ohne DEFAULT, die Tabelle enthält aber bereits Zeilen."
                ));
            }
            continue;
        }
        if s(r, 1) == "N" && s(r, 2) == "Y" && exists(format!("{column} IS NULL"))? {
            messages.push(format!(
                "Spalte {name} enthält NULL-Werte, NOT NULL ist so nicht möglich."
            ));
        }
        let (new_type, old_type) = (s(r, 5), s(r, 6));
        if chars.contains(&new_type.as_str())
            && chars.contains(&old_type.as_str())
            && i(r, 7) < i(r, 8)
        {
            let length = if s(r, 9) == "B" { "LENGTHB" } else { "LENGTH" };
            if exists(format!("{length}({column}) > {}", i(r, 7)))? {
                messages.push(format!(
                    "Spalte {name} enthält Werte, die länger als {} sind.",
                    i(r, 7)
                ));
            }
        }
        if new_type == "NUMBER"
            && old_type == "NUMBER"
            && (i(r, 10) < i(r, 11) || i(r, 12) < i(r, 13))
            && exists(format!("{column} IS NOT NULL"))?
        {
            messages.push(format!(
                "Spalte {name} enthält Daten; Oracle verringert Genauigkeit oder Nachkommastellen nur bei leerer Spalte."
            ));
        }
    }
    if messages.is_empty() {
        Ok(())
    } else {
        Err(format!(
            "Oracle: ALTER TABLE {} scheitert an vorhandenen Daten\n{}",
            table.name,
            messages.join("\n")
        ))
    }
}

fn order_column<'a>(columns: &'a [String], wanted: &str) -> Option<&'a str> {
    if let Some(exact) = columns.iter().find(|c| *c == wanted) {
        return Some(exact);
    }
    let mut folded = columns.iter().filter(|c| c.eq_ignore_ascii_case(wanted));
    match (folded.next(), folded.next()) {
        (Some(one), None) => Some(one),
        _ => columns
            .iter()
            .find(|c| **c == wanted.to_uppercase())
            .map(String::as_str),
    }
}

const TABLE_SCRIPT: &str = "DECLARE \
  not_found EXCEPTION; PRAGMA EXCEPTION_INIT(not_found, -31608); \
  o VARCHAR2(128) := :owner; n VARCHAR2(128) := :name; r CLOB; \
  ws CONSTANT VARCHAR2(4) := ' ' || CHR(9) || CHR(10) || CHR(13); \
  PROCEDURE add(piece CLOB) IS BEGIN r := r || CHR(10) || LTRIM(RTRIM(piece, ws), ws) || CHR(10); END; \
  PROCEDURE dependent(kind VARCHAR2) IS BEGIN add(DBMS_METADATA.GET_DEPENDENT_DDL(kind, n, o)); EXCEPTION WHEN not_found THEN NULL; END; \
BEGIN \
  DBMS_METADATA.SET_TRANSFORM_PARAM(DBMS_METADATA.SESSION_TRANSFORM, 'SQLTERMINATOR', TRUE); \
  BEGIN \
    SELECT LTRIM(RTRIM(DBMS_METADATA.GET_DDL(CASE WHEN EXISTS (SELECT 1 FROM all_mviews WHERE owner = o AND mview_name = n) THEN 'MATERIALIZED_VIEW' ELSE 'TABLE' END, n, o), ws), ws) || CHR(10) INTO r FROM dual; \
    FOR i IN (SELECT DBMS_METADATA.GET_DDL('INDEX', i.index_name, i.owner) ddl FROM all_indexes i \
              WHERE i.table_owner = o AND i.table_name = n AND i.index_type <> 'LOB' \
              AND NOT EXISTS (SELECT 1 FROM all_constraints c WHERE c.owner = i.table_owner AND c.table_name = i.table_name AND c.index_name = i.index_name) \
              ORDER BY i.index_name) LOOP add(i.ddl); END LOOP; \
    dependent('COMMENT'); dependent('TRIGGER'); dependent('OBJECT_GRANT'); \
  EXCEPTION WHEN OTHERS THEN \
    DBMS_METADATA.SET_TRANSFORM_PARAM(DBMS_METADATA.SESSION_TRANSFORM, 'DEFAULT', TRUE); :text := NULL; :ddl := NULL; RAISE; \
  END; \
  DBMS_METADATA.SET_TRANSFORM_PARAM(DBMS_METADATA.SESSION_TRANSFORM, 'DEFAULT', TRUE); \
  IF DBMS_LOB.GETLENGTH(r) <= 8000 THEN :text := r; :ddl := NULL; ELSE :text := NULL; :ddl := r; END IF; \
END;";

fn table_script(c: &Connection, owner: &str, name: &str) -> Result<String, String> {
    super::sql_log::logged(
        "execute",
        TABLE_SCRIPT,
        |_| None,
        || {
            let mut stmt = c.statement(TABLE_SCRIPT).build().map_err(map_err)?;
            stmt.execute_named(&[
                ("owner", &owner),
                ("name", &name),
                ("text", &OracleType::Varchar2(8000)),
                ("ddl", &OracleType::CLOB),
            ])
            .map_err(map_err)?;
            let text: Option<String> = stmt.bind_value("text").map_err(map_err)?;
            let ddl = match text {
                Some(text) => Some(text),
                None => stmt.bind_value("ddl").map_err(map_err)?,
            };
            ddl.ok_or_else(|| "Tabelle nicht gefunden".to_string())
        },
    )
}

fn caller_label(owner: &str, name: &str, kind: &str) -> String {
    format!("Aufrufer {owner}.{name} ({kind})")
}

pub(crate) const USER_TABLES: &str = "dropped = 'NO' AND secondary = 'N' AND nested = 'NO' AND (iot_type IS NULL OR iot_type = 'IOT') AND NOT EXISTS (SELECT 1 FROM all_objects m WHERE m.owner = all_tables.owner AND m.object_name = all_tables.table_name AND m.object_type = 'MATERIALIZED VIEW') AND table_name NOT LIKE 'AQ$\\_%' ESCAPE '\\' AND table_name NOT LIKE 'MLOG$\\_%' ESCAPE '\\' AND table_name NOT LIKE 'RUPD$\\_%' ESCAPE '\\'";

const NLS_SESSION: &str = "ALTER SESSION SET NLS_NUMERIC_CHARACTERS = '.,' NLS_DATE_FORMAT = 'YYYY-MM-DD HH24:MI:SS' NLS_TIMESTAMP_FORMAT = 'YYYY-MM-DD HH24:MI:SS.FF' NLS_TIMESTAMP_TZ_FORMAT = 'YYYY-MM-DD HH24:MI:SS.FF TZH:TZM'";
const ROWID_SELECT: &str = "ROWIDTOCHAR(t.ROWID) AS \"__ctid__\", t.*";

fn validate_rowid(rowid: &str) -> Result<&str, String> {
    let rowid = rowid.trim();
    let ok = !rowid.is_empty()
        && rowid.len() <= 4000
        && rowid
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'+' | b'/' | b'*'));
    if ok {
        Ok(rowid)
    } else {
        Err("Ungültige ROWID".to_string())
    }
}

type RowKey = serde_json::Map<String, serde_json::Value>;

const ROW_CHANGED: &str = "Zeile wurde seit dem Laden geändert oder gelöscht. Tabelle neu laden.";

fn seal_row_ids(cols: &[String], rows: &mut [Vec<serde_json::Value>], keys: &[String]) {
    let position = |name: &str| cols.iter().position(|col| col == name);
    let (Some(id), Some(positions)) = (
        position("__ctid__"),
        keys.iter()
            .map(|key| position(key))
            .collect::<Option<Vec<_>>>(),
    ) else {
        return;
    };
    if positions.is_empty() {
        return;
    }
    for row in rows {
        let key: RowKey = keys
            .iter()
            .zip(&positions)
            .map(|(key, at)| (key.clone(), row[*at].clone()))
            .collect();
        if let serde_json::Value::String(rowid) = &mut row[id] {
            rowid.push_str(&serde_json::Value::Object(key).to_string());
        }
    }
}

fn split_row_id(id: &str) -> Result<(&str, Option<RowKey>), String> {
    let id = id.trim();
    let Some(at) = id.find('{') else {
        return Ok((validate_rowid(id)?, None));
    };
    let key = serde_json::from_str::<RowKey>(&id[at..])
        .ok()
        .filter(|key| !key.is_empty() && key.keys().all(|col| !col.contains('"')))
        .ok_or_else(|| "Ungültige ROWID".to_string())?;
    Ok((validate_rowid(&id[..at])?, Some(key)))
}

fn read_row_key(
    c: &Connection,
    schema: &str,
    table: &str,
    rowid: &str,
    columns: &RowKey,
    lock: bool,
) -> Result<Option<RowKey>, String> {
    let sql = format!(
        "SELECT {} FROM {}.{} WHERE ROWID = CHARTOROWID({}){}",
        columns
            .keys()
            .map(|col| quote(col))
            .collect::<Vec<_>>()
            .join(", "),
        quote(schema),
        quote(table),
        lit(rowid),
        if lock { " FOR UPDATE" } else { "" }
    );
    let (cols, rows) = run_query(c, &sql)?;
    Ok(rows
        .into_iter()
        .next()
        .map(|row| cols.into_iter().zip(row).collect()))
}

fn check_loaded_row(
    c: &Connection,
    schema: &str,
    table: &str,
    rowid: &str,
    key: Option<&RowKey>,
    lock: bool,
) -> Result<(), String> {
    let Some(key) = key else {
        return Ok(());
    };
    if read_row_key(c, schema, table, rowid, key, lock)?.as_ref() == Some(key) {
        Ok(())
    } else {
        Err(ROW_CHANGED.to_string())
    }
}

fn is_query(sql: &str) -> bool {
    let first = sql.split_whitespace().next().unwrap_or("").to_uppercase();
    matches!(first.as_str(), "SELECT" | "WITH")
}

fn is_plsql(sql: &str) -> bool {
    let first = sql
        .split(|c: char| c.is_whitespace() || c == '(')
        .next()
        .unwrap_or("")
        .to_uppercase();
    matches!(first.as_str(), "BEGIN" | "DECLARE" | "CALL")
}

#[path = "oracle_catalog.rs"]
mod catalog;
#[path = "oracle_copy.rs"]
mod copy;
#[path = "oracle_info.rs"]
pub(crate) mod info;
#[path = "oracle_plan.rs"]
mod plan;
#[path = "oracle_search.rs"]
mod search;
#[path = "oracle_security.rs"]
mod security;
#[path = "oracle_sql.rs"]
mod sql;
use sql::prepare;

pub(crate) fn statement_count(sql: &str) -> usize {
    sql::split_statements(sql).len()
}

pub(crate) fn is_plsql_block(sql: &str) -> bool {
    sql::is_block(sql)
}

pub(crate) fn is_stored_plsql(sql: &str) -> bool {
    sql::is_stored_unit(sql)
}

pub(crate) fn script_items(sql: &str) -> Vec<(bool, String)> {
    sql::split_items(sql)
}

const OUTPUT_BATCH: i64 = 2000;
const MAX_OUTPUT_LINES: usize = 100_000;

const READ_OUTPUT: &str = "DECLARE l_lines DBMS_OUTPUT.CHARARR; l_count INTEGER := :count; l_out CLOB; BEGIN DBMS_OUTPUT.GET_LINES(l_lines, l_count); IF l_count > 0 THEN DBMS_LOB.CREATETEMPORARY(l_out, TRUE); FOR i IN 1 .. l_count LOOP IF l_lines(i) IS NOT NULL THEN DBMS_LOB.WRITEAPPEND(l_out, LENGTH(l_lines(i)), l_lines(i)); END IF; DBMS_LOB.WRITEAPPEND(l_out, 1, CHR(10)); END LOOP; END IF; IF DBMS_LOB.GETLENGTH(l_out) <= 8000 THEN :short := l_out; :text := NULL; ELSE :short := NULL; :text := l_out; END IF; :count := l_count; END;";

pub(crate) fn output_limit_note() -> String {
    format!("… Grenze von {MAX_OUTPUT_LINES} Zeilen erreicht, weitere Ausgabe verworfen.")
}

pub(crate) fn output_messages(lines: Vec<String>) -> Vec<ServerMessage> {
    let note = output_limit_note();
    lines
        .into_iter()
        .map(|message| ServerMessage {
            level: if message == note { "WARNING" } else { "OUTPUT" }.to_string(),
            message,
            detail: None,
        })
        .collect()
}

pub(crate) fn read_output(c: &Connection) -> Result<Vec<String>, String> {
    let mut lines = Vec::new();
    loop {
        let mut stmt = c.statement(READ_OUTPUT).build().map_err(map_err)?;
        stmt.execute_named(&[
            ("short", &OracleType::Varchar2(8000)),
            ("text", &OracleType::CLOB),
            ("count", &OUTPUT_BATCH),
        ])
        .map_err(map_err)?;
        let count: i64 = stmt.bind_value("count").map_err(map_err)?;
        if count <= 0 {
            return Ok(lines);
        }
        if lines.len() >= MAX_OUTPUT_LINES {
            c.execute(
                "BEGIN DBMS_OUTPUT.DISABLE; DBMS_OUTPUT.ENABLE(NULL); END;",
                &[],
            )
            .map_err(map_err)?;
            lines.push(output_limit_note());
            return Ok(lines);
        }
        let short: Option<String> = stmt.bind_value("short").map_err(map_err)?;
        let text = match short {
            Some(short) => short,
            None => stmt
                .bind_value::<_, Option<String>>("text")
                .map_err(map_err)?
                .unwrap_or_default(),
        };
        lines.extend(
            text.strip_suffix('\n')
                .unwrap_or(&text)
                .split('\n')
                .map(str::to_string),
        );
        if count < OUTPUT_BATCH {
            return Ok(lines);
        }
    }
}

fn cell_json(row: &Row, index: usize, kind: &OracleType) -> serde_json::Value {
    if matches!(
        kind,
        OracleType::Raw(_) | OracleType::LongRaw | OracleType::BLOB
    ) {
        return match row.get::<usize, Option<Vec<u8>>>(index) {
            Ok(Some(bytes)) => serde_json::Value::String(super::hex_blob(&bytes)),
            _ => serde_json::Value::Null,
        };
    }
    let text: Option<String> = match row.get(index) {
        Ok(v) => v,
        Err(_) => {
            return match row.get::<usize, Option<Vec<u8>>>(index) {
                Ok(Some(bytes)) => serde_json::Value::String(super::hex_blob(&bytes)),
                Ok(None) => serde_json::Value::Null,
                Err(_) => serde_json::Value::String(format!("<{kind} nicht darstellbar>")),
            };
        }
    };
    let Some(text) = text else {
        return serde_json::Value::Null;
    };
    match kind {
        OracleType::Number(..) | OracleType::Float(_) | OracleType::Int64 | OracleType::UInt64 => {
            super::exact_number::decimal(&text)
        }
        OracleType::BinaryFloat | OracleType::BinaryDouble => binary_number(text),
        OracleType::Date
        | OracleType::Timestamp(_)
        | OracleType::TimestampTZ(_)
        | OracleType::TimestampLTZ(_) => serde_json::Value::String(pad_year(text)),
        _ => serde_json::Value::String(text),
    }
}

fn binary_number(text: String) -> serde_json::Value {
    match text.parse::<f64>() {
        Ok(v) if v.is_nan() => serde_json::Value::String("Nan".to_string()),
        Ok(v) if v.is_infinite() => {
            serde_json::Value::String(if v > 0.0 { "Inf" } else { "-Inf" }.to_string())
        }
        Ok(v) => serde_json::Number::from_f64(v)
            .map(serde_json::Value::Number)
            .unwrap_or(serde_json::Value::String(text)),
        Err(_) => serde_json::Value::String(text),
    }
}

fn pad_year(text: String) -> String {
    let (sign, rest) = match text.strip_prefix('-') {
        Some(rest) => ("-", rest),
        None => ("", text.as_str()),
    };
    match rest.find('-') {
        Some(n) if n < 4 && n > 0 && rest[..n].bytes().all(|b| b.is_ascii_digit()) => {
            format!("{sign}{:0>4}{}", &rest[..n], &rest[n..])
        }
        _ => text,
    }
}

fn s(row: &Row, index: usize) -> String {
    row.get::<usize, Option<String>>(index)
        .ok()
        .flatten()
        .unwrap_or_default()
}

fn s_opt(row: &Row, index: usize) -> Option<String> {
    row.get::<usize, Option<String>>(index)
        .ok()
        .flatten()
        .filter(|v| !v.is_empty())
}

fn i(row: &Row, index: usize) -> i64 {
    s(row, index).trim().parse().unwrap_or(0)
}

fn run_query(
    conn: &Connection,
    sql: &str,
) -> Result<(Vec<String>, Vec<Vec<serde_json::Value>>), String> {
    run_query_named(conn, sql, &[], usize::MAX)
}

const MAX_FETCH_ARRAY: usize = 500;

type Grid = (Vec<String>, Vec<Vec<serde_json::Value>>);

fn run_query_named(
    conn: &Connection,
    sql: &str,
    params: &[(&str, &dyn oracle::sql_type::ToSql)],
    limit: usize,
) -> Result<Grid, String> {
    super::sql_log::logged(
        "query",
        sql,
        |(_, rows): &Grid| Some(rows.len() as u64),
        || query_named_grid(conn, sql, params, limit),
    )
}

fn query_named_grid(
    conn: &Connection,
    sql: &str,
    params: &[(&str, &dyn oracle::sql_type::ToSql)],
    limit: usize,
) -> Result<Grid, String> {
    let mut stmt = conn
        .statement(sql)
        .fetch_array_size(limit.clamp(1, MAX_FETCH_ARRAY) as u32)
        .prefetch_rows(limit.clamp(1, MAX_FETCH_ARRAY) as u32 + 1)
        .build()
        .map_err(|e| map_sql_err(e, sql))?;
    let error = match stmt.query_named(params) {
        Ok(rows) => return read_grid(rows, limit),
        Err(e) => e,
    };
    let Some(wrapped) = unsupported_type(&error)
        .and_then(|_| describe_columns(conn, sql))
        .and_then(|columns| text_columns_sql(sql, &columns))
    else {
        return Err(explain_invalid(conn, map_sql_err(error, sql)));
    };
    let mut stmt = conn
        .statement(&wrapped)
        .fetch_array_size(limit.clamp(1, MAX_FETCH_ARRAY) as u32)
        .prefetch_rows(limit.clamp(1, MAX_FETCH_ARRAY) as u32 + 1)
        .build()
        .map_err(|_| map_sql_err(error, sql))?;
    let rows = stmt.query_named(params).map_err(|e| map_sql_err(e, sql))?;
    read_grid(rows, limit)
}

fn unsupported_type(error: &oracle::Error) -> Option<String> {
    let text = error.to_string();
    let start = text.find("unsupported Oracle type ")? + "unsupported Oracle type ".len();
    Some(text[start..].trim().to_string())
}

const JSON_TYPE_CODE: i64 = 119;

const DESCRIBE_COLUMNS: &str = "DECLARE c INTEGER := DBMS_SQL.OPEN_CURSOR; n INTEGER; d DBMS_SQL.DESC_TAB3; r CLOB; BEGIN DBMS_SQL.PARSE(c, :1, DBMS_SQL.NATIVE); DBMS_SQL.DESCRIBE_COLUMNS3(c, n, d); FOR i IN 1 .. n LOOP r := r || d(i).col_type || CHR(31) || d(i).col_name || CHR(30); END LOOP; DBMS_SQL.CLOSE_CURSOR(c); :2 := r; EXCEPTION WHEN OTHERS THEN IF DBMS_SQL.IS_OPEN(c) THEN DBMS_SQL.CLOSE_CURSOR(c); END IF; RAISE; END;";

fn describe_columns(c: &Connection, sql: &str) -> Option<Vec<(i64, String)>> {
    let mut stmt = c.statement(DESCRIBE_COLUMNS).build().ok()?;
    stmt.execute(&[&sql, &OracleType::CLOB]).ok()?;
    let text: Option<String> = stmt.bind_value(2).ok()?;
    Some(parse_described(&text.unwrap_or_default()))
}

fn parse_described(text: &str) -> Vec<(i64, String)> {
    text.split('\u{1e}')
        .filter_map(|entry| entry.split_once('\u{1f}'))
        .map(|(code, name)| (code.trim().parse().unwrap_or(0), name.to_string()))
        .collect()
}

fn text_columns_sql(sql: &str, columns: &[(i64, String)]) -> Option<String> {
    let names: std::collections::HashSet<&str> = columns.iter().map(|(_, n)| n.as_str()).collect();
    if names.len() != columns.len() || !columns.iter().any(|(code, _)| *code == JSON_TYPE_CODE) {
        return None;
    }
    let list = columns
        .iter()
        .map(|(code, name)| match *code {
            JSON_TYPE_CODE => format!(
                "JSON_SERIALIZE(l8db_j.{0} RETURNING CLOB) AS {0}",
                quote(name)
            ),
            _ => format!("l8db_j.{}", quote(name)),
        })
        .collect::<Vec<_>>()
        .join(", ");
    Some(format!("SELECT {list} FROM ({sql}) l8db_j"))
}

fn read_grid(rows: oracle::ResultSet<Row>, limit: usize) -> Result<Grid, String> {
    let info: Vec<(String, OracleType)> = rows
        .column_info()
        .iter()
        .map(|c| (c.name().to_string(), c.oracle_type().clone()))
        .collect();
    let mut out = Vec::new();
    for row in rows.take(limit) {
        let row = row.map_err(map_err)?;
        out.push(
            info.iter()
                .enumerate()
                .map(|(idx, (_, kind))| cell_json(&row, idx, kind))
                .collect(),
        );
    }
    Ok((
        super::unique_column_names(info.into_iter().map(|(name, _)| name).collect()),
        out,
    ))
}

fn fetch(conn: &Connection, sql: &str) -> Result<Vec<Row>, String> {
    fetch_bound(conn, sql, &[])
}

fn fetch_bound(
    conn: &Connection,
    sql: &str,
    binds: &[(String, String)],
) -> Result<Vec<Row>, String> {
    super::sql_log::logged(
        "query",
        sql,
        |rows: &Vec<Row>| Some(rows.len() as u64),
        || fetch_bound_rows(conn, sql, binds, META_FETCH_ROWS),
    )
}

const META_FETCH_ROWS: u32 = 1000;

pub(crate) const CHECK_VC_TRUNCATED: i64 = 3997;

const LIST_FETCH_ROWS: u32 = 5000;

fn fetch_list(conn: &Connection, sql: &str) -> Result<Vec<Row>, String> {
    super::sql_log::logged(
        "query",
        sql,
        |rows: &Vec<Row>| Some(rows.len() as u64),
        || fetch_bound_rows(conn, sql, &[], LIST_FETCH_ROWS),
    )
}

fn fetch_bound_rows(
    conn: &Connection,
    sql: &str,
    binds: &[(String, String)],
    array: u32,
) -> Result<Vec<Row>, String> {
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
    let rows = stmt
        .query_named(&params)
        .map_err(map_err)?
        .map(|r| r.map_err(map_err))
        .collect::<Result<Vec<Row>, String>>()?;
    Ok(rows)
}

fn binds(values: &[(&str, &str)]) -> Vec<(String, String)> {
    values
        .iter()
        .map(|(name, value)| (name.to_string(), value.to_string()))
        .collect()
}

pub struct OracleUrl {
    pub user: String,
    pub password: String,
    pub connect_string: String,
    pub tcp: Option<(String, u16)>,
}

pub fn parse_oracle_url(value: &str) -> Result<OracleUrl, String> {
    let url = url::Url::parse(value.trim()).map_err(|_| "Ungültige Oracle-URL".to_string())?;
    if url.scheme() != "oracle" {
        return Err(
            "Eine oracle:// URL ist erforderlich (oracle://user:pass@host:1521/service)"
                .to_string(),
        );
    }
    let host = url.host_str().ok_or("Host fehlt")?.to_owned();
    let service = percent(url.path().trim_start_matches('/'));
    let mut connect_string = if service.is_empty() {
        String::new()
    } else {
        format!("//{host}:{}/{service}", url.port().unwrap_or(1521))
    };
    let mut from_override = false;
    let (mut sid, mut privilege, mut tcps, mut wallet) = (None, None, false, None);
    for (k, v) in url.query_pairs() {
        match k.as_ref() {
            "connect_string" | "tns" => {
                connect_string = v.into_owned();
                from_override = true;
            }
            "sid" => sid = Some(v.into_owned()),
            "privilege" => privilege = Some(v.to_ascii_uppercase()),
            "protocol" => tcps = v.eq_ignore_ascii_case("tcps"),
            "ssl" => tcps = v == "true" || v == "1",
            "wallet" => wallet = Some(v.into_owned()),
            _ => {}
        }
    }
    if [Some(host.as_str()), sid.as_deref(), Some(service.as_str())]
        .into_iter()
        .flatten()
        .any(|v| v.contains(['(', ')', '=']))
    {
        return Err("Host, Service und SID dürfen keine Klammern oder = enthalten".to_string());
    }
    if wallet.as_deref().is_some_and(|w| w.contains('"')) {
        return Err("Der Wallet-Pfad darf keine Anführungszeichen enthalten".to_string());
    }
    if !from_override && (sid.is_some() || tcps) {
        let data = match &sid {
            Some(sid) => format!("(SID={sid})"),
            None if !service.is_empty() => format!("(SERVICE_NAME={service})"),
            None => return Err("Service-Name fehlt in der URL".to_string()),
        };
        connect_string = format!(
            "(DESCRIPTION=(ADDRESS=(PROTOCOL={})(HOST={host})(PORT={}))(CONNECT_DATA={data}){})",
            if tcps { "TCPS" } else { "TCP" },
            url.port().unwrap_or(1521),
            wallet
                .map(|w| format!("(SECURITY=(MY_WALLET_DIRECTORY=\"{w}\"))"))
                .unwrap_or_default()
        );
    }
    let privilege = match privilege.as_deref() {
        None | Some("") | Some("NORMAL") => String::new(),
        Some(p @ ("SYSDBA" | "SYSOPER" | "SYSBACKUP" | "SYSDG" | "SYSKM" | "SYSASM")) => {
            format!(" AS {p}")
        }
        Some(other) => return Err(format!("Unbekannte Oracle-Rolle {other}: erlaubt sind SYSDBA, SYSOPER, SYSBACKUP, SYSDG, SYSKM und SYSASM")),
    };
    if connect_string.is_empty() {
        return Err("Service-Name fehlt in der URL".to_string());
    }
    let tcp = if from_override {
        ezconnect_endpoint(&connect_string)
    } else {
        Some((host, url.port().unwrap_or(1521)))
    };
    Ok(OracleUrl {
        user: match super::connection::proxy_user(&url) {
            Some(target) => format!("{}[{target}]{privilege}", percent(url.username())),
            None => format!("{}{privilege}", percent(url.username())),
        },
        password: percent(url.password().unwrap_or("")),
        connect_string,
        tcp,
    })
}

pub fn endpoint(value: &str) -> Result<super::endpoint::EndpointIdentity, String> {
    let parsed = parse_oracle_url(value)?;
    let (host, port) = parsed
        .tcp
        .map(|(host, port)| (host, Some(port)))
        .unwrap_or_default();
    Ok(super::endpoint::EndpointIdentity {
        host: host.trim_matches(['[', ']']).to_ascii_lowercase(),
        port,
        transport: String::new(),
        tls: false,
        verify: false,
        database: parsed.connect_string,
        schema: String::new(),
        user: parsed.user,
        params: Vec::new(),
    })
}

type BrowseMetadataKey = (String, String, String, Option<String>, bool, bool);

const BROWSE_METADATA_TTL: Duration = Duration::from_secs(30);
const BROWSE_METADATA_ENTRIES: usize = 256;

static BROWSE_METADATA: std::sync::LazyLock<
    Mutex<std::collections::HashMap<BrowseMetadataKey, (Instant, Arc<BrowseMetadata>)>>,
> = std::sync::LazyLock::new(Default::default);

fn cached_browse_metadata(key: &BrowseMetadataKey) -> Option<Arc<BrowseMetadata>> {
    let cache = BROWSE_METADATA.lock().ok()?;
    let (loaded, metadata) = cache.get(key)?;
    (loaded.elapsed() < BROWSE_METADATA_TTL).then(|| metadata.clone())
}

fn remember_browse_metadata(key: BrowseMetadataKey, metadata: Arc<BrowseMetadata>) {
    if let Ok(mut cache) = BROWSE_METADATA.lock() {
        if cache.len() >= BROWSE_METADATA_ENTRIES {
            cache.retain(|_, (loaded, _)| loaded.elapsed() < BROWSE_METADATA_TTL);
        }
        if cache.len() < BROWSE_METADATA_ENTRIES {
            cache.insert(key, (Instant::now(), metadata));
        }
    }
}

fn forget_browse_metadata(key: &BrowseMetadataKey) {
    if let Ok(mut cache) = BROWSE_METADATA.lock() {
        cache.remove(key);
    }
}

fn browse_columns_match(metadata: &BrowseMetadata, cols: &[String]) -> bool {
    cols.iter()
        .filter(|col| *col != "__ctid__")
        .eq(metadata.columns.iter())
}

#[derive(Default)]
struct BrowseMetadata {
    columns: Vec<String>,
    keys: Vec<String>,
    numeric_key: Option<String>,
    text_sort: Option<String>,
    reverse_index: bool,
}

fn browse_metadata(
    c: &Connection,
    schema: &str,
    table: &str,
    order_by: Option<&str>,
    is_view: bool,
    check_reverse_index: bool,
) -> Result<BrowseMetadata, String> {
    if is_view {
        return Ok(BrowseMetadata {
            columns: table_columns(c, schema, table, false)?,
            ..Default::default()
        });
    }
    let owner = lit(schema);
    let name = lit(table);
    let index_flag = match order_by.filter(|_| check_reverse_index) {
        Some(col) => format!("CASE WHEN k.position = 1 AND EXISTS (
            SELECT 1 FROM all_ind_columns a
            JOIN all_ind_columns b ON b.index_owner = a.index_owner AND b.index_name = a.index_name
            JOIN all_indexes idx ON idx.owner = a.index_owner AND idx.index_name = a.index_name
            WHERE a.table_owner = {owner} AND a.table_name = {name} AND a.column_position = 1 AND a.column_name = {}
              AND b.column_position = 2 AND b.column_name = k.column_name AND a.descend = 'ASC' AND b.descend = 'ASC'
              AND idx.index_type = 'NORMAL' AND idx.visibility = 'VISIBLE' AND idx.status = 'VALID'
        ) THEN 1 ELSE 0 END", lit(col)),
        None => "0".to_owned(),
    };
    let rows = fetch(c, &format!(
        "SELECT c.column_name, c.data_type, c.nullable, k.position, k.status, k.validated, k.deferrable, c.hidden_column, {index_flag}
         FROM all_tab_cols c LEFT JOIN (
           SELECT cc.column_name, cc.position, pk.status, pk.validated, pk.deferrable FROM all_constraints pk
           JOIN all_cons_columns cc ON cc.owner = pk.owner AND cc.constraint_name = pk.constraint_name
           WHERE pk.owner = {owner} AND pk.table_name = {name} AND pk.constraint_type = 'P'
         ) k ON k.column_name = c.column_name
         WHERE c.owner = {owner} AND c.table_name = {name} AND (c.hidden_column = 'NO' OR k.position IS NOT NULL)
         ORDER BY c.column_id"
    ))?;
    let mut metadata = BrowseMetadata::default();
    let mut keys = Vec::new();
    for row in &rows {
        let col = s(row, 0);
        let position = i(row, 3);
        if position > 0 {
            keys.push((position, col.clone()));
            if s(row, 1) == "NUMBER"
                && s(row, 4) == "ENABLED"
                && s(row, 5) == "VALIDATED"
                && s(row, 6) == "NOT DEFERRABLE"
            {
                metadata.numeric_key = Some(col.clone());
                metadata.reverse_index = i(row, 8) == 1;
            }
        }
        if order_by == Some(col.as_str()) && s(row, 1) == "VARCHAR2" && s(row, 2) == "N" {
            metadata.text_sort = Some(col.clone());
        }
        if s(row, 7) == "NO" {
            metadata.columns.push(col);
        }
    }
    keys.sort_by_key(|(position, _)| *position);
    metadata.keys = keys.into_iter().map(|(_, col)| col).collect();
    Ok(metadata)
}

fn descending_text_jump(target: &str, col: &str, key: &str, offset: i64, limit: i64) -> String {
    format!("WITH page_groups AS (
        SELECT n, MAX(k) high_key, COUNT(*) take FROM (
            SELECT {col} n, {key} k FROM {target} t ORDER BY {col} DESC, {key} DESC
            OFFSET {offset} ROWS FETCH NEXT {limit} ROWS ONLY
        ) GROUP BY n
    ) SELECT {ROWID_SELECT} FROM page_groups g CROSS APPLY (
        SELECT t.ROWID rid FROM {target} t WHERE {col} = g.n ORDER BY {key}
        OFFSET (SELECT COUNT(*) FROM {target} t WHERE {col} = g.n AND {key} > g.high_key) ROWS FETCH NEXT g.take ROWS ONLY
    ) page JOIN {target} t ON t.ROWID = page.rid ORDER BY {col} DESC, {key}")
}

fn descending_text_page(target: &str, col: &str, key: &str, limit: i64) -> String {
    format!("WITH edge AS (
        SELECT MIN(n) n FROM (SELECT {col} n FROM {target} t WHERE {col} < :last_sort ORDER BY {col} DESC FETCH FIRST {limit} ROWS ONLY)
    ), candidates AS (
        SELECT * FROM (SELECT t.ROWID rid, {col} n, {key} k FROM {target} t WHERE {col} = :last_sort AND {key} > :last_key ORDER BY {key} FETCH FIRST {limit} ROWS ONLY)
        UNION ALL SELECT t.ROWID, {col}, {key} FROM {target} t WHERE {col} < :last_sort AND {col} > (SELECT n FROM edge)
        UNION ALL SELECT * FROM (SELECT t.ROWID, {col}, {key} FROM {target} t WHERE {col} = (SELECT n FROM edge) ORDER BY {key} FETCH FIRST {limit} ROWS ONLY)
    ) SELECT {ROWID_SELECT} FROM (SELECT rid FROM candidates ORDER BY n DESC, k FETCH FIRST {limit} ROWS ONLY) page
      JOIN {target} t ON t.ROWID = page.rid ORDER BY {col} DESC, {key}")
}

fn read_after(
    c: &Connection,
    target: &str,
    metadata: &BrowseMetadata,
    order: Option<(&str, bool)>,
    limit: i64,
    anchor: &super::PageBoundary,
) -> Result<Option<Grid>, String> {
    if metadata.keys.len() != 1 || metadata.numeric_key.as_ref() != Some(&anchor.key) {
        return Ok(None);
    }
    let key = format!("t.{}", quote(&anchor.key));
    let mut binds: Vec<(&str, &dyn oracle::sql_type::ToSql)> = vec![("last_key", &anchor.value)];
    let varchar_type;
    let varchar_bind;
    let sort = super::stable_order_terms(order, &metadata.keys, |col| format!("t.{}", quote(col)))
        .join(", ");
    let select = |predicate: String| {
        format!("SELECT {ROWID_SELECT} FROM {target} t WHERE {predicate} ORDER BY {sort} FETCH FIRST {limit} ROWS ONLY")
    };
    let sql = match order {
        Some((name, desc)) if metadata.text_sort.as_deref() == Some(name) => {
            let Some(value) = &anchor.sort_text else {
                return Ok(None);
            };
            varchar_type = OracleType::Varchar2(value.len() as u32);
            varchar_bind = (value, &varchar_type);
            binds.push(("last_sort", &varchar_bind));
            let col = format!("t.{}", quote(name));
            if desc && metadata.reverse_index {
                descending_text_page(target, &col, &key, limit)
            } else {
                let (bound, cmp) = if desc { ("<=", "<") } else { (">=", ">") };
                select(format!(
                    "{col} {bound} :last_sort AND ({col} {cmp} :last_sort OR {key} > :last_key)"
                ))
            }
        }
        Some((sort, _)) if sort != anchor.key => return Ok(None),
        _ => {
            let cmp = if order.is_some_and(|(_, desc)| desc) {
                "<"
            } else {
                ">"
            };
            select(format!("{key} {cmp} :last_key"))
        }
    };
    match run_query_named(c, &sql, &binds, limit as usize) {
        Ok(data) => Ok(Some(data)),
        Err(e) if e.contains("ORA-01410") => Ok(None),
        Err(e) => Err(e),
    }
}

impl OracleAdapter {
    async fn browse_rows_raw(
        &self,
        schema: &str,
        table: &str,
        filter: Option<&str>,
        limit: i64,
        offset: i64,
        order_by: Option<&str>,
        order_desc: bool,
        is_view: bool,
        allow_raw_filter: bool,
        after: Option<&super::PageBoundary>,
    ) -> Result<(Vec<String>, Vec<String>, Vec<Vec<serde_json::Value>>), String> {
        let where_sql = where_clause(filter, allow_raw_filter)?;
        let (schema, table) = (schema.to_string(), table.to_string());
        let order_by = order_by.map(str::to_string);
        let after = after.cloned();
        let connection = self.key.clone();
        self.run_browse(move |c| {
            let target = format!("{}.{}", quote(&schema), quote(&table));
            let legacy = legacy_paging(c);
            let deep =
                !legacy && where_sql.is_empty() && offset >= 4096 && (1..=1000).contains(&limit);
            let cache_key: BrowseMetadataKey = (
                connection.clone(),
                schema.clone(),
                table.clone(),
                order_by.clone(),
                is_view,
                deep && order_desc,
            );
            let load = || {
                browse_metadata(
                    c,
                    &schema,
                    &table,
                    order_by.as_deref(),
                    is_view,
                    deep && order_desc,
                )
                .map(Arc::new)
            };
            let cached = cached_browse_metadata(&cache_key);
            let reused = cached.is_some();
            let mut metadata = match cached {
                Some(metadata) => metadata,
                None => load()?,
            };
            let attempt = |metadata: &BrowseMetadata| -> Result<Grid, String> {
                let order = order_by
                    .as_deref()
                    .and_then(|col| order_column(&metadata.columns, col))
                    .map(|col| (col, order_desc));
                if deep {
                    if let Some(anchor) = after.as_ref() {
                        if let Some(grid) = read_after(c, &target, metadata, order, limit, anchor)?
                        {
                            return Ok(grid);
                        }
                    }
                }
                let page = |rowid: bool| {
                    if rowid && metadata.reverse_index && metadata.keys.len() == 1 {
                        if let (Some(col), Some(key)) = (&metadata.text_sort, &metadata.numeric_key)
                        {
                            return descending_text_jump(
                                &target,
                                &format!("t.{}", quote(col)),
                                &format!("t.{}", quote(key)),
                                offset,
                                limit,
                            );
                        }
                    }
                    let mut terms = super::stable_order_terms(order, &metadata.keys, |col| {
                        format!("t.{}", quote(col))
                    });
                    if metadata.keys.is_empty() && order.is_some() && rowid {
                        terms.push("t.ROWID".to_string());
                    }
                    let order_sql = super::order_clause(&where_sql, &terms);
                    browse_page_sql(
                        &target,
                        &where_sql,
                        &order_sql,
                        rowid,
                        offset.max(0),
                        limit.max(1),
                        legacy,
                    )
                };
                match run_query(c, &page(!is_view)) {
                    Err(e) if !is_view && e.contains("ORA-01410") => run_query(c, &page(false)),
                    result => result,
                }
            };
            let mut result = attempt(&metadata);
            let stale = reused
                && match &result {
                    Ok((cols, _)) => {
                        let shown = cols.len() - usize::from(legacy && !cols.is_empty());
                        !browse_columns_match(&metadata, &cols[..shown])
                    }
                    Err(e) => e.contains("ORA-00904"),
                };
            if stale {
                forget_browse_metadata(&cache_key);
                metadata = load()?;
                result = attempt(&metadata);
            }
            let (mut cols, mut rows) = result?;
            if !reused && !metadata.columns.is_empty() {
                remember_browse_metadata(cache_key, metadata.clone());
            }
            drop_page_column(legacy, &mut cols, &mut rows);
            seal_row_ids(&cols, &mut rows, &metadata.keys);
            Ok((metadata.columns.clone(), cols, rows))
        })
        .await
    }

    async fn browse_rows(
        &self,
        schema: &str,
        table: &str,
        filter: Option<&str>,
        limit: i64,
        offset: i64,
        order_by: Option<&str>,
        order_desc: bool,
        is_view: bool,
        allow_raw_filter: bool,
        after: Option<&super::PageBoundary>,
    ) -> Result<TableData, String> {
        let (columns, cols, rows) = self
            .browse_rows_raw(
                schema,
                table,
                filter,
                limit,
                offset,
                order_by,
                order_desc,
                is_view,
                allow_raw_filter,
                after,
            )
            .await?;
        Ok(TableData {
            columns: if columns.is_empty() {
                cols.clone()
            } else {
                columns
            },
            rows: rows_to_objects(&cols, rows),
        })
    }

    async fn browse_rows_json(
        &self,
        schema: &str,
        table: &str,
        filter: Option<&str>,
        limit: i64,
        offset: i64,
        order_by: Option<&str>,
        order_desc: bool,
        is_view: bool,
        allow_raw_filter: bool,
        after: Option<&super::PageBoundary>,
    ) -> Result<String, String> {
        let (columns, cols, rows) = self
            .browse_rows_raw(
                schema,
                table,
                filter,
                limit,
                offset,
                order_by,
                order_desc,
                is_view,
                allow_raw_filter,
                after,
            )
            .await?;
        let display_columns = if columns.is_empty() { &cols } else { &columns };
        Ok(super::json_stream::serialize_grid_table_json(
            display_columns,
            &cols,
            &rows,
        ))
    }

    pub fn new(
        connection_string: &str,
        pool_state: PoolState,
        key: String,
    ) -> Result<Self, String> {
        let OracleUrl {
            user,
            password,
            connect_string,
            tcp,
        } = parse_oracle_url(connection_string)?;
        Ok(Self {
            user,
            password,
            connect_string,
            tcp,
            pool_state,
            key,
        })
    }

    async fn ensure_reachable(&self) -> Result<(), String> {
        let Some((host, port)) = self.tcp.clone() else {
            return Ok(());
        };
        let target = format!("{host}:{port}");
        tokio::time::timeout(
            super::execution::connection_duration(),
            tokio::net::TcpStream::connect(target.as_str()),
        )
        .await
        .map_err(|_| {
            format!(
                "Oracle-Host {host}:{port} antwortet nicht (TCP-Timeout). Prüfe VPN, Firewall und Hostnamen."
            )
        })?
        .map_err(|e| {
            let detail = e.to_string();
            if detail.contains("lookup")
                || detail.contains("resolve")
                || detail.contains("nodename")
                || detail.contains("Name or service not known")
            {
                format!("Oracle-Host {host} kann nicht aufgelöst werden (DNS). Prüfe Hostnamen und VPN.")
            } else {
                format!("Oracle-Host {host}:{port} ist nicht erreichbar: {detail}")
            }
        })?;
        Ok(())
    }

    pub async fn open_connection(&self) -> Result<Mutex<Connection>, String> {
        self.open_raw().await.map(Mutex::new)
    }

    async fn open_raw(&self) -> Result<Connection, String> {
        self.ensure_reachable().await?;
        let (user, password, connect_string) = (
            self.user.clone(),
            self.password.clone(),
            self.connect_string.clone(),
        );
        tokio::task::spawn_blocking(move || {
            ensure_client_lib();
            oracle::Version::client()
                .map_err(|e| with_hint(format!("Oracle Instant Client nicht gefunden: {e}")))?;
            connect_sync(&user, &password, &connect_string)
        })
        .await
        .map_err(|e| format!("Oracle-Task fehlgeschlagen: {e}"))?
    }

    pub(crate) async fn open_transaction(
        &self,
        editor_session: bool,
    ) -> Result<(Mutex<Connection>, Option<Arc<EditorSession>>), String> {
        let session = match editor_session {
            true => Some(self.session_init().await?),
            false => None,
        };
        let mut conn = self.open_raw().await?;
        tokio::task::spawn_blocking(move || {
            if let Some(init) = session.as_ref().filter(|init| !init.is_empty()) {
                init.apply(&conn)?;
                conn.execute(NLS_SESSION, &[]).map_err(map_err)?;
            }
            tx_begin(&mut conn);
            let session = session.map(|init| {
                Arc::new(EditorSession {
                    init,
                    schema: Mutex::new(None),
                })
            });
            Ok((Mutex::new(conn), session))
        })
        .await
        .map_err(|e| format!("Oracle-Task fehlgeschlagen: {e}"))?
    }

    async fn conn(&self) -> Result<Arc<Mutex<(Connection, Instant)>>, String> {
        self.pool_state
            .shared(&self.key, || async {
                Ok(Mutex::new((self.open_raw().await?, Instant::now())))
            })
            .await
    }

    fn login(&self) -> Login {
        Login {
            user: self.user.clone(),
            password: self.password.clone(),
            connect_string: self.connect_string.clone(),
        }
    }

    async fn info(&self) -> Result<Arc<info::ServerInfo>, String> {
        let cache = self
            .pool_state
            .shared(&format!("{}#info", self.key), || async {
                Ok(tokio::sync::Mutex::new(
                    None::<(Instant, Arc<info::ServerInfo>)>,
                ))
            })
            .await?;
        let mut cached = cache.lock().await;
        if let Some((at, info)) = cached.as_ref() {
            if at.elapsed() < PROBE_TTL {
                return Ok(info.clone());
            }
        }
        let info = Arc::new(self.run_meta(|c| info::probe(c)).await?);
        *cached = Some((Instant::now(), info.clone()));
        Ok(info)
    }

    async fn active_users(&self, owner: &str, name: &str) -> Option<String> {
        if !self.info().await.ok()?.reads("V$SESSION") {
            return None;
        }
        let rows = self
            .rows_bound(
                "SELECT DISTINCT s.sid, NVL(s.username, '?'), NVL(s.program, '?') FROM v$session s JOIN all_objects o ON o.object_id IN (s.plsql_entry_object_id, s.plsql_object_id) WHERE o.owner = :owner AND o.object_name = :name AND s.status = 'ACTIVE' AND s.sid <> SYS_CONTEXT('USERENV', 'SID')".to_string(),
                binds(&[("owner", owner), ("name", name)]),
            )
            .await
            .ok()?;
        (!rows.is_empty()).then(|| {
            rows.iter()
                .map(|r| format!("Sitzung {} ({}, {})", s(r, 0), s(r, 1), s(r, 2)))
                .collect::<Vec<_>>()
                .join(", ")
        })
    }

    async fn busy_objects(
        &self,
        schema: Option<&str>,
    ) -> std::collections::HashSet<(String, String)> {
        if !self.info().await.is_ok_and(|info| info.reads("V$SESSION")) {
            return Default::default();
        }
        let sql = format!(
            "SELECT DISTINCT o.owner, o.object_name FROM v$session s JOIN all_objects o ON o.object_id IN (s.plsql_entry_object_id, s.plsql_object_id) WHERE {} AND s.status = 'ACTIVE' AND s.sid <> SYS_CONTEXT('USERENV', 'SID')",
            Self::owner_filter(schema, "o.owner")
        );
        self.rows(sql)
            .await
            .map(|rows| rows.iter().map(|r| (s(r, 0), s(r, 1))).collect())
            .unwrap_or_default()
    }

    async fn session_init(&self) -> Result<Arc<SessionInit>, String> {
        self.pool_state
            .shared(&format!("{}#init", self.key), || async {
                Ok(SessionInit::default())
            })
            .await
    }

    async fn run<T, F>(&self, f: F) -> Result<T, String>
    where
        T: Send + 'static,
        F: FnOnce(&Connection) -> Result<T, String> + Send + 'static,
    {
        self.run_session(true, f).await
    }

    async fn run_statement<T, F>(&self, statement: String, f: F) -> Result<T, String>
    where
        T: Send + 'static,
        F: FnOnce(&Connection) -> Result<T, String> + Send + 'static,
    {
        let init = self.session_init().await?;
        self.run_session(session_setting_key(&statement).is_none(), move |c| {
            init.follow(c, &init.schema, &statement, || f(c)).0
        })
        .await
    }

    async fn run_session<T, F>(&self, sync: bool, f: F) -> Result<T, String>
    where
        T: Send + 'static,
        F: FnOnce(&Connection) -> Result<T, String> + Send + 'static,
    {
        let conn = self.conn().await?;
        let init = self.session_init().await?;
        let login = self.login();
        let call = CallGuard::current("editor").killing(login.clone());
        let limit = call
            .deadline
            .map(|deadline| deadline + call.grace * 2 + Duration::from_secs(5));
        let task = tokio::task::spawn_blocking(move || {
            let mut guard = call.lock(&conn)?;
            if guard.1.elapsed() > IDLE_CHECK_AFTER && !alive(&guard.0) {
                guard.0 = init.reopen(&login)?;
                init.notice(RECONNECTED);
            }
            if sync {
                init.sync(&guard.0)?;
            }
            let wanted = super::oracle_warnings::current();
            if let Ok(mut applied) = init.warnings.lock() {
                if applied.clone().unwrap_or_default() != wanted
                    && guard.0.execute(&wanted.sql(), &[]).is_ok()
                {
                    *applied = Some(wanted);
                }
            }
            let result = call.run(&guard.0, f);
            let result = match result {
                Err(error) if !alive(&guard.0) => match init.reopen(&login) {
                    Ok(fresh) => {
                        guard.0 = fresh;
                        Err(format!("{error}\n{RECONNECTED}"))
                    }
                    Err(_) => Err(error),
                },
                other => other,
            };
            guard.1 = Instant::now();
            result
        });
        let joined = match limit {
            Some(limit) => tokio::time::timeout(limit, task).await.map_err(|_| {
                format!(
                    "Oracle antwortet nach {} Sekunden nicht mehr; die Verbindung ist vermutlich unterbrochen.",
                    limit.as_secs()
                )
            })?,
            None => task.await,
        };
        joined.map_err(|e| format!("Oracle-Task fehlgeschlagen: {e}"))?
    }

    async fn run_pooled<T, F>(&self, suffix: &str, capacity: usize, f: F) -> Result<T, String>
    where
        T: Send + 'static,
        F: FnOnce(&Connection) -> Result<T, String> + Send + 'static,
    {
        let pool = self
            .pool_state
            .shared(&format!("{}#{suffix}", self.key), || async {
                Ok(BlockingPool::<Connection>::new(capacity))
            })
            .await?;
        let call = CallGuard::current(suffix).killing(self.login());
        pool.run(|| self.open_raw(), alive, move |c| call.run(c, f))
            .await
    }

    async fn run_read<T, F>(&self, f: F) -> Result<T, String>
    where
        T: Send + 'static,
        F: FnOnce(&Connection) -> Result<T, String> + Send + 'static,
    {
        let pool = self
            .pool_state
            .shared(&format!("{}#read", self.key), || async {
                Ok(BlockingPool::<Connection>::new(3))
            })
            .await?;
        let call = CallGuard::current("read").killing(self.login());
        pool.run(
            || self.open_raw(),
            alive,
            move |c| match call.run(c, f) {
                Err(error) if !alive(c) => Err(error),
                result => Ok(result),
            },
        )
        .await?
    }

    async fn run_meta<T, F>(&self, f: F) -> Result<T, String>
    where
        T: Send + 'static,
        F: FnOnce(&Connection) -> Result<T, String> + Send + 'static,
    {
        self.run_pooled("meta", 3, f).await
    }

    async fn run_browse<T, F>(&self, f: F) -> Result<T, String>
    where
        T: Send + 'static,
        F: FnOnce(&Connection) -> Result<T, String> + Send + 'static,
    {
        self.run_pooled("browse", 2, f).await
    }

    async fn rows(&self, sql: String) -> Result<Vec<Row>, String> {
        self.run_meta(move |c| fetch(c, &sql)).await
    }

    async fn list_rows(&self, sql: String) -> Result<Vec<Row>, String> {
        self.run_meta(move |c| fetch_list(c, &sql)).await
    }

    async fn rows_bound(
        &self,
        sql: String,
        binds: Vec<(String, String)>,
    ) -> Result<Vec<Row>, String> {
        self.run_meta(move |c| fetch_bound(c, &sql, &binds)).await
    }

    async fn check_conditions(
        &self,
        schema: &str,
        table: Option<&str>,
    ) -> Result<std::collections::HashMap<(String, String), String>, String> {
        let mut scope = vec![("owner".to_string(), schema.to_string())];
        let only = match table {
            Some(table) => {
                scope.push(("tbl".to_string(), table.to_string()));
                " AND table_name = :tbl"
            }
            None => "",
        };
        Ok(self
            .rows_bound(
                format!("SELECT table_name, constraint_name, search_condition FROM all_constraints WHERE owner = :owner{only} AND constraint_type = 'C'"),
                scope,
            )
            .await?
            .iter()
            .map(|r| ((s(r, 0), s(r, 1)), s(r, 2)))
            .collect())
    }

    async fn mview_definition(&self, schema: &str, view: &str) -> Result<String, String> {
        self.rows(format!(
            "SELECT DBMS_METADATA.GET_DDL('MATERIALIZED_VIEW', mview_name, owner) FROM all_mviews WHERE owner = {} AND mview_name = {}",
            lit(schema),
            lit(view)
        ))
        .await?
        .first()
        .map(|r| format!("{};\n", s(r, 0).trim()))
        .ok_or_else(|| "View nicht gefunden".to_string())
    }

    async fn source_script(
        &self,
        owner: &str,
        name: &str,
        object_type: &str,
    ) -> Result<String, String> {
        let sql = format!(
            "SELECT text FROM all_source WHERE owner = {} AND name = {} AND type = {} ORDER BY line",
            lit(owner),
            lit(name),
            lit(object_type)
        );
        let rows = self.rows(sql).await?;
        if rows.is_empty() {
            return Err("Quelltext nicht verfügbar".to_string());
        }
        let source = rows.iter().map(|r| s(r, 0)).collect::<String>();
        Ok(create_script(owner, name, object_type, &source))
    }

    async fn schema_copy_definitions(
        &self,
        schema: &str,
        object_type: &str,
    ) -> Result<Vec<(String, String)>, String> {
        let owner = lit(schema);
        match object_type {
            "table" => {
                let sql = format!(
                    "SELECT c.table_name, LISTAGG(c.column_name || ' ' || c.data_type || CASE WHEN c.nullable = 'N' THEN ' NOT NULL' ELSE '' END, CHR(10) ON OVERFLOW TRUNCATE) WITHIN GROUP (ORDER BY c.column_id) \
                     FROM all_tab_columns c JOIN all_tables t ON t.owner = c.owner AND t.table_name = c.table_name \
                     WHERE c.owner = {owner} GROUP BY c.table_name ORDER BY c.table_name"
                );
                Ok(self
                    .rows(sql)
                    .await?
                    .iter()
                    .map(|r| (s(r, 0), s(r, 1)))
                    .collect())
            }
            "view" => {
                let sql = format!(
                    "SELECT view_name, text FROM all_views WHERE owner = {owner} ORDER BY view_name"
                );
                Ok(self
                    .rows(sql)
                    .await?
                    .iter()
                    .map(|r| (s(r, 0), s(r, 1)))
                    .collect())
            }
            "routine" | "package" => {
                let types = if object_type == "package" {
                    "('PACKAGE', 'PACKAGE BODY')"
                } else {
                    "('FUNCTION', 'PROCEDURE')"
                };
                let sql = format!(
                    "SELECT name, type, text FROM all_source WHERE owner = {owner} AND type IN {types} ORDER BY name, type, line"
                );
                let mut out: Vec<(String, String)> = Vec::new();
                let mut current: Option<(String, String, String)> = None;
                for r in self.rows(sql).await?.iter() {
                    let (name, kind, text) = (s(r, 0), s(r, 1), s(r, 2));
                    match current.as_mut() {
                        Some((n, k, buf)) if *n == name && *k == kind => buf.push_str(&text),
                        _ => {
                            if let Some((n, k, buf)) = current.take() {
                                push_script(&mut out, schema, n, &k, &buf);
                            }
                            current = Some((name, kind, text));
                        }
                    }
                }
                if let Some((n, k, buf)) = current.take() {
                    push_script(&mut out, schema, n, &k, &buf);
                }
                Ok(out)
            }
            other => Err(format!("Unbekannter Objekttyp: {other}")),
        }
    }

    async fn schema_copy_statements(
        &self,
        source_schema: &str,
        target_schema: &str,
        object_type: &str,
        name: &str,
    ) -> Result<Vec<String>, String> {
        let requalify = |sql: String| requalify(&sql, source_schema, target_schema);
        match object_type {
            "view" => Ok(vec![requalify(
                self.get_view_definition(source_schema, name).await?,
            )]),
            "routine" => {
                let kind = self
                    .rows(format!(
                        "SELECT object_type FROM all_objects WHERE owner = {} AND object_name = {} AND object_type IN ('FUNCTION', 'PROCEDURE')",
                        lit(source_schema),
                        lit(name)
                    ))
                    .await?
                    .first()
                    .map(|r| s(r, 0))
                    .ok_or_else(|| format!("Routine {source_schema}.{name} nicht gefunden."))?;
                Ok(vec![requalify(
                    self.source_script(source_schema, name, &kind).await?,
                )])
            }
            "package" => {
                let mut out = vec![requalify(
                    self.source_script(source_schema, name, "PACKAGE").await?,
                )];
                if let Ok(body) = self
                    .source_script(source_schema, name, "PACKAGE BODY")
                    .await
                {
                    out.push(requalify(body));
                }
                Ok(out)
            }
            other => Err(format!("Unbekannter Objekttyp: {other}")),
        }
    }

    async fn schema_copy_script(
        &self,
        target: &dyn DatabaseAdapter,
        source_schema: &str,
        target_schema: &str,
        object_type: &str,
        name: &str,
    ) -> Result<String, String> {
        check_copy_schemas(source_schema, target_schema)?;
        if object_type == "table" {
            return Ok(self
                .table_copy_plan(target, source_schema, target_schema, name)
                .await?
                .script());
        }
        Ok(self
            .schema_copy_statements(source_schema, target_schema, object_type, name)
            .await?
            .join("\n/\n\n"))
    }

    async fn exec(&self, sql: String) -> Result<u64, String> {
        let init = self.session_init().await?;
        let warnings =
            super::oracle_warnings::current().enabled() || init.has("SET PLSQL_WARNINGS");
        let (count, warning) = self
            .run_statement(sql.clone(), move |c| {
                let count = super::sql_log::logged(
                    "execute",
                    &sql,
                    |n: &u64| Some(*n),
                    || {
                        c.execute(&sql, &[])
                            .map_err(|e| explain_invalid(c, map_sql_err(e, &sql)))
                            .and_then(|st| st.row_count().map_err(map_err))
                    },
                )?;
                Ok((count, check_compile(c, &sql, warnings)?))
            })
            .await?;
        if let Some(warning) = warning {
            init.notice(&warning);
        }
        Ok(count)
    }

    fn objects_source(&self, schema: Option<&str>) -> String {
        let own = self
            .user
            .split_once('[')
            .map_or(self.user.as_str(), |(_, target)| {
                target.trim_end_matches(']')
            });
        match schema {
            Some(s) if !s.eq_ignore_ascii_case(own) => format!(
                "(SELECT owner, object_name, object_type, status FROM all_objects WHERE owner = {} AND object_name NOT LIKE 'BIN$%')",
                lit(s)
            ),
            _ => "(SELECT USER AS owner, object_name, object_type, status FROM user_objects WHERE object_name NOT LIKE 'BIN$%')"
                .to_string(),
        }
    }

    async fn object_states(&self, sql: String) -> Result<Vec<InvalidObjectInfo>, String> {
        Ok(self
            .rows(sql)
            .await?
            .iter()
            .map(|r| {
                let owner = s(r, 0);
                let name = s(r, 1);
                let object_type = s(r, 2);
                InvalidObjectInfo {
                    oid: format!("{owner}\u{1f}{name}\u{1f}{object_type}"),
                    schema: owner,
                    name,
                    object_type,
                    status: s(r, 3),
                }
            })
            .collect())
    }

    fn owner_filter(schema: Option<&str>, column: &str) -> String {
        match schema {
            Some(s) => format!("{column} = {}", lit(s)),
            None => format!("{column} = SYS_CONTEXT('USERENV', 'CURRENT_SCHEMA')"),
        }
    }

    fn catalog_owner_filter(schemas: &[String], column: &str) -> String {
        let owners = if schemas.is_empty() {
            "SELECT username FROM all_users WHERE oracle_maintained = 'N'".to_string()
        } else {
            schemas
                .iter()
                .map(|schema| lit(schema))
                .collect::<Vec<_>>()
                .join(", ")
        };
        format!(
            "({} OR {column} IN ({owners}))",
            Self::owner_filter(None, column)
        )
    }

    fn search_owner(schema: Option<&str>) -> String {
        match schema {
            Some(_) => Self::owner_filter(schema, "owner"),
            None => Self::catalog_owner_filter(&[], "owner"),
        }
    }

    async fn columns_where(
        &self,
        owners: &str,
        table: Option<&str>,
        table_type: Option<&str>,
    ) -> Result<Vec<ColumnInfo>, String> {
        let source = match table_type {
            Some(t) if t.eq_ignore_ascii_case("view") => {
                " JOIN all_views v ON v.owner = c.owner AND v.view_name = c.table_name"
            }
            None if table.is_some() => "",
            _ => " JOIN all_tables v ON v.owner = c.owner AND v.table_name = c.table_name",
        };
        let mut sql = format!("SELECT c.owner, c.table_name, c.column_name, c.data_type FROM all_tab_columns c{source} WHERE {owners}");
        if let Some(t) = table {
            sql.push_str(&format!(" AND c.table_name = {}", lit(t)));
        }
        sql.push_str(" ORDER BY c.owner, c.table_name, c.column_id");
        let rows = match table {
            Some(_) => self.rows(sql).await?,
            None => self.list_rows(sql).await?,
        };
        Ok(rows
            .iter()
            .map(|r| ColumnInfo {
                schema: s(r, 0),
                table: s(r, 1),
                name: s(r, 2),
                data_type: s(r, 3),
            })
            .collect())
    }

    async fn compile_body(&self, owner: &str, name: &str) -> Result<Option<CompileResult>, String> {
        if self
            .compile_state(owner, name, "PACKAGE BODY")
            .await?
            .0
            .is_none()
        {
            return Ok(None);
        }
        let oid = format!("{owner}\u{1f}{name}\u{1f}PACKAGE BODY");
        let mut body = self.compile_one(&oid, "package_body").await?;
        if body.status != "VALID" {
            body.message = Some(format!(
                "Die Spezifikation ist gültig, der Package Body danach aber INVALID: {}",
                body.message.unwrap_or_default()
            ));
            body.line = None;
            body.position = None;
        }
        Ok(Some(body))
    }

    async fn compile_one(&self, oid: &str, object_type: &str) -> Result<CompileResult, String> {
        self.compile_with_messages(oid, object_type, true)
            .await
            .map(|(result, _)| result)
    }

    async fn compile_with_messages(
        &self,
        oid: &str,
        object_type: &str,
        check_busy: bool,
    ) -> Result<(CompileResult, Vec<CompileMessage>), String> {
        let parts: Vec<&str> = oid.split('\u{1f}').collect();
        if parts.len() != 3 {
            return Err("Ungültige Objektreferenz".to_string());
        }
        let (owner, name) = (parts[0], parts[1]);
        let error_type = match parts[2].trim().to_uppercase() {
            t if !t.is_empty() => t,
            _ => match object_type {
                "package_spec" => "PACKAGE".to_string(),
                "package_body" => "PACKAGE BODY".to_string(),
                other => other.to_uppercase(),
            },
        };
        let (compile_kind, compile_part) = match error_type.as_str() {
            "PACKAGE" => ("PACKAGE", " SPECIFICATION"),
            "PACKAGE BODY" => ("PACKAGE", " BODY"),
            "TYPE BODY" => ("TYPE", " BODY"),
            "FUNCTION" | "PROCEDURE" | "TRIGGER" | "TYPE" | "VIEW" | "MATERIALIZED VIEW" => {
                (error_type.as_str(), "")
            }
            other => return Err(format!("Objekttyp {other} kann nicht kompiliert werden")),
        };
        let users = if check_busy {
            self.active_users(owner, name).await
        } else {
            None
        };
        if let Some(users) = users {
            return Err(format!("{error_type} {owner}.{name} wird gerade ausgeführt: {users}. Kompilieren würde bis zum Ende warten (ORA-04021); später erneut versuchen oder die Sitzung unter Sitzungen & Locks beenden."));
        }
        let compile_error = self
            .exec(format!(
                "ALTER {} {}.{} COMPILE{}",
                compile_kind,
                quote(owner),
                quote(name),
                compile_part
            ))
            .await
            .err();
        let (status, messages) = self.compile_state(owner, name, &error_type).await?;
        let Some(status) = status else {
            return Err(compile_error
                .unwrap_or_else(|| format!("{error_type} {owner}.{name} nicht gefunden")));
        };
        if messages.is_empty() {
            if let Some(message) = compile_error {
                return Err(message);
            }
            return Ok((
                CompileResult {
                    status,
                    message: None,
                    line: None,
                    position: None,
                },
                messages,
            ));
        }
        let first = messages
            .iter()
            .find(|m| m.error && !is_follow_up(&m.text))
            .or_else(|| messages.iter().find(|m| m.error))
            .unwrap_or(&messages[0]);
        let result = CompileResult {
            line: first.line.parse::<i32>().ok(),
            position: first.position.parse::<i32>().ok(),
            message: Some(compile_details(&messages)),
            status,
        };
        Ok((result, messages))
    }

    async fn compile_state(
        &self,
        owner: &str,
        name: &str,
        object_type: &str,
    ) -> Result<(Option<String>, Vec<CompileMessage>), String> {
        let rows = self
            .rows(format!(
                "SELECT o.status, e.line, e.position, e.attribute, e.text FROM all_objects o \
                 LEFT JOIN all_errors e ON e.owner = o.owner AND e.name = o.object_name AND e.type = o.object_type \
                 WHERE o.owner = {} AND o.object_name = {} AND o.object_type = {} ORDER BY e.sequence",
                lit(owner),
                lit(name),
                lit(object_type)
            ))
            .await?;
        let status = rows.first().map(|r| s(r, 0));
        let messages = rows
            .iter()
            .filter(|r| !s(r, 4).is_empty())
            .map(|r| CompileMessage {
                line: s(r, 1),
                position: s(r, 2),
                error: s(r, 3) == "ERROR",
                text: s(r, 4),
            })
            .collect();
        Ok((status, messages))
    }

    async fn caller_impact(&self, owner: &str, name: &str) -> Result<Vec<String>, String> {
        let deps = self
            .rows(format!(
                "SELECT * FROM (SELECT d.owner, d.name, d.type FROM all_dependencies d \
                 JOIN all_objects o ON o.owner = d.owner AND o.object_name = d.name AND o.object_type = d.type \
                 WHERE d.referenced_owner = {} AND d.referenced_name = {} \
                   AND d.type IN ('FUNCTION','PROCEDURE','PACKAGE','PACKAGE BODY') \
                   AND o.status <> 'VALID' \
                   AND NOT (d.owner = d.referenced_owner AND d.name = d.referenced_name AND d.type = d.referenced_type) \
                 ORDER BY d.owner, d.type, d.name) WHERE ROWNUM <= 30",
                lit(owner),
                lit(name)
            ))
            .await
            .unwrap_or_default();
        let mut messages = Vec::new();
        for row in deps {
            let (dep_owner, dep_name, dep_kind) = (s(&row, 0), s(&row, 1), s(&row, 2));
            let object_arg = match dep_kind.to_uppercase().as_str() {
                "PACKAGE" => "package_spec",
                "PACKAGE BODY" => "package_body",
                "FUNCTION" => "function",
                "PROCEDURE" => "procedure",
                _ => continue,
            };
            let oid = format!("{dep_owner}\u{1f}{dep_name}\u{1f}{dep_kind}");
            let Ok((_, errors)) = self.compile_with_messages(&oid, object_arg, false).await else {
                continue;
            };
            let label = caller_label(&dep_owner, &dep_name, &dep_kind);
            messages.extend(
                shown_messages(&errors)
                    .iter()
                    .filter(|m| m.error)
                    .map(|m| format!("{label}: {}", m.text.trim()))
                    .filter(|line| !line.ends_with(": ")),
            );
        }
        Ok(messages)
    }
}

fn percent(value: &str) -> String {
    url::form_urlencoded::parse(format!("v={}", value.replace('+', "%2B")).as_bytes())
        .next()
        .map(|(_, v)| v.into_owned())
        .unwrap_or_else(|| value.to_string())
}

fn ezconnect_endpoint(value: &str) -> Option<(String, u16)> {
    let rest = value.trim().strip_prefix("//").unwrap_or(value.trim());
    if rest.is_empty() || rest.starts_with('(') {
        return None;
    }
    let (head, service) = match rest.rfind('/') {
        Some(slash) => (&rest[..slash], rest[slash + 1..].trim()),
        None => {
            let mut parts = rest.split(':');
            match (parts.next(), parts.next(), parts.next(), parts.next()) {
                (Some(host), Some(port), Some(_), None) => {
                    return Some((host.trim().to_string(), port.trim().parse().ok()?));
                }
                _ => return None,
            }
        }
    };
    if head.trim().is_empty() || service.is_empty() {
        return None;
    }
    let (host, port) = match head.trim().rsplit_once(':') {
        Some((host, port)) => (host.trim(), port.trim().parse().ok()?),
        None => (head.trim(), 1521),
    };
    if host.is_empty() {
        return None;
    }
    Some((host.to_string(), port))
}

fn check_copy_schemas(source_schema: &str, target_schema: &str) -> Result<(), String> {
    if source_schema.is_empty() || target_schema.is_empty() {
        return Err("Quell- und Zielschema müssen gewählt sein.".to_string());
    }
    if source_schema == target_schema {
        return Err("Quell- und Zielschema sind identisch.".to_string());
    }
    Ok(())
}

pub(crate) fn script_error(error: String, index: usize, total: usize) -> String {
    if total <= 1 {
        return error;
    }
    format!(
        "Anweisung {} von {total} fehlgeschlagen ({index} bereits ausgeführt): {error}",
        index + 1
    )
}

pub(crate) fn add_affected(total: Option<u64>, rows: Option<u64>) -> Option<u64> {
    match (total, rows) {
        (Some(total), Some(rows)) => Some(total.saturating_add(rows)),
        (total, rows) => total.or(rows),
    }
}

pub(crate) fn combine_script_results(prior: Option<u64>, mut last: QueryResult) -> QueryResult {
    if last.columns.is_empty() {
        last.rows_affected = add_affected(prior, last.rows_affected);
    }
    last
}

fn implicit_results(
    c: &Connection,
    sql: &str,
    limit: usize,
) -> Result<Option<(Vec<String>, Vec<Vec<serde_json::Value>>, usize)>, String> {
    let mut stmt = c.statement(sql).build().map_err(|e| map_sql_err(e, sql))?;
    stmt.execute(&[])
        .map_err(|e| explain_invalid(c, map_sql_err(e, sql)))?;
    let mut first = None;
    let mut extra = 0;
    while let Some(mut cursor) = stmt
        .implicit_result()
        .or_else(|e| match e.to_string().contains("DPI-1050") {
            true => Ok(None),
            false => Err(e),
        })
        .map_err(map_err)?
    {
        if first.is_some() {
            extra += 1;
            continue;
        }
        first = Some(read_grid(cursor.query().map_err(map_err)?, limit)?);
    }
    Ok(first.map(|(columns, rows)| (columns, rows, extra)))
}

async fn execute_one(adapter: &OracleAdapter, sql: &str) -> Result<QueryResult, String> {
    let start = std::time::Instant::now();
    let statement = prepare(sql);
    if is_query(&statement) {
        let limit = super::execution::row_limit();
        let read =
            |statement: String| move |c: &Connection| run_query_named(c, &statement, &[], limit);
        let pooled = super::execution::parallel_reads() && adapter.session_init().await?.plain();
        let (columns, rows) = match pooled {
            true => match adapter.run_read(read(statement.clone())).await {
                Err(error) if error.contains("ORA-02391") => adapter.run(read(statement)).await?,
                result => result?,
            },
            false => adapter.run(read(statement)).await?,
        };
        return Ok(QueryResult {
            rows: rows_to_objects(&columns, rows),
            columns,
            rows_affected: None,
            execution_time_ms: start.elapsed().as_millis() as u64,
            truncated: false,
        });
    }
    adapter.session_init().await?.touch();
    let plsql = is_plsql(&statement);
    if matches!(sql::first_word(&statement).as_str(), "BEGIN" | "DECLARE") {
        let limit = super::execution::row_limit();
        let block = statement.clone();
        let implicit = adapter
            .run_statement(statement, move |c| {
                super::sql_log::logged(
                    "execute",
                    &block,
                    |_| None,
                    || implicit_results(c, &block, limit),
                )
            })
            .await?;
        if let Some((columns, rows, extra)) = implicit {
            if extra > 0 {
                adapter.session_init().await?.notice(&format!(
                    "{extra} weitere Ergebnismenge(n) aus DBMS_SQL.RETURN_RESULT werden nicht angezeigt."
                ));
            }
            return Ok(QueryResult {
                rows: rows_to_objects(&columns, rows),
                columns,
                rows_affected: None,
                execution_time_ms: start.elapsed().as_millis() as u64,
                truncated: false,
            });
        }
        return Ok(QueryResult {
            columns: vec![],
            rows: vec![],
            rows_affected: None,
            execution_time_ms: start.elapsed().as_millis() as u64,
            truncated: false,
        });
    }
    let affected = adapter.exec(statement).await?;
    Ok(QueryResult {
        columns: vec![],
        rows: vec![],
        rows_affected: (!plsql).then_some(affected),
        execution_time_ms: start.elapsed().as_millis() as u64,
        truncated: false,
    })
}

#[async_trait]
impl DatabaseAdapter for OracleAdapter {
    async fn test_connection(&self) -> Result<(), String> {
        self.rows("SELECT 1 FROM dual".to_string())
            .await
            .map(|_| ())
    }

    async fn list_databases(&self) -> Result<Vec<String>, String> {
        Ok(self
            .rows("SELECT SYS_CONTEXT('USERENV', 'DB_NAME') FROM dual".to_string())
            .await?
            .iter()
            .map(|r| s(r, 0))
            .collect())
    }

    async fn list_proxy_users(&self) -> Result<Vec<ProxyUserInfo>, String> {
        Ok(self
            .rows("SELECT client FROM user_proxies ORDER BY client".to_string())
            .await?
            .iter()
            .map(|r| ProxyUserInfo {
                name: s(r, 0),
                category: "user",
                bypasses_rls: false,
            })
            .collect())
    }

    async fn list_principals(&self) -> Result<super::principals::PrincipalList, String> {
        self.principals().await
    }

    async fn principal_detail(
        &self,
        kind: &str,
        name: &str,
    ) -> Result<super::principals::PrincipalDetail, String> {
        self.principal(kind, name).await
    }

    async fn principal_options(&self) -> Result<super::principals::PrincipalOptions, String> {
        self.security_options().await
    }

    async fn list_grantable_objects(
        &self,
        owner: &str,
        search: &str,
    ) -> Result<Vec<super::principals::GrantableObject>, String> {
        self.grantable_objects(owner, search).await
    }

    async fn apply_principal_change(
        &self,
        change: &super::principals::PrincipalChange,
        dry_run: bool,
    ) -> Result<Vec<String>, String> {
        self.change_principal(change, dry_run).await
    }

    async fn list_schemas(&self) -> Result<Vec<String>, String> {
        Ok(self
            .rows("SELECT username FROM all_users WHERE oracle_maintained = 'N' OR username = SYS_CONTEXT('USERENV', 'CURRENT_SCHEMA') ORDER BY username".to_string())
            .await?
            .iter()
            .map(|r| s(r, 0))
            .collect())
    }

    async fn list_tables(&self, schema: Option<&str>) -> Result<Vec<TableInfo>, String> {
        let sql = format!(
            "SELECT owner, table_name FROM all_tables WHERE {} AND {USER_TABLES} ORDER BY table_name",
            Self::owner_filter(schema, "owner")
        );
        Ok(self
            .list_rows(sql)
            .await?
            .iter()
            .map(|r| TableInfo {
                schema: s(r, 0),
                name: s(r, 1),
            })
            .collect())
    }

    async fn catalog_fingerprint(&self) -> Result<Option<String>, String> {
        let rows = self
            .rows(format!(
                "SELECT COUNT(*) || ':' || SUM(ORA_HASH(owner || '.' || object_name || TO_CHAR(last_ddl_time, 'YYYYMMDDHH24MISS'))), CASE WHEN MAX(last_ddl_time) >= SYSDATE - 2 / 86400 THEN 1 ELSE 0 END FROM all_objects WHERE {} AND object_type = 'TABLE'",
                Self::catalog_owner_filter(&[], "owner")
            ))
            .await?;
        Ok(rows
            .first()
            .filter(|row| s(row, 1) == "0")
            .map(|row| s(row, 0)))
    }

    async fn list_columns(
        &self,
        schema: Option<&str>,
        table: Option<&str>,
        table_type: Option<&str>,
    ) -> Result<Vec<ColumnInfo>, String> {
        self.columns_where(&Self::owner_filter(schema, "c.owner"), table, table_type)
            .await
    }

    async fn search_columns(
        &self,
        schema: Option<&str>,
        term: &str,
        limit: i64,
    ) -> Result<Vec<super::ColumnMatch>, String> {
        let owner = Self::search_owner(schema);
        let term = term.to_string();
        self.run_read(move |c| search::columns(c, &owner, &term, limit))
            .await
    }

    async fn search_source(
        &self,
        schema: Option<&str>,
        term: &str,
        limit: i64,
    ) -> Result<super::SourceSearch, String> {
        let owner = Self::search_owner(schema);
        let term = term.to_string();
        let cancel = super::execution::active_cancellation();
        self.run_read(move |c| search::source(c, &owner, &term, limit, cancel.as_ref()))
            .await
    }

    async fn list_catalog_columns(&self, schemas: &[String]) -> Result<Vec<ColumnInfo>, String> {
        self.columns_where(&Self::catalog_owner_filter(schemas, "c.owner"), None, None)
            .await
    }

    async fn fetch_rows(
        &self,
        schema: &str,
        table: &str,
        filter: Option<&str>,
        limit: i64,
        offset: i64,
        order_by: Option<&str>,
        order_desc: bool,
        is_view: bool,
        allow_raw_filter: bool,
    ) -> Result<TableData, String> {
        self.browse_rows(
            schema,
            table,
            filter,
            limit,
            offset,
            order_by,
            order_desc,
            is_view,
            allow_raw_filter,
            None,
        )
        .await
    }

    async fn fetch_rows_after(
        &self,
        r: &super::transaction::TransactionTableRead,
        after: &super::PageBoundary,
    ) -> Result<TableData, String> {
        self.browse_rows(
            &r.schema,
            &r.table,
            r.filter.as_deref(),
            r.limit,
            r.offset,
            r.order_by.as_deref(),
            r.order_desc,
            r.is_view,
            r.allow_raw,
            Some(after),
        )
        .await
    }

    async fn fetch_rows_json(
        &self,
        schema: &str,
        table: &str,
        filter: Option<&str>,
        limit: i64,
        offset: i64,
        order_by: Option<&str>,
        order_desc: bool,
        is_view: bool,
        allow_raw_filter: bool,
    ) -> Result<String, String> {
        self.browse_rows_json(
            schema,
            table,
            filter,
            limit,
            offset,
            order_by,
            order_desc,
            is_view,
            allow_raw_filter,
            None,
        )
        .await
    }

    async fn fetch_rows_after_json(
        &self,
        r: &super::transaction::TransactionTableRead,
        after: &super::PageBoundary,
    ) -> Result<String, String> {
        self.browse_rows_json(
            &r.schema,
            &r.table,
            r.filter.as_deref(),
            r.limit,
            r.offset,
            r.order_by.as_deref(),
            r.order_desc,
            r.is_view,
            r.allow_raw,
            Some(after),
        )
        .await
    }
    async fn count_rows(
        &self,
        schema: &str,
        table: &str,
        filter: Option<&str>,
        allow_raw_filter: bool,
    ) -> Result<i64, String> {
        let sql = format!(
            "SELECT COUNT(*) FROM {}.{}{}",
            quote(schema),
            quote(table),
            where_clause(filter, allow_raw_filter)?
        );
        Ok(self
            .run_browse(move |c| fetch(c, &sql))
            .await?
            .first()
            .map(|r| i(r, 0))
            .unwrap_or(0))
    }

    async fn count_rows_capped(
        &self,
        schema: &str,
        table: &str,
        filter: Option<&str>,
        allow_raw_filter: bool,
        cap: i64,
    ) -> Result<super::RowCount, String> {
        let kind = super::DatabaseKind::Oracle;
        let where_sql = where_clause(filter, allow_raw_filter)?;
        let target = format!("{}.{}", quote(schema), quote(table));
        let sql = super::capped_count_query(kind, &target, &where_sql, cap).unwrap_or_default();
        let count = self
            .run_browse(move |c| fetch(c, &sql))
            .await?
            .first()
            .map(|r| i(r, 0))
            .unwrap_or(0);
        let mut estimate = None;
        if count > cap && where_sql.is_empty() {
            if let Some(sql) = super::row_estimate_query(kind, schema, table, &target) {
                estimate = self
                    .run_browse(move |c| fetch(c, &sql))
                    .await
                    .ok()
                    .and_then(|rows| rows.first().map(|r| i(r, 0)));
            }
        }
        Ok(super::postgres::capped_count(
            count,
            estimate,
            cap,
            !where_sql.is_empty(),
        ))
    }

    async fn execute_query(&self, sql: &str) -> Result<QueryResult, String> {
        let start = std::time::Instant::now();
        let mut statements = sql::split_statements(sql);
        if statements.is_empty() {
            if sql::split_items(sql).iter().any(|(sqlplus, _)| *sqlplus) {
                return Err(SQLPLUS_ONLY.to_string());
            }
            statements.push(sql.to_string());
        }
        let total = statements.len();
        let mut affected: Option<u64> = None;
        let last = statements.pop().unwrap_or_default();
        for (index, statement) in statements.iter().enumerate() {
            let result = execute_one(self, statement)
                .await
                .map_err(|error| script_error(error, index, total))?;
            affected = add_affected(affected, result.rows_affected);
        }
        let result = execute_one(self, &last)
            .await
            .map_err(|error| script_error(error, total - 1, total))?;
        let mut result = combine_script_results(affected, result);
        result.execution_time_ms = start.elapsed().as_millis() as u64;
        Ok(result)
    }

    async fn execute_query_json(
        &self,
        sql: &str,
        cap: Option<usize>,
    ) -> Result<super::RawQueryResult, String> {
        let start = std::time::Instant::now();
        let mut statements = sql::split_statements(sql);
        if statements.is_empty() {
            if sql::split_items(sql).iter().any(|(sqlplus, _)| *sqlplus) {
                return Err(SQLPLUS_ONLY.to_string());
            }
            statements.push(sql.to_string());
        }
        if statements.len() == 1 {
            let statement = prepare(&statements[0]);
            if is_query(&statement) {
                let limit = cap.map_or_else(super::execution::row_limit, |c| c + 1);
                let read =
                    |stmt: String| move |c: &Connection| run_query_named(c, &stmt, &[], limit);
                let pooled =
                    super::execution::parallel_reads() && self.session_init().await?.plain();
                let (columns, rows) = match pooled {
                    true => match self.run_read(read(statement.clone())).await {
                        Err(error) if error.contains("ORA-02391") => {
                            self.run(read(statement)).await?
                        }
                        result => result?,
                    },
                    false => self.run(read(statement)).await?,
                };
                return Ok(super::json_stream::serialize_grid_query_json(
                    &columns,
                    &rows,
                    None,
                    start.elapsed().as_millis() as u64,
                    cap,
                    false,
                ));
            }
        }
        let result = match cap {
            Some(cap) => super::execution::with_row_limit(cap + 1, self.execute_query(sql)).await?,
            None => self.execute_query(sql).await?,
        };
        super::RawQueryResult::from_query_result(result, cap)
    }

    async fn execute_query_with_params(
        &self,
        sql: &str,
        params: &[Option<String>],
    ) -> Result<QueryResult, String> {
        let start = std::time::Instant::now();
        let (statement, indexes) = sql::bind_statement(sql, params.len())?;
        let values = params.to_vec();
        let limit = super::execution::row_limit();
        self.run_statement(statement.clone(), move |conn| {
            let names: Vec<String> = indexes
                .iter()
                .map(|index| format!("l8db_{index}"))
                .collect();
            let binds: Vec<(&str, &dyn oracle::sql_type::ToSql)> = names
                .iter()
                .zip(&indexes)
                .map(|(name, index)| {
                    (
                        name.as_str(),
                        &values[index - 1] as &dyn oracle::sql_type::ToSql,
                    )
                })
                .collect();
            if is_query(&statement) {
                let (columns, rows) = run_query_named(conn, &statement, &binds, limit)?;
                Ok(QueryResult {
                    rows: rows_to_objects(&columns, rows),
                    columns,
                    rows_affected: None,
                    execution_time_ms: start.elapsed().as_millis() as u64,
                    truncated: false,
                })
            } else {
                let affected = conn
                    .execute_named(&statement, &binds)
                    .map_err(|e| map_sql_err(e, &statement))?
                    .row_count()
                    .map_err(map_err)?;
                Ok(QueryResult {
                    columns: vec![],
                    rows: vec![],
                    rows_affected: Some(affected),
                    execution_time_ms: start.elapsed().as_millis() as u64,
                    truncated: false,
                })
            }
        })
        .await
    }

    async fn execute_script(&self, sql: &str) -> Result<Vec<super::ScriptStatementResult>, String> {
        let mut results = Vec::new();
        for statement in sql::split_statements(sql) {
            let result = self.execute_query(&statement).await;
            results.push(super::ScriptStatementResult {
                statement,
                success: result.is_ok(),
                rows_affected: result.as_ref().ok().and_then(|r| r.rows_affected),
                error: result.err(),
            });
        }
        Ok(results)
    }

    async fn execute_with_binds(
        &self,
        sql: &str,
        binds: &[super::BindVariable],
    ) -> Result<super::BoundResult, String> {
        let sql = sql.to_string();
        let binds = binds.to_vec();
        let limit = super::execution::row_limit();
        self.run_statement(sql.clone(), move |c| execute_binds(c, &sql, &binds, limit))
            .await
    }

    async fn validate_sql(&self, sql: &str) -> Result<(), String> {
        let mut statements = Vec::new();
        for raw in sql::split_statements(sql) {
            let statement = prepare(&raw);
            if !statement.trim().is_empty() {
                statements.push(statement);
            }
        }
        self.run_meta(move |c| {
            let mut plan = Vec::new();
            let mut alters = Vec::new();
            let mut sequences = Vec::new();
            statements.iter().try_for_each(|statement| {
                if let Some(alter) = sql::alter_table(statement) {
                    alters.push((statement.clone(), alter));
                    Ok(())
                } else if let Some(alter) = sql::alter_sequence(statement) {
                    sequences.push((statement.clone(), alter));
                    Ok(())
                } else {
                    plan_statement(c, statement, &mut plan)
                }
            })?;
            run_temps(c, &plan)?;
            check_alter_tables(c, &alters)?;
            check_alter_sequences(c, &sequences)
        })
        .await
    }

    async fn set_server_output(&self, enabled: bool) -> Result<(), String> {
        let sql = if enabled {
            "BEGIN DBMS_OUTPUT.ENABLE(NULL); END;"
        } else {
            "BEGIN DBMS_OUTPUT.DISABLE; END;"
        };
        self.run(move |c| c.execute(sql, &[]).map(|_| ()).map_err(map_err))
            .await?;
        self.session_init()
            .await?
            .remember("DBMS_OUTPUT", enabled.then(|| sql.to_string()));
        Ok(())
    }

    async fn take_server_output(&self) -> Result<Vec<ServerMessage>, String> {
        let init = self.session_init().await?;
        let lines = if init.has("DBMS_OUTPUT") {
            self.run(|c| read_output(c)).await?
        } else {
            Vec::new()
        };
        let notices = init.take_notices();
        Ok(notices
            .into_iter()
            .map(|message| ServerMessage {
                level: "WARNING".to_string(),
                message,
                detail: None,
            })
            .chain(output_messages(lines))
            .collect())
    }

    async fn list_views(&self, schema: Option<&str>) -> Result<Vec<TableInfo>, String> {
        let owner = Self::owner_filter(schema, "owner");
        let sql = format!(
            "SELECT owner, view_name FROM all_views WHERE {owner} UNION ALL SELECT owner, object_name FROM all_objects WHERE {owner} AND object_type = 'MATERIALIZED VIEW' ORDER BY 2"
        );
        Ok(self
            .rows(sql)
            .await?
            .iter()
            .map(|r| TableInfo {
                schema: s(r, 0),
                name: s(r, 1),
            })
            .collect())
    }

    async fn list_materialized_views(
        &self,
        schema: Option<&str>,
    ) -> Result<Vec<super::MatviewInfo>, String> {
        let sql = format!(
            "SELECT owner, mview_name, CASE WHEN last_refresh_date IS NULL THEN 0 ELSE 1 END FROM all_mviews WHERE {} ORDER BY mview_name",
            Self::owner_filter(schema, "owner")
        );
        Ok(self
            .rows(sql)
            .await?
            .iter()
            .map(|r| super::MatviewInfo {
                schema: s(r, 0),
                name: s(r, 1),
                is_populated: i(r, 2) == 1,
                definition: None,
            })
            .collect())
    }

    async fn get_view_definition(&self, schema: &str, view: &str) -> Result<String, String> {
        let filter = format!("owner = {} AND view_name = {}", lit(schema), lit(view));
        let columns_sql = format!(
            "SELECT column_name FROM all_tab_columns WHERE owner = {} AND table_name = {} ORDER BY column_id",
            lit(schema),
            lit(view)
        );
        let fast = self
            .rows(format!(
                "SELECT 0, text_vc, bequeath, CASE WHEN NVL(LENGTHB(text_vc), 0) >= NVL(text_length, 0) AND NVL(LENGTHB(text_vc), 0) < 3997 THEN 1 ELSE 0 END FROM all_views WHERE {filter} \
                 UNION ALL SELECT column_id, column_name, NULL, NULL FROM all_tab_columns WHERE owner = {} AND table_name = {} ORDER BY 1",
                lit(schema),
                lit(view)
            ))
            .await;
        let (text, bequeath, columns) = match fast {
            Ok(rows) => {
                let Some((text, bequeath, complete)) = rows
                    .first()
                    .filter(|r| i(r, 0) == 0)
                    .map(|r| (s(r, 1), s(r, 2), i(r, 3) == 1))
                else {
                    return self.mview_definition(schema, view).await;
                };
                let columns: Vec<String> = rows[1..].iter().map(|r| s(r, 1)).collect();
                drop(rows);
                let text = if complete {
                    text
                } else {
                    self.rows(format!("SELECT text FROM all_views WHERE {filter}"))
                        .await?
                        .first()
                        .map(|r| s(r, 0))
                        .ok_or_else(|| "View nicht gefunden".to_string())?
                };
                (text, bequeath, columns)
            }
            Err(_) => {
                let found = match self
                    .rows(format!(
                        "SELECT text, bequeath FROM all_views WHERE {filter}"
                    ))
                    .await
                {
                    Ok(rows) => rows.first().map(|r| (s(r, 0), s(r, 1))),
                    Err(_) => self
                        .rows(format!("SELECT text FROM all_views WHERE {filter}"))
                        .await?
                        .first()
                        .map(|r| (s(r, 0), String::new())),
                };
                let Some((text, bequeath)) = found else {
                    return self.mview_definition(schema, view).await;
                };
                let columns = self
                    .rows(columns_sql)
                    .await?
                    .iter()
                    .map(|r| s(r, 0))
                    .collect();
                (text, bequeath, columns)
            }
        };
        let bequeath = Some(bequeath).filter(|b| !b.is_empty());
        Ok(view_create_script(
            schema,
            view,
            &columns,
            bequeath.as_deref(),
            &text,
        ))
    }

    async fn get_table_ddl(&self, schema: &str, table: &str) -> Result<String, String> {
        let (owner, name) = (schema.to_string(), table.to_string());
        self.run_meta(move |c| table_script(c, &owner, &name)).await
    }

    async fn update_view_definition(
        &self,
        schema: &str,
        view: &str,
        body: &str,
        dry_run: bool,
    ) -> Result<(), String> {
        let body = body.trim().trim_end_matches(';').trim_end();
        let is_ddl = body
            .get(..6)
            .is_some_and(|h| h.eq_ignore_ascii_case("create"));
        if dry_run {
            let select = if is_ddl { view_select_body(body) } else { body };
            let select = select.to_string();
            return self.run(move |c| parse_only(c, &select)).await;
        }
        let ddl = if is_ddl {
            body.to_string()
        } else {
            format!(
                "CREATE OR REPLACE VIEW {}.{} AS {}",
                quote(schema),
                quote(view),
                body
            )
        };
        self.exec(ddl).await.map(|_| ())
    }

    async fn list_functions(&self, schema: Option<&str>) -> Result<Vec<FunctionInfo>, String> {
        let sql = format!("SELECT owner, object_name, object_type, status FROM {} WHERE object_type IN ('FUNCTION', 'PACKAGE') ORDER BY object_name", self.objects_source(schema));
        Ok(self
            .list_rows(sql)
            .await?
            .iter()
            .map(|r| FunctionInfo {
                oid: format!("{}\u{1f}{}\u{1f}{}", s(r, 0), s(r, 1), s(r, 2)),
                schema: s(r, 0),
                name: s(r, 1),
                identity_args: String::new(),
                return_type: s(r, 2),
                language: "PL/SQL".to_string(),
            })
            .collect())
    }

    async fn list_package_members(
        &self,
        schema: Option<&str>,
    ) -> Result<Vec<PackageMemberInfo>, String> {
        let sql = format!(
            "SELECT DISTINCT owner, object_name, procedure_name FROM all_procedures WHERE {} AND object_type = 'PACKAGE' AND procedure_name IS NOT NULL ORDER BY object_name, procedure_name",
            match schema {
                Some(_) => Self::owner_filter(schema, "owner"),
                None => "owner = USER".to_string(),
            }
        );
        Ok(self
            .list_rows(sql)
            .await?
            .iter()
            .map(|r| PackageMemberInfo {
                schema: s(r, 0),
                package: s(r, 1),
                name: s(r, 2),
            })
            .collect())
    }

    async fn get_function_definition(&self, oid: &str) -> Result<String, String> {
        let parts: Vec<&str> = oid.split('\u{1f}').collect();
        if parts.len() != 3 {
            return Err("Ungültige Objektreferenz".to_string());
        }
        self.source_script(parts[0], parts[1], parts[2]).await
    }

    async fn list_procedures(&self, schema: Option<&str>) -> Result<Vec<FunctionInfo>, String> {
        let sql = format!("SELECT owner, object_name, object_type, status FROM {} WHERE object_type = 'PROCEDURE' ORDER BY object_name", self.objects_source(schema));
        Ok(self
            .list_rows(sql)
            .await?
            .iter()
            .map(|r| FunctionInfo {
                oid: format!("{}\u{1f}{}\u{1f}{}", s(r, 0), s(r, 1), s(r, 2)),
                schema: s(r, 0),
                name: s(r, 1),
                identity_args: String::new(),
                return_type: "PROCEDURE".to_string(),
                language: "PL/SQL".to_string(),
            })
            .collect())
    }

    async fn schema_catalog(
        &self,
        schema: &str,
        types: &[String],
    ) -> Result<Vec<super::schema_catalog::CatalogObject>, String> {
        self.schema_catalog_impl(schema, types).await
    }

    async fn schema_partition_ddl(
        &self,
        schema: &str,
        tables: &[String],
    ) -> Result<std::collections::BTreeMap<String, String>, String> {
        self.schema_partition_ddl_impl(schema, tables).await
    }

    async fn list_schema_copy_objects(
        &self,
        source_schema: &str,
        target_schema: &str,
        object_type: &str,
    ) -> Result<Vec<super::SchemaObjectEntry>, String> {
        let source = self
            .schema_copy_definitions(source_schema, object_type)
            .await?;
        let target = self
            .schema_copy_definitions(target_schema, object_type)
            .await?;
        Ok(source
            .into_iter()
            .map(|(name, definition)| {
                let rewritten = requalify(&definition, source_schema, target_schema);
                let (status, target_definition) =
                    match target.iter().find(|(other, _)| other == &name) {
                        None => ("missing", String::new()),
                        Some((_, def)) => {
                            let same = rewritten.split_whitespace().eq(def.split_whitespace());
                            (if same { "identical" } else { "different" }, def.clone())
                        }
                    };
                super::SchemaObjectEntry {
                    name,
                    object_type: object_type.to_string(),
                    status: status.to_string(),
                    source_definition: rewritten,
                    target_definition,
                }
            })
            .collect())
    }

    async fn preview_schema_object_copy(
        &self,
        source_schema: &str,
        target_schema: &str,
        object_type: &str,
        name: &str,
    ) -> Result<String, String> {
        self.schema_copy_script(self, source_schema, target_schema, object_type, name)
            .await
    }

    async fn preview_schema_object_copy_into(
        &self,
        target: &dyn DatabaseAdapter,
        source_schema: &str,
        target_schema: &str,
        object_type: &str,
        name: &str,
    ) -> Result<String, String> {
        self.schema_copy_script(target, source_schema, target_schema, object_type, name)
            .await
    }

    async fn copy_schema_table_data(
        &self,
        source_schema: &str,
        target_schema: &str,
        name: &str,
        limit: i64,
    ) -> Result<super::SchemaDataCopy, String> {
        self.copy_table_data(source_schema, target_schema, name, limit)
            .await
    }

    async fn execute_schema_object_copy(
        &self,
        source_schema: &str,
        target_schema: &str,
        object_type: &str,
        name: &str,
    ) -> Result<String, String> {
        check_copy_schemas(source_schema, target_schema)?;
        let exists = self
            .rows(format!(
                "SELECT 1 FROM all_objects WHERE owner = {} AND object_name = {} AND ROWNUM = 1",
                lit(target_schema),
                lit(name)
            ))
            .await?;
        if !exists.is_empty() {
            return Err(format!(
                "Namenskonflikt: {name} existiert bereits im Zielschema {target_schema}."
            ));
        }
        if object_type == "table" {
            return self
                .execute_table_copy(source_schema, target_schema, name)
                .await;
        }
        let statements = self
            .schema_copy_statements(source_schema, target_schema, object_type, name)
            .await?;
        for statement in &statements {
            execute_one(self, statement).await?;
        }
        Ok(statements.join("\n/\n\n"))
    }

    async fn list_object_grants(
        &self,
        schema: &str,
        name: &str,
    ) -> Result<Vec<ObjectGrantInfo>, String> {
        let rows = self.rows(format!(
            "SELECT grantee, privilege, grantor, grantable, CAST(NULL AS VARCHAR2(128)) AS column_name \
             FROM all_tab_privs WHERE table_schema = {0} AND table_name = {1} \
             UNION ALL \
             SELECT grantee, privilege, grantor, grantable, column_name \
             FROM all_col_privs WHERE table_schema = {0} AND table_name = {1} \
             ORDER BY 1, 2, 3, 5",
            lit(schema), lit(name)
        )).await?;
        rows.iter()
            .map(|row| {
                Ok(ObjectGrantInfo {
                    grantee: row.get(0).map_err(|e| e.to_string())?,
                    privilege: row.get(1).map_err(|e| e.to_string())?,
                    grantor: row.get(2).map_err(|e| e.to_string())?,
                    grantable: row.get::<_, String>(3).map_err(|e| e.to_string())? == "YES",
                    column_name: row.get(4).map_err(|e| e.to_string())?,
                })
            })
            .collect()
    }

    async fn list_used_by(&self, schema: &str, name: &str) -> Result<Vec<DependencyInfo>, String> {
        let deps = self
            .rows(format!(
                "SELECT h.owner, h.name, h.type, \
                        NVL((SELECT o.status FROM all_objects o WHERE o.owner = h.owner AND o.object_name = h.name AND o.object_type = h.type AND ROWNUM = 1), 'UNKNOWN'), \
                        h.lvl, h.via \
                 FROM (SELECT owner, name, type, LEVEL lvl, PRIOR owner || '.' || PRIOR name via, ROWNUM ord \
                       FROM all_dependencies \
                       WHERE ROWNUM <= {MAX_DEPENDENCY_ROWS} \
                       START WITH referenced_owner = {0} AND referenced_name = {1} \
                       CONNECT BY NOCYCLE PRIOR owner = referenced_owner AND PRIOR name = referenced_name \
                         AND PRIOR type = referenced_type AND (owner <> PRIOR owner OR name <> PRIOR name) \
                         AND LEVEL <= {MAX_DEPENDENCY_DEPTH}) h \
                 ORDER BY h.ord",
                lit(schema),
                lit(name)
            ))
            .await
            .map_err(|e| {
                format!("ALL_DEPENDENCIES ist nicht lesbar (fehlende Leserechte?): {e}")
            })?;
        let mut nearest = std::collections::HashMap::new();
        for r in &deps {
            let level = i(r, 4);
            nearest
                .entry((s(r, 0), s(r, 1), s(r, 2)))
                .and_modify(|best: &mut i64| *best = (*best).min(level))
                .or_insert(level);
        }
        let mut seen = std::collections::HashSet::new();
        let mut out: Vec<DependencyInfo> = deps
            .iter()
            .filter(|r| !(s(r, 0) == schema && s(r, 1) == name))
            .filter(|r| {
                let key = (s(r, 0), s(r, 1), s(r, 2));
                nearest.get(&key) == Some(&i(r, 4)) && seen.insert(key)
            })
            .map(|r| {
                let level = i(r, 4);
                DependencyInfo {
                    owner: s(r, 0),
                    name: s(r, 1),
                    object_type: s(r, 2).to_lowercase(),
                    status: s(r, 3),
                    relation: if level <= 1 {
                        "Abhängigkeit".to_string()
                    } else {
                        format!("indirekt (Ebene {level})")
                    },
                    oid: format!("{}\u{1f}{}\u{1f}{}", s(r, 0), s(r, 1), s(r, 2)),
                    detail: if level <= 1 {
                        String::new()
                    } else {
                        format!("über {}", s(r, 5))
                    },
                }
            })
            .collect();

        let fks = self
            .rows(format!(
                "SELECT c.owner, c.table_name, c.constraint_name, NVL(c.status, 'UNKNOWN') \
                 FROM all_constraints c \
                 JOIN all_constraints r ON r.owner = c.r_owner \
                   AND r.constraint_name = c.r_constraint_name \
                 WHERE c.constraint_type = 'R' AND r.owner = {} AND r.table_name = {} \
                 ORDER BY c.owner, c.table_name",
                lit(schema),
                lit(name)
            ))
            .await
            .unwrap_or_default();
        for r in fks.iter() {
            out.push(DependencyInfo {
                owner: s(r, 0),
                name: s(r, 1),
                object_type: "table".to_string(),
                status: s(r, 3),
                relation: "Fremdschlüssel".to_string(),
                oid: String::new(),
                detail: s(r, 2),
            });
        }
        Ok(out)
    }

    async fn list_synonyms(&self, schema: Option<&str>) -> Result<Vec<SynonymInfo>, String> {
        let rows = self
            .rows(format!(
                "SELECT s.owner, s.synonym_name, s.table_owner, s.table_name, s.db_link, \
                        NVL(o.object_type, 'UNKNOWN'), NVL(o.status, 'INVALID') \
                 FROM all_synonyms s \
                 LEFT JOIN all_objects o ON o.owner = s.table_owner \
                   AND o.object_name = s.table_name \
                   AND s.db_link IS NULL \
                   AND o.object_type NOT IN ('PACKAGE BODY', 'TYPE BODY') \
                 WHERE {} AND s.synonym_name NOT LIKE '/%' \
                 ORDER BY s.synonym_name",
                Self::owner_filter(schema, "s.owner")
            ))
            .await
            .map_err(|e| format!("ALL_SYNONYMS ist nicht lesbar (fehlende Leserechte?): {e}"))?;
        Ok(rows
            .iter()
            .map(|r| SynonymInfo {
                owner: s(r, 0),
                name: s(r, 1),
                target_owner: s(r, 2),
                target_name: s(r, 3),
                target_type: s(r, 5).to_lowercase(),
                db_link: s_opt(r, 4),
                status: s(r, 6),
            })
            .collect())
    }

    async fn list_scheduler_jobs(&self) -> Result<Vec<SchedulerJobInfo>, String> {
        let rows = self
            .rows(
                "SELECT j.owner, j.job_name, j.enabled, j.state, \
                        NVL(j.repeat_interval, NVL(j.schedule_name, ' ')), NVL(j.job_action, ' '), \
                        TO_CHAR(j.last_start_date, 'YYYY-MM-DD HH24:MI:SS'), \
                        TO_CHAR(j.next_run_date, 'YYYY-MM-DD HH24:MI:SS'), \
                        (SELECT status FROM (SELECT d.status FROM all_scheduler_job_run_details d \
                           WHERE d.owner = j.owner AND d.job_name = j.job_name \
                           ORDER BY d.log_date DESC) WHERE ROWNUM = 1), \
                        (SELECT additional_info FROM (SELECT d.additional_info FROM \
                           all_scheduler_job_run_details d \
                           WHERE d.owner = j.owner AND d.job_name = j.job_name \
                             AND d.status <> 'SUCCEEDED' \
                           ORDER BY d.log_date DESC) WHERE ROWNUM = 1) \
                 FROM all_scheduler_jobs j ORDER BY j.owner, j.job_name"
                    .to_string(),
            )
            .await
            .map_err(|e| {
                format!(
                    "Scheduler-Jobs sind nicht lesbar (Recht auf ALL_SCHEDULER_JOBS fehlt?): {e}"
                )
            })?;
        Ok(rows
            .iter()
            .map(|r| SchedulerJobInfo {
                id: format!("{}.{}", s(r, 0), s(r, 1)),
                owner: s(r, 0),
                name: s(r, 1),
                enabled: s(r, 2).eq_ignore_ascii_case("TRUE"),
                state: s(r, 3),
                schedule: s(r, 4).trim().to_string(),
                command: s(r, 5).trim().to_string(),
                last_run: s_opt(r, 6),
                last_status: s_opt(r, 8),
                last_error: s_opt(r, 9),
                next_run: s_opt(r, 7),
            })
            .collect())
    }

    async fn set_scheduler_job_enabled(&self, job_id: &str, enabled: bool) -> Result<(), String> {
        let action = if enabled { "ENABLE" } else { "DISABLE" };
        self.exec(format!(
            "BEGIN DBMS_SCHEDULER.{action}({}); END;",
            lit(job_id)
        ))
        .await
        .map(|_| ())
    }

    async fn run_scheduler_job(&self, job_id: &str) -> Result<(), String> {
        self.exec(format!(
            "BEGIN DBMS_SCHEDULER.RUN_JOB({}, FALSE); END;",
            lit(job_id)
        ))
        .await
        .map(|_| ())
    }

    async fn compile_object(&self, oid: &str, object_type: &str) -> Result<CompileResult, String> {
        let mut result = self.compile_one(oid, object_type).await?;
        if result.status != "VALID" {
            return Ok(result);
        }
        let parts: Vec<&str> = oid.split('\u{1f}').collect();
        let error_type = parts.get(2).map(|t| t.to_uppercase()).unwrap_or_default();
        let mut messages: Vec<String> = result.message.take().into_iter().collect();
        if error_type == "PACKAGE" {
            if let Some(mut body) = self.compile_body(parts[0], parts[1]).await? {
                messages.extend(body.message.take());
                if body.status != "VALID" {
                    body.message = Some(messages.join("\n"));
                    return Ok(body);
                }
            }
        }
        if matches!(error_type.as_str(), "FUNCTION" | "PROCEDURE" | "PACKAGE") {
            messages.extend(self.caller_impact(parts[0], parts[1]).await?);
        }
        result.message = (!messages.is_empty()).then(|| messages.join("\n"));
        Ok(result)
    }

    async fn list_invalid_objects(
        &self,
        schema: Option<&str>,
    ) -> Result<Vec<InvalidObjectInfo>, String> {
        self.object_states(format!(
            "SELECT owner, object_name, object_type, status FROM {} WHERE status = 'INVALID' AND object_type IN ('FUNCTION','PROCEDURE','PACKAGE','PACKAGE BODY','TRIGGER','VIEW','MATERIALIZED VIEW','TYPE','TYPE BODY','SYNONYM') ORDER BY object_type, object_name",
            self.objects_source(schema)
        ))
        .await
    }

    async fn list_debug_compiled(
        &self,
        schema: Option<&str>,
    ) -> Result<Vec<InvalidObjectInfo>, String> {
        self.object_states(format!(
            "SELECT p.owner, p.name, p.type, 'DEBUG' FROM all_plsql_object_settings p JOIN all_objects o ON o.owner = p.owner AND o.object_name = p.name AND o.object_type = p.type \
             WHERE {} AND o.status = 'VALID' AND p.name NOT LIKE 'BIN$%' AND (p.plsql_debug = 'TRUE' OR p.plsql_optimize_level < 2) ORDER BY p.type, p.name",
            Self::owner_filter(schema, "p.owner")
        ))
        .await
    }

    async fn list_compile_errors(
        &self,
        schema: Option<&str>,
    ) -> Result<Vec<CompileErrorInfo>, String> {
        let sql = format!(
            "SELECT owner, name, type, line, position, text, attribute FROM all_errors WHERE {} AND name NOT LIKE 'BIN$%' ORDER BY owner, name, type, sequence",
            Self::owner_filter(schema, "owner")
        );
        Ok(self
            .rows(sql)
            .await?
            .iter()
            .map(|r| CompileErrorInfo {
                schema: s(r, 0),
                name: s(r, 1),
                object_type: s(r, 2),
                line: s(r, 3).parse::<i32>().ok(),
                position: s(r, 4).parse::<i32>().ok(),
                message: s(r, 5),
                severity: s(r, 6),
            })
            .collect())
    }

    async fn compile_invalid_objects(
        &self,
        schema: Option<&str>,
    ) -> Result<Vec<InvalidCompileOutcome>, String> {
        let mut invalid = self.list_invalid_objects(schema).await?;
        invalid.sort_by_key(|item| compile_rank(&item.object_type));
        let busy = self.busy_objects(schema).await;
        let mut out = Vec::new();
        for item in invalid {
            if busy.contains(&(item.schema.clone(), item.name.clone())) {
                out.push(InvalidCompileOutcome {
                    message: Some(format!(
                        "{} {}.{} wird gerade ausgeführt und wurde übersprungen (ORA-04021).",
                        item.object_type, item.schema, item.name
                    )),
                    schema: item.schema,
                    name: item.name,
                    object_type: item.object_type,
                    oid: item.oid,
                    status: "INVALID".to_string(),
                    line: None,
                    position: None,
                });
                continue;
            }
            if item.object_type.eq_ignore_ascii_case("SYNONYM") {
                out.push(InvalidCompileOutcome {
                    schema: item.schema,
                    name: item.name,
                    object_type: item.object_type,
                    oid: item.oid,
                    status: "INVALID".to_string(),
                    message: Some("Synonyme können nicht kompiliert werden".to_string()),
                    line: None,
                    position: None,
                });
                continue;
            }
            let object_arg = match item.object_type.to_uppercase().as_str() {
                "PACKAGE" => "package_spec",
                "PACKAGE BODY" => "package_body",
                "FUNCTION" => "function",
                "PROCEDURE" => "procedure",
                "TRIGGER" => "trigger",
                "VIEW" => "view",
                "MATERIALIZED VIEW" => "view",
                "TYPE" => "type",
                "TYPE BODY" => "type_body",
                _ => "routine",
            };
            match self
                .compile_with_messages(&item.oid, object_arg, false)
                .await
                .map(|(result, _)| result)
            {
                Ok(res) => out.push(InvalidCompileOutcome {
                    schema: item.schema,
                    name: item.name,
                    object_type: item.object_type,
                    oid: item.oid,
                    status: res.status,
                    message: res.message,
                    line: res.line,
                    position: res.position,
                }),
                Err(e) => out.push(InvalidCompileOutcome {
                    schema: item.schema,
                    name: item.name,
                    object_type: item.object_type,
                    oid: item.oid,
                    status: "INVALID".to_string(),
                    message: Some(e),
                    line: None,
                    position: None,
                }),
            }
        }
        Ok(out)
    }

    async fn drop_table(&self, schema: &str, table: &str) -> Result<(), String> {
        self.exec(format!(
            "DROP TABLE {}.{} CASCADE CONSTRAINTS",
            quote(schema),
            quote(table)
        ))
        .await
        .map(|_| ())
    }

    async fn truncate_table(&self, schema: &str, table: &str) -> Result<(), String> {
        self.exec(format!("TRUNCATE TABLE {}.{}", quote(schema), quote(table)))
            .await
            .map(|_| ())
    }

    async fn list_table_columns_detailed(
        &self,
        schema: &str,
        table: &str,
    ) -> Result<Vec<DetailedColumnInfo>, String> {
        Ok(self
            .list_table_column_metadata(schema, table)
            .await?
            .into_iter()
            .map(|metadata| metadata.column)
            .collect())
    }

    async fn list_table_column_metadata(
        &self,
        schema: &str,
        table: &str,
    ) -> Result<Vec<ColumnMetadata>, String> {
        let sql = String::from(
            "SELECT c.column_name, c.data_type || CASE WHEN c.data_type IN ('VARCHAR2', 'CHAR', 'NVARCHAR2', 'NCHAR') THEN '(' || c.char_length || ')' WHEN c.data_type = 'NUMBER' AND c.data_precision IS NOT NULL THEN '(' || c.data_precision || ',' || NVL(c.data_scale, 0) || ')' ELSE '' END, \
             c.nullable, c.data_default, c.column_id, c.char_length, \
             CASE WHEN pk.column_name IS NULL THEN 0 ELSE 1 END, \
             cc.comments, c.data_type, c.char_used, c.data_length \
             FROM all_tab_columns c LEFT JOIN all_col_comments cc ON cc.owner = c.owner AND cc.table_name = c.table_name AND cc.column_name = c.column_name \
             LEFT JOIN (SELECT DISTINCT kc.column_name FROM all_constraints k JOIN all_cons_columns kc ON kc.owner = k.owner AND kc.constraint_name = k.constraint_name AND kc.table_name = k.table_name \
             WHERE k.constraint_type = 'P' AND k.owner = :owner AND k.table_name = :tbl) pk ON pk.column_name = c.column_name \
             WHERE c.owner = :owner AND c.table_name = :tbl ORDER BY c.column_id"
        );
        Ok(self
            .rows_bound(sql, binds(&[("owner", schema), ("tbl", table)]))
            .await?
            .iter()
            .map(|r| {
                let char_length = s_opt(r, 5).and_then(|v| v.parse().ok()).filter(|v| *v > 0);
                let mut metadata = ColumnMetadata::from(DetailedColumnInfo {
                    name: s(r, 0),
                    data_type: s(r, 1),
                    is_nullable: s(r, 2) == "Y",
                    column_default: s_opt(r, 3).map(|d| d.trim().to_string()),
                    ordinal_position: i(r, 4) as i32,
                    character_maximum_length: char_length,
                    is_primary_key: i(r, 6) > 0,
                    comment: s_opt(r, 7).filter(|c| !c.is_empty()),
                });
                metadata.oracle_text_limit = oracle_text_limit(
                    &s(r, 8),
                    s_opt(r, 9).as_deref(),
                    char_length,
                    s_opt(r, 10).and_then(|v| v.parse().ok()),
                );
                metadata
            })
            .collect())
    }

    async fn add_column(
        &self,
        schema: &str,
        table: &str,
        column: &AddColumnRequest,
    ) -> Result<(), String> {
        let mut sql = format!(
            "ALTER TABLE {}.{} ADD ({} {}",
            quote(schema),
            quote(table),
            quote(&new_column_name(&column.name)),
            column.data_type
        );
        if let Some(d) = column.default_value.as_deref().filter(|d| !d.is_empty()) {
            sql.push_str(&format!(" DEFAULT {d}"));
        }
        if !column.is_nullable {
            sql.push_str(" NOT NULL");
        }
        sql.push(')');
        self.exec(sql).await.map(|_| ())
    }

    async fn alter_column(
        &self,
        schema: &str,
        table: &str,
        changes: &AlterColumnRequest,
    ) -> Result<(), String> {
        let target = format!("{}.{}", quote(schema), quote(table));
        let mut modify = Vec::new();
        if let Some(t) = changes.data_type.as_deref().filter(|t| !t.is_empty()) {
            modify.push(t.to_string());
        }
        if changes.drop_default {
            modify.push("DEFAULT NULL".to_string());
        } else if let Some(d) = changes.new_default.as_deref().filter(|d| !d.is_empty()) {
            modify.push(format!("DEFAULT {d}"));
        }
        if let Some(not_null) = changes.set_not_null {
            modify.push(if not_null { "NOT NULL" } else { "NULL" }.to_string());
        }
        let mut statements = Vec::new();
        if !modify.is_empty() {
            statements.push(format!(
                "ALTER TABLE {target} MODIFY ({} {})",
                quote(&changes.old_name),
                modify.join(" ")
            ));
        }
        if let Some(new_name) = changes
            .new_name
            .as_deref()
            .filter(|n| !n.is_empty() && *n != changes.old_name)
        {
            statements.push(format!(
                "ALTER TABLE {target} RENAME COLUMN {} TO {}",
                quote(&changes.old_name),
                quote(&new_column_name(new_name))
            ));
        }
        let total = statements.len();
        for (applied, sql) in statements.into_iter().enumerate() {
            self.exec(sql)
                .await
                .map_err(|e| super::partially_applied(e, applied, total))?;
        }
        Ok(())
    }

    async fn drop_column(&self, schema: &str, table: &str, column: &str) -> Result<(), String> {
        self.exec(format!(
            "ALTER TABLE {}.{} DROP COLUMN {}",
            quote(schema),
            quote(table),
            quote(column)
        ))
        .await
        .map(|_| ())
    }

    async fn list_foreign_keys(
        &self,
        schema: &str,
        table: &str,
    ) -> Result<Vec<ForeignKeyInfo>, String> {
        let sql = String::from(
            "SELECT constraint_name, owner, table_name, column_name, r_owner, r_table_name, r_column_name FROM (SELECT c.constraint_name, c.owner, c.table_name, cc.column_name, rc.owner AS r_owner, rc.table_name AS r_table_name, rc.column_name AS r_column_name, cc.position FROM all_constraints c JOIN all_cons_columns cc ON cc.owner = c.owner AND cc.constraint_name = c.constraint_name AND cc.table_name = c.table_name JOIN all_cons_columns rc ON rc.owner = c.r_owner AND rc.constraint_name = c.r_constraint_name AND rc.position = cc.position WHERE c.constraint_type = 'R' AND c.owner = :owner AND c.table_name = :tbl UNION SELECT c.constraint_name, c.owner, c.table_name, cc.column_name, rc.owner, rc.table_name, rc.column_name, cc.position FROM all_constraints r JOIN all_constraints c ON c.r_owner = r.owner AND c.r_constraint_name = r.constraint_name AND c.constraint_type = 'R' JOIN all_cons_columns cc ON cc.owner = c.owner AND cc.constraint_name = c.constraint_name AND cc.table_name = c.table_name JOIN all_cons_columns rc ON rc.owner = r.owner AND rc.constraint_name = r.constraint_name AND rc.table_name = r.table_name AND rc.position = cc.position WHERE r.constraint_type IN ('P', 'U') AND r.owner = :owner AND r.table_name = :tbl) ORDER BY owner, table_name, constraint_name, position",
        );
        Ok(self
            .rows_bound(sql, binds(&[("owner", schema), ("tbl", table)]))
            .await?
            .iter()
            .map(|r| ForeignKeyInfo {
                constraint_name: s(r, 0),
                from_schema: s(r, 1),
                from_table: s(r, 2),
                from_column: s(r, 3),
                to_schema: s(r, 4),
                to_table: s(r, 5),
                to_column: s(r, 6),
            })
            .collect())
    }

    async fn get_er_schema(&self, schema: Option<&str>) -> Result<super::ERSchema, String> {
        let columns = format!(
            "SELECT c.owner, c.table_name, c.column_name, c.data_type || CASE WHEN c.data_type IN ('VARCHAR2', 'CHAR', 'NVARCHAR2', 'NCHAR') THEN '(' || c.char_length || ')' WHEN c.data_type = 'NUMBER' AND c.data_precision IS NOT NULL THEN '(' || c.data_precision || ',' || NVL(c.data_scale, 0) || ')' ELSE '' END, \
             c.nullable, CASE WHEN pk.column_name IS NULL THEN 0 ELSE 1 END \
             FROM all_tab_columns c JOIN (SELECT owner, table_name FROM all_tables WHERE {} AND {USER_TABLES}) t ON t.owner = c.owner AND t.table_name = c.table_name \
             LEFT JOIN (SELECT DISTINCT k.owner, k.table_name, kc.column_name FROM all_constraints k JOIN all_cons_columns kc ON kc.owner = k.owner AND kc.constraint_name = k.constraint_name AND kc.table_name = k.table_name \
             WHERE k.constraint_type = 'P' AND {}) pk ON pk.owner = c.owner AND pk.table_name = c.table_name AND pk.column_name = c.column_name \
             ORDER BY c.table_name, c.owner, c.column_id",
            Self::owner_filter(schema, "owner"),
            Self::owner_filter(schema, "k.owner"),
        );
        let keys = format!(
            "SELECT c.constraint_name, c.owner, c.table_name, cc.column_name, rc.owner, rc.table_name, rc.column_name \
             FROM all_constraints c JOIN all_cons_columns cc ON cc.owner = c.owner AND cc.constraint_name = c.constraint_name AND cc.table_name = c.table_name \
             JOIN all_cons_columns rc ON rc.owner = c.r_owner AND rc.constraint_name = c.r_constraint_name AND rc.position = cc.position \
             WHERE c.constraint_type = 'R' AND ({} OR {}) ORDER BY c.owner, c.table_name, c.constraint_name, cc.position",
            Self::owner_filter(schema, "c.owner"),
            Self::owner_filter(schema, "c.r_owner"),
        );
        let (columns, keys) = tokio::try_join!(self.rows(columns), self.rows(keys))?;
        let mut tables: Vec<super::ERTable> = Vec::new();
        for r in &columns {
            let (owner, name) = (s(r, 0), s(r, 1));
            if tables
                .last()
                .is_none_or(|table| table.schema != owner || table.name != name)
            {
                tables.push(super::ERTable {
                    schema: owner,
                    name,
                    columns: Vec::new(),
                });
            }
            if let Some(table) = tables.last_mut() {
                table.columns.push(super::ERColumn {
                    name: s(r, 2),
                    data_type: s(r, 3),
                    is_nullable: s(r, 4) == "Y",
                    is_primary_key: i(r, 5) > 0,
                });
            }
        }
        Ok(super::ERSchema {
            tables,
            foreign_keys: keys
                .iter()
                .map(|r| ForeignKeyInfo {
                    constraint_name: s(r, 0),
                    from_schema: s(r, 1),
                    from_table: s(r, 2),
                    from_column: s(r, 3),
                    to_schema: s(r, 4),
                    to_table: s(r, 5),
                    to_column: s(r, 6),
                })
                .collect(),
        })
    }

    async fn list_triggers(&self, schema: &str, table: &str) -> Result<Vec<TriggerInfo>, String> {
        let sql = String::from(
            "SELECT t.trigger_name, t.trigger_type, t.triggering_event, t.status, t.owner, s.line, s.text FROM all_triggers t \
             LEFT JOIN all_source s ON s.owner = t.owner AND s.name = t.trigger_name AND s.type = 'TRIGGER' \
             WHERE t.table_owner = :owner AND t.table_name = :tbl ORDER BY t.trigger_name, t.owner, s.line",
        );
        let mut rows: Vec<(Vec<String>, Option<String>)> = Vec::new();
        for r in self
            .rows_bound(sql, binds(&[("owner", schema), ("tbl", table)]))
            .await?
        {
            let head: Vec<String> = (0..5).map(|i| s(&r, i)).collect();
            let line = s_opt(&r, 5).map(|_| s(&r, 6));
            match rows.last_mut() {
                Some((last, source)) if last[0] == head[0] && last[4] == head[4] => {
                    if let (Some(source), Some(line)) = (source.as_mut(), line) {
                        source.push_str(&line);
                    }
                }
                _ => rows.push((head, line)),
            }
        }
        let mut bodies: std::collections::HashMap<(String, String), String> =
            std::collections::HashMap::new();
        if rows.iter().any(|(_, source)| source.is_none()) {
            let sql = String::from(
                "SELECT owner, trigger_name, trigger_body FROM all_triggers WHERE table_owner = :owner AND table_name = :tbl",
            );
            for r in self
                .rows_bound(sql, binds(&[("owner", schema), ("tbl", table)]))
                .await?
            {
                bodies.insert((s(&r, 0), s(&r, 1)), s(&r, 2));
            }
        }
        let mut out = Vec::with_capacity(rows.len());
        for (r, source) in rows {
            let definition = match source {
                Some(source) => create_script(&r[4], &r[0], "TRIGGER", &source),
                None => bodies
                    .remove(&(r[4].clone(), r[0].clone()))
                    .unwrap_or_default(),
            };
            let trigger_type = r[1].clone();
            out.push(TriggerInfo {
                trigger_name: r[0].clone(),
                table_schema: schema.to_string(),
                table_name: table.to_string(),
                event: r[2].trim().to_string(),
                timing: trigger_type
                    .split_whitespace()
                    .next()
                    .unwrap_or("")
                    .to_string(),
                orientation: if trigger_type.contains("EACH ROW") {
                    "ROW"
                } else {
                    "STATEMENT"
                }
                .to_string(),
                function_schema: String::new(),
                function_name: String::new(),
                enabled: if r[3] == "ENABLED" { "O" } else { "D" }.to_string(),
                definition,
            });
        }
        Ok(out)
    }

    async fn object_times(&self, schema: &str, name: &str) -> Result<Vec<ObjectTimes>, String> {
        let sql = String::from(
            "SELECT object_type, TO_CHAR(created, 'YYYY-MM-DD\"T\"HH24:MI:SS'), \
             TO_CHAR(last_ddl_time, 'YYYY-MM-DD\"T\"HH24:MI:SS'), status \
             FROM all_objects WHERE owner = :owner AND object_name = :name AND subobject_name IS NULL \
             ORDER BY object_type",
        );
        Ok(self
            .rows_bound(sql, binds(&[("owner", schema), ("name", name)]))
            .await?
            .iter()
            .map(|r| ObjectTimes {
                object_type: s(r, 0),
                created: s(r, 1),
                last_ddl: s(r, 2),
                status: s(r, 3),
            })
            .collect())
    }

    async fn table_comment(&self, schema: &str, table: &str) -> Result<Option<String>, String> {
        let sql = String::from(
            "SELECT comments FROM all_tab_comments WHERE owner = :owner AND table_name = :tbl",
        );
        Ok(self
            .rows_bound(sql, binds(&[("owner", schema), ("tbl", table)]))
            .await?
            .first()
            .map(|r| s(r, 0))
            .filter(|c| !c.is_empty()))
    }

    async fn list_indexes(&self, schema: &str, table: &str) -> Result<Vec<IndexInfo>, String> {
        let sql = String::from(
            "SELECT i.index_name, i.uniqueness, i.index_type, ic.column_name, CASE WHEN k.index_name IS NULL THEN 0 ELSE 1 END \
             FROM all_indexes i JOIN all_ind_columns ic ON ic.index_owner = i.owner AND ic.index_name = i.index_name \
             LEFT JOIN (SELECT DISTINCT NVL(index_owner, owner) AS index_owner, index_name FROM all_constraints WHERE owner = :owner AND table_name = :tbl AND constraint_type = 'P') k \
             ON k.index_owner = i.owner AND k.index_name = i.index_name \
             WHERE i.table_owner = :owner AND i.table_name = :tbl ORDER BY i.index_name, ic.column_position",
        );
        let mut out: Vec<IndexInfo> = Vec::new();
        for r in self
            .rows_bound(sql, binds(&[("owner", schema), ("tbl", table)]))
            .await?
        {
            let name = s(&r, 0);
            let column = s(&r, 3);
            if let Some(existing) = out.iter_mut().find(|x| x.name == name) {
                existing.columns.push(column);
                continue;
            }
            out.push(IndexInfo {
                is_unique: s(&r, 1) == "UNIQUE",
                is_primary: i(&r, 4) > 0,
                index_type: s(&r, 2).to_lowercase(),
                columns: vec![column],
                definition: String::new(),
                name,
            });
        }
        for idx in &mut out {
            idx.definition = format!(
                "CREATE {}INDEX {} ON {}.{} ({})",
                if idx.is_unique { "UNIQUE " } else { "" },
                quote(&idx.name),
                quote(schema),
                quote(table),
                idx.columns
                    .iter()
                    .map(|c| quote(c))
                    .collect::<Vec<_>>()
                    .join(", ")
            );
        }
        Ok(out)
    }

    async fn list_constraints(
        &self,
        schema: &str,
        table: &str,
    ) -> Result<Vec<ConstraintInfo>, String> {
        let sql = String::from(
            "SELECT c.constraint_name, c.constraint_type, LISTAGG(cc.column_name, ',') WITHIN GROUP (ORDER BY cc.position), MAX(c.search_condition_vc), MAX(LENGTHB(c.search_condition_vc)) \
             FROM all_constraints c LEFT JOIN all_cons_columns cc ON cc.owner = c.owner AND cc.constraint_name = c.constraint_name \
             WHERE c.owner = :owner AND c.table_name = :tbl GROUP BY c.constraint_name, c.constraint_type ORDER BY c.constraint_type, c.constraint_name"
        );
        let rows = self
            .rows_bound(sql, binds(&[("owner", schema), ("tbl", table)]))
            .await?;
        let truncated = rows.iter().any(|r| i(r, 4) >= CHECK_VC_TRUNCATED);
        let mut constraints: Vec<ConstraintInfo> = rows
            .iter()
            .map(|r| {
                let constraint_type = match s(r, 1).as_str() {
                    "P" => "PRIMARY KEY",
                    "U" => "UNIQUE",
                    "R" => "FOREIGN KEY",
                    "C" => "CHECK",
                    other => other,
                }
                .to_string();
                let columns: Vec<String> = s_opt(r, 2)
                    .map(|c| c.split(',').map(str::to_string).collect())
                    .unwrap_or_default();
                let definition = s_opt(r, 3)
                    .map(|check| format!("CHECK ({check})"))
                    .unwrap_or_else(|| format!("{constraint_type} ({})", columns.join(", ")));
                ConstraintInfo {
                    name: s(r, 0),
                    constraint_type,
                    columns,
                    definition,
                }
            })
            .collect();
        drop(rows);
        if truncated {
            let checks = self.check_conditions(schema, Some(table)).await?;
            for constraint in &mut constraints {
                if let Some(check) = checks.get(&(table.to_string(), constraint.name.clone())) {
                    constraint.definition = format!("CHECK ({check})");
                }
            }
        }
        Ok(constraints)
    }

    async fn list_sequences(&self, schema: Option<&str>) -> Result<Vec<SequenceInfo>, String> {
        let (owner, values) = match schema {
            Some(schema) => (":owner", binds(&[("owner", schema)])),
            None => ("SYS_CONTEXT('USERENV', 'CURRENT_SCHEMA')", Vec::new()),
        };
        let sql = format!("SELECT sequence_owner, sequence_name, TO_CHAR(min_value), TO_CHAR(max_value), TO_CHAR(increment_by), cycle_flag, TO_CHAR(last_number) FROM all_sequences WHERE sequence_owner = {owner} ORDER BY sequence_name");
        Ok(self
            .rows_bound(sql, values)
            .await?
            .iter()
            .map(|r| SequenceInfo {
                schema: s(r, 0),
                name: s(r, 1),
                data_type: "NUMBER".to_string(),
                start_value: s(r, 2),
                min_value: s(r, 2),
                max_value: s(r, 3),
                increment_by: s(r, 4),
                cycle: s(r, 5) == "Y",
                last_value: s_opt(r, 6),
            })
            .collect())
    }

    async fn preview_create_table_ddl(&self, req: &CreateTableRequest) -> Result<String, String> {
        Ok(create_table_ddl(
            req,
            quote,
            true,
            Some(super::constraints::ConstraintDialect::Oracle),
        )?
        .replacen("IF NOT EXISTS ", "", 1))
    }

    async fn create_table(&self, req: &CreateTableRequest) -> Result<(), String> {
        let sql = create_table_ddl(
            req,
            quote,
            true,
            Some(super::constraints::ConstraintDialect::Oracle),
        )?
        .replacen("IF NOT EXISTS ", "", 1);
        match self.exec(sql).await {
            Ok(_) => Ok(()),
            Err(e) if req.if_not_exists && e.contains("ORA-00955") => Ok(()),
            Err(e) => Err(e),
        }
    }

    async fn explain_query(&self, sql: &str, analyze: bool) -> Result<serde_json::Value, String> {
        let statement = prepare(sql);
        if statement.is_empty() {
            return Err("Kein SQL für EXPLAIN angegeben.".to_string());
        }
        if !analyze {
            let cursor_cache = self.info().await.is_ok_and(|info| {
                info.at_least(12, 1) && info.reads("V$SQL") && info.reads("V$SQL_PLAN")
            });
            return self
                .run(move |c| plan::explain(c, &statement, cursor_cache))
                .await;
        }
        let mut conn = self.open_raw().await?;
        let init = self.session_init().await?;
        let guard = CallGuard::current("analyze").killing(self.login());
        tokio::task::spawn_blocking(move || {
            conn.set_autocommit(false);
            let result = init
                .apply(&conn)
                .and_then(|()| guard.run(&conn, |c| plan::analyze(c, &statement)));
            let _ = conn.close();
            result
        })
        .await
        .map_err(|e| format!("Oracle-Task fehlgeschlagen: {e}"))?
    }

    async fn snapshot_rows(
        &self,
        request: &super::snapshot::SnapshotRequest,
    ) -> Result<TableData, String> {
        let object = format!("{}.{}", quote(&request.schema), quote(&request.table));
        let sql = super::snapshot::select_sql(request, &object, quote)?;
        let collector = super::snapshot::Collector::new(request.max_rows);
        self.run_browse(move |c| {
            let mut collector = collector;
            let mut stmt = c
                .statement(&sql)
                .fetch_array_size(MAX_FETCH_ARRAY as u32)
                .prefetch_rows(MAX_FETCH_ARRAY as u32 + 1)
                .lob_locator()
                .build()
                .map_err(|e| map_sql_err(e, &sql))?;
            let rows = stmt.query(&[]).map_err(|e| map_sql_err(e, &sql))?;
            let kinds: Vec<OracleType> = rows
                .column_info()
                .iter()
                .map(|c| c.oracle_type().clone())
                .collect();
            let columns = super::unique_column_names(
                rows.column_info()
                    .iter()
                    .map(|c| c.name().to_string())
                    .collect(),
            );
            for row in rows {
                let row = row.map_err(map_err)?;
                collector.push(
                    columns
                        .iter()
                        .zip(&kinds)
                        .enumerate()
                        .map(|(idx, (name, kind))| (name.clone(), cell_json(&row, idx, kind)))
                        .collect(),
                )?;
            }
            collector.finish(columns)
        })
        .await
    }

    async fn server_info(&self) -> Result<info::ServerInfo, String> {
        Ok((*self.info().await?).clone())
    }

    async fn list_locks(&self) -> Result<Vec<LockInfo>, String> {
        if self.info().await.is_ok_and(|info| !info.reads("V$LOCK")) {
            return Err("ORA-01031: Sperren brauchen Leserechte auf V$LOCK und V$SESSION (SELECT_CATALOG_ROLE oder SELECT ANY DICTIONARY).".to_string());
        }
        let sql = "SELECT l.sid, l.type, CASE WHEN o.object_name IS NOT NULL THEN o.owner || '.' || o.object_name END, \
                          DECODE(GREATEST(l.lmode, l.request), 1, 'Null', 2, 'Row-S (SS)', 3, 'Row-X (SX)', 4, 'Share (S)', 5, 'S/Row-X (SSX)', 6, 'Exclusive (X)', TO_CHAR(GREATEST(l.lmode, l.request))), \
                          CASE WHEN l.request = 0 THEN 1 ELSE 0 END \
                   FROM v$lock l JOIN v$session s ON s.sid = l.sid AND s.type = 'USER' \
                   LEFT JOIN all_objects o ON o.object_id = CASE WHEN l.type = 'TM' THEN l.id1 WHEN l.request > 0 AND s.row_wait_obj# > 0 THEN s.row_wait_obj# END \
                   WHERE l.type IN ('TM', 'TX', 'UL') ORDER BY l.sid, l.request";
        Ok(self
            .rows(sql.to_string())
            .await?
            .iter()
            .map(|r| LockInfo {
                pid: i(r, 0) as i32,
                lock_type: s(r, 1),
                relation: s_opt(r, 2),
                mode: s(r, 3),
                granted: i(r, 4) == 1,
            })
            .collect())
    }

    async fn list_sessions(&self) -> Result<Vec<SessionInfo>, String> {
        if self.info().await.is_ok_and(|info| !info.reads("V$SESSION")) {
            return Err("ORA-01031: Sitzungen brauchen Leserechte auf V$SESSION (SELECT_CATALOG_ROLE oder SELECT ANY DICTIONARY).".to_string());
        }
        let sql = "SELECT s.sid, NVL(s.username, ''), NVL(s.program, ''), NVL(s.machine, ''), s.status, NVL(q.sql_text, ''), TO_CHAR(s.sql_exec_start, 'YYYY-MM-DD HH24:MI:SS'), NVL(s.event, ''), CASE WHEN s.sid = SYS_CONTEXT('USERENV', 'SID') THEN 1 ELSE 0 END, s.serial#, \
                          s.blocking_session, NVL(s.wait_class, ''), NVL(s.module, ''), NVL(s.action, ''), TO_CHAR(s.logon_time, 'YYYY-MM-DD HH24:MI:SS') \
                   FROM v$session s LEFT JOIN v$sql q ON q.sql_id = s.sql_id AND q.child_number = s.sql_child_number WHERE s.type = 'USER' ORDER BY s.sid";
        let longops = self
            .info()
            .await
            .is_ok_and(|info| info.reads("V$SESSION_LONGOPS"));
        let sql = if longops {
            sql.replacen(
                "') FROM v$session s",
                "'), (SELECT ROUND(100 * l.sofar / l.totalwork) || ' % ' || l.opname || NVL2(l.time_remaining, ', noch ' || l.time_remaining || ' s', '') FROM v$session_longops l WHERE l.sid = s.sid AND l.serial# = s.serial# AND l.totalwork > 0 AND l.sofar < l.totalwork AND ROWNUM = 1) FROM v$session s",
                1,
            )
        } else {
            sql.to_string()
        };
        Ok(self
            .rows(sql)
            .await?
            .iter()
            .map(|r| SessionInfo {
                pid: i(r, 0) as i32,
                user: s(r, 1),
                database: String::new(),
                application: match (s(r, 2), s(r, 12), s(r, 13)) {
                    (program, module, _) if module.is_empty() => program,
                    (program, module, action) if action.is_empty() => {
                        format!("{program} · {module}")
                    }
                    (program, module, action) => format!("{program} · {module} · {action}"),
                },
                client_addr: s_opt(r, 3),
                state: s_opt(r, 4),
                query: s(r, 5),
                query_start: s_opt(r, 6),
                transaction_start: None,
                wait_event: match (s_opt(r, 7), longops.then(|| s_opt(r, 15)).flatten()) {
                    (Some(event), Some(progress)) => Some(format!("{event} · {progress}")),
                    (event, progress) => progress.or(event),
                },
                is_self: i(r, 8) == 1,
                blocked_by: s(r, 10).parse::<i32>().ok().into_iter().collect(),
                wait_event_type: s_opt(r, 11),
                backend_start: s_opt(r, 14),
                ..Default::default()
            })
            .collect())
    }

    async fn cancel_session(&self, pid: i32) -> Result<bool, String> {
        if self
            .info()
            .await
            .is_ok_and(|info| info.major > 0 && !info.at_least(18, 0))
        {
            return Err("Abfragen fremder Sitzungen abbrechen (ALTER SYSTEM CANCEL SQL) gibt es erst ab Oracle 18c. Beenden funktioniert mit dem Recht ALTER SYSTEM.".to_string());
        }
        let serial = self
            .rows(format!("SELECT serial# FROM v$session WHERE sid = {pid}"))
            .await?
            .first()
            .map(|r| i(r, 0))
            .ok_or("Sitzung nicht gefunden")?;
        self.exec(format!("ALTER SYSTEM CANCEL SQL '{pid},{serial}'"))
            .await
            .map(|_| true)
    }

    async fn terminate_session(&self, pid: i32) -> Result<bool, String> {
        let serial = self
            .rows(format!("SELECT serial# FROM v$session WHERE sid = {pid}"))
            .await?
            .first()
            .map(|r| i(r, 0))
            .ok_or("Sitzung nicht gefunden")?;
        match self
            .exec(format!(
                "ALTER SYSTEM KILL SESSION '{pid},{serial}' IMMEDIATE"
            ))
            .await
        {
            Err(error) if !error.contains("ORA-00031") => Err(error),
            _ => Ok(true),
        }
    }

    async fn create_schema(&self, name: &str) -> Result<(), String> {
        self.exec(format!("CREATE USER {} NO AUTHENTICATION", quote(name)))
            .await
            .map(|_| ())
    }

    async fn drop_schema(&self, name: &str, cascade: bool) -> Result<(), String> {
        self.exec(format!(
            "DROP USER {}{}",
            quote(name),
            if cascade { " CASCADE" } else { "" }
        ))
        .await
        .map(|_| ())
    }

    async fn get_database_overview(&self) -> Result<DatabaseOverview, String> {
        let tables_sql = format!(
            "SELECT owner, COUNT(*) FROM all_tables WHERE {USER_TABLES} GROUP BY owner ORDER BY owner"
        );
        let (databases, tables, segments) =
            tokio::join!(self.list_databases(), self.rows(tables_sql), async {
                match self
                    .rows("SELECT owner, SUM(bytes) FROM dba_segments GROUP BY owner".to_string())
                    .await
                {
                    Ok(rows) => rows,
                    Err(_) => self
                        .rows("SELECT USER, SUM(bytes) FROM user_segments".to_string())
                        .await
                        .unwrap_or_default(),
                }
            });
        let database = databases?.into_iter().next().unwrap_or_default();
        let tables = tables?;
        let sizes: std::collections::HashMap<String, i64> =
            segments.iter().map(|r| (s(r, 0), i(r, 1))).collect();
        let schemas: Vec<SchemaSize> = tables
            .iter()
            .map(|r| {
                let schema = s(r, 0);
                let size_bytes = sizes.get(&schema).copied().unwrap_or(0);
                SchemaSize {
                    schema,
                    table_count: i(r, 1),
                    size_bytes,
                }
            })
            .collect();
        let size_bytes = schemas.iter().map(|x| x.size_bytes).sum();
        Ok(DatabaseOverview {
            database,
            size_bytes,
            size_pretty: super::pretty_bytes(size_bytes),
            schemas,
        })
    }
}

pub(crate) const MODULE: &str = "l8db";

const CANCELLED: &str = "Abfrage vom Benutzer abgebrochen.";

static CALLS: AtomicU64 = AtomicU64::new(0);

#[derive(Clone)]
pub(crate) struct Login {
    user: String,
    password: String,
    connect_string: String,
}

pub(crate) struct CallGuard {
    started: Instant,
    deadline: Option<Duration>,
    grace: Duration,
    cancel: Option<CancellationToken>,
    action: String,
    kill: Option<Login>,
    german: bool,
    stuck: Option<Arc<OnceLock<Stuck>>>,
}

const GERMAN_FORMAT: &str = "DECLARE
    kept PLS_INTEGER;
BEGIN
    SELECT COUNT(*) INTO kept FROM nls_session_parameters WHERE (parameter, value) IN (('NLS_NUMERIC_CHARACTERS', '.,'), ('NLS_DATE_FORMAT', 'YYYY-MM-DD HH24:MI:SS'), ('NLS_TIMESTAMP_FORMAT', 'YYYY-MM-DD HH24:MI:SS.FF'), ('NLS_TIMESTAMP_TZ_FORMAT', 'YYYY-MM-DD HH24:MI:SS.FF TZH:TZM'));
    IF kept = 4 THEN
        EXECUTE IMMEDIATE q'[ALTER SESSION SET NLS_NUMERIC_CHARACTERS = ',.' NLS_DATE_FORMAT = 'DD.MM.RRRR HH24:MI:SS' NLS_TIMESTAMP_FORMAT = 'DD.MM.RRRR HH24:MI:SSXFF' NLS_TIMESTAMP_TZ_FORMAT = 'DD.MM.RRRR HH24:MI:SSXFF TZH:TZM']';
    END IF;
    :1 := kept;
END;";

fn leave_german_format(conn: &Connection, sql: &str) {
    if (0..2).all(|_| conn.execute(sql, &[]).is_err()) {
        log::warn!("Oracle-Sitzungsformat nicht zurückgestellt, Sitzung wird geschlossen");
        if let Err(error) = conn.close() {
            log::warn!("Oracle-Sitzung nicht geschlossen: {error}");
        }
    }
}

fn with_german_format<T>(
    conn: &Connection,
    f: impl FnOnce() -> Result<T, String>,
) -> Result<T, String> {
    let kept = conn
        .execute(GERMAN_FORMAT, &[&OracleType::Int64])
        .and_then(|block| block.bind_value::<_, i64>(1));
    match kept {
        Ok(4) => {
            let result = f();
            leave_german_format(conn, NLS_SESSION);
            result
        }
        Ok(_) => f(),
        Err(error) => {
            leave_german_format(
                conn,
                &format!("DECLARE german PLS_INTEGER; BEGIN SELECT COUNT(*) INTO german FROM nls_session_parameters WHERE parameter = 'NLS_DATE_FORMAT' AND value = 'DD.MM.RRRR HH24:MI:SS'; IF german = 1 THEN EXECUTE IMMEDIATE q'[{NLS_SESSION}]'; END IF; END;"),
            );
            Err(map_err(error))
        }
    }
}

impl CallGuard {
    pub(crate) fn current(role: &str) -> Self {
        Self {
            started: Instant::now(),
            deadline: super::execution::query_deadline(),
            grace: super::execution::connection_duration(),
            cancel: super::execution::active_cancellation(),
            action: format!(
                "{role} {}.{}",
                std::process::id(),
                CALLS.fetch_add(1, Ordering::Relaxed) + 1
            ),
            kill: None,
            german: super::execution::german_format(),
            stuck: super::execution::stuck_report(),
        }
    }

    fn killing(mut self, login: Login) -> Self {
        self.kill = Some(login);
        self
    }

    fn cancelled(&self) -> bool {
        self.cancel
            .as_ref()
            .is_some_and(CancellationToken::is_cancelled)
    }

    fn expired(&self) -> bool {
        self.deadline
            .is_some_and(|deadline| self.started.elapsed() >= deadline)
    }

    fn check(&self) -> Result<(), String> {
        if self.cancelled() {
            return Err(CANCELLED.to_string());
        }
        if self.expired() {
            return Err(self.timeout_message());
        }
        Ok(())
    }

    fn timeout_message(&self) -> String {
        format!(
            "Query-Timeout nach {} Sekunden: Abfrage vom Server abgebrochen.",
            self.deadline.unwrap_or_default().as_secs()
        )
    }

    fn lock<'a, T>(&self, mutex: &'a Mutex<T>) -> Result<std::sync::MutexGuard<'a, T>, String> {
        loop {
            match mutex.try_lock() {
                Ok(guard) => return Ok(guard),
                Err(std::sync::TryLockError::Poisoned(_)) => {
                    return Err("Oracle-Verbindung ist blockiert".to_string())
                }
                Err(std::sync::TryLockError::WouldBlock) => {
                    self.check()?;
                    std::thread::sleep(Duration::from_millis(20));
                }
            }
        }
    }

    pub(crate) fn run<T>(
        self,
        conn: &Connection,
        f: impl FnOnce(&Connection) -> Result<T, String>,
    ) -> Result<T, String> {
        self.check()?;
        let _ = conn.set_action(&self.action);
        let role = self
            .action
            .split(' ')
            .next()
            .unwrap_or_default()
            .to_string();
        let german = self.german;
        let f = move |c: &Connection| {
            super::sql_log::with_source(&role, || match german {
                true => with_german_format(c, || f(c)),
                false => f(c),
            })
        };
        if self.deadline.is_none() && self.cancel.is_none() {
            return f(conn);
        }
        let prior = conn.call_timeout().ok().flatten();
        if let Some(deadline) = self.deadline {
            let left = deadline.saturating_sub(self.started.elapsed());
            conn.set_call_timeout(Some(left.max(Duration::from_millis(1))))
                .map_err(map_err)?;
        }
        let stop = AtomicU8::new(RUNNING);
        let (done, finished) = std::sync::mpsc::sync_channel::<()>(0);
        let result = std::thread::scope(|scope| {
            scope.spawn(|| self.watch(conn, &stop, finished));
            let result = f(conn);
            drop(done);
            result
        });
        let _ = conn.set_call_timeout(prior);
        match (stop.load(Ordering::Acquire), result) {
            (_, Ok(value)) => Ok(value),
            (KILLED, Err(_)) => Err("Die Abfrage reagierte nicht auf den Abbruch; ihre Sitzung wurde beendet. Nicht festgeschriebene Änderungen dieser Sitzung sind zurückgerollt.".to_string()),
            (CANCELLED_BY_USER, Err(_)) => Err(CANCELLED.to_string()),
            (TIMED_OUT, Err(_)) => Err(self.timeout_message()),
            (_, Err(error)) if self.deadline.is_some() && error.contains("DPI-1067") => {
                Err(self.timeout_message())
            }
            (_, Err(error)) => Err(error),
        }
    }

    fn watch(&self, conn: &Connection, stop: &AtomicU8, finished: std::sync::mpsc::Receiver<()>) {
        use std::sync::mpsc::RecvTimeoutError;
        loop {
            if finished.recv_timeout(Duration::from_millis(50)) != Err(RecvTimeoutError::Timeout) {
                return;
            }
            let reason = if self.cancelled() {
                CANCELLED_BY_USER
            } else if self.expired() {
                TIMED_OUT
            } else {
                continue;
            };
            stop.store(reason, Ordering::Release);
            let _ = conn.break_execution();
            break;
        }
        if finished.recv_timeout(self.grace) != Err(RecvTimeoutError::Timeout) {
            return;
        }
        let done = || finished.try_recv() != Err(std::sync::mpsc::TryRecvError::Empty);
        let stuck = match &self.kill {
            None => Stuck::Transaction,
            Some(login) => match kill_session(login, &self.action, done) {
                Ok(true) => {
                    stop.store(KILLED, Ordering::Release);
                    return;
                }
                Ok(false) if done() => return,
                Ok(false) => Stuck::Unresponsive,
                Err(error) => stuck_reason(&error),
            },
        };
        if let Some(report) = &self.stuck {
            let _ = report.set(stuck);
        }
    }
}

fn stuck_reason(error: &str) -> Stuck {
    if ["ORA-01031", "ORA-00942", "ORA-00027"]
        .iter()
        .any(|code| error.contains(code))
    {
        Stuck::Privileges
    } else {
        Stuck::Unresponsive
    }
}

fn alive(conn: &Connection) -> bool {
    let prior = conn.call_timeout().ok().flatten();
    let _ = conn.set_call_timeout(Some(super::execution::connection_duration()));
    let ok = conn.ping().is_ok();
    let _ = conn.set_call_timeout(prior);
    ok
}

const SQLPLUS_ONLY: &str = "Nur SQL*Plus-Befehle gefunden (z. B. @datei, DESC, SET). Der Editor führt sie im Skript aus; an Oracle wurde nichts gesendet.";

const MAX_DEPENDENCY_DEPTH: usize = 5;
const MAX_DEPENDENCY_ROWS: usize = 2000;

fn compile_rank(object_type: &str) -> u8 {
    match object_type.to_uppercase().as_str() {
        "TYPE" => 0,
        "PACKAGE" => 1,
        "FUNCTION" | "PROCEDURE" => 2,
        "TYPE BODY" => 3,
        "PACKAGE BODY" => 4,
        "VIEW" => 5,
        "MATERIALIZED VIEW" => 6,
        "TRIGGER" => 7,
        _ => 8,
    }
}

const RECONNECTED: &str = "Die Oracle-Sitzung wurde neu aufgebaut. Paketvariablen, temporäre Tabellen und offene Cursor der alten Sitzung sind verloren; Sitzungseinstellungen wurden wiederhergestellt.";

const MAX_SESSION_SETTINGS: usize = 64;
const MAX_SESSION_STATEMENT: usize = 16_384;

const PROBE_TTL: Duration = Duration::from_secs(300);

#[derive(Default)]
pub(crate) struct SessionInit {
    settings: Mutex<Vec<(String, String)>>,
    notices: Mutex<Vec<String>>,
    warnings: Mutex<Option<super::oracle_warnings::PlsqlWarnings>>,
    touched: std::sync::atomic::AtomicBool,
    stale: std::sync::atomic::AtomicBool,
    schema: Mutex<Option<String>>,
}

pub(crate) struct EditorSession {
    init: Arc<SessionInit>,
    schema: Mutex<Option<String>>,
}

impl EditorSession {
    pub(crate) fn follow<T>(
        &self,
        c: &Connection,
        statement: &str,
        f: impl FnOnce() -> Result<T, String>,
    ) -> Result<T, String> {
        let (result, changed) = self
            .init
            .follow(c, &self.schema, &single_statement(statement), f);
        if changed {
            self.init
                .stale
                .store(true, std::sync::atomic::Ordering::Release);
        }
        result
    }
}

fn current_schema(c: &Connection) -> Result<String, String> {
    c.query_row_as(
        "SELECT SYS_CONTEXT('USERENV', 'CURRENT_SCHEMA') FROM dual",
        &[],
    )
    .map_err(map_err)
}

fn store_schema(known: &Mutex<Option<String>>, schema: Option<String>) {
    if let Ok(mut known) = known.lock() {
        *known = schema;
    }
}

impl SessionInit {
    fn is_empty(&self) -> bool {
        self.settings
            .lock()
            .is_ok_and(|settings| settings.is_empty())
    }

    fn apply(&self, conn: &Connection) -> Result<(), String> {
        let settings = self
            .settings
            .lock()
            .map_err(|_| "Oracle-Sitzungseinstellungen sind blockiert".to_string())?
            .clone();
        for (_, sql) in settings {
            conn.execute(&sql, &[]).map_err(|e| {
                format!(
                    "Abgebrochen, weil diese Sitzungseinstellung nicht übernommen werden konnte: {sql}\n{}\nSetze sie mit ALTER SESSION neu.",
                    map_err(e)
                )
            })?;
        }
        Ok(())
    }

    fn sync(&self, conn: &Connection) -> Result<(), String> {
        use std::sync::atomic::Ordering::{AcqRel, Release};
        if !self.stale.swap(false, AcqRel) {
            return Ok(());
        }
        store_schema(&self.schema, None);
        self.apply(conn)
            .inspect_err(|_| self.stale.store(true, Release))
    }

    fn follow<T>(
        &self,
        c: &Connection,
        known: &Mutex<Option<String>>,
        statement: &str,
        f: impl FnOnce() -> Result<T, String>,
    ) -> (Result<T, String>, bool) {
        let setting = session_setting_key(statement).is_some();
        if !setting
            && !matches!(
                sql::first_word(statement).as_str(),
                "BEGIN" | "DECLARE" | "CALL"
            )
        {
            return (f(), false);
        }
        let before = match known.lock().ok().and_then(|known| known.clone()) {
            Some(schema) => schema,
            None => match current_schema(c) {
                Ok(schema) => schema,
                Err(error) => return (Err(error), false),
            },
        };
        let result = f();
        let mut changed = setting && result.is_ok();
        if changed {
            self.remember_statement(statement);
        }
        let after = current_schema(c).ok();
        if let Some(schema) = after.as_ref().filter(|schema| **schema != before) {
            self.remember(
                "SET CURRENT_SCHEMA",
                Some(format!(
                    "ALTER SESSION SET CURRENT_SCHEMA = {}",
                    quote(schema)
                )),
            );
            changed = true;
        }
        store_schema(known, after);
        (result, changed)
    }

    fn remember(&self, key: &str, sql: Option<String>) {
        let Ok(mut settings) = self.settings.lock() else {
            return;
        };
        settings.retain(|(k, _)| k != key);
        if let Some(sql) = sql {
            if settings.len() >= MAX_SESSION_SETTINGS {
                settings.remove(0);
            }
            settings.push((key.to_string(), sql));
        }
    }

    fn remember_statement(&self, statement: &str) {
        if let Some(key) = session_setting_key(statement) {
            self.remember(
                &key,
                Some(statement.trim().trim_end_matches(';').to_string()),
            );
        }
    }

    fn touch(&self) {
        self.touched
            .store(true, std::sync::atomic::Ordering::Relaxed);
    }

    fn plain(&self) -> bool {
        !self.touched.load(std::sync::atomic::Ordering::Relaxed) && self.is_empty()
    }

    fn reopen(&self, login: &Login) -> Result<Connection, String> {
        let conn = connect_sync(&login.user, &login.password, &login.connect_string)?;
        let settings = self.settings.lock().map(|s| s.clone()).unwrap_or_default();
        for (_, sql) in settings {
            if conn.execute(&sql, &[]).is_err() {
                self.stale.store(true, std::sync::atomic::Ordering::Release);
            }
        }
        store_schema(&self.schema, None);
        if let Ok(mut applied) = self.warnings.lock() {
            *applied = None;
        }
        Ok(conn)
    }

    fn has(&self, key: &str) -> bool {
        self.settings
            .lock()
            .is_ok_and(|settings| settings.iter().any(|(k, _)| k == key))
    }

    fn notice(&self, message: &str) {
        if let Ok(mut notices) = self.notices.lock() {
            if notices.last().map(String::as_str) != Some(message) {
                notices.push(message.to_string());
            }
        }
    }

    fn take_notices(&self) -> Vec<String> {
        self.notices
            .lock()
            .map(|mut notices| std::mem::take(&mut *notices))
            .unwrap_or_default()
    }
}

fn session_setting_key(statement: &str) -> Option<String> {
    if statement.len() > MAX_SESSION_STATEMENT {
        return None;
    }
    let words: Vec<String> = sql::tokens(statement)
        .into_iter()
        .take(4)
        .map(|token| statement[token].to_uppercase())
        .collect();
    match words.as_slice() {
        [a, s, set, param, ..] if a == "ALTER" && s == "SESSION" && set == "SET" => {
            Some(format!("SET {param}"))
        }
        _ => None,
    }
}

const RUNNING: u8 = 0;
const CANCELLED_BY_USER: u8 = 1;
const TIMED_OUT: u8 = 2;
const KILLED: u8 = 3;

fn kill_session(login: &Login, action: &str, done: impl Fn() -> bool) -> Result<bool, String> {
    let conn = connect_sync(&login.user, &login.password, &login.connect_string)?;
    if done() {
        return Ok(false);
    }
    let mut stmt = conn
        .statement(
            "DECLARE n PLS_INTEGER := 0; marked EXCEPTION; PRAGMA EXCEPTION_INIT(marked, -31); BEGIN FOR s IN (SELECT sid, serial#, inst_id FROM gv$session WHERE module = :1 AND action = :2 AND status = 'ACTIVE' AND username = SYS_CONTEXT('USERENV', 'SESSION_USER') AND machine = SYS_CONTEXT('USERENV', 'HOST')) LOOP BEGIN EXECUTE IMMEDIATE 'ALTER SYSTEM KILL SESSION ''' || s.sid || ',' || s.serial# || ',@' || s.inst_id || ''' IMMEDIATE'; EXCEPTION WHEN marked THEN NULL; END; n := n + 1; END LOOP; :3 := n; END;",
        )
        .build()
        .map_err(map_err)?;
    stmt.execute(&[&MODULE, &action, &OracleType::Int64])
        .map_err(map_err)?;
    let killed: i64 = stmt.bind_value(3).map_err(map_err)?;
    Ok(killed > 0)
}

pub fn ensure_client_lib() {
    if oracle::InitParams::is_initialized() {
        return;
    }
    for dir in client_lib_candidates() {
        if has_client_lib(&dir)
            && oracle::InitParams::new()
                .oracle_client_lib_dir(&dir)
                .is_ok_and(|params| params.init().is_ok())
        {
            #[cfg(not(test))]
            remember_client_lib(&remembered_path(), &dir);
            return;
        }
    }
}

pub(super) fn use_client_lib_dir(dir: &Path) -> Result<(), String> {
    let found = [dir.to_path_buf(), dir.join("bin"), dir.join("lib")]
        .into_iter()
        .find(|candidate| has_client_lib(candidate))
        .ok_or("In diesem Ordner liegt kein Oracle-Client.")?;
    remember_client_lib(&remembered_path(), &found);
    if remembered_client_lib(&remembered_path()).as_ref() != Some(&found) {
        return Err("Der Ordner konnte nicht gespeichert werden.".into());
    }
    Ok(())
}

fn remembered_path() -> PathBuf {
    crate::mcp::config::config_dir().join("oracle-client")
}

fn remembered_client_lib(file: &Path) -> Option<PathBuf> {
    let text = std::fs::read_to_string(file).ok()?;
    let dir = text.trim();
    (!dir.is_empty()).then(|| PathBuf::from(dir))
}

fn remember_client_lib(file: &Path, dir: &Path) {
    if remembered_client_lib(file).as_deref() == Some(dir) {
        return;
    }
    let saved = file
        .parent()
        .map_or(Ok(()), std::fs::create_dir_all)
        .and_then(|()| std::fs::write(file, dir.to_string_lossy().as_bytes()));
    if let Err(error) = saved {
        log::warn!("Oracle-Client-Pfad nicht gespeichert: {error}");
    }
}

#[cfg(target_os = "linux")]
pub fn exec_with_client_lib() {
    use std::os::unix::process::CommandExt;
    const MARK: &str = "L8DB_ORACLE_CLIENT_EXEC";
    if std::env::var_os(MARK).is_some() {
        return;
    }
    let Some(dir) = find_client_lib_dir() else {
        return;
    };
    let current = std::env::var_os("LD_LIBRARY_PATH").unwrap_or_default();
    let mut paths: Vec<PathBuf> = std::env::split_paths(&current)
        .filter(|path| !path.as_os_str().is_empty())
        .collect();
    if paths.contains(&dir) {
        return;
    }
    paths.push(dir);
    let Ok(paths) = std::env::join_paths(paths) else {
        return;
    };
    let mut args = std::env::args_os();
    let Some(name) = args.next() else {
        return;
    };
    let _ = crate::process::std_command("/proc/self/exe")
        .arg0(name)
        .args(args)
        .env("LD_LIBRARY_PATH", paths)
        .env(MARK, "1")
        .exec();
}

pub(super) fn is_client_lib(file: &str) -> bool {
    if cfg!(target_os = "windows") {
        file.eq_ignore_ascii_case("oci.dll")
    } else if cfg!(target_os = "macos") {
        file == "libclntsh.dylib"
    } else {
        file.starts_with("libclntsh.so")
    }
}

fn has_client_lib(dir: &Path) -> bool {
    std::fs::read_dir(dir)
        .map(|entries| {
            entries
                .flatten()
                .any(|e| is_client_lib(&e.file_name().to_string_lossy()) && e.path().exists())
        })
        .unwrap_or(false)
}

fn instant_client_dirs(parent: &Path) -> Vec<PathBuf> {
    let mut dirs: Vec<PathBuf> = std::fs::read_dir(parent)
        .map(|entries| {
            entries
                .flatten()
                .map(|e| e.path())
                .filter(|p| {
                    p.file_name()
                        .is_some_and(|n| n.to_string_lossy().starts_with("instantclient"))
                })
                .collect()
        })
        .unwrap_or_default();
    dirs.sort();
    dirs.reverse();
    dirs
}

pub(super) fn client_lib_candidates() -> impl Iterator<Item = PathBuf> {
    let mut dirs = Vec::new();
    if let Some(home) = std::env::var_os("ORACLE_HOME") {
        dirs.push(PathBuf::from(&home).join("lib"));
        dirs.push(PathBuf::from(home));
    }
    let path_vars: &[&str] = if cfg!(target_os = "windows") {
        &["PATH"]
    } else if cfg!(target_os = "macos") {
        &["DYLD_LIBRARY_PATH", "DYLD_FALLBACK_LIBRARY_PATH"]
    } else {
        &["LD_LIBRARY_PATH"]
    };
    for var in path_vars {
        if let Some(paths) = std::env::var_os(var) {
            dirs.extend(std::env::split_paths(&paths));
        }
    }
    dirs.extend(remembered_client_lib(&remembered_path()));
    dirs.extend(["/opt/homebrew/lib", "/usr/local/lib"].map(PathBuf::from));
    if let Some(home) = std::env::var_os("HOME")
        .or_else(|| std::env::var_os("USERPROFILE"))
        .map(PathBuf::from)
    {
        dirs.push(home.join("lib"));
    }
    dirs.into_iter()
        .chain(std::iter::once_with(discovered_client_lib_candidates).flatten())
}

fn discovered_client_lib_candidates() -> Vec<PathBuf> {
    let mut dirs = Vec::new();
    if let Some(home) = std::env::var_os("HOME")
        .or_else(|| std::env::var_os("USERPROFILE"))
        .map(PathBuf::from)
    {
        dirs.extend(instant_client_dirs(&home));
        dirs.extend(instant_client_dirs(&home.join("Downloads")));
    }
    for parent in [
        "/opt/oracle",
        "/opt",
        "/usr/lib/oracle",
        "C:\\oracle",
        "C:\\",
    ] {
        dirs.extend(instant_client_dirs(Path::new(parent)));
    }
    dirs
}

pub fn find_client_lib_dir() -> Option<PathBuf> {
    client_lib_candidates().find(|dir| has_client_lib(dir))
}

#[cfg(test)]
fn find_client_lib_in(candidates: &[PathBuf]) -> Option<PathBuf> {
    candidates.iter().find(|dir| has_client_lib(dir)).cloned()
}

#[cfg(test)]
mod tests {
    #[test]
    fn only_missing_rights_blame_the_database_user() {
        use super::{stuck_reason, Stuck};
        for code in ["ORA-01031", "ORA-00942", "ORA-00027"] {
            assert_eq!(stuck_reason(&format!("{code}: x")), Stuck::Privileges);
        }
        assert_eq!(stuck_reason("ORA-12541: x"), Stuck::Unresponsive);
    }

    #[test]
    fn plain_new_column_names_follow_oracle_case() {
        assert_eq!(super::new_column_name("name"), "NAME");
        assert_eq!(super::new_column_name("order_id$2"), "ORDER_ID$2");
        assert_eq!(super::new_column_name("Mixed Case"), "Mixed Case");
        assert_eq!(super::new_column_name("1st"), "1st");
        assert_eq!(super::new_column_name("größe"), "größe");
    }

    #[test]
    fn script_results_sum_affected_rows_and_report_progress() {
        let dml = |rows| super::QueryResult {
            columns: vec![],
            rows: vec![],
            rows_affected: Some(rows),
            execution_time_ms: 1,
            truncated: false,
        };
        let mut total = None;
        for rows in [Some(500), None] {
            total = super::add_affected(total, rows);
        }
        let combined = super::combine_script_results(total, dml(20));
        assert_eq!(combined.rows_affected, Some(520));
        assert_eq!(
            super::combine_script_results(None, dml(20)).rows_affected,
            Some(20)
        );
        let query = super::QueryResult {
            columns: vec!["N".into()],
            rows_affected: None,
            ..dml(0)
        };
        assert_eq!(
            super::combine_script_results(Some(500), query).rows_affected,
            None
        );
        assert_eq!(
            super::script_error("ORA-00942".into(), 1, 3),
            "Anweisung 2 von 3 fehlgeschlagen (1 bereits ausgeführt): ORA-00942"
        );
        assert_eq!(super::script_error("ORA-00942".into(), 0, 1), "ORA-00942");
    }

    #[test]
    fn push_script_merges_package_spec_and_body() {
        let mut out = Vec::new();
        super::push_script(
            &mut out,
            "HR",
            "PKG".into(),
            "PACKAGE",
            "PACKAGE pkg IS END;",
        );
        super::push_script(
            &mut out,
            "HR",
            "PKG".into(),
            "PACKAGE BODY",
            "PACKAGE BODY pkg IS END;",
        );
        assert_eq!(out.len(), 1);
        let script = &out[0].1;
        assert!(script.starts_with("CREATE OR REPLACE PACKAGE \"HR\".\"PKG\""));
        assert!(script.contains("\n/\n\nCREATE OR REPLACE PACKAGE BODY \"HR\".\"PKG\""));
        let moved = crate::db::requalify_schema(script, "HR", "DEV");
        assert!(moved.contains("\"DEV\".\"PKG\""));
        assert!(!moved.contains("\"HR\""));
    }

    use super::*;

    #[tokio::test]
    #[ignore = "requires the Oracle BIG paging fixture"]
    async fn deep_mixed_page_ties() {
        let url = std::env::var("L8DB_PERF_ORACLE_URL").unwrap();
        let adapter = OracleAdapter::new(
            &url,
            crate::db::pool::create_pool_state(),
            "mixed-ties".into(),
        )
        .unwrap();
        adapter.run_browse(|c| {
            let target = "(SELECT id, CASE WHEN id <= 5000 THEN 'Z' WHEN id <= 5040 THEN 'M' ELSE 'A' END name FROM big WHERE id <= 8192)";
            let all = run_query(c, &format!("SELECT {ROWID_SELECT} FROM {target} t ORDER BY t.name DESC, t.id"))?.1;
            assert_eq!(all.len(), 8192);
            let mut metadata = BrowseMetadata { keys: vec!["ID".into()], numeric_key: Some("ID".into()), text_sort: Some("NAME".into()), ..Default::default() };
            for offset in [4123, 4950, 5040, 8150, 8192] {
                let expected = &all[offset..(offset + 100).min(all.len())];
                let jump = descending_text_jump(target, "t.name", "t.id", offset as i64, 100);
                assert_eq!(run_query(c, &jump)?.1, expected, "jump {offset}");
                let last = &all[offset - 1];
                let anchor = crate::db::PageBoundary { key: "ID".into(), value: last[1].as_i64().unwrap(), sort_text: Some(last[2].as_str().unwrap().to_string()) };
                for indexed in [false, true] {
                    metadata.reverse_index = indexed;
                    let page = read_after(c, target, &metadata, Some(("NAME", true)), 100, &anchor)?.unwrap();
                    assert_eq!(page.1, expected, "seek {offset}, indexed {indexed}");
                }
            }
            Ok(())
        }).await.unwrap();
    }

    #[tokio::test]
    #[ignore = "requires the isolated A36_FIXTURE Oracle schema on loopback"]
    async fn live_oracle_text_limit_catalog_fixture() {
        let url = std::env::var("L8DB_A36_ORACLE_URL").expect("Missing isolated Oracle fixture");
        let adapter =
            OracleAdapter::new(&url, crate::db::pool::create_pool_state(), "a36".into()).unwrap();
        assert_eq!(
            adapter.tcp.as_ref().map(|(host, _)| host.as_str()),
            Some("127.0.0.1")
        );
        assert!(adapter.user.eq_ignore_ascii_case("A36_FIXTURE"));
        let columns = adapter
            .list_table_column_metadata("A36_FIXTURE", "L8DB_A36_TEXT_LIMIT")
            .await
            .unwrap();
        assert_eq!(columns.len(), 4);
        for (name, expected) in [
            ("B", serde_json::json!({"length": 4, "unit": "BYTE"})),
            ("C", serde_json::json!({"length": 2, "unit": "CHAR"})),
            ("N", serde_json::json!({"length": 2, "unit": "CHAR"})),
            ("R", serde_json::Value::Null),
        ] {
            let column = columns
                .iter()
                .find(|column| column.column.name == name)
                .unwrap();
            assert_eq!(
                serde_json::to_value(&column.oracle_text_limit).unwrap(),
                expected
            );
        }
    }

    #[test]
    fn requalifies_unquoted_oracle_qualifiers_case_insensitively() {
        let sql = "SELECT hr.f(x), Hr.T.id, \"HR\".u, \"hr\".v, hrx.w, x.hr.y, 'hr.z', nq'[hr.q]' FROM hr.t";
        assert_eq!(
            requalify(sql, "HR", "DEV"),
            "SELECT \"DEV\".f(x), \"DEV\".T.id, \"DEV\".u, \"hr\".v, hrx.w, x.hr.y, 'hr.z', nq'[hr.q]' FROM \"DEV\".t"
        );
        assert_eq!(
            requalify("SELECT \"Mixed\".a, mixed.b FROM dual", "Mixed", "DEV"),
            "SELECT \"DEV\".a, mixed.b FROM dual"
        );
    }

    #[test]
    fn view_create_script_and_select_body() {
        let ddl = view_create_script(
            "ZEN",
            "V_X",
            &["REF".to_string(), "NAME".to_string()],
            Some("DEFINER"),
            "SELECT a.ref, (SELECT n FROM t WHERE x = 'AS') AS name FROM a\n",
        );
        assert_eq!(
            ddl,
            "CREATE OR REPLACE FORCE VIEW \"ZEN\".\"V_X\"\n(\n  \"REF\",\n  \"NAME\"\n)\nBEQUEATH DEFINER\nAS\nSELECT a.ref, (SELECT n FROM t WHERE x = 'AS') AS name FROM a;"
        );
        assert_eq!(
            view_select_body(ddl.trim_end_matches(';')),
            "SELECT a.ref, (SELECT n FROM t WHERE x = 'AS') AS name FROM a"
        );
        assert_eq!(
            view_select_body("CREATE OR REPLACE VIEW s.v AS SELECT 1 FROM dual"),
            "SELECT 1 FROM dual"
        );
    }

    #[test]
    fn create_script_prefixes_and_qualifies() {
        assert_eq!(
            create_script("DEV", "TEST_FUNKTION", "FUNCTION", "function test_funktion(p NUMBER) RETURN NUMBER IS\nBEGIN RETURN p; END;"),
            "CREATE OR REPLACE FUNCTION \"DEV\".\"TEST_FUNKTION\"(p NUMBER) RETURN NUMBER IS\nBEGIN RETURN p; END;"
        );
        assert_eq!(
            create_script(
                "DEV",
                "PKG",
                "PACKAGE BODY",
                "PACKAGE BODY \"PKG\" AS\nEND;"
            ),
            "CREATE OR REPLACE PACKAGE BODY \"DEV\".\"PKG\" AS\nEND;"
        );
        assert_eq!(
            create_script(
                "DEV",
                "P",
                "PROCEDURE",
                "PROCEDURE dev.p IS BEGIN NULL; END;"
            ),
            "CREATE OR REPLACE PROCEDURE \"DEV\".\"P\" IS BEGIN NULL; END;"
        );
        assert_eq!(
            create_script("DEV", "X", "FUNCTION", "irgendwas"),
            "CREATE OR REPLACE irgendwas"
        );
    }

    #[test]
    fn remembers_client_lib_dir_for_other_processes() {
        let root = std::env::temp_dir().join(format!("l8db-oracle-memo-{}", std::process::id()));
        let file = root.join("config").join("oracle-client");
        assert_eq!(super::remembered_client_lib(&file), None);
        super::remember_client_lib(&file, &root.join("a"));
        super::remember_client_lib(&file, &root.join("b"));
        assert_eq!(super::remembered_client_lib(&file), Some(root.join("b")));
        std::fs::write(&file, " \n").unwrap();
        assert_eq!(super::remembered_client_lib(&file), None);
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn finds_client_lib_dir_in_candidates() {
        let dir = std::env::temp_dir().join(format!("l8db-oracle-{}", std::process::id()));
        let empty = dir.join("leer");
        std::fs::create_dir_all(&empty).unwrap();
        let name = if cfg!(target_os = "windows") {
            "oci.dll"
        } else if cfg!(target_os = "macos") {
            "libclntsh.dylib"
        } else {
            "libclntsh.so.21.1"
        };
        std::fs::write(dir.join(name), b"").unwrap();
        assert_eq!(
            find_client_lib_in(&[empty.clone(), dir.clone()]),
            Some(dir.clone())
        );
        assert_eq!(find_client_lib_in(&[empty]), None);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn sqlplus_bind_types_and_exec_lines_map_like_sqlplus() {
        assert!(matches!(
            bind_type("number"),
            Ok(OracleType::Number(0, -127))
        ));
        assert!(matches!(
            bind_type("VARCHAR2(30 CHAR)"),
            Ok(OracleType::Varchar2(120))
        ));
        assert!(matches!(bind_type("varchar2"), Ok(OracleType::Varchar2(1))));
        assert!(matches!(
            bind_type("CHAR(5000)"),
            Ok(OracleType::Char(2000))
        ));
        assert!(matches!(bind_type("REFCURSOR"), Ok(OracleType::RefCursor)));
        assert!(bind_type("DATE").unwrap_err().starts_with("SP2-0553"));
        assert_eq!(single_statement("EXEC :n := 5"), "BEGIN :n := 5; END;");
        assert_eq!(
            single_statement("exec pkg.run(1, -\n  2)"),
            "BEGIN pkg.run(1, \n  2); END;"
        );
        assert_eq!(single_statement("COMMIT;"), "COMMIT");
        assert_eq!(
            single_statement("SELECT 1 FROM dual;"),
            "SELECT 1 FROM dual"
        );
    }

    #[test]
    fn prepares_statements() {
        assert_eq!(prepare("SELECT 1 FROM DUAL;"), "SELECT 1 FROM DUAL");
        assert_eq!(
            prepare("SELECT 1 FROM DUAL; -- hinweis"),
            "SELECT 1 FROM DUAL"
        );
        assert_eq!(
            prepare("-- kopf\nSELECT 1 FROM DUAL;\n/* ende */\n"),
            "SELECT 1 FROM DUAL"
        );
        assert_eq!(prepare("SELECT ';' FROM DUAL;"), "SELECT ';' FROM DUAL");
        assert_eq!(
            prepare("SELECT 'it''s;' FROM DUAL;;"),
            "SELECT 'it''s;' FROM DUAL"
        );
        assert_eq!(prepare("BEGIN NULL; END;\n/\n"), "BEGIN NULL; END;");
        assert_eq!(prepare("begin null; end"), "begin null; end;");
        assert_eq!(
            prepare("CREATE OR REPLACE PROCEDURE p AS BEGIN NULL; END;\n/"),
            "CREATE OR REPLACE PROCEDURE p AS BEGIN NULL; END;"
        );
        assert_eq!(
            prepare("CREATE TABLE t (TYPE NUMBER);"),
            "CREATE TABLE t (TYPE NUMBER)"
        );
        assert_eq!(prepare("SELECT 4/2 FROM DUAL;"), "SELECT 4/2 FROM DUAL");
        assert!(is_query(&prepare("/* x */ SELECT 1 FROM DUAL")));
        assert_eq!(prepare("   "), "");
    }

    fn lenient<T>(what: &str, result: Result<T, String>, allowed: &[&str]) -> Option<T> {
        match result {
            Ok(v) => Some(v),
            Err(e) if allowed.iter().any(|code| e.contains(code)) => {
                eprintln!("{what}: übersprungen ({e})");
                None
            }
            Err(e) => panic!("{what}: {e}"),
        }
    }

    const NO_PRIV: &[&str] = &["ORA-01031", "ORA-27486", "ORA-01950", "ORA-00942"];

    #[test]
    fn oracle_advertises_native_bind_parameters() {
        assert!(
            super::super::provider::DatabaseKind::Oracle
                .capabilities()
                .bind_parameters
        );
    }

    #[test]
    fn oracle_advertises_explain() {
        assert!(
            super::super::provider::DatabaseKind::Oracle
                .capabilities()
                .explain
        );
    }

    #[tokio::test]
    async fn call_timeout_follows_the_query_deadline() {
        use super::super::execution::{query_deadline, run, run_query, ExecutionOptions};
        let options = || {
            Some(ExecutionOptions {
                query_timeout: Some(7),
                ..Default::default()
            })
        };
        assert_eq!(query_deadline(), None);
        let timed = run_query(options(), false, async { Ok(query_deadline()) }).await;
        assert_eq!(timed, Ok(Some(std::time::Duration::from_secs(7))));
        let native = run_query(options(), true, async { Ok(query_deadline()) }).await;
        assert_eq!(native, Ok(Some(std::time::Duration::from_secs(7))));
        let untimed = run(options(), false, async { Ok(query_deadline()) }).await;
        assert_eq!(untimed, Ok(None));
    }

    #[tokio::test]
    #[ignore]
    async fn live_table_counts_agree_between_list_atlas_and_overview() {
        let url = std::env::var("L8DB_SMOKE_ORACLE_URL")
            .expect("Lab fehlt: L8DB_SMOKE_ORACLE_URL ist nicht gesetzt");
        let adapter =
            OracleAdapter::new(&url, crate::db::pool::create_pool_state(), "counts".into())
                .unwrap();
        for sql in [
            "BEGIN EXECUTE IMMEDIATE 'DROP MATERIALIZED VIEW FIXR_MV'; EXCEPTION WHEN OTHERS THEN NULL; END;",
            "BEGIN EXECUTE IMMEDIATE 'DROP TABLE FIXR_A PURGE'; EXCEPTION WHEN OTHERS THEN NULL; END;",
            "CREATE TABLE FIXR_A (id NUMBER PRIMARY KEY)",
            "CREATE TABLE FIXR_B (id NUMBER)",
            "DROP TABLE FIXR_B",
            "CREATE MATERIALIZED VIEW FIXR_MV AS SELECT id FROM FIXR_A",
        ] {
            adapter.execute_query(sql).await.unwrap();
        }
        let schema = adapter.list_schemas().await.unwrap();
        let owner = schema
            .iter()
            .find(|s| s.eq_ignore_ascii_case("L8DB"))
            .unwrap()
            .clone();
        let listed = adapter.list_tables(Some(&owner)).await.unwrap();
        let map = crate::mcp::schema_map(&adapter, crate::db::DatabaseKind::Oracle, &owner)
            .await
            .unwrap();
        let overview = adapter.get_database_overview().await.unwrap();
        for sql in [
            "DROP MATERIALIZED VIEW FIXR_MV",
            "DROP TABLE FIXR_A PURGE",
            "PURGE TABLE FIXR_B",
        ] {
            let _ = adapter.execute_query(sql).await;
        }
        let fixr: Vec<&str> = map
            .tables
            .iter()
            .map(|t| t.name.as_str())
            .filter(|n| n.starts_with("FIXR") || n.starts_with("BIN$"))
            .collect();
        assert_eq!(fixr, ["FIXR_A", "FIXR_MV"]);
        let counted = overview
            .schemas
            .iter()
            .find(|s| s.schema == owner)
            .unwrap()
            .table_count;
        assert_eq!(counted, listed.len() as i64);
    }

    #[tokio::test]
    #[ignore]
    async fn live_timed_out_query_releases_the_shared_connection() {
        let url = std::env::var("L8DB_SMOKE_ORACLE_URL")
            .expect("Lab fehlt: L8DB_SMOKE_ORACLE_URL ist nicht gesetzt");
        use super::super::execution::{run_query, ExecutionOptions};
        let adapter = OracleAdapter::new(
            &url,
            crate::db::pool::create_pool_state(),
            "call-timeout".into(),
        )
        .unwrap();
        adapter.execute_query("SELECT 1 FROM dual").await.unwrap();
        let options = || {
            Some(ExecutionOptions {
                query_timeout: Some(5),
                ..Default::default()
            })
        };
        let started = Instant::now();
        let slow = run_query(
            options(),
            false,
            adapter
                .execute_query("SELECT COUNT(*) FROM all_objects a, all_objects b, all_objects c"),
        )
        .await;
        assert!(slow.is_err());
        let next = run_query(
            options(),
            false,
            adapter.execute_query("SELECT 42 AS answer FROM dual"),
        )
        .await
        .expect("connection must be usable after a timeout");
        assert_eq!(next.rows.len(), 1);
        assert!(started.elapsed() < std::time::Duration::from_secs(8));
        let started = Instant::now();
        let sleeping = run_query(
            options(),
            false,
            adapter.execute_query("BEGIN DBMS_SESSION.SLEEP(40); END;"),
        )
        .await;
        assert!(sleeping.is_err());
        let after_sleep = adapter.execute_query("SELECT 1 FROM dual").await;
        assert!(after_sleep.is_ok(), "{after_sleep:?}");
        assert!(started.elapsed() < std::time::Duration::from_secs(20));
        let untimed = adapter
            .execute_query("BEGIN DBMS_SESSION.SLEEP(6); END;")
            .await;
        assert!(untimed.is_ok(), "{untimed:?}");
    }

    #[tokio::test]
    #[ignore]
    async fn live_transaction_plsql_changes() {
        let url = std::env::var("L8DB_SMOKE_ORACLE_URL")
            .expect("Lab fehlt: L8DB_SMOKE_ORACLE_URL ist nicht gesetzt");
        let a = OracleAdapter::new(&url, crate::db::pool::create_pool_state(), "txdiff".into())
            .unwrap();
        let _ = a.execute_query("DROP TABLE L8_TXDIFF PURGE").await;
        for sql in [
            "CREATE TABLE L8_TXDIFF (ID NUMBER PRIMARY KEY, STATE VARCHAR2(20), NOTE CLOB)",
            "INSERT INTO L8_TXDIFF VALUES (1, 'open', 'x')",
            "INSERT INTO L8_TXDIFF VALUES (2, 'gone', NULL)",
            "CREATE OR REPLACE PROCEDURE L8_TXDIFF_MOVE(p NUMBER, code OUT NUMBER) AS BEGIN UPDATE L8_TXDIFF SET STATE = 'moved' WHERE ID = p; INSERT INTO L8_TXDIFF VALUES (3, 'new', NULL); DELETE FROM L8_TXDIFF WHERE ID = 2; code := 0; DBMS_OUTPUT.PUT_LINE('code=' || code); END;",
        ] {
            a.execute_query(sql).await.expect(sql);
        }
        tokio::time::sleep(std::time::Duration::from_secs(8)).await;
        let mut conn = a.open_connection().await.unwrap().into_inner().unwrap();
        tx_begin(&mut conn);
        let block =
            tx_execute(&conn, "DECLARE c NUMBER; BEGIN L8_TXDIFF_MOVE(1, c); END;").expect("block");
        assert_eq!(block.rows_affected, None);
        assert_eq!(read_output(&conn).unwrap(), vec!["code=0".to_string()]);
        let seen = tx_execute(&conn, "SELECT STATE FROM L8_TXDIFF WHERE ID = 1").unwrap();
        assert_eq!(seen.rows[0]["STATE"], "moved");
        match tx_table_changes(&conn) {
            Ok(tables) => {
                let table = tables
                    .iter()
                    .find(|t| t.table == "L8_TXDIFF")
                    .expect("table");
                assert_eq!(table.note, None);
                assert_eq!(table.key_columns, vec!["ID".to_string()]);
                let mut added: Vec<String> =
                    table.added.iter().map(|r| r["STATE"].to_string()).collect();
                let mut removed: Vec<String> = table
                    .removed
                    .iter()
                    .map(|r| r["STATE"].to_string())
                    .collect();
                added.sort();
                removed.sort();
                assert_eq!(added, vec!["\"moved\"", "\"new\""]);
                assert_eq!(removed, vec!["\"gone\"", "\"open\""]);
                assert!(table.added.iter().all(|r| r.get("NOTE").is_none()));
            }
            Err(e) => assert!(e.contains("V$LOCKED_OBJECT"), "{e}"),
        }
        tx_finish(&mut conn, false).unwrap();
        let after = a
            .execute_query("SELECT COUNT(*) AS N FROM L8_TXDIFF")
            .await
            .unwrap();
        assert_eq!(after.rows[0]["N"], 2);
        let _ = a.execute_query("DROP PROCEDURE L8_TXDIFF_MOVE").await;
        let _ = a.execute_query("DROP TABLE L8_TXDIFF PURGE").await;
    }

    #[tokio::test]
    #[ignore]
    async fn live_explain_plan_and_analyze() {
        let url = std::env::var("L8DB_SMOKE_ORACLE_URL")
            .expect("Lab fehlt: L8DB_SMOKE_ORACLE_URL ist nicht gesetzt");
        let a = OracleAdapter::new(&url, crate::db::pool::create_pool_state(), "explain".into())
            .unwrap();
        let _ = a.execute_query("DROP TABLE L8_EXPLAIN_T PURGE").await;
        a.execute_query("CREATE TABLE L8_EXPLAIN_T (ID NUMBER PRIMARY KEY, GRP NUMBER, V NUMBER)")
            .await
            .expect("create");
        a.execute_query("INSERT INTO L8_EXPLAIN_T SELECT LEVEL, MOD(LEVEL, 10), LEVEL FROM DUAL CONNECT BY LEVEL <= 5000")
            .await
            .expect("insert");
        a.execute_query("BEGIN DBMS_STATS.GATHER_TABLE_STATS(USER, 'L8_EXPLAIN_T'); END;")
            .await
            .expect("stats");
        let sql = "SELECT t.GRP, COUNT(*) FROM L8_EXPLAIN_T t JOIN L8_EXPLAIN_T u ON u.ID = t.ID WHERE t.V > 10 GROUP BY t.GRP ORDER BY 2 DESC;";

        let plan = a.explain_query(sql, false).await.expect("explain");
        let root = &plan[0]["Plan"];
        assert_eq!(root["Node Type"], "SELECT STATEMENT", "{plan}");
        assert!(root["Total Cost"].as_f64().unwrap() > 0.0, "{plan}");
        assert!(
            root["Plans"].as_array().is_some_and(|p| !p.is_empty()),
            "{plan}"
        );
        let text = plan.to_string();
        assert!(
            text.contains("\"Relation Name\":\"L8_EXPLAIN_T\""),
            "{plan}"
        );
        assert!(text.contains("\"Filter\""), "{plan}");
        assert!(!text.contains("Actual Total Time"), "{plan}");
        let leftovers = a
            .execute_query("SELECT COUNT(*) AS N FROM plan_table WHERE statement_id LIKE 'L8DB%'")
            .await
            .expect("plan_table");
        assert_eq!(leftovers.rows[0]["N"], 0);

        let err = a
            .explain_query("SELECT * FROM L8_EXPLAIN_MISSING", false)
            .await
            .unwrap_err();
        assert!(err.contains("ORA-00942"), "{err}");

        match a.explain_query(sql, true).await {
            Err(e) if e == plan::MISSING_PRIVILEGES => {
                assert!(
                    std::env::var("L8DB_ORACLE_REQUIRE_ANALYZE").is_err(),
                    "ANALYZE ohne Rechte: {e}"
                );
                eprintln!("analyze: {e}");
            }
            Err(e) => panic!("analyze: {e}"),
            Ok(analyzed) => {
                let root = &analyzed[0]["Plan"];
                assert!(analyzed[0]["Execution Time"].as_f64().unwrap() >= 0.0);
                assert_eq!(root["Actual Rows"], 10.0, "{analyzed}");
                let text = analyzed.to_string();
                assert!(text.contains("\"Actual Loops\""), "{analyzed}");
                assert!(text.contains("\"Shared Hit Blocks\""), "{analyzed}");
                let update = a
                    .explain_query("UPDATE L8_EXPLAIN_T SET V = -1 WHERE ID <= 100", true)
                    .await
                    .expect("analyze update");
                assert!(update[0]["Plan"].to_string().contains("UPDATE"), "{update}");
                let changed = a
                    .execute_query("SELECT COUNT(*) AS N FROM L8_EXPLAIN_T WHERE V = -1")
                    .await
                    .unwrap();
                assert_eq!(changed.rows[0]["N"], 0);
            }
        }
        a.execute_query("DROP TABLE L8_EXPLAIN_T PURGE")
            .await
            .expect("drop");
    }

    #[tokio::test]
    #[ignore]
    async fn live_master_detail_bind_parameters() {
        let url = std::env::var("L8DB_SMOKE_ORACLE_URL").expect("Oracle-Testverbindung fehlt");
        let adapter = OracleAdapter::new(
            &url,
            crate::db::pool::create_pool_state(),
            "bind-test".into(),
        )
        .unwrap();
        let result = adapter.execute_query_with_params(
            "SELECT $1 AS FIRST_VALUE, $1 AS REPEATED_VALUE, $2 AS NULL_VALUE FROM DUAL WHERE 42 = $3",
            &[Some("O'Reilly".into()), None, Some("42".into())],
        ).await.unwrap();
        assert_eq!(result.rows.len(), 1);
        assert_eq!(result.rows[0]["FIRST_VALUE"], "O'Reilly");
        assert_eq!(result.rows[0]["REPEATED_VALUE"], "O'Reilly");
        assert!(result.rows[0]["NULL_VALUE"].is_null());
    }

    #[tokio::test]
    #[ignore]
    async fn live_proxy_user_sees_rows_through_vpd() {
        let url = std::env::var("L8DB_SMOKE_ORACLE_URL")
            .expect("Lab fehlt: L8DB_SMOKE_ORACLE_URL ist nicht gesetzt");
        let system_url = std::env::var("L8DB_E2E_ORACLE_SYSTEM_URL")
            .expect("Lab fehlt: L8DB_E2E_ORACLE_SYSTEM_URL ist nicht gesetzt");
        let pool = crate::db::pool::create_pool_state();
        let system = OracleAdapter::new(&system_url, pool.clone(), "px-system".into()).unwrap();
        let owner = OracleAdapter::new(&url, pool.clone(), "px-owner".into()).unwrap();
        let schema = url::Url::parse(&url).unwrap().username().to_uppercase();
        let _ = system
            .execute_query(&format!(
                "BEGIN DBMS_RLS.DROP_POLICY('{schema}', 'L8DB_PX_T', 'L8DB_PX_P'); END;"
            ))
            .await;
        let _ = owner.execute_query("DROP TABLE L8DB_PX_T").await;
        let _ = system
            .execute_query("DROP USER L8DB_PX_TARGET CASCADE")
            .await;
        for sql in [
            "CREATE USER L8DB_PX_TARGET IDENTIFIED BY l8dbtarget".to_string(),
            "GRANT CREATE SESSION TO L8DB_PX_TARGET".to_string(),
            format!("ALTER USER L8DB_PX_TARGET GRANT CONNECT THROUGH {schema}"),
        ] {
            system.execute_query(&sql).await.expect(&sql);
        }
        for sql in [
            "CREATE TABLE L8DB_PX_T (OWNER_NAME VARCHAR2(128), V NUMBER)",
            "INSERT INTO L8DB_PX_T VALUES ('L8DB_PX_TARGET', 1)",
            "INSERT INTO L8DB_PX_T VALUES ('OTHER', 2)",
            "INSERT INTO L8DB_PX_T VALUES ('OTHER', 3)",
            "CREATE OR REPLACE FUNCTION L8DB_PX_F(s VARCHAR2, o VARCHAR2) RETURN VARCHAR2 AS BEGIN IF SYS_CONTEXT('USERENV', 'SESSION_USER') = s THEN RETURN NULL; END IF; RETURN 'OWNER_NAME = SYS_CONTEXT(''USERENV'', ''SESSION_USER'')'; END;",
            "GRANT SELECT ON L8DB_PX_T TO L8DB_PX_TARGET",
        ] {
            owner.execute_query(sql).await.expect(sql);
        }
        let policy = format!("BEGIN DBMS_RLS.ADD_POLICY(object_schema => '{schema}', object_name => 'L8DB_PX_T', policy_name => 'L8DB_PX_P', function_schema => '{schema}', policy_function => 'L8DB_PX_F'); END;");
        system.execute_query(&policy).await.expect("vpd policy");
        let separator = if url.contains('?') { "&" } else { "?" };
        let proxied = OracleAdapter::new(
            &format!("{url}{separator}proxy_user=l8db_px_target"),
            pool.clone(),
            "px-proxied".into(),
        )
        .unwrap();
        proxied.test_connection().await.expect("proxy connection");
        assert_eq!(
            owner
                .count_rows(&schema, "L8DB_PX_T", None, false)
                .await
                .unwrap(),
            3
        );
        assert_eq!(
            proxied
                .count_rows(&schema, "L8DB_PX_T", None, false)
                .await
                .unwrap(),
            1
        );
        let who = proxied
            .execute_query(
                "SELECT USER AS WHO, SYS_CONTEXT('USERENV', 'PROXY_USER') AS PROXY FROM DUAL",
            )
            .await
            .unwrap();
        assert_eq!(who.rows[0]["WHO"], "L8DB_PX_TARGET");
        assert_eq!(who.rows[0]["PROXY"], schema.as_str());
        let denied = OracleAdapter::new(
            &format!("{url}{separator}proxy_user=system"),
            pool,
            "px-denied".into(),
        )
        .unwrap();
        assert!(denied.test_connection().await.is_err());
        let _ = system
            .execute_query(&format!(
                "BEGIN DBMS_RLS.DROP_POLICY('{schema}', 'L8DB_PX_T', 'L8DB_PX_P'); END;"
            ))
            .await;
        let _ = owner.execute_query("DROP TABLE L8DB_PX_T").await;
        let _ = owner.execute_query("DROP FUNCTION L8DB_PX_F").await;
        let _ = system
            .execute_query("DROP USER L8DB_PX_TARGET CASCADE")
            .await;
    }

    #[tokio::test]
    #[ignore]
    async fn live_validate_sql_parses_without_executing() {
        let url = std::env::var("L8DB_SMOKE_ORACLE_URL")
            .expect("Lab fehlt: L8DB_SMOKE_ORACLE_URL ist nicht gesetzt");
        let a = OracleAdapter::new(
            &url,
            crate::db::pool::create_pool_state(),
            "validate".into(),
        )
        .unwrap();
        let count = |sql: &'static str| {
            let a = &a;
            async move {
                let r = a.execute_query(sql).await.unwrap();
                r.rows[0]["C"].to_string().trim_matches('"').to_string()
            }
        };
        for drop in [
            "DROP TABLE L8DB_VP_T",
            "DROP VIEW L8DB_VP_DEP",
            "DROP PACKAGE L8DB_VP_REAL",
            "DROP FUNCTION L8DB_VP_F",
            "DROP TABLE L8DB_VP_F_L8DB_TEMP",
        ] {
            let _ = a.execute_query(drop).await;
        }
        a.execute_query("CREATE TABLE L8DB_VP_T (ID NUMBER PRIMARY KEY)")
            .await
            .unwrap();

        a.validate_sql("CREATE TABLE L8DB_VALIDATE_PROBE (ID NUMBER)")
            .await
            .expect("create table on temp");
        assert!(a
            .execute_query("SELECT COUNT(*) AS C FROM L8DB_VALIDATE_PROBE")
            .await
            .is_err());
        let ddl = a
            .validate_sql("CREATE INDEX L8DB_VP_I ON L8DB_VP_T (ID)")
            .await
            .unwrap_err();
        assert!(ddl.contains("nicht prüfen"), "{ddl}");
        a.validate_sql("DROP TABLE L8DB_VP_T")
            .await
            .expect("drop existing");
        assert_eq!(count("SELECT COUNT(*) AS C FROM L8DB_VP_T").await, "0");

        a.validate_sql("SELECT 1 AS ONE FROM DUAL; SELECT 2 AS TWO FROM DUAL;\nCOMMIT;")
            .await
            .expect("script parses");
        a.validate_sql("-- c\nSELECT * FROM L8DB_VP_T WHERE ID = $1 AND ID <> :x")
            .await
            .expect("binds parse");
        a.validate_sql("BEGIN NULL; END;")
            .await
            .expect("plsql parses");
        a.validate_sql("BEGIN INSERT INTO L8DB_VP_T VALUES (1); COMMIT; END;")
            .await
            .expect("block parses");
        a.validate_sql("INSERT INTO L8DB_VP_T VALUES (2)")
            .await
            .expect("dml parses");
        a.validate_sql("DELETE FROM L8DB_VP_T")
            .await
            .expect("delete parses");
        assert_eq!(count("SELECT COUNT(*) AS C FROM L8DB_VP_T").await, "0");
        let big = format!("SELECT '{}' AS X FROM DUAL", "x".repeat(3000)).repeat(1)
            + &" UNION ALL SELECT 'y' FROM DUAL".repeat(2000);
        assert!(big.len() > 32767);
        a.validate_sql(&big).await.expect("large sql parses");
        let syntax = a.validate_sql("SELECT FROM WHERE").await.unwrap_err();
        assert!(syntax.contains("ORA-00936"), "{syntax}");
        let missing = a
            .validate_sql("SELECT 1 FROM DUAL;\nSELECT * FROM l8db_no_such_table")
            .await
            .unwrap_err();
        assert!(
            missing.contains("ORA-00942") && missing.contains("Position"),
            "{missing}"
        );
        assert!(a.validate_sql("BEGIN missing_thing; END;").await.is_err());
        assert!(a
            .validate_sql("UPDATE L8DB_VP_T SET nope = 1")
            .await
            .is_err());

        a.validate_sql(
            "CREATE OR REPLACE FUNCTION L8DB_VP_F RETURN NUMBER IS BEGIN RETURN 1; END L8DB_VP_F;",
        )
        .await
        .expect("valid function");
        assert_eq!(
            count("SELECT COUNT(*) AS C FROM user_objects WHERE object_name LIKE 'L8DB\\_VP\\_F%' ESCAPE '\\'").await,
            "0",
            "check must not create the real object"
        );
        let broken = a
            .validate_sql("CREATE OR REPLACE PROCEDURE L8DB_VP_P IS\nBEGIN\n  missing_thing;\nEND;")
            .await
            .unwrap_err();
        assert!(
            broken.contains("L8DB_VP_P")
                && !broken.contains("L8DB_TEMP")
                && broken.contains("Zeile 3"),
            "{broken}"
        );
        assert!(a
            .validate_sql("CREATE PROCEDURE L8DB_VP_P IS BEGIN NULL END;")
            .await
            .is_err());
        let bad_view = a
            .validate_sql(
                "CREATE OR REPLACE FORCE VIEW L8DB_VP_V AS SELECT x FROM l8db_no_such_table",
            )
            .await
            .unwrap_err();
        assert!(
            bad_view.contains("ORA-00942") && !bad_view.contains("manuell"),
            "{bad_view}"
        );
        a.validate_sql("CREATE OR REPLACE FORCE VIEW L8DB_VP_V (A) AS SELECT ID FROM L8DB_VP_T")
            .await
            .expect("valid view");
        a.validate_sql("CREATE PACKAGE L8DB_VP_K AS PROCEDURE p; END L8DB_VP_K;\n/\nCREATE PACKAGE BODY L8DB_VP_K AS PROCEDURE p IS BEGIN NULL; END p; END L8DB_VP_K;\n/")
            .await
            .expect("valid package");
        a.validate_sql("CREATE PACKAGE L8DB_VP_N AS TYPE t_rec IS RECORD (id NUMBER); PROCEDURE put(r t_rec); PROCEDURE run; END L8DB_VP_N;\n/\nCREATE PACKAGE BODY L8DB_VP_N AS PROCEDURE put(r t_rec) IS BEGIN NULL; END put; PROCEDURE run IS v L8DB_VP_N.t_rec; BEGIN L8DB_VP_N.put(v); END run; END L8DB_VP_N;\n/")
            .await
            .expect("self-qualified package types stay compatible");
        a.validate_sql("CREATE OR REPLACE PACKAGE L8DB_VP_T AS PROCEDURE run; END;\n/\nCREATE OR REPLACE PACKAGE BODY L8DB_VP_T AS PROCEDURE run IS n NUMBER; BEGIN SELECT L8DB_VP_T.id INTO n FROM L8DB_VP_T WHERE ROWNUM = 1; END; END;\n/")
            .await
            .expect("package named like a table keeps table qualifiers");
        let procs = 1500;
        let spec: String = (0..procs)
            .map(|i| format!("PROCEDURE p{i}(a NUMBER);\n"))
            .collect();
        let body: String = (0..procs)
            .map(|i| format!("PROCEDURE p{i}(a NUMBER) IS BEGIN NULL; END p{i};\n"))
            .collect();
        let big_pkg = format!("CREATE OR REPLACE PACKAGE L8DB_VP_BIG AS\n{spec}END L8DB_VP_BIG;\n/\nCREATE OR REPLACE PACKAGE BODY L8DB_VP_BIG AS\n{body}broken_call;\nEND L8DB_VP_BIG;\n/");
        assert!(big_pkg.len() > 100_000);
        let started = std::time::Instant::now();
        let big_err = a.validate_sql(&big_pkg).await.unwrap_err();
        eprintln!("big package check: {:?}", started.elapsed());
        assert!(
            big_err.contains(&format!("Zeile {}", procs + 2)),
            "{big_err}"
        );
        a.validate_sql(&big_pkg.replace("broken_call;\n", ""))
            .await
            .expect("large package");

        a.execute_query("CREATE OR REPLACE PACKAGE L8DB_VP_K_L8DB_TEMP AS PROCEDURE stale; END;")
            .await
            .expect("simulate leftover from a killed check");
        a.validate_sql("CREATE PACKAGE L8DB_VP_K AS PROCEDURE p; END L8DB_VP_K;")
            .await
            .expect("leftover is replaced, not reported");
        let nospec = a
            .validate_sql("CREATE PACKAGE BODY L8DB_VP_K AS PROCEDURE p IS BEGIN NULL; END p; END;")
            .await
            .unwrap_err();
        assert!(nospec.contains("Spezifikation"), "{nospec}");

        a.execute_query(
            "CREATE OR REPLACE PACKAGE L8DB_VP_REAL AS FUNCTION f RETURN NUMBER; END L8DB_VP_REAL;",
        )
        .await
        .unwrap();
        a.execute_query("CREATE OR REPLACE PACKAGE BODY L8DB_VP_REAL AS FUNCTION f RETURN NUMBER IS BEGIN RETURN 1; END f; END L8DB_VP_REAL;")
            .await
            .unwrap();
        a.execute_query("CREATE VIEW L8DB_VP_DEP AS SELECT L8DB_VP_REAL.f AS V FROM DUAL")
            .await
            .unwrap();
        a.validate_sql("CREATE OR REPLACE PACKAGE BODY L8DB_VP_REAL AS FUNCTION f RETURN NUMBER IS BEGIN RETURN 2; END f; END L8DB_VP_REAL;")
            .await
            .expect("body against existing spec");
        let bad_body = a
            .validate_sql("CREATE OR REPLACE PACKAGE BODY L8DB_VP_REAL AS FUNCTION g RETURN NUMBER IS BEGIN RETURN 2; END g; END L8DB_VP_REAL;")
            .await
            .unwrap_err();
        assert!(bad_body.contains("PLS-00323"), "{bad_body}");
        assert!(a
            .validate_sql("CREATE OR REPLACE PACKAGE L8DB_VP_REAL AS FUNCTION f RETURN NUMBER END;")
            .await
            .is_err());
        assert_eq!(
            count("SELECT COUNT(*) AS C FROM user_objects WHERE object_name IN ('L8DB_VP_REAL', 'L8DB_VP_DEP') AND status <> 'VALID'").await,
            "0",
            "real objects must stay valid"
        );
        assert_eq!(count("SELECT V AS C FROM L8DB_VP_DEP").await, "1");

        let user = a
            .execute_query("SELECT USER AS C FROM DUAL")
            .await
            .unwrap()
            .rows[0]["C"]
            .as_str()
            .unwrap()
            .to_string();
        a.validate_sql(&format!("CREATE OR REPLACE EDITIONABLE FUNCTION \"{user}\".\"L8DB_VP_Q\" RETURN NUMBER IS BEGIN RETURN 1; END \"L8DB_VP_Q\";"))
            .await
            .expect("qualified function");
        let qualified = a
            .validate_sql(&format!(
                "CREATE OR REPLACE PROCEDURE {user}.l8db_vp_q IS BEGIN nope; END l8db_vp_q;"
            ))
            .await
            .unwrap_err();
        assert!(
            qualified.contains("PLS-00201") && !qualified.contains("L8DB_TEMP"),
            "{qualified}"
        );

        a.execute_query("CREATE TABLE L8DB_VP_F_L8DB_TEMP (ID NUMBER)")
            .await
            .unwrap();
        let taken = a
            .validate_sql("CREATE FUNCTION L8DB_VP_F RETURN NUMBER IS BEGIN RETURN 1; END;")
            .await
            .unwrap_err();
        assert!(taken.contains("ORA-00955"), "{taken}");
        assert_eq!(
            count("SELECT COUNT(*) AS C FROM L8DB_VP_F_L8DB_TEMP").await,
            "0"
        );

        assert_eq!(
            count("SELECT COUNT(*) AS C FROM user_objects WHERE object_name LIKE '%L8DB\\_TEMP' ESCAPE '\\' AND object_name <> 'L8DB_VP_F_L8DB_TEMP'").await,
            "0",
            "no temp objects left"
        );
        for drop in [
            "DROP TABLE L8DB_VP_T",
            "DROP VIEW L8DB_VP_DEP",
            "DROP PACKAGE L8DB_VP_REAL",
            "DROP TABLE L8DB_VP_F_L8DB_TEMP",
        ] {
            a.execute_query(drop).await.unwrap();
        }
    }

    #[tokio::test]
    #[ignore]
    async fn live_validate_sequences_types_and_drops_on_temp() {
        let url = std::env::var("L8DB_SMOKE_ORACLE_URL")
            .expect("Lab fehlt: L8DB_SMOKE_ORACLE_URL ist nicht gesetzt");
        let a = OracleAdapter::new(
            &url,
            crate::db::pool::create_pool_state(),
            "validate-more".into(),
        )
        .unwrap();
        for drop in [
            "DROP SEQUENCE L8DB_VM_S",
            "DROP TYPE L8DB_VM_T",
            "DROP TABLE L8DB_VM_X PURGE",
        ] {
            let _ = a.execute_query(drop).await;
        }
        a.execute_query("CREATE SEQUENCE L8DB_VM_S START WITH 50 MAXVALUE 1000")
            .await
            .unwrap();
        a.execute_query("SELECT L8DB_VM_S.NEXTVAL FROM DUAL")
            .await
            .unwrap();
        a.execute_query(
            "CREATE TYPE L8DB_VM_T AS OBJECT (n NUMBER, MEMBER FUNCTION f RETURN NUMBER)",
        )
        .await
        .unwrap();
        a.validate_sql("ALTER SEQUENCE L8DB_VM_S INCREMENT BY 5 MAXVALUE 2000 CYCLE")
            .await
            .expect("valid alter sequence");
        let low = a
            .validate_sql("ALTER SEQUENCE L8DB_VM_S MAXVALUE 10")
            .await
            .unwrap_err();
        assert!(
            low.contains("L8DB_VM_S") && !low.contains("L8DB_TEMP"),
            "{low}"
        );
        a.validate_sql("CREATE OR REPLACE TYPE BODY L8DB_VM_T AS MEMBER FUNCTION f RETURN NUMBER IS BEGIN RETURN n; END; END;")
            .await
            .expect("type body against stored spec");
        let bad = a
            .validate_sql("CREATE OR REPLACE TYPE BODY L8DB_VM_T AS MEMBER FUNCTION g RETURN NUMBER IS BEGIN RETURN n; END; END;")
            .await
            .unwrap_err();
        assert!(bad.contains("PLS-"), "{bad}");
        a.validate_sql(
            "CREATE TABLE L8DB_VM_X (ID NUMBER PRIMARY KEY)\n/\nCREATE SEQUENCE L8DB_VM_Y",
        )
        .await
        .expect("create table and sequence");
        a.validate_sql("DROP SEQUENCE L8DB_VM_S")
            .await
            .expect("drop existing");
        assert!(a.validate_sql("DROP VIEW L8DB_VM_NONE").await.is_err());
        let left = a
            .execute_query("SELECT COUNT(*) AS C FROM user_objects WHERE object_name LIKE '%L8DB\\_TEMP' ESCAPE '\\'")
            .await
            .unwrap();
        assert_eq!(left.rows[0]["C"].to_string().trim_matches('"'), "0");
        let seq = a
            .execute_query("SELECT TO_CHAR(increment_by) AS C FROM user_sequences WHERE sequence_name = 'L8DB_VM_S'")
            .await
            .unwrap();
        assert_eq!(seq.rows[0]["C"].to_string().trim_matches('"'), "1");
        for drop in ["DROP SEQUENCE L8DB_VM_S", "DROP TYPE L8DB_VM_T"] {
            a.execute_query(drop).await.unwrap();
        }
    }

    #[tokio::test]
    #[ignore]
    async fn live_validate_alter_table_on_temp_copy() {
        let url = std::env::var("L8DB_SMOKE_ORACLE_URL")
            .expect("Lab fehlt: L8DB_SMOKE_ORACLE_URL ist nicht gesetzt");
        let a = OracleAdapter::new(
            &url,
            crate::db::pool::create_pool_state(),
            "validate-alter".into(),
        )
        .unwrap();
        let count = |sql: &'static str| {
            let a = &a;
            async move {
                let r = a.execute_query(sql).await.unwrap();
                r.rows[0]["C"].to_string().trim_matches('"').to_string()
            }
        };
        let _ = a.execute_query("DROP TABLE L8DB_VA_T PURGE").await;
        a.execute_query(
            "CREATE TABLE L8DB_VA_T (ID NUMBER(10) PRIMARY KEY, NAME VARCHAR2(40), BETRAG NUMBER(12,2))",
        )
        .await
        .unwrap();
        a.execute_query("INSERT INTO L8DB_VA_T VALUES (1, NULL, 1)")
            .await
            .unwrap();
        a.execute_query("INSERT INTO L8DB_VA_T VALUES (2, 'dieser name ist viel zu lang', 2)")
            .await
            .unwrap();

        a.validate_sql(
            "ALTER TABLE L8DB_VA_T MODIFY (NAME VARCHAR2(80))\n/\nALTER TABLE L8DB_VA_T ADD (NEU NUMBER DEFAULT 0 NOT NULL)\n/\nALTER TABLE L8DB_VA_T DROP (BETRAG)",
        )
        .await
        .expect("valid alter script");
        assert_eq!(
            count("SELECT COUNT(*) AS C FROM user_tab_columns WHERE table_name = 'L8DB_VA_T'")
                .await,
            "3"
        );
        assert_eq!(
            count("SELECT MAX(char_length) AS C FROM user_tab_columns WHERE table_name = 'L8DB_VA_T' AND column_name = 'NAME'").await,
            "40"
        );

        let exists = a
            .validate_sql("ALTER TABLE L8DB_VA_T ADD (ID NUMBER)")
            .await
            .unwrap_err();
        assert!(
            exists.contains("ORA-01430") && !exists.contains("L8DB_TEMP"),
            "{exists}"
        );
        let data = a
            .validate_sql("ALTER TABLE L8DB_VA_T MODIFY (NAME VARCHAR2(10) NOT NULL)")
            .await
            .unwrap_err();
        assert!(
            data.contains("NULL-Werte") && data.contains("länger als 10"),
            "{data}"
        );
        let required = a
            .validate_sql("ALTER TABLE L8DB_VA_T ADD (PFLICHT NUMBER NOT NULL)")
            .await
            .unwrap_err();
        assert!(required.contains("ohne DEFAULT"), "{required}");
        let precision = a
            .validate_sql("ALTER TABLE L8DB_VA_T MODIFY (BETRAG NUMBER(5,1))")
            .await
            .unwrap_err();
        assert!(precision.contains("Genauigkeit"), "{precision}");
        let rename = a
            .validate_sql("ALTER TABLE L8DB_VA_T RENAME TO L8DB_VA_X")
            .await
            .unwrap_err();
        assert!(rename.contains("nicht prüfen"), "{rename}");

        assert_eq!(
            count("SELECT COUNT(*) AS C FROM user_objects WHERE object_name LIKE '%L8DB\\_TEMP' ESCAPE '\\'").await,
            "0",
            "no temp tables left"
        );
        assert_eq!(
            count("SELECT COUNT(*) AS C FROM user_recyclebin WHERE original_name = 'L8DB_VA_T_L8DB_TEMP'").await,
            "0",
            "temp tables are purged"
        );
        a.execute_query("DROP TABLE L8DB_VA_T PURGE").await.unwrap();
    }

    #[tokio::test]
    #[ignore]
    async fn live_all_functions() {
        let url = std::env::var("L8DB_SMOKE_ORACLE_URL")
            .expect("Lab fehlt: L8DB_SMOKE_ORACLE_URL ist nicht gesetzt");
        let a =
            OracleAdapter::new(&url, crate::db::pool::create_pool_state(), "live".into()).unwrap();
        let a = &a;
        let q = |sql: &str| {
            let sql = sql.to_string();
            async move { a.execute_query(&sql).await }
        };
        let cleanup = [
            "DROP TRIGGER L8_LIVE_TRG",
            "DROP VIEW L8_LIVE_V",
            "DROP SYNONYM L8_LIVE_SYN",
            "DROP TABLE L8_LIVE_CHILD CASCADE CONSTRAINTS",
            "DROP TABLE L8_LIVE_PARENT CASCADE CONSTRAINTS",
            "DROP TABLE L8_LIVE_CT CASCADE CONSTRAINTS",
            "DROP SEQUENCE L8_LIVE_SEQ",
            "DROP PACKAGE L8_LIVE_PKG",
            "DROP PROCEDURE L8_LIVE_PROC",
            "DROP FUNCTION L8_LIVE_FN",
            "BEGIN DBMS_SCHEDULER.DROP_JOB('L8_LIVE_JOB', TRUE); END;",
            "DROP USER L8_LIVE_USR CASCADE",
        ];
        for sql in cleanup {
            let _ = q(sql).await;
        }

        a.test_connection().await.expect("test_connection");
        assert!(!a.list_databases().await.expect("list_databases").is_empty());
        let schema = q("SELECT USER AS U FROM dual;").await.expect("user").rows[0]["U"]
            .as_str()
            .unwrap()
            .to_string();
        assert!(a
            .list_schemas()
            .await
            .expect("list_schemas")
            .contains(&schema));

        for sql in [
            "CREATE TABLE L8_LIVE_PARENT (ID NUMBER PRIMARY KEY, NAME VARCHAR2(50) NOT NULL, CREATED DATE DEFAULT SYSDATE)",
            "CREATE TABLE L8_LIVE_CHILD (ID NUMBER GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY, PARENT_ID NUMBER CONSTRAINT L8_LIVE_FK REFERENCES L8_LIVE_PARENT (ID), NOTE VARCHAR2(100), CONSTRAINT L8_LIVE_CHK CHECK (NOTE <> 'x'));",
            "CREATE INDEX L8_LIVE_IDX ON L8_LIVE_CHILD (NOTE, PARENT_ID)",
            "CREATE SEQUENCE L8_LIVE_SEQ",
            "CREATE OR REPLACE VIEW L8_LIVE_V AS SELECT ID, NAME FROM L8_LIVE_PARENT",
            "CREATE SYNONYM L8_LIVE_SYN FOR L8_LIVE_PARENT",
            "CREATE OR REPLACE TRIGGER L8_LIVE_TRG BEFORE INSERT ON L8_LIVE_PARENT FOR EACH ROW\nBEGIN\n  :NEW.NAME := UPPER(:NEW.NAME);\nEND;\n/\n",
            "-- Funktion\nCREATE OR REPLACE FUNCTION L8_LIVE_FN(p NUMBER) RETURN NUMBER IS\nBEGIN\n  RETURN p * 2;\nEND L8_LIVE_FN;\n/",
            "CREATE OR REPLACE PROCEDURE L8_LIVE_PROC(p OUT NUMBER) IS BEGIN p := L8_LIVE_FN(2); END;",
            "CREATE OR REPLACE PACKAGE L8_LIVE_PKG AS\n  FUNCTION f RETURN NUMBER;\n  PROCEDURE p;\nEND L8_LIVE_PKG;\n/",
            "CREATE OR REPLACE PACKAGE BODY L8_LIVE_PKG AS\n  FUNCTION f RETURN NUMBER IS BEGIN RETURN L8_LIVE_FN(1); END;\n  PROCEDURE p IS BEGIN NULL; END;\nEND L8_LIVE_PKG;\n/",
        ] {
            q(sql).await.unwrap_or_else(|e| panic!("{sql}: {e}"));
        }
        let ins = q("INSERT INTO L8_LIVE_PARENT (ID, NAME) VALUES (1, 'alpha');")
            .await
            .expect("insert");
        assert_eq!(ins.rows_affected, Some(1));
        q("INSERT INTO L8_LIVE_CHILD (PARENT_ID, NOTE) VALUES (1, 'n')")
            .await
            .expect("insert child");
        let sel = q("/* kopf */ SELECT NAME FROM L8_LIVE_PARENT; -- ende")
            .await
            .expect("select");
        assert_eq!(sel.rows[0]["NAME"], "ALPHA");

        a.set_server_output(true).await.expect("set_server_output");
        q("BEGIN\n  DBMS_OUTPUT.PUT_LINE('hallo');\nEND;\n/")
            .await
            .expect("plsql block");
        let out = a.take_server_output().await.expect("take_server_output");
        assert!(
            out.iter().any(|m| format!("{m:?}").contains("hallo")),
            "{out:?}"
        );
        a.set_server_output(false)
            .await
            .expect("set_server_output off");

        let fns = a
            .list_functions(Some(&schema))
            .await
            .expect("list_functions");
        let fn_oid = fns
            .iter()
            .find(|f| f.name == "L8_LIVE_FN")
            .expect("fn listed")
            .oid
            .clone();
        let pkg = fns
            .iter()
            .find(|f| f.name == "L8_LIVE_PKG")
            .expect("pkg listed");
        assert_eq!(pkg.return_type, "PACKAGE");
        for selected_schema in [Some(schema.as_str()), None] {
            let members = a
                .list_package_members(selected_schema)
                .await
                .expect("list_package_members");
            let names: Vec<_> = members
                .iter()
                .filter(|member| member.schema == schema && member.package == "L8_LIVE_PKG")
                .map(|member| member.name.as_str())
                .collect();
            assert_eq!(names, vec!["F", "P"]);
        }
        assert!(!a
            .list_functions(None)
            .await
            .expect("list_functions default")
            .is_empty());
        let procs = a
            .list_procedures(Some(&schema))
            .await
            .expect("list_procedures");
        q("GRANT SELECT ON L8_LIVE_PARENT TO PUBLIC")
            .await
            .expect("grant select");
        q("GRANT UPDATE (ID) ON L8_LIVE_PARENT TO PUBLIC")
            .await
            .expect("grant column update");
        let grants = a
            .list_object_grants(&schema, "L8_LIVE_PARENT")
            .await
            .expect("list grants");
        assert!(grants.iter().any(|grant| grant.grantee == "PUBLIC"
            && grant.privilege == "SELECT"
            && grant.column_name.is_none()
            && !grant.grantable));
        assert!(grants.iter().any(|grant| grant.grantee == "PUBLIC"
            && grant.privilege == "UPDATE"
            && grant.column_name.as_deref() == Some("ID")));
        assert!(a
            .list_object_grants(&schema, "L8_MISSING'OBJECT")
            .await
            .expect("missing object grants")
            .is_empty());
        let proc_oid = procs
            .iter()
            .find(|f| f.name == "L8_LIVE_PROC")
            .expect("proc listed")
            .oid
            .clone();
        let spec_oid = format!("{schema}\u{1f}L8_LIVE_PKG\u{1f}PACKAGE");
        let body_oid = format!("{schema}\u{1f}L8_LIVE_PKG\u{1f}PACKAGE BODY");
        for oid in [&fn_oid, &proc_oid, &spec_oid, &body_oid] {
            assert!(!a
                .get_function_definition(oid)
                .await
                .expect("definition")
                .is_empty());
        }
        for (oid, kind) in [
            (&fn_oid, "function"),
            (&proc_oid, "procedure"),
            (&spec_oid, "package_spec"),
            (&body_oid, "package_body"),
            (&spec_oid, "function"),
        ] {
            let r = a
                .compile_object(oid, kind)
                .await
                .unwrap_or_else(|e| panic!("compile {kind}: {e}"));
            assert_eq!(r.status, "VALID", "{kind}: {:?}", r.message);
        }
        let _ = q("CREATE OR REPLACE PACKAGE BODY L8_LIVE_PKG AS\n  FUNCTION f RETURN NUMBER IS BEGIN RETURN gibt_es_nicht(1); END;\n  PROCEDURE p IS BEGIN NULL; END;\nEND L8_LIVE_PKG;\n/").await;
        let broken = a
            .compile_object(&body_oid, "package_body")
            .await
            .expect("compile broken body");
        assert_eq!(broken.status, "INVALID");
        assert!(broken.line.is_some());
        assert!(
            broken.message.as_deref().unwrap_or("").contains("PLS-"),
            "{:?}",
            broken.message
        );
        q("CREATE OR REPLACE PACKAGE BODY L8_LIVE_PKG AS\n  FUNCTION f RETURN NUMBER IS BEGIN RETURN L8_LIVE_FN(1); END;\n  PROCEDURE p IS BEGIN NULL; END;\nEND L8_LIVE_PKG;\n/").await.expect("restore body");
        assert_eq!(
            a.compile_object(&body_oid, "package_body")
                .await
                .unwrap()
                .status,
            "VALID"
        );

        let used = a
            .list_used_by(&schema, "L8_LIVE_FN")
            .await
            .expect("list_used_by");
        assert!(used.iter().any(|d| d.name == "L8_LIVE_PKG"), "{used:?}");
        let used = a
            .list_used_by(&schema, "L8_LIVE_PARENT")
            .await
            .expect("list_used_by table");
        assert!(
            used.iter()
                .any(|d| d.name == "L8_LIVE_CHILD" && d.relation == "Fremdschlüssel"),
            "{used:?}"
        );
        let syn = a.list_synonyms(Some(&schema)).await.expect("list_synonyms");
        assert!(
            syn.iter()
                .any(|s| s.name == "L8_LIVE_SYN" && s.target_type == "table"),
            "{syn:?}"
        );
        a.list_synonyms(None).await.expect("list_synonyms default");

        let views = a.list_views(Some(&schema)).await.expect("list_views");
        assert!(views.iter().any(|v| v.name == "L8_LIVE_V"));
        assert!(a
            .get_view_definition(&schema, "L8_LIVE_V")
            .await
            .expect("view def")
            .contains("L8_LIVE_PARENT"));
        a.update_view_definition(&schema, "L8_LIVE_V", "SELECT ID FROM L8_LIVE_PARENT", true)
            .await
            .expect("view dry run");
        a.update_view_definition(&schema, "L8_LIVE_V", "SELECT ID FROM L8_LIVE_PARENT", false)
            .await
            .expect("view update");
        assert!(!a
            .get_view_definition(&schema, "L8_LIVE_V")
            .await
            .unwrap()
            .contains("NAME"));

        let tables = a.list_tables(Some(&schema)).await.expect("list_tables");
        assert!(tables.iter().any(|t| t.name == "L8_LIVE_PARENT"));
        a.list_tables(None).await.expect("list_tables default");
        assert_eq!(
            a.list_columns(Some(&schema), Some("L8_LIVE_PARENT"), None)
                .await
                .expect("list_columns")
                .len(),
            3
        );
        assert_eq!(
            a.list_columns(Some(&schema), Some("L8_LIVE_V"), Some("view"))
                .await
                .expect("list_columns view")
                .len(),
            1
        );
        a.list_columns(None, None, None)
            .await
            .expect("list_columns all");
        let detailed = a
            .list_table_columns_detailed(&schema, "L8_LIVE_PARENT")
            .await
            .expect("detailed");
        assert!(detailed[0].is_primary_key);
        assert_eq!(detailed[1].data_type, "VARCHAR2(50)");
        assert_eq!(detailed[1].character_maximum_length, Some(50));
        assert_eq!(detailed[2].column_default.as_deref(), Some("SYSDATE"));

        let data = a
            .fetch_rows(
                &schema,
                "L8_LIVE_PARENT",
                Some("ID = 1"),
                10,
                0,
                Some("NAME"),
                true,
                false,
                true,
            )
            .await
            .expect("fetch_rows");
        assert_eq!(data.rows.len(), 1);
        assert!(data.rows[0]["__ctid__"].is_string());
        assert_eq!(data.columns, vec!["ID", "NAME", "CREATED"]);
        let data = a
            .fetch_rows(&schema, "L8_LIVE_V", None, 10, 0, None, false, true, false)
            .await
            .expect("fetch_rows view");
        assert_eq!(data.rows.len(), 1);
        assert_eq!(
            a.count_rows(&schema, "L8_LIVE_PARENT", Some("ID = 1"), true)
                .await
                .expect("count_rows"),
            1
        );
        assert_eq!(
            a.count_rows(&schema, "L8_LIVE_PARENT", None, false)
                .await
                .expect("count_rows plain"),
            1
        );

        a.add_column(
            &schema,
            "L8_LIVE_PARENT",
            &AddColumnRequest {
                name: "EXTRA".into(),
                data_type: "VARCHAR2(10)".into(),
                is_nullable: false,
                default_value: Some("'x'".into()),
            },
        )
        .await
        .expect("add_column");
        a.alter_column(
            &schema,
            "L8_LIVE_PARENT",
            &AlterColumnRequest {
                old_name: "EXTRA".into(),
                new_name: Some("EXTRA2".into()),
                data_type: Some("VARCHAR2(20)".into()),
                set_not_null: Some(false),
                new_default: Some("'y'".into()),
                drop_default: false,
                using: None,
            },
        )
        .await
        .expect("alter_column");
        a.alter_column(
            &schema,
            "L8_LIVE_PARENT",
            &AlterColumnRequest {
                old_name: "EXTRA2".into(),
                new_name: None,
                data_type: None,
                set_not_null: None,
                new_default: None,
                drop_default: true,
                using: None,
            },
        )
        .await
        .expect("alter_column drop default");
        a.drop_column(&schema, "L8_LIVE_PARENT", "EXTRA2")
            .await
            .expect("drop_column");
        assert_eq!(
            a.list_table_columns_detailed(&schema, "L8_LIVE_PARENT")
                .await
                .unwrap()
                .len(),
            3
        );

        let fks = a
            .list_foreign_keys(&schema, "L8_LIVE_CHILD")
            .await
            .expect("list_foreign_keys");
        assert_eq!(fks.len(), 1);
        assert_eq!(fks[0].to_table, "L8_LIVE_PARENT");
        let trg = a
            .list_triggers(&schema, "L8_LIVE_PARENT")
            .await
            .expect("list_triggers");
        assert_eq!(trg.len(), 1);
        assert_eq!(trg[0].timing, "BEFORE");
        assert_eq!(trg[0].orientation, "ROW");
        let idx = a
            .list_indexes(&schema, "L8_LIVE_CHILD")
            .await
            .expect("list_indexes");
        let composite = idx
            .iter()
            .find(|i| i.name == "L8_LIVE_IDX")
            .expect("index listed");
        assert_eq!(composite.columns, vec!["NOTE", "PARENT_ID"]);
        assert!(idx.iter().any(|i| i.is_primary));
        let cons = a
            .list_constraints(&schema, "L8_LIVE_CHILD")
            .await
            .expect("list_constraints");
        for kind in ["PRIMARY KEY", "FOREIGN KEY", "CHECK"] {
            assert!(
                cons.iter().any(|c| c.constraint_type == kind),
                "{kind}: {cons:?}"
            );
        }
        assert!(a
            .list_sequences(Some(&schema))
            .await
            .expect("list_sequences")
            .iter()
            .any(|s| s.name == "L8_LIVE_SEQ"));
        a.list_sequences(None)
            .await
            .expect("list_sequences default");

        let ct = CreateTableRequest {
            schema: schema.clone(),
            name: "L8_LIVE_CT".into(),
            columns: vec![
                super::super::ColumnDefinition {
                    name: "ID".into(),
                    data_type: "NUMBER".into(),
                    is_nullable: false,
                    default_value: None,
                    is_primary_key: true,
                    is_unique: false,
                },
                super::super::ColumnDefinition {
                    name: "NAME".into(),
                    data_type: "VARCHAR2(20)".into(),
                    is_nullable: false,
                    default_value: Some("'n'".into()),
                    is_primary_key: false,
                    is_unique: false,
                },
                super::super::ColumnDefinition {
                    name: "CODE".into(),
                    data_type: "VARCHAR2(5)".into(),
                    is_nullable: true,
                    default_value: None,
                    is_primary_key: false,
                    is_unique: true,
                },
            ],
            if_not_exists: true,
            ..Default::default()
        };
        a.create_table(&ct).await.expect("create_table");
        a.create_table(&ct)
            .await
            .expect("create_table if_not_exists");
        a.truncate_table(&schema, "L8_LIVE_CT")
            .await
            .expect("truncate_table");
        a.drop_table(&schema, "L8_LIVE_CT")
            .await
            .expect("drop_table");

        let plan = a
            .explain_query("SELECT * FROM L8_LIVE_PARENT WHERE ID = 1;", false)
            .await
            .expect("explain_query");
        assert!(
            plan[0]["Plan"].to_string().contains("L8_LIVE_PARENT"),
            "{plan}"
        );

        if let Some(sessions) = lenient("list_sessions", a.list_sessions().await, NO_PRIV) {
            let me = sessions
                .iter()
                .find(|s| s.is_self)
                .expect("own session listed");
            lenient(
                "cancel_session",
                a.cancel_session(me.pid).await,
                &["ORA-01013", "ORA-00022", "ORA-01031"],
            );
            assert!(a.terminate_session(-1).await.is_err());
        }

        if lenient("create job", q("BEGIN DBMS_SCHEDULER.CREATE_JOB(job_name => 'L8_LIVE_JOB', job_type => 'PLSQL_BLOCK', job_action => 'BEGIN NULL; END;', start_date => SYSTIMESTAMP + INTERVAL '1' DAY, repeat_interval => 'FREQ=DAILY', enabled => FALSE); END;").await, NO_PRIV).is_some() {
            let jobs = a.list_scheduler_jobs().await.expect("list_scheduler_jobs");
            let job = jobs.iter().find(|j| j.name == "L8_LIVE_JOB").expect("job listed");
            assert!(!job.enabled);
            a.set_scheduler_job_enabled(&job.id, true).await.expect("enable job");
            a.set_scheduler_job_enabled(&job.id, false).await.expect("disable job");
            a.run_scheduler_job(&job.id).await.expect("run job");
            assert!(a.list_scheduler_jobs().await.unwrap().iter().any(|j| j.name == "L8_LIVE_JOB"));
        } else {
            lenient("list_scheduler_jobs", a.list_scheduler_jobs().await, NO_PRIV);
        }

        if lenient(
            "create_schema",
            a.create_schema("L8_LIVE_USR").await,
            NO_PRIV,
        )
        .is_some()
        {
            a.drop_schema("L8_LIVE_USR", true)
                .await
                .expect("drop_schema");
        }
        let overview = a
            .get_database_overview()
            .await
            .expect("get_database_overview");
        assert!(!overview.database.is_empty());
        assert!(overview.schemas.iter().any(|s| s.schema == schema));

        let script = a.execute_script("INSERT INTO L8_LIVE_PARENT (ID, NAME) VALUES (2, 'b'); SELECT COUNT(*) AS C FROM L8_LIVE_PARENT").await.expect("execute_script");
        assert!(script.iter().all(|r| r.success), "{script:?}");

        for sql in cleanup {
            let _ = q(sql).await;
        }
    }

    #[test]
    fn parses_url() {
        let a = OracleAdapter::new(
            "oracle://system:p%40ss@db.example.com:1522/FREEPDB1",
            crate::db::pool::create_pool_state(),
            "k".into(),
        )
        .unwrap();
        assert_eq!(a.connect_string, "//db.example.com:1522/FREEPDB1");
        assert_eq!(a.password, "p@ss");
        assert_eq!(a.tcp, Some(("db.example.com".to_string(), 1522)));
        assert!(OracleAdapter::new(
            "oracle://x@host",
            crate::db::pool::create_pool_state(),
            "k".into()
        )
        .is_err());
        let alias = OracleAdapter::new(
            "oracle://scott:tiger@ORCL/?connect_string=ORCL",
            crate::db::pool::create_pool_state(),
            "k".into(),
        )
        .unwrap();
        assert_eq!(alias.user, "scott");
        assert_eq!(alias.password, "tiger");
        assert_eq!(alias.connect_string, "ORCL");
        assert_eq!(alias.tcp, None);
        let corporate = OracleAdapter::new(
            "oracle://DEV_USER:XXX@db01.example.com:1521/smtest.example.com",
            crate::db::pool::create_pool_state(),
            "k".into(),
        )
        .unwrap();
        assert_eq!(
            corporate.connect_string,
            "//db01.example.com:1521/smtest.example.com"
        );
        assert_eq!(corporate.tcp, Some(("db01.example.com".to_string(), 1521)));
        assert!(is_query("  with x as (select 1 from dual) select * from x"));
    }

    #[test]
    fn parses_ezconnect_endpoints() {
        assert_eq!(
            ezconnect_endpoint("//db.example.com:1521/ORCLPDB"),
            Some(("db.example.com".to_string(), 1521))
        );
        assert_eq!(
            ezconnect_endpoint("db.example.com/ORCLPDB"),
            Some(("db.example.com".to_string(), 1521))
        );
        assert_eq!(
            ezconnect_endpoint("db.example.com:1521:ORCL"),
            Some(("db.example.com".to_string(), 1521))
        );
        assert_eq!(ezconnect_endpoint("ORCL"), None);
        assert_eq!(
            ezconnect_endpoint("(DESCRIPTION=(ADDRESS=(PROTOCOL=TCP)(HOST=h)(PORT=1521)))"),
            None
        );
        assert_eq!(ezconnect_endpoint("//db.example.com:99999/ORCLPDB"), None);
    }

    #[tokio::test]
    async fn unreachable_tcp_fails_fast() {
        let adapter = OracleAdapter::new(
            "oracle://scott:tiger@127.0.0.1:1/ORCL",
            crate::db::pool::create_pool_state(),
            "k".into(),
        )
        .unwrap();
        let error = adapter.ensure_reachable().await.unwrap_err();
        assert!(error.contains("127.0.0.1:1"), "{error}");
    }
}

fn table_columns(
    c: &Connection,
    schema: &str,
    table: &str,
    insertable: bool,
) -> Result<Vec<String>, String> {
    let extra = if insertable {
        " AND (virtual_column = 'NO' OR NVL(default_length, 0) = 0) AND identity_column = 'NO'"
    } else {
        ""
    };
    let sql = format!(
        "SELECT column_name FROM all_tab_cols WHERE owner = {} AND table_name = {} AND hidden_column = 'NO'{extra} ORDER BY column_id",
        lit(schema),
        lit(table)
    );
    Ok(fetch(c, &sql)?.iter().map(|r| s(r, 0)).collect())
}

fn existing_columns(c: &Connection, schema: &str, table: &str) -> Result<Vec<String>, String> {
    let columns = table_columns(c, schema, table, false)?;
    if columns.is_empty() {
        return Err(format!("Tabelle {schema}.{table} nicht gefunden"));
    }
    Ok(columns)
}

fn row_by_rowid(
    c: &Connection,
    schema: &str,
    table: &str,
    rowid: &str,
) -> Result<serde_json::Value, String> {
    let sql = format!(
        "SELECT {ROWID_SELECT} FROM {}.{} t WHERE t.ROWID = CHARTOROWID({})",
        quote(schema),
        quote(table),
        lit(rowid)
    );
    let (cols, rows) = run_query(c, &sql)?;
    rows_to_objects(&cols, rows)
        .into_iter()
        .next()
        .ok_or_else(|| "Zeile nicht gefunden".to_string())
}

fn sql_value(value: &Option<String>) -> String {
    value
        .as_deref()
        .map(lit)
        .unwrap_or_else(|| "NULL".to_string())
}

fn binary_sql_value(value: &Option<String>) -> Option<String> {
    let hex = super::hex_blob_body(value.as_deref()?)?;
    Some(format!("HEXTORAW('{hex}')"))
}

fn binary_columns(
    c: &Connection,
    schema: &str,
    table: &str,
    values: &std::collections::HashMap<String, Option<String>>,
) -> Result<std::collections::HashSet<String>, String> {
    if !values.values().any(|v| binary_sql_value(v).is_some()) {
        return Ok(Default::default());
    }
    let sql = format!(
        "SELECT column_name FROM all_tab_cols WHERE owner = {} AND table_name = {} AND data_type IN ('RAW', 'LONG RAW', 'BLOB')",
        lit(schema),
        lit(table)
    );
    Ok(fetch(c, &sql)?.iter().map(|r| s(r, 0)).collect())
}

const MAX_LITERAL: usize = 4000;

enum LongValue {
    Text(String),
    Bytes(Vec<u8>),
}

fn column_value(
    binary: &std::collections::HashSet<String>,
    col: &str,
    value: &Option<String>,
    long: &mut Vec<LongValue>,
) -> String {
    let hex = binary
        .contains(col)
        .then(|| value.as_deref().and_then(super::hex_blob_body))
        .flatten();
    let bound = match (hex, value) {
        (Some(hex), _) if hex.len() > MAX_LITERAL => LongValue::Bytes(
            (0..hex.len())
                .step_by(2)
                .filter_map(|i| u8::from_str_radix(&hex[i..i + 2], 16).ok())
                .collect(),
        ),
        (Some(_), _) => return binary_sql_value(value).unwrap_or_else(|| sql_value(value)),
        (None, Some(text)) if text.len() > MAX_LITERAL => LongValue::Text(text.clone()),
        _ => return sql_value(value),
    };
    long.push(bound);
    format!(":l8db_{}", long.len())
}

fn long_names(long: &[LongValue]) -> Vec<String> {
    (1..=long.len()).map(|n| format!("l8db_{n}")).collect()
}

fn long_params<'a>(
    names: &'a [String],
    long: &'a [LongValue],
) -> Vec<(&'a str, Box<dyn oracle::sql_type::ToSql + 'a>)> {
    names
        .iter()
        .zip(long)
        .map(|(name, value)| {
            let bound: Box<dyn oracle::sql_type::ToSql + 'a> = match value {
                LongValue::Text(text) => Box::new((text, &OracleType::CLOB)),
                LongValue::Bytes(bytes) => Box::new((bytes, &OracleType::BLOB)),
            };
            (name.as_str(), bound)
        })
        .collect()
}

pub fn tx_begin(c: &mut Connection) {
    c.set_autocommit(false);
    let _ = c.execute("BEGIN DBMS_OUTPUT.ENABLE(NULL); END;", &[]);
}

const TX_DIFF_MAX_TABLE_ROWS: usize = 200_000;
const TX_DIFF_MAX_ROWS: usize = 100;

#[derive(serde::Serialize)]
pub struct TxTableChanges {
    pub schema: String,
    pub table: String,
    pub key_columns: Vec<String>,
    pub added: Vec<serde_json::Value>,
    pub removed: Vec<serde_json::Value>,
    pub note: Option<String>,
}

pub fn tx_table_changes(c: &Connection) -> Result<Vec<TxTableChanges>, String> {
    let open = fetch(c, "SELECT DBMS_TRANSACTION.LOCAL_TRANSACTION_ID FROM dual")
        .ok()
        .map(|rows| rows.first().is_some_and(|row| !s(row, 0).is_empty()));
    if open == Some(false) {
        return Ok(vec![]);
    }
    let tables = fetch(
        c,
        "SELECT DISTINCT o.owner, o.object_name FROM v$locked_object l \
         JOIN all_objects o ON o.object_id = l.object_id \
         WHERE l.session_id = SYS_CONTEXT('USERENV', 'SID') AND o.object_type LIKE 'TABLE%' \
         ORDER BY 1, 2",
    )
    .map_err(|e| {
        let state = if open == Some(true) {
            "Die Transaktion hat offene Änderungen, aber die geänderten"
        } else {
            "Geänderte"
        };
        format!(
            "{state} Tabellen sind nicht ermittelbar (Leserecht auf V$LOCKED_OBJECT nötig): {e}"
        )
    })?;
    let as_of = fetch(c, "SELECT TO_CHAR(current_scn) FROM v$database")
        .or_else(|_| {
            fetch(
                c,
                "SELECT TO_CHAR(DBMS_FLASHBACK.GET_SYSTEM_CHANGE_NUMBER) FROM dual",
            )
        })
        .ok()
        .and_then(|rows| rows.first().map(|row| s(row, 0)))
        .filter(|scn| !scn.is_empty())
        .map(|scn| format!("AS OF SCN {scn}"))
        .unwrap_or_else(|| "AS OF TIMESTAMP SYSTIMESTAMP".to_string());
    Ok(tables
        .iter()
        .map(|row| tx_table_diff(c, &s(row, 0), &s(row, 1), &as_of))
        .filter(|t| t.note.is_some() || !t.added.is_empty() || !t.removed.is_empty())
        .collect())
}

fn tx_table_diff(c: &Connection, owner: &str, table: &str, as_of: &str) -> TxTableChanges {
    let mut out = TxTableChanges {
        schema: owner.to_string(),
        table: table.to_string(),
        key_columns: vec![],
        added: vec![],
        removed: vec![],
        note: None,
    };
    let target = format!("{}.{}", quote(owner), quote(table));
    let names = binds(&[("o", owner), ("t", table)]);
    let outcome = (|| -> Result<(), String> {
        let count = fetch(
            c,
            &format!(
                "SELECT COUNT(*) FROM {target} WHERE ROWNUM <= {}",
                TX_DIFF_MAX_TABLE_ROWS + 1
            ),
        )?;
        if count.first().map(|row| i(row, 0)).unwrap_or(0) as usize > TX_DIFF_MAX_TABLE_ROWS {
            out.note = Some(format!(
                "Mehr als {TX_DIFF_MAX_TABLE_ROWS} Zeilen; kein Zeilen-Diff."
            ));
            return Ok(());
        }
        let columns: Vec<String> = fetch_bound(
            c,
            "SELECT column_name FROM all_tab_columns WHERE owner = :o AND table_name = :t \
             AND data_type_owner IS NULL \
             AND data_type NOT IN ('CLOB', 'NCLOB', 'BLOB', 'BFILE', 'LONG', 'LONG RAW') \
             ORDER BY column_id",
            &names,
        )?
        .iter()
        .map(|row| s(row, 0))
        .collect();
        if columns.is_empty() {
            return Err("keine vergleichbaren Spalten".to_string());
        }
        out.key_columns = fetch_bound(
            c,
            "SELECT cc.column_name FROM all_constraints k JOIN all_cons_columns cc \
             ON cc.owner = k.owner AND cc.constraint_name = k.constraint_name \
             WHERE k.owner = :o AND k.table_name = :t AND k.constraint_type = 'P' \
             ORDER BY cc.position",
            &names,
        )?
        .iter()
        .map(|row| s(row, 0))
        .collect();
        let list = columns
            .iter()
            .map(|col| quote(col))
            .collect::<Vec<_>>()
            .join(", ");
        let diff = |from: &str, minus: &str| {
            run_query(
                c,
                &format!(
                    "SELECT * FROM (SELECT {list} FROM {target} {from} MINUS SELECT {list} FROM {target} {minus}) WHERE ROWNUM <= {}",
                    TX_DIFF_MAX_ROWS + 1
                ),
            )
        };
        let (cols, mut added) = diff("", as_of)?;
        let (_, mut removed) = diff(as_of, "")?;
        if added.len() > TX_DIFF_MAX_ROWS || removed.len() > TX_DIFF_MAX_ROWS {
            out.note = Some(format!(
                "Mehr als {TX_DIFF_MAX_ROWS} geänderte Zeilen; nur die ersten werden gezeigt."
            ));
            added.truncate(TX_DIFF_MAX_ROWS);
            removed.truncate(TX_DIFF_MAX_ROWS);
        }
        out.added = rows_to_objects(&cols, added);
        out.removed = rows_to_objects(&cols, removed);
        Ok(())
    })();
    if let Err(e) = outcome {
        out.note = Some(format!("Zeilen-Diff nicht möglich: {e}"));
    }
    out
}

pub fn tx_finish(c: &mut Connection, commit: bool) -> Result<(), String> {
    let result = if commit { c.commit() } else { c.rollback() };
    let _ = c.close();
    result.map_err(map_err)
}

pub fn tx_fetch_rows(
    c: &Connection,
    request: &super::transaction::TransactionTableRead,
) -> Result<TableData, String> {
    let BrowseMetadata { columns, keys, .. } = browse_metadata(
        c,
        &request.schema,
        &request.table,
        None,
        request.is_view,
        false,
    )?;
    let legacy = legacy_paging(c);
    let sort = request
        .order_by
        .as_ref()
        .filter(|col| columns.contains(col))
        .map_or_else(String::new, |col| {
            format!(
                " ORDER BY t.{} {}",
                quote(col),
                if request.order_desc { "DESC" } else { "ASC" }
            )
        });
    let sql = browse_page_sql(
        &format!("{}.{}", quote(&request.schema), quote(&request.table)),
        &where_clause(request.filter.as_deref(), request.allow_raw)?,
        &sort,
        !request.is_view,
        request.offset.max(0),
        request.limit.max(1),
        legacy,
    );
    let (mut cols, mut rows) = run_query(c, &sql)?;
    drop_page_column(legacy, &mut cols, &mut rows);
    seal_row_ids(&cols, &mut rows, &keys);
    Ok(TableData {
        columns: if columns.is_empty() {
            cols.clone()
        } else {
            columns
        },
        rows: rows_to_objects(&cols, rows),
    })
}

fn single_statement(sql: &str) -> String {
    match sql::split_statements(sql).as_slice() {
        [one] => prepare(one),
        _ => prepare(sql),
    }
}

fn bind_type(data_type: &str) -> Result<OracleType, String> {
    let upper = data_type.trim().to_ascii_uppercase();
    let (base, size) = match upper.split_once('(') {
        Some((base, rest)) => (
            base.trim().to_string(),
            rest.trim_end_matches(')')
                .split_whitespace()
                .next()
                .and_then(|n| n.parse::<u32>().ok()),
        ),
        None => (upper.clone(), None),
    };
    let size = size.unwrap_or(1).clamp(1, 32767);
    let size = if upper.contains(" CHAR") {
        size.saturating_mul(4).min(32767)
    } else {
        size
    };
    Ok(match base.as_str() {
        "NUMBER" => OracleType::Number(0, -127),
        "BINARY_FLOAT" => OracleType::BinaryFloat,
        "BINARY_DOUBLE" => OracleType::BinaryDouble,
        "CHAR" => OracleType::Char(size.min(2000)),
        "NCHAR" => OracleType::NChar(size.min(2000)),
        "VARCHAR2" => OracleType::Varchar2(size),
        "NVARCHAR2" => OracleType::NVarchar2(size),
        "CLOB" => OracleType::CLOB,
        "NCLOB" => OracleType::NCLOB,
        "REFCURSOR" => OracleType::RefCursor,
        "BOOLEAN" => OracleType::Boolean,
        _ => {
            return Err(format!(
                "SP2-0553: Nicht unterstützter VARIABLE-Typ: {data_type}"
            ))
        }
    })
}

pub fn execute_binds(
    c: &Connection,
    sql: &str,
    binds: &[super::BindVariable],
    limit: usize,
) -> Result<super::BoundResult, String> {
    let start = std::time::Instant::now();
    let statement = single_statement(sql);
    let mut stmt = c
        .statement(&statement)
        .fetch_array_size(limit.clamp(1, MAX_FETCH_ARRAY) as u32)
        .prefetch_rows(limit.clamp(1, MAX_FETCH_ARRAY) as u32 + 1)
        .build()
        .map_err(|e| map_sql_err(e, &statement))?;
    let mut used: Vec<(String, OracleType)> = Vec::new();
    for name in stmt.bind_names().iter().map(|n| n.to_ascii_uppercase()) {
        if used.iter().any(|(seen, _)| *seen == name) {
            continue;
        }
        let spec = binds
            .iter()
            .find(|b| b.name.eq_ignore_ascii_case(&name))
            .ok_or_else(|| format!("SP2-0552: Bindvariable \"{name}\" ist nicht deklariert."))?;
        used.push((name, bind_type(&spec.data_type)?));
    }
    for (name, kind) in &used {
        let value = binds
            .iter()
            .find(|b| b.name.eq_ignore_ascii_case(name))
            .and_then(|b| b.value.clone());
        let bound = match (kind, value) {
            (OracleType::RefCursor, _) | (_, None) => stmt.bind(name.as_str(), kind),
            (OracleType::Boolean, Some(v)) => {
                stmt.bind(name.as_str(), &(&v.eq_ignore_ascii_case("TRUE"), kind))
            }
            (_, Some(v)) => stmt.bind(name.as_str(), &(&v, kind)),
        };
        bound.map_err(|e| map_sql_err(e, &statement))?;
    }
    let mut result = QueryResult {
        columns: vec![],
        rows: vec![],
        rows_affected: None,
        execution_time_ms: 0,
        truncated: false,
    };
    if is_query(&statement) {
        let rows = super::sql_log::logged(
            "query",
            &statement,
            |_| None,
            || stmt.query(&[]).map_err(|e| map_sql_err(e, &statement)),
        )?;
        let (columns, rows) = read_grid(rows, limit)?;
        result.rows = rows_to_objects(&columns, rows);
        result.columns = columns;
    } else {
        super::sql_log::logged(
            "execute",
            &statement,
            |_| None,
            || stmt.execute(&[]).map_err(|e| map_sql_err(e, &statement)),
        )?;
        if !is_plsql(&statement) {
            result.rows_affected = Some(stmt.row_count().map_err(map_err)?);
        }
    }
    let mut values = Vec::new();
    for (name, kind) in &used {
        let mut value = super::BindValue {
            name: name.clone(),
            value: None,
            cursor: None,
        };
        match kind {
            OracleType::RefCursor => {
                let cursor: Option<oracle::sql_type::RefCursor> =
                    stmt.bind_value(name.as_str()).map_err(map_err)?;
                if let Some(mut cursor) = cursor {
                    let (columns, rows) = read_grid(cursor.query().map_err(map_err)?, limit)?;
                    value.cursor = Some(QueryResult {
                        rows: rows_to_objects(&columns, rows),
                        columns,
                        rows_affected: None,
                        execution_time_ms: 0,
                        truncated: false,
                    });
                }
            }
            OracleType::Boolean => {
                let flag: Option<bool> = stmt.bind_value(name.as_str()).map_err(map_err)?;
                value.value = flag.map(|b| if b { "TRUE" } else { "FALSE" }.to_string());
            }
            _ => value.value = stmt.bind_value(name.as_str()).map_err(map_err)?,
        }
        values.push(value);
    }
    result.execution_time_ms = start.elapsed().as_millis() as u64;
    Ok(super::BoundResult {
        result,
        binds: values,
    })
}

pub fn tx_execute(c: &Connection, sql: &str) -> Result<QueryResult, String> {
    let start = std::time::Instant::now();
    let statement = single_statement(sql);
    let statement = statement.as_str();
    if is_query(statement) {
        let (columns, rows) = run_query(c, statement)?;
        return Ok(QueryResult {
            rows: rows_to_objects(&columns, rows),
            columns,
            rows_affected: None,
            execution_time_ms: start.elapsed().as_millis() as u64,
            truncated: false,
        });
    }
    let affected = super::sql_log::logged(
        "execute",
        statement,
        |n: &u64| Some(*n),
        || {
            c.execute(statement, &[])
                .map_err(|e| explain_invalid(c, map_sql_err(e, statement)))
                .and_then(|st| st.row_count().map_err(map_err))
        },
    )?;
    check_compile(c, statement, false)?;
    Ok(QueryResult {
        columns: vec![],
        rows: vec![],
        rows_affected: (!is_plsql(statement)).then_some(affected),
        execution_time_ms: start.elapsed().as_millis() as u64,
        truncated: false,
    })
}

fn sorted_values(
    values: &std::collections::HashMap<String, Option<String>>,
) -> Vec<(&String, &Option<String>)> {
    let mut entries: Vec<_> = values.iter().collect();
    entries.sort_by(|a, b| a.0.cmp(b.0));
    entries
}

fn tx_update_sql(
    c: &Connection,
    schema: &str,
    table: &str,
    rowid: &str,
    updates: &std::collections::HashMap<String, Option<String>>,
) -> Result<Option<(String, Vec<LongValue>)>, String> {
    let valid = existing_columns(c, schema, table)?;
    let binary = binary_columns(c, schema, table, updates)?;
    let mut set_parts = Vec::new();
    let mut long = Vec::new();
    for (col, val) in sorted_values(updates) {
        if !valid.contains(col) {
            return Err(format!("Unbekannte Spalte: {col}"));
        }
        set_parts.push(format!(
            "{} = {}",
            quote(col),
            column_value(&binary, col, val, &mut long)
        ));
    }
    if set_parts.is_empty() {
        return Ok(None);
    }
    Ok(Some((
        format!(
            "UPDATE {}.{} SET {} WHERE ROWID = CHARTOROWID({}) RETURNING ROWIDTOCHAR(ROWID) INTO :l8db_rid",
            quote(schema),
            quote(table),
            set_parts.join(", "),
            lit(rowid)
        ),
        long,
    )))
}

fn tx_insert_sql(
    c: &Connection,
    schema: &str,
    table: &str,
    values: &std::collections::HashMap<String, Option<String>>,
) -> Result<(String, Vec<LongValue>), String> {
    let valid = existing_columns(c, schema, table)?;
    let binary = binary_columns(c, schema, table, values)?;
    let mut long = Vec::new();
    let (cols, vals): (Vec<String>, Vec<String>) = if values.is_empty() {
        let first = valid.first().ok_or("Tabelle hat keine Spalten")?;
        (vec![quote(first)], vec!["DEFAULT".to_string()])
    } else {
        let mut cols = Vec::new();
        let mut vals = Vec::new();
        for (col, val) in sorted_values(values) {
            if !valid.contains(col) {
                return Err(format!("Unbekannte Spalte: {col}"));
            }
            cols.push(quote(col));
            vals.push(column_value(&binary, col, val, &mut long));
        }
        (cols, vals)
    };
    Ok((
        format!(
            "INSERT INTO {}.{} ({}) VALUES ({}) RETURNING ROWIDTOCHAR(ROWID) INTO :rid",
            quote(schema),
            quote(table),
            cols.join(", "),
            vals.join(", ")
        ),
        long,
    ))
}

fn tx_delete_sql(schema: &str, table: &str, rowid: &str) -> String {
    format!(
        "DELETE FROM {}.{} WHERE ROWID = CHARTOROWID({})",
        quote(schema),
        quote(table),
        lit(rowid)
    )
}

fn describe_long(long: &[LongValue]) -> Vec<String> {
    long_names(long)
        .into_iter()
        .zip(long)
        .map(|(name, value)| match value {
            LongValue::Text(text) => format!(":{name} = CLOB, {} Zeichen", text.chars().count()),
            LongValue::Bytes(bytes) => format!(":{name} = BLOB, {} Bytes", bytes.len()),
        })
        .collect()
}

pub fn tx_change_sql(
    c: &Connection,
    schema: &str,
    table: &str,
    change: &super::transaction::RowChange,
) -> Result<Option<(String, Vec<String>)>, String> {
    use super::transaction::RowChange;
    Ok(match change {
        RowChange::Update { ctid, updates } => {
            tx_update_sql(c, schema, table, split_row_id(ctid)?.0, updates)?
                .map(|(sql, long)| (sql, describe_long(&long)))
        }
        RowChange::Insert { values } => {
            let (sql, long) = tx_insert_sql(c, schema, table, values)?;
            Some((sql, describe_long(&long)))
        }
        RowChange::Delete { ctid } => Some((
            tx_delete_sql(schema, table, split_row_id(ctid)?.0),
            Vec::new(),
        )),
    })
}

pub fn tx_update_row(
    c: &Connection,
    schema: &str,
    table: &str,
    rowid: &str,
    updates: &std::collections::HashMap<String, Option<String>>,
) -> Result<String, String> {
    let loaded = rowid;
    let (rowid, key) = split_row_id(rowid)?;
    let Some((sql, long)) = tx_update_sql(c, schema, table, rowid, updates)? else {
        return Ok(loaded.to_string());
    };
    check_loaded_row(c, schema, table, rowid, key.as_ref(), true)?;
    let names = long_names(&long);
    let boxed = long_params(&names, &long);
    let out = OracleType::Varchar2(4000);
    let mut params: Vec<(&str, &dyn oracle::sql_type::ToSql)> =
        boxed.iter().map(|(n, v)| (*n, v.as_ref())).collect();
    params.push(("l8db_rid", &out));
    let mut stmt = c.statement(&sql).build().map_err(map_err)?;
    stmt.execute_named(&params).map_err(map_err)?;
    if stmt.row_count().map_err(map_err)? == 0 {
        return Err("Zeile nicht gefunden".to_string());
    }
    let moved: Vec<String> = stmt.returned_values("l8db_rid").map_err(map_err)?;
    let mut moved = moved
        .into_iter()
        .next()
        .unwrap_or_else(|| rowid.to_string());
    let key = match key {
        Some(key) if key.keys().any(|col| updates.contains_key(col)) => {
            read_row_key(c, schema, table, &moved, &key, false)?
        }
        key => key,
    };
    if let Some(key) = key {
        moved.push_str(&serde_json::Value::Object(key).to_string());
    }
    Ok(moved)
}

pub fn tx_insert_row(
    c: &Connection,
    schema: &str,
    table: &str,
    values: &std::collections::HashMap<String, Option<String>>,
) -> Result<serde_json::Value, String> {
    let (sql, long) = tx_insert_sql(c, schema, table, values)?;
    let names = long_names(&long);
    let boxed = long_params(&names, &long);
    let out = OracleType::Varchar2(4000);
    let mut params: Vec<(&str, &dyn oracle::sql_type::ToSql)> =
        boxed.iter().map(|(n, v)| (*n, v.as_ref())).collect();
    params.push(("rid", &out));
    let mut stmt = c.statement(&sql).build().map_err(map_err)?;
    stmt.execute_named(&params).map_err(map_err)?;
    let rowid: String = stmt
        .returned_values::<&str, String>("rid")
        .map_err(map_err)?
        .into_iter()
        .next()
        .ok_or_else(|| "Zeile konnte nicht eingefügt werden".to_string())?;
    row_by_rowid(c, schema, table, &rowid)
}

pub fn tx_duplicate_row(
    c: &Connection,
    schema: &str,
    table: &str,
    rowid: &str,
) -> Result<serde_json::Value, String> {
    let (rowid, key) = split_row_id(rowid)?;
    let insertable = table_columns(c, schema, table, true)?;
    check_loaded_row(c, schema, table, rowid, key.as_ref(), false)?;
    let source = row_by_rowid(c, schema, table, rowid)?;
    let values = source
        .as_object()
        .map(|obj| {
            obj.iter()
                .filter(|(k, _)| insertable.contains(k))
                .map(|(k, v)| {
                    let text = match v {
                        serde_json::Value::Null => None,
                        serde_json::Value::String(t) => Some(t.clone()),
                        other => Some(other.to_string()),
                    };
                    (k.clone(), text)
                })
                .collect()
        })
        .unwrap_or_default();
    tx_insert_row(c, schema, table, &values)
}

pub fn tx_delete_row(c: &Connection, schema: &str, table: &str, rowid: &str) -> Result<(), String> {
    let (rowid, key) = split_row_id(rowid)?;
    check_loaded_row(c, schema, table, rowid, key.as_ref(), true)?;
    let sql = tx_delete_sql(schema, table, rowid);
    let affected = c
        .execute(&sql, &[])
        .map_err(map_err)
        .and_then(|st| st.row_count().map_err(map_err))?;
    if affected == 0 {
        return Err("Zeile nicht gefunden".to_string());
    }
    Ok(())
}

#[derive(serde::Serialize)]
pub struct TnsNames {
    pub path: Option<String>,
    pub aliases: Vec<String>,
}

pub(super) fn tnsnames_candidates() -> Vec<PathBuf> {
    let mut dirs = Vec::new();
    if let Some(admin) = std::env::var_os("TNS_ADMIN") {
        dirs.push(PathBuf::from(admin));
    }
    if let Some(home) = std::env::var_os("ORACLE_HOME") {
        dirs.push(PathBuf::from(home).join("network").join("admin"));
    }
    if let Some(dir) = find_client_lib_dir() {
        dirs.extend(super::oracle_tns::network_dirs(&dir));
    }
    if let Some(home) = std::env::var_os("HOME")
        .or_else(|| std::env::var_os("USERPROFILE"))
        .map(PathBuf::from)
    {
        dirs.push(home.join(".oracle"));
        dirs.push(home);
    }
    dirs.extend(super::oracle_tns::other_tools_dirs());
    dirs.into_iter().map(|d| d.join("tnsnames.ora")).collect()
}

pub fn parse_tns_aliases(text: &str) -> Vec<String> {
    let mut aliases = Vec::new();
    let mut depth = 0i32;
    for line in text.lines() {
        let line = line.split('#').next().unwrap_or("").trim();
        if depth == 0 {
            if let Some((name, _)) = line.split_once('=') {
                let name = name.trim();
                if !name.is_empty()
                    && !name.contains(char::is_whitespace)
                    && !name.contains('(')
                    && !name.eq_ignore_ascii_case("ifile")
                {
                    aliases.push(name.to_string());
                }
            }
        }
        depth += line.matches('(').count() as i32 - line.matches(')').count() as i32;
        depth = depth.max(0);
    }
    aliases.sort_by_key(|a| a.to_lowercase());
    aliases.dedup();
    aliases
}

pub fn tns_names() -> TnsNames {
    let Some(path) = tnsnames_candidates().into_iter().find(|p| p.is_file()) else {
        return TnsNames {
            path: None,
            aliases: Vec::new(),
        };
    };
    if std::env::var_os("TNS_ADMIN").is_none() {
        if let Some(dir) = path.parent() {
            std::env::set_var("TNS_ADMIN", dir);
        }
    }
    let aliases = std::fs::read_to_string(&path)
        .map(|t| parse_tns_aliases(&t))
        .unwrap_or_default();
    TnsNames {
        path: Some(path.to_string_lossy().into_owned()),
        aliases,
    }
}

#[cfg(test)]
mod batch_tests {
    use super::*;

    #[test]
    fn hints_explain_common_connection_errors_once() {
        let message =
            with_hint("Oracle: ORA-12514: TNS:listener does not currently know of service".into());
        assert!(message.ends_with("(z. B. FREEPDB1 statt FREE)."));
        assert_eq!(message.matches("Hinweis:").count(), 1);
        assert_eq!(
            with_hint("Oracle: ORA-12899: value too large for column".into()),
            "Oracle: ORA-12899: value too large for column"
        );
        let missing = with_hint("Oracle: ORA-00942: table or view does not exist".into());
        assert!(missing.starts_with("Tabelle oder View fehlt: ORA-00942: table or view"));
        assert!(missing.contains("Hinweis: Tabelle oder View fehlt"));
        assert!(
            with_hint("Oracle-Verbindung fehlgeschlagen: ORA-12514: x".into())
                .starts_with("Oracle-Verbindung fehlgeschlagen: ORA-12514")
        );
    }

    #[test]
    fn json_columns_are_read_as_text() {
        let described = parse_described("2\u{1f}ID\u{1e}119\u{1f}JS\u{1e}");
        assert_eq!(
            described,
            vec![(2, "ID".to_string()), (119, "JS".to_string())]
        );
        assert_eq!(
            text_columns_sql("SELECT * FROM t", &described).unwrap(),
            "SELECT l8db_j.\"ID\", JSON_SERIALIZE(l8db_j.\"JS\" RETURNING CLOB) AS \"JS\" FROM (SELECT * FROM t) l8db_j"
        );
        assert!(text_columns_sql("SELECT 1", &[(2, "ID".into())]).is_none());
        assert!(text_columns_sql("SELECT 1", &[(119, "A".into()), (2, "A".into())]).is_none());
    }

    #[test]
    fn dates_and_binary_numbers_use_oracle_spelling() {
        assert_eq!(pad_year("1-01-01 00:00:00".into()), "0001-01-01 00:00:00");
        assert_eq!(
            pad_year("-44-03-15 00:00:00".into()),
            "-0044-03-15 00:00:00"
        );
        assert_eq!(
            pad_year("2024-06-01 10:00:00".into()),
            "2024-06-01 10:00:00"
        );
        assert_eq!(binary_number("inf".into()), serde_json::json!("Inf"));
        assert_eq!(binary_number("-inf".into()), serde_json::json!("-Inf"));
        assert_eq!(binary_number("NaN".into()), serde_json::json!("Nan"));
        assert_eq!(binary_number("1.5".into()), serde_json::json!(1.5));
    }

    #[test]
    fn error_positions_name_line_and_column() {
        assert_eq!(sql_position("select nope"), "12");
        assert_eq!(
            sql_position("select 1\nfrom dual\nwhere "),
            "26 (Zeile 3, Spalte 7)"
        );
        assert_eq!(
            invalid_object("ORA-04063: package body \"L8DB.P\" has errors\nORA-06508"),
            Some(("L8DB".into(), "P".into(), "PACKAGE BODY".into()))
        );
    }

    #[test]
    fn order_column_follows_oracle_case_rules() {
        let columns = vec![
            "ID".to_string(),
            "Mixed".to_string(),
            "x".to_string(),
            "X".to_string(),
        ];
        assert_eq!(order_column(&columns, "id"), Some("ID"));
        assert_eq!(order_column(&columns, "mixed"), Some("Mixed"));
        assert_eq!(order_column(&columns, "x"), Some("x"));
        assert_eq!(order_column(&columns, "nope"), None);
        let twins = vec!["x".to_string(), "X".to_string()];
        assert_eq!(order_column(&twins, "X"), Some("X"));
        let quoted = vec!["Ab".to_string(), "AB".to_string()];
        assert_eq!(order_column(&quoted, "ab"), Some("AB"));
    }

    #[test]
    fn output_limit_note_is_a_warning() {
        let messages = output_messages(vec!["L1".into(), output_limit_note()]);
        assert_eq!(messages[0].level, "OUTPUT");
        assert_eq!(messages[1].level, "WARNING");
    }

    #[test]
    fn login_roles_sid_and_tcps_build_the_connect_descriptor() {
        assert_eq!(split_privilege("sys AS SYSDBA").0, "sys");
        assert!(matches!(
            split_privilege("Backup as sysbackup").1,
            Some(oracle::Privilege::Sysbackup)
        ));
        assert!(split_privilege("scott").1.is_none());
        let sid =
            parse_oracle_url("oracle://sys:pw@db.local:1522/?sid=ORCL&privilege=sysdba").unwrap();
        assert_eq!(sid.user, "sys AS SYSDBA");
        assert_eq!(sid.connect_string, "(DESCRIPTION=(ADDRESS=(PROTOCOL=TCP)(HOST=db.local)(PORT=1522))(CONNECT_DATA=(SID=ORCL)))");
        let tcps = parse_oracle_url(
            "oracle://app:pw@db.local:2484/SALES?protocol=tcps&wallet=/etc/wallet",
        )
        .unwrap();
        assert_eq!(tcps.connect_string, "(DESCRIPTION=(ADDRESS=(PROTOCOL=TCPS)(HOST=db.local)(PORT=2484))(CONNECT_DATA=(SERVICE_NAME=SALES))(SECURITY=(MY_WALLET_DIRECTORY=\"/etc/wallet\")))");
        assert_eq!(tcps.tcp, Some(("db.local".to_string(), 2484)));
        let windows = parse_oracle_url(
            "oracle://app:pw@db.local:2484/SALES?protocol=tcps&wallet=C%3A%5CProgram%20Files%20(x86)%5Cwallet",
        )
        .unwrap();
        assert!(windows
            .connect_string
            .ends_with(r#"(MY_WALLET_DIRECTORY="C:\Program Files (x86)\wallet")))"#));
        assert!(parse_oracle_url("oracle://a:b@h/S?protocol=tcps&wallet=a%22)(HOST=evil").is_err());
        assert!(parse_oracle_url("oracle://a:b@h/S?privilege=root").is_err());
        assert!(parse_oracle_url("oracle://a:b@h/S?sid=X)(HOST=evil").is_err());
        assert_eq!(
            parse_oracle_url("oracle://a:b@h:1521/S")
                .unwrap()
                .connect_string,
            "//h:1521/S"
        );
    }

    #[test]
    fn legacy_paging_wraps_rownum_and_drops_the_helper_column() {
        assert_eq!(
            page_sql("SELECT * FROM t", 20, 10, false),
            "SELECT * FROM t OFFSET 20 ROWS FETCH NEXT 10 ROWS ONLY"
        );
        assert_eq!(page_sql("SELECT * FROM t", 20, 10, true), "SELECT * FROM (SELECT l8db_q.*, ROWNUM l8db_rn FROM (SELECT * FROM t) l8db_q WHERE ROWNUM <= 30) WHERE l8db_rn > 20");
        let mut cols = vec!["A".to_string(), "L8DB_RN".to_string()];
        let mut rows = vec![vec![serde_json::json!(1), serde_json::json!(21)]];
        drop_page_column(true, &mut cols, &mut rows);
        assert_eq!((cols.len(), rows[0].len()), (1, 1));
    }
}

#[cfg(test)]
mod row_id_tests {
    use super::*;
    use serde_json::json;

    const ROWID: &str = "AAAR3sAAEAAAACXAAA";

    #[test]
    fn row_ids_carry_the_loaded_key_values() {
        let cols: Vec<String> = ["__ctid__", "ID", "NAME"].map(String::from).to_vec();
        let page = || vec![vec![json!(ROWID), json!("42"), json!("a{b")]];
        let mut rows = page();
        seal_row_ids(&cols, &mut rows, &["ID".to_string()]);
        let sealed = rows[0][0].as_str().unwrap().to_string();
        assert_eq!(sealed, format!(r#"{ROWID}{{"ID":"42"}}"#));
        let (rowid, key) = split_row_id(&sealed).unwrap();
        assert_eq!(rowid, ROWID);
        assert_eq!(json!(key), json!({ "ID": "42" }));
        assert_eq!(split_row_id(&format!(" {ROWID} ")).unwrap(), (ROWID, None));
        for keys in [vec![], vec!["HIDDEN".to_string()]] {
            let mut rows = page();
            seal_row_ids(&cols, &mut rows, &keys);
            assert_eq!(rows, page());
        }
        for broken in [
            format!("{ROWID}{{"),
            format!("{ROWID}{{}}"),
            format!(r#"{ROWID}{{"A\"B":1}}"#),
            r#"A'A{"ID":1}"#.to_string(),
        ] {
            assert!(split_row_id(&broken).is_err(), "{broken}");
        }
    }

    #[test]
    fn sealing_row_ids_stays_within_the_page_budget() {
        let cols: Vec<String> = ["__ctid__", "ID", "REGION", "NAME"]
            .map(String::from)
            .to_vec();
        let keys = ["ID".to_string(), "REGION".to_string()];
        let mut rows: Vec<Vec<serde_json::Value>> = (0..100_000)
            .map(|n| vec![json!(ROWID), json!(n.to_string()), json!("EU"), json!("x")])
            .collect();
        let started = Instant::now();
        seal_row_ids(&cols, &mut rows, &keys);
        let elapsed = started.elapsed();
        eprintln!("seal_row_ids: 100000 Zeilen in {elapsed:?}");
        assert!(rows[99_999][0]
            .as_str()
            .unwrap()
            .ends_with(r#""REGION":"EU"}"#));
        assert!(elapsed < Duration::from_millis(1500), "{elapsed:?}");
    }
}

#[cfg(test)]
mod tns_tests {
    #[test]
    fn parses_aliases_and_ignores_nested_keys() {
        let text = "# comment\nSMTEST =\n  (DESCRIPTION =\n    (ADDRESS = (PROTOCOL = TCP)(HOST = h)(PORT = 1521))\n    (CONNECT_DATA = (SERVICE_NAME = sl)))\nprod.example.com, PROD = (DESCRIPTION=(ADDRESS=(HOST=x)))\nIFILE=/x\nORCL=(DESCRIPTION=(SID=orcl))\n";
        let aliases = super::parse_tns_aliases(text);
        assert_eq!(aliases, vec!["ORCL", "SMTEST"]);
    }
}

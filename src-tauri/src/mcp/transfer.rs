use std::collections::{BTreeMap, HashMap};
use std::time::Instant;

use serde::Deserialize;
use serde_json::{json, Value};

use super::config::{McpConfig, McpConnection};
use super::redact::Redactor;
use super::server;
use crate::db::execution::{self, ExecutionOptions};
use crate::db::pool::PoolState;
use crate::db::transfer::{
    self, Content, Endpoint, PlanRequest, RunRequest, SchemaPair, Statement, TransferOutcome,
    TransferPlan,
};

const LISTED: usize = 30;

pub fn tool_definition() -> Value {
    json!({
        "name": "transfer",
        "description": "Copy schemas or tables to another connection: keys, indexes, triggers, views, materialized views, routines, rows. Returns the plan; confirm=true runs it. tables narrows a schema, objects adds views or routines. Other database family: tables and indexes are converted, code objects listed for translation.",
        "inputSchema": {"type": "object", "properties": {
            "source": {"type": "string"},
            "sourceDatabase": server::database_arg(),
            "target": {"type": "string"},
            "targetDatabase": server::database_arg(),
            "schemas": {"type": "array", "items": {"type": "object", "properties": {
                "source": {"type": "string"},
                "target": {"type": "string"},
                "tables": {"type": "array", "items": {"type": "string"}},
                "objects": {"type": "array", "items": {"type": "string"}}
            }}},
            "content": {"type": "string", "enum": ["all", "structure", "data"]},
            "replace": {"type": "boolean"},
            "confirm": {"type": "boolean"}
        }, "required": ["source", "target", "schemas"]}
    })
}

pub fn offered(config: &McpConfig) -> bool {
    server::exposed(config)
        .any(|connection| !connection.writes_blocked() && transfer::supported(connection.kind))
}

#[derive(Deserialize)]
struct Pair {
    source: String,
    #[serde(default)]
    target: Option<String>,
    #[serde(default)]
    tables: Option<Vec<String>>,
    #[serde(default)]
    objects: Option<Vec<String>>,
}

fn side(
    config: &McpConfig,
    args: &Value,
    key: &str,
    database: &str,
) -> Result<McpConnection, String> {
    let name = server::arg_str(args, key);
    if name.trim().is_empty() {
        return Err(format!("{key} fehlt (Verbindungsname aus connections)."));
    }
    let connection = server::find_connection(config, name)?;
    if !transfer::supported(connection.kind) {
        return Err(format!(
            "Verbindung '{}' unterstützt keinen Transfer.",
            connection.name
        ));
    }
    server::with_database(
        connection,
        &json!({"database": server::arg_str(args, database)}),
    )
}

pub fn sides(config: &McpConfig, args: &Value) -> Result<(McpConnection, McpConnection), String> {
    Ok((
        side(config, args, "source", "sourceDatabase")?,
        side(config, args, "target", "targetDatabase")?,
    ))
}

fn schema_allowed(connection: &McpConnection, schema: &str) -> Result<(), String> {
    let allowed = connection.allowed_schemas();
    if allowed.is_empty() || allowed.iter().any(|name| name.eq_ignore_ascii_case(schema)) {
        Ok(())
    } else {
        Err(format!(
            "Schema '{schema}' ist für '{}' nicht freigegeben.",
            connection.name
        ))
    }
}

async fn endpoint(connection: &McpConnection) -> Result<Endpoint, String> {
    Ok(Endpoint {
        kind: connection.kind,
        connection_string: server::resolve_url(connection).await?,
        database: connection.database.clone(),
    })
}

fn options() -> Option<ExecutionOptions> {
    Some(ExecutionOptions {
        connection_timeout: Some(10),
        no_time_limit: true,
        ..Default::default()
    })
}

fn listed(items: &[String]) -> String {
    let mut text = items
        .iter()
        .take(LISTED)
        .map(String::as_str)
        .collect::<Vec<_>>()
        .join(", ");
    if items.len() > LISTED {
        text.push_str(&format!(" … (+{})", items.len() - LISTED));
    }
    text
}

fn statement_kind(statement: &Statement) -> &str {
    if let Some(kind) = &statement.object_type {
        return kind;
    }
    let head: String = statement
        .sql
        .trim_start()
        .chars()
        .take(200)
        .collect::<String>()
        .to_ascii_uppercase();
    let words: Vec<&str> = head.split_whitespace().take(5).collect();
    match words.first().copied() {
        Some("CREATE") if words.contains(&"INDEX") => "index",
        Some("CREATE") if words.contains(&"TRIGGER") => "trigger",
        Some("ALTER")
            if [
                "CONSTRAINT",
                "FOREIGN KEY",
                "PRIMARY KEY",
                "ADD CHECK",
                "ADD UNIQUE",
            ]
            .iter()
            .any(|part| head.contains(part)) =>
        {
            "constraint"
        }
        Some("COMMENT") => "comment",
        Some("GRANT") => "grant",
        _ => "other",
    }
}

fn structure(plan: &TransferPlan) -> String {
    let mut counts: BTreeMap<&str, usize> = BTreeMap::new();
    for statement in plan.pre_data.iter().chain(&plan.post_data) {
        *counts.entry(statement_kind(statement)).or_default() += 1;
    }
    counts
        .iter()
        .map(|(kind, count)| format!("{count} {kind}"))
        .collect::<Vec<_>>()
        .join(", ")
}

fn sensitive(
    config: &McpConfig,
    source: &McpConnection,
    target: &McpConnection,
    plan: &TransferPlan,
) -> Result<(), String> {
    if plan.content == Content::Structure {
        return Ok(());
    }
    let hidden = Redactor::new(&config.redaction, &source.sensitive_columns());
    hidden.check_valid()?;
    let kept = Redactor::new(&config.redaction, &target.sensitive_columns());
    let columns: Vec<String> = plan
        .tables
        .iter()
        .flat_map(|table| {
            let (hidden, kept) = (&hidden, &kept);
            table
                .columns
                .iter()
                .filter(move |column| {
                    hidden.column_is_sensitive(&column.source)
                        && !kept.column_is_sensitive(&column.target)
                })
                .map(move |column| {
                    format!(
                        "{}.{}.{}",
                        table.source_schema, table.source_name, column.source
                    )
                })
        })
        .collect();
    if columns.is_empty() {
        Ok(())
    } else {
        Err(format!(
            "Transfer abgelehnt: Diese Spalten sind in '{}' geschwärzt, in '{}' aber nicht ({}). Dieselbe Schwärzung am Ziel einrichten, die Tabellen über tables ausnehmen oder content=structure wählen.",
            source.name,
            target.name,
            listed(&columns)
        ))
    }
}

fn preview(source: &McpConnection, target: &McpConnection, plan: &TransferPlan) -> String {
    let content = match plan.content {
        Content::All => "Struktur und Daten",
        Content::Structure => "nur Struktur",
        Content::Data => "nur Daten",
    };
    let mut lines = vec![format!(
        "Plan {} → {}: {content}, {}{}",
        source.name,
        target.name,
        if plan.native {
            "gleiche Familie"
        } else {
            "familienübergreifend"
        },
        if plan.atomic {
            ", eine Transaktion"
        } else {
            ", nicht atomar"
        }
    )];
    let tables: Vec<String> = plan
        .tables
        .iter()
        .map(|table| format!("{}.{}", table.target_schema, table.target_name))
        .collect();
    lines.push(format!("Tabellen ({}): {}", tables.len(), listed(&tables)));
    let structure = structure(plan);
    if !structure.is_empty() {
        lines.push(format!("Struktur: {structure}"));
    }
    if !plan.conflicts.is_empty() {
        lines.push(format!(
            "Existiert im Ziel bereits ({}): {}. replace=true ersetzt diese Objekte.",
            plan.conflicts.len(),
            listed(&plan.conflicts)
        ));
    }
    if !plan.replaced.is_empty() {
        lines.push(format!(
            "Wird ersetzt ({}): {}",
            plan.replaced.len(),
            listed(&plan.replaced)
        ));
    }
    lines.extend(notes(plan));
    if plan.conflicts.is_empty() {
        lines.push("Ausführen: denselben Aufruf mit confirm=true.".into());
    }
    lines.join("\n")
}

fn notes(plan: &TransferPlan) -> Vec<String> {
    let mut lines = Vec::new();
    if !plan.manual.is_empty() {
        let manual: Vec<String> = plan
            .manual
            .iter()
            .map(|object| format!("{} {}.{}", object.object_type, object.schema, object.name))
            .collect();
        lines.push(format!(
            "Nicht übertragen, Dialekt-SQL ({}): {}. Quelltext per describe lesen, übersetzen und mit execute anlegen.",
            manual.len(),
            listed(&manual)
        ));
    }
    lines.extend(
        plan.warnings
            .iter()
            .take(LISTED)
            .map(|warning| format!("Warnung: {warning}")),
    );
    lines
}

fn report(outcome: &TransferOutcome, notes: Vec<String>) -> String {
    let mut lines = vec![format!(
        "ok, {} Tabellen, {} Zeilen",
        outcome.tables.len(),
        outcome.rows
    )];
    lines.extend(
        outcome
            .tables
            .iter()
            .take(LISTED)
            .map(|table| format!("{}.{}\t{}", table.schema, table.name, table.rows)),
    );
    if outcome.tables.len() > LISTED {
        lines.push(format!("… (+{})", outcome.tables.len() - LISTED));
    }
    lines.extend(
        outcome
            .warnings
            .iter()
            .take(LISTED)
            .map(|warning| format!("Warnung: {warning}")),
    );
    lines.extend(notes);
    lines.join("\n")
}

fn failure(outcome: &TransferOutcome, error: &str) -> String {
    let mut text = error.to_string();
    if outcome.rolled_back {
        text.push_str("\nDas Ziel ist unverändert (zurückgerollt).");
    }
    if !outcome.leftovers.is_empty() {
        text.push_str(&format!(
            "\nIm Ziel verblieben: {}",
            listed(&outcome.leftovers)
        ));
    }
    text
}

async fn planned(
    config: &McpConfig,
    source: &McpConnection,
    target: &McpConnection,
    pool: &PoolState,
    args: &Value,
) -> Result<(Endpoint, Endpoint, TransferPlan), String> {
    if target.read_only {
        return Err(format!("Verbindung '{}' ist read-only.", target.name));
    }
    if target.writes_blocked() {
        return Err(format!(
            "Verbindung '{}' ist als Produktion markiert; Schreibzugriffe sind über den MCP gesperrt. In l8db unter MCP explizit freigeben.",
            target.name
        ));
    }
    let content = match args.get("content") {
        None | Some(Value::Null) => Content::All,
        Some(value) => serde_json::from_value(value.clone())
            .map_err(|_| "content: all, structure oder data.".to_string())?,
    };
    if !target.allow_ddl && content != Content::Data {
        return Err(format!(
            "DDL ist für '{}' nicht freigegeben. content=data kopiert nur Zeilen in bestehende Tabellen.",
            target.name
        ));
    }
    let pairs: Vec<Pair> = serde_json::from_value(args["schemas"].clone()).map_err(|_| {
        "schemas: [{\"source\", \"target\"?, \"tables\"?, \"objects\"?}]".to_string()
    })?;
    let native = transfer::native_family(source.kind, target.kind);
    let same = (source.id == target.id || source.connection_string == target.connection_string)
        && source.database == target.database;
    let mut picked: HashMap<String, Vec<String>> = HashMap::new();
    let mut schemas = Vec::with_capacity(pairs.len());
    for pair in pairs {
        let target_schema = pair.target.unwrap_or_else(|| pair.source.clone());
        schema_allowed(source, &pair.source)?;
        schema_allowed(target, &target_schema)?;
        if same && pair.source.eq_ignore_ascii_case(&target_schema) {
            return Err(format!(
                "Quelle und Ziel sind dasselbe Schema ({}). Ein anderes Zielschema oder eine andere Verbindung wählen.",
                pair.source
            ));
        }
        if let Some(objects) = pair.objects.filter(|objects| !objects.is_empty()) {
            if !native || pair.tables.is_none() {
                return Err(
                    "objects ergänzt eine tables-Auswahl innerhalb derselben Datenbankfamilie; ohne tables wird das ganze Schema kopiert."
                        .into(),
                );
            }
            picked.insert(pair.source.clone(), objects);
        }
        schemas.push(SchemaPair {
            source: pair.source,
            target: target_schema,
            tables: pair.tables,
        });
    }
    let target_endpoint = endpoint(target).await?;
    let request = PlanRequest {
        source: endpoint(source).await?,
        schemas,
        fold_names: true,
        replace: args["replace"] == true,
        mirror: false,
        content,
    };
    let plan = execution::run(
        options(),
        true,
        transfer::plan_complete(&target_endpoint, &request, &picked, pool.clone()),
    )
    .await?;
    let ddl = [
        &plan.pre_data,
        &plan.before_load,
        &plan.post_data,
        &plan.finalize,
    ]
    .iter()
    .any(|statements| !statements.is_empty());
    if !target.allow_ddl && ddl {
        return Err(format!(
            "DDL ist für '{}' nicht freigegeben; dieser Transfer müsste am Ziel Trigger, Fremdschlüssel oder Identity-Spalten umschalten.",
            target.name
        ));
    }
    sensitive(config, source, target, &plan)?;
    Ok((target_endpoint, request.source, plan))
}

async fn execute(
    target: Endpoint,
    source: Endpoint,
    plan: TransferPlan,
    pool: PoolState,
) -> Result<String, String> {
    if !plan.conflicts.is_empty() {
        return Err(format!(
            "Im Ziel existieren bereits: {}. Es wurde nichts geschrieben; replace=true ersetzt diese Objekte.",
            listed(&plan.conflicts)
        ));
    }
    let notes = notes(&plan);
    let outcome = execution::run(
        options(),
        true,
        transfer::run(&target, &RunRequest { source, plan }, pool, &|_| {}),
    )
    .await?;
    match &outcome.error {
        Some(error) => Err(failure(&outcome, error)),
        None => Ok(report(&outcome, notes)),
    }
}

pub async fn call(
    config: &McpConfig,
    source: &McpConnection,
    target: &McpConnection,
    pool: &PoolState,
    args: &Value,
) -> Result<String, String> {
    let started = Instant::now();
    let confirm = args["confirm"] == true;
    let summary = format!("{} -> {}: {}", source.name, target.name, args["schemas"]);
    let (target_endpoint, source_endpoint, plan) =
        match planned(config, source, target, pool, args).await {
            Ok(planned) if confirm => planned,
            Ok((_, _, plan)) => return Ok(preview(source, target, &plan)),
            Err(error) => {
                let result = Err(error);
                if confirm {
                    server::audit(target, "transfer", &summary, &result, started);
                }
                return result;
            }
        };
    let (target, pool) = (target.clone(), pool.clone());
    tokio::spawn(async move {
        let result = execute(target_endpoint, source_endpoint, plan, pool).await;
        server::audit(&target, "transfer", &summary, &result, started);
        result
    })
    .await
    .map_err(|error| error.to_string())?
}

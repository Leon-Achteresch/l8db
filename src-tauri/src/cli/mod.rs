mod connect;
mod doctor;
pub mod install;
mod output;
mod run;
pub mod store;
mod tui;

use clap::{ArgAction, Args, CommandFactory, Parser, Subcommand};
use output::Format;

const ROOT_HELP: &str = "\
l8db {version} – Datenbanken im Terminal steuern

Aufruf:
  l8db <befehl> [optionen]
  l8db                     ohne Befehl startet die App

Verbindungen
  conn list                Gespeicherte Verbindungen anzeigen
  conn use [name]          Standardverbindung festlegen
  conn test [name]         Verbindung prüfen
  conn show <name>         Details einer Verbindung
  open [name]              Verbindung in der App öffnen

Daten
  tui                      Interaktiver Modus: Tabellen blättern, SQL ausführen
  query [abfrage]          Abfrage ausführen (kurz: q)
  db list                  Datenbanken auflisten
  schema list              Schemas auflisten
  table list               Tabellen auflisten
  table describe <tabelle> Spalten einer Tabelle
  table rows <tabelle>     Zeilen anzeigen
  table count <tabelle>    Zeilen zählen

Automatisierung
  task list                Gespeicherte Aufgaben anzeigen
  task run <name>          Aufgabe ausführen
  check                    SQL-Prüfungen für CI ausführen
  mcp                      MCP-Server für KI-Clients starten
  doctor                   Arbeitsplatz und Team-Konfiguration prüfen
  policy templates <pfad>  Gruppenrichtlinienvorlagen für Windows schreiben

Shell
  completions <shell>      Tab-Vervollständigung (bash, zsh, fish, powershell)
  help [befehl]            Hilfe zu einem Befehl
  version                  Version anzeigen (auch: -V, -v)

Globale Optionen
{options}

Beispiele
  l8db conn list
  l8db doctor -o json
  l8db conn use prod
  l8db tui
  l8db --url \"bestand.sqlite?mode=ro\" table list
  l8db q \"select count(*) from users\"
  l8db table rows users --where \"active\" --limit 20
  l8db query -c staging -f bericht.sql -o csv > bericht.csv
  echo \"select 1\" | l8db query --url postgres://localhost/app

Mehr zu einem Befehl: l8db <befehl> --help
";

const SUB_HELP: &str = "\
{about-with-newline}
Aufruf:
  {usage}

{all-args}{after-help}
";

#[derive(Parser, Debug)]
#[command(
    name = "l8db",
    version = env!("CARGO_PKG_VERSION"),
    help_template = ROOT_HELP,
    override_usage = "l8db <befehl> [optionen]",
    disable_help_flag = true,
    disable_version_flag = true,
    disable_help_subcommand = true,
    subcommand_required = true,
    arg_required_else_help = true,
    subcommand_help_heading = "Befehle",
)]
pub struct Cli {
    #[command(flatten)]
    global: Global,
    #[arg(short = 'V', short_alias = 'v', long, action = ArgAction::Version, help = "Version anzeigen")]
    version: Option<bool>,
    #[command(subcommand)]
    command: Command,
}

#[derive(Args, Debug, Clone, Default)]
#[command(next_help_heading = "Globale Optionen")]
pub struct Global {
    #[arg(
        short = 'c',
        long,
        global = true,
        value_name = "NAME",
        help = "Verbindung (Name oder ID). Sonst $L8DB_CONNECTION oder der Standard aus „conn use“"
    )]
    connection: Option<String>,
    #[arg(
        long,
        global = true,
        value_name = "URL",
        conflicts_with = "connection",
        help = "Ohne gespeicherte Verbindung direkt verbinden (auch $L8DB_URL), z. B. postgres://user@host/db oder datei.sqlite"
    )]
    url: Option<String>,
    #[arg(
        short = 'd',
        long,
        global = true,
        value_name = "NAME",
        help = "Datenbank wechseln"
    )]
    database: Option<String>,
    #[arg(
        short = 'o',
        long,
        global = true,
        value_enum,
        value_name = "FORMAT",
        help = "Ausgabe: table, json, ndjson, csv, tsv, markdown (Standard: table im Terminal, sonst tsv)",
        hide_possible_values = true
    )]
    output: Option<Format>,
    #[arg(
        long,
        global = true,
        help = "Nur lesen: schreibende Befehle ablehnen (auch $L8DB_READ_ONLY=1)"
    )]
    read_only: bool,
    #[arg(short = 'h', long, global = true, action = ArgAction::Help, help = "Hilfe anzeigen")]
    help: Option<bool>,
}

#[derive(Subcommand, Debug)]
enum Command {
    #[command(about = "Arbeitsplatz, IT-Richtlinie, Team-Datei und Treiber prüfen", help_template = SUB_HELP,
        after_help = "Es werden keine Verbindungsadressen oder Passwörter ausgegeben.\nBeispiele:\n  l8db doctor -o json\n  l8db doctor --test-keychain --strict")]
    Doctor {
        #[arg(
            long,
            help = "Schlüsselbund mit einem kurzlebigen Testeintrag prüfen und aufräumen"
        )]
        test_keychain: bool,
        #[arg(long, help = "Auch bei ungeprüften Schritten mit Fehlercode beenden")]
        strict: bool,
    },
    #[command(
        about = "IT-Richtlinie als Windows-Gruppenrichtlinie verteilen",
        help_template = SUB_HELP,
        override_usage = "l8db policy <befehl>",
        after_help = "Beispiele:\n  l8db policy templates gpo\n\nDen Inhalt des Ordners nach C:\\Windows\\PolicyDefinitions oder in den zentralen Speicher kopieren."
    )]
    Policy {
        #[command(subcommand)]
        command: PolicyCommand,
    },
    #[command(
        about = "Gespeicherte Verbindungen anzeigen, prüfen und als Standard festlegen",
        alias = "connection",
        help_template = SUB_HELP,
        override_usage = "l8db conn <befehl>",
        after_help = "Beispiele:\n  l8db conn list\n  l8db conn use prod\n  l8db conn use\n  l8db conn test\n\n„conn use“ ohne Namen öffnet im Terminal eine Auswahl.\nVerbindungen legst du in der App an; die CLI übernimmt sie automatisch."
    )]
    Conn {
        #[command(subcommand)]
        command: Option<ConnCommand>,
    },
    #[command(
        about = "Interaktiver Modus im Terminal: Verbindung wählen, Tabellen blättern, SQL ausführen",
        help_template = SUB_HELP,
        override_usage = "l8db tui [-c NAME] [-d DATENBANK]",
        after_help = "Braucht ein Terminal; in Pipes und Skripten die anderen Befehle nutzen.\nSchreibschutz, Produktionsbestätigung, Zeilenlimit und Timeout gelten wie bei „query“.\n\nBeispiele:\n  l8db tui\n  l8db tui -c staging\n  l8db tui --url postgres://localhost/app"
    )]
    Tui,
    #[command(
        about = "Abfrage ausführen: SQL, MongoDB-Shell oder Redis-Befehl (kurz: q)",
        alias = "q",
        help_template = SUB_HELP,
        override_usage = "l8db query [ABFRAGE] [-f DATEI] [-c NAME] [-o FORMAT]",
        after_help = "Die Abfrage kommt als Argument, mit -f aus einer Datei oder über die Standardeingabe.\nMehrere Anweisungen werden nacheinander ausgeführt; beim ersten Fehler stoppt l8db.\nBindvariablen (:name) setzt die CLI nicht: Werte direkt ins SQL schreiben.\n\nBeispiele:\n  l8db q \"select * from users limit 5\"\n  l8db query -f migration.sql --yes\n  cat bericht.sql | l8db query -o csv > bericht.csv\n  l8db q -o markdown -f bericht.sql > bericht.md\n  l8db query --all -o ndjson \"select * from events\" | jq .id\n  l8db q \"HGETALL user:1\"  (Redis)"
    )]
    Query(QueryArgs),
    #[command(
        about = "Datenbanken auflisten",
        help_template = SUB_HELP,
        override_usage = "l8db db [list]"
    )]
    Db {
        #[command(subcommand)]
        command: Option<ListOnly>,
    },
    #[command(
        about = "Schemas auflisten",
        help_template = SUB_HELP,
        override_usage = "l8db schema [list]"
    )]
    Schema {
        #[command(subcommand)]
        command: Option<ListOnly>,
    },
    #[command(
        about = "Tabellen auflisten, beschreiben, anzeigen und zählen",
        alias = "tables",
        help_template = SUB_HELP,
        override_usage = "l8db table <befehl>",
        after_help = "Tabellen (MongoDB: Collections) gibst du als name oder schema.name an.\n\nBeispiele:\n  l8db table list -s public\n  l8db table describe public.users\n  l8db table rows users --where \"created_at > now() - interval '1 day'\" --order-by id --desc\n  l8db table count orders --where \"status = 'open'\"\n  l8db table rows orders --where '{\"status\":\"open\"}'  (MongoDB)\n  l8db table rows keys --where 'user:*'  (Redis)"
    )]
    Table {
        #[command(subcommand)]
        command: Option<TableCommand>,
    },
    #[command(
        about = "Verbindung in der App öffnen",
        help_template = SUB_HELP,
        override_usage = "l8db open [NAME]"
    )]
    Open {
        #[arg(value_name = "NAME", help = "Verbindung (Standard: wie bei -c)")]
        name: Option<String>,
    },
    #[command(
        about = "Gespeicherte Aufgaben anzeigen und ausführen",
        help_template = SUB_HELP,
        override_usage = "l8db task <befehl>"
    )]
    Task {
        #[command(subcommand)]
        command: TaskCommand,
    },
    #[command(
        about = "SQL-Prüfungen aus einer Prüfdatei ausführen (für CI)",
        help_template = SUB_HELP,
        override_usage = "l8db check --config <DATEI> --url-env <VARIABLE> [--report <DATEI>]"
    )]
    Check {
        #[arg(long, value_name = "DATEI", help = "Prüfdatei (checks.json)")]
        config: String,
        #[arg(
            long,
            value_name = "VARIABLE",
            help = "Umgebungsvariable mit der Datenbank-URL"
        )]
        url_env: String,
        #[arg(long, value_name = "DATEI", help = "Bericht als JSON schreiben")]
        report: Option<String>,
    },
    #[command(
        about = "MCP-Server über stdin/stdout starten (für KI-Clients)",
        help_template = SUB_HELP,
        override_usage = "l8db mcp"
    )]
    Mcp,
    #[command(
        about = "Tab-Vervollständigung für deine Shell ausgeben",
        help_template = SUB_HELP,
        override_usage = "l8db completions <SHELL>",
        after_help = "Einrichten:\n  zsh:        l8db completions zsh > ~/.zfunc/_l8db   (fpath+=~/.zfunc in ~/.zshrc)\n  bash:       l8db completions bash > ~/.local/share/bash-completion/completions/l8db\n  fish:       l8db completions fish > ~/.config/fish/completions/l8db.fish\n  PowerShell: l8db completions powershell >> $PROFILE"
    )]
    Completions {
        #[arg(value_enum, value_name = "SHELL")]
        shell: clap_complete::Shell,
    },
    #[command(
        about = "Hilfe zu einem Befehl anzeigen",
        help_template = SUB_HELP,
        override_usage = "l8db help [BEFEHL]..."
    )]
    Help {
        #[arg(value_name = "BEFEHL")]
        command: Vec<String>,
    },
    #[command(
        about = "Version anzeigen",
        help_template = SUB_HELP,
        override_usage = "l8db version"
    )]
    Version,
}

#[derive(Subcommand, Debug)]
enum PolicyCommand {
    #[command(
        about = "ADMX- und ADML-Vorlagen (de-DE, en-US) in einen Ordner schreiben",
        override_usage = "l8db policy templates <PFAD>"
    )]
    Templates {
        #[arg(value_name = "PFAD")]
        directory: std::path::PathBuf,
    },
}

#[derive(Subcommand, Debug)]
enum ConnCommand {
    #[command(
        about = "Alle gespeicherten Verbindungen anzeigen, * = Standard (kurz: ls)",
        alias = "ls",
        override_usage = "l8db conn list"
    )]
    List,
    #[command(
        about = "Standardverbindung festlegen",
        override_usage = "l8db conn use [NAME]\n  l8db conn use --clear"
    )]
    Use {
        #[arg(
            value_name = "NAME",
            help = "Verbindung; ohne Namen öffnet sich im Terminal eine Auswahl"
        )]
        name: Option<String>,
        #[arg(long, help = "Standard wieder entfernen")]
        clear: bool,
    },
    #[command(about = "Verbindung prüfen", override_usage = "l8db conn test [NAME]")]
    Test {
        #[arg(value_name = "NAME", help = "Verbindung (Standard: wie bei -c)")]
        name: Option<String>,
    },
    #[command(
        about = "Details einer Verbindung anzeigen (ohne Passwort)",
        override_usage = "l8db conn show [NAME]"
    )]
    Show {
        #[arg(value_name = "NAME")]
        name: Option<String>,
    },
}

#[derive(Subcommand, Debug)]
enum ListOnly {
    #[command(about = "Auflisten (kurz: ls)", alias = "ls")]
    List,
}

#[derive(Args, Debug)]
struct QueryArgs {
    #[arg(
        value_name = "ABFRAGE",
        help = "Abfragetext; „-“ liest von der Standardeingabe"
    )]
    sql: Option<String>,
    #[arg(
        short = 'f',
        long,
        value_name = "DATEI",
        conflicts_with = "sql",
        help = "Abfrage aus Datei lesen"
    )]
    file: Option<std::path::PathBuf>,
    #[arg(
        short = 'y',
        long,
        help = "Schreibende Anweisungen auf Produktion ohne Rückfrage ausführen"
    )]
    yes: bool,
    #[arg(
        long,
        help = "Mehrere Anweisungen nicht in einer gemeinsamen Transaktion ausführen"
    )]
    no_transaction: bool,
    #[command(flatten)]
    limit: Limit,
    #[arg(
        long,
        value_name = "SEKUNDEN",
        default_value_t = 300,
        value_parser = timeout_seconds,
        help = "Abbruch nach so vielen Sekunden (mindestens 5); 0 = ohne Grenze"
    )]
    timeout: u64,
}

#[derive(Args, Debug, Clone, Copy)]
struct Limit {
    #[arg(
        short = 'n',
        long,
        value_name = "ANZAHL",
        default_value_t = 1000,
        allow_negative_numbers = true,
        value_parser = clap::builder::RangedU64ValueParser::<usize>::new().range(1..),
        help = "Höchstens so viele Zeilen ausgeben"
    )]
    limit: usize,
    #[arg(long, conflicts_with = "limit", help = "Alle Zeilen ausgeben")]
    all: bool,
}

impl Limit {
    fn rows(self) -> Option<usize> {
        (!self.all).then_some(self.limit)
    }
}

#[derive(Subcommand, Debug)]
enum TableCommand {
    #[command(
        about = "Tabellen, Views und Collections auflisten (kurz: ls)",
        alias = "ls",
        override_usage = "l8db table list [-s SCHEMA]"
    )]
    List {
        #[arg(short = 's', long, value_name = "SCHEMA", help = "Nur dieses Schema")]
        schema: Option<String>,
    },
    #[command(
        about = "Spalten und Typen einer Tabelle anzeigen (kurz: desc)",
        alias = "desc",
        override_usage = "l8db table describe <TABELLE>"
    )]
    Describe {
        #[arg(
            value_name = "TABELLE",
            help = "Name oder schema.name (MongoDB: Collection, S3: Bucket)"
        )]
        table: String,
    },
    #[command(
        about = "Zeilen einer Tabelle oder Dokumente einer Collection anzeigen (auch: show; Abbruch: Tabellensuche nach 60 s, Zeilen nach 300 s)",
        alias = "show",
        override_usage = "l8db table rows <TABELLE> [--where AUSDRUCK] [--order-by SPALTE] [--desc] [-n ANZAHL]"
    )]
    Rows {
        #[arg(
            value_name = "TABELLE",
            help = "Name oder schema.name (MongoDB: Collection, S3: Bucket)"
        )]
        table: String,
        #[arg(
            short = 'w',
            long = "where",
            value_name = "AUSDRUCK",
            help = "Filter, SQL z. B. \"id > 10\"; MongoDB: JSON wie '{\"status\":\"open\"}', Redis: Key-Muster wie 'user:*', S3: Schlüssel-Präfix wie 'logs/2026/'"
        )]
        filter: Option<String>,
        #[arg(
            long,
            value_name = "SPALTE",
            help = "Sortieren nach Spalte (MongoDB: Feld, auch a.b)"
        )]
        order_by: Option<String>,
        #[arg(long, requires = "order_by", help = "Absteigend sortieren")]
        desc: bool,
        #[arg(
            short = 'n',
            long,
            value_name = "ANZAHL",
            default_value_t = 100,
            allow_negative_numbers = true,
            value_parser = clap::value_parser!(i64).range(1..),
            help = "Anzahl Zeilen"
        )]
        limit: i64,
        #[arg(
            long,
            value_name = "ANZAHL",
            default_value_t = 0,
            allow_negative_numbers = true,
            value_parser = clap::value_parser!(i64).range(0..),
            help = "Zeilen überspringen"
        )]
        offset: i64,
    },
    #[command(
        about = "Zeilen einer Tabelle zählen",
        override_usage = "l8db table count <TABELLE> [--where AUSDRUCK]"
    )]
    Count {
        #[arg(
            value_name = "TABELLE",
            help = "Name oder schema.name (MongoDB: Collection, S3: Bucket)"
        )]
        table: String,
        #[arg(
            short = 'w',
            long = "where",
            value_name = "AUSDRUCK",
            help = "Filter, SQL z. B. \"id > 10\"; MongoDB: JSON wie '{\"status\":\"open\"}', Redis: Key-Muster wie 'user:*', S3: Schlüssel-Präfix wie 'logs/2026/'"
        )]
        filter: Option<String>,
    },
}

#[derive(Subcommand, Debug)]
enum TaskCommand {
    #[command(about = "Gespeicherte Aufgaben anzeigen (kurz: ls)", alias = "ls")]
    List,
    #[command(
        about = "Aufgabe ausführen",
        override_usage = "l8db task run <NAME> [--var NAME=WERT]... [--env NAME] [--from-step SCHRITT]"
    )]
    Run {
        #[arg(value_name = "NAME", help = "Aufgabe (Name oder ID)")]
        task: String,
        #[arg(
            long = "var",
            value_name = "NAME=WERT",
            help = "Variable setzen (mehrfach möglich)"
        )]
        vars: Vec<String>,
        #[arg(long, value_name = "NAME", help = "Umgebung der Aufgabe")]
        env: Option<String>,
        #[arg(
            long,
            value_name = "SCHRITT",
            help = "Ab diesem Schritt (ID oder Nummer) starten"
        )]
        from_step: Option<String>,
        #[arg(short, long, help = "Nur Fehler ausgeben")]
        quiet: bool,
    },
    #[command(about = "Fällige geplante Aufgaben einmal ausführen", hide = true)]
    Tick,
}

const COMMANDS: &[&str] = &[
    "doctor",
    "policy",
    "conn",
    "connection",
    "tui",
    "query",
    "q",
    "db",
    "schema",
    "table",
    "tables",
    "open",
    "task",
    "check",
    "mcp",
    "completions",
    "help",
    "version",
    "-h",
    "--help",
    "-V",
    "-v",
    "--version",
    "-c",
    "-d",
    "-o",
];
const GLOBAL_FLAGS: &[&str] = &[
    "--connection",
    "--url",
    "--database",
    "--output",
    "--read-only",
];

fn timeout_seconds(value: &str) -> Result<u64, String> {
    match value.parse::<u64>() {
        Ok(seconds) if seconds == 0 || seconds >= 5 => Ok(seconds),
        Ok(_) => Err("mindestens 5 Sekunden (0 = ohne Grenze)".into()),
        Err(_) => Err("keine gültige Sekundenzahl".into()),
    }
}

pub fn wants(args: &[String]) -> bool {
    args.first().is_some_and(|first| {
        !crate::file_open::is_app_url(first)
            && (COMMANDS.contains(&first.as_str())
                || ["-c", "-d", "-o"]
                    .iter()
                    .any(|flag| first.starts_with(flag) && first.len() > 2)
                || GLOBAL_FLAGS
                    .iter()
                    .any(|flag| first == flag || first.starts_with(&format!("{flag}=")))
                || (!first.starts_with('-')
                    && !first.contains(['/', '\\', '.'])
                    && !std::path::Path::new(first).exists()))
    })
}

fn command() -> clap::Command {
    let root = Cli::command();
    let template = ROOT_HELP.replace("{version}", env!("CARGO_PKG_VERSION"));
    localize(
        root.help_template(template)
            .mut_subcommands(|sub| sub.mut_subcommands(|leaf| leaf.help_template(SUB_HELP))),
    )
}

fn localize(command: clap::Command) -> clap::Command {
    let ids: Vec<clap::Id> = command
        .get_arguments()
        .map(|arg| arg.get_id().clone())
        .collect();
    let mut command = ids.into_iter().fold(command, |command, id| {
        command.mut_arg(id, |arg| {
            let mut help = arg.get_help().map(ToString::to_string).unwrap_or_default();
            let defaults: Vec<String> = arg
                .get_default_values()
                .iter()
                .map(|value| value.to_string_lossy().into_owned())
                .collect();
            if !defaults.is_empty() && arg.get_action().takes_values() && !help.contains("Standard")
            {
                help.push_str(&format!(" (Standard: {})", defaults.join(", ")));
            }
            let heading = arg
                .get_help_heading()
                .is_none()
                .then_some(if arg.is_positional() {
                    "Argumente"
                } else {
                    "Optionen"
                });
            let takes_values = arg.get_action().takes_values();
            let arg = arg.help(help);
            let arg = if takes_values {
                arg.hide_default_value(true).hide_possible_values(true)
            } else {
                arg
            };
            match heading {
                Some(heading) => arg.help_heading(heading),
                None => arg,
            }
        })
    });
    command = command.subcommand_help_heading("Befehle");
    let names: Vec<String> = command
        .get_subcommands()
        .map(|sub| sub.get_name().to_string())
        .collect();
    for name in names {
        command = command.mut_subcommand(name, localize);
    }
    command
}

pub(crate) fn sql_comment_arg(arg: &str) -> String {
    match arg.strip_prefix("--") {
        Some(rest)
            if rest.starts_with(char::is_whitespace)
                || rest
                    .split_once('\n')
                    .is_some_and(|(line, _)| !line.contains('=')) =>
        {
            format!(" {arg}")
        }
        _ => arg.to_string(),
    }
}

pub fn main(args: &[String]) -> i32 {
    attach_console();
    let argv = std::iter::once("l8db".to_string()).chain(args.iter().map(|a| sql_comment_arg(a)));
    let matches = match command().try_get_matches_from(argv) {
        Ok(matches) => matches,
        Err(error) => return report(error),
    };
    let cli = match <Cli as clap::FromArgMatches>::from_arg_matches(&matches) {
        Ok(cli) => cli,
        Err(error) => return report(error),
    };
    run::dispatch(cli)
}

fn report(error: clap::Error) -> i32 {
    use clap::error::ErrorKind;
    let code = error.exit_code();
    if matches!(
        error.kind(),
        ErrorKind::DisplayHelp
            | ErrorKind::DisplayVersion
            | ErrorKind::DisplayHelpOnMissingArgumentOrSubcommand
    ) {
        let _ = error.print();
        return 0;
    }
    eprintln!("{}", german(&error));
    code
}

fn german(error: &clap::Error) -> String {
    use clap::error::{ContextKind, ContextValue, ErrorKind};
    let value = |kind| match error.get(kind) {
        Some(ContextValue::String(text)) => Some(text.clone()),
        Some(ContextValue::Strings(list)) => Some(list.join(", ")),
        _ => None,
    };
    let invalid = value(ContextKind::InvalidSubcommand)
        .or_else(|| value(ContextKind::InvalidArg))
        .unwrap_or_default();
    let suggested = |kind| match error.get(kind) {
        Some(ContextValue::String(text)) => Some(text.clone()),
        Some(ContextValue::Strings(list)) => list.iter().max_by_key(|s| s.len()).cloned(),
        _ => None,
    };
    let suggestion = suggested(ContextKind::SuggestedSubcommand)
        .or_else(|| suggested(ContextKind::SuggestedArg))
        .map(|s| format!("\n  Meintest du „{s}“?"))
        .unwrap_or_default();
    let usage = match error.get(ContextKind::Usage) {
        Some(ContextValue::StyledStr(usage)) => usage
            .to_string()
            .replace("Usage: ", "")
            .replace("Aufruf:", "")
            .trim()
            .to_string(),
        _ => String::new(),
    };
    let usage = if usage.is_empty() {
        String::new()
    } else {
        format!("\n\nAufruf: {usage}")
    };
    let help = "\nHilfe: l8db --help";
    let message = match error.kind() {
        ErrorKind::InvalidSubcommand => format!("Unbekannter Befehl „{invalid}“.{suggestion}"),
        ErrorKind::UnknownArgument => format!("Unbekannte Option „{invalid}“.{suggestion}"),
        ErrorKind::MissingRequiredArgument => format!("Es fehlt: {invalid}"),
        ErrorKind::MissingSubcommand => "Es fehlt ein Befehl.".to_string(),
        ErrorKind::InvalidValue => {
            let actual = value(ContextKind::InvalidValue).unwrap_or_default();
            let valid = value(ContextKind::ValidValue)
                .map(|v| format!(" Möglich: {v}."))
                .unwrap_or_default();
            format!("Ungültiger Wert „{actual}“ für {invalid}.{valid}{suggestion}")
        }
        ErrorKind::ValueValidation => {
            let actual = value(ContextKind::InvalidValue).unwrap_or_default();
            let reason = std::error::Error::source(error)
                .map(ToString::to_string)
                .map(|source| match source.split_once(" is not in ") {
                    Some((_, range)) => format!(
                        " Erlaubt: ab {}.",
                        range.split("..").next().unwrap_or_default()
                    ),
                    None if source.contains("invalid digit") => {
                        " Erwartet wird eine Zahl.".to_string()
                    }
                    None => format!(" Erlaubt: {source}."),
                })
                .unwrap_or_default();
            format!("Ungültiger Wert „{actual}“ für {invalid}.{reason}")
        }
        ErrorKind::ArgumentConflict => {
            let other = value(ContextKind::PriorArg).unwrap_or_default();
            if other == invalid {
                format!("{invalid} ist mehrfach angegeben (Kurz- und Langform zählen gleich).")
            } else {
                format!("{invalid} und {other} schließen sich aus.")
            }
        }
        ErrorKind::TooManyValues | ErrorKind::NoEquals => {
            format!("Unerwartetes Argument „{invalid}“.")
        }
        _ => return error.render().to_string(),
    };
    format!("Fehler: {message}{usage}{help}")
}

pub fn help_for(path: &[String]) -> i32 {
    let mut current = command();
    current.build();
    for name in path {
        let Some(found) = current.find_subcommand(name).cloned() else {
            eprintln!("Unbekannter Befehl „{name}“.\nAlle Befehle: l8db --help");
            return 2;
        };
        let bin = format!(
            "{} {}",
            current.get_bin_name().unwrap_or("l8db"),
            found.get_name()
        );
        current = found.bin_name(bin);
    }
    let _ = current.print_help();
    0
}

pub fn completions(shell: clap_complete::Shell) -> i32 {
    clap_complete::generate(shell, &mut command(), "l8db", &mut std::io::stdout());
    0
}

#[cfg(windows)]
fn attach_console() {
    use windows::Win32::Foundation::HANDLE;
    use windows::Win32::System::Console::{
        AttachConsole, GetConsoleMode, GetStdHandle, SetStdHandle, ATTACH_PARENT_PROCESS,
        CONSOLE_MODE, STD_ERROR_HANDLE, STD_INPUT_HANDLE, STD_OUTPUT_HANDLE,
    };
    #[link(name = "kernel32")]
    extern "system" {
        fn GetFileType(handle: HANDLE) -> u32;
    }
    let slots = [STD_INPUT_HANDLE, STD_OUTPUT_HANDLE, STD_ERROR_HANDLE];
    let given = slots.map(|slot| {
        // SAFETY: GetStdHandle only reads the process handle table for a fixed STD_* constant
        unsafe { GetStdHandle(slot) }
            .ok()
            // SAFETY: GetFileType only queries the handle GetStdHandle just returned successfully
            .map(|handle| (handle, unsafe { GetFileType(handle) }))
    });
    // SAFETY: console calls get fixed STD_* slots, handles captured above and a live local mode
    unsafe {
        let _ = AttachConsole(ATTACH_PARENT_PROCESS);
        for (slot, given) in slots.into_iter().zip(given) {
            let Some((handle, kind)) = given else {
                continue;
            };
            let mut mode = CONSOLE_MODE::default();
            let redirected = match kind {
                1 | 3 => true,
                2 => GetConsoleMode(handle, &mut mode).is_err(),
                _ => false,
            };
            if redirected {
                let _ = SetStdHandle(slot, handle);
            }
        }
    }
}

#[cfg(not(windows))]
fn attach_console() {}

#[cfg(test)]
mod tests;

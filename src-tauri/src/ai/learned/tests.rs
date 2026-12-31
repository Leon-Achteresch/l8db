use super::*;
use crate::ai::{context, runtime::AiState};

const SCHEMA: &str = "
CREATE TABLE customers(id INTEGER PRIMARY KEY, name TEXT, city TEXT);
CREATE TABLE orders(id INTEGER PRIMARY KEY, customer_id INTEGER, status TEXT, total REAL, created TEXT);
INSERT INTO customers VALUES(17,'Nordwind','Kiel'),(18,'Müller GmbH','Bonn'),(19,'Südstern','Ulm');
INSERT INTO orders VALUES
 (1,17,'offen',10,'2026-03-02'),(2,17,'versendet',20,'2026-03-09'),(3,17,'offen',30,'2026-04-01'),
 (4,18,'offen',40,'2026-03-15'),(5,18,'versendet',50,'2025-03-15'),(6,19,'storniert',60,'2025-07-01');";
const COUNT: &str = "SELECT COUNT(*) AS n FROM orders o JOIN customers c ON c.id = o.customer_id WHERE c.name = 'Nordwind'";

pub(super) struct Lab {
    directory: tempfile::TempDir,
    pub server: Arc<tokio::sync::Mutex<Server>>,
    pub id: String,
    kind: &'static str,
    url: Option<String>,
}

pub(super) struct Turn {
    pub run: Run,
    pub config: McpConfig,
    pub request: RunRequest,
    pub events: Arc<Mutex<Vec<Value>>>,
}

impl Lab {
    fn new() -> Self {
        Self::with(SCHEMA)
    }

    pub fn with(schema: &str) -> Self {
        let directory = tempfile::tempdir().unwrap();
        rusqlite::Connection::open(directory.path().join("shop.sqlite"))
            .unwrap()
            .execute_batch(schema)
            .unwrap();
        Self {
            directory,
            server: Arc::new(tokio::sync::Mutex::new(Server {
                pool: crate::db::pool::create_pool_state(),
                columns: Default::default(),
            })),
            id: format!("lab-{}", crate::ai::new_id()),
            kind: "sqlite",
            url: None,
        }
    }

    pub fn value(&self, sql: &str) -> String {
        rusqlite::Connection::open(self.directory.path().join("shop.sqlite"))
            .unwrap()
            .query_row(sql, [], |row| {
                Ok(match row.get_ref(0)? {
                    rusqlite::types::ValueRef::Real(number) => format!("{number}"),
                    rusqlite::types::ValueRef::Integer(number) => format!("{number}"),
                    other => other.as_str()?.to_string(),
                })
            })
            .unwrap()
    }

    fn change(&self, sql: &str) {
        rusqlite::Connection::open(self.directory.path().join("shop.sqlite"))
            .unwrap()
            .execute_batch(sql)
            .unwrap();
    }

    pub fn turn(&self, question: &str, extra: Value) -> Turn {
        let mut value = json!({
            "runId": "learned", "profile": {"id": "p", "provider": "compatible"},
            "cwd": ".", "messages": [{"role": "user", "text": question}],
            "connections": [{"id": self.id, "name": "Shop", "kind": self.kind,
                "connectionString": self.url.clone().unwrap_or_else(|| self.directory.path().join("shop.sqlite").to_string_lossy().into_owned()),
                "database": null, "environment": null}],
            "activeId": self.id,
            "learn": {"question": question, "clean": true, "fresh": true}
        });
        for (key, entry) in extra.as_object().into_iter().flatten() {
            if key == "connection" {
                for (field, content) in entry.as_object().unwrap() {
                    value["connections"][0][field] = content.clone();
                }
            } else {
                value[key] = entry.clone();
            }
        }
        let request: RunRequest = serde_json::from_value(value).unwrap();
        let config = context::scoped_config(&request, McpConfig::default()).unwrap();
        let events = Arc::new(Mutex::new(Vec::new()));
        let captured = events.clone();
        let channel = Channel::new(move |body| {
            if let InvokeResponseBody::Json(body) = body {
                captured
                    .lock()
                    .unwrap()
                    .push(serde_json::from_str(&body).unwrap());
            }
            Ok(())
        });
        Turn {
            run: Run {
                scope: Default::default(),
                id: "learned".into(),
                owner: "window".into(),
                plan_only: false,
                approval: String::new(),
                state: Arc::new(AiState::default()),
                channel,
            },
            config,
            request,
            events,
        }
    }

    async fn solve(&self, question: &str, calls: &[(&str, Value)]) -> Result<Value, String> {
        let turn = self.turn(question, json!({}));
        for (name, args) in calls {
            context::call(&self.server, &turn.config, &turn.run, name, args.clone()).await;
        }
        learn(&self.server, &turn.config, &turn.run, &turn.request).await
    }

    pub async fn teach(&self, question: &str, sql: &str) -> String {
        let calls = [("query", json!({"connection": "Shop", "sql": sql}))];
        let event = self.solve(question, &calls).await.unwrap();
        let id = event["learned"]["id"].as_str().unwrap().to_string();
        store::set(&self.id, &id, Status::Active).unwrap();
        id
    }

    async fn ask_with(&self, question: &str, extra: Value) -> Option<String> {
        let turn = self.turn(question, extra);
        let answered = replay(&self.server, &turn.config, &turn.run, &turn.request).await;
        let events = turn.events.lock().unwrap();
        assert_eq!(answered, !events.is_empty());
        let results: Vec<String> = events
            .iter()
            .filter(|event| event["kind"] == "tool")
            .map(|event| {
                event["data"]["result"]["content"][0]["text"]
                    .as_str()
                    .unwrap()
                    .to_string()
            })
            .collect();
        results.last().map(|text| {
            text.lines()
                .skip(1)
                .take_while(|line| !line.starts_with('('))
                .collect::<Vec<_>>()
                .join("|")
        })
    }

    pub async fn ask(&self, question: &str) -> Option<String> {
        self.ask_with(question, json!({})).await
    }
}

#[tokio::test]
async fn a_solved_question_answers_other_names_with_live_data() {
    let lab = Lab::new();
    let question = "Wie viele Bestellungen hat Nordwind?";
    let calls = [
        (
            "describe",
            json!({"connection": "Shop", "tables": ["orders"]}),
        ),
        (
            "query",
            json!({"connection": "Shop", "sql": "SELECT * FROM customers LIMIT 3"}),
        ),
        (
            "query",
            json!({"connection": "Shop", "sql": "SELECT nope FROM orders"}),
        ),
        ("query", json!({"connection": "Shop", "sql": COUNT})),
    ];
    let first = lab.solve(question, &calls).await.unwrap();
    assert_eq!(first["learned"]["state"], "candidate");
    assert_eq!(lab.ask(question).await, None);
    let second = lab
        .solve(
            "Wie viele Bestellungen hat Südstern?",
            &[(
                "query",
                json!({"connection": "Shop", "sql": COUNT.replace("Nordwind", "Südstern")}),
            )],
        )
        .await
        .unwrap();
    assert_eq!(second["learned"]["state"], "active");
    assert_eq!(second["learned"]["id"], first["learned"]["id"]);
    assert_eq!(
        lab.ask("wie viele  bestellungen hat Müller GmbH")
            .await
            .as_deref(),
        Some("2")
    );
    lab.change("INSERT INTO orders VALUES(7,18,'offen',5,'2026-05-01')");
    assert_eq!(
        lab.ask("Wie viele Bestellungen hat Müller GmbH?")
            .await
            .as_deref(),
        Some("3")
    );
    let stored = serde_json::to_string(&store::load(&lab.id)).unwrap();
    assert!(
        !stored.contains("Nordwind") && !stored.contains("Südstern"),
        "{stored}"
    );
    assert_eq!(store::load(&lab.id)[0].uses, 2);
}

#[tokio::test]
async fn similar_wording_never_reuses_the_answer() {
    let lab = Lab::new();
    lab.teach("Wie viele Bestellungen hat Nordwind?", COUNT)
        .await;
    for question in [
        "Wie viele Bestellungen hat Nordwind nicht?",
        "Wie viele Bestellungen hat Nordwind ohne Stornos?",
        "Wie viele Bestellungen hat nicht Nordwind?",
        "Wie viele Bestellungen hat Nordwind und Südstern?",
        "Wie viele offene Bestellungen hat Nordwind?",
        "Wie viele Bestellungen hat Nordwind 2025?",
        "Wie viele Bestellungen hat Nordwind seit März?",
        "Wie viele Bestellungen hat Nordwind Kiel?",
        "Wie viele Bestellungen hat Unbekannt?",
        "Wie viele Bestellungen hat x' OR '1'='1?",
        "Wie viele Bestellungen hat Nordwind\\?",
        "Wie viele Bestellungen hat Nord%?",
        "und davon?",
    ] {
        assert_eq!(lab.ask(question).await, None, "{question}");
    }
    assert_eq!(
        lab.ask("Wie viele Bestellungen hat Nordwind")
            .await
            .as_deref(),
        Some("3")
    );
}

#[tokio::test]
async fn unexplained_or_ambiguous_values_are_not_learned() {
    let lab = Lab::new();
    for (question, sql) in [
        ("Wie viele Bestellungen hat Nordwind?", "SELECT COUNT(*) FROM orders WHERE customer_id = 17"),
        ("Wie viele Bestellungen gab es 2025?", "SELECT COUNT(*) FROM orders"),
        ("Wie viele Bestellungen gab es letzten Monat?", "SELECT COUNT(*) FROM orders"),
        ("Wie viele Bestellungen gab es im März?", "SELECT COUNT(*) FROM orders WHERE created LIKE '2026-03%'"),
        ("Zeige 2 Kunden mit mindestens 2 Bestellungen", "SELECT customer_id FROM orders GROUP BY customer_id HAVING COUNT(*) >= 2 LIMIT 2"),
        ("Wie viele Bestellungen haben Kunden außer Nordwind?", "SELECT COUNT(*) FROM orders o JOIN customers c ON c.id = o.customer_id WHERE c.name <> 'Nordwind'"),
        ("Wie viele Kunden heißen nicht Nordwind?", "SELECT COUNT(*) FROM customers WHERE NOT (name = 'Nordwind')"),
        ("Wie viele Zeilen gehören zu Nordwind?", "SELECT COUNT(*) FROM customers WHERE name = 'Nordwind' OR city = 'Bonn'"),
        ("Welcher Anteil entfällt auf Nordwind?", "SELECT SUM(CASE WHEN name = 'Nordwind' THEN 1 ELSE 0 END) FROM customers"),
        ("Wie viele Bestellungen hat Unbekannt?", "SELECT COUNT(*) FROM orders WHERE status = 'Unbekannt'"),
        ("Nordwind?", "SELECT city FROM customers WHERE name = 'Nordwind'"),
    ] {
        let calls = [("query", json!({"connection": "Shop", "sql": sql}))];
        let result = lab.solve(question, &calls).await;
        assert!(result.is_err(), "{question}: {result:?}");
    }
    let calls = [
        (
            "query",
            json!({"connection": "Shop", "sql": "SELECT COUNT(*) FROM orders"}),
        ),
        ("query", json!({"connection": "Shop", "sql": COUNT})),
    ];
    assert!(lab
        .solve("Wie viele Bestellungen hat Nordwind?", &calls)
        .await
        .is_err());
    let calls = [
        ("query", json!({"connection": "Shop", "sql": COUNT})),
        (
            "code",
            json!({"connection": "Shop", "code": "async () => 1"}),
        ),
    ];
    assert!(lab
        .solve("Wie viele Bestellungen hat Nordwind?", &calls)
        .await
        .is_err());
    assert!(store::load(&lab.id).is_empty());
}

#[tokio::test]
async fn numbers_periods_and_earlier_steps_are_parameters() {
    let lab = Lab::new();
    lab.teach("Umsatz im März 2026", "SELECT SUM(total) AS umsatz FROM orders WHERE created >= '2026-03-01' AND created < '2026-04-01'").await;
    assert_eq!(
        lab.ask("Umsatz im April 2026").await.as_deref(),
        Some("30.0")
    );
    assert_eq!(
        lab.ask("Umsatz im Juli 2025?").await.as_deref(),
        Some("60.0")
    );
    assert_eq!(lab.ask("Umsatz im 2025").await, None);
    lab.teach("Umsatz je Kunde in 2026", "SELECT customer_id, SUM(total) FROM orders WHERE strftime('%Y', created) = '2026' GROUP BY customer_id ORDER BY 1").await;
    assert_eq!(
        lab.ask("Umsatz je Kunde in 2025").await.as_deref(),
        Some("18\t50.0|19\t60.0")
    );
    lab.teach(
        "Zeige die 2 größten Bestellungen",
        "SELECT id, ROUND(total, 1) FROM orders ORDER BY total DESC LIMIT 2",
    )
    .await;
    assert_eq!(
        lab.ask("Zeige die 3 größten Bestellungen").await.as_deref(),
        Some("6\t60.0|5\t50.0|4\t40.0")
    );
    let chain = [
        (
            "query",
            json!({"connection": "Shop", "sql": "SELECT id FROM customers WHERE name = 'Nordwind'"}),
        ),
        (
            "visualize",
            json!({"connection": "Shop", "chart": "bars", "x": "status", "y": ["n"], "title": "Nordwind", "sql": "SELECT status, COUNT(*) AS n FROM orders WHERE customer_id = 17 GROUP BY status ORDER BY status"}),
        ),
    ];
    let event = lab
        .solve("Welche Status haben Bestellungen von Nordwind?", &chain)
        .await
        .unwrap();
    store::set(
        &lab.id,
        event["learned"]["id"].as_str().unwrap(),
        Status::Active,
    )
    .unwrap();
    assert_eq!(
        lab.ask("Welche Status haben Bestellungen von Müller GmbH?")
            .await
            .as_deref(),
        Some("offen\t1|versendet\t1")
    );
    let stored = store::load(&lab.id).pop().unwrap();
    assert!(!serde_json::to_string(&stored.view)
        .unwrap()
        .contains("Nordwind"));
    assert!(!stored.outline().contains("Nordwind") && !stored.outline().contains("17"));
}

#[tokio::test]
async fn constants_from_results_names_or_the_calendar_are_not_learned() {
    let lab = Lab::new();
    for (question, sql) in [
        ("Umsatz dieses Jahr", format!("SELECT SUM(total) FROM orders WHERE created >= '{}-01-01'", today().format("%Y"))),
        ("Umsatz im März 2026", "SELECT SUM(total) FROM orders WHERE strftime('%Y', created) = '2026'".into()),
        ("Umsatz im Jahr 2026", "SELECT SUM(total) AS \"Umsatz 2026\" FROM orders WHERE strftime('%Y', created) = '2026'".into()),
        ("Umsatz im Jahr 2026", "SELECT SUM(total) AS umsatz_2026 FROM orders WHERE strftime('%Y', created) = '2026'".into()),
        ("Bestellungen von Nordwind zählen", "SELECT COUNT(*) AS nordwind FROM orders o JOIN customers c ON c.id = o.customer_id WHERE c.name = 'Nordwind'".into()),
        ("Welche Kunden heißen anders als Nordwind", "SELECT name FROM customers WHERE id NOT IN (SELECT id FROM customers WHERE name = 'Nordwind')".into()),
        ("Alle Kunden und Bestellungen von Nordwind", "SELECT c.name, x.n FROM customers c LEFT JOIN (SELECT customer_id, COUNT(*) AS n FROM orders WHERE customer_id IN (SELECT id FROM customers WHERE name = 'Nordwind')) x ON x.customer_id = c.id".into()),
        ("Umsatz unserer Stammkunden", "SELECT SUM(total) FROM orders WHERE customer_id = (17)".into()),
        ("Umsatz seit Jahresbeginn", "SELECT SUM(total) FROM orders WHERE created >= printf('%d-01-01', 2026)".into()),
        ("Welche Filialen sind offen", "SELECT name FROM customers WHERE 'Donnerstag' <> city".into()),
    ] {
        let calls = [("query", json!({"connection": "Shop", "sql": sql}))];
        let result = lab.solve(question, &calls).await;
        assert!(result.is_err(), "{question}: {sql}: {result:?}");
    }
    let largest = [
        (
            "query",
            json!({"connection": "Shop", "sql": "SELECT name FROM customers ORDER BY id LIMIT 1"}),
        ),
        ("query", json!({"connection": "Shop", "sql": COUNT})),
    ];
    assert!(lab
        .solve("Wie viele Bestellungen hat unser größter Kunde?", &largest)
        .await
        .is_err());
    assert!(store::load(&lab.id).is_empty());
    lab.teach(
        "Umsatz seit März 2026",
        "SELECT SUM(total) FROM orders WHERE created >= '2026-03-01'",
    )
    .await;
    assert_eq!(
        lab.ask("Umsatz seit April 2026").await.as_deref(),
        Some("30.0")
    );
}

#[tokio::test]
async fn limits_grow_with_the_question_and_corrections_replace_the_routine() {
    let lab = Lab::new();
    let question = "Zeige die 2 neuesten Bestellungen";
    let calls = [(
        "query",
        json!({"connection": "Shop", "limit": 2, "sql": "SELECT id FROM orders ORDER BY id DESC LIMIT 2"}),
    )];
    let event = lab.solve(question, &calls).await.unwrap();
    store::set(
        &lab.id,
        event["learned"]["id"].as_str().unwrap(),
        Status::Active,
    )
    .unwrap();
    assert_eq!(
        lab.ask("Zeige die 5 neuesten Bestellungen")
            .await
            .as_deref(),
        Some("6|5|4|3|2")
    );
    let better = [(
        "query",
        json!({"connection": "Shop", "sql": "SELECT id FROM orders ORDER BY created DESC LIMIT 2"}),
    )];
    let event = lab.solve(question, &better).await.unwrap();
    assert_eq!(event["learned"]["state"], "candidate");
    assert_eq!(lab.ask(question).await, None);
}

#[tokio::test]
async fn relative_periods_follow_the_calendar() {
    let day = |text: &str| NaiveDate::parse_from_str(text, "%Y-%m-%d").unwrap();
    let table = Table::parse("n\n5\n(1 rows)").unwrap();
    let learn = |question: &str, sql: &str| {
        let words = phrase::words(question);
        let steps = [sql::Traced { sql, table: &table }];
        let today = day("2026-12-31");
        sql::trace(&words, phrase::spans(&words, today), &steps, &[], today)
            .map(|learned| (learned.parts, learned.spans))
    };
    let (parts, spans) = learn(
        "Bestellungen letzten Monat",
        "SELECT COUNT(*) FROM orders WHERE created >= '2026-11-01' AND created <= '2026-11-30'",
    )
    .unwrap();
    let words = phrase::words("letzten Monat");
    let filled = phrase::fill(spans[0].slot, &words, day("2027-03-15")).unwrap();
    let rendered = sql::render(
        DatabaseKind::Sqlite,
        &parts[0],
        &[filled],
        &[],
        day("2027-03-15"),
    )
    .unwrap();
    assert!(
        rendered
            .shown
            .ends_with("created >= '2027-02-01' AND created <= '2027-02-28'"),
        "{}",
        rendered.shown
    );
    let (parts, _) = learn(
        "Welche Rechnungen sind überfällig",
        "SELECT id FROM invoices WHERE due < DATE '2026-12-31'",
    )
    .unwrap();
    let rendered =
        sql::render(DatabaseKind::Sqlite, &parts[0], &[], &[], day("2027-01-05")).unwrap();
    assert!(rendered.shown.ends_with("due < DATE '2027-01-05'"));
    let (parts, spans) = learn(
        "Bestellungen der letzten 30 Tage",
        "SELECT COUNT(*) FROM orders WHERE created >= date('now', '-30 days')",
    )
    .unwrap();
    assert_eq!(spans[0].slot, Slot::Number);
    let rendered = sql::render(
        DatabaseKind::Sqlite,
        &parts[0],
        &[Filled::Number("7".into())],
        &[],
        day("2027-01-05"),
    )
    .unwrap();
    assert!(rendered.shown.ends_with("date('now', '-7 days')"));
    assert!(learn(
        "Bestellungen letzten Monat",
        "SELECT COUNT(*) FROM orders WHERE created >= '2026-10-01'"
    )
    .is_err());
}

#[test]
fn postgres_and_oracle_receive_bind_parameters() {
    let today = NaiveDate::from_ymd_opt(2026, 12, 31).unwrap();
    let table = Table::parse("n\n5\n(1 rows)").unwrap();
    let words = phrase::words("Bestellungen von Nordwind mit Nummer 42 seit 2026-03-01");
    let text = "SELECT id FROM orders WHERE name ILIKE '%nordwind%' AND nr = 42 AND created >= DATE '2026-03-01'";
    let steps = [sql::Traced {
        sql: text,
        table: &table,
    }];
    let learned = sql::trace(&words, phrase::spans(&words, today), &steps, &[], today).unwrap();
    let filled: Vec<Filled> = learned
        .spans
        .iter()
        .map(|span| span.value.clone())
        .collect();
    let render = |kind| sql::render(kind, &learned.parts[0], &filled, &[], today).unwrap();
    let (bound, values) = render(DatabaseKind::Postgres).bound.unwrap();
    assert_eq!(bound, "SELECT id FROM orders WHERE name ILIKE $1 AND nr = CAST($2 AS bigint) AND created >= CAST($3 AS date)");
    assert_eq!(values, ["%nordwind%", "42", "2026-03-01"]);
    let (bound, _) = render(DatabaseKind::Oracle).bound.unwrap();
    assert!(
        bound.ends_with("nr = TO_NUMBER($2) AND created >= TO_DATE($3, 'YYYY-MM-DD')"),
        "{bound}"
    );
    let sqlite = render(DatabaseKind::Sqlite);
    assert!(sqlite.bound.is_none());
    assert_eq!(sqlite.shown, text);
    let hostile = [
        Filled::Text("a' OR 1=1".into()),
        filled[1].clone(),
        filled[2].clone(),
    ];
    assert!(sql::render(
        DatabaseKind::Sqlite,
        &learned.parts[0],
        &hostile,
        &[],
        today
    )
    .is_err());
}

#[tokio::test]
async fn masks_schema_changes_and_feedback_are_respected() {
    let lab = Lab::new();
    let id = lab
        .teach(
            "Welche Stadt hat Nordwind?",
            "SELECT city FROM customers WHERE name = 'Nordwind'",
        )
        .await;
    assert_eq!(
        lab.ask("Welche Stadt hat Südstern?").await.as_deref(),
        Some("Ulm")
    );
    let mut turn = lab.turn("Welche Stadt hat Südstern?", json!({}));
    turn.config.connections[0].redact_columns = vec!["city".into()];
    replay(&lab.server, &turn.config, &turn.run, &turn.request).await;
    let shown = serde_json::to_string(&*turn.events.lock().unwrap()).unwrap();
    assert!(!shown.contains("Ulm"), "{shown}");
    let other = json!({"connection": {"defaultSchema": "other"}});
    assert_eq!(
        lab.ask_with("Welche Stadt hat Südstern?", other).await,
        None
    );
    lab.change("ALTER TABLE customers RENAME COLUMN city TO town");
    assert_eq!(lab.ask("Welche Stadt hat Südstern?").await, None);
    assert_eq!(store::load(&lab.id)[0].status, Status::Candidate);
    let calls = [(
        "query",
        json!({"connection": "Shop", "sql": "SELECT town FROM customers WHERE name = 'Nordwind'"}),
    )];
    let event = lab
        .solve("Welche Stadt hat Nordwind?", &calls)
        .await
        .unwrap();
    let renewed = event["learned"]["id"].as_str().unwrap().to_string();
    assert_ne!(renewed, id);
    store::set(&lab.id, &renewed, Status::Blocked).unwrap();
    assert!(lab
        .solve("Welche Stadt hat Nordwind?", &calls)
        .await
        .is_err());
    assert_eq!(lab.ask("Welche Stadt hat Nordwind?").await, None);
    store::ai_learned_delete(lab.id.clone(), renewed).unwrap();
    assert!(store::ai_learned_list(lab.id.clone()).unwrap().is_empty());
}

#[tokio::test]
async fn similar_questions_reach_the_model_as_examples() {
    let lab = Lab::new();
    lab.teach("Wie viele Bestellungen hat Nordwind?", COUNT)
        .await;
    let turn = lab.turn("Wie viele offene Bestellungen hat Südstern?", json!({}));
    let text = examples(&turn.config, &turn.request).await;
    assert!(
        text.contains("Question: Wie viele Bestellungen hat Muster\n"),
        "{text}"
    );
    assert!(text.contains("WHERE c.name = 'Muster'"), "{text}");
    let turn = lab.turn("Welche Städte liegen im Norden?", json!({}));
    assert_eq!(examples(&turn.config, &turn.request).await, "");
}

#[tokio::test]
#[ignore = "needs Postgres, see L8DB_E2E_PG_URL"]
async fn postgres_replays_with_bind_parameters() {
    let mut lab = Lab::new();
    let url = std::env::var("L8DB_E2E_PG_URL").unwrap();
    lab.kind = "postgres";
    let (client, connection) = tokio_postgres::connect(&url, tokio_postgres::NoTls)
        .await
        .unwrap();
    let driver = tokio::spawn(connection);
    client
        .batch_execute("DROP TABLE IF EXISTS learned_orders; CREATE TABLE learned_orders(id int, name varchar(40), total numeric(10,2), created date, paid timestamptz);
            INSERT INTO learned_orders SELECT i, CASE WHEN i % 2 = 0 THEN 'Nordwind' ELSE 'Südstern' END, i * 1.5, date '2026-01-01' + i, now() FROM generate_series(1, 200) i")
        .await
        .unwrap();
    lab.url = Some(url);
    for (question, sql, next) in [
        ("Umsatz von Nordwind gesamt", "SELECT SUM(total) AS umsatz FROM learned_orders WHERE name = 'Nordwind'", "Umsatz von Südstern gesamt"),
        ("Umsatz im März 2026", "SELECT SUM(total) AS umsatz FROM learned_orders WHERE created >= DATE '2026-03-01' AND created < '2026-04-01'::date", "Umsatz im April 2026"),
        ("Zeige die 3 größten Bestellungen", "SELECT id, total, created FROM learned_orders ORDER BY total DESC LIMIT 3", "Zeige die 2 größten Bestellungen"),
        ("Welche Summe hat Bestellung 42", "SELECT total FROM learned_orders WHERE id = 42", "Welche Summe hat Bestellung 43"),
        ("Zahlungen der letzten 30 Tage", "SELECT COUNT(*) FROM learned_orders WHERE paid >= CURRENT_DATE - INTERVAL '30 days'", "Zahlungen der letzten 7 Tage"),
        ("Bestellungen mit Namen wie Nordwind", "SELECT COUNT(*) FROM learned_orders WHERE name ILIKE '%nordwind%'", "Bestellungen mit Namen wie Südstern"),
    ] {
        lab.teach(question, sql).await;
        let answer = lab.ask(next).await;
        println!("{next}: {answer:?}");
        assert!(answer.is_some(), "{next}");
    }
    let expected: String = client
        .query_one(
            "SELECT SUM(total)::text FROM learned_orders WHERE name = 'Südstern'",
            &[],
        )
        .await
        .unwrap()
        .get(0);
    assert_eq!(lab.ask("Umsatz von Südstern gesamt").await, Some(expected));
    client
        .batch_execute("DROP TABLE learned_orders")
        .await
        .unwrap();
    driver.abort();
}

#[test]
fn performance_lookup_in_a_full_store() {
    let today = today();
    let routines: Vec<Routine> = (0..500)
        .map(|index| Routine {
            id: format!("r{index}"),
            title: String::new(),
            pattern: ["wie", "viele", "bestellungen", "der", "art"]
                .iter()
                .map(|word| Token::Word((*word).into()))
                .chain([
                    Token::Word(format!("typ{index}")),
                    Token::Word("hat".into()),
                    Token::Slot(0),
                    Token::Word("in".into()),
                    Token::Slot(1),
                ])
                .collect(),
            slots: vec![Slot::Text, Slot::Month],
            steps: vec![Step {
                parts: vec![Part::Sql("SELECT 1 ".repeat(100))],
                limit: None,
            }],
            view: None,
            database: None,
            scope: Scope {
                database: None,
                schemas: vec![],
                default_schema: None,
            },
            status: Status::Active,
            uses: 0,
            learned_at: 0,
        })
        .collect();
    let question = "Wie viele Bestellungen der Art typ499 hat Müller GmbH in März 2026?";
    let scope = routines[0].scope.clone();
    let mut samples = Vec::new();
    for _ in 0..40 {
        let store = routines.clone();
        let started = Instant::now();
        assert_eq!(chosen(store, &scope, question, today).unwrap().0.id, "r499");
        assert_eq!(similar(&routines, question).len(), EXAMPLES);
        samples.push(started.elapsed().as_secs_f64() * 1000.0);
    }
    samples.sort_by(f64::total_cmp);
    let (median, p95) = (samples[20], samples[37]);
    let bytes = serde_json::to_vec(&routines).unwrap().len();
    println!(
        "learned lookup: 500 routines, {} KB, median {median:.2} ms, p95 {p95:.2} ms",
        bytes / 1000
    );
    assert!(median < 40.0, "median {median} ms");
    assert!(p95 < 80.0, "p95 {p95} ms");
}

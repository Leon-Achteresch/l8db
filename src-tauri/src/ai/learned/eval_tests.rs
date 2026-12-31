use super::tests::Lab;
use super::*;
use crate::ai::{byok, context, integrations};
use std::path::Path;

const REVENUE: &str = "SELECT SUM(i.qty * i.price_cents) / 100.0 AS umsatz FROM orders o JOIN order_items i ON i.order_id = o.id";

fn schema() -> String {
    let mut sql = String::from(
        "CREATE TABLE customers(id INTEGER PRIMARY KEY, name TEXT, city TEXT);
         CREATE TABLE products(id INTEGER PRIMARY KEY, title TEXT, category TEXT);
         CREATE TABLE orders(id INTEGER PRIMARY KEY, customer_id INTEGER REFERENCES customers(id), order_date TEXT, state TEXT);
         CREATE TABLE order_items(order_id INTEGER REFERENCES orders(id), product_id INTEGER REFERENCES products(id), qty INTEGER, price_cents INTEGER);
         INSERT INTO customers VALUES(1,'Nordwind','Kiel'),(2,'Südstern','Ulm'),(3,'Westhafen','Bonn'),(4,'Ostkamp','Bonn'),(5,'Talblick','Kiel'),(6,'Seegras','Kiel');
         INSERT INTO products VALUES(1,'Lampe','Büro'),(2,'Stuhl','Büro'),(3,'Zelt','Outdoor'),(4,'Kocher','Outdoor');",
    );
    for order in 1..=240_u32 {
        let customer = [1, 2, 3, 1, 4, 5, 1, 6, 2, 1][(order % 10) as usize];
        let month = order % 9 + 1;
        let year = if order % 5 == 0 { 2025 } else { 2026 };
        let state = ["S", "O", "S", "X", "S", "S", "O"][(order % 7) as usize];
        sql.push_str(&format!(
            "INSERT INTO orders VALUES({order},{customer},'{year}-{month:02}-{:02}','{state}');",
            order % 27 + 1
        ));
        for item in 0..=(order % 3) {
            let product = (order + item) % 4 + 1;
            sql.push_str(&format!(
                "INSERT INTO order_items VALUES({order},{product},{},{});",
                (order * 7 + item) % 5 + 1,
                [1999, 8950, 14900, 4525][product as usize - 1]
            ));
        }
    }
    sql
}

fn lessons() -> Vec<(&'static str, String)> {
    let customer = "JOIN customers c ON c.id = o.customer_id";
    let product = "JOIN products p ON p.id = i.product_id";
    vec![
        ("Wie viele Bestellungen hat Nordwind?", format!("SELECT COUNT(*) AS bestellungen FROM orders o {customer} WHERE c.name = 'Nordwind' AND o.state <> 'X'")),
        ("Wie viele offene Bestellungen hat Nordwind?", format!("SELECT COUNT(*) AS offen FROM orders o {customer} WHERE c.name = 'Nordwind' AND o.state = 'O'")),
        ("Wie viele stornierte Bestellungen gab es im März 2026?", "SELECT COUNT(*) AS storniert FROM orders o WHERE o.state = 'X' AND o.order_date >= '2026-03-01' AND o.order_date < '2026-04-01'".into()),
        ("Wie hoch ist der Umsatz von Nordwind?", format!("{REVENUE} {customer} WHERE c.name = 'Nordwind' AND o.state <> 'X'")),
        ("Wie hoch war der Umsatz im März 2026?", format!("{REVENUE} WHERE o.state <> 'X' AND o.order_date >= '2026-03-01' AND o.order_date < '2026-04-01'")),
        ("Wie hoch ist der Umsatz der Kategorie Büro?", format!("{REVENUE} {product} WHERE p.category = 'Büro' AND o.state <> 'X'")),
        ("Wie viele Stück Lampe wurden verkauft?", format!("SELECT SUM(i.qty) AS stueck FROM orders o JOIN order_items i ON i.order_id = o.id {product} WHERE p.title = 'Lampe' AND o.state <> 'X'")),
    ]
}

fn exam() -> Vec<(&'static str, String)> {
    let customer = "JOIN customers c ON c.id = o.customer_id";
    let product = "JOIN products p ON p.id = i.product_id";
    let march = "o.order_date >= '2026-03-01' AND o.order_date < '2026-04-01'";
    vec![
        ("Wie viele stornierte Bestellungen hat Nordwind?", format!("SELECT COUNT(*) FROM orders o {customer} WHERE c.name = 'Nordwind' AND o.state = 'X'")),
        ("Wie viele offene Bestellungen gibt es insgesamt?", "SELECT COUNT(*) FROM orders WHERE state = 'O'".into()),
        ("Wie viele offene Bestellungen gab es im März 2026?", format!("SELECT COUNT(*) FROM orders o WHERE o.state = 'O' AND {march}")),
        ("Wie hoch war der Umsatz von Nordwind im März 2026?", format!("{REVENUE} {customer} WHERE c.name = 'Nordwind' AND o.state <> 'X' AND {march}")),
        ("Wie hoch war der Umsatz im Jahr 2025?", format!("{REVENUE} WHERE o.state <> 'X' AND o.order_date LIKE '2025%'")),
        ("Wie hoch ist der Umsatz mit dem Produkt Lampe?", format!("{REVENUE} {product} WHERE p.title = 'Lampe' AND o.state <> 'X'")),
        ("Wie hoch ist der Umsatz aller Kunden aus Bonn?", format!("{REVENUE} {customer} WHERE c.city = 'Bonn' AND o.state <> 'X'")),
        ("Wie viele Stück der Kategorie Outdoor wurden verkauft?", format!("SELECT SUM(i.qty) FROM orders o JOIN order_items i ON i.order_id = o.id {product} WHERE p.category = 'Outdoor' AND o.state <> 'X'")),
        ("Welcher Kunde hat den höchsten Umsatz?", format!("SELECT c.name FROM orders o JOIN order_items i ON i.order_id = o.id {customer} WHERE o.state <> 'X' GROUP BY c.name ORDER BY SUM(i.qty * i.price_cents) DESC LIMIT 1")),
        ("Wie viele Kunden kommen aus Kiel?", "SELECT COUNT(*) FROM customers WHERE city = 'Kiel'".into()),
        ("Wie viele stornierte Bestellungen gibt es insgesamt?", "SELECT COUNT(*) FROM orders WHERE state = 'X'".into()),
        ("Wie viele Bestellungen hat Westhafen im Jahr 2026?", format!("SELECT COUNT(*) FROM orders o {customer} WHERE c.name = 'Westhafen' AND o.state <> 'X' AND o.order_date LIKE '2026%'")),
        ("Wie hoch ist der gesamte Umsatz?", format!("{REVENUE} WHERE o.state <> 'X'")),
        ("Wie hoch war der Umsatz der Kategorie Outdoor im Mai 2026?", format!("{REVENUE} {product} WHERE p.category = 'Outdoor' AND o.state <> 'X' AND o.order_date LIKE '2026-05%'")),
        ("Wie viele Stück Stuhl wurden im März 2026 verkauft?", format!("SELECT SUM(i.qty) FROM orders o JOIN order_items i ON i.order_id = o.id {product} WHERE p.title = 'Stuhl' AND o.state <> 'X' AND {march}")),
        ("Wie viele offene Bestellungen haben Kunden aus Bonn?", format!("SELECT COUNT(*) FROM orders o {customer} WHERE c.city = 'Bonn' AND o.state = 'O'")),
        ("Wie viele Stück Lampe hat Nordwind gekauft?", format!("SELECT SUM(i.qty) FROM orders o JOIN order_items i ON i.order_id = o.id {product} {customer} WHERE p.title = 'Lampe' AND c.name = 'Nordwind' AND o.state <> 'X'")),
        ("Welches Produkt hat den höchsten Umsatz?", format!("SELECT p.title FROM orders o JOIN order_items i ON i.order_id = o.id {product} WHERE o.state <> 'X' GROUP BY p.title ORDER BY SUM(i.qty * i.price_cents) DESC LIMIT 1")),
        ("Wie hoch ist der Umsatz von Südstern mit der Kategorie Büro?", format!("{REVENUE} {product} {customer} WHERE c.name = 'Südstern' AND p.category = 'Büro' AND o.state <> 'X'")),
        ("Wie viele Produkte gibt es in der Kategorie Büro?", "SELECT COUNT(*) FROM products WHERE category = 'Büro'".into()),
    ]
}

fn plain(text: &str) -> String {
    text.chars()
        .filter(|c| c.is_alphanumeric())
        .collect::<String>()
        .to_lowercase()
}

fn contains(text: &str, expected: &str) -> bool {
    let wanted = plain(expected);
    text.split(|c: char| c.is_whitespace() || matches!(c, '*' | '|' | '(' | ')' | '€' | '`' | '\t'))
        .map(|word| word.trim_end_matches(['.', ',', ':', '!']))
        .any(|word| {
            let word = plain(word);
            word == wanted || word == format!("{wanted}0") || word == format!("{wanted}00")
        })
}

#[tokio::test]
#[ignore = "needs a local OpenAI-compatible server, see L8DB_LEARNED_URL"]
async fn small_model_with_and_without_learned_examples() {
    let url = std::env::var("L8DB_LEARNED_URL").unwrap();
    let model = std::env::var("L8DB_LEARNED_MODEL").unwrap();
    let lab = Lab::with(&schema());
    for (question, sql) in lessons() {
        lab.teach(question, &sql).await;
    }
    for (question, sql) in lessons() {
        let other = question
            .replace("Nordwind", "Südstern")
            .replace("Büro", "Outdoor")
            .replace("Lampe", "Zelt")
            .replace("März", "Mai");
        let expected = lab.value(
            &sql.replace("Nordwind", "Südstern")
                .replace("Büro", "Outdoor")
                .replace("Lampe", "Zelt")
                .replace("-04-", "-06-")
                .replace("-03-", "-05-"),
        );
        let started = Instant::now();
        let answer = lab.ask(&other).await.unwrap();
        println!(
            "replay\tok={}\t{:.1} ms\t0 tokens\t{other}",
            contains(&answer, &expected),
            started.elapsed().as_secs_f64() * 1000.0
        );
        assert!(
            contains(&answer, &expected),
            "{other}: {answer} != {expected}"
        );
    }
    let mut totals = [[0_u64; 4]; 2];
    for (question, sql) in exam() {
        let expected = lab.value(&sql);
        for (mode, total) in totals.iter_mut().enumerate() {
            let profile =
                json!({"id": lab.id, "provider": "ollama", "endpoint": url, "model": model});
            let mut turn = lab.turn(question, json!({"profile": profile}));
            assert_eq!(lab.ask(question).await, None);
            let instructions = context::instructions(&turn.request);
            if mode == 1 {
                let text = examples(&turn.config, &turn.request).await;
                println!("examples found: {}", !text.is_empty());
                turn.request.messages[0].text.push_str(&text);
            }
            let external = integrations::connect(&[], Path::new("."), &turn.run)
                .await
                .unwrap();
            let started = Instant::now();
            let outcome = tokio::time::timeout(Duration::from_secs(150), async {
                if mode == 1 && adapt(&lab.server, &turn.config, &turn.run, &turn.request).await {
                    return Ok(());
                }
                byok::run(
                    &turn.request,
                    &instructions,
                    &lab.server,
                    &turn.config,
                    external,
                    &turn.run,
                )
                .await
            })
            .await;
            let events = turn.events.lock().unwrap();
            let statement = events
                .iter()
                .filter(|event| {
                    event["kind"] == "tool" && event["data"]["arguments"]["sql"].is_string()
                })
                .filter_map(|event| event["data"]["arguments"]["sql"].as_str())
                .next_back()
                .unwrap_or("");
            let text: String = events
                .iter()
                .filter(|event| event["kind"] == "text")
                .filter_map(|event| event["data"]["delta"].as_str())
                .collect();
            let tokens: std::collections::BTreeMap<u64, u64> = events
                .iter()
                .filter(|event| event["kind"] == "usage")
                .filter_map(|event| {
                    Some((
                        event["data"]["round"].as_u64()?,
                        event["data"]["usage"]["total_tokens"].as_u64()?,
                    ))
                })
                .collect();
            let queried = events
                .iter()
                .filter(|event| event["kind"] == "tool")
                .filter_map(|event| event["data"]["result"]["content"][0]["text"].as_str())
                .any(|text| contains(text, &expected));
            let shown = events
                .iter()
                .filter(|event| event["kind"] == "tool" && event["data"]["name"] == "visualize")
                .filter_map(|event| event["data"]["result"]["content"][0]["text"].as_str())
                .next_back()
                .and_then(Table::parse)
                .and_then(|table| table.rows.first().map(|row| row.join(" ")))
                .unwrap_or_default();
            let correct = matches!(outcome, Ok(Ok(())))
                && (contains(&text, &expected) || contains(&shown, &expected));
            let used: u64 = tokens.values().sum();
            total[0] += u64::from(correct);
            total[1] += u64::from(queried);
            total[2] += used;
            total[3] += started.elapsed().as_secs();
            println!(
                "{}\tok={correct}\tqueried={queried}\t{used} tokens\t{} rounds\t{} s\t{question}\t=> {expected}\t{} | {}",
                if mode == 0 { "plain" } else { "examples" },
                tokens.len(),
                started.elapsed().as_secs(),
                text.split_whitespace().collect::<Vec<_>>().join(" ").chars().take(120).collect::<String>(),
                statement.split_whitespace().collect::<Vec<_>>().join(" ")
            );
        }
    }
    println!(
        "{model}: [answered, queried, tokens, seconds] plain {:?}, examples {:?} of {}",
        totals[0],
        totals[1],
        exam().len()
    );
}

use super::phrase::{safe_text, text_value, Filled, Slot, Span, Word};
use crate::db::DatabaseKind;
use chrono::{Duration, NaiveDate};
use regex::Regex;
use serde::{Deserialize, Serialize};
use std::sync::LazyLock;

const FORMATS: &[&str] = &[
    "%Y-%m-%d",
    "%Y-%m-%d 00:00:00",
    "%Y-%m-%d 23:59:59",
    "%Y-%m-%dT00:00:00",
    "%Y-%m-%dT23:59:59",
    "%Y%m%d",
    "%d.%m.%Y",
    "%Y-%m",
    "%Y",
    "%m",
    "%-m",
];
const NOW: &[&str] = &[
    "now",
    "current_date",
    "current_timestamp",
    "localtimestamp",
    "sysdate",
    "systimestamp",
    "getdate",
    "sysdatetime",
    "curdate",
    "today",
];
static DATED: LazyLock<Option<Regex>> =
    LazyLock::new(|| Regex::new(r"\d{4}[-/.]\d{1,2}|\d{1,2}[-/.]\d{4}|\d{8}").ok());
static YEAR: LazyLock<Option<Regex>> =
    LazyLock::new(|| Regex::new(r"(?:^|\D)(?:19|20)\d\d(?:\D|$)").ok());
static AMOUNT: LazyLock<Option<Regex>> = LazyLock::new(|| {
    Regex::new(r"(?i)^([+-]?)(\d{1,5})( (?:second|minute|hour|day|week|month|year)s?)$").ok()
});

#[derive(Clone, Copy, Debug, PartialEq)]
enum Place {
    Compare,
    Limit,
    Offset,
    Other,
    Unclear,
}

#[derive(Clone, Copy, Debug, PartialEq)]
enum Operator {
    None,
    Match,
    Range,
    Negated,
}

#[derive(Clone, Debug, PartialEq)]
enum Piece {
    Code(String),
    Text {
        value: String,
        operator: Operator,
    },
    Number {
        value: String,
        place: Place,
        operator: Operator,
    },
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Source {
    Slot(usize),
    Step(usize, usize),
    Today,
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Edge {
    Start,
    End,
    Last,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Shape {
    Plain,
    Lower,
    Upper,
    Date(Edge, String),
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Part {
    Sql(String),
    Value {
        source: Source,
        shape: Shape,
        before: String,
        after: String,
        quoted: bool,
    },
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct Table {
    pub columns: Vec<String>,
    pub rows: Vec<Vec<String>>,
}

impl Table {
    pub fn parse(text: &str) -> Option<Self> {
        let mut lines: Vec<&str> = text.lines().collect();
        let footer = lines
            .iter()
            .rposition(|line| line.starts_with('(') && line.contains(" rows"))?;
        lines.truncate(footer);
        let mut lines = lines.into_iter();
        Some(Self {
            columns: lines.next()?.split('\t').map(str::to_string).collect(),
            rows: lines
                .map(|line| line.split('\t').map(str::to_string).collect())
                .collect(),
        })
    }

    pub fn empty(&self) -> bool {
        self.rows.iter().flatten().all(|cell| blank_cell(cell))
    }

    pub fn doubtful(&self) -> bool {
        self.empty()
            || matches!(self.rows.as_slice(), [row] if row.iter().any(|cell| blank_cell(cell)))
    }

    pub fn sorted(&self) -> Vec<&Vec<String>> {
        let mut rows: Vec<&Vec<String>> = self.rows.iter().collect();
        rows.sort();
        rows
    }
}

fn blank_cell(cell: &str) -> bool {
    matches!(cell, "" | "NULL") || cell.replace(',', ".").parse() == Ok(0.0_f64)
}

fn yearly(text: &str) -> bool {
    YEAR.as_ref().is_none_or(|year| year.is_match(text))
}

struct Paren {
    list: bool,
    plain: bool,
    trusted: bool,
    restore: Option<bool>,
}

fn place(last: &str, listed: bool) -> Place {
    match last {
        "=" | "<" | ">" | "<=" | ">=" | "<>" | "!=" | "BETWEEN" | "AND" => Place::Compare,
        "(" | "," if listed => Place::Compare,
        "LIMIT" | "OFFSET" | "TOP" | "FIRST" | "NEXT" => Place::Limit,
        "+" | "-" | "INTERVAL" => Place::Offset,
        _ => Place::Other,
    }
}

fn lex(sql: &str) -> Option<Vec<Piece>> {
    let chars: Vec<char> = sql.chars().collect();
    let mut pieces = Vec::new();
    let mut code = String::new();
    let mut last = String::new();
    let mut operator = Operator::None;
    let mut negated = false;
    let mut outer = false;
    let mut filter = false;
    let mut either = false;
    let mut between = false;
    let mut pending = None;
    let mut lists: Vec<Paren> = Vec::new();
    let mut at = 0;
    while at < chars.len() {
        let c = chars[at];
        let next = chars.get(at + 1).copied().unwrap_or(' ');
        if matches!(c, '\\' | '#' | '$' | '?' | ';') && !(c == ';' && blank(&chars[at + 1..])) {
            return None;
        }
        if c == '-' && next == '-' {
            while at < chars.len() && chars[at] != '\n' {
                at += 1;
            }
            continue;
        }
        if c == '/' && next == '*' {
            if matches!(chars.get(at + 2), Some('!' | '+')) {
                return None;
            }
            at += 2;
            while at + 1 < chars.len() && !(chars[at] == '*' && chars[at + 1] == '/') {
                at += 1;
            }
            at += 2;
            code.push(' ');
            continue;
        }
        if c == '\'' {
            if code.ends_with(|c: char| c.is_alphanumeric() || c == '_' || c == '&')
                && !matches!(last.as_str(), "DATE" | "TIMESTAMP" | "INTERVAL")
            {
                return None;
            }
            let (value, end) = quoted(&chars, at, '\'')?;
            if value.contains('\\') {
                return None;
            }
            pieces.push(Piece::Code(std::mem::take(&mut code)));
            pieces.push(Piece::Text { value, operator });
            last = "'".into();
            at = end;
            continue;
        }
        if matches!(c, '"' | '`') {
            let (value, end) = quoted(&chars, at, c)?;
            if yearly(&value) || DATED.as_ref().is_none_or(|dated| dated.is_match(&value)) {
                return None;
            }
            code.extend(&chars[at..end]);
            last = "\"".into();
            at = end;
            continue;
        }
        if c.is_ascii_digit() {
            let start = at;
            while at < chars.len() && (chars[at].is_ascii_alphanumeric() || chars[at] == '.') {
                at += 1;
            }
            pieces.push(Piece::Code(std::mem::take(&mut code)));
            let value: String = chars[start..at].iter().collect();
            let place = match place(&last, lists.last().is_some_and(|paren| paren.list)) {
                Place::Other
                    if yearly(&value)
                        || filter
                            && !matches!(value.as_str(), "0" | "1")
                            && !matches!(last.as_str(), "*" | "/" | "%")
                            && !lists.last().is_some_and(|paren| paren.plain) =>
                {
                    Place::Unclear
                }
                place => place,
            };
            pieces.push(Piece::Number {
                value,
                place,
                operator,
            });
            last = "0".into();
            continue;
        }
        if c.is_alphabetic() || matches!(c, '_' | '@' | ':') {
            let start = at;
            at += 1;
            while at < chars.len()
                && (chars[at].is_alphanumeric() || matches!(chars[at], '_' | '$'))
            {
                at += 1;
            }
            let word: String = chars[start..at].iter().collect();
            if yearly(&word) {
                return None;
            }
            code.push_str(&word);
            let before = std::mem::replace(&mut last, word.to_uppercase());
            match last.as_str() {
                "NOT" => {
                    outer = negated;
                    negated = true;
                }
                "EXCEPT" | "MINUS" | "ALL" | "ANY" | "SOME" => negated = true,
                "UNION" => either = true,
                "NULL" if before == "NOT" => negated = outer,
                "LIKE" | "ILIKE" | "IN" => {
                    operator = matching(filter && trusted(&lists), negated);
                    if before == "NOT" && last == "IN" {
                        pending = Some(outer);
                    } else if before == "NOT" {
                        negated = outer;
                    }
                }
                "BETWEEN" => {
                    operator = Operator::Range;
                    between = true;
                }
                "AND" if between => between = false,
                "OR" => {
                    either = true;
                    operator = Operator::None;
                }
                "WHERE" | "HAVING" => {
                    filter = true;
                    operator = Operator::None;
                }
                "ON" | "SELECT" | "FROM" | "GROUP" | "ORDER" | "LIMIT" | "WHEN" => {
                    filter = false;
                    operator = Operator::None;
                }
                "AND" | "THEN" | "ELSE" | "END" => operator = Operator::None,
                _ => {}
            }
            continue;
        }
        code.push(c);
        at += 1;
        if c.is_whitespace() {
            continue;
        }
        match c {
            '(' => {
                let select = chars[at..]
                    .iter()
                    .skip_while(|c| c.is_whitespace())
                    .take(6)
                    .collect::<String>()
                    .eq_ignore_ascii_case("select");
                lists.push(Paren {
                    list: last == "IN",
                    plain: matches!(
                        last.as_str(),
                        "SUBSTR" | "SUBSTRING" | "LEFT" | "RIGHT" | "ROUND" | "TRUNC" | "LPAD"
                    ),
                    trusted: !select || matches!(last.as_str(), "IN" | "=" | "FROM"),
                    restore: pending.take(),
                });
                if last != "TOP" {
                    last = "(".into();
                }
            }
            ')' => {
                if let Some(before) = lists.pop().and_then(|paren| paren.restore) {
                    negated = before;
                }
                last = ")".into();
            }
            '=' | '<' | '>' | '!' => {
                let joined = format!("{last}{c}");
                last = if matches!(joined.as_str(), "<=" | ">=" | "<>" | "!=") {
                    joined
                } else {
                    c.to_string()
                };
                operator = match last.as_str() {
                    "=" => matching(filter && trusted(&lists), negated),
                    "<>" | "!=" => Operator::Negated,
                    _ => Operator::Range,
                };
            }
            _ => last = c.to_string(),
        }
    }
    pieces.push(Piece::Code(code));
    if either {
        for piece in &mut pieces {
            if let Piece::Text { operator, .. } = piece {
                *operator = Operator::None;
            }
        }
    }
    Some(pieces)
}

fn trusted(lists: &[Paren]) -> bool {
    lists.iter().all(|paren| paren.trusted)
}

fn matching(filter: bool, negated: bool) -> Operator {
    match (filter, negated) {
        (true, false) => Operator::Match,
        (_, true) => Operator::Negated,
        _ => Operator::None,
    }
}

fn blank(rest: &[char]) -> bool {
    rest.iter().all(|c| c.is_whitespace())
}

fn quoted(chars: &[char], start: usize, quote: char) -> Option<(String, usize)> {
    let mut value = String::new();
    let mut at = start + 1;
    loop {
        let c = *chars.get(at)?;
        if c != quote {
            value.push(c);
            at += 1;
        } else if chars.get(at + 1) == Some(&quote) {
            value.push(quote);
            at += 2;
        } else {
            return Some((value, at + 1));
        }
    }
}

fn edge_date(value: &Filled, edge: Edge) -> Option<NaiveDate> {
    let Filled::Period { start, end } = value else {
        return None;
    };
    match edge {
        Edge::Start => Some(*start),
        Edge::End => Some(*end),
        Edge::Last => end.pred_opt(),
    }
}

fn date_shape(value: &Filled, literal: &str, slot: Slot) -> Option<Shape> {
    for edge in [Edge::Start, Edge::End, Edge::Last] {
        let date = edge_date(value, edge)?;
        for format in FORMATS {
            let part = matches!(*format, "%Y" | "%m" | "%-m");
            if part && edge != Edge::Start
                || *format == "%Y-%m" && matches!(slot, Slot::Day | Slot::Week | Slot::Days)
                || part && matches!(slot, Slot::Day | Slot::Week | Slot::Days | Slot::Quarter)
                || *format != "%Y" && part && slot == Slot::Year
            {
                continue;
            }
            if date.format(format).to_string() == literal {
                return Some(Shape::Date(edge, (*format).to_string()));
            }
        }
    }
    None
}

pub struct Learned {
    pub parts: Vec<Vec<Part>>,
    pub spans: Vec<Span>,
}

struct Proof {
    span: usize,
    edge: Edge,
    format: String,
    operator: Operator,
}

pub struct Traced<'a> {
    pub sql: &'a str,
    pub table: &'a Table,
}

struct Tracer<'a> {
    words: &'a [Word],
    candidates: Vec<Span>,
    used: Vec<Span>,
    counts: Vec<usize>,
    fixed: Vec<String>,
    proofs: Vec<Proof>,
    seen: &'a [String],
    today: NaiveDate,
}

impl Tracer<'_> {
    fn claim(&mut self, span: Span) -> Option<usize> {
        if let Some(index) = self.used.iter().position(|used| *used == span) {
            self.counts[index] += 1;
            return Some(index);
        }
        if self.used.iter().any(|used| used.overlaps(&span)) {
            return None;
        }
        self.used.push(span);
        self.counts.push(1);
        Some(self.used.len() - 1)
    }

    fn period(
        &mut self,
        literal: &str,
        operator: Operator,
    ) -> Result<Option<(Source, Shape)>, String> {
        let matches: Vec<(Span, Shape)> = self
            .candidates
            .iter()
            .filter(|span| !matches!(span.slot, Slot::Number | Slot::Text))
            .filter_map(|span| {
                date_shape(&span.value, literal, span.slot).map(|shape| (span.clone(), shape))
            })
            .collect();
        match matches.as_slice() {
            [] => Ok(None),
            [(span, shape)] => {
                let index = self
                    .claim(span.clone())
                    .ok_or("Zeitraum ist nicht eindeutig")?;
                if let Shape::Date(edge, format) = shape {
                    self.proofs.push(Proof {
                        span: index,
                        edge: *edge,
                        format: format.clone(),
                        operator,
                    });
                }
                Ok(Some((Source::Slot(index), shape.clone())))
            }
            _ => Err("Zeitraum ist nicht eindeutig".into()),
        }
    }

    fn number(&mut self, literal: &str) -> Result<Option<Source>, String> {
        let wanted = Filled::Number(literal.to_string());
        let matches: Vec<Span> = self
            .candidates
            .iter()
            .filter(|span| span.value == wanted)
            .cloned()
            .collect();
        match matches.as_slice() {
            [] => Ok(None),
            [span] => {
                let index = self.claim(span.clone()).ok_or("Zahl ist nicht eindeutig")?;
                Ok(Some(Source::Slot(index)))
            }
            _ => Err("Zahl kommt mehrfach in der Frage vor".into()),
        }
    }

    fn text(&mut self, core: &str, operator: Operator) -> Result<Option<(Source, Shape)>, String> {
        if core.chars().count() < 2 {
            return Ok(None);
        }
        let mut found = Vec::new();
        for start in 0..self.words.len() {
            for len in 1..=4.min(self.words.len() - start) {
                let window = &self.words[start..start + len];
                let raw = super::phrase::joined(window);
                let shape = if raw == core {
                    Shape::Plain
                } else if raw.to_lowercase() == core {
                    Shape::Lower
                } else if raw.to_uppercase() == core {
                    Shape::Upper
                } else {
                    continue;
                };
                if let Some(value) = text_value(window) {
                    found.push((
                        Span {
                            start,
                            len,
                            slot: Slot::Text,
                            value,
                        },
                        shape,
                    ));
                }
            }
        }
        match found.as_slice() {
            [] => Ok(None),
            [(span, shape)] => {
                if operator != Operator::Match {
                    return Err("Name steht nicht in einem einfachen Vergleich".into());
                }
                let index = self.claim(span.clone()).ok_or("Name ist nicht eindeutig")?;
                Ok(Some((Source::Slot(index), shape.clone())))
            }
            _ => Err("Name kommt mehrfach in der Frage vor".into()),
        }
    }

    fn earlier(&self, literal: &str, earlier: &[Traced]) -> Result<Option<Source>, String> {
        let mut found = None;
        for (step, traced) in earlier.iter().enumerate() {
            for row in &traced.table.rows {
                for (column, cell) in row.iter().enumerate() {
                    if cell != literal {
                        continue;
                    }
                    if found.is_some() || traced.table.rows.len() != 1 {
                        return Err("Wert aus einem früheren Schritt ist nicht eindeutig".into());
                    }
                    found = Some(Source::Step(step, column));
                }
            }
        }
        Ok(found)
    }

    fn explain_text(
        &mut self,
        value: &str,
        operator: Operator,
        earlier: &[Traced],
    ) -> Result<Part, String> {
        let part = |source, shape, before: &str, after: &str| Part::Value {
            source,
            shape,
            before: before.into(),
            after: after.into(),
            quoted: true,
        };
        let core = value.trim_matches(|c: char| c == '%' || c.is_whitespace());
        let at = value.find(core).unwrap_or_default();
        let (before, after) = (&value[..at], &value[at + core.len()..]);
        if let Some((source, shape)) = self.period(core, operator)? {
            return Ok(part(source, shape, before, after));
        }
        if let Some(source) = self.number(core)? {
            return Ok(part(source, Shape::Plain, before, after));
        }
        if let Some((sign, amount, unit)) = AMOUNT
            .as_ref()
            .and_then(|pattern| pattern.captures(core))
            .map(|found| {
                (
                    found[1].to_string(),
                    found[2].to_string(),
                    found[3].to_string(),
                )
            })
        {
            return Ok(match self.number(&amount)? {
                Some(source) => part(source, Shape::Plain, &sign, &unit),
                None => fixed_text(value),
            });
        }
        if let Some((source, shape)) = self.text(core, operator)? {
            return Ok(part(source, shape, before, after));
        }
        let today = Filled::Period {
            start: self.today,
            end: self.today.succ_opt().ok_or("Datum fehlt")?,
        };
        if let Some(shape) = date_shape(&today, core, Slot::Day) {
            return Ok(part(Source::Today, shape, before, after));
        }
        let digits = core.chars().any(|c| c.is_ascii_digit());
        match self.earlier(core, earlier) {
            Ok(Some(source)) => return Ok(part(source, Shape::Plain, before, after)),
            Err(error) if digits => return Err(error),
            _ => {}
        }
        if digits {
            return Err("Ein Wert der Abfrage kommt nicht aus der Frage".into());
        }
        let low = core.to_lowercase();
        let found = |cell: &String| *cell == low || low.len() > 2 && cell.contains(&low);
        if super::phrase::calendar(&low) || !low.is_empty() && self.seen.iter().any(found) {
            return Err("Ein fester Text stammt aus einem Ergebnis oder dem Kalender".into());
        }
        self.fixed.push(low);
        Ok(fixed_text(value))
    }

    fn explain_number(
        &mut self,
        value: &str,
        place: Place,
        operator: Operator,
        earlier: &[Traced],
    ) -> Result<Part, String> {
        let part = |source, shape| Part::Value {
            source,
            shape,
            before: String::new(),
            after: String::new(),
            quoted: false,
        };
        if place == Place::Unclear {
            return Err("Eine Zahl der Abfrage kommt nicht aus der Frage".into());
        }
        if place == Place::Other {
            return Ok(Part::Sql(value.into()));
        }
        if place == Place::Compare {
            if let Some((source, shape)) = self.period(value, operator)? {
                return Ok(part(source, shape));
            }
        }
        if let Some(source) = self.number(value)? {
            return Ok(part(source, Shape::Plain));
        }
        if place != Place::Compare {
            return Ok(Part::Sql(value.into()));
        }
        if let Some(source) = self.earlier(value, earlier)? {
            return Ok(part(source, Shape::Plain));
        }
        if matches!(value, "0" | "1") && !self.seen.iter().any(|cell| cell == value) {
            return Ok(Part::Sql(value.into()));
        }
        Err("Eine Zahl der Abfrage kommt nicht aus der Frage".into())
    }

    fn step(&mut self, sql: &str, earlier: &[Traced]) -> Result<Vec<Part>, String> {
        let mut parts: Vec<Part> = Vec::new();
        for piece in lex(sql).ok_or("Schreibweise der Abfrage wird nicht unterstützt")? {
            let part = match piece {
                Piece::Code(code) => Part::Sql(code),
                Piece::Text { value, operator } => self.explain_text(&value, operator, earlier)?,
                Piece::Number {
                    value,
                    place,
                    operator,
                } => self.explain_number(&value, place, operator, earlier)?,
            };
            match (parts.last_mut(), part) {
                (Some(Part::Sql(text)), Part::Sql(more)) => text.push_str(&more),
                (_, part) => parts.push(part),
            }
        }
        if let Some(Part::Sql(text)) = parts.last_mut() {
            text.truncate(
                text.trim_end_matches(|c: char| c == ';' || c.is_whitespace())
                    .len(),
            );
        }
        Ok(parts)
    }
}

fn bounded(slot: Slot, open: bool, proofs: &[&Proof]) -> bool {
    let has = |formats: &[&str], operator: Operator| {
        proofs
            .iter()
            .any(|proof| proof.operator == operator && formats.contains(&proof.format.as_str()))
    };
    let full = |edge: &[Edge]| {
        proofs.iter().any(|proof| {
            proof.operator == Operator::Range
                && edge.contains(&proof.edge)
                && proof.format.contains("%d")
        })
    };
    let exact = match slot {
        Slot::Year => has(&["%Y"], Operator::Match),
        Slot::Month => {
            has(&["%Y-%m"], Operator::Match)
                || has(&["%Y"], Operator::Match) && has(&["%m", "%-m"], Operator::Match)
        }
        Slot::Day => proofs
            .iter()
            .any(|proof| proof.operator == Operator::Match && proof.format.contains("%d")),
        _ => false,
    };
    let start = full(&[Edge::Start]);
    let end = full(&[Edge::End, Edge::Last]);
    exact || start && end || open && (start || end) || slot == Slot::Days && start
}

fn fixed_text(value: &str) -> Part {
    Part::Sql(format!("'{}'", value.replace('\'', "''")))
}

pub fn trace(
    words: &[Word],
    candidates: Vec<Span>,
    steps: &[Traced],
    seen: &[String],
    today: NaiveDate,
) -> Result<Learned, String> {
    let mut tracer = Tracer {
        words,
        candidates,
        used: Vec::new(),
        counts: Vec::new(),
        fixed: Vec::new(),
        proofs: Vec::new(),
        seen,
        today,
    };
    let mut parts = Vec::new();
    for (index, traced) in steps.iter().enumerate() {
        parts.push(tracer.step(traced.sql, &steps[..index])?);
    }
    let code = parts
        .iter()
        .flatten()
        .filter_map(|part| match part {
            Part::Sql(sql) => Some(sql.to_lowercase()),
            Part::Value { .. } => None,
        })
        .collect::<Vec<_>>()
        .join(" ");
    for (index, (span, count)) in tracer.used.iter().zip(&tracer.counts).enumerate() {
        if matches!(span.value, Filled::Period { .. }) {
            let open = span.start > 0 && super::phrase::opens(&words[span.start - 1].low);
            let proofs: Vec<&Proof> = tracer
                .proofs
                .iter()
                .filter(|proof| proof.span == index)
                .collect();
            if !bounded(span.slot, open, &proofs) {
                return Err("Der Zeitraum ist in der Abfrage nicht begrenzt".into());
            }
        }
        if super::phrase::mentioned(span, words, &code) {
            return Err("Ein Wert der Frage steht fest in der Abfrage".into());
        }
        if span.slot == Slot::Number && *count > 1 {
            return Err("Eine Zahl steht mehrfach in der Abfrage".into());
        }
        if let Filled::Text(value) = &span.value {
            let value = value.to_lowercase();
            if tracer.fixed.iter().any(|fixed| fixed.contains(&value)) {
                return Err("Ein fester Text enthält den gesuchten Namen".into());
            }
        }
    }
    let clock = steps.iter().any(|traced| {
        let sql = traced.sql.to_lowercase();
        sql.split(|c: char| !c.is_alphanumeric() && c != '_')
            .any(|word| NOW.contains(&word))
    });
    for span in &tracer.candidates {
        if tracer.used.iter().any(|used| used.overlaps(span)) {
            continue;
        }
        let relative = !matches!(span.slot, Slot::Number)
            && !words[span.start..span.start + span.len]
                .iter()
                .any(|word| word.raw.chars().any(|c| c.is_ascii_digit()));
        if !relative || !clock {
            return Err("Ein Wert der Frage kommt in der Abfrage nicht vor".into());
        }
    }
    Ok(Learned {
        parts,
        spans: tracer.used,
    })
}

pub fn row_limit(parts: &[Part], filled: &[Filled]) -> Option<u64> {
    parts.windows(2).find_map(|pair| match pair {
        [Part::Sql(sql), Part::Value {
            source: Source::Slot(index),
            quoted: false,
            ..
        }] => {
            let sql = sql.trim_end().to_ascii_uppercase();
            let limits = ["LIMIT", "TOP", "TOP (", "FIRST", "NEXT"];
            match filled.get(*index) {
                Some(Filled::Number(value)) if limits.iter().any(|word| sql.ends_with(word)) => {
                    value.parse().ok()
                }
                _ => None,
            }
        }
        _ => None,
    })
}

pub struct Rendered {
    pub shown: String,
    pub bound: Option<(String, Vec<String>)>,
}

fn value_of(
    source: Source,
    shape: &Shape,
    filled: &[Filled],
    results: &[Table],
    today: NaiveDate,
) -> Result<String, String> {
    let missing = || "Wert fehlt".to_string();
    let filled = match source {
        Source::Slot(index) => filled.get(index).cloned().ok_or_else(missing)?,
        Source::Today => Filled::Period {
            start: today,
            end: today
                .checked_add_signed(Duration::days(1))
                .ok_or_else(missing)?,
        },
        Source::Step(step, column) => {
            let table = results.get(step).ok_or_else(missing)?;
            let [row] = table.rows.as_slice() else {
                return Err("Ein Zwischenschritt ist nicht eindeutig".into());
            };
            Filled::Text(row.get(column).cloned().ok_or_else(missing)?)
        }
    };
    Ok(match (shape, &filled) {
        (Shape::Date(edge, format), value) => edge_date(value, *edge)
            .ok_or_else(missing)?
            .format(format)
            .to_string(),
        (_, Filled::Period { .. }) => return Err(missing()),
        (Shape::Plain, Filled::Text(text) | Filled::Number(text)) => text.clone(),
        (Shape::Lower, Filled::Text(text) | Filled::Number(text)) => text.to_lowercase(),
        (Shape::Upper, Filled::Text(text) | Filled::Number(text)) => text.to_uppercase(),
    })
}

fn placeholder(
    kind: DatabaseKind,
    sql: &mut String,
    index: usize,
    quoted: bool,
    format: Option<&str>,
) {
    let word = sql
        .trim_end()
        .rsplit(|c: char| !c.is_alphanumeric() && c != '_')
        .next()
        .unwrap_or("")
        .to_ascii_uppercase();
    let typed = quoted && matches!(word.as_str(), "DATE" | "TIMESTAMP" | "INTERVAL");
    if typed {
        sql.truncate(sql.trim_end().len() - word.len());
    }
    let mark = format!("${index}");
    sql.push_str(&match (kind, typed, quoted) {
        (DatabaseKind::Oracle, true, _) if word == "INTERVAL" => format!("INTERVAL {mark}"),
        (DatabaseKind::Oracle, true, _) if format.is_some_and(|format| format.len() > 8) => {
            format!("TO_TIMESTAMP({mark}, 'YYYY-MM-DD HH24:MI:SS')")
        }
        (DatabaseKind::Oracle, true, _) => format!("TO_DATE({mark}, 'YYYY-MM-DD')"),
        (DatabaseKind::Oracle, _, false) => format!("TO_NUMBER({mark})"),
        (_, true, _) => format!("CAST({mark} AS {})", word.to_ascii_lowercase()),
        (_, _, false) if sql.trim_end().ends_with(['+', '-']) => {
            format!("CAST({mark} AS integer)")
        }
        (_, _, false) => format!("CAST({mark} AS bigint)"),
        _ => mark,
    });
}

pub fn render(
    kind: DatabaseKind,
    parts: &[Part],
    filled: &[Filled],
    results: &[Table],
    today: NaiveDate,
) -> Result<Rendered, String> {
    let binds = matches!(kind, DatabaseKind::Postgres | DatabaseKind::Oracle);
    let mut shown = String::new();
    let mut bound = String::new();
    let mut values = Vec::new();
    for part in parts {
        match part {
            Part::Sql(sql) => {
                shown.push_str(sql);
                bound.push_str(sql);
            }
            Part::Value {
                source,
                shape,
                before,
                after,
                quoted,
            } => {
                let value = value_of(*source, shape, filled, results, today)?;
                let wild = before.contains('%') || after.contains('%');
                let dated = matches!(shape, Shape::Date(..));
                if !dated && !safe_text(&value)
                    || wild && value.contains('_')
                    || !quoted
                        && (value.is_empty() || !value.bytes().all(|byte| byte.is_ascii_digit()))
                {
                    return Err("Wert enthält Zeichen, die nicht erlaubt sind".into());
                }
                let value = format!("{before}{value}{after}");
                if *quoted {
                    shown.push_str(&format!("'{value}'"));
                } else {
                    shown.push_str(&value);
                }
                values.push(value);
                placeholder(
                    kind,
                    &mut bound,
                    values.len(),
                    *quoted,
                    match shape {
                        Shape::Date(_, format) => Some(format),
                        _ => None,
                    },
                );
            }
        }
    }
    Ok(Rendered {
        shown,
        bound: (binds && !values.is_empty()).then_some((bound, values)),
    })
}

pub fn tables(sql: &str) -> Vec<String> {
    let words: Vec<&str> = sql
        .split(|c: char| c.is_whitespace() || matches!(c, '(' | ')' | ','))
        .filter(|word| !word.is_empty())
        .collect();
    words
        .windows(2)
        .filter(|pair| ["from", "join"].contains(&pair[0].to_ascii_lowercase().as_str()))
        .map(|pair| pair[1].replace(['"', '`'], ""))
        .filter(|name| !name.eq_ignore_ascii_case("select"))
        .collect()
}

pub fn outline(parts: &[Part], names: &[String]) -> String {
    parts
        .iter()
        .map(|part| match part {
            Part::Sql(sql) => sql.clone(),
            Part::Value {
                source,
                shape,
                before,
                after,
                quoted,
            } => {
                let name = match source {
                    Source::Slot(index) => names.get(*index).cloned().unwrap_or_default(),
                    Source::Step(step, column) => {
                        format!("Schritt {}, Spalte {}", step + 1, column + 1)
                    }
                    Source::Today => "Heute".into(),
                };
                let name = match shape {
                    Shape::Date(Edge::Start, _) => format!("{name}: Beginn"),
                    Shape::Date(Edge::End, _) => format!("{name}: Tag nach Ende"),
                    Shape::Date(Edge::Last, _) => format!("{name}: letzter Tag"),
                    _ => name,
                };
                let quote = if *quoted { "'" } else { "" };
                format!("{quote}{before}{{{name}}}{after}{quote}")
            }
        })
        .collect()
}

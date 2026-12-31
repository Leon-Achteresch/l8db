use chrono::{Datelike, Duration, Months, NaiveDate};
use serde::{Deserialize, Serialize};

pub const SAMPLE: &str = "Muster";
const MAX_TEXT_WORDS: usize = 4;
const MAX_VALUE_CHARS: usize = 80;
const BLOCKED: &[&str] = &[
    "nicht",
    "kein",
    "keine",
    "keinen",
    "keinem",
    "keiner",
    "ohne",
    "außer",
    "ausser",
    "nur",
    "und",
    "oder",
    "sowie",
    "statt",
    "mehr",
    "weniger",
    "mindestens",
    "höchstens",
    "maximal",
    "minimal",
    "als",
    "wie",
    "über",
    "unter",
    "vor",
    "nach",
    "seit",
    "bis",
    "ab",
    "zwischen",
    "während",
    "heute",
    "gestern",
    "morgen",
    "letzte",
    "letzten",
    "letzter",
    "letztes",
    "letztem",
    "diese",
    "diesen",
    "dieser",
    "dieses",
    "diesem",
    "jede",
    "jeden",
    "jeder",
    "jedes",
    "alle",
    "allen",
    "aller",
    "pro",
    "je",
    "im",
    "in",
    "am",
    "mit",
    "davon",
    "not",
    "no",
    "without",
    "except",
    "only",
    "and",
    "or",
    "more",
    "less",
    "than",
    "least",
    "most",
    "over",
    "under",
    "above",
    "below",
    "before",
    "after",
    "since",
    "until",
    "between",
    "during",
    "today",
    "yesterday",
    "last",
    "this",
    "every",
    "each",
    "all",
    "per",
    "with",
];

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Slot {
    Text,
    Number,
    Day,
    Week,
    Month,
    Quarter,
    Year,
    Days,
}

#[derive(Clone, Debug, PartialEq)]
pub enum Filled {
    Text(String),
    Number(String),
    Period { start: NaiveDate, end: NaiveDate },
}

#[derive(Clone, Debug, PartialEq)]
pub struct Span {
    pub start: usize,
    pub len: usize,
    pub slot: Slot,
    pub value: Filled,
}

impl Span {
    pub fn overlaps(&self, other: &Span) -> bool {
        self.start < other.start + other.len && other.start < self.start + self.len
    }
}

pub struct Word {
    pub raw: String,
    pub low: String,
}

pub fn words(question: &str) -> Vec<Word> {
    question
        .split_whitespace()
        .map(|word| {
            word.trim_matches(|c: char| {
                matches!(
                    c,
                    '?' | '!'
                        | '.'
                        | ','
                        | ';'
                        | ':'
                        | '"'
                        | '\''
                        | '„'
                        | '“'
                        | '”'
                        | '‚'
                        | '‘'
                        | '’'
                        | '»'
                        | '«'
                )
            })
        })
        .filter(|word| !word.is_empty())
        .map(|word| Word {
            raw: word.to_string(),
            low: word.to_lowercase(),
        })
        .collect()
}

pub fn joined(words: &[Word]) -> String {
    words
        .iter()
        .map(|word| word.raw.as_str())
        .collect::<Vec<_>>()
        .join(" ")
}

pub fn safe_text(value: &str) -> bool {
    !value.is_empty()
        && value.chars().count() <= MAX_VALUE_CHARS
        && !value.contains("--")
        && value
            .chars()
            .all(|c| c.is_alphanumeric() || " .-_/&+@".contains(c))
}

pub fn text_value(words: &[Word]) -> Option<Filled> {
    if words.is_empty()
        || words.len() > MAX_TEXT_WORDS
        || words.len() > 1 && words.iter().any(|word| year(&word.low).is_some())
        || words
            .iter()
            .any(|word| BLOCKED.contains(&word.low.as_str()))
    {
        return None;
    }
    let value = joined(words);
    safe_text(&value).then_some(Filled::Text(value))
}

fn number(word: &Word) -> Option<Filled> {
    (word.raw.len() <= 15 && word.raw.bytes().all(|byte| byte.is_ascii_digit()))
        .then(|| Filled::Number(word.raw.clone()))
}

fn year(word: &str) -> Option<i32> {
    (word.len() == 4 && word.bytes().all(|byte| byte.is_ascii_digit()))
        .then(|| word.parse().ok())
        .flatten()
        .filter(|year| (1900..2100).contains(year))
}

fn month(word: &str) -> Option<u32> {
    Some(match word {
        "januar" | "jänner" | "january" => 1,
        "februar" | "february" => 2,
        "märz" | "maerz" | "march" => 3,
        "april" => 4,
        "mai" | "may" => 5,
        "juni" | "june" => 6,
        "juli" | "july" => 7,
        "august" => 8,
        "september" => 9,
        "oktober" | "october" => 10,
        "november" => 11,
        "dezember" | "december" => 12,
        _ => return None,
    })
}

pub fn calendar(word: &str) -> bool {
    const DAYS: &[&str] = &[
        "montag",
        "dienstag",
        "mittwoch",
        "donnerstag",
        "freitag",
        "samstag",
        "sonnabend",
        "sonntag",
        "monday",
        "tuesday",
        "wednesday",
        "thursday",
        "friday",
        "saturday",
        "sunday",
        "mon",
        "tue",
        "wed",
        "thu",
        "fri",
        "sat",
        "sun",
        "jan",
        "feb",
        "mar",
        "mrz",
        "apr",
        "jun",
        "jul",
        "aug",
        "sep",
        "oct",
        "okt",
        "nov",
        "dec",
        "dez",
    ];
    month(word).is_some() || DAYS.contains(&word)
}

pub fn opens(word: &str) -> bool {
    [
        "seit", "ab", "bis", "vor", "nach", "since", "from", "until", "before", "after",
    ]
    .contains(&word)
}

pub fn mentioned(span: &Span, words: &[Word], code: &str) -> bool {
    let used = &words[span.start..span.start + span.len];
    match &span.value {
        Filled::Text(value) => code.contains(&value.to_lowercase()),
        Filled::Number(_) => false,
        Filled::Period { .. } => used.iter().any(|word| {
            month(&word.low).is_some()
                && (code.contains(&word.low) || code.contains(&word.low.replace('ä', "ae")))
        }),
    }
}

fn span_of(start: NaiveDate, slot: Slot) -> Option<Filled> {
    let end = match slot {
        Slot::Day => start.succ_opt(),
        Slot::Week => start.checked_add_signed(Duration::days(7)),
        Slot::Month => start.checked_add_months(Months::new(1)),
        Slot::Quarter => start.checked_add_months(Months::new(3)),
        Slot::Year => start.checked_add_months(Months::new(12)),
        Slot::Text | Slot::Number | Slot::Days => None,
    }?;
    Some(Filled::Period { start, end })
}

fn start_of(day: NaiveDate, slot: Slot) -> Option<NaiveDate> {
    match slot {
        Slot::Week => day.checked_sub_signed(Duration::days(i64::from(
            day.weekday().num_days_from_monday(),
        ))),
        Slot::Month => day.with_day(1),
        Slot::Quarter => NaiveDate::from_ymd_opt(day.year(), (day.month0() / 3) * 3 + 1, 1),
        Slot::Year => NaiveDate::from_ymd_opt(day.year(), 1, 1),
        _ => Some(day),
    }
}

fn unit(word: &str) -> Option<Slot> {
    Some(match word {
        "woche" | "week" => Slot::Week,
        "monat" | "monats" | "month" => Slot::Month,
        "quartal" | "quartals" | "quarter" => Slot::Quarter,
        "jahr" | "jahres" | "year" => Slot::Year,
        _ => return None,
    })
}

fn previous(word: &str) -> bool {
    [
        "letzte",
        "letzten",
        "letzter",
        "letztes",
        "letztem",
        "vorige",
        "vorigen",
        "voriges",
        "vergangene",
        "vergangenen",
        "vergangenes",
        "last",
        "previous",
    ]
    .contains(&word)
}

fn current(word: &str) -> bool {
    [
        "diese",
        "diesen",
        "dieser",
        "dieses",
        "diesem",
        "aktuelle",
        "aktuellen",
        "aktuelles",
        "laufenden",
        "this",
        "current",
    ]
    .contains(&word)
}

fn single(word: &str, today: NaiveDate) -> Option<(Slot, Filled)> {
    let day = match word {
        "heute" | "today" => Some(today),
        "gestern" | "yesterday" => today.pred_opt(),
        _ if word.len() >= 8 => NaiveDate::parse_from_str(word, "%Y-%m-%d")
            .or_else(|_| NaiveDate::parse_from_str(word, "%d.%m.%Y"))
            .ok()
            .filter(|date| (1900..2100).contains(&date.year())),
        _ => None,
    };
    if let Some(day) = day {
        return span_of(day, Slot::Day).map(|value| (Slot::Day, value));
    }
    if let Some(year) = year(word) {
        let start = NaiveDate::from_ymd_opt(year, 1, 1)?;
        return span_of(start, Slot::Year).map(|value| (Slot::Year, value));
    }
    let (first, second) = word.split_once(['.', '/', '-'])?;
    let (first, second) = if first.len() == 4 {
        (second, first)
    } else {
        (first, second)
    };
    let start = NaiveDate::from_ymd_opt(year(second)?, first.parse().ok()?, 1)?;
    span_of(start, Slot::Month).map(|value| (Slot::Month, value))
}

fn double(first: &str, second: &str, today: NaiveDate) -> Option<(Slot, Filled)> {
    if let (Some(month), Some(year)) = (month(first), year(second)) {
        let start = NaiveDate::from_ymd_opt(year, month, 1)?;
        return span_of(start, Slot::Month).map(|value| (Slot::Month, value));
    }
    if let (Some(quarter), Some(year)) = (
        first
            .strip_prefix('q')
            .and_then(|digit| digit.parse::<u32>().ok())
            .filter(|quarter| (1..=4).contains(quarter)),
        year(second),
    ) {
        let start = NaiveDate::from_ymd_opt(year, quarter * 3 - 2, 1)?;
        return span_of(start, Slot::Quarter).map(|value| (Slot::Quarter, value));
    }
    let slot = unit(second)?;
    let this = start_of(today, slot)?;
    let start = if current(first) {
        this
    } else if previous(first) {
        start_of(this.pred_opt()?, slot)?
    } else {
        return None;
    };
    span_of(start, slot).map(|value| (slot, value))
}

fn last_days(words: &[Word], today: NaiveDate) -> Option<Filled> {
    if !previous(&words[0].low) || !["tage", "tagen", "days"].contains(&words[2].low.as_str()) {
        return None;
    }
    let days: i64 = words[1]
        .low
        .parse()
        .ok()
        .filter(|days| (1..=3_660).contains(days))?;
    Some(Filled::Period {
        start: today.checked_sub_signed(Duration::days(days))?,
        end: today.succ_opt()?,
    })
}

pub fn spans(words: &[Word], today: NaiveDate) -> Vec<Span> {
    let mut found: Vec<Span> = Vec::new();
    for start in 0..words.len() {
        let mut add = |len, slot, value| {
            found.push(Span {
                start,
                len,
                slot,
                value,
            });
        };
        if let Some(value) = words
            .get(start..start + 3)
            .and_then(|window| last_days(window, today))
        {
            add(3, Slot::Days, value);
        }
        if let Some((slot, value)) = words
            .get(start + 1)
            .and_then(|next| double(&words[start].low, &next.low, today))
        {
            add(2, slot, value);
        }
        if let Some((slot, value)) = single(&words[start].low, today) {
            add(1, slot, value);
        } else if let Some(value) = number(&words[start]) {
            add(1, Slot::Number, value);
        }
    }
    let covered: Vec<bool> = found
        .iter()
        .map(|span| {
            span.slot != Slot::Number
                && found
                    .iter()
                    .any(|other| other.len > span.len && other.overlaps(span))
        })
        .collect();
    let mut covered = covered.iter();
    found.retain(|_| !covered.next().copied().unwrap_or_default());
    found
}

pub fn fill(slot: Slot, words: &[Word], today: NaiveDate) -> Option<Filled> {
    match (slot, words) {
        (Slot::Text, words) => text_value(words),
        (Slot::Number, [word]) => number(word),
        (Slot::Number, _) => None,
        (Slot::Days, words) => (words.len() == 3)
            .then(|| last_days(words, today))
            .flatten(),
        (slot, [word]) => single(&word.low, today)
            .filter(|(found, _)| *found == slot)
            .map(|(_, value)| value),
        (slot, [first, second]) => double(&first.low, &second.low, today)
            .filter(|(found, _)| *found == slot)
            .map(|(_, value)| value),
        _ => None,
    }
}

pub fn sample(slot: Slot, asked: &[Word], today: NaiveDate) -> String {
    let period = spans(asked, today)
        .into_iter()
        .find(|span| span.slot == slot && !matches!(slot, Slot::Text | Slot::Number));
    if let Some(span) = period {
        return joined(&asked[span.start..span.start + span.len]);
    }
    match slot {
        Slot::Text => SAMPLE.into(),
        Slot::Number => "10".into(),
        Slot::Day => today.format("%Y-%m-%d").to_string(),
        Slot::Week => "diese Woche".into(),
        Slot::Month => today.format("%m/%Y").to_string(),
        Slot::Quarter => format!("Q{} {}", today.month0() / 3 + 1, today.year()),
        Slot::Year => today.year().to_string(),
        Slot::Days => "letzten 30 Tage".into(),
    }
}

pub fn widths(slot: Slot) -> std::ops::RangeInclusive<usize> {
    match slot {
        Slot::Text => 1..=MAX_TEXT_WORDS,
        Slot::Number => 1..=1,
        Slot::Days => 3..=3,
        _ => 1..=2,
    }
}

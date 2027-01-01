//! What a property can hold (issue #155), and when it is hidden (issue #156).

use crate::Value;

/// When the properties panel leaves a property out, in every note.
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum PropertyHiding {
    Always,
    /// While it has no value, an empty text or an empty list.
    Empty,
}

impl PropertyHiding {
    /// As it is written in the vault.
    pub(crate) fn name(self) -> &'static str {
        match self {
            Self::Always => "always",
            Self::Empty => "empty",
        }
    }

    pub(crate) fn from_name(name: &str) -> Option<Self> {
        [Self::Always, Self::Empty]
            .into_iter()
            .find(|one| one.name() == name)
    }
}

/// The type of a property key, which is the same in the whole vault.
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum PropertyType {
    Text,
    List,
    DateTime,
    Date,
    Number,
    Checkbox,
}

impl PropertyType {
    /// Each type, one that can hold what others do before them: between two that
    /// as many notes use, the first is the key's.
    pub(crate) const ALL: [Self; 6] = [
        Self::Text,
        Self::List,
        Self::DateTime,
        Self::Date,
        Self::Number,
        Self::Checkbox,
    ];

    /// As it is written in the vault.
    pub(crate) fn name(self) -> &'static str {
        match self {
            Self::Text => "text",
            Self::List => "list",
            Self::DateTime => "datetime",
            Self::Date => "date",
            Self::Number => "number",
            Self::Checkbox => "checkbox",
        }
    }

    pub(crate) fn from_name(name: &str) -> Option<Self> {
        Self::ALL.into_iter().find(|one| one.name() == name)
    }

    /// The type of `value`; none for one that is empty or nested.
    pub(crate) fn of(value: &Value) -> Option<Self> {
        match value {
            Value::Null | Value::Map(_) => None,
            Value::Bool(_) => Some(Self::Checkbox),
            Value::Integer(_) | Value::Float(_) => Some(Self::Number),
            Value::List(items) => items
                .iter()
                .all(|item| !matches!(item, Value::List(_) | Value::Map(_)))
                .then_some(Self::List),
            Value::String(text) if text.trim().is_empty() => None,
            Value::String(text) => Some(if is_day(text) {
                Self::Date
            } else if text
                .split_once('T')
                .is_some_and(|(day, time)| is_day(day) && is_time(time))
            {
                Self::DateTime
            } else {
                Self::Text
            }),
        }
    }
}

/// `text` as numbers of two digits parted by `by`, the first of `first` digits.
fn numbers(text: &str, by: char, first: usize) -> Option<Vec<u32>> {
    text.split(by)
        .enumerate()
        .map(|(at, part)| {
            let digits = if at == 0 { first } else { 2 };
            (part.len() == digits && part.bytes().all(|byte| byte.is_ascii_digit()))
                .then(|| part.parse().ok())?
        })
        .collect()
}

/// Whether `text` is a day that exists, `2026-12-30`. `readIsoDate` of the app
/// takes the same.
fn is_day(text: &str) -> bool {
    let Some(&[year, month, day]) = numbers(text, '-', 4).as_deref() else {
        return false;
    };
    let leap = year % 4 == 0 && (year % 100 != 0 || year % 400 == 0);
    let days = match month {
        2 if leap => 29,
        2 => 28,
        4 | 6 | 9 | 11 => 30,
        1..=12 => 31,
        _ => return false,
    };
    (1..=days).contains(&day)
}

/// Whether `text` is a time in no time zone, `14:30` or `14:30:15`.
fn is_time(text: &str) -> bool {
    match numbers(text, ':', 2).as_deref() {
        Some([hour, minute]) => *hour < 24 && *minute < 60,
        Some([hour, minute, second]) => *hour < 24 && *minute < 60 && *second < 60,
        _ => false,
    }
}

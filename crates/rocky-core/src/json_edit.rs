//! Changing one entry of a JSON object in its text, so that the rest of the
//! file stays as the user wrote it.

use std::borrow::Cow;
use std::ops::Range;

use serde::Deserialize;
use serde::de::{Deserializer, MapAccess, Visitor};
use serde_json::value::RawValue;

/// The entries of a JSON object, in order, each key and value as written.
pub(crate) struct Entries<'a>(pub Vec<(&'a RawValue, &'a RawValue)>);

impl<'de> Deserialize<'de> for Entries<'de> {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        struct EntriesVisitor;

        impl<'de> Visitor<'de> for EntriesVisitor {
            type Value = Entries<'de>;

            fn expecting(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
                f.write_str("a JSON object")
            }

            fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<Entries<'de>, A::Error> {
                let mut entries = Vec::new();
                while let Some(entry) = map.next_entry()? {
                    entries.push(entry);
                }
                Ok(Entries(entries))
            }
        }

        deserializer.deserialize_map(EntriesVisitor)
    }
}

impl<'a> Entries<'a> {
    /// Where the value of `key` is among them: the last one, as JSON has it.
    pub fn position(&self, key: &str) -> Option<usize> {
        self.0.iter().rposition(|(name, _)| is_string(name, key))
    }

    pub fn get(&self, key: &str) -> Option<&'a RawValue> {
        self.position(key).map(|at| self.0[at].1)
    }
}

pub(crate) fn is_string(raw: &RawValue, text: &str) -> bool {
    serde_json::from_str::<Cow<str>>(raw.get()).is_ok_and(|read| read == text)
}

/// Where `raw`, which was read from `text`, is in it.
pub(crate) fn place(text: &str, raw: &RawValue) -> Range<usize> {
    let start = raw.get().as_ptr() as usize - text.as_ptr() as usize;
    start..start + raw.get().len()
}

/// `object`, the text of a JSON object, with `value` (JSON too) as the value of
/// `key`: in the place of the one there was, or else after all others, on a line
/// of its own if they are. None takes the entry out.
pub(crate) fn with_entry(
    object: &str,
    key: &str,
    value: Option<&str>,
) -> serde_json::Result<String> {
    let entries: Entries = serde_json::from_str(object)?;
    let at = |raw: &RawValue| place(object, raw);
    let replaced =
        |range: Range<usize>, by: &str| [&object[..range.start], by, &object[range.end..]].concat();
    let position = entries.position(key);
    let entries = &entries.0;
    let Some(value) = value else {
        let Some(position) = position else {
            return Ok(object.to_owned());
        };
        let (name, old) = entries[position];
        let gone = match (entries.get(position + 1), position.checked_sub(1)) {
            (Some((next, _)), _) => at(name).start..at(next).start,
            (None, Some(before)) => at(entries[before].1).end..at(old).end,
            (None, None) => inside(object),
        };
        // It may be there more than once.
        return with_entry(&replaced(gone, ""), key, None);
    };
    if let Some(position) = position {
        return Ok(replaced(at(entries[position].1), value));
    }
    let key = serde_json::to_string(key)?;
    Ok(match entries.last() {
        Some((name, last)) => {
            let before = &object[..at(name).start];
            let margin = &before[before.trim_end().len()..];
            let end = at(last).end;
            replaced(end..end, &format!(",{margin}{key}: {value}"))
        }
        None => replaced(inside(object), &format!("\n  {key}: {value}\n")),
    })
}

/// What is between the braces of `object`, or the brackets of a list.
fn inside(object: &str) -> Range<usize> {
    let start = object.len() - object.trim_start().len() + 1;
    start..object.trim_end().len() - 1
}

/// The values in `list`, the text of a JSON list, each as written.
pub(crate) fn elements(list: &str) -> serde_json::Result<Vec<&RawValue>> {
    serde_json::from_str(list)
}

/// `list`, the text of a JSON list, with `value` (JSON too) in the place of the
/// one at `position`, or without that one.
pub(crate) fn with_element(
    list: &str,
    position: usize,
    value: Option<&str>,
) -> serde_json::Result<String> {
    let all = elements(list)?;
    let at = |position: usize| place(list, all[position]);
    let gone = match (value, position + 1 < all.len(), position.checked_sub(1)) {
        (Some(_), ..) => at(position),
        (None, true, _) => at(position).start..at(position + 1).start,
        (None, false, Some(before)) => at(before).end..at(position).end,
        (None, false, None) => inside(list),
    };
    Ok([&list[..gone.start], value.unwrap_or(""), &list[gone.end..]].concat())
}

/// The space in a JSON list: before each value, and before the closing bracket.
pub(crate) struct Margins {
    value: String,
    end: String,
}

impl Margins {
    /// Those of a new list among `entries`, those of the object `text`: a line
    /// for each value, further in than the entries, if those have lines.
    pub fn in_object(entries: &Entries, text: &str) -> Self {
        let end = match entries.0.first() {
            Some((name, _)) => {
                let before = &text[..place(text, name).start];
                before[before.trim_end().len()..].to_owned()
            }
            None => "\n  ".to_owned(),
        };
        let Some(line) = end.rfind('\n') else {
            return Self {
                value: " ".to_owned(),
                end: " ".to_owned(),
            };
        };
        // The entries are one step in, in an object that is in nothing.
        let step = &end[line + 1..];
        let step = if step.is_empty() { "  " } else { step };
        Self {
            value: format!("{end}{step}"),
            end,
        }
    }

    /// Those of `list`, if it has anything in it.
    fn of(list: &str) -> serde_json::Result<Option<Self>> {
        let all = elements(list)?;
        let (Some(first), Some(last)) = (all.first(), all.last()) else {
            return Ok(None);
        };
        let inside = inside(list);
        Ok(Some(Self {
            value: list[inside.start..place(list, first).start].to_owned(),
            end: list[place(list, last).end..inside.end].to_owned(),
        }))
    }
}

/// `values`, each JSON, as a list spaced as `list` is, or else by `margins`.
pub(crate) fn with_elements(
    list: Option<&str>,
    values: &[String],
    margins: impl FnOnce() -> Margins,
) -> serde_json::Result<String> {
    let known = list.map(Margins::of).transpose()?.flatten();
    let Margins { value, end } = known.unwrap_or_else(margins);
    let between = format!(",{value}");
    Ok(format!("[{value}{}{end}]", values.join(&between)))
}

/// `list`, the text of a JSON list, with `value` (JSON too) after the others.
/// Without a list, or anything in it, it is spaced by `margins`.
pub(crate) fn with_added(
    list: Option<&str>,
    value: &str,
    margins: impl FnOnce() -> Margins,
) -> serde_json::Result<String> {
    let last = match list {
        Some(list) => elements(list)?.last().map(|last| (list, place(list, last))),
        None => None,
    };
    let Some((list, last)) = last else {
        return with_elements(None, &[value.to_owned()], margins);
    };
    let before = &list[..last.start];
    let margin = &before[before.trim_end().len()..];
    Ok(format!(
        "{},{margin}{value}{}",
        &list[..last.end],
        &list[last.end..]
    ))
}

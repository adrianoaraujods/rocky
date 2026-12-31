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

/// What is between the braces of `object`.
fn inside(object: &str) -> Range<usize> {
    let start = object.len() - object.trim_start().len() + 1;
    start..object.trim_end().len() - 1
}

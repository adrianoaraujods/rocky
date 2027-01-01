//! A template in a note that is being edited: its text goes in at the cursor,
//! and its properties are merged with the note's.

use std::ops::Range;

use serde::{Deserialize, Serialize};

use super::{Filled, Format, TemplateValues, format_of, is_obsidian_drawing, line_number, note};
use super::{read, units};
use crate::markdown::with_line_feeds;
use crate::properties::{HeaderFormat, NoteHeader, Properties, Value, header_span, line_break};
use crate::yaml_edit::same;
use crate::{Error, Result, VaultPath};

/// A note as its editor has it. Places are in UTF-16 units, as in JavaScript.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
pub struct NoteInEditor {
    /// Its file's name without the extension, its title when it has no other.
    pub name: String,
    pub text: String,
    /// Where the selected text starts and ends: both the cursor when there is
    /// none.
    pub from: usize,
    pub to: usize,
}

/// What puts a template in a [`NoteInEditor`].
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct TemplateInsertion {
    /// In order, none over another, and all with places of the text before any.
    pub changes: Vec<TextChange>,
    /// Where the cursor goes, in the text after them.
    pub cursor: usize,
}

/// `insert` in place of the text between `from` and `to`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct TextChange {
    pub from: usize,
    pub to: usize,
    pub insert: String,
}

/// What puts the template at `path`, with these `bytes`, in `editing`.
pub(crate) fn insert(
    path: &VaultPath,
    bytes: &[u8],
    editing: &NoteInEditor,
    values: &TemplateValues,
) -> Result<TemplateInsertion> {
    let invalid = |problem: String| Error::InvalidTemplate {
        template: path.clone(),
        problem,
    };
    let Some(Format::Note(format)) = format_of(path) else {
        return Err(invalid("only a note can be put in a note".into()));
    };
    let own = NoteHeader::parse_as(&editing.text, format);
    let values = values.titled(own.title_or(&editing.name));
    let (header, body) = parts(bytes, format, &values).map_err(invalid)?;

    let text = &editing.text;
    let start = body_start(text, format);
    let merged = merged(own.properties(), &header);
    let written = match merged {
        Some(merged) => merged.write_as(text, format)?,
        None => text.clone(),
    };
    // What follows the properties is the same in both.
    let top = &written[..written.len() - (text.len() - start)];

    let selected = byte_at(text, editing.from).max(start)..byte_at(text, editing.to).max(start);
    let mut changes = Vec::new();
    changes.extend(change(text, 0..start, top));
    let before = units(top) + units(&text[start..selected.start]);
    if body.text.is_empty() {
        return Ok(TemplateInsertion {
            changes,
            cursor: before + units(&text[selected]),
        });
    }
    let eol = line_break(text);
    let in_note = |text: &str| {
        with_line_feeds(text)
            .replace("\r\n", "\n")
            .replace('\n', eol)
    };
    let (left, right) = body.text.split_at(body.cursor.unwrap_or(body.text.len()));
    // The line that closes the properties may end the note.
    let is_closing_line = start > 0 && !text[..start].ends_with(['\n', '\r']);
    let left = [if is_closing_line { eol } else { "" }, &in_note(left)].concat();
    let cursor = before + units(&left);
    changes.push(TextChange {
        from: units(&text[..selected.start]),
        to: units(&text[..selected.end]),
        insert: left + &in_note(right),
    });
    Ok(TemplateInsertion { changes, cursor })
}

/// The properties of a template, filled in, and the text after them.
fn parts(
    bytes: &[u8],
    format: HeaderFormat,
    values: &TemplateValues,
) -> std::result::Result<(Properties, Filled), String> {
    let text = read(bytes)?;
    if format == HeaderFormat::Markdown
        && header_span(&text, format).is_some_and(|span| is_obsidian_drawing(&text[span.yaml]))
    {
        return Err("it is a drawing, which can't be put in a note".into());
    }
    let filled = note(&text, format, values);
    let Filled { text, cursor } =
        filled.map_err(|problem| problem.line_of(&text).into_message())?;
    let header = NoteHeader::parse_as(&text, format);
    if let Some(error) = header.error() {
        let line = line_number(&text, error.range.start);
        return Err(format!("line {line}: {}", error.message));
    }
    let start = body_start(&text, format);
    let body = Filled {
        text: text[start..].to_owned(),
        cursor: cursor.map(|at| at.saturating_sub(start)),
    };
    Ok((header.into_properties(), body))
}

/// Where the line after the properties starts.
fn body_start(text: &str, format: HeaderFormat) -> usize {
    let Some(span) = header_span(text, format) else {
        return 0;
    };
    let rest = &text[span.whole.end..];
    // Blanks may follow what closes them.
    let line = rest.find(['\r', '\n']).unwrap_or(rest.len());
    let after = &rest[line..];
    let length = match after.strip_prefix("\r\n") {
        Some(_) => 2,
        None => usize::from(!after.is_empty()),
    };
    span.whole.end + line + length
}

/// `own` with what only `more` has; `None` when that is nothing. A list gets
/// the items it does not have, and a key without a value gets one.
fn merged(own: &Properties, more: &Properties) -> Option<Properties> {
    let mut merged = own.clone();
    for (key, value) in more.entries() {
        let added = match own.get(key) {
            None => value.clone(),
            Some(Value::Null) if *value != Value::Null => value.clone(),
            Some(has) => match combined(key, has, value) {
                Some(list) => list,
                None => continue,
            },
        };
        merged.set(key, added);
    }
    (merged != *own).then_some(merged)
}

fn combined(key: &str, own: &Value, more: &Value) -> Option<Value> {
    let mut items = items(key, own)?;
    let before = items.len();
    for item in self::items(key, more)? {
        if item != Value::Null && !items.iter().any(|has| same(has, &item)) {
            items.push(item);
        }
    }
    (items.len() > before).then_some(Value::List(items))
}

/// The items of a list. One text is a list too where Rocky reads it as one.
fn items(key: &str, value: &Value) -> Option<Vec<Value>> {
    match value {
        Value::List(items) => Some(items.clone()),
        Value::String(text) if ["aliases", "cssclasses", "tags"].contains(&key) => {
            let one = (!text.trim().is_empty()).then(|| value.clone());
            Some(one.into_iter().collect())
        }
        _ => None,
    }
}

/// The smallest change that makes `new` of the `part` of `text`.
fn change(text: &str, part: Range<usize>, new: &str) -> Option<TextChange> {
    let old = &text[part.clone()];
    if old == new {
        return None;
    }
    let start = alike(old.chars(), new.chars());
    let end = alike(old[start..].chars().rev(), new[start..].chars().rev());
    Some(TextChange {
        from: units(&text[..part.start + start]),
        to: units(&text[..part.end - end]),
        insert: new[start..new.len() - end].to_owned(),
    })
}

/// How long, in bytes, the two are the same.
fn alike(a: impl Iterator<Item = char>, b: impl Iterator<Item = char>) -> usize {
    let same = a.zip(b).take_while(|(a, b)| a == b);
    same.map(|(char, _)| char.len_utf8()).sum()
}

/// The byte that is `at` UTF-16 units into `text`.
fn byte_at(text: &str, at: usize) -> usize {
    let mut before = 0;
    let found = text.char_indices().find(|(_, char)| {
        let is_there = before >= at;
        before += char.len_utf16();
        is_there
    });
    found.map_or(text.len(), |(byte, _)| byte)
}

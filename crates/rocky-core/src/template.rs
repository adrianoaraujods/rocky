//! Templates: files whose `{{ name }}` marks are filled in when a new file is
//! made from them ([`Vault::create_from_template`]).
//!
//! What a mark becomes depends on where it stands, so each format has a module
//! that finds its texts, asks [`TemplateValues`] what they say, and writes the
//! answer as the format has it. Everything else in the file stays as it is.
//!
//! [`Vault::create_from_template`]: crate::Vault::create_from_template

use std::borrow::Cow;
use std::collections::BTreeMap;
use std::ops::Range;

use crate::properties::{HeaderFormat, Value, header_span};
use crate::text::{bytes_of, is_marked, text_of};
use crate::{Error, VaultPath, spreadsheet, yaml_edit};

mod date;
mod drawing;
mod header;
mod insert;

pub(crate) use date::LocalTime;
pub(crate) use insert::insert;
pub use insert::{NoteInEditor, TemplateInsertion, TextChange};

/// What the marks of a template stand for. `title` is the new file's name
/// unless it is given here.
#[derive(Debug, Clone, PartialEq)]
pub struct TemplateValues {
    now: LocalTime,
    values: BTreeMap<String, Value>,
}

impl TemplateValues {
    /// The values at `now`, the user's local time as `2026-12-24T14:30:05`:
    /// the core has no clock of its own. Fails when it is no such time.
    pub fn at(now: &str) -> crate::Result<Self> {
        let unknown = || Error::Storage(format!("\"{now}\" is not a date and time"));
        Ok(Self {
            now: LocalTime::parse(now).ok_or_else(unknown)?,
            values: BTreeMap::new(),
        })
    }

    /// These, and `name`, which stands for `value`.
    #[must_use]
    pub fn with(mut self, name: impl Into<String>, value: Value) -> Self {
        self.values.insert(name.into(), value);
        self
    }

    /// These, and each entry of `json`, an object that a template's script
    /// printed (ADR-0042). Fails when it is anything else.
    pub fn with_json(mut self, json: &str) -> crate::Result<Self> {
        let printed: BTreeMap<String, Value> = serde_json::from_str(json)
            .map_err(|error| Error::Storage(format!("it is not a JSON object ({error})")))?;
        self.values.extend(printed);
        Ok(self)
    }

    /// These, with `title` when they have none.
    pub(crate) fn titled(&self, title: &str) -> Self {
        let mut values = self.clone();
        let title = || Value::String(title.to_owned());
        values.values.entry("title".into()).or_insert_with(title);
        values
    }

    fn value(&self, call: &Call) -> Result<Value, String> {
        let shown = &call.name;
        let format = match &call.argument {
            Argument::None => None,
            Argument::Text(format) => Some(format),
            Argument::Broken => {
                return Err(format!(
                    "what follows \"{shown}\" can't be read; a format is written {{{{ {shown}(\"DD/MM/YYYY\") }}}}"
                ));
            }
        };
        if shown == CURSOR {
            return match format {
                None => Ok(Value::Null),
                Some(_) => Err(format!("\"{shown}\" takes no format")),
            };
        }
        if let Some(value) = self.values.get(&call.name) {
            return match format {
                None => Ok(value.clone()),
                Some(_) => Err(format!("\"{shown}\" takes no format")),
            };
        }
        let text = match (shown.as_str(), format) {
            ("today", None) => self.now.date(),
            ("now", None) => self.now.date_and_time(),
            ("today" | "now", Some(format)) => self.now.format(format)?,
            _ => {
                let known = self.values.keys().map(String::as_str);
                let known: Vec<&str> = known.chain(["today", "now", CURSOR]).collect();
                return Err(format!(
                    "\"{{{{ {shown} }}}}\" is not known; there are {}",
                    known.join(", ")
                ));
            }
        };
        Ok(Value::String(text))
    }

    /// `text` with its marks filled in; `None` when it has none.
    pub(crate) fn fill(&self, text: &str) -> Result<Option<String>, Problem> {
        self.fill_with(text, |value| value)
    }

    /// [`fill`](Self::fill), with each value as `written` has it.
    pub(crate) fn fill_with(
        &self,
        text: &str,
        written: impl Fn(String) -> String,
    ) -> Result<Option<String>, Problem> {
        let marks = marks(text);
        let filled = self.fill_marks(text, &marks, written)?;
        Ok((!marks.is_empty()).then_some(filled.text))
    }

    fn fill_marks(
        &self,
        text: &str,
        marks: &[Mark],
        written: impl Fn(String) -> String,
    ) -> Result<Filled, Problem> {
        let mut filled = Filled {
            text: String::with_capacity(text.len()),
            cursor: None,
        };
        let mut from = 0;
        for mark in marks {
            filled.text.push_str(&text[from..mark.range.start]);
            let value = self.of(mark)?;
            if matches!(&mark.says, Says::Call(call) if call.name == CURSOR) {
                filled.cursor.get_or_insert(filled.text.len());
            }
            filled.text.push_str(&written(as_text(&value)));
            from = mark.range.end;
        }
        filled.text.push_str(&text[from..]);
        Ok(filled)
    }

    /// [`fill`](Self::fill), but a text that is one mark and nothing else is
    /// its value, which may be a list or a number.
    fn fill_value(&self, text: &str) -> Result<Option<Value>, Problem> {
        match marks(text).as_slice() {
            [mark] if mark.range == (0..text.len()) => self.of(mark).map(Some),
            _ => Ok(self.fill(text)?.map(Value::String)),
        }
    }

    pub(crate) fn of(&self, mark: &Mark) -> Result<Value, Problem> {
        match &mark.says {
            Says::Braces => Ok(Value::String(BRACES.into())),
            Says::Call(call) => self
                .value(call)
                .map_err(|message| Problem::at(mark.range.start, message)),
        }
    }
}

/// Why a template can't be filled in.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Problem {
    pub place: Place,
    pub message: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum Place {
    /// A byte of the text that was gone through.
    At(usize),
    /// Said in words, such as a cell.
    Named(String),
    Whole,
}

impl Problem {
    fn at(at: usize, message: impl Into<String>) -> Self {
        Self {
            place: Place::At(at),
            message: message.into(),
        }
    }

    pub fn whole(message: impl Into<String>) -> Self {
        Self {
            place: Place::Whole,
            message: message.into(),
        }
    }

    /// The same, when it was found in what starts at `start` of a larger text.
    fn after(mut self, start: usize) -> Self {
        if let Place::At(at) = &mut self.place {
            *at += start;
        }
        self
    }

    /// The same, when it was found somewhere in `place`.
    pub fn within(mut self, place: impl Into<String>) -> Self {
        self.place = Place::Named(place.into());
        self
    }

    fn line_of(self, text: &str) -> Self {
        match self.place {
            Place::At(at) => {
                let line = line_number(text, at);
                self.within(format!("line {line}"))
            }
            _ => self,
        }
    }

    pub fn into_message(self) -> String {
        match self.place {
            Place::Named(place) => format!("{place}: {}", self.message),
            _ => self.message,
        }
    }
}

/// The line that the byte `at` of `text` is on, from 1.
pub(crate) fn line_number(text: &str, at: usize) -> usize {
    let before = &text.as_bytes()[..at.min(text.len())];
    let breaks = before.iter().enumerate().filter(|(index, byte)| {
        **byte == b'\n' || (**byte == b'\r' && text.as_bytes().get(index + 1) != Some(&b'\n'))
    });
    breaks.count() + 1
}

/// `value` where only text can stand.
pub(crate) fn as_text(value: &Value) -> String {
    match value {
        Value::Null => String::new(),
        Value::String(text) => text.clone(),
        Value::List(items) => items.iter().map(as_text).collect::<Vec<_>>().join(", "),
        value => serde_json::to_string(value).unwrap_or_default(),
    }
}

const BRACES: &str = "{{";

/// The mark that leaves nothing but the cursor.
const CURSOR: &str = "cursor";

/// A `{{ name }}` in a text, or a `\{{`, which stands for plain braces.
#[derive(Debug, Clone)]
pub(crate) struct Mark {
    pub range: Range<usize>,
    pub says: Says,
}

#[derive(Debug, Clone)]
pub(crate) enum Says {
    Braces,
    Call(Call),
}

/// `name` or `name("argument")`.
#[derive(Debug, Clone)]
pub(crate) struct Call {
    name: String,
    argument: Argument,
}

#[derive(Debug, Clone)]
enum Argument {
    None,
    Text(String),
    Broken,
}

/// The marks in `text`, in order. Braces around anything but a name, or a name
/// and its argument, are the file's own: code has them too.
pub(crate) fn marks(text: &str) -> Vec<Mark> {
    let mut marks = Vec::new();
    let mut from = 0;
    while let Some(found) = text[from..].find(BRACES) {
        let open = from + found;
        let inside = open + BRACES.len();
        if text[from..open].ends_with('\\') {
            marks.push(Mark {
                range: open - 1..inside,
                says: Says::Braces,
            });
            from = inside;
        } else if let Some((call, length)) = call(&text[inside..]) {
            from = inside + length;
            marks.push(Mark {
                range: open..from,
                says: Says::Call(call),
            });
        } else {
            // Of `{{{ title }}`, the last two open the mark.
            from = open + 1;
        }
    }
    marks
}

/// What a mark says, read from after its `{{`, and how long it is with its
/// `}}`.
fn call(text: &str) -> Option<(Call, usize)> {
    let blank = |text: &str| text.len() - text.trim_start_matches([' ', '\t']).len();
    let start = blank(text);
    let rest = &text[start..];
    if !rest.starts_with(|char: char| char.is_alphabetic() || char == '_') {
        return None;
    }
    let in_name = |char: char| char.is_alphanumeric() || "_-.".contains(char);
    let length = rest.find(|char| !in_name(char)).unwrap_or(rest.len());
    let name = rest[..length].to_owned();
    let mut at = start + length;
    at += blank(&text[at..]);
    let argument = match text[at..].strip_prefix('(') {
        None => Argument::None,
        Some(after) => match argument(after) {
            Some((argument, length)) => {
                at += 1 + length;
                Argument::Text(argument)
            }
            None => {
                // Up to where it seems to end, on its line.
                let line = after.lines().next().unwrap_or_default();
                let end = line.find("}}").unwrap_or(line.len());
                let length = at + 1 + end + if end < line.len() { 2 } else { 0 };
                let argument = Argument::Broken;
                return Some((Call { name, argument }, length));
            }
        },
    };
    at += blank(&text[at..]);
    text[at..]
        .starts_with("}}")
        .then_some((Call { name, argument }, at + 2))
}

/// The text in `"text")` and how long that is. The quotes may be written `\"`,
/// as inside a quoted YAML value.
fn argument(text: &str) -> Option<(String, usize)> {
    let trimmed = text.trim_start_matches([' ', '\t']);
    let quote = ["\"", "\\\""]
        .into_iter()
        .find(|quote| trimmed.starts_with(quote))?;
    let inside = &trimmed[quote.len()..];
    let end = inside.find(quote)?;
    let said = &inside[..end];
    let after = inside[end + quote.len()..].trim_start_matches([' ', '\t']);
    let after = after.strip_prefix(')')?;
    (!said.contains(['\n', '\r', '"', '\\'])).then(|| (said.to_owned(), text.len() - after.len()))
}

/// How the file at `path` holds text.
enum Format {
    Note(HeaderFormat),
    Drawing,
    Sheet,
}

fn format_of(path: &VaultPath) -> Option<Format> {
    let (stem, extension) = path.name().rsplit_once('.')?;
    if stem.is_empty() {
        return None;
    }
    match extension.to_ascii_lowercase().as_str() {
        "typ" => Some(Format::Note(HeaderFormat::Typst)),
        "md" => Some(Format::Note(HeaderFormat::Markdown)),
        "excalidraw" => Some(Format::Drawing),
        _ => spreadsheet::is_spreadsheet(path).then_some(Format::Sheet),
    }
}

/// Whether the file at `path` is one whose marks are filled in. Any other is
/// copied.
pub(crate) fn has_marks(path: &VaultPath) -> bool {
    format_of(path).is_some()
}

/// A text whose marks were filled in.
struct Filled {
    text: String,
    /// The byte that the first `{{ cursor }}` was at.
    cursor: Option<usize>,
}

impl Filled {
    fn without_cursor(text: String) -> Self {
        Self { text, cursor: None }
    }
}

/// How many UTF-16 units `text` has, as JavaScript counts.
fn units(text: &str) -> usize {
    text.encode_utf16().count()
}

/// The text of the template with these `bytes`.
fn read(bytes: &[u8]) -> Result<Cow<'_, str>, String> {
    if std::str::from_utf8(bytes).is_err() {
        return Err("it is not UTF-8 text".into());
    }
    Ok(text_of(bytes))
}

/// `bytes`, the template at `path`, filled in, and where the cursor goes in a
/// note: in UTF-16 units of its text. Fails, saying where and why.
pub(crate) fn fill(
    path: &VaultPath,
    bytes: &[u8],
    values: &TemplateValues,
) -> Result<(Vec<u8>, Option<usize>), String> {
    let format = match format_of(path) {
        None => return Ok((bytes.to_vec(), None)),
        Some(Format::Sheet) => {
            let filled = spreadsheet::fill(path, bytes, values);
            return Ok((filled.map_err(Problem::into_message)?, None));
        }
        Some(format) => format,
    };
    let text = read(bytes)?;
    let filled = match format {
        Format::Note(format) => note(&text, format, values),
        _ => drawing::fill(&text, values).map(Filled::without_cursor),
    };
    let filled = filled.map_err(|problem| problem.line_of(&text).into_message())?;
    let cursor = filled.cursor.map(|at| units(&filled.text[..at]));
    Ok((
        bytes_of(&filled.text, is_marked(bytes)).into_owned(),
        cursor,
    ))
}

/// An Obsidian drawing: Markdown around data that a new text would not match.
fn is_obsidian_drawing(yaml: &str) -> bool {
    let is_key = |line: &str| line.starts_with("excalidraw-plugin");
    yaml.lines().any(is_key)
}

/// A mark in the properties is no place for the cursor: the panel has them.
fn note(text: &str, format: HeaderFormat, values: &TemplateValues) -> Result<Filled, Problem> {
    let Some(span) = header_span(text, format) else {
        return values.fill_marks(text, &marks(text), |value| value);
    };
    let yaml = &text[span.yaml.clone()];
    if format == HeaderFormat::Markdown && is_obsidian_drawing(yaml) {
        return Ok(Filled::without_cursor(text.to_owned()));
    }
    let start = span.yaml.start;
    let header = header::fill(yaml, format, values).map_err(|problem| problem.after(start))?;
    let rest = &text[span.yaml.end..];
    let body = values
        .fill_marks(rest, &marks(rest), |value| value)
        .map_err(|problem| problem.after(span.yaml.end))?;
    let top = [&text[..start], header.as_deref().unwrap_or(yaml)].concat();
    Ok(Filled {
        cursor: body.cursor.map(|at| top.len() + at),
        text: top + &body.text,
    })
}

/// `text` with each of `cuts` replaced.
fn cut(text: &str, cuts: Vec<yaml_edit::Cut>) -> Result<String, Problem> {
    yaml_edit::apply(text, cuts).ok_or_else(|| Problem::whole("it could not be filled in"))
}

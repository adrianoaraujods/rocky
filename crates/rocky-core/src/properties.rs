//! Properties (ADR-0020): a note's YAML header, written at the very top of
//! the file between a first line `/*---` and a closing line `---*/`, so the
//! file stays valid Typst. A Markdown note (ADR-0031) keeps the same YAML
//! between `---` lines instead, and a drawing (ADR-0038) JSON in a `properties`
//! entry. `title`, `aliases`, `parents`, `cssclasses`
//! and `tags` are reserved properties; every other key is an attribute.

use std::borrow::Cow;
use std::collections::HashMap;
use std::fmt;
use std::ops::Range;

use serde::de::{self, Deserialize, Deserializer, MapAccess, SeqAccess, Visitor};
use serde::ser::{Serialize, SerializeMap, SerializeSeq, Serializer};

use crate::drawing::{Drawing, EMPTY_DRAWING};
use crate::markdown::{atx_title, with_line_feeds};
use crate::{DocumentType, Error, PropertyType, Result, yaml_edit};

/// The keys Rocky gives meaning to. Every other key is an attribute.
pub const RESERVED_PROPERTIES: [&str; 6] =
    ["title", "aliases", "icon", "parents", "cssclasses", "tags"];

/// Where a note keeps its properties, by the note's document type.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub enum HeaderFormat {
    /// A Typst note: between `/*---` and `---*/` (ADR-0020).
    #[default]
    Typst,
    /// A Markdown note: frontmatter between `---` lines (ADR-0031).
    Markdown,
    /// A drawing: the `properties` entry of its JSON, written as JSON
    /// (ADR-0038). It has no lines of its own around it.
    Drawing,
}

impl HeaderFormat {
    /// Where a note of `document_type` keeps its properties.
    pub fn of(document_type: &DocumentType) -> Self {
        if *document_type == DocumentType::markdown() {
            Self::Markdown
        } else if *document_type == DocumentType::drawing() {
            Self::Drawing
        } else {
            Self::Typst
        }
    }

    /// The first line of a header.
    fn open(self) -> &'static str {
        match self {
            Self::Typst => "/*---",
            Self::Markdown => "---",
            Self::Drawing => "",
        }
    }

    /// Whether `line` (trimmed of trailing whitespace) closes a header.
    fn is_close(self, line: &str) -> bool {
        match self {
            Self::Typst => line == "---*/",
            Self::Markdown => line == "---" || line == "...",
            Self::Drawing => false,
        }
    }

    /// The closing line a new header gets.
    fn close(self) -> &'static str {
        match self {
            Self::Typst => "---*/",
            Self::Markdown => "---",
            Self::Drawing => "",
        }
    }

    fn never_closed(self) -> String {
        match self {
            Self::Typst => "the properties header is never closed with `---*/`".into(),
            Self::Markdown => "the properties frontmatter is never closed with `---`".into(),
            Self::Drawing => String::new(),
        }
    }
}

/// A property value: any YAML value, with mappings kept in their order.
#[derive(Debug, Clone, PartialEq)]
pub enum Value {
    Null,
    Bool(bool),
    Integer(i64),
    Float(f64),
    String(String),
    List(Vec<Value>),
    Map(Vec<(String, Value)>),
}

/// What the index keeps of a property.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct IndexedProperty {
    pub key: String,
    /// The values it holds as text, each once: a list's items, or its one
    /// value. What does not fit in a field is left out: it is nested, blank,
    /// very long or has several lines.
    pub values: Vec<String>,
    /// The type of its value.
    pub holds: Option<PropertyType>,
}

/// Entries of which each key has one, also when there are thousands.
#[derive(Default)]
struct Unique {
    entries: Vec<(String, Value)>,
    /// Where each key is, once there are many.
    places: HashMap<String, usize>,
}

impl Unique {
    /// A repeated key keeps its first position and gets this value.
    fn set(&mut self, key: String, value: Value) {
        /// Looked through faster than a map is made.
        const FEW: usize = 32;
        let place = if self.entries.len() < FEW {
            self.entries.iter().position(|(name, _)| *name == key)
        } else {
            if self.places.is_empty() {
                let keys = self.entries.iter().map(|(name, _)| name.clone());
                self.places = keys.zip(0..).collect();
            }
            let next = self.entries.len();
            let place = *self.places.entry(key.clone()).or_insert(next);
            (place < next).then_some(place)
        };
        match place {
            Some(place) => self.entries[place].1 = value,
            None => self.entries.push((key, value)),
        }
    }
}

/// A note's properties, in the order the header lists them.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Properties {
    entries: Vec<(String, Value)>,
}

impl Properties {
    /// Properties from `(key, value)` pairs, in order. A repeated key keeps
    /// its first position and its last value.
    pub fn from_entries(entries: impl IntoIterator<Item = (String, Value)>) -> Self {
        let mut unique = Unique::default();
        for (key, value) in entries {
            unique.set(key, value);
        }
        Self {
            entries: unique.entries,
        }
    }

    /// Every property, reserved or not, in order.
    pub fn entries(&self) -> impl Iterator<Item = (&str, &Value)> {
        self.entries
            .iter()
            .map(|(key, value)| (key.as_str(), value))
    }

    pub fn is_empty(&self) -> bool {
        self.entries.is_empty()
    }

    pub fn get(&self, key: &str) -> Option<&Value> {
        self.entries
            .iter()
            .find(|(name, _)| name == key)
            .map(|(_, value)| value)
    }

    /// Sets `key`, in place when it exists, else at the end.
    pub fn set(&mut self, key: impl Into<String>, value: Value) {
        let key = key.into();
        match self.entries.iter_mut().find(|(name, _)| *name == key) {
            Some(entry) => entry.1 = value,
            None => self.entries.push((key, value)),
        }
    }

    pub fn remove(&mut self, key: &str) -> Option<Value> {
        let index = self.entries.iter().position(|(name, _)| name == key)?;
        Some(self.entries.remove(index).1)
    }

    /// The `title` property, when it is a string.
    pub fn title(&self) -> Option<&str> {
        match self.get("title") {
            Some(Value::String(title)) => Some(title),
            _ => None,
        }
    }

    /// The `aliases` property's strings.
    pub fn aliases(&self) -> Vec<&str> {
        self.strings("aliases")
    }

    /// The `icon` property without the space around it, when it is a string
    /// with anything in it.
    pub fn icon(&self) -> Option<&str> {
        match self.get("icon") {
            Some(Value::String(icon)) => Some(icon.trim()).filter(|icon| !icon.is_empty()),
            _ => None,
        }
    }

    /// The `tags` property's strings.
    pub fn tags(&self) -> Vec<&str> {
        self.strings("tags")
    }

    /// The `parents` property's strings.
    pub fn parents(&self) -> Vec<&str> {
        self.strings("parents")
    }

    /// The `cssclasses` property's strings.
    pub fn cssclasses(&self) -> Vec<&str> {
        self.strings("cssclasses")
    }

    /// The attributes: every property that is not reserved, in order.
    pub fn attributes(&self) -> impl Iterator<Item = (&str, &Value)> {
        self.entries().filter(|(key, _)| !is_reserved(key))
    }

    /// A list property's strings. A single string counts as a list of one.
    fn strings(&self, key: &str) -> Vec<&str> {
        match self.get(key) {
            Some(Value::String(value)) => vec![value.as_str()],
            Some(Value::List(items)) => items
                .iter()
                .filter_map(|item| match item {
                    Value::String(value) => Some(value.as_str()),
                    _ => None,
                })
                .collect(),
            _ => Vec::new(),
        }
    }

    /// Every key, in order, with what the index keeps of its value.
    pub(crate) fn indexed(&self) -> Vec<IndexedProperty> {
        /// In bytes. Anything longer is prose, not a name to use again.
        const LONGEST: usize = 200;
        let text = |value: &Value| {
            let text = match value {
                Value::String(text) => text.clone(),
                Value::Bool(value) => value.to_string(),
                Value::Integer(value) => value.to_string(),
                Value::Float(value) if value.is_finite() => value.to_string(),
                _ => return None,
            };
            let fits = text.len() <= LONGEST && !text.contains(['\n', '\r']);
            (fits && !text.trim().is_empty()).then_some(text)
        };
        self.entries()
            .map(|(key, value)| {
                let values = match value {
                    Value::List(items) => items,
                    one => std::slice::from_ref(one),
                };
                let mut texts: Vec<String> = values.iter().filter_map(text).collect();
                texts.sort_unstable();
                texts.dedup();
                IndexedProperty {
                    key: key.to_owned(),
                    values: texts,
                    holds: PropertyType::of(value),
                }
            })
            .collect()
    }

    /// `text` with its header holding these properties: added at the top
    /// when the note has none, removed when nothing is left in it. Only what
    /// changed is written: every other entry keeps its text, one that has
    /// another place in the order moves there with its text and the comments
    /// above it, and comments are never lost (one beside a removed property
    /// stays, on its own line). The rest of the text is kept
    /// byte for byte. Markdown frontmatter left with only comments that would
    /// read as headings gets a `{}`, YAML for no properties, which goes once
    /// there is one.
    ///
    /// Fails with [`Error::InvalidProperties`] when the note's header cannot
    /// be read or is never closed, when it cannot be edited without losing
    /// some of its text, or when the YAML would hold `/*` or `*/` and so
    /// break the Typst comment around it.
    pub fn write_to(&self, text: &str) -> Result<String> {
        self.write_as(text, HeaderFormat::Typst)
    }

    /// [`write_to`](Self::write_to) for a note of any [`HeaderFormat`]. A
    /// Markdown note's frontmatter may hold comment delimiters, so only
    /// Typst notes refuse them.
    pub fn write_as(&self, text: &str, format: HeaderFormat) -> Result<String> {
        if format == HeaderFormat::Drawing {
            return self.write_drawing(text);
        }
        let Some(span) = header_span(text, format) else {
            if unclosed_line_end(text, format).is_some() {
                return Err(Error::InvalidProperties(format.never_closed()));
            }
            if self.is_empty() {
                return Ok(text.to_owned());
            }
            let eol = line_break(text);
            let yaml = self.edit_yaml("", format, eol)?;
            let (open, close) = (format.open(), format.close());
            return Ok(format!("{open}{eol}{yaml}{close}{eol}{text}"));
        };
        let eol = line_break(text);
        let old = without_empty_mapping(&text[span.yaml.clone()]);
        let mut yaml = self.edit_yaml(&old, format, eol)?;
        if format == HeaderFormat::Markdown && is_headings(&yaml) {
            yaml = format!("{yaml}{EMPTY_MAPPING}{eol}");
        }
        if yaml.trim().is_empty() && self.is_empty() {
            // The line break after the closing line goes with the header.
            let rest = &text[span.whole.end..];
            return Ok(rest
                .strip_prefix("\r\n")
                .or_else(|| rest.strip_prefix(['\r', '\n']))
                .unwrap_or(rest)
                .to_owned());
        }
        Ok([&text[..span.yaml.start], &yaml, &text[span.yaml.end..]].concat())
    }

    /// [`write_as`](Self::write_as) for a drawing.
    fn write_drawing(&self, text: &str) -> Result<String> {
        if text.trim().is_empty() && self.is_empty() {
            return Ok(text.to_owned());
        }
        let refused = Error::InvalidProperties;
        let drawing = match Drawing::parse(text).map_err(refused)? {
            Some(drawing) => Some(drawing),
            None => Drawing::parse(EMPTY_DRAWING).map_err(refused)?,
        };
        match drawing.filter(|drawing| drawing.properties().is_some()) {
            Some(drawing) => Ok(drawing.with_properties(self)),
            None => Err(refused(NOT_JSON_KEYS_AND_VALUES.into())),
        }
    }

    /// A header's `yaml` with these properties in place of its own.
    fn edit_yaml(&self, yaml: &str, format: HeaderFormat, eol: &str) -> Result<String> {
        let refused = |why: String| Err(Error::InvalidProperties(why));
        let old = match serde_saphyr::from_str::<Value>(yaml) {
            Ok(Value::Null) => Self::default(),
            Ok(Value::Map(entries)) => Self::from_entries(entries),
            Ok(_) => return refused(NOT_KEYS_AND_VALUES.into()),
            Err(error) => return refused(error.without_snippet().to_string()),
        };
        let Some(edited) = yaml_edit::edit(yaml, &old, self, eol) else {
            return refused(
                "the YAML cannot be changed here without losing some of it; edit it in source view"
                    .into(),
            );
        };
        if format == HeaderFormat::Typst
            && let Some(delimiter) = comment_delimiter(&edited)
        {
            return refused(format!(
                "a property cannot contain `{delimiter}`: it would break the Typst comment around the properties"
            ));
        }
        Ok(edited)
    }
}

const NOT_JSON_KEYS_AND_VALUES: &str =
    "`properties` must be a JSON object, such as `{ \"title\": \"Ideas\" }`";

const NOT_KEYS_AND_VALUES: &str = "properties must be YAML keys and values, such as `title: Ideas`";

/// The line break the first line of `text` ends with.
fn line_break(text: &str) -> &'static str {
    match text.split_once('\n') {
        Some((first, _)) if first.ends_with('\r') => "\r\n",
        _ => "\n",
    }
}

/// True for the keys Rocky gives meaning to (see [`RESERVED_PROPERTIES`]).
pub fn is_reserved(key: &str) -> bool {
    RESERVED_PROPERTIES.contains(&key)
}

/// Why a note's header could not be read in full. The note still renders.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PropertiesError {
    pub message: String,
    /// Byte range in the note's text the problem is at.
    pub range: Range<usize>,
}

impl fmt::Display for PropertiesError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.message)
    }
}

/// A note's header, read from its text.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct NoteHeader {
    properties: Properties,
    range: Option<Range<usize>>,
    error: Option<PropertiesError>,
}

impl NoteHeader {
    /// Reads the header at the top of `text`. Text without one has no
    /// properties. A header that cannot be read in full reports an
    /// [`error`](Self::error) and keeps what it could read.
    pub fn parse(text: &str) -> Self {
        Self::parse_as(text, HeaderFormat::Typst)
    }

    /// [`parse`](Self::parse) for a note of any [`HeaderFormat`].
    pub fn parse_as(text: &str, format: HeaderFormat) -> Self {
        if format == HeaderFormat::Drawing {
            return match Drawing::parse(text) {
                Ok(Some(drawing)) => Self::of_drawing(text, &drawing),
                Ok(None) => Self::default(),
                Err(message) => Self {
                    error: Some(PropertiesError {
                        message,
                        range: 0..text.len(),
                    }),
                    ..Self::default()
                },
            };
        }
        let Some(span) = header_span(text, format) else {
            return match unclosed_line_end(text, format) {
                Some(end) => Self {
                    error: Some(PropertiesError {
                        message: format.never_closed(),
                        range: 0..end,
                    }),
                    ..Self::default()
                },
                None => Self::default(),
            };
        };
        let yaml = &text[span.yaml.clone()];
        let mut header = Self {
            range: Some(span.whole.clone()),
            ..Self::default()
        };

        match serde_saphyr::from_str::<Value>(yaml) {
            Ok(Value::Null) => {}
            Ok(Value::Map(entries)) => header.properties = Properties::from_entries(entries),
            Ok(_) => {
                header.error = Some(PropertiesError {
                    message: NOT_KEYS_AND_VALUES.into(),
                    range: span.yaml.clone(),
                });
            }
            Err(error) => {
                header.error = Some(yaml_error(&error, yaml, span.yaml.start));
            }
        }

        if header.error.is_none() {
            header.error = header.check_reserved(yaml, span.yaml.start);
        }
        if format == HeaderFormat::Typst
            && let Some(delimiter) = comment_delimiter(yaml)
        {
            let at = span.yaml.start + yaml.find(delimiter).unwrap_or(0);
            header.error = Some(PropertiesError {
                message: format!(
                    "`{delimiter}` inside the properties breaks the Typst comment around them, so the note does not compile outside Rocky"
                ),
                range: at..at + delimiter.len(),
            });
        }
        header
    }

    /// The header of `drawing`, whose text is `text`.
    pub(crate) fn of_drawing(text: &str, drawing: &Drawing) -> Self {
        let Some(span) = drawing.header() else {
            return Self::default();
        };
        let properties = drawing.properties();
        let mut header = Self {
            range: Some(span.whole),
            error: properties.is_none().then(|| PropertiesError {
                message: NOT_JSON_KEYS_AND_VALUES.into(),
                range: span.yaml.clone(),
            }),
            properties: properties.unwrap_or_default(),
        };
        if header.error.is_none() {
            header.error = header.check_reserved(&text[span.yaml.clone()], span.yaml.start);
        }
        header
    }

    pub fn properties(&self) -> &Properties {
        &self.properties
    }

    pub fn into_properties(self) -> Properties {
        self.properties
    }

    /// Byte range of the header, from `/*---` to the end of `---*/`, or of a
    /// drawing's `properties` entry.
    pub fn range(&self) -> Option<Range<usize>> {
        self.range.clone()
    }

    /// Why the header could not be read in full, if it could not.
    pub fn error(&self) -> Option<&PropertiesError> {
        self.error.as_ref()
    }

    /// The note's display title: its `title` property, else `name`.
    pub fn title_or<'a>(&'a self, name: &'a str) -> &'a str {
        self.properties.title().unwrap_or(name)
    }

    /// Reserved properties must hold strings (`title`) or lists of strings,
    /// or nothing.
    fn check_reserved(&self, yaml: &str, offset: usize) -> Option<PropertiesError> {
        for (key, value) in self.properties.entries() {
            let message = match (key, value) {
                // `aliases:` with nothing after it, as Obsidian writes it.
                (_, Value::Null) => continue,
                ("title", Value::String(_)) => continue,
                ("title", _) => "`title` must be text",
                (key, Value::String(_)) if is_reserved(key) => continue,
                (key, Value::List(items)) if is_reserved(key) => {
                    if items.iter().all(|item| matches!(item, Value::String(_))) {
                        continue;
                    }
                    "must be a list of text"
                }
                (key, _) if is_reserved(key) => "must be a list of text",
                _ => continue,
            };
            let message = if message.starts_with('`') {
                message.to_owned()
            } else {
                format!("`{key}` {message}")
            };
            return Some(PropertiesError {
                message,
                range: key_range(yaml, key, offset),
            });
        }
        None
    }
}

/// Where a note's header is, without reading what is in it.
pub(crate) struct HeaderSpan {
    /// From the opening line to the end of the closing one.
    pub whole: Range<usize>,
    /// The YAML between those lines. A drawing's JSON is YAML too.
    pub yaml: Range<usize>,
}

/// End of the first line when it opens a header (`/*---`).
fn open_line_end(text: &str, format: HeaderFormat) -> Option<usize> {
    let end = text.find(['\r', '\n']).unwrap_or(text.len());
    (text[..end].trim_end() == format.open()).then_some(end)
}

/// End of the first line when it opens a header that no line closes.
fn unclosed_line_end(text: &str, format: HeaderFormat) -> Option<usize> {
    open_line_end(text, format).filter(|_| closed_span(text, format).is_none())
}

/// YAML for no properties. In Markdown frontmatter it tells comments from
/// headings (see [`is_headings`]).
const EMPTY_MAPPING: &str = "{}";

/// `yaml` without the [`EMPTY_MAPPING`] line beside its comments, which a
/// property cannot follow.
fn without_empty_mapping(yaml: &str) -> Cow<'_, str> {
    let is_mark = |line: &str| line.trim() == EMPTY_MAPPING;
    if yaml.lines().any(is_mark) && yaml.lines().all(|line| is_mark(line) || is_comment(line)) {
        let lines = yaml.split_inclusive('\n');
        Cow::Owned(lines.filter(|line| !is_mark(line)).collect())
    } else {
        Cow::Borrowed(yaml)
    }
}

/// Whether a line of YAML says nothing: a comment, or blank.
fn is_comment(line: &str) -> bool {
    let line = line.trim();
    line.is_empty() || line.starts_with('#')
}

/// Whether the lines between two `---` hold nothing but comments, one of which
/// Markdown reads as a heading. They are then the note's own text between two
/// rules, not frontmatter (ADR-0031): the live preview hides frontmatter, by
/// the same rule (`frontmatterLength` in `frontmatter.ts`).
fn is_headings(yaml: &str) -> bool {
    let yaml = with_line_feeds(yaml);
    yaml.lines().all(is_comment)
        && yaml
            .lines()
            .filter_map(atx_title)
            .any(|title| !title.chars().all(|c| c == '#' || c.is_whitespace()))
}

/// Where a note's header and its YAML are, when it has one.
pub(crate) fn header_span(text: &str, format: HeaderFormat) -> Option<HeaderSpan> {
    if format == HeaderFormat::Drawing {
        return Drawing::parse(text).ok()??.header();
    }
    closed_span(text, format)
        .filter(|span| format == HeaderFormat::Typst || !is_headings(&text[span.yaml.clone()]))
}

/// A first line `/*---` and the first later line that is `---*/` (trailing
/// whitespace allowed on both), and what is between them.
fn closed_span(text: &str, format: HeaderFormat) -> Option<HeaderSpan> {
    open_line_end(text, format)?;
    // A lone `\r` ends a line too; the offsets stay the same.
    let text = &*with_line_feeds(text);
    let first_end = text.find('\n').unwrap_or(text.len());
    let yaml_start = (first_end + 1).min(text.len());
    let mut line_start = yaml_start;
    while line_start < text.len() {
        let line_end = text[line_start..]
            .find('\n')
            .map_or(text.len(), |at| line_start + at);
        if format.is_close(text[line_start..line_end].trim_end()) {
            let close_end = line_start + text[line_start..line_end].trim_end().len();
            return Some(HeaderSpan {
                whole: 0..close_end,
                yaml: yaml_start..line_start,
            });
        }
        line_start = line_end + 1;
    }
    None
}

/// The Typst comment delimiter `yaml` contains, if any.
pub(crate) fn comment_delimiter(yaml: &str) -> Option<&'static str> {
    match (yaml.find("*/"), yaml.find("/*")) {
        (Some(close), Some(open)) if open < close => Some("/*"),
        (Some(_), _) => Some("*/"),
        (None, Some(_)) => Some("/*"),
        (None, None) => None,
    }
}

/// The line a top-level `key:` is on, else the whole YAML.
fn key_range(yaml: &str, key: &str, offset: usize) -> Range<usize> {
    let mut start = 0;
    for line in yaml.split_inclusive('\n') {
        let rest = line.strip_prefix(key).unwrap_or_default();
        if rest.trim_start().starts_with(':') {
            let end = start + line.trim_end().len();
            return offset + start..offset + end;
        }
        start += line.len();
    }
    offset..offset + yaml.trim_end().len()
}

fn yaml_error(error: &serde_saphyr::Error, yaml: &str, offset: usize) -> PropertiesError {
    let message = error.without_snippet().to_string();
    let range = match error.location() {
        Some(location) => {
            let span = location.span();
            let start = span
                .byte_offset()
                .and_then(|at| usize::try_from(at).ok())
                .unwrap_or_else(|| line_column_offset(yaml, location.line(), location.column()))
                .min(yaml.len());
            let len = span
                .byte_len()
                .and_then(|len| usize::try_from(len).ok())
                .unwrap_or(0)
                .max(1);
            let end = (start + len).min(yaml.len()).max(start);
            offset + start..offset + end
        }
        None => offset..offset + yaml.len(),
    };
    PropertiesError { message, range }
}

/// Byte offset of a 1-based line and column in `text`.
fn line_column_offset(text: &str, line: u64, column: u64) -> usize {
    let mut start = 0;
    for (number, content) in text.split_inclusive('\n').enumerate() {
        if number as u64 + 1 == line {
            let column = usize::try_from(column.saturating_sub(1)).unwrap_or(0);
            return start
                + content
                    .char_indices()
                    .nth(column)
                    .map_or(content.len(), |(at, _)| at);
        }
        start += content.len();
    }
    text.len()
}

impl Serialize for Properties {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        let mut map = serializer.serialize_map(Some(self.entries.len()))?;
        for (key, value) in &self.entries {
            map.serialize_entry(key, value)?;
        }
        map.end()
    }
}

impl Serialize for Value {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        match self {
            Self::Null => serializer.serialize_unit(),
            Self::Bool(value) => serializer.serialize_bool(*value),
            Self::Integer(value) => serializer.serialize_i64(*value),
            Self::Float(value) => serializer.serialize_f64(*value),
            Self::String(value) => serializer.serialize_str(value),
            Self::List(items) => {
                let mut seq = serializer.serialize_seq(Some(items.len()))?;
                for item in items {
                    seq.serialize_element(item)?;
                }
                seq.end()
            }
            Self::Map(entries) => {
                let mut map = serializer.serialize_map(Some(entries.len()))?;
                for (key, value) in entries {
                    map.serialize_entry(key, value)?;
                }
                map.end()
            }
        }
    }
}

impl<'de> Deserialize<'de> for Value {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        deserializer.deserialize_any(ValueVisitor)
    }
}

struct ValueVisitor;

impl<'de> Visitor<'de> for ValueVisitor {
    type Value = Value;

    fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("a YAML value")
    }

    fn visit_unit<E>(self) -> Result<Value, E> {
        Ok(Value::Null)
    }

    fn visit_none<E>(self) -> Result<Value, E> {
        Ok(Value::Null)
    }

    fn visit_some<D: Deserializer<'de>>(self, deserializer: D) -> Result<Value, D::Error> {
        Value::deserialize(deserializer)
    }

    fn visit_bool<E>(self, value: bool) -> Result<Value, E> {
        Ok(Value::Bool(value))
    }

    fn visit_i64<E>(self, value: i64) -> Result<Value, E> {
        Ok(Value::Integer(value))
    }

    fn visit_u64<E>(self, value: u64) -> Result<Value, E> {
        Ok(i64::try_from(value).map_or(Value::Float(value as f64), Value::Integer))
    }

    fn visit_f64<E>(self, value: f64) -> Result<Value, E> {
        Ok(Value::Float(value))
    }

    fn visit_str<E>(self, value: &str) -> Result<Value, E> {
        Ok(Value::String(value.to_owned()))
    }

    fn visit_string<E>(self, value: String) -> Result<Value, E> {
        Ok(Value::String(value))
    }

    fn visit_seq<A: SeqAccess<'de>>(self, mut seq: A) -> Result<Value, A::Error> {
        let mut items = Vec::new();
        while let Some(item) = seq.next_element()? {
            items.push(item);
        }
        Ok(Value::List(items))
    }

    fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<Value, A::Error> {
        let mut unique = Unique::default();
        while let Some(key) = map.next_key::<Value>()? {
            let key = match key {
                Value::String(key) => key,
                Value::Bool(key) => key.to_string(),
                Value::Integer(key) => key.to_string(),
                Value::Float(key) => key.to_string(),
                Value::Null => "null".to_owned(),
                Value::List(_) | Value::Map(_) => {
                    return Err(de::Error::custom("a property key must be text"));
                }
            };
            unique.set(key, map.next_value()?);
        }
        Ok(Value::Map(unique.entries))
    }
}

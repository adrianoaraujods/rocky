//! Drawings (ADR-0038): Excalidraw's `.excalidraw` JSON, with the note's
//! properties in a `properties` entry. What Rocky changes in one is changed in
//! the text, so that the rest of the file stays as it was written.

use std::borrow::Cow;
use std::ops::Range;

use serde::Deserialize;
use serde::de::{Deserializer, MapAccess, Visitor};
use serde::ser::Serialize;
use serde_json::value::RawValue;

use crate::links::{Link, LinkSyntax, has_url_scheme};
use crate::markdown::{percent_decode, wikilink};
use crate::properties::{HeaderSpan, Properties, Value};
use crate::property_links::property_links;
use crate::yaml_edit::same;

/// What a new drawing holds: what Excalidraw writes for an empty one.
pub(crate) const EMPTY_DRAWING: &str = "{\n  \"type\": \"excalidraw\",\n  \"version\": 2,\n  \"source\": \"rocky\",\n  \"elements\": [],\n  \"appState\": {},\n  \"files\": {}\n}\n";

const KEY: &str = "properties";

/// The entries of a JSON object, in order, each key and value as written.
struct Entries<'a>(Vec<(&'a RawValue, &'a RawValue)>);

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
    fn position(&self, key: &str) -> Option<usize> {
        self.0.iter().rposition(|(name, _)| is_string(name, key))
    }

    fn get(&self, key: &str) -> Option<&'a RawValue> {
        self.position(key).map(|at| self.0[at].1)
    }
}

/// What Rocky reads of an element.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Element<'a> {
    #[serde(borrow, default)]
    link: Option<&'a RawValue>,
    /// As the user typed it: `text` also has the line breaks of its box.
    #[serde(borrow, default)]
    original_text: Option<&'a RawValue>,
    #[serde(borrow, default)]
    text: Option<&'a RawValue>,
    /// A frame's.
    #[serde(borrow, default)]
    name: Option<&'a RawValue>,
    #[serde(borrow, default)]
    is_deleted: Option<&'a RawValue>,
    #[serde(borrow, default, rename = "type")]
    kind: Option<&'a RawValue>,
    #[serde(borrow, default)]
    custom_data: Option<&'a RawValue>,
}

impl<'a> Element<'a> {
    /// The vault file that a picture came from, `customData.rocky.file`
    /// (`picture-file.ts` in the drawing plugin's page).
    fn file(&self) -> Option<&'a RawValue> {
        if !is_string(self.kind?, "image") {
            return None;
        }
        let entry = |object: &'a RawValue, key: &str| {
            serde_json::from_str::<Entries>(object.get()).ok()?.get(key)
        };
        entry(entry(self.custom_data?, "rocky")?, "file")
    }
}

/// A string of a drawing: what it says, and where it is written, quotes and
/// all.
pub(crate) struct Said {
    pub text: String,
    pub place: Range<usize>,
}

/// The text of an element, as the user typed it.
pub(crate) struct DrawnText {
    pub said: Said,
    /// Where it is again, with the line breaks of its box.
    pub wrapped: Option<Range<usize>>,
    /// The change that tells the drawing's page to give the element the size
    /// of its text (`measure.ts` there), which only a page can tell.
    pub unmeasured: (Range<usize>, String),
}

const UNMEASURED: &str = "\"rocky\":{\"unmeasured\":true}";

/// A drawing's text, taken apart.
pub(crate) struct Drawing<'a> {
    text: &'a str,
    entries: Entries<'a>,
}

impl<'a> Drawing<'a> {
    /// `None` for an empty file, which is an empty drawing. Fails, saying why,
    /// for anything Excalidraw would not open.
    pub fn parse(text: &'a str) -> Result<Option<Self>, String> {
        if text.trim().is_empty() {
            return Ok(None);
        }
        let entries: Entries = serde_json::from_str(text)
            .map_err(|error| format!("the file is not an Excalidraw drawing ({error})"))?;
        let is_drawing = entries
            .get("type")
            .is_some_and(|kind| is_string(kind, "excalidraw"))
            && entries
                .get("elements")
                .is_some_and(|elements| elements.get().starts_with('['));
        if !is_drawing {
            return Err("the file is not an Excalidraw drawing".into());
        }
        Ok(Some(Self { text, entries }))
    }

    /// Where `raw`, a part of the drawing, is in its text.
    fn range(&self, raw: &RawValue) -> Range<usize> {
        let start = raw.get().as_ptr() as usize - self.text.as_ptr() as usize;
        start..start + raw.get().len()
    }

    /// Where the properties are: their entry, and the object in it.
    pub fn header(&self) -> Option<HeaderSpan> {
        let (key, value) = self.entries.0[self.entries.position(KEY)?];
        let value = self.range(value);
        Some(HeaderSpan {
            whole: self.range(key).start..value.end,
            yaml: value,
        })
    }

    /// The properties, when they are keys and values. None at all are none.
    pub fn properties(&self) -> Option<Properties> {
        let Some(value) = self.entries.get(KEY) else {
            return Some(Properties::default());
        };
        match serde_json::from_str(value.get()).ok()? {
            Value::Map(entries) => Some(Properties::from_entries(entries)),
            Value::Null => Some(Properties::default()),
            _ => None,
        }
    }

    /// The elements that are not deleted.
    fn elements(&self) -> Vec<Element<'a>> {
        self.placed_elements()
            .into_iter()
            .map(|(_, one)| one)
            .collect()
    }

    /// The same, each with its own JSON.
    fn placed_elements(&self) -> Vec<(&'a RawValue, Element<'a>)> {
        let raw: Vec<&'a RawValue> = self
            .entries
            .get("elements")
            .and_then(|elements| serde_json::from_str(elements.get()).ok())
            .unwrap_or_default();
        raw.into_iter()
            .filter_map(|raw| Some((raw, serde_json::from_str::<Element>(raw.get()).ok()?)))
            .filter(|(_, element)| element.is_deleted.is_none_or(|raw| raw.get() != "true"))
            .collect()
    }

    fn said(&self, raw: &RawValue) -> Option<Said> {
        Some(Said {
            text: string(raw)?,
            place: self.range(raw),
        })
    }

    /// The strings in the values of the properties, however deep.
    pub fn property_values(&self) -> Vec<Said> {
        self.property_strings().1
    }

    pub fn property_keys(&self) -> Vec<Said> {
        self.property_strings().0
    }

    fn property_strings(&self) -> (Vec<Said>, Vec<Said>) {
        let (mut keys, mut values) = (Vec::new(), Vec::new());
        let mut left: Vec<&'a RawValue> = self.entries.get(KEY).into_iter().collect();
        while let Some(raw) = left.pop() {
            match raw.get().as_bytes().first() {
                Some(b'"') => values.extend(self.said(raw)),
                Some(b'[') => left.extend(
                    serde_json::from_str::<Vec<&'a RawValue>>(raw.get()).unwrap_or_default(),
                ),
                Some(b'{') => {
                    if let Ok(entries) = serde_json::from_str::<Entries<'a>>(raw.get()) {
                        for (key, value) in entries.0 {
                            keys.extend(self.said(key));
                            left.push(value);
                        }
                    }
                }
                _ => {}
            }
        }
        (keys, values)
    }

    /// The names of the frames, and the link that each element can have.
    pub fn names_and_links(&self) -> Vec<Said> {
        let elements = self.elements().into_iter();
        let raw = elements.flat_map(|element| [element.name, element.link]);
        raw.flatten().filter_map(|raw| self.said(raw)).collect()
    }

    pub fn texts(&self) -> Vec<DrawnText> {
        let elements = self.placed_elements().into_iter();
        elements
            .filter_map(|(raw, element)| {
                let original = element.original_text.and_then(|raw| self.said(raw));
                let text = element.text.and_then(|raw| self.said(raw));
                let (said, wrapped) = match (original, text) {
                    (Some(original), text) => (original, text.map(|text| text.place)),
                    (None, text) => (text?, None),
                };
                let unmeasured = match element.custom_data {
                    Some(data) if data.get().starts_with('{') => {
                        let inside = self.range(data).start + 1;
                        let comma = if data.get()[1..].trim_start().starts_with('}') {
                            ""
                        } else {
                            ","
                        };
                        (inside..inside, format!("{UNMEASURED}{comma}"))
                    }
                    Some(data) => (self.range(data), format!("{{{UNMEASURED}}}")),
                    None => {
                        let inside = self.range(raw).start + 1;
                        (inside..inside, format!("\"customData\":{{{UNMEASURED}}},"))
                    }
                };
                Some(DrawnText {
                    said,
                    wrapped,
                    unmeasured,
                })
            })
            .collect()
    }

    /// The links into the vault: those in its properties, as in any note, the
    /// one each element can have, and the file a picture came from.
    pub fn links(&self) -> Vec<Link> {
        let mut links = self
            .header()
            .map(|header| property_links(self.text, header.yaml))
            .unwrap_or_default();
        let mut add = |raw: &'a RawValue, link: Option<Link>| {
            links.extend(link.map(|link| {
                // Inside the quotes.
                let start = self.range(raw).start + 1;
                let written = &raw.get()[1..];
                Link {
                    range: start + written_offset(written, link.range.start)
                        ..start + written_offset(written, link.range.end),
                    ..link
                }
            }));
        };
        for element in self.elements() {
            if let Some(raw) = element.link {
                add(raw, element_link(raw));
            }
            if let Some(raw) = element.file() {
                add(raw, element_file(raw));
            }
        }
        links
    }

    /// What a search looks in: the text drawn, and the properties, one to a
    /// line.
    pub fn searched_text(&self) -> String {
        let mut lines: Vec<String> = Vec::new();
        for (key, value) in self.properties().unwrap_or_default().entries() {
            lines.push(match value {
                Value::Null => key.to_owned(),
                Value::String(value) => format!("{key}: {value}"),
                Value::List(items) => {
                    let items: Vec<String> = items.iter().map(plain).collect();
                    format!("{key}: {}", items.join(", "))
                }
                value => format!("{key}: {}", plain(value)),
            });
        }
        for element in self.elements() {
            let text = element.original_text.or(element.text).or(element.name);
            lines.extend(text.and_then(string));
        }
        lines.join("\n")
    }

    /// The drawing's text with `properties` in place of its own, which are
    /// keys and values. Those that are the same keep their text.
    pub fn with_properties(&self, properties: &Properties) -> String {
        let old = self.properties().unwrap_or_default();
        let kept = |((key, value), (name, old)): ((&str, &Value), (&str, &Value))| {
            key == name && same(old, value)
        };
        if properties.entries().count() == old.entries().count()
            && properties.entries().zip(old.entries()).all(kept)
        {
            return self.text.to_owned();
        }
        let place = self.entries.position(KEY);
        let [before, after] = match (place, properties.is_empty()) {
            (Some(at), true) => return self.without_entry(at),
            (Some(at), false) => {
                let value = self.range(self.entries.0[at].1);
                [&self.text[..value.start], &self.text[value.end..]]
            }
            (None, _) => {
                let first = self.range(self.entries.0[0].0).start;
                [&self.text[..first], &self.text[first..]]
            }
        };
        let entry =
            &self.text[..place.map_or(before.len(), |at| self.range(self.entries.0[at].0).start)];
        // What each entry of the file starts with: a new line and its indent,
        // or nothing in a file on one line.
        let margin = &entry[entry.trim_end().len()..];
        let written: Entries = self
            .entries
            .get(KEY)
            .and_then(|value| serde_json::from_str(value.get()).ok())
            .unwrap_or(Entries(Vec::new()));
        let object = object(properties, &old, &written, margin);
        match place {
            Some(_) => [before, &object, after].concat(),
            None => {
                let space = if margin.is_empty() { "" } else { " " };
                format!("{before}\"{KEY}\":{space}{object},{margin}{after}")
            }
        }
    }

    /// The text without its entry `at`. A drawing always has others.
    fn without_entry(&self, at: usize) -> String {
        let entries = &self.entries.0;
        let gone = match entries.get(at + 1) {
            Some((next, _)) => self.range(entries[at].0).start..self.range(next).start,
            None => self.range(entries[at - 1].1).end..self.range(entries[at].1).end,
        };
        [&self.text[..gone.start], &self.text[gone.end..]].concat()
    }
}

/// The JSON object of `properties`, on lines that start with `margin`, or on
/// one. Those that `old` has too stay as they are `written`.
fn object(properties: &Properties, old: &Properties, written: &Entries, margin: &str) -> String {
    let indent = margin.rsplit('\n').next().unwrap_or_default();
    let on_lines = margin.contains('\n');
    let inner = format!("{margin}{indent}");
    let entries: Vec<String> = properties
        .entries()
        .map(|(key, value)| {
            let kept = written
                .get(key)
                .filter(|_| old.get(key).is_some_and(|old| same(old, value)));
            let value = match kept {
                Some(kept) => kept.get().to_owned(),
                None if on_lines => pretty(value, indent).replace('\n', &inner),
                None => plain_json(value),
            };
            let space = if on_lines { " " } else { "" };
            let key = plain_json(&key);
            if on_lines {
                format!("{inner}{key}:{space}{value}")
            } else {
                format!("{key}:{space}{value}")
            }
        })
        .collect();
    let end = if on_lines { margin } else { "" };
    format!("{{{}{end}}}", entries.join(","))
}

/// `value` as JSON on one line. Nothing a property can be fails to be written.
fn plain_json(value: &impl Serialize) -> String {
    serde_json::to_string(value).unwrap_or_else(|_| "null".into())
}

/// `value` as JSON with a line to each item, each level further in by `indent`.
fn pretty(value: &Value, indent: &str) -> String {
    let mut out = Vec::new();
    let formatter = serde_json::ser::PrettyFormatter::with_indent(indent.as_bytes());
    let mut serializer = serde_json::Serializer::with_formatter(&mut out, formatter);
    match value.serialize(&mut serializer) {
        Ok(()) => String::from_utf8(out).unwrap_or_default(),
        Err(_) => "null".into(),
    }
}

/// `value` as a person reads it.
fn plain(value: &Value) -> String {
    match value {
        Value::String(text) => text.clone(),
        value => plain_json(value),
    }
}

/// The text of `raw`, when it is a string.
fn string(raw: &RawValue) -> Option<String> {
    serde_json::from_str(raw.get()).ok()
}

fn is_string(raw: &RawValue, text: &str) -> bool {
    serde_json::from_str::<Cow<str>>(raw.get()).is_ok_and(|read| read == text)
}

/// `text` as it is written inside the quotes of a JSON string.
pub(crate) fn escape(text: &str) -> String {
    let quoted = plain_json(&text);
    quoted[1..quoted.len() - 1].to_owned()
}

/// The link into the vault that the `link` of an element is, read as the app
/// opens it (`drawing-link.ts`): a wikilink, or a path as in a Markdown link.
/// Its range is in the string's text.
fn element_link(raw: &RawValue) -> Option<Link> {
    let text = string(raw)?;
    let written = text.trim();
    let start = text.len() - text.trim_start().len();
    let link = match written.strip_prefix('!').unwrap_or(written) {
        wiki if wiki.starts_with("[[") => {
            let (link, _) = wikilink(&text, start + written.len() - wiki.len())?;
            Link {
                syntax: LinkSyntax::ElementWikilink,
                ..link
            }
        }
        _ if has_url_scheme(written) => return None,
        _ => Link {
            target: percent_decode(written),
            range: start..start + written.len(),
            syntax: LinkSyntax::ElementPath,
        },
    };
    (!link.target.is_empty() && !has_url_scheme(&link.target)).then_some(link)
}

/// The file that a picture says it came from: a path from the vault's root, as
/// it is, with a slash ahead.
fn element_file(raw: &RawValue) -> Option<Link> {
    let target = string(raw)?;
    target.starts_with('/').then_some(Link {
        range: 0..target.len(),
        target,
        syntax: LinkSyntax::ElementFile,
    })
}

/// Where the byte `at` of the text of a JSON string is in it as `written`,
/// inside its quotes.
fn written_offset(written: &str, at: usize) -> usize {
    let bytes = written.as_bytes();
    let (mut read, mut offset) = (0, 0);
    while read < at && offset < bytes.len() {
        if bytes[offset] != b'\\' {
            offset += 1;
            read += 1;
            continue;
        }
        let unit = |from: usize| {
            let digits = written.get(from + 2..from + 6)?;
            u32::from_str_radix(digits, 16).ok()
        };
        let (length, size) = match bytes.get(offset + 1) {
            Some(b'u') => match unit(offset).unwrap_or_default() {
                // Two of them make one character.
                0xD800..=0xDFFF => (12, 4),
                unit => (6, char::from_u32(unit).map_or(1, char::len_utf8)),
            },
            _ => (2, 1),
        };
        offset += length;
        read += size;
    }
    offset
}

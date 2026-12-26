//! Wikilinks in the properties of a note (ADR-0031, ADR-0037), such as
//! `up: "[[Rome]]"`: in any value, however it is quoted. A key, a comment and
//! the unquoted `up: [[Rome]]`, which YAML reads as a list in a list, hold
//! none. Also where the names and paths in `parents` are (ADR-0025), in any
//! note's header.

use std::borrow::Cow;
use std::ops::Range;

use serde_saphyr::granit_parser::{Event, Parser, ScalarStyle};

use crate::links::{Link, LinkSyntax};
use crate::properties::{HeaderFormat, Properties, Value, header_span};

/// How the YAML text around a link is quoted, so which characters of a new
/// target are escaped.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum YamlQuote {
    None,
    Single,
    Double,
}

impl YamlQuote {
    /// `target` as it is written inside these quotes.
    pub(crate) fn escape(self, target: &str) -> String {
        match self {
            Self::None => target.to_owned(),
            Self::Single => target.replace('\'', "''"),
            Self::Double => target.replace('\\', "\\\\").replace('"', "\\\""),
        }
    }

    /// The quotes of a YAML scalar in `style`.
    fn of(style: ScalarStyle) -> Self {
        match style {
            ScalarStyle::SingleQuoted => Self::Single,
            ScalarStyle::DoubleQuoted => Self::Double,
            _ => Self::None,
        }
    }

    /// `target` as a whole value inside these quotes. One without quotes gets
    /// them when it would read as something else, such as `2024` or `a, b`.
    pub(crate) fn escape_value(self, target: &str) -> String {
        let is_plain = || {
            let read = serde_saphyr::from_str::<Value>(&format!("[{target}]"));
            read.is_ok_and(|read| read == Value::List(vec![Value::String(target.to_owned())]))
        };
        if self == Self::None && !is_plain() {
            return format!("\"{}\"", Self::Double.escape(target));
        }
        self.escape(target)
    }

    /// The text that `raw`, written inside these quotes, stands for.
    fn read(self, raw: &str) -> Option<Cow<'_, str>> {
        let escape = match self {
            Self::None => '\n',
            Self::Single => '\'',
            Self::Double => '\\',
        };
        if !raw.contains([escape, '\n']) {
            return Some(Cow::Borrowed(raw));
        }
        let quoted = match self {
            // A line break in unquoted text reads as a space.
            Self::None => {
                let words: Vec<&str> = raw.split_whitespace().collect();
                return Some(Cow::Owned(words.join(" ")));
            }
            Self::Single => format!("'{raw}'"),
            Self::Double => format!("\"{raw}\""),
        };
        serde_saphyr::from_str(&quoted).ok().map(Cow::Owned)
    }
}

/// The wikilinks in the properties of a note's `text`, in source order.
pub(crate) fn header_links(text: &str, format: HeaderFormat) -> Vec<Link> {
    header_span(text, format).map_or_else(Vec::new, |header| property_links(text, header.yaml))
}

/// The wikilinks in the values of the YAML at `yaml` in `text`, in source
/// order. None when it is not valid YAML: the note has no properties then.
pub(crate) fn property_links(text: &str, yaml: Range<usize>) -> Vec<Link> {
    let (source, offset) = (&text[yaml.clone()], yaml.start);
    let mut links = Vec::new();
    if !source.contains("[[") {
        return links;
    }
    // Per open collection, whether its next node is a key. A list has none.
    let mut open: Vec<Option<bool>> = Vec::new();
    for next in Parser::new_from_str(source) {
        let Ok((event, span)) = next else {
            return Vec::new();
        };
        let is_key = open.last() == Some(&Some(true));
        match event {
            Event::MappingEnd | Event::SequenceEnd => {
                open.pop();
                continue;
            }
            Event::Scalar(..)
            | Event::Alias(_)
            | Event::SequenceStart(..)
            | Event::MappingStart(..) => {
                if let Some(Some(key)) = open.last_mut() {
                    *key = !*key;
                }
            }
            _ => continue,
        }
        match event {
            Event::MappingStart(..) => open.push(Some(true)),
            Event::SequenceStart(..) => open.push(None),
            Event::Scalar(value, style, ..) if !is_key && value.contains("[[") => {
                let quote = YamlQuote::of(style);
                if let Some(range) = span.byte_range()
                    && let Some(raw) = source.get(range.clone())
                {
                    scalar_links(raw, offset + range.start, quote, &mut links);
                }
            }
            _ => {}
        }
    }
    links
}

/// The wikilinks in `raw`, one value as it is written, which starts at byte
/// `offset` of the note.
fn scalar_links(raw: &str, offset: usize, quote: YamlQuote, links: &mut Vec<Link>) {
    let mut from = 0;
    while let Some(found) = raw[from..].find("[[") {
        let start = from + found + 2;
        let Some(length) = raw[start..].find("]]") else {
            return;
        };
        let inner = &raw[start..start + length];
        // The innermost brackets are the link.
        if inner.contains("[[") {
            from = start;
            continue;
        }
        from = start + length + 2;
        let written = inner.split('|').next().unwrap_or(inner);
        let written = written.trim_end_matches('\\');
        let target = written.trim();
        let start = start + written.len() - written.trim_start().len();
        if let Some(read) = quote.read(target).filter(|read| !read.is_empty()) {
            links.push(Link {
                target: read.into_owned(),
                range: offset + start..offset + start + target.len(),
                syntax: LinkSyntax::Property(quote),
            });
        }
    }
}

/// The strings of the `parents` property, in order, given the note's
/// `properties` and where their YAML is in `text`. One whose place cannot be
/// told (a `<<` merge brings it in, say) has an empty range at the start of the
/// note, where writing a target breaks the header and so is never kept. One
/// that holds a wikilink is left to [`property_links`].
pub(crate) fn parent_links(text: &str, yaml: Range<usize>, properties: &Properties) -> Vec<Link> {
    let values = match properties.get("parents") {
        Some(Value::List(items)) => items.as_slice(),
        Some(value) => std::slice::from_ref(value),
        None => return Vec::new(),
    };
    let places = parent_places(&text[yaml.clone()])
        .filter(|places| places.len() == values.len())
        .unwrap_or_default();
    values
        .iter()
        .enumerate()
        .filter_map(|(at, value)| {
            let Value::String(target) = value else {
                return None;
            };
            if target.contains("[[") {
                return None;
            }
            let (range, quote) = match places.get(at) {
                Some((range, quote)) => (yaml.start + range.start..yaml.start + range.end, *quote),
                None => (0..0, YamlQuote::None),
            };
            Some(Link {
                target: target.clone(),
                range,
                syntax: LinkSyntax::Parent(quote),
            })
        })
        .collect()
}

/// Where each item of the top-level `parents` is in `yaml`, inside its quotes.
/// A single value counts as a list of one.
fn parent_places(yaml: &str) -> Option<Vec<(Range<usize>, YamlQuote)>> {
    let mut places = Vec::new();
    // How many collections are open, and whether the outermost one is at a
    // key, at the value of `parents`, or inside it.
    let mut open = 0;
    let (mut at_key, mut at_parents, mut inside) = (true, false, false);
    for next in Parser::new_from_str(yaml) {
        let (event, span) = next.ok()?;
        let starts = matches!(event, Event::SequenceStart(..) | Event::MappingStart(..));
        let quote = match &event {
            Event::MappingEnd | Event::SequenceEnd => {
                open -= 1;
                if inside && open == 1 {
                    return Some(places);
                }
                continue;
            }
            Event::Scalar(_, style, ..) => YamlQuote::of(*style),
            _ if starts || matches!(event, Event::Alias(_)) => YamlQuote::None,
            _ => continue,
        };
        let is_value = open == 1 && !inside && !at_key;
        if open == 1 && !inside {
            if at_key {
                at_parents = matches!(&event, Event::Scalar(name, ..) if name == "parents");
            }
            at_key = !at_key;
        }
        if is_value && at_parents && matches!(event, Event::SequenceStart(..)) {
            inside = true;
        } else if (is_value && at_parents) || (inside && open == 2) {
            let range = span.byte_range()?;
            let written = yaml.get(range.clone())?.trim_end();
            let quotes = usize::from(quote != YamlQuote::None);
            let end = range.start + written.len();
            places.push((range.start + quotes..end.checked_sub(quotes)?, quote));
            if !inside {
                return Some(places);
            }
        }
        open += i32::from(starts);
    }
    None
}

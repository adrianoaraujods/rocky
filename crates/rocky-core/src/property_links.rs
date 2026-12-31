//! Wikilinks in the properties of a note (ADR-0031, ADR-0037), such as
//! `up: "[[Rome]]"`: in any value, however it is quoted. A key, a comment and
//! the unquoted `up: [[Rome]]`, which YAML reads as a list in a list, hold
//! none.

use std::borrow::Cow;
use std::ops::Range;

use serde_saphyr::granit_parser::{Event, Parser, ScalarStyle};

use crate::links::{Link, LinkSyntax};
use crate::properties::{HeaderFormat, header_span};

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

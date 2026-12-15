//! A note's properties (ADR-0020), read from and written into text the
//! editor holds, without a vault: the server's side of `readProperties` and
//! `writeProperties` in `@rocky/client`. Mirrors the Tauri shell's
//! `properties.rs` and `rocky-wasm`, so every transport answers alike.

use rocky_core::{HeaderFormat, NoteHeader, Properties, Value};
use serde::{Deserialize, Serialize};

/// `Property` in `@rocky/client`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Entry {
    key: String,
    value: Value,
}

/// A UTF-16 range, as JS strings count.
#[derive(Debug, PartialEq, Serialize)]
pub struct Range16 {
    from: usize,
    to: usize,
}

#[derive(Debug, PartialEq, Serialize)]
pub struct ErrorAt {
    message: String,
    from: usize,
    to: usize,
}

/// `NoteProperties` in `@rocky/client`.
#[derive(Debug, PartialEq, Serialize)]
pub struct NoteProperties {
    properties: Vec<Entry>,
    title: Option<String>,
    header: Option<Range16>,
    error: Option<ErrorAt>,
}

/// The properties in a note's `text`.
pub fn read(text: &str, markdown: bool) -> NoteProperties {
    let header = NoteHeader::parse_as(text, format(markdown));
    let utf16 = |byte: usize| text[..byte].encode_utf16().count();
    NoteProperties {
        title: header.properties().title().map(str::to_owned),
        header: header.range().map(|range| Range16 {
            from: utf16(range.start),
            to: utf16(range.end),
        }),
        error: header.error().map(|error| ErrorAt {
            message: error.message.clone(),
            from: utf16(error.range.start),
            to: utf16(error.range.end),
        }),
        properties: header
            .properties()
            .entries()
            .map(|(key, value)| Entry {
                key: key.to_owned(),
                value: value.clone(),
            })
            .collect(),
    }
}

/// `text` with its properties replaced by `properties` (see
/// `rocky_core::Properties::write_to`).
pub fn write(
    text: &str,
    properties: Vec<Entry>,
    markdown: bool,
) -> rocky_core::Result<String> {
    Properties::from_entries(properties.into_iter().map(|entry| (entry.key, entry.value)))
        .write_as(text, format(markdown))
}

/// Where the note keeps its properties: Markdown frontmatter or a Typst header.
fn format(markdown: bool) -> HeaderFormat {
    if markdown {
        HeaderFormat::Markdown
    } else {
        HeaderFormat::Typst
    }
}

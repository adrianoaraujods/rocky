//! A note's properties (ADR-0020), read from and written into text the
//! editor holds, without a vault: the native side of `readProperties` and
//! `writeProperties` in `@rocky/client`. Mirrors `rocky-wasm`'s
//! `readProperties` and `writeProperties`, so both transports answer alike.

use rocky_core::{HeaderFormat, NoteHeader, Properties, Value};
use serde::{Deserialize, Serialize};

use crate::vault::CommandError;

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
#[tauri::command]
pub fn read_properties(text: String, markdown: Option<bool>) -> NoteProperties {
    read(&text, markdown.unwrap_or(false))
}

/// `text` with its properties replaced by `properties` (see
/// `rocky_core::Properties::write_to`).
#[tauri::command]
pub fn write_properties(
    text: String,
    properties: Vec<Entry>,
    markdown: Option<bool>,
) -> Result<String, CommandError> {
    Ok(write(&text, properties, markdown.unwrap_or(false))?)
}

fn read(text: &str, markdown: bool) -> NoteProperties {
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

fn write(text: &str, properties: Vec<Entry>, markdown: bool) -> rocky_core::Result<String> {
    Properties::from_entries(properties.into_iter().map(|entry| (entry.key, entry.value)))
        .write_as(text, format(markdown))
}

fn format(markdown: bool) -> HeaderFormat {
    if markdown {
        HeaderFormat::Markdown
    } else {
        HeaderFormat::Typst
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[test]
    fn properties_reach_the_webview_as_the_client_types_them() {
        let text = "/*---\ntitle: Café\ntags: [a, b]\n---*/\n= Body\n";

        let read = serde_json::to_value(read(text, false)).unwrap();

        // UTF-16 offsets, as JS strings count them: "é" is two bytes but one
        // UTF-16 unit.
        let end = NoteHeader::parse(text).range().unwrap().end;

        assert_eq!(
            read,
            json!({
                "properties": [
                    { "key": "title", "value": "Café" },
                    { "key": "tags", "value": ["a", "b"] },
                ],
                "title": "Café",
                "header": { "from": 0, "to": end - 1 },
                "error": null,
            })
        );
    }

    #[test]
    fn written_properties_replace_the_header_and_keep_the_rest() {
        let properties: Vec<Entry> = serde_json::from_value(json!([
            { "key": "title", "value": "Plans" },
            { "key": "done", "value": true },
        ]))
        .unwrap();

        let text = write("= Body\n", properties, false).unwrap();

        assert_eq!(read(&text, false).title.as_deref(), Some("Plans"));
        assert!(text.ends_with("= Body\n"));
    }

    #[test]
    fn properties_that_cannot_be_written_fail_as_invalid_properties() {
        let unclosed = "/*---\ntitle: Open\n= Body\n";

        let error = write(unclosed, vec![], false).unwrap_err();

        assert!(matches!(error, rocky_core::Error::InvalidProperties(_)));
        let error = serde_json::to_value(CommandError::from(error)).unwrap();
        assert_eq!(error["code"], "InvalidProperties");
    }
}

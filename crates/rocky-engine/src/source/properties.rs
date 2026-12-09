// Added by Rocky (not from Typbase).

//! A note's properties header (ADR-0020): YAML between a first line `/*---`
//! and the first later line that is `---*/`, trailing whitespace allowed on
//! both. `rocky-core` parses the YAML; the engine only has to make sure the
//! header compiles as one comment whatever the YAML holds (a `/*` would open
//! a nested comment, a `*/` would end it early).

use std::borrow::Cow;

const OPEN: &str = "/*---";
const CLOSE: &str = "---*/";

/// Byte offset just past the header's closing `---*/`, when `text` starts
/// with a closed header.
fn header_end(text: &str) -> Option<usize> {
    let first_end = text.find('\n')?;
    if text[..first_end].trim_end() != OPEN {
        return None;
    }
    let mut line_start = first_end + 1;
    while line_start < text.len() {
        let line_end = text[line_start..]
            .find('\n')
            .map_or(text.len(), |at| line_start + at);
        let line = text[line_start..line_end].trim_end();
        if line == CLOSE {
            return Some(line_start + line.len());
        }
        line_start = line_end + 1;
    }
    None
}

/// `text` with the inside of its header blanked, so the header is a plain
/// `/* … */` comment. Every byte keeps its offset: blanked bytes become
/// spaces and line breaks stay, so the result is still UTF-8 and maps onto
/// `text` byte for byte. Text without a closed header comes back as is.
#[must_use]
pub fn mask_header(text: &str) -> Cow<'_, str> {
    let Some(end) = header_end(text) else {
        return Cow::Borrowed(text);
    };
    let mut bytes = text.as_bytes().to_vec();
    for byte in &mut bytes[2..end - 2] {
        if *byte != b'\n' && *byte != b'\r' {
            *byte = b' ';
        }
    }
    // Only ASCII bytes were written, over whole characters (the header's own
    // delimiters are ASCII), so the bytes are still UTF-8.
    Cow::Owned(String::from_utf8(bytes).unwrap_or_else(|_| text.to_owned()))
}

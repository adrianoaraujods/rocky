//! The UTF-8 byte order mark some editors start a file with. It belongs to the
//! file, not to its text: Rocky reads and shows text without it, so offsets,
//! headers and headings are as in a file that has none, and puts it back when
//! it saves a file that has one.

use std::borrow::Cow;

const MARK: &str = "\u{feff}";

/// Whether the file holding `bytes` starts with a byte order mark.
pub(crate) fn is_marked(bytes: &[u8]) -> bool {
    bytes.starts_with(MARK.as_bytes())
}

/// The text in `bytes`, without a byte order mark. What is not UTF-8 is
/// replaced.
pub(crate) fn text_of(bytes: &[u8]) -> Cow<'_, str> {
    String::from_utf8_lossy(bytes.strip_prefix(MARK.as_bytes()).unwrap_or(bytes))
}

/// The bytes of a file holding `text`, with a byte order mark when it is
/// `marked`.
pub(crate) fn bytes_of(text: &str, marked: bool) -> Cow<'_, [u8]> {
    if marked && !text.starts_with(MARK) {
        Cow::Owned([MARK, text].concat().into_bytes())
    } else {
        Cow::Borrowed(text.as_bytes())
    }
}

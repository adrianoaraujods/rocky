//! Full-text search (issue #71): note content, with the matching lines as
//! context. The filesystem stays the source of truth, so a search reads the
//! indexed notes as they are now rather than maintaining a second text index.

use serde::Serialize;

use crate::VaultPath;

/// A note whose content matches a full-text search.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct SearchResult {
    /// The matching note's vault-relative path.
    pub path: VaultPath,
    /// Every line containing the query, in source order.
    pub matches: Vec<SearchMatch>,
}

/// One line of context for a full-text search match.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct SearchMatch {
    /// The line's one-based number in the note.
    pub line: usize,
    /// The complete matching line, with its original casing.
    pub context: String,
}

/// The lines in `text` containing `query`, case-insensitively.
pub(crate) fn search_note(text: &str, query: &str) -> Vec<SearchMatch> {
    text.lines()
        .enumerate()
        .filter(|(_, line)| line.to_lowercase().contains(query))
        .map(|(index, line)| SearchMatch {
            line: index + 1,
            context: line.to_owned(),
        })
        .collect()
}

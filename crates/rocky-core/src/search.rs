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
    /// The line's one-based number in the note, or in its page.
    pub line: usize,
    /// The one-based page, for a file whose text a plugin extracted (a PDF);
    /// absent for a note.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub page: Option<usize>,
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
            page: None,
            context: line.to_owned(),
        })
        .collect()
}

/// The lines of a file's extracted `pages` containing `query`, each with its
/// page (one-based) and its line within the page.
pub(crate) fn search_pages(pages: &[String], query: &str) -> Vec<SearchMatch> {
    pages
        .iter()
        .enumerate()
        .flat_map(|(index, page)| {
            search_note(page, query)
                .into_iter()
                .map(move |found| SearchMatch {
                    page: Some(index + 1),
                    ..found
                })
        })
        .collect()
}

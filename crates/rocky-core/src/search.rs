//! Full-text search (issue #71): note content, with the matching lines as
//! context. Reading thousands of notes takes seconds in a browser, so the vault
//! index keeps their text in memory (`Index::insert_file`) and a search goes
//! through that. The filesystem stays the source of truth: the text follows
//! Rocky's own writes at once and other programs' with the watcher's sweep.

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

/// The lines in `text` containing `query`, which is in lower case, whatever
/// the case of the text.
pub(crate) fn search_note(text: &str, query: &str) -> Vec<SearchMatch> {
    let folded = text.to_lowercase();
    if !folded.contains(query) {
        return Vec::new();
    }
    // No letter changes to or from a line break, so the lines stay in step.
    text.lines()
        .zip(folded.lines())
        .enumerate()
        .filter(|(_, (_, folded))| folded.contains(query))
        .map(|(index, (line, _))| SearchMatch {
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

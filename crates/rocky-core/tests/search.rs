//! Full-text search (issue #71) through the `rocky-core` public API against
//! the in-memory storage backend. Every test runs natively and on wasm32.

mod support;

use rocky_core::{MemoryStorage, Vault, VaultPath};
use support::async_test;

fn path(path: &str) -> VaultPath {
    VaultPath::new(path).unwrap()
}

async fn vault(files: &[(&str, &str)]) -> Vault<MemoryStorage> {
    Vault::open(MemoryStorage::with_files(
        files.iter().map(|(path, text)| (*path, text.as_bytes())),
    ))
    .await
    .unwrap()
}

async_test! {
    async fn search_finds_note_content_and_returns_each_matching_line_as_context() {
        let vault = vault(&[
            ("Work/Plan.typ", "= Plan\nFirst milestone\n\nThe MILESTONE ships Friday\n"),
            ("Ideas.typ", "Nothing relevant here\n"),
            ("Journal.typ", "A milestone reached\n"),
        ])
        .await;

        let found = vault.search("milestone").await.unwrap();

        assert_eq!(found.len(), 2);
        assert_eq!(found[0].path, path("Journal.typ"));
        assert_eq!(found[0].matches.len(), 1);
        assert_eq!(found[0].matches[0].line, 1);
        assert_eq!(found[0].matches[0].context, "A milestone reached");
        assert_eq!(found[1].path, path("Work/Plan.typ"));
        assert_eq!(found[1].matches.len(), 2);
        assert_eq!(found[1].matches[0].line, 2);
        assert_eq!(found[1].matches[0].context, "First milestone");
        assert_eq!(found[1].matches[1].line, 4);
        assert_eq!(found[1].matches[1].context, "The MILESTONE ships Friday");
    }

    async fn search_is_case_insensitive_without_changing_the_context() {
        let vault = vault(&[("Ideas.typ", "Rocky keeps PLAIN Typst notes\n")])
            .await;

        let found = vault.search("plain typst").await.unwrap();

        assert_eq!(found.len(), 1);
        assert_eq!(found[0].matches[0].context, "Rocky keeps PLAIN Typst notes");
    }

    async fn only_notes_are_searched_and_an_empty_query_has_no_results() {
        let vault = vault(&[
            ("Ideas.typ", "searchable\n"),
            ("notes.md", "searchable\n"),
            ("image.png", "searchable\n"),
            (".rocky/hidden.typ", "searchable\n"),
        ])
        .await;

        let found = vault.search("searchable").await.unwrap();
        assert_eq!(found.len(), 1);
        assert_eq!(found[0].path, path("Ideas.typ"));
        assert!(vault.search("").await.unwrap().is_empty());
        assert!(vault.search("   ").await.unwrap().is_empty());
        assert!(vault.search("absent").await.unwrap().is_empty());
    }

    async fn search_follows_note_writes() {
        let mut vault = vault(&[("Ideas.typ", "before\n")]).await;
        assert!(vault.search("needle").await.unwrap().is_empty());

        vault
            .write_note(&path("Ideas.typ"), "before\na needle now\n")
            .await
            .unwrap();

        let found = vault.search("needle").await.unwrap();
        assert_eq!(found.len(), 1);
        assert_eq!(found[0].matches[0].line, 2);
        assert_eq!(found[0].matches[0].context, "a needle now");
    }
}

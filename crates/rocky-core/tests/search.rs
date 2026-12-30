//! Full-text search (issue #71) through the `rocky-core` public API against
//! the in-memory storage backend. Every test runs natively and on wasm32.

mod support;

use rocky_core::{MemoryStorage, Settings, Storage as _, Vault, VaultPath};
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

async fn found(vault: &Vault<MemoryStorage>, query: &str) -> Vec<String> {
    let results = vault.search(query).await.unwrap();
    results.into_iter().map(|found| found.path.into()).collect()
}

fn listed(vault: &Vault<MemoryStorage>) -> Vec<String> {
    let notes = vault.list_notes();
    notes.into_iter().map(|note| note.path.into()).collect()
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

    async fn hidden_notes_are_found_only_when_the_settings_include_them() {
        let mut vault = vault(&[
            ("Ideas.typ", "searchable\n"),
            (".Secret.typ", "searchable\n"),
            (".notes/Deep/Plan.typ", "searchable\n"),
            ("Work/.old/Draft.typ", "searchable\n"),
        ])
        .await;
        let shown = ["Ideas.typ"];
        let all = [".Secret.typ", ".notes/Deep/Plan.typ", "Ideas.typ", "Work/.old/Draft.typ"];
        assert_eq!(found(&vault, "searchable").await, shown);
        assert_eq!(listed(&vault), shown);

        // Showing them in the tree is a choice of its own.
        let settings = Settings { show_hidden_files: true, ..Settings::default() };
        vault.write_settings(settings).await.unwrap();
        assert_eq!(found(&vault, "searchable").await, shown);
        assert_eq!(listed(&vault), shown);

        let settings = Settings { include_hidden_in_search: true, ..Settings::default() };
        vault.write_settings(settings).await.unwrap();
        assert_eq!(found(&vault, "searchable").await, all);
        assert_eq!(listed(&vault), all);
    }

    async fn the_text_of_a_hidden_file_is_found_only_when_the_settings_include_it() {
        let mut vault = vault(&[(".papers/Paper.pdf", "%PDF")]).await;
        let paper = path(".papers/Paper.pdf");
        let hash = vault.content_hash(&paper).await.unwrap().unwrap();
        vault.set_text(&paper, vec!["searchable".into()], &hash).await.unwrap();
        assert!(found(&vault, "searchable").await.is_empty());

        let settings = Settings { include_hidden_in_search: true, ..Settings::default() };
        vault.write_settings(settings).await.unwrap();
        assert_eq!(found(&vault, "searchable").await, [".papers/Paper.pdf"]);
    }

    async fn links_with_a_hidden_note_work_and_follow_its_rename() {
        let vault = vault(&[
            ("Ideas.typ", "#link(\".Secret\")[secret]\n"),
            (".Secret.typ", "hidden\n"),
        ])
        .await;
        let backlinks = vault.backlinks(&path(".Secret.typ")).await.unwrap();
        assert_eq!(backlinks.len(), 1);

        let rewrites = vault
            .rename_rewrites(&path(".Secret.typ"), ".Private")
            .await
            .unwrap();
        assert_eq!(rewrites.len(), 1);
        assert_eq!(rewrites[0].note, path("Ideas.typ"));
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

    async fn search_matches_letters_beyond_ascii_in_either_case_and_keeps_accents_apart() {
        let vault = vault(&[(
            "Notas.typ",
            "Uma AÇÃO rápida\r\num acao sem acento\r\nΟΔΟΣ\r\nİstanbul e ação\r\n300 \u{212a}elvin",
        )])
        .await;

        let lines = |query: &'static str| {
            let vault = &vault;
            async move {
                let found = vault.search(query).await.unwrap();
                found
                    .into_iter()
                    .flat_map(|result| result.matches)
                    .map(|found| (found.line, found.context))
                    .collect::<Vec<_>>()
            }
        };
        assert_eq!(
            lines("Ação").await,
            [(1, "Uma AÇÃO rápida".to_owned()), (4, "İstanbul e ação".to_owned())]
        );
        assert_eq!(lines("acao").await, [(2, "um acao sem acento".to_owned())]);
        assert_eq!(lines("οδοσ").await, []);
        assert_eq!(lines("ΟΔΟΣ").await, [(3, "ΟΔΟΣ".to_owned())]);
        assert_eq!(lines("kelvin").await, [(5, "300 \u{212a}elvin".to_owned())]);
        assert_eq!(lines("KELVIN").await.len(), 1);
        assert_eq!(lines("i\u{307}stanbul").await.len(), 1);
        assert_eq!(lines("STANBUL").await, [(4, "İstanbul e ação".to_owned())]);
    }

    // The text a search goes through follows everything that happens to the
    // notes, in Rocky and outside it.
    async fn search_follows_renames_trash_and_external_changes() {
        let storage = MemoryStorage::with_files([
            ("Ideas.typ", b"a needle\n".as_slice()),
            ("Plan.typ", b"nothing\n".as_slice()),
        ]);
        let mut vault = Vault::open(storage.clone()).await.unwrap();

        let renamed = vault.rename(&path("Ideas.typ"), "Thoughts").await.unwrap();
        assert_eq!(paths(&vault, "needle").await, std::slice::from_ref(&renamed));
        vault.trash(&renamed).await.unwrap();
        assert!(paths(&vault, "needle").await.is_empty());

        storage.write(&path("Plan.typ"), b"one needle\n").await.unwrap();
        storage.write(&path("New.typ"), b"two needles\n").await.unwrap();
        vault.rescan().await.unwrap();
        assert_eq!(paths(&vault, "needle").await, [path("New.typ"), path("Plan.typ")]);

        storage.delete(&path("New.typ")).await.unwrap();
        vault.rescan().await.unwrap();
        assert_eq!(paths(&vault, "needle").await, [path("Plan.typ")]);
    }

    async fn notes_that_do_not_fit_in_memory_are_searched_all_the_same() {
        let storage = MemoryStorage::with_files([
            ("A.typ", b"a needle\n".as_slice()),
            ("B.typ", b"the NEEDLE\n".as_slice()),
            ("C.typ", b"nothing\n".as_slice()),
        ]);
        let mut vault = Vault::open(storage.clone()).await.unwrap();
        let whole = vault.search("needle").await.unwrap();

        // Room for one of the two.
        vault.set_text_budget(12);
        assert_eq!(vault.search("needle").await.unwrap(), whole);
        vault.write_note(&path("B.typ"), "the NEEDLE\n").await.unwrap();
        vault.write_note(&path("A.typ"), "a needle\n").await.unwrap();
        assert_eq!(vault.search("needle").await.unwrap(), whole);

        // One deleted outside Rocky, and one that is not text, are no reason
        // to fail.
        storage.delete(&path("A.typ")).await.unwrap();
        storage.write(&path("C.typ"), b"needle \xff\n").await.unwrap();
        assert_eq!(paths(&vault, "needle").await, [path("B.typ"), path("C.typ")]);
    }
}

async fn paths(vault: &Vault<MemoryStorage>, query: &str) -> Vec<VaultPath> {
    let found = vault.search(query).await.unwrap();
    found.into_iter().map(|result| result.path).collect()
}

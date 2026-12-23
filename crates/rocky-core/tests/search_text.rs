//! Opt-in text for non-note files in full-text search (issue #94): a plugin
//! extracts the text of its document type (PDF pages), the vault keeps it in
//! the index and search finds it. Every test runs natively and on wasm32.

mod support;

use rocky_core::{Error, MemoryStorage, Storage as _, Vault, VaultPath};
use support::async_test;

fn path(path: &str) -> VaultPath {
    VaultPath::new(path).unwrap()
}

fn pages(pages: &[&str]) -> Vec<String> {
    pages.iter().map(|page| (*page).to_owned()).collect()
}

async fn open_vault(files: &[(&str, &str)]) -> (Vault<MemoryStorage>, MemoryStorage) {
    let storage =
        MemoryStorage::with_files(files.iter().map(|(path, text)| (*path, text.as_bytes())));
    (Vault::open(storage.clone()).await.unwrap(), storage)
}

/// Keeps `text` as what a plugin extracted from the file as it is now.
async fn extract(vault: &mut Vault<MemoryStorage>, file: &str, text: &[&str]) {
    let hash = vault.content_hash(&path(file)).await.unwrap().unwrap();
    vault
        .set_text(&path(file), pages(text), &hash)
        .await
        .unwrap();
}

async_test! {
    async fn a_file_waits_for_its_text_until_a_plugin_provides_it() {
        let (mut vault, _) = open_vault(&[("Paper.pdf", "%PDF one"), ("Ideas.typ", "x"), ("a.png", "p")]).await;

        assert_eq!(vault.pending_text("pdf"), vec![path("Paper.pdf")]);
        assert!(vault.search("quantum").await.unwrap().is_empty());

        extract(&mut vault, "Paper.pdf", &["Intro\nabout cats", "A quantum leap\nends here"]).await;

        assert!(vault.pending_text("pdf").is_empty());
        let found = vault.search("QUANTUM").await.unwrap();
        assert_eq!(found.len(), 1);
        assert_eq!(found[0].path, path("Paper.pdf"));
        assert_eq!(found[0].matches.len(), 1);
        assert_eq!(found[0].matches[0].page, Some(2));
        assert_eq!(found[0].matches[0].line, 1);
        assert_eq!(found[0].matches[0].context, "A quantum leap");
    }

    async fn pdf_results_sit_among_note_results_sorted_by_path() {
        let (mut vault, _) = open_vault(&[
            ("Zeta.typ", "a lemma here"),
            ("Alpha.pdf", "%PDF"),
            ("Mid.typ", "no match"),
        ])
        .await;
        extract(&mut vault, "Alpha.pdf", &["the lemma"]).await;

        let found = vault.search("lemma").await.unwrap();

        let paths: Vec<_> = found.iter().map(|result| result.path.clone()).collect();
        assert_eq!(paths, vec![path("Alpha.pdf"), path("Zeta.typ")]);
        assert_eq!(found[1].matches[0].page, None);
    }

    async fn editing_the_file_makes_its_text_stale_until_extracted_again() {
        let (mut vault, _) = open_vault(&[("Paper.pdf", "%PDF one")]).await;
        extract(&mut vault, "Paper.pdf", &["old words"]).await;

        vault.write_file(&path("Paper.pdf"), b"%PDF two").await.unwrap();

        assert_eq!(vault.pending_text("pdf"), vec![path("Paper.pdf")]);
        assert!(vault.search("old words").await.unwrap().is_empty());
    }

    // The file changes while its text is extracted, and the sweep has seen it.
    async fn text_of_the_content_before_a_change_is_not_kept_for_the_new_one() {
        let (mut vault, storage) = open_vault(&[("Paper.pdf", "%PDF one")]).await;
        let hash = vault.content_hash(&path("Paper.pdf")).await.unwrap().unwrap();
        storage.write(&path("Paper.pdf"), b"%PDF two").await.unwrap();
        vault.rescan().await.unwrap();

        vault.set_text(&path("Paper.pdf"), pages(&["old words"]), &hash).await.unwrap();

        assert!(vault.search("old words").await.unwrap().is_empty());
        assert_eq!(vault.pending_text("pdf"), vec![path("Paper.pdf")]);
        extract(&mut vault, "Paper.pdf", &["new words"]).await;
        assert_eq!(vault.search("new words").await.unwrap().len(), 1);
        assert!(vault.pending_text("pdf").is_empty());
        assert_eq!(vault.content_hash(&path("Gone.pdf")).await.unwrap(), None);
    }

    async fn text_follows_a_moved_file_and_a_deleted_file_drops_out() {
        let (mut vault, _) = open_vault(&[("Paper.pdf", "%PDF one"), ("Work/Plan.typ", "")]).await;
        extract(&mut vault, "Paper.pdf", &["findable"]).await;

        let moved = vault.move_to(&path("Paper.pdf"), &path("Work")).await.unwrap();

        assert_eq!(moved, path("Work/Paper.pdf"));
        assert!(vault.pending_text("pdf").is_empty());
        assert_eq!(vault.search("findable").await.unwrap()[0].path, moved);
        vault.trash(&moved).await.unwrap();
        assert!(vault.search("findable").await.unwrap().is_empty());
    }

    async fn clearing_a_document_type_removes_its_text_from_the_index() {
        let (mut vault, storage) = open_vault(&[("Paper.pdf", "%PDF one")]).await;
        extract(&mut vault, "Paper.pdf", &["findable"]).await;

        vault.clear_text("pdf").await.unwrap();

        assert!(vault.search("findable").await.unwrap().is_empty());
        assert_eq!(vault.pending_text("pdf"), vec![path("Paper.pdf")]);
        // Nothing of it stays on disk, and a vault that never had any keeps no file.
        let reopened = Vault::open(storage.clone()).await.unwrap();
        assert!(reopened.search("findable").await.unwrap().is_empty());
        let (mut fresh, fresh_storage) = open_vault(&[("Paper.pdf", "%PDF one")]).await;
        fresh.clear_text("pdf").await.unwrap();
        assert!(fresh_storage.read(&path(".rocky/search-text.json")).await.unwrap().is_none());
    }

    async fn the_text_is_kept_in_the_vault_between_openings() {
        let (mut vault, storage) = open_vault(&[("Paper.pdf", "%PDF one")]).await;
        extract(&mut vault, "Paper.pdf", &["findable"]).await;

        let reopened = Vault::open(storage.clone()).await.unwrap();

        assert!(reopened.pending_text("pdf").is_empty());
        assert_eq!(reopened.search("findable").await.unwrap().len(), 1);
    }

    async fn only_indexed_non_note_files_take_text() {
        let (mut vault, _) = open_vault(&[("Ideas.typ", "x"), ("Work/Plan.typ", "")]).await;

        for target in ["Ideas.typ", "Work", "Missing.pdf", ".rocky/settings.json"] {
            assert!(matches!(
                vault.set_text(&path(target), pages(&["t"]), "").await,
                Err(Error::NotFound(_))
            ), "{target}");
        }
    }
}

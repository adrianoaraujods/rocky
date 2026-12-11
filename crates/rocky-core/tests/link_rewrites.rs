//! Seam 1 (spec #38, Testing Decisions): rename-safe links (issue #67) —
//! planning the link rewrites a rename or move would make, previewing them
//! on a storage-less copy of the index, and applying them, through the
//! `rocky-core` public API against the in-memory storage backend. Every test
//! runs natively and on wasm32.

mod support;

use rocky_core::{LinkRewrite, MemoryStorage, Vault, VaultPath};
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

fn home_link(target: &str) -> String {
    format!("#link(\"rocky:{target}\")[link]")
}

fn rewrite(note: &str, range: std::ops::Range<usize>, old: &str, new: &str) -> LinkRewrite {
    LinkRewrite {
        note: path(note),
        range,
        old_target: old.to_owned(),
        new_target: new.to_owned(),
    }
}

async_test! {
    // A note linked by its bare name: the rewrite carries the link's range
    // in the note and the new name as its target.
    async fn a_renamed_notes_bare_link_is_rewritten_to_the_new_name() {
        let vault = vault(&[("Home.typ", &home_link("Ideas")), ("Ideas.typ", "")]).await;
        let rewrites = vault
            .rename_rewrites(&path("Ideas.typ"), "Thoughts")
            .await
            .unwrap();
        assert_eq!(
            rewrites,
            vec![rewrite("Home.typ", 13..18, "Ideas", "Thoughts")]
        );
    }

    // A note linked by a vault-root path, with the link-target setting on
    // vault-root: the rewrite carries the new root path.
    async fn a_moved_notes_vault_root_link_is_rewritten_to_the_new_root_path() {
        let mut vault = vault(&[
            (".rocky/settings.json", r#"{ "linkTarget": "vault-root" }"#),
            ("Home.typ", &home_link("/A/Note.typ")),
            ("A/Note.typ", ""),
        ])
        .await;
        vault
            .create_folder(&VaultPath::ROOT, "B")
            .await
            .unwrap();
        let rewrites = vault
            .move_rewrites(&path("A/Note.typ"), &path("B"))
            .await
            .unwrap();
        assert_eq!(rewrites.len(), 1);
        assert_eq!(rewrites[0].note, path("Home.typ"));
        assert_eq!(rewrites[0].old_target, "/A/Note.typ");
        assert_eq!(rewrites[0].new_target, "/B/Note.typ");
        vault.move_to(&path("A/Note.typ"), &path("B")).await.unwrap();
        vault.apply_link_rewrites(&rewrites).await.unwrap();
        assert_eq!(
            vault.read_note(&path("Home.typ")).await.unwrap(),
            home_link("/B/Note.typ")
        );
    }

    // A relative link from a note that moves with its folder: the link
    // climbs out of the folder, so moving the folder deeper breaks it, and
    // the rewrite carries the shortest target in the new place.
    async fn a_relative_link_from_a_note_moved_with_its_folder_is_rewritten() {
        let mut vault = vault(&[
            ("A/Home.typ", &home_link("../B/Ideas.typ")),
            ("B/Ideas.typ", ""),
        ])
        .await;
        vault
            .create_folder(&VaultPath::ROOT, "Deep")
            .await
            .unwrap();
        let rewrites = vault.move_rewrites(&path("A"), &path("Deep")).await.unwrap();
        assert_eq!(rewrites.len(), 1);
        assert_eq!(rewrites[0].note, path("Deep/A/Home.typ"));
        assert_eq!(rewrites[0].old_target, "../B/Ideas.typ");
        assert_eq!(rewrites[0].new_target, "B/Ideas");
        vault.move_to(&path("A"), &path("Deep")).await.unwrap();
        vault.apply_link_rewrites(&rewrites).await.unwrap();
        assert_eq!(
            vault
                .read_note(&path("Deep/A/Home.typ"))
                .await
                .unwrap(),
            home_link("B/Ideas")
        );
    }

    // A link with a `#heading` fragment: the rewrite keeps the fragment.
    async fn a_link_with_a_heading_fragment_keeps_it() {
        let vault = vault(&[
            ("Home.typ", &home_link("Ideas#intro")),
            ("Ideas.typ", "= Intro"),
        ])
        .await;
        let rewrites = vault
            .rename_rewrites(&path("Ideas.typ"), "Thoughts")
            .await
            .unwrap();
        assert_eq!(rewrites.len(), 1);
        assert_eq!(rewrites[0].old_target, "Ideas#intro");
        assert_eq!(rewrites[0].new_target, "Thoughts#intro");
    }

    // A bare, unique name still resolves after the move: no rewrite.
    async fn a_link_that_still_resolves_after_a_move_is_not_rewritten() {
        let mut vault = vault(&[("Home.typ", &home_link("Ideas")), ("Ideas.typ", "")]).await;
        vault
            .create_folder(&VaultPath::ROOT, "Work")
            .await
            .unwrap();
        let rewrites = vault
            .move_rewrites(&path("Ideas.typ"), &path("Work"))
            .await
            .unwrap();
        assert!(rewrites.is_empty());
    }

    // Applying rewrites after a rename updates the note's text, and skips
    // a rewrite whose note no longer carries its old target at that range
    // (edited outside Rocky in the meantime).
    async fn apply_link_rewrites_updates_the_text_and_skips_a_stale_rewrite() {
        let mut vault = vault(&[("Home.typ", &home_link("Ideas")), ("Ideas.typ", "")]).await;
        let rewrites = vault
            .rename_rewrites(&path("Ideas.typ"), "Thoughts")
            .await
            .unwrap();
        vault.rename(&path("Ideas.typ"), "Thoughts").await.unwrap();
        vault.apply_link_rewrites(&rewrites).await.unwrap();
        assert_eq!(
            vault.read_note(&path("Home.typ")).await.unwrap(),
            home_link("Thoughts")
        );
        // The link is edited outside Rocky in the meantime: the rewrite is
        // stale, and applying it changes nothing.
        vault
            .write_note(&path("Home.typ"), &home_link("Other"))
            .await
            .unwrap();
        vault.apply_link_rewrites(&rewrites).await.unwrap();
        assert_eq!(
            vault.read_note(&path("Home.typ")).await.unwrap(),
            home_link("Other")
        );
    }
}

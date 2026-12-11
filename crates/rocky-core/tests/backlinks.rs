//! Backlinks (issue #65): which notes link to a note, through the
//! `rocky-core` public API against the in-memory storage backend. Every test
//! runs natively and on wasm32.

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

async fn backlinks(vault: &Vault<MemoryStorage>, target: &str) -> Vec<String> {
    vault
        .backlinks(&path(target))
        .await
        .unwrap()
        .into_iter()
        .map(|found| found.to_string())
        .collect()
}

async_test! {
    async fn a_note_linking_to_a_note_is_its_backlink() {
        let vault = vault(&[
            ("Home.typ", "#link(\"rocky:Ideas\")[ideas]\n"),
            ("Ideas.typ", "= Ideas\n"),
            ("Plan.typ", "no links here\n"),
        ])
        .await;
        assert_eq!(backlinks(&vault, "Ideas.typ").await, ["Home.typ"]);
    }

    async fn every_target_form_makes_a_backlink() {
        let vault = vault(&[
            ("Work/Ideas.typ", "= Ideas\n"),
            // A bare name, a path, a vault-root path, a relative path and a
            // heading fragment all resolve to the note.
            ("ByName.typ", "#link(\"rocky:Ideas\")[by name]\n"),
            ("ByPath.typ", "#link(\"rocky:Work/Ideas\")[by path]\n"),
            ("ByRoot.typ", "#link(\"rocky:/Work/Ideas.typ\")[by root]\n"),
            ("Work/Sub/Deep.typ", "#link(\"rocky:../Ideas\")[cross-folder relative]\n"),
            ("ByHeading.typ", "#link(\"rocky:Ideas#intro\")[by heading]\n"),
        ])
        .await;
        assert_eq!(
            backlinks(&vault, "Work/Ideas.typ").await,
            [
                "ByHeading.typ",
                "ByName.typ",
                "ByPath.typ",
                "ByRoot.typ",
                "Work/Sub/Deep.typ",
            ]
        );
    }

    async fn an_alias_link_makes_a_backlink() {
        let vault = vault(&[
            ("Ideas.typ", "/*---\naliases: [thoughts]\n---*/\n= Ideas\n"),
            ("Home.typ", "#link(\"rocky:thoughts\")[through the alias]\n"),
        ])
        .await;
        assert_eq!(backlinks(&vault, "Ideas.typ").await, ["Home.typ"]);
    }

    async fn an_ambiguous_link_is_no_one_s_backlink() {
        let vault = vault(&[
            ("A/Dup.typ", "= Dup in A\n"),
            ("B/Dup.typ", "= Dup in B\n"),
            ("Home.typ", "#link(\"rocky:Dup\")[dup]\n"),
        ])
        .await;
        assert_eq!(backlinks(&vault, "A/Dup.typ").await, Vec::<String>::new());
        assert_eq!(backlinks(&vault, "B/Dup.typ").await, Vec::<String>::new());
    }

    async fn a_missing_link_is_no_backlink() {
        let vault = vault(&[
            ("Home.typ", "#link(\"rocky:Nowhere\")[nowhere]\n"),
            ("Ideas.typ", "= Ideas\n"),
        ])
        .await;
        assert_eq!(backlinks(&vault, "Ideas.typ").await, Vec::<String>::new());
    }

    async fn a_note_is_not_its_own_backlink() {
        let vault = vault(&[
            ("Home.typ", "#link(\"rocky:Home\")[myself] and #link(\"rocky:#top\")[the top]\n"),
            ("Ideas.typ", "= Ideas\n"),
        ])
        .await;
        assert_eq!(backlinks(&vault, "Home.typ").await, Vec::<String>::new());
    }

    async fn backlinks_are_sorted_by_path() {
        let vault = vault(&[
            ("z/Zeta.typ", "#link(\"rocky:Ideas\")[z]\n"),
            ("a/Alpha.typ", "#link(\"rocky:Ideas\")[a]\n"),
            ("m/Middle.typ", "#link(\"rocky:Ideas\")[m]\n"),
            ("Ideas.typ", "= Ideas\n"),
        ])
        .await;
        assert_eq!(
            backlinks(&vault, "Ideas.typ").await,
            ["a/Alpha.typ", "m/Middle.typ", "z/Zeta.typ"]
        );
    }

    async fn backlinks_follow_writes() {
        let mut vault = vault(&[
            ("Home.typ", "no links\n"),
            ("Ideas.typ", "= Ideas\n"),
        ])
        .await;
        assert_eq!(backlinks(&vault, "Ideas.typ").await, Vec::<String>::new());

        vault
            .write_note(&path("Home.typ"), "#link(\"rocky:Ideas\")[ideas]\n")
            .await
            .unwrap();
        assert_eq!(backlinks(&vault, "Ideas.typ").await, ["Home.typ"]);

        vault
            .write_note(&path("Home.typ"), "the link is gone\n")
            .await
            .unwrap();
        assert_eq!(backlinks(&vault, "Ideas.typ").await, Vec::<String>::new());
    }

    async fn backlinks_stop_when_a_note_is_moved_or_renamed() {
        let mut vault = vault(&[
            ("Old/Home.typ", "#link(\"rocky:Ideas\")[ideas]\n"),
            ("Ideas.typ", "= Ideas\n"),
        ])
        .await;
        assert_eq!(backlinks(&vault, "Ideas.typ").await, ["Old/Home.typ"]);

        // The link still resolves from the new place, so the backlink stays.
        vault
            .create_folder(&VaultPath::ROOT, "New")
            .await
            .unwrap();
        vault
            .move_to(&path("Old/Home.typ"), &path("New"))
            .await
            .unwrap();
        assert_eq!(backlinks(&vault, "Ideas.typ").await, ["New/Home.typ"]);

        // Renaming the linking note keeps it a backlink under its new path.
        vault
            .rename(&path("New/Home.typ"), "House")
            .await
            .unwrap();
        assert_eq!(backlinks(&vault, "Ideas.typ").await, ["New/House.typ"]);
    }

    async fn backlinks_of_a_file_or_absent_note_are_empty() {
        let vault = vault(&[
            ("photo.png", "not a note\n"),
            ("Home.typ", "#link(\"rocky:Ideas\")[ideas]\n"),
            ("Ideas.typ", "= Ideas\n"),
        ])
        .await;
        assert_eq!(backlinks(&vault, "photo.png").await, Vec::<String>::new());
        assert_eq!(backlinks(&vault, "Nowhere.typ").await, Vec::<String>::new());
    }

    async fn a_link_from_a_file_is_no_backlink() {
        // Only notes carry `rocky:` links; a file named like one is still a
        // file, and files are never listed as backlinks.
        let vault = vault(&[
            ("notes.md", "#link(\"rocky:Ideas\")[ideas]\n"),
            ("Ideas.typ", "= Ideas\n"),
        ])
        .await;
        assert_eq!(backlinks(&vault, "Ideas.typ").await, Vec::<String>::new());
    }
}

//! Seam 1 (spec #38, Testing Decisions): vault CSS snippets and their
//! workspace toggle, through the `rocky-core` public API against the
//! in-memory storage backend. Every test runs natively and on wasm32.

mod support;

use rocky_core::{MemoryStorage, Snippet, Storage, Vault, VaultPath};
use support::async_test;

fn storage(files: &[(&str, &str)]) -> MemoryStorage {
    MemoryStorage::with_files(files.iter().map(|(path, text)| (*path, text.as_bytes())))
}

async_test! {
    async fn css_snippets_are_read_from_the_vault_in_name_order() {
        let vault = Vault::open(storage(&[
            (".rocky/snippets/wide.css", "[data-note-editor] { max-width: none; }"),
            (".rocky/snippets/accent.css", ":root { --primary: rebeccapurple; }"),
            (".rocky/snippets/readme.txt", "not CSS"),
            (".rocky/snippets/nested/ignored.css", "not a top-level snippet"),
        ]))
        .await
        .unwrap();

        assert_eq!(
            vault.list_snippets().await.unwrap(),
            [
                Snippet {
                    name: "accent.css".into(),
                    css: ":root { --primary: rebeccapurple; }".into(),
                },
                Snippet {
                    name: "wide.css".into(),
                    css: "[data-note-editor] { max-width: none; }".into(),
                },
            ]
        );
    }

    async fn a_vault_without_a_snippets_folder_has_no_snippets() {
        let vault = Vault::open(MemoryStorage::new()).await.unwrap();

        assert_eq!(vault.list_snippets().await.unwrap(), []);
    }

    async fn enabled_snippets_are_workspace_settings() {
        let files = storage(&[(
            ".rocky/settings.json",
            r#"{ "snippets": ["accent.css"] }"#,
        )]);
        let mut vault = Vault::open(files.clone()).await.unwrap();
        assert_eq!(vault.settings().snippets, ["accent.css"]);

        let mut settings = vault.settings().clone();
        settings.snippets.push("wide.css".into());
        vault.write_settings(settings).await.unwrap();

        let bytes = files
            .read(&VaultPath::new(".rocky/settings.json").unwrap())
            .await
            .unwrap()
            .unwrap();
        let written: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(written["snippets"], serde_json::json!(["accent.css", "wide.css"]));
        assert_eq!(
            Vault::open(files).await.unwrap().settings().snippets,
            ["accent.css", "wide.css"]
        );
    }
}

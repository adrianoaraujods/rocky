//! The vault's window layout (issue #87, ADR-0028): an opaque JSON file in
//! `.rocky/`, separate from `settings.json`. Runs natively and on wasm32.

mod support;

use rocky_core::{MemoryStorage, Storage, Vault, VaultPath};
use support::async_test;

async_test! {
    async fn a_vault_without_a_layout_file_has_no_saved_layout() {
        let vault = Vault::open(MemoryStorage::new()).await.unwrap();

        assert_eq!(vault.read_layout().await.unwrap(), None);
    }

    async fn a_written_layout_is_read_back_from_rocky_layout_json() {
        let vault = Vault::open(MemoryStorage::new()).await.unwrap();

        vault.write_layout(r#"{"version":1}"#).await.unwrap();

        assert_eq!(
            vault.read_layout().await.unwrap().as_deref(),
            Some(r#"{"version":1}"#)
        );
        let file = vault
            .storage()
            .read(&VaultPath::new(".rocky/layout.json").unwrap())
            .await
            .unwrap();
        assert_eq!(file.as_deref(), Some(br#"{"version":1}"#.as_slice()));
    }

    async fn a_saved_layout_survives_reopening_the_vault() {
        let storage = MemoryStorage::new();
        let first = Vault::open(storage.clone()).await.unwrap();
        first.write_layout(r#"{"main":[]}"#).await.unwrap();

        let reopened = Vault::open(storage).await.unwrap();

        assert_eq!(
            reopened.read_layout().await.unwrap().as_deref(),
            Some(r#"{"main":[]}"#)
        );
    }

    async fn writing_the_layout_never_touches_settings_json() {
        let settings = r#"{ "snippets": ["wide.css"], "future": 1 }"#;
        let vault = Vault::open(MemoryStorage::with_files([(
            ".rocky/settings.json",
            settings.as_bytes(),
        )]))
        .await
        .unwrap();

        vault.write_layout(r#"{"version":1}"#).await.unwrap();

        let file = vault
            .storage()
            .read(&VaultPath::new(".rocky/settings.json").unwrap())
            .await
            .unwrap();
        assert_eq!(file.as_deref(), Some(settings.as_bytes()));
    }

    async fn the_layout_file_stays_out_of_the_tree_and_the_index() {
        let vault = Vault::open(MemoryStorage::new()).await.unwrap();

        vault.write_layout(r#"{"version":1}"#).await.unwrap();

        assert!(vault.tree().children.is_empty());
    }
}

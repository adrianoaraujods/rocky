//! Seam 1 (spec #38, Testing Decisions): workspace settings and note-name
//! collisions, through the `rocky-core` public API against the in-memory
//! storage backend. Every test runs natively and on wasm32.

mod support;

use rocky_core::{MemoryStorage, NameCollisions, Settings, Vault};
use support::async_test;

fn storage(files: &[(&str, &str)]) -> MemoryStorage {
    MemoryStorage::with_files(files.iter().map(|(path, text)| (*path, text.as_bytes())))
}

async_test! {
    async fn settings_are_read_from_the_vault() {
        let settings = r#"{ "ignore": ["build"], "noteNameCollisions": "block" }"#;
        let vault = Vault::open(storage(&[(".rocky/settings.json", settings)]))
            .await
            .unwrap();

        assert_eq!(vault.settings().ignore, ["build"]);
        assert_eq!(vault.settings().note_name_collisions, NameCollisions::Block);
    }

    async fn a_vault_without_settings_warns_on_name_collisions() {
        let vault = Vault::open(MemoryStorage::new()).await.unwrap();

        assert_eq!(vault.settings(), &Settings::default());
        assert!(vault.settings().ignore.is_empty());
        assert_eq!(vault.settings().note_name_collisions, NameCollisions::Warn);
    }
}

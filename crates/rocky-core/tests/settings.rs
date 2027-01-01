//! Seam 1 (spec #38, Testing Decisions): workspace settings and note-name
//! collisions, through the `rocky-core` public API against the in-memory
//! storage backend. Every test runs natively and on wasm32.

mod support;

use rocky_core::{
    LinkTargetStyle, MemoryStorage, NameCollisions, Settings, Storage, Vault, VaultPath,
};
use support::async_test;

fn path(path: &str) -> VaultPath {
    VaultPath::new(path).unwrap()
}

fn storage(files: &[(&str, &str)]) -> MemoryStorage {
    MemoryStorage::with_files(files.iter().map(|(path, text)| (*path, text.as_bytes())))
}

async_test! {
    async fn a_vault_has_saved_settings_only_once_settings_json_exists() {
        let storage = MemoryStorage::new();
        let mut vault = Vault::open(storage.clone()).await.unwrap();
        assert!(!vault.has_settings());

        vault.write_settings(Settings::default()).await.unwrap();
        assert!(vault.has_settings());

        let reopened = Vault::open(storage).await.unwrap();
        assert!(reopened.has_settings());
    }

    async fn settings_are_read_from_the_vault() {
        let settings = r#"{ "ignore": ["build"], "noteNameCollisions": "block" }"#;
        let vault = Vault::open(storage(&[(".rocky/settings.json", settings)]))
            .await
            .unwrap();

        assert_eq!(vault.settings().ignore, ["build"]);
        assert_eq!(vault.settings().note_name_collisions, NameCollisions::Block);
    }

    async fn the_choices_about_hidden_files_are_off_at_first_and_kept() {
        let storage = MemoryStorage::new();
        let mut vault = Vault::open(storage.clone()).await.unwrap();
        assert!(!vault.settings().show_hidden_files);
        assert!(!vault.settings().include_hidden_in_search);

        let settings = Settings {
            show_hidden_files: true,
            include_hidden_in_search: true,
            ..Settings::default()
        };
        vault.write_settings(settings).await.unwrap();

        let written = storage.read(&path(".rocky/settings.json")).await.unwrap().unwrap();
        let written = String::from_utf8(written).unwrap();
        assert!(written.contains(r#""showHiddenFiles": true"#));
        assert!(written.contains(r#""includeHiddenInSearch": true"#));
        let reopened = Vault::open(storage).await.unwrap();
        assert!(reopened.settings().show_hidden_files);
        assert!(reopened.settings().include_hidden_in_search);
    }

    async fn a_vault_without_settings_warns_on_name_collisions() {
        let vault = Vault::open(MemoryStorage::new()).await.unwrap();

        assert_eq!(vault.settings(), &Settings::default());
        assert!(vault.settings().ignore.is_empty());
        assert_eq!(vault.settings().note_name_collisions, NameCollisions::Warn);
        assert_eq!(vault.settings().enabled_plugins, ["image", "code", "pdf", "templates"]);
    }

    async fn enabled_plugins_are_read_per_vault() {
        let settings = r#"{ "enabledPlugins": [] }"#;
        let vault = Vault::open(storage(&[(".rocky/settings.json", settings)]))
            .await
            .unwrap();

        assert!(vault.settings().enabled_plugins.is_empty());
    }

    async fn a_setting_with_an_invalid_value_keeps_its_default() {
        let settings = r#"{ "ignore": ["build"], "noteNameCollisions": "sometimes" }"#;
        let vault = Vault::open(storage(&[(".rocky/settings.json", settings)]))
            .await
            .unwrap();

        assert_eq!(vault.settings().ignore, ["build"]);
        assert_eq!(vault.settings().note_name_collisions, NameCollisions::Warn);
    }

    async fn written_settings_are_kept_in_the_vault() {
        let files = MemoryStorage::new();
        let mut vault = Vault::open(files.clone()).await.unwrap();

        let mut settings = vault.settings().clone();
        settings.note_name_collisions = NameCollisions::Block;
        vault.write_settings(settings.clone()).await.unwrap();

        assert_eq!(vault.settings(), &settings);
        let reopened = Vault::open(files).await.unwrap();
        assert_eq!(reopened.settings().note_name_collisions, NameCollisions::Block);
    }

    async fn writing_settings_keeps_keys_rocky_does_not_know() {
        let settings = r#"{ "futureSetting": { "on": true }, "ignore": [] }"#;
        let files = storage(&[(".rocky/settings.json", settings)]);
        let mut vault = Vault::open(files.clone()).await.unwrap();

        let mut changed = vault.settings().clone();
        changed.ignore = vec!["build".to_owned()];
        vault.write_settings(changed).await.unwrap();

        let text = files.read(&path(".rocky/settings.json")).await.unwrap().unwrap();
        let written: serde_json::Value = serde_json::from_slice(&text).unwrap();
        assert_eq!(
            written,
            serde_json::json!({
                "ignore": ["build"],
                "noteNameCollisions": "warn",
                "showHiddenFiles": false,
                "includeHiddenInSearch": false,
                "linkTarget": "shortest",
                "doubleBracket": false,
                "snippets": [],
                "enabledPlugins": ["image", "code", "pdf", "templates"],
                "allowThirdPartyPlugins": false,
                "defaultNoteType": "typst",
                "markdown.links": "wikilink",
                "templates.folder": "Templates",
                "futureSetting": { "on": true },
            })
        );
    }

    async fn link_target_and_double_bracket_settings_are_read() {
        let settings = r#"{ "linkTarget": "relative", "doubleBracket": true }"#;
        let vault = Vault::open(storage(&[(".rocky/settings.json", settings)]))
            .await
            .unwrap();

        assert_eq!(vault.settings().link_target, LinkTargetStyle::Relative);
        assert!(vault.settings().double_bracket);
    }

    async fn new_ignore_patterns_apply_to_the_tree_at_once() {
        let mut vault = Vault::open(storage(&[
            ("Ideas.typ", ""),
            ("build/out.pdf", ""),
        ]))
        .await
        .unwrap();

        let mut settings = vault.settings().clone();
        settings.ignore = vec!["build".to_owned()];
        vault.write_settings(settings).await.unwrap();

        let names: Vec<_> = vault.tree().children.iter().map(|n| n.name.clone()).collect();
        assert_eq!(names, ["Ideas.typ"]);
    }
}

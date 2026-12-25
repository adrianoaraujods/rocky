//! Third-party plugins (issue #91, ADR-0029): their folders in
//! `.rocky/plugins/`, read only once the vault allows them. Runs natively and
//! on wasm32.

mod support;

use rocky_core::{MemoryStorage, PluginFolder, Vault};
use support::async_test;

fn storage(files: &[(&str, &str)]) -> MemoryStorage {
    MemoryStorage::with_files(files.iter().map(|(path, text)| (*path, text.as_bytes())))
}

const ALLOWED: (&str, &str) = (
    ".rocky/settings.json",
    r#"{ "allowThirdPartyPlugins": true }"#,
);

async_test! {
    async fn a_vault_does_not_allow_third_party_plugins_by_default() {
        let vault = Vault::open(MemoryStorage::new()).await.unwrap();

        assert!(!vault.settings().allow_third_party_plugins);
    }

    async fn the_allow_switch_is_a_workspace_setting() {
        let vault = Vault::open(storage(&[ALLOWED])).await.unwrap();

        assert!(vault.settings().allow_third_party_plugins);
    }

    async fn plugin_folders_are_listed_with_their_manifest_text() {
        let vault = Vault::open(storage(&[
            ALLOWED,
            (".rocky/plugins/zeta/rocky-plugin.json", r#"{"id":"zeta"}"#),
            (".rocky/plugins/alpha/rocky-plugin.json", r#"{"id":"alpha"}"#),
            (".rocky/plugins/alpha/index.html", "<p>hi</p>"),
            (".rocky/plugins/broken/readme.txt", "no manifest here"),
            (".rocky/plugins/loose-file.txt", "not a plugin folder"),
        ]))
        .await
        .unwrap();

        assert_eq!(
            vault.list_plugins().await.unwrap(),
            [
                PluginFolder {
                    id: "alpha".into(),
                    manifest: Some(r#"{"id":"alpha"}"#.into()),
                },
                PluginFolder {
                    id: "broken".into(),
                    manifest: None,
                },
                PluginFolder {
                    id: "zeta".into(),
                    manifest: Some(r#"{"id":"zeta"}"#.into()),
                },
            ]
        );
    }

    async fn a_vault_without_a_plugins_folder_has_no_plugins() {
        let vault = Vault::open(storage(&[ALLOWED])).await.unwrap();

        assert_eq!(vault.list_plugins().await.unwrap(), []);
    }

    async fn nothing_is_listed_or_read_until_the_vault_allows_plugins() {
        let vault = Vault::open(storage(&[
            (".rocky/plugins/alpha/rocky-plugin.json", r#"{"id":"alpha"}"#),
            (".rocky/plugins/alpha/index.html", "<p>hi</p>"),
        ]))
        .await
        .unwrap();

        assert_eq!(vault.list_plugins().await.unwrap(), []);
        assert_eq!(
            vault.read_plugin_file("alpha", "index.html").await.unwrap(),
            None
        );
    }

    async fn a_plugin_file_is_read_as_text_from_its_folder() {
        let vault = Vault::open(storage(&[
            ALLOWED,
            (".rocky/plugins/alpha/rocky-plugin.json", "{}"),
            (".rocky/plugins/alpha/ui/app.js", "console.log(1)"),
            (".rocky/plugins/beta/secret.txt", "other plugin"),
        ]))
        .await
        .unwrap();

        assert_eq!(
            vault
                .read_plugin_file("alpha", "ui/app.js")
                .await
                .unwrap()
                .as_deref(),
            Some("console.log(1)")
        );
        assert_eq!(
            vault.read_plugin_file("alpha", "missing.js").await.unwrap(),
            None
        );
    }

    async fn a_plugin_file_path_cannot_leave_the_plugin_folder() {
        let vault = Vault::open(storage(&[
            ALLOWED,
            (".rocky/plugins/alpha/rocky-plugin.json", "{}"),
            (".rocky/plugins/beta/secret.txt", "other plugin"),
            ("note.typ", "= Private"),
        ]))
        .await
        .unwrap();

        for (id, path) in [
            ("alpha", "../beta/secret.txt"),
            ("alpha", "../../../note.typ"),
            ("../beta", "secret.txt"),
            ("alpha/ui", "app.js"),
            ("", "alpha/rocky-plugin.json"),
            ("alpha", ""),
        ] {
            assert!(
                vault.read_plugin_file(id, path).await.is_err(),
                "{id:?} {path:?} was read"
            );
        }
    }
}

//! Seam 1 (spec #76, issue #98): the vault's default note type decides what
//! `create_note` makes, and a note of either type can be created by name of
//! its type. Every test runs natively and on wasm32.

mod support;

use rocky_core::{DocumentType, Error, MemoryStorage, NodeKind, Vault, VaultPath};
use support::async_test;

fn path(path: &str) -> VaultPath {
    VaultPath::new(path).unwrap()
}

fn storage(settings: Option<&str>, files: &[(&str, &str)]) -> MemoryStorage {
    let mut all: Vec<(&str, &str)> = Vec::new();
    if let Some(settings) = settings {
        all.push((".rocky/settings.json", settings));
    }
    all.extend_from_slice(files);
    MemoryStorage::with_files(all.iter().map(|(path, text)| (*path, text.as_bytes())))
}

const MARKDOWN_DEFAULT: &str =
    r#"{ "enabledPlugins": ["image", "code", "markdown"], "defaultNoteType": "markdown" }"#;
const MARKDOWN_ON: &str = r#"{ "enabledPlugins": ["image", "code", "markdown"] }"#;

async_test! {
    async fn a_vault_without_the_setting_creates_typst_notes() {
        let mut vault = Vault::open(storage(Some(MARKDOWN_ON), &[])).await.unwrap();

        let created = vault.create_note(&VaultPath::ROOT, "Ideas").await.unwrap();

        assert_eq!(created, path("Ideas.typ"));
        assert_eq!(vault.settings().default_note_type, DocumentType::typst());
    }

    async fn the_default_note_type_decides_what_create_note_makes() {
        let mut vault = Vault::open(storage(Some(MARKDOWN_DEFAULT), &[])).await.unwrap();

        let created = vault.create_note(&VaultPath::ROOT, "Ideas").await.unwrap();

        assert_eq!(created, path("Ideas.md"));
        assert_eq!(vault.document_type(&created), Some(&DocumentType::markdown()));
        assert_eq!(vault.tree().children[0].kind, NodeKind::Note);
    }

    async fn with_the_markdown_plugin_off_typst_is_the_default_whatever_the_setting() {
        let off = r#"{ "enabledPlugins": ["image", "code"], "defaultNoteType": "markdown" }"#;
        let mut vault = Vault::open(storage(Some(off), &[])).await.unwrap();

        let created = vault.create_note(&VaultPath::ROOT, "Ideas").await.unwrap();

        assert_eq!(created, path("Ideas.typ"));
    }

    async fn a_note_of_a_given_type_ignores_the_default() {
        let mut vault = Vault::open(storage(Some(MARKDOWN_ON), &[])).await.unwrap();
        let markdown = vault
            .create_note_of(&VaultPath::ROOT, "Plan", &DocumentType::markdown())
            .await
            .unwrap();
        assert_eq!(markdown, path("Plan.md"));

        let mut vault = Vault::open(storage(Some(MARKDOWN_DEFAULT), &[])).await.unwrap();
        let typst = vault
            .create_note_of(&VaultPath::ROOT, "Plan", &DocumentType::typst())
            .await
            .unwrap();
        assert_eq!(typst, path("Plan.typ"));
        assert_eq!(vault.document_type(&typst), Some(&DocumentType::typst()));
    }

    async fn a_note_type_that_is_not_on_cannot_be_created() {
        let mut vault = Vault::open(storage(None, &[])).await.unwrap();

        let error = vault
            .create_note_of(&VaultPath::ROOT, "Plan", &DocumentType::markdown())
            .await
            .unwrap_err();

        assert_eq!(error, Error::UnknownNoteType("markdown".to_owned()));
        assert!(vault.tree().children.is_empty());
    }

    async fn writing_the_setting_changes_the_default_without_a_restart() {
        let mut vault = Vault::open(storage(Some(MARKDOWN_ON), &[("Old.typ", "= Old")]))
            .await
            .unwrap();
        let mut settings = vault.settings().clone();
        settings.default_note_type = DocumentType::markdown();
        vault.write_settings(settings.clone()).await.unwrap();

        assert_eq!(
            vault.create_note(&VaultPath::ROOT, "A").await.unwrap(),
            path("A.md")
        );
        assert_eq!(vault.read_note(&path("Old.typ")).await.unwrap(), "= Old");

        // Turning the plugin off makes Typst the default; the choice is kept
        // for when the plugin comes back.
        settings.enabled_plugins.retain(|id| id != "markdown");
        vault.write_settings(settings.clone()).await.unwrap();
        assert_eq!(
            vault.create_note(&VaultPath::ROOT, "B").await.unwrap(),
            path("B.typ")
        );
        assert_eq!(vault.settings().default_note_type, DocumentType::markdown());

        settings.enabled_plugins.push("markdown".to_owned());
        vault.write_settings(settings).await.unwrap();
        assert_eq!(
            vault.create_note(&VaultPath::ROOT, "C").await.unwrap(),
            path("C.md")
        );
        assert_eq!(vault.read_note(&path("A.md")).await.unwrap(), "");
    }

    async fn a_child_of_a_plain_note_is_made_in_the_default_type() {
        let mut vault = Vault::open(storage(Some(MARKDOWN_DEFAULT), &[("Parent.typ", "= P")]))
            .await
            .unwrap();

        let child = vault.create_child_note(&path("Parent.typ"), "Kid").await.unwrap();

        assert_eq!(child.path, path("Parent/Kid.md"));
        assert_eq!(child.parent, path("Parent/Parent.typ"));
    }

    async fn an_unknown_default_falls_back_to_typst() {
        let odd = r#"{ "enabledPlugins": ["markdown"], "defaultNoteType": 3 }"#;
        let mut vault = Vault::open(storage(Some(odd), &[])).await.unwrap();

        assert_eq!(vault.settings().default_note_type, DocumentType::typst());
        assert_eq!(
            vault.create_note(&VaultPath::ROOT, "A").await.unwrap(),
            path("A.typ")
        );
    }
}

//! Seam 1 (spec #76, issue #96): Markdown notes in the vault, through the
//! `rocky-core` public API against the in-memory storage backend. Every test
//! runs natively and on wasm32. The Markdown plugin is off by default; a
//! vault turns it on with `enabledPlugins` (ADR-0029, ADR-0031).

mod support;

use rocky_core::{DocumentType, MemoryStorage, NodeKind, TreeNode, Vault, VaultPath};
use support::async_test;

fn path(path: &str) -> VaultPath {
    VaultPath::new(path).unwrap()
}

const ON: &str = r#"{ "enabledPlugins": ["image", "code", "markdown"] }"#;

fn storage(files: &[(&str, &str)]) -> MemoryStorage {
    MemoryStorage::with_files(files.iter().map(|(path, text)| (*path, text.as_bytes())))
}

/// A vault whose Markdown plugin is on, holding `files`.
fn with_plugin(files: &[(&str, &str)]) -> MemoryStorage {
    let mut all = vec![(".rocky/settings.json", ON)];
    all.extend_from_slice(files);
    storage(&all)
}

fn find<'a>(node: &'a TreeNode, path: &VaultPath) -> &'a TreeNode {
    fn maybe<'a>(node: &'a TreeNode, path: &VaultPath) -> Option<&'a TreeNode> {
        if node.path == *path {
            return Some(node);
        }
        node.children.iter().find_map(|child| maybe(child, path))
    }
    maybe(node, path).unwrap_or_else(|| panic!("missing tree node {path}"))
}

async_test! {
    async fn with_the_plugin_on_md_files_are_notes() {
        let vault = Vault::open(with_plugin(&[("Ideas.md", "# Ideas"), ("Plan.typ", "= Plan")]))
            .await
            .unwrap();

        assert_eq!(vault.document_type(&path("Ideas.md")), Some(&DocumentType::new("markdown")));
        assert_eq!(find(&vault.tree(), &path("Ideas.md")).kind, NodeKind::Note);
        assert_eq!(vault.read_note(&path("Ideas.md")).await.unwrap(), "# Ideas");
    }

    async fn with_the_plugin_off_md_files_are_unregistered_files() {
        let vault = Vault::open(storage(&[("Ideas.md", "# Ideas")])).await.unwrap();

        assert_eq!(vault.document_type(&path("Ideas.md")), None);
        assert_eq!(find(&vault.tree(), &path("Ideas.md")).kind, NodeKind::File);
    }

    async fn turning_the_plugin_on_or_off_reindexes_md_files() {
        let mut vault = Vault::open(storage(&[("Ideas.md", "# Ideas")])).await.unwrap();
        let mut settings = vault.settings().clone();

        settings.enabled_plugins.push("markdown".to_owned());
        vault.write_settings(settings.clone()).await.unwrap();
        assert_eq!(find(&vault.tree(), &path("Ideas.md")).kind, NodeKind::Note);

        settings.enabled_plugins.retain(|id| id != "markdown");
        vault.write_settings(settings).await.unwrap();
        assert_eq!(find(&vault.tree(), &path("Ideas.md")).kind, NodeKind::File);
    }

    async fn a_md_note_beside_a_typ_note_with_the_same_name_is_a_collision() {
        let vault = Vault::open(with_plugin(&[("Ideas.md", ""), ("Ideas.typ", "")]))
            .await
            .unwrap();
        let tree = vault.tree();

        assert_eq!(find(&tree, &path("Ideas.md")).same_name, [path("Ideas.typ")]);
        assert_eq!(find(&tree, &path("Ideas.typ")).same_name, [path("Ideas.md")]);
    }
}

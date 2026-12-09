//! Seam 1 (spec #38, Testing Decisions): note-name collisions and how
//! strictly the workspace settings make note names unique, through the
//! `rocky-core` public API against the in-memory storage backend. Every test
//! runs natively and on wasm32.

mod support;

use rocky_core::{Error, MemoryStorage, NameCollisions, TreeNode, Vault, VaultPath};
use support::async_test;

fn path(path: &str) -> VaultPath {
    VaultPath::new(path).unwrap()
}

fn storage(files: &[(&str, &str)]) -> MemoryStorage {
    MemoryStorage::with_files(files.iter().map(|(path, text)| (*path, text.as_bytes())))
}

const BLOCK: &str = r#"{ "noteNameCollisions": "block" }"#;

/// Every node in the tree with notes sharing its name, as
/// `path -> [other paths]`.
fn collisions(node: &TreeNode) -> Vec<(String, Vec<String>)> {
    fn walk(node: &TreeNode, found: &mut Vec<(String, Vec<String>)>) {
        if !node.same_name.is_empty() {
            found.push((
                node.path.to_string(),
                node.same_name.iter().map(ToString::to_string).collect(),
            ));
        }
        for child in &node.children {
            walk(child, found);
        }
    }
    let mut found = Vec::new();
    walk(node, &mut found);
    found
}

async_test! {
    async fn notes_sharing_a_name_are_flagged_with_each_other() {
        let vault = Vault::open(storage(&[
            ("Ideas.typ", ""),
            ("Work/Ideas.typ", ""),
            ("Work/Plan.typ", ""),
            ("Ideas.pdf", ""),
        ]))
        .await
        .unwrap();

        assert_eq!(
            collisions(&vault.tree()),
            [
                ("Work/Ideas.typ".to_owned(), vec!["Ideas.typ".to_owned()]),
                ("Ideas.typ".to_owned(), vec!["Work/Ideas.typ".to_owned()]),
            ]
        );
    }

    async fn names_differing_only_in_case_collide() {
        let vault = Vault::open(storage(&[("Ideas.typ", ""), ("Work/ideas.typ", "")]))
            .await
            .unwrap();

        assert_eq!(collisions(&vault.tree()).len(), 2);
    }

    async fn a_folder_sharing_a_note_name_is_no_collision() {
        let vault = Vault::open(storage(&[("Ideas.typ", ""), ("Ideas/Plan.typ", "")]))
            .await
            .unwrap();

        assert!(collisions(&vault.tree()).is_empty());
    }

    async fn by_default_a_duplicate_name_is_allowed_and_flagged() {
        let mut vault = Vault::open(storage(&[("Ideas.typ", ""), ("Work/Plan.typ", "")]))
            .await
            .unwrap();

        vault.create_note(&path("Work"), "Ideas").await.unwrap();
        vault.rename(&path("Work/Plan.typ"), "ideas").await.unwrap();

        assert_eq!(collisions(&vault.tree()).len(), 3);
    }

    async fn blocking_refuses_to_create_a_note_with_a_name_in_use() {
        let mut vault = Vault::open(storage(&[
            (".rocky/settings.json", BLOCK),
            ("Ideas.typ", ""),
            ("Work/Plan.typ", ""),
        ]))
        .await
        .unwrap();

        let refused = vault.create_note(&path("Work"), "ideas").await;

        assert_eq!(
            refused,
            Err(Error::DuplicateName {
                name: "ideas".to_owned(),
                existing: path("Ideas.typ"),
            })
        );
        assert!(collisions(&vault.tree()).is_empty());
        assert_eq!(vault.tree().children[0].children.len(), 1);
    }

    async fn blocking_refuses_to_rename_a_note_to_a_name_in_use() {
        let mut vault = Vault::open(storage(&[
            (".rocky/settings.json", BLOCK),
            ("Ideas.typ", ""),
            ("Work/Plan.typ", ""),
        ]))
        .await
        .unwrap();

        let refused = vault.rename(&path("Work/Plan.typ"), "Ideas").await;

        assert!(matches!(refused, Err(Error::DuplicateName { .. })));
        assert_eq!(vault.read_note(&path("Work/Plan.typ")).await.unwrap(), "");
    }

    async fn blocking_still_lets_a_note_change_the_case_of_its_own_name() {
        let mut vault = Vault::open(storage(&[
            (".rocky/settings.json", BLOCK),
            ("Work/plan.typ", ""),
        ]))
        .await
        .unwrap();

        let renamed = vault.rename(&path("Work/plan.typ"), "Plan").await.unwrap();

        assert_eq!(renamed, path("Work/Plan.typ"));
    }

    async fn blocking_leaves_folders_alone() {
        let mut vault = Vault::open(storage(&[
            (".rocky/settings.json", BLOCK),
            ("Ideas.typ", ""),
        ]))
        .await
        .unwrap();

        vault.create_folder(&VaultPath::ROOT, "Ideas").await.unwrap();
    }

    async fn switching_to_block_takes_effect_at_once() {
        let mut vault = Vault::open(storage(&[("Ideas.typ", "")])).await.unwrap();
        let mut settings = vault.settings().clone();
        settings.note_name_collisions = NameCollisions::Block;
        vault.write_settings(settings).await.unwrap();

        let refused = vault.create_note(&path(""), "Ideas").await;

        assert!(matches!(refused, Err(Error::AlreadyExists(_))));
        vault.create_folder(&VaultPath::ROOT, "Work").await.unwrap();
        let refused = vault.create_note(&path("Work"), "Ideas").await;
        assert!(matches!(refused, Err(Error::DuplicateName { .. })));
    }

    async fn a_refused_duplicate_says_where_the_name_is_in_use() {
        let error = Error::DuplicateName {
            name: "Ideas".to_owned(),
            existing: path("Work/Ideas.typ"),
        };

        assert_eq!(
            error.to_string(),
            "\"Ideas\" is already the name of \"Work/Ideas.typ\"; this vault's settings require note names to be unique"
        );
    }
}

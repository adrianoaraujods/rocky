//! Seam 1 (spec #38, Testing Decisions): folder notes (ADR-0022) and creating
//! a child under any note (ADR-0025), through the `rocky-core` public API
//! against the in-memory storage backend. Every test runs natively and on
//! wasm32.

mod support;

use rocky_core::{Error, MemoryStorage, NodeKind, TreeNode, Vault, VaultPath};
use support::async_test;

/// The tree as indented lines; a folder with a folder note shows it after
/// the folder's name.
fn outline(node: &TreeNode) -> Vec<String> {
    fn walk(node: &TreeNode, depth: usize, lines: &mut Vec<String>) {
        for child in &node.children {
            let suffix = match (&child.kind, &child.folder_note) {
                (NodeKind::Folder, Some(note)) => format!("/ -> {note}"),
                (NodeKind::Folder, None) => "/".to_owned(),
                _ => String::new(),
            };
            lines.push(format!("{}{}{suffix}", "  ".repeat(depth), child.name));
            walk(child, depth + 1, lines);
        }
    }
    let mut lines = Vec::new();
    walk(node, 0, &mut lines);
    lines
}

fn path(path: &str) -> VaultPath {
    VaultPath::new(path).unwrap()
}

fn storage(files: &[(&str, &str)]) -> MemoryStorage {
    MemoryStorage::with_files(files.iter().map(|(path, text)| (*path, text.as_bytes())))
}

async_test! {
    async fn a_folder_opens_the_note_inside_it_that_shares_its_name() {
        let vault = Vault::open(storage(&[
            ("Projects/Projects.typ", "= Projects"),
            ("Projects/Rocky.typ", "= Rocky"),
            ("Archive/Old.typ", ""),
        ]))
        .await
        .unwrap();

        assert_eq!(
            outline(&vault.tree()),
            [
                "Archive/",
                "  Old.typ",
                "Projects/ -> Projects/Projects.typ",
                "  Rocky.typ",
            ]
        );
    }

    async fn renaming_a_folder_renames_its_folder_note() {
        let files = storage(&[
            ("Projects/Projects.typ", "= Projects"),
            ("Projects/Rocky.typ", "= Rocky"),
        ]);
        let mut vault = Vault::open(files.clone()).await.unwrap();

        let renamed = vault.rename(&path("Projects"), "Work").await.unwrap();

        assert_eq!(renamed, path("Work"));
        assert_eq!(vault.read_note(&path("Work/Work.typ")).await.unwrap(), "= Projects");
        let reopened = Vault::open(files).await.unwrap();
        assert_eq!(
            outline(&reopened.tree()),
            ["Work/ -> Work/Work.typ", "  Rocky.typ"]
        );
    }

    async fn renaming_a_folder_note_renames_its_folder() {
        let files = storage(&[
            ("Projects/Projects.typ", "= Projects"),
            ("Projects/Rocky.typ", "= Rocky"),
        ]);
        let mut vault = Vault::open(files.clone()).await.unwrap();

        let renamed = vault
            .rename(&path("Projects/Projects.typ"), "Work")
            .await
            .unwrap();

        assert_eq!(renamed, path("Work/Work.typ"));
        let reopened = Vault::open(files).await.unwrap();
        assert_eq!(
            outline(&reopened.tree()),
            ["Work/ -> Work/Work.typ", "  Rocky.typ"]
        );
    }

    async fn a_pair_is_not_renamed_when_either_new_name_is_taken() {
        let files = storage(&[
            ("Projects/Projects.typ", "= Projects"),
            ("Projects/Work.typ", "= Work inside"),
            ("Archive/Old.typ", ""),
        ]);
        let mut vault = Vault::open(files.clone()).await.unwrap();

        let inside = vault.rename(&path("Projects"), "Work").await;
        let beside = vault.rename(&path("Projects/Projects.typ"), "Archive").await;

        assert_eq!(inside, Err(Error::AlreadyExists(path("Projects/Work.typ"))));
        assert_eq!(beside, Err(Error::AlreadyExists(path("Archive"))));
        let reopened = Vault::open(files).await.unwrap();
        assert_eq!(
            outline(&reopened.tree()),
            [
                "Archive/",
                "  Old.typ",
                "Projects/ -> Projects/Projects.typ",
                "  Work.typ",
            ]
        );
    }

    async fn a_note_named_like_a_folder_beside_it_is_a_plain_note() {
        let files = storage(&[
            ("Projects.typ", "= Beside"),
            ("Projects/Rocky.typ", ""),
        ]);
        let mut vault = Vault::open(files.clone()).await.unwrap();

        let renamed = vault.rename(&path("Projects.typ"), "Plans").await.unwrap();

        assert_eq!(renamed, path("Plans.typ"));
        let reopened = Vault::open(files).await.unwrap();
        assert_eq!(
            outline(&reopened.tree()),
            ["Projects/", "  Rocky.typ", "Plans.typ"]
        );
    }
}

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

    async fn a_child_of_a_plain_note_turns_it_into_a_folder_note_first() {
        let files = storage(&[("Ideas.typ", "= Ideas"), ("Other.typ", "")]);
        let mut vault = Vault::open(files.clone()).await.unwrap();

        let child = vault
            .create_child_note(&path("Ideas.typ"), "Garden")
            .await
            .unwrap();

        assert_eq!(child.path, path("Ideas/Garden.typ"));
        assert_eq!(child.parent, path("Ideas/Ideas.typ"));
        assert_eq!(vault.read_note(&child.path).await.unwrap(), "");
        assert_eq!(vault.read_note(&child.parent).await.unwrap(), "= Ideas");
        let reopened = Vault::open(files).await.unwrap();
        assert_eq!(
            outline(&reopened.tree()),
            ["Ideas/ -> Ideas/Ideas.typ", "  Garden.typ", "Other.typ"]
        );
    }

    async fn a_child_of_a_folder_note_goes_in_its_folder() {
        let files = storage(&[("Ideas/Ideas.typ", "= Ideas")]);
        let mut vault = Vault::open(files.clone()).await.unwrap();

        let child = vault
            .create_child_note(&path("Ideas/Ideas.typ"), "Garden")
            .await
            .unwrap();

        assert_eq!(child.path, path("Ideas/Garden.typ"));
        assert_eq!(child.parent, path("Ideas/Ideas.typ"));
        let reopened = Vault::open(files).await.unwrap();
        assert_eq!(
            outline(&reopened.tree()),
            ["Ideas/ -> Ideas/Ideas.typ", "  Garden.typ"]
        );
    }

    async fn a_plain_note_moves_into_a_folder_of_its_name_that_has_no_folder_note() {
        let files = storage(&[("Ideas.typ", "= Ideas"), ("Ideas/Seed.typ", "")]);
        let mut vault = Vault::open(files.clone()).await.unwrap();

        let child = vault
            .create_child_note(&path("Ideas.typ"), "Garden")
            .await
            .unwrap();

        assert_eq!(child.parent, path("Ideas/Ideas.typ"));
        let reopened = Vault::open(files).await.unwrap();
        assert_eq!(
            outline(&reopened.tree()),
            ["Ideas/ -> Ideas/Ideas.typ", "  Garden.typ", "  Seed.typ"]
        );
    }

    async fn a_child_with_a_blocked_name_leaves_its_plain_parent_where_it_is() {
        let files = storage(&[
            (".rocky/settings.json", r#"{ "noteNameCollisions": "block" }"#),
            ("Ideas.typ", "= Ideas"),
            ("Garden.typ", ""),
        ]);
        let mut vault = Vault::open(files.clone()).await.unwrap();

        let refused = vault.create_child_note(&path("Ideas.typ"), "Garden").await;

        assert!(matches!(refused, Err(Error::DuplicateName { .. })));
        let reopened = Vault::open(files).await.unwrap();
        assert_eq!(outline(&reopened.tree()), ["Garden.typ", "Ideas.typ"]);
    }

    async fn a_refused_child_leaves_its_plain_parent_where_it_is() {
        let files = storage(&[
            ("Ideas.typ", "= Ideas"),
            ("Plans.typ", "= Plans"),
            ("Plans/Plans.typ", "= Other plans"),
        ]);
        let mut vault = Vault::open(files.clone()).await.unwrap();

        let forbidden = vault.create_child_note(&path("Ideas.typ"), "A#B").await;
        let same_name = vault.create_child_note(&path("Ideas.typ"), "Ideas").await;
        let taken = vault.create_child_note(&path("Plans.typ"), "Garden").await;

        assert!(matches!(forbidden, Err(Error::InvalidName { .. })));
        assert_eq!(same_name, Err(Error::AlreadyExists(path("Ideas/Ideas.typ"))));
        assert_eq!(taken, Err(Error::AlreadyExists(path("Plans/Plans.typ"))));
        let reopened = Vault::open(files).await.unwrap();
        assert_eq!(
            outline(&reopened.tree()),
            ["Plans/ -> Plans/Plans.typ", "Ideas.typ", "Plans.typ"]
        );
    }
}

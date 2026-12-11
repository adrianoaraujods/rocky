//! Seam 1 (spec #38, Testing Decisions): moving notes, files and folders to
//! another folder (issue #56), through the `rocky-core` public API against
//! the in-memory storage backend. Every test runs natively and on wasm32.

mod support;

use rocky_core::{Error, MemoryStorage, NodeKind, Resolution, TreeNode, Vault, VaultPath};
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

fn resolved(target: &str) -> Resolution {
    Resolution::Resolved(path(target))
}

async_test! {
    async fn moving_a_note_to_another_folder_moves_its_file() {
        let files = storage(&[
            ("Work/Ideas.typ", "= Ideas"),
            ("Archive/Seed.typ", ""),
        ]);
        let mut vault = Vault::open(files.clone()).await.unwrap();

        let moved = vault.move_to(&path("Work/Ideas.typ"), &path("Archive")).await.unwrap();

        assert_eq!(moved, path("Archive/Ideas.typ"));
        assert_eq!(vault.read_note(&moved).await.unwrap(), "= Ideas");
        let reopened = Vault::open(files).await.unwrap();
        assert_eq!(
            outline(&reopened.tree()),
            ["Archive/", "  Ideas.typ", "  Seed.typ", "Work/"]
        );
    }

    async fn moving_a_file_moves_it_too() {
        let files = storage(&[
            ("Work/plan.pdf", "%PDF"),
            ("Archive/Seed.typ", ""),
        ]);
        let mut vault = Vault::open(files.clone()).await.unwrap();

        let moved = vault.move_to(&path("Work/plan.pdf"), &path("Archive")).await.unwrap();

        assert_eq!(moved, path("Archive/plan.pdf"));
        let reopened = Vault::open(files).await.unwrap();
        assert_eq!(outline(&reopened.tree()), ["Archive/", "  plan.pdf", "  Seed.typ", "Work/"]);
    }

    async fn moving_a_note_to_the_root_moves_it_out_of_its_folder() {
        let files = storage(&[("Work/Ideas.typ", "= Ideas"), ("Archive/Seed.typ", "")]);
        let mut vault = Vault::open(files.clone()).await.unwrap();

        let moved = vault.move_to(&path("Work/Ideas.typ"), &VaultPath::ROOT).await.unwrap();

        assert_eq!(moved, path("Ideas.typ"));
        let reopened = Vault::open(files).await.unwrap();
        assert_eq!(outline(&reopened.tree()), ["Archive/", "  Seed.typ", "Work/", "Ideas.typ"]);
    }

    async fn moving_a_folder_moves_its_contents_and_its_folder_note() {
        let files = storage(&[
            ("Projects/Projects.typ", "= Projects"),
            ("Projects/Rocky.typ", "= Rocky"),
            ("Work/Seed.typ", ""),
        ]);
        let mut vault = Vault::open(files.clone()).await.unwrap();

        let moved = vault.move_to(&path("Projects"), &path("Work")).await.unwrap();

        assert_eq!(moved, path("Work/Projects"));
        assert_eq!(vault.read_note(&path("Work/Projects/Projects.typ")).await.unwrap(), "= Projects");
        assert_eq!(vault.read_note(&path("Work/Projects/Rocky.typ")).await.unwrap(), "= Rocky");
        let reopened = Vault::open(files).await.unwrap();
        assert_eq!(
            outline(&reopened.tree()),
            [
                "Work/",
                "  Projects/ -> Work/Projects/Projects.typ",
                "    Rocky.typ",
                "  Seed.typ",
            ]
        );
    }

    async fn moving_a_folder_note_moves_its_folder() {
        let files = storage(&[
            ("Projects/Projects.typ", "= Projects"),
            ("Projects/Rocky.typ", "= Rocky"),
            ("Work/Seed.typ", ""),
        ]);
        let mut vault = Vault::open(files.clone()).await.unwrap();

        let moved = vault
            .move_to(&path("Projects/Projects.typ"), &path("Work"))
            .await
            .unwrap();

        assert_eq!(moved, path("Work/Projects/Projects.typ"));
        let reopened = Vault::open(files).await.unwrap();
        assert_eq!(
            outline(&reopened.tree()),
            ["Work/", "  Projects/ -> Work/Projects/Projects.typ", "    Rocky.typ", "  Seed.typ"]
        );
    }

    async fn moving_to_where_the_entry_already_is_keeps_its_path() {
        let files = storage(&[
            ("Work/Ideas.typ", "= Ideas"),
            ("Work/Work.typ", "= Work"),
            ("Archive/Seed.typ", ""),
        ]);
        let mut vault = Vault::open(files.clone()).await.unwrap();

        let note = vault
            .move_to(&path("Work/Ideas.typ"), &path("Work"))
            .await
            .unwrap();
        let folder = vault
            .move_to(&path("Work"), &VaultPath::ROOT)
            .await
            .unwrap();

        assert_eq!(note, path("Work/Ideas.typ"));
        assert_eq!(folder, path("Work"));
        let reopened = Vault::open(files).await.unwrap();
        assert_eq!(
            outline(&reopened.tree()),
            ["Archive/", "  Seed.typ", "Work/ -> Work/Work.typ", "  Ideas.typ"]
        );
    }

    async fn moving_onto_a_path_that_is_taken_is_refused() {
        let files = storage(&[
            ("Work/Ideas.typ", "= Ideas"),
            ("Archive/Ideas.typ", "= Ideas in the archive"),
        ]);
        let mut vault = Vault::open(files.clone()).await.unwrap();

        let moved = vault.move_to(&path("Work/Ideas.typ"), &path("Archive")).await;

        assert_eq!(moved, Err(Error::AlreadyExists(path("Archive/Ideas.typ"))));
        let reopened = Vault::open(files).await.unwrap();
        assert_eq!(
            outline(&reopened.tree()),
            ["Archive/", "  Ideas.typ", "Work/", "  Ideas.typ"]
        );
    }

    async fn moving_a_folder_into_itself_or_inside_it_is_refused() {
        let files = storage(&[
            ("Projects/Projects.typ", "= Projects"),
            ("Projects/2025/Old.typ", ""),
        ]);
        let mut vault = Vault::open(files.clone()).await.unwrap();

        let into_self = vault.move_to(&path("Projects"), &path("Projects")).await;
        let into_child = vault
            .move_to(&path("Projects"), &path("Projects/2025"))
            .await;

        assert!(matches!(into_self, Err(Error::InvalidPath(_))));
        assert!(matches!(into_child, Err(Error::InvalidPath(_))));
        let reopened = Vault::open(files).await.unwrap();
        assert_eq!(
            outline(&reopened.tree()),
            ["Projects/ -> Projects/Projects.typ", "  2025/", "    Old.typ"]
        );
    }

    async fn moving_to_a_folder_outside_the_tree_is_refused() {
        let files = storage(&[("Work/Ideas.typ", "= Ideas"), ("Archive/Seed.typ", "")]);
        let mut vault = Vault::open(files.clone()).await.unwrap();

        let missing = vault.move_to(&path("Work/Ideas.typ"), &path("Nowhere")).await;
        let into_a_note = vault
            .move_to(&path("Work/Ideas.typ"), &path("Archive/Seed.typ"))
            .await;

        assert_eq!(missing, Err(Error::NotFound(path("Nowhere"))));
        assert_eq!(into_a_note, Err(Error::NotFound(path("Archive/Seed.typ"))));
        let reopened = Vault::open(files).await.unwrap();
        assert_eq!(
            outline(&reopened.tree()),
            ["Archive/", "  Seed.typ", "Work/", "  Ideas.typ"]
        );
    }

    async fn moving_the_root_is_refused() {
        let files = storage(&[("Work/Ideas.typ", "= Ideas")]);
        let mut vault = Vault::open(files).await.unwrap();

        let moved = vault.move_to(&VaultPath::ROOT, &path("Work")).await;

        assert!(matches!(moved, Err(Error::InvalidPath(_))));
    }

    async fn a_moved_note_is_found_by_its_alias_at_its_new_path() {
        let files = storage(&[
            ("Work/Tips.typ", "/*---\naliases: [csharp]\n---*/\n= Tips\n"),
            ("Archive/Seed.typ", ""),
        ]);
        let mut vault = Vault::open(files).await.unwrap();

        let moved = vault
            .move_to(&path("Work/Tips.typ"), &path("Archive"))
            .await
            .unwrap();

        assert_eq!(moved, path("Archive/Tips.typ"));
        assert_eq!(
            vault.resolve_link(&path("Seed.typ"), "csharp").resolution,
            resolved("Archive/Tips.typ")
        );
    }
}

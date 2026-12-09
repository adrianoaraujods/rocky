//! Seam 1 (spec #38, Testing Decisions) for the trash (ADR-0019): deleting
//! from a vault, the Trash view's listing and restoring, through the
//! `rocky-core` public API against the in-memory storage backend. Every test
//! runs natively and on wasm32.

mod support;

use rocky_core::{Error, MemoryStorage, NodeKind, Storage, TrashEntry, TreeNode, Vault, VaultPath};
use support::async_test;

fn outline(node: &TreeNode) -> Vec<String> {
    fn walk(node: &TreeNode, depth: usize, lines: &mut Vec<String>) {
        for child in &node.children {
            let suffix = if child.kind == NodeKind::Folder {
                "/"
            } else {
                ""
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

/// The trash as `original <- place in the trash` lines.
fn listing(entries: &[TrashEntry]) -> Vec<String> {
    entries
        .iter()
        .map(|entry| format!("{} <- {}", entry.original, entry.path))
        .collect()
}

async_test! {
    async fn deleting_a_note_moves_it_to_the_trash_and_out_of_the_tree() {
        let files = storage(&[("Ideas.typ", "= Ideas"), ("Projects/Rocky.typ", "= Rocky")]);
        let mut vault = Vault::open(files.clone()).await.unwrap();

        vault.trash(&path("Projects/Rocky.typ")).await.unwrap();

        assert_eq!(outline(&vault.tree()), ["Projects/", "Ideas.typ"]);
        assert_eq!(files.read(&path("Projects/Rocky.typ")).await.unwrap(), None);
        let trashed = vault.trashed().await.unwrap();
        assert_eq!(listing(&trashed), ["Projects/Rocky.typ <- .rocky/trash/Projects/Rocky.typ"]);
        assert_eq!(trashed[0].kind, NodeKind::Note);
        assert!(!vault.uses_system_trash());
    }

    async fn deleting_a_folder_trashes_everything_in_it_as_one_entry() {
        let mut vault = Vault::open(storage(&[
            ("Old/a.typ", "a"),
            ("Old/Deep/b.png", "b"),
            ("Keep.typ", ""),
        ]))
        .await
        .unwrap();

        vault.trash(&path("Old")).await.unwrap();

        assert_eq!(outline(&vault.tree()), ["Keep.typ"]);
        let trashed = vault.trashed().await.unwrap();
        assert_eq!(listing(&trashed), ["Old <- .rocky/trash/Old"]);
        assert_eq!(trashed[0].kind, NodeKind::Folder);
    }

    async fn only_what_is_in_the_tree_can_be_deleted() {
        let mut vault = Vault::open(storage(&[
            ("Ideas.typ", ""),
            (".rocky/settings.json", "{}"),
        ]))
        .await
        .unwrap();

        for target in ["Missing.typ", ".rocky/settings.json", ".rocky"] {
            assert_eq!(
                vault.trash(&path(target)).await,
                Err(Error::NotFound(path(target))),
                "{target}"
            );
        }
        assert_eq!(
            vault.trash(&VaultPath::ROOT).await,
            Err(Error::InvalidPath(String::new()))
        );
    }

    async fn restoring_puts_a_note_back_at_its_original_path() {
        let files = storage(&[("Projects/Rocky.typ", "= Rocky")]);
        let mut vault = Vault::open(files.clone()).await.unwrap();
        vault.trash(&path("Projects/Rocky.typ")).await.unwrap();

        let restored = vault
            .restore(&path(".rocky/trash/Projects/Rocky.typ"))
            .await
            .unwrap();

        assert_eq!(restored, path("Projects/Rocky.typ"));
        assert_eq!(outline(&vault.tree()), ["Projects/", "  Rocky.typ"]);
        assert_eq!(vault.read_note(&restored).await.unwrap(), "= Rocky");
        assert_eq!(vault.trashed().await.unwrap(), []);
        // Nothing is left behind in the trash.
        assert_eq!(files.stat(&path(".rocky/trash/Projects")).await.unwrap(), None);
    }

    async fn restoring_recreates_folders_deleted_since() {
        let mut vault = Vault::open(storage(&[("Work/2026/Plan.typ", "plan")]))
            .await
            .unwrap();
        vault.trash(&path("Work/2026/Plan.typ")).await.unwrap();
        vault.trash(&path("Work")).await.unwrap();

        vault
            .restore(&path(".rocky/trash/Work/2026/Plan.typ"))
            .await
            .unwrap();

        assert_eq!(outline(&vault.tree()), ["Work/", "  2026/", "    Plan.typ"]);
        assert_eq!(listing(&vault.trashed().await.unwrap()), ["Work <- .rocky/trash/Work (2)"]);
    }

    async fn restoring_a_folder_brings_back_everything_in_it() {
        let mut vault = Vault::open(storage(&[("Old/a.typ", "a"), ("Old/Deep/b.png", "b")]))
            .await
            .unwrap();
        vault.trash(&path("Old")).await.unwrap();

        vault.restore(&path(".rocky/trash/Old")).await.unwrap();

        assert_eq!(outline(&vault.tree()), ["Old/", "  Deep/", "    b.png", "  a.typ"]);
        assert_eq!(vault.trashed().await.unwrap(), []);
    }

    async fn a_note_deleted_twice_is_restored_to_where_it_came_from_each_time() {
        let mut vault = Vault::open(storage(&[("Ideas.typ", "first")])).await.unwrap();
        vault.trash(&path("Ideas.typ")).await.unwrap();
        vault.write_note(&path("Ideas.typ"), "second").await.unwrap();
        vault.trash(&path("Ideas.typ")).await.unwrap();

        assert_eq!(
            listing(&vault.trashed().await.unwrap()),
            [
                "Ideas.typ <- .rocky/trash/Ideas (2).typ",
                "Ideas.typ <- .rocky/trash/Ideas.typ",
            ]
        );
        let restored = vault.restore(&path(".rocky/trash/Ideas (2).typ")).await.unwrap();

        assert_eq!(restored, path("Ideas.typ"));
        assert_eq!(vault.read_note(&restored).await.unwrap(), "second");
    }

    async fn restoring_never_overwrites_what_is_at_the_original_path() {
        let files = storage(&[("Ideas.typ", "old")]);
        let mut vault = Vault::open(files.clone()).await.unwrap();
        vault.trash(&path("Ideas.typ")).await.unwrap();
        vault.write_note(&path("Ideas.typ"), "new").await.unwrap();

        assert_eq!(
            vault.restore(&path(".rocky/trash/Ideas.typ")).await,
            Err(Error::AlreadyExists(path("Ideas.typ")))
        );
        assert_eq!(vault.read_note(&path("Ideas.typ")).await.unwrap(), "new");
        assert_eq!(listing(&vault.trashed().await.unwrap()), ["Ideas.typ <- .rocky/trash/Ideas.typ"]);
    }

    async fn only_trash_entries_can_be_restored() {
        let mut vault = Vault::open(storage(&[("Ideas.typ", "")])).await.unwrap();

        for target in ["Ideas.typ", ".rocky/trash/Missing.typ", ".rocky/trash"] {
            assert_eq!(
                vault.restore(&path(target)).await,
                Err(Error::NotFound(path(target))),
                "{target}"
            );
        }
    }

    async fn the_trash_survives_reopening_the_vault() {
        let files = storage(&[("Inbox/Idea.typ", "x")]);
        let mut vault = Vault::open(files.clone()).await.unwrap();
        vault.trash(&path("Inbox/Idea.typ")).await.unwrap();

        let mut reopened = Vault::open(files).await.unwrap();

        assert_eq!(
            listing(&reopened.trashed().await.unwrap()),
            ["Inbox/Idea.typ <- .rocky/trash/Inbox/Idea.typ"]
        );
        reopened.restore(&path(".rocky/trash/Inbox/Idea.typ")).await.unwrap();
        assert_eq!(outline(&reopened.tree()), ["Inbox/", "  Idea.typ"]);
    }

    async fn files_put_in_the_trash_outside_rocky_are_listed_at_their_path_there() {
        // A trash written by another device, or whose record was lost: each
        // file is restored to the path it has inside `.rocky/trash/`.
        let files = storage(&[
            (".rocky/trash/Projects/Rocky.typ", "= Rocky"),
            (".rocky/trash/photo.png", ""),
        ]);
        files.create_folder(&path(".rocky/trash/Empty")).await.unwrap();
        let mut vault = Vault::open(files).await.unwrap();

        assert_eq!(
            listing(&vault.trashed().await.unwrap()),
            [
                "Empty <- .rocky/trash/Empty",
                "Projects/Rocky.typ <- .rocky/trash/Projects/Rocky.typ",
                "photo.png <- .rocky/trash/photo.png",
            ]
        );
        vault.restore(&path(".rocky/trash/Projects/Rocky.typ")).await.unwrap();
        assert_eq!(outline(&vault.tree()), ["Projects/", "  Rocky.typ"]);
    }
}

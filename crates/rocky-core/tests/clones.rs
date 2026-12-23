//! Seam 1 (spec #38, Testing Decisions) for clones in the tree overlay
//! (issue #69), through the `rocky-core` public API against the in-memory
//! storage backend. Every test runs natively and on wasm32.

mod support;

use rocky_core::{MemoryStorage, NodeKind, NoteHeader, Storage, TreeNode, Vault, VaultPath};
use support::async_test;

fn path(path: &str) -> VaultPath {
    VaultPath::new(path).unwrap()
}

fn storage(files: &[(&str, &str)]) -> MemoryStorage {
    MemoryStorage::with_files(files.iter().map(|(path, text)| (*path, text.as_bytes())))
}

fn positions<'a>(node: &'a TreeNode, path: &VaultPath, found: &mut Vec<&'a TreeNode>) {
    if node.path == *path && node.kind == NodeKind::Note {
        found.push(node);
    }
    for child in &node.children {
        positions(child, path, found);
    }
}

fn positions_of<'a>(tree: &'a TreeNode, note: &str) -> Vec<&'a TreeNode> {
    let mut found = Vec::new();
    positions(tree, &path(note), &mut found);
    found
}

async_test! {
    async fn parents_add_distinct_clone_positions_under_folders_and_plain_notes() {
        let vault = Vault::open(storage(&[
            ("Home/Shared.typ", "/*---\nparents:\n  - /Archive\n  - Plain\n---*/\nShared."),
            ("Home/Home.typ", "Home"),
            ("Archive/Keep.typ", "Keep"),
            ("Plain.typ", "Plain"),
        ]))
        .await
        .unwrap();

        let tree = vault.tree();
        let positions = positions_of(&tree, "Home/Shared.typ");
        assert_eq!(positions.len(), 3);
        assert_eq!(positions.iter().filter(|node| !node.clone).count(), 1);
        let home = positions.iter().find(|node| !node.clone).unwrap();
        assert_eq!(home.clone_parent, None);
        let mut parents: Vec<_> = positions
            .iter()
            .filter(|node| node.clone)
            .map(|node| node.clone_parent.as_ref().unwrap().as_str())
            .collect();
        parents.sort();
        assert_eq!(parents, ["Archive", "Plain.typ"]);

        let plain = tree
            .children
            .iter()
            .find(|node| node.path == path("Plain.typ"))
            .unwrap();
        assert!(plain.children.iter().any(|node| {
            node.path == path("Home/Shared.typ")
                && node.clone
                && node.clone_parent == Some(path("Plain.typ"))
        }));
    }

    async fn a_folder_wins_as_a_parent_over_a_note_named_so_in_another_case_or_by_alias() {
        let vault = Vault::open(storage(&[
            ("Shared.typ", "/*---\nparents: [archive]\n---*/\n"),
            ("archive/Keep.typ", ""),
            ("Work/Archive.typ", ""),
            ("Old.typ", "/*---\naliases: [archive]\n---*/\n"),
        ]))
        .await
        .unwrap();

        let tree = vault.tree();
        let parents: Vec<_> = positions_of(&tree, "Shared.typ")
            .iter()
            .filter_map(|node| node.clone_parent.clone())
            .collect();
        assert_eq!(parents, [path("archive")]);
    }

    async fn removing_a_clone_only_edits_its_parents_property() {
        let files = storage(&[
            ("Shared.typ", "/*---\ntitle: Shared note\nparents:\n  - /Archive\n  - Plain\ntags: [keep]\n---*/\nBody stays."),
            ("Archive/Keep.typ", "Keep"),
            ("Plain.typ", "Plain"),
        ]);
        let mut vault = Vault::open(files.clone()).await.unwrap();

        vault
            .remove_clone(&path("Shared.typ"), &path("Archive"))
            .await
            .unwrap();

        assert_eq!(positions_of(&vault.tree(), "Shared.typ").len(), 2);
        let text = vault.read_note(&path("Shared.typ")).await.unwrap();
        let header = NoteHeader::parse(&text);
        assert_eq!(header.properties().parents(), ["Plain"]);
        assert_eq!(header.properties().title(), Some("Shared note"));
        assert_eq!(header.properties().tags(), ["keep"]);
        assert!(text.ends_with("Body stays."));
        assert!(files.read(&path("Shared.typ")).await.unwrap().is_some());
        assert!(vault.trashed().await.unwrap().is_empty());

        vault
            .remove_clone(&path("Shared.typ"), &path("Plain.typ"))
            .await
            .unwrap();
        let tree = vault.tree();
        let positions = positions_of(&tree, "Shared.typ");
        assert_eq!(positions.len(), 1);
        assert!(!positions[0].clone);
        assert!(NoteHeader::parse(&vault.read_note(&path("Shared.typ")).await.unwrap())
            .properties()
            .parents()
            .is_empty());
    }

    async fn deleting_the_home_trashes_the_file_and_every_position_disappears() {
        let files = storage(&[
            ("Shared.typ", "/*---\nparents: [Plain]\n---*/\nShared."),
            ("Plain.typ", "Plain"),
        ]);
        let mut vault = Vault::open(files.clone()).await.unwrap();
        assert_eq!(positions_of(&vault.tree(), "Shared.typ").len(), 2);

        vault.trash(&path("Shared.typ")).await.unwrap();

        assert!(positions_of(&vault.tree(), "Shared.typ").is_empty());
        assert_eq!(files.read(&path("Shared.typ")).await.unwrap(), None);
        assert_eq!(
            files.read(&path(".rocky/trash/Shared.typ")).await.unwrap(),
            Some(b"/*---\nparents: [Plain]\n---*/\nShared.".to_vec())
        );
    }

    async fn saving_parents_refreshes_the_overlay_and_moving_keeps_the_clones() {
        let files = storage(&[
            ("Shared.typ", "Shared"),
            ("Plain.typ", "Plain"),
            ("Archive/Keep.typ", "Keep"),
        ]);
        let mut vault = Vault::open(files).await.unwrap();

        vault
            .write_note(&path("Shared.typ"), "/*---\nparents: [Plain]\n---*/\nShared")
            .await
            .unwrap();
        assert_eq!(positions_of(&vault.tree(), "Shared.typ").len(), 2);

        vault.move_to(&path("Shared.typ"), &path("Archive")).await.unwrap();
        let tree = vault.tree();
        let positions = positions_of(&tree, "Archive/Shared.typ");
        assert_eq!(positions.len(), 2);
        assert!(positions.iter().any(|node| {
            node.clone && node.clone_parent == Some(path("Plain.typ"))
        }));
    }

    async fn parent_cycles_and_missing_parents_do_not_make_an_infinite_or_phantom_tree() {
        let vault = Vault::open(storage(&[
            ("A.typ", "/*---\nparents: [B, Missing]\n---*/\nA"),
            ("B.typ", "/*---\nparents: [A]\n---*/\nB"),
        ]))
        .await
        .unwrap();

        let tree = vault.tree();
        assert_eq!(positions_of(&tree, "A.typ").len(), 2);
        assert_eq!(positions_of(&tree, "B.typ").len(), 2);
        assert!(positions_of(&tree, "Missing.typ").is_empty());
    }
}

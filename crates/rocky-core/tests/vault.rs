//! Seam 1 (spec #38, Testing Decisions): the `rocky-core` public API against
//! the in-memory storage backend. Every test runs natively and on wasm32.

mod support;

use rocky_core::{Error, MemoryStorage, NodeKind, Storage, TreeNode, Vault, VaultPath};
use support::async_test;

/// The tree as indented lines, `name/` for folders, so a whole tree can be
/// compared with one literal.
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

async_test! {
    async fn opening_a_vault_shows_its_folder_tree() {
        let vault = Vault::open(storage(&[
            ("Ideas.typ", "= Ideas"),
            ("Projects/Rocky.typ", "= Rocky"),
            ("Projects/plan.pdf", "%PDF"),
            ("Archive/2025/Old.typ", ""),
        ]))
        .await
        .unwrap();

        assert_eq!(
            outline(&vault.tree()),
            [
                "Archive/",
                "  2025/",
                "    Old.typ",
                "Projects/",
                "  plan.pdf",
                "  Rocky.typ",
                "Ideas.typ",
            ]
        );
    }

    async fn notes_are_typst_files_and_everything_else_is_a_file() {
        let vault = Vault::open(storage(&[
            ("Ideas.typ", ""),
            ("photo.png", ""),
            ("script.py", ""),
            (".typ", ""),
        ]))
        .await
        .unwrap();

        let kinds: Vec<_> = vault
            .tree()
            .children
            .iter()
            .map(|node| (node.name.clone(), node.kind))
            .collect();
        assert_eq!(
            kinds,
            [
                (".typ".to_owned(), NodeKind::File),
                ("Ideas.typ".to_owned(), NodeKind::Note),
                ("photo.png".to_owned(), NodeKind::File),
                ("script.py".to_owned(), NodeKind::File),
            ]
        );
    }

    async fn empty_folders_are_part_of_the_tree() {
        let files = MemoryStorage::new();
        files.create_folder(&path("Inbox/Later")).await.unwrap();

        let vault = Vault::open(files).await.unwrap();

        assert_eq!(outline(&vault.tree()), ["Inbox/", "  Later/"]);
    }

    async fn rocky_and_git_folders_are_always_ignored() {
        let vault = Vault::open(storage(&[
            (".rocky/settings.json", "{}"),
            (".rocky/trash/Old.typ", ""),
            (".git/HEAD", "ref: refs/heads/main"),
            ("Code/lib/.git/config", ""),
            ("Code/lib/main.typ", ""),
            (".github/workflows/ci.yml", ""),
        ]))
        .await
        .unwrap();

        assert_eq!(
            outline(&vault.tree()),
            [".github/", "  workflows/", "    ci.yml", "Code/", "  lib/", "    main.typ"]
        );
    }

    async fn ignore_patterns_from_workspace_settings_are_honoured() {
        let settings = r#"{ "ignore": ["build/", "*.log", "/Archive/2019", "node_modules"] }"#;
        let vault = Vault::open(storage(&[
            (".rocky/settings.json", settings),
            ("build/out.pdf", ""),
            ("Code/build/out.pdf", ""),
            ("Code/app/node_modules/x/index.js", ""),
            ("Code/app/main.typ", ""),
            ("Code/run.log", ""),
            ("Archive/2019/Old.typ", ""),
            ("Archive/2020/New.typ", ""),
            ("Projects/Archive/2019/Kept.typ", ""),
        ]))
        .await
        .unwrap();

        assert_eq!(
            outline(&vault.tree()),
            [
                "Archive/",
                "  2020/",
                "    New.typ",
                "Code/",
                "  app/",
                "    main.typ",
                "Projects/",
                "  Archive/",
                "    2019/",
                "      Kept.typ",
            ]
        );
    }

    async fn a_vault_with_unreadable_settings_still_opens() {
        let vault = Vault::open(storage(&[
            (".rocky/settings.json", "{ not json"),
            ("Ideas.typ", ""),
        ]))
        .await
        .unwrap();

        assert_eq!(outline(&vault.tree()), ["Ideas.typ"]);
    }
}

async_test! {
    async fn opening_a_note_reads_its_text() {
        let vault = Vault::open(storage(&[("Projects/Rocky.typ", "= Rocky\nNotes.")]))
            .await
            .unwrap();

        assert_eq!(
            vault.read_note(&path("Projects/Rocky.typ")).await.unwrap(),
            "= Rocky\nNotes."
        );
    }

    async fn only_indexed_notes_can_be_read() {
        let vault = Vault::open(storage(&[
            ("plan.pdf", "%PDF"),
            (".rocky/trash/Old.typ", "gone"),
        ]))
        .await
        .unwrap();

        assert_eq!(
            vault.read_note(&path("plan.pdf")).await,
            Err(Error::NotANote(path("plan.pdf")))
        );
        assert_eq!(
            vault.read_note(&path("Missing.typ")).await,
            Err(Error::NotFound(path("Missing.typ")))
        );
        assert_eq!(
            vault.read_note(&path(".rocky/trash/Old.typ")).await,
            Err(Error::NotFound(path(".rocky/trash/Old.typ")))
        );
    }

    async fn a_saved_note_is_still_there_when_the_vault_is_reopened() {
        let files = storage(&[("Ideas.typ", "= Ideas")]);
        let mut vault = Vault::open(files.clone()).await.unwrap();

        vault.write_note(&path("Ideas.typ"), "= Ideas\nMore.").await.unwrap();

        let reopened = Vault::open(files).await.unwrap();
        assert_eq!(
            reopened.read_note(&path("Ideas.typ")).await.unwrap(),
            "= Ideas\nMore."
        );
    }

    async fn saving_a_new_note_adds_it_and_its_folders_to_the_tree() {
        let mut vault = Vault::open(MemoryStorage::new()).await.unwrap();

        vault.write_note(&path("Work/2026/Plan.typ"), "").await.unwrap();

        assert_eq!(outline(&vault.tree()), ["Work/", "  2026/", "    Plan.typ"]);
        assert_eq!(vault.read_note(&path("Work/2026/Plan.typ")).await.unwrap(), "");
    }

    async fn only_notes_can_be_saved() {
        let mut vault = Vault::open(storage(&[("Inbox/a.typ", "")])).await.unwrap();

        for target in ["notes.txt", ".rocky/settings.typ", "Inbox"] {
            assert_eq!(
                vault.write_note(&path(target), "x").await,
                Err(Error::NotANote(path(target))),
                "{target}"
            );
        }
        assert_eq!(outline(&vault.tree()), ["Inbox/", "  a.typ"]);
    }
}

async_test! {
    async fn the_fallback_trash_keeps_the_original_path() {
        let files = storage(&[("Projects/Rocky.typ", "= Rocky")]);

        files.trash(&path("Projects/Rocky.typ")).await.unwrap();

        assert_eq!(files.read(&path("Projects/Rocky.typ")).await.unwrap(), None);
        assert_eq!(
            files.read(&path(".rocky/trash/Projects/Rocky.typ")).await.unwrap(),
            Some(b"= Rocky".to_vec())
        );
        let vault = Vault::open(files).await.unwrap();
        assert_eq!(outline(&vault.tree()), ["Projects/"]);
    }

    async fn the_fallback_trash_never_overwrites_what_it_holds() {
        let files = storage(&[("Ideas.typ", "first")]);
        files.trash(&path("Ideas.typ")).await.unwrap();
        files.write(&path("Ideas.typ"), b"second").await.unwrap();

        files.trash(&path("Ideas.typ")).await.unwrap();

        assert_eq!(
            files.read(&path(".rocky/trash/Ideas.typ")).await.unwrap(),
            Some(b"first".to_vec())
        );
        assert_eq!(
            files.read(&path(".rocky/trash/Ideas (2).typ")).await.unwrap(),
            Some(b"second".to_vec())
        );
    }

    async fn trashing_a_folder_moves_everything_in_it() {
        let files = storage(&[("Old/a.typ", "a"), ("Old/Deep/b.png", "b")]);
        files.create_folder(&path("Old/Empty")).await.unwrap();

        files.trash(&path("Old")).await.unwrap();

        assert_eq!(files.stat(&path("Old")).await.unwrap(), None);
        assert_eq!(
            files.read(&path(".rocky/trash/Old/Deep/b.png")).await.unwrap(),
            Some(b"b".to_vec())
        );
        assert!(files.stat(&path(".rocky/trash/Old/Empty")).await.unwrap().is_some());
    }
}

#[cfg_attr(not(target_arch = "wasm32"), test)]
#[cfg_attr(target_arch = "wasm32", wasm_bindgen_test::wasm_bindgen_test)]
fn vault_paths_never_leave_the_vault() {
    for invalid in ["../secret.typ", "a/../../b", "a//b", "./a", "a\\b", "a/"] {
        assert_eq!(
            VaultPath::new(invalid),
            Err(Error::InvalidPath(invalid.to_owned()))
        );
    }
    assert_eq!(path("/Work/Plan.typ"), path("Work/Plan.typ"));
    assert!(path("").is_root());
}

//! Seam 1 (spec #38, Testing Decisions): creating and renaming notes and
//! folders, and the note-name rules, through the `rocky-core` public API
//! against the in-memory storage backend. Every test runs natively and on
//! wasm32.

mod support;

use rocky_core::{Error, MemoryStorage, NameProblem, NodeKind, TreeNode, Vault, VaultPath};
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

async_test! {
    async fn a_new_note_is_an_empty_typst_file_in_its_folder() {
        let files = storage(&[("Projects/Rocky.typ", "= Rocky")]);
        let mut vault = Vault::open(files.clone()).await.unwrap();

        let created = vault.create_note(&path("Projects"), "Plan").await.unwrap();

        assert_eq!(created, path("Projects/Plan.typ"));
        assert_eq!(vault.read_note(&created).await.unwrap(), "");
        let reopened = Vault::open(files).await.unwrap();
        assert_eq!(
            outline(&reopened.tree()),
            ["Projects/", "  Plan.typ", "  Rocky.typ"]
        );
    }

    async fn a_note_name_may_not_contain_a_hash_or_a_character_windows_forbids() {
        let mut vault = Vault::open(storage(&[("Ideas.typ", "")])).await.unwrap();

        for (name, forbidden) in [
            ("Plan#2", '#'),
            ("a\\b", '\\'),
            ("10:30", ':'),
            ("Why*", '*'),
            ("What?", '?'),
            ("\"Quoted\"", '"'),
            ("<tag>", '<'),
            ("a > b", '>'),
            ("this|that", '|'),
        ] {
            let refused = vault.create_note(&VaultPath::ROOT, name).await;
            assert_eq!(
                refused,
                Err(Error::InvalidName {
                    name: name.to_owned(),
                    problem: NameProblem::Forbidden(forbidden),
                }),
                "{name}"
            );
        }
        assert_eq!(outline(&vault.tree()), ["Ideas.typ"]);
    }

    async fn a_refused_name_says_why() {
        let mut vault = Vault::open(MemoryStorage::new()).await.unwrap();

        let hash = vault.create_note(&VaultPath::ROOT, "Plan#2").await.unwrap_err();
        let colon = vault.create_note(&VaultPath::ROOT, "10:30").await.unwrap_err();

        assert_eq!(
            hash.to_string(),
            "\"Plan#2\" can't be used as a name: \"#\" separates a heading in a link"
        );
        assert_eq!(
            colon.to_string(),
            "\"10:30\" can't be used as a name: Windows doesn't allow \":\" in file names"
        );
    }

    async fn creating_a_note_never_replaces_one() {
        let files = storage(&[("Ideas.typ", "= Ideas")]);
        let mut vault = Vault::open(files).await.unwrap();

        assert_eq!(
            vault.create_note(&VaultPath::ROOT, "Ideas").await,
            Err(Error::AlreadyExists(path("Ideas.typ")))
        );
        assert_eq!(vault.read_note(&path("Ideas.typ")).await.unwrap(), "= Ideas");
    }

    async fn notes_are_created_only_in_folders_the_vault_shows() {
        let mut vault = Vault::open(storage(&[
            (".rocky/settings.json", r#"{ "ignore": ["drafts"] }"#),
            ("drafts/a.typ", ""),
            ("Ideas.typ", ""),
        ]))
        .await
        .unwrap();

        for folder in ["Missing", "drafts", ".rocky", "Ideas.typ"] {
            assert_eq!(
                vault.create_note(&path(folder), "New").await,
                Err(Error::NotFound(path(folder))),
                "{folder}"
            );
        }
        assert_eq!(outline(&vault.tree()), ["Ideas.typ"]);
    }

    async fn a_new_folder_is_empty_and_can_hold_new_notes() {
        let files = storage(&[("Projects/Rocky.typ", "")]);
        let mut vault = Vault::open(files.clone()).await.unwrap();

        let created = vault.create_folder(&path("Projects"), "2026").await.unwrap();
        vault.create_note(&created, "Plan").await.unwrap();
        let empty = vault.create_folder(&VaultPath::ROOT, "Inbox").await.unwrap();

        assert_eq!((created, empty), (path("Projects/2026"), path("Inbox")));
        let reopened = Vault::open(files).await.unwrap();
        assert_eq!(
            outline(&reopened.tree()),
            ["Inbox/", "Projects/", "  2026/", "    Plan.typ", "  Rocky.typ"]
        );
    }

    async fn folder_names_follow_the_same_rules() {
        let mut vault = Vault::open(storage(&[("Work/a.typ", "")])).await.unwrap();

        assert_eq!(
            vault.create_folder(&VaultPath::ROOT, "Q1|Q2").await,
            Err(Error::InvalidName {
                name: "Q1|Q2".to_owned(),
                problem: NameProblem::Forbidden('|'),
            })
        );
        assert_eq!(
            vault.create_folder(&VaultPath::ROOT, "Work").await,
            Err(Error::AlreadyExists(path("Work")))
        );
        assert_eq!(
            vault.create_folder(&path("Missing"), "New").await,
            Err(Error::NotFound(path("Missing")))
        );
        assert_eq!(outline(&vault.tree()), ["Work/", "  a.typ"]);
    }

    async fn empty_names_and_dots_are_refused() {
        let mut vault = Vault::open(MemoryStorage::new()).await.unwrap();

        for (name, problem) in [
            ("", NameProblem::Empty),
            ("  ", NameProblem::Empty),
            (".", NameProblem::Dots),
            ("..", NameProblem::Dots),
            ("a/b", NameProblem::Forbidden('/')),
        ] {
            let expected = Err(Error::InvalidName {
                name: name.to_owned(),
                problem,
            });
            assert_eq!(vault.create_folder(&VaultPath::ROOT, name).await, expected);
            assert_eq!(vault.create_note(&VaultPath::ROOT, name).await, expected);
        }
        assert!(outline(&vault.tree()).is_empty());
    }

    async fn renaming_a_note_renames_its_file() {
        let files = storage(&[("Projects/Rocky.typ", "= Rocky"), ("Ideas.typ", "")]);
        let mut vault = Vault::open(files.clone()).await.unwrap();

        let renamed = vault.rename(&path("Projects/Rocky.typ"), "Rocky app").await.unwrap();

        assert_eq!(renamed, path("Projects/Rocky app.typ"));
        assert_eq!(vault.read_note(&renamed).await.unwrap(), "= Rocky");
        assert_eq!(
            vault.read_note(&path("Projects/Rocky.typ")).await,
            Err(Error::NotFound(path("Projects/Rocky.typ")))
        );
        let reopened = Vault::open(files).await.unwrap();
        assert_eq!(
            outline(&reopened.tree()),
            ["Projects/", "  Rocky app.typ", "Ideas.typ"]
        );
    }

    async fn a_refused_rename_keeps_the_old_name() {
        let files = storage(&[("Ideas.typ", "= Ideas"), ("Plan.typ", "")]);
        let mut vault = Vault::open(files.clone()).await.unwrap();

        assert_eq!(
            vault.rename(&path("Ideas.typ"), "Ideas: 2026").await,
            Err(Error::InvalidName {
                name: "Ideas: 2026".to_owned(),
                problem: NameProblem::Forbidden(':'),
            })
        );
        assert_eq!(
            vault.rename(&path("Ideas.typ"), "Plan").await,
            Err(Error::AlreadyExists(path("Plan.typ")))
        );
        assert_eq!(vault.read_note(&path("Ideas.typ")).await.unwrap(), "= Ideas");
        let reopened = Vault::open(files).await.unwrap();
        assert_eq!(outline(&reopened.tree()), ["Ideas.typ", "Plan.typ"]);
    }

    async fn renaming_a_folder_keeps_everything_in_it() {
        let files = storage(&[("Work/Plan.typ", "= Plan"), ("Work/2026/a.pdf", "%PDF")]);
        let mut vault = Vault::open(files.clone()).await.unwrap();
        vault.create_folder(&path("Work"), "Empty").await.unwrap();

        let renamed = vault.rename(&path("Work"), "Job").await.unwrap();

        assert_eq!(renamed, path("Job"));
        assert_eq!(vault.read_note(&path("Job/Plan.typ")).await.unwrap(), "= Plan");
        let expected = ["Job/", "  2026/", "    a.pdf", "  Empty/", "  Plan.typ"];
        assert_eq!(outline(&vault.tree()), expected);
        assert_eq!(outline(&Vault::open(files).await.unwrap().tree()), expected);
    }

    async fn renaming_to_the_same_name_changes_nothing() {
        let mut vault = Vault::open(storage(&[("Ideas.typ", "= Ideas")])).await.unwrap();

        assert_eq!(
            vault.rename(&path("Ideas.typ"), "Ideas").await,
            Ok(path("Ideas.typ"))
        );
        assert_eq!(vault.read_note(&path("Ideas.typ")).await.unwrap(), "= Ideas");
    }

    async fn only_notes_and_folders_the_vault_shows_can_be_renamed() {
        let mut vault = Vault::open(storage(&[
            ("plan.pdf", "%PDF"),
            (".rocky/trash/Old.typ", ""),
        ]))
        .await
        .unwrap();

        assert_eq!(
            vault.rename(&path("plan.pdf"), "Plan").await,
            Err(Error::NotANote(path("plan.pdf")))
        );
        assert_eq!(
            vault.rename(&path(".rocky/trash/Old.typ"), "New").await,
            Err(Error::NotFound(path(".rocky/trash/Old.typ")))
        );
        assert_eq!(
            vault.rename(&VaultPath::ROOT, "Vault").await,
            Err(Error::NotFound(VaultPath::ROOT))
        );
    }

    async fn existing_notes_and_folders_with_forbidden_names_are_flagged() {
        let vault = Vault::open(storage(&[
            ("Plan#2.typ", ""),
            ("Q1|Q2/Notes.typ", ""),
            ("Fine.typ", ""),
            ("photo#1.png", ""),
        ]))
        .await
        .unwrap();

        fn flags(node: &TreeNode, found: &mut Vec<(String, NameProblem)>) {
            for child in &node.children {
                if let Some(problem) = child.name_problem {
                    found.push((child.path.to_string(), problem));
                }
                flags(child, found);
            }
        }
        let mut found = Vec::new();
        flags(&vault.tree(), &mut found);

        assert_eq!(
            found,
            [
                ("Q1|Q2".to_owned(), NameProblem::Forbidden('|')),
                ("Plan#2.typ".to_owned(), NameProblem::Forbidden('#')),
            ]
        );
    }
}

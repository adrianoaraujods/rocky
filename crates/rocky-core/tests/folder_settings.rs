//! A folder's own settings (issue #157, ADR-0043): `.rocky.json` in it, which
//! the tree and new notes follow. Runs natively and on wasm32.

mod support;

use rocky_core::{
    DocumentType, Error, FolderChanges, MemoryStorage, Storage as _, SweepStep, TemplateValues,
    TreeNode, Vault, VaultPath,
};
use support::async_test;

const ON: &str = r#"{ "enabledPlugins": ["markdown", "excalidraw", "templates"] }"#;

fn path(path: &str) -> VaultPath {
    VaultPath::new(path).unwrap()
}

fn storage(files: &[(&str, &str)]) -> MemoryStorage {
    let settings = [(".rocky/settings.json", ON)];
    let files = settings.iter().chain(files);
    MemoryStorage::with_files(files.map(|(path, text)| (*path, text.as_bytes())))
}

async fn vault(files: &[(&str, &str)]) -> Vault<MemoryStorage> {
    Vault::open(storage(files)).await.unwrap()
}

async fn read(vault: &Vault<MemoryStorage>, at: &str) -> Option<String> {
    let bytes = vault.storage().read(&path(at)).await.unwrap();
    bytes.map(|bytes| String::from_utf8(bytes).unwrap())
}

/// The node at `at`, by the names of what it is in.
fn node(vault: &Vault<MemoryStorage>, at: &str) -> TreeNode {
    let mut node = vault.tree();
    for name in at.split('/') {
        let mut inside = node.children.into_iter();
        node = inside.find(|child| child.name == name).unwrap();
    }
    node
}

fn names(node: &TreeNode) -> Vec<&str> {
    node.children.iter().map(|child| &*child.name).collect()
}

fn changes(json: &str) -> FolderChanges {
    serde_json::from_str(json).unwrap()
}

async fn change(vault: &mut Vault<MemoryStorage>, folder: &str, json: &str) -> Result<(), Error> {
    vault
        .change_folder_settings(&path(folder), &changes(json))
        .await
}

async_test! {
    async fn the_tree_has_what_a_folder_says_of_itself() {
        let vault = vault(&[
            (
                "Work/.rocky.json",
                r#"{"title":" My work ","icon":"briefcase","open":true,"index":"Overview.md"}"#,
            ),
            ("Work/Overview.md", "---\nicon: map\n---\n"),
            ("Work/Work.typ", ""),
            ("Plain/Plain.typ", ""),
        ])
        .await;

        let work = node(&vault, "Work");
        assert_eq!(work.title.as_deref(), Some("My work"));
        assert_eq!(work.icon.as_deref(), Some("briefcase"));
        assert!(work.open);
        assert_eq!(work.folder_note, Some(path("Work/Overview.md")));
        assert!(work.folder_note_chosen);
        assert_eq!(work.folder_note_icon.as_deref(), Some("map"));
        // The one with its name is a note as any other then.
        assert_eq!(names(&work), [".rocky.json", "Work.typ"]);

        let plain = node(&vault, "Plain");
        assert_eq!((plain.title, plain.icon, plain.open), (None, None, false));
        assert_eq!(plain.folder_note, Some(path("Plain/Plain.typ")));
        assert!(!plain.folder_note_chosen);
    }

    async fn what_cannot_be_understood_is_as_if_it_was_not_there() {
        for json in [
            "{ not JSON",
            "[]",
            "",
            r#"{"title":5,"icon":null,"open":"yes","index":["A"],"templates":3}"#,
            r#"{"title":" ","index":"Gone.typ"}"#,
            r#"{"index":"../Out.typ"}"#,
            r#"{"index":"picture.png"}"#,
        ] {
            let vault = vault(&[
                ("Work/.rocky.json", json),
                ("Work/Work.typ", ""),
                ("Work/picture.png", ""),
                ("Out.typ", ""),
            ])
            .await;
            let work = node(&vault, "Work");
            assert_eq!((work.title, work.icon, work.open), (None, None, false), "{json}");
            assert_eq!(work.folder_note, Some(path("Work/Work.typ")), "{json}");
            assert_eq!(read(&vault, "Work/.rocky.json").await.as_deref(), Some(json));
        }
    }

    async fn the_vault_itself_has_no_title_icon_or_folder_note() {
        let vault = vault(&[
            (".rocky.json", r#"{"title":"A","icon":"b","index":"Home.typ"}"#),
            ("Home.typ", ""),
        ])
        .await;
        let root = vault.tree();
        assert_eq!((root.title, root.icon, root.folder_note), (None, None, None));
    }

    async fn a_change_by_another_program_reaches_the_tree() {
        let files = storage(&[("Work/A.typ", ""), ("Work/Deep/B.typ", "")]);
        let mut vault = Vault::open(files.clone()).await.unwrap();
        let mut revision = vault.tree_revision();
        for (json, title) in [
            (Some(r#"{"title":"One"}"#), Some("One")),
            (Some(r#"{"title":"Two"}"#), Some("Two")),
            (Some("{"), None),
            (Some(r#"{"title":"Three","index":"B.typ"}"#), Some("Three")),
            (None, None),
        ] {
            let file = path("Work/Deep/.rocky.json");
            match json {
                Some(json) => files.write(&file, json.as_bytes()).await.unwrap(),
                None => files.delete(&file).await.unwrap(),
            }
            assert!(vault.rescan().await.unwrap().is_some());

            assert_eq!(node(&vault, "Work/Deep").title.as_deref(), title);
            // The folder that lists it is told of.
            let told = vault.tree_since(Some(&revision));
            if let Some(whole) = told.whole {
                assert_eq!(whole, vault.tree());
            } else {
                let work = told.folders.iter().find(|one| one.path == path("Work"));
                let deep = &work.unwrap().children[0];
                assert_eq!(deep.title.as_deref(), title);
            }
            revision = told.revision;
        }
    }

    async fn a_vault_that_was_only_listed_tells_once_it_has_read_them() {
        let files = storage(&[("Work/.rocky.json", r#"{"title":"Mine"}"#)]);
        let mut vault = Vault::open_listed(files).await.unwrap();
        assert_eq!(node(&vault, "Work").title, None);
        let delta = loop {
            if let SweepStep::Done(delta) = vault.sweep_step().await.unwrap() {
                break delta;
            }
        };
        assert!(delta.is_some());
        assert_eq!(node(&vault, "Work").title.as_deref(), Some("Mine"));
    }
}

async_test! {
    async fn only_what_was_chosen_is_written_and_nothing_left_is_no_file() {
        let mut vault = vault(&[("Work/A.typ", ""), ("Work/Work.typ", "")]).await;
        const FILE: &str = "Work/.rocky.json";

        change(&mut vault, "Work", r#"{"title":" Mine ","icon":null}"#).await.unwrap();
        assert_eq!(read(&vault, FILE).await.unwrap(), "{\n  \"title\": \"Mine\"\n}\n");

        change(
            &mut vault,
            "Work",
            r#"{"open":true,"index":"A.typ","templates":{"typst":"Templates/T.typ","markdown":false}}"#,
        )
        .await
        .unwrap();
        assert_eq!(
            read(&vault, FILE).await.unwrap(),
            "{\n  \"title\": \"Mine\",\n  \"index\": \"A.typ\",\n  \"open\": true,\n  \"templates\": {\n    \"markdown\": false,\n    \"typst\": \"/Templates/T.typ\"\n  }\n}\n"
        );
        assert_eq!(node(&vault, "Work").folder_note, Some(path("Work/A.typ")));

        // The one it is without a choice is none.
        change(&mut vault, "Work", r#"{"index":"Work.typ","title":""}"#).await.unwrap();
        change(&mut vault, "Work", r#"{"templates":{"markdown":null}}"#).await.unwrap();
        assert_eq!(
            read(&vault, FILE).await.unwrap(),
            "{\n  \"open\": true,\n  \"templates\": {\n    \"typst\": \"/Templates/T.typ\"\n  }\n}\n"
        );
        change(&mut vault, "Work", r#"{"open":null,"templates":{"typst":null}}"#).await.unwrap();
        assert_eq!(read(&vault, FILE).await, None);
        assert_eq!(names(&node(&vault, "Work")), ["A.typ"]);
        assert_eq!(vault.rescan().await.unwrap(), None);
    }

    async fn the_rest_of_the_file_stays_byte_for_byte() {
        let before = "\u{feff}{\r\n\t\"mine\" : [1.0, 1e2],\r\n\t\"title\":\"\\u0041\",\r\n\t\"items\": [ \"b\",\"a\" ],\r\n\t\"templates\": {\"typst\": 7, \"x\": \"y\"}\r\n}";
        let mut vault = vault(&[("Work/.rocky.json", before)]).await;
        let mut now = async |json: &str| {
            change(&mut vault, "Work", json).await.unwrap();
            read(&vault, "Work/.rocky.json").await.unwrap()
        };

        assert_eq!(now(r#"{"title":"A"}"#).await, before);
        assert_eq!(now(r#"{"title":"B"}"#).await, before.replace("\\u0041", "B"));
        assert_eq!(
            now(r#"{"title":null,"icon":"map"}"#).await,
            before
                .replace("\t\"title\":\"\\u0041\",\r\n", "")
                .replace("\"y\"}\r\n", "\"y\"},\r\n\t\"icon\": \"map\"\r\n")
        );
        assert_eq!(
            now(r#"{"icon":null,"templates":{"typst":false}}"#).await,
            before
                .replace("\t\"title\":\"\\u0041\",\r\n", "")
                .replace("\"typst\": 7", "\"typst\": false")
        );
    }

    async fn a_file_that_is_not_json_is_never_written_to() {
        for broken in ["{ \"title\": ", "[1]", "{\"title\":\"a\"} // mine", ""] {
            let mut vault = vault(&[("Work/.rocky.json", broken)]).await;
            let told = vault.folder_settings(&path("Work")).await.unwrap();
            assert!(told.problem.is_some(), "{broken}");
            assert!(change(&mut vault, "Work", r#"{"title":"B"}"#).await.is_err());
            assert_eq!(read(&vault, "Work/.rocky.json").await.as_deref(), Some(broken));
        }
    }

    async fn what_a_folder_cannot_have_is_refused() {
        let mut vault = vault(&[("Work/A.typ", ""), ("Work/a.png", ""), ("B.typ", "")]).await;
        for (folder, json) in [
            ("Work", r#"{"index":"Gone.typ"}"#),
            ("Work", r#"{"index":"a.png"}"#),
            ("Work", r#"{"index":"../B.typ"}"#),
            ("", r#"{"title":"Vault"}"#),
            ("", r#"{"icon":"map"}"#),
            ("", r#"{"index":"B.typ"}"#),
            ("Gone", r#"{"title":"A"}"#),
            ("B.typ", r#"{"title":"A"}"#),
        ] {
            assert!(change(&mut vault, folder, json).await.is_err(), "{folder} {json}");
        }
        assert_eq!(read(&vault, "Work/.rocky.json").await, None);
        assert_eq!(read(&vault, ".rocky.json").await, None);
    }
}

async_test! {
    async fn a_folder_keeps_its_settings_as_it_is_renamed_and_moved() {
        let json = r#"{"title":"Mine","index":"A.typ"}"#;
        let mut vault = vault(&[
            ("Work/.rocky.json", json),
            ("Work/A.typ", ""),
            ("Work/Work.typ", ""),
            ("Old/B.typ", ""),
        ])
        .await;

        vault.rename(&path("Work"), "Job").await.unwrap();
        vault.move_to(&path("Job"), &path("Old")).await.unwrap();

        let job = node(&vault, "Old/Job");
        assert_eq!(job.title.as_deref(), Some("Mine"));
        // Neither the note chosen nor the one that had the folder's name is renamed.
        assert_eq!(job.folder_note, Some(path("Old/Job/A.typ")));
        assert_eq!(names(&job), [".rocky.json", "Work.typ"]);
        assert_eq!(read(&vault, "Old/Job/.rocky.json").await.as_deref(), Some(json));
        assert_eq!(vault.rescan().await.unwrap(), None);
    }

    async fn the_choice_follows_its_note_and_goes_when_that_leaves() {
        let mut vault = vault(&[
            ("Work/.rocky.json", r#"{ "index": "A.typ", "mine": 1 }"#),
            ("Work/A.typ", ""),
            ("Work/Work.typ", ""),
            ("Old/B.typ", ""),
        ])
        .await;

        // The folder stays as it is.
        assert_eq!(vault.rename(&path("Work/A.typ"), "C").await.unwrap(), path("Work/C.typ"));
        assert_eq!(read(&vault, "Work/.rocky.json").await.unwrap(), r#"{ "index": "C.typ", "mine": 1 }"#);
        assert_eq!(node(&vault, "Work").folder_note, Some(path("Work/C.typ")));

        assert_eq!(vault.move_to(&path("Work/C.typ"), &path("Old")).await.unwrap(), path("Old/C.typ"));
        assert_eq!(read(&vault, "Work/.rocky.json").await.unwrap(), r#"{ "mine": 1 }"#);
        assert_eq!(node(&vault, "Work").folder_note, Some(path("Work/Work.typ")));
    }

    async fn a_note_that_only_has_the_folders_name_is_renamed_alone() {
        let mut vault = vault(&[
            ("Work/.rocky.json", r#"{"index":"A.typ"}"#),
            ("Work/A.typ", ""),
            ("Work/Work.typ", ""),
        ])
        .await;
        assert_eq!(vault.rename(&path("Work/Work.typ"), "B").await.unwrap(), path("Work/B.typ"));
    }

    async fn a_note_made_inside_a_chosen_folder_note_is_beside_it() {
        let mut vault = vault(&[("Work/.rocky.json", r#"{"index":"A.typ"}"#), ("Work/A.typ", "")]).await;
        let child = vault.create_child_note(&path("Work/A.typ"), "B").await.unwrap();
        assert_eq!((child.path, child.parent), (path("Work/B.typ"), path("Work/A.typ")));
    }

    async fn a_template_that_is_renamed_or_moved_is_still_the_folders() {
        let mut vault = vault(&[
            ("Templates/T.typ", ""),
            ("Work/.rocky.json", r#"{"templates":{"typst":"/Templates/T.typ","markdown":false}}"#),
            ("Work/A.typ", ""),
        ])
        .await;
        vault.rename(&path("Templates/T.typ"), "Meeting").await.unwrap();
        vault.rename(&path("Templates"), "Models").await.unwrap();
        assert_eq!(
            read(&vault, "Work/.rocky.json").await.unwrap(),
            r#"{"templates":{"typst":"/Models/Meeting.typ","markdown":false}}"#
        );
    }

    async fn a_folder_back_from_the_trash_has_its_settings() {
        let mut vault = vault(&[("Work/.rocky.json", r#"{"title":"Mine"}"#), ("Work/A.typ", "")]).await;
        vault.trash(&path("Work")).await.unwrap();
        let entry = vault.trashed().await.unwrap().remove(0);
        vault.restore(&entry.path).await.unwrap();
        assert_eq!(node(&vault, "Work").title.as_deref(), Some("Mine"));
    }
}

async_test! {
    async fn a_new_note_starts_from_the_template_of_the_closest_folder() {
        let mut vault = vault(&[
            (".rocky.json", r#"{"templates":{"typst":"/Templates/Top.typ","markdown":"/Templates/M.md"}}"#),
            ("Work/.rocky.json", r#"{"templates":{"typst":"/Templates/Work.typ"}}"#),
            ("Work/Deep/A.typ", ""),
            ("Work/None/.rocky.json", r#"{"templates":{"typst":false}}"#),
            ("Work/Gone/.rocky.json", r#"{"templates":{"typst":"/Templates/Gone.typ"}}"#),
            ("Work/Other/.rocky.json", r#"{"templates":{"typst":"/Templates/M.md"}}"#),
            ("Templates/Top.typ", ""),
            ("Templates/Work.typ", "= {{ title }}"),
            ("Templates/M.md", ""),
        ])
        .await;
        let typst = DocumentType::typst();
        for (at, document_type, expected) in [
            ("", None, Some("Templates/Top.typ")),
            ("Work", Some(&typst), Some("Templates/Work.typ")),
            ("Work/Deep", None, Some("Templates/Work.typ")),
            // A note made inside this one is in its folder, or in one made there.
            ("Work/Deep/A.typ", None, Some("Templates/Work.typ")),
            ("Work/Deep", Some(&DocumentType::markdown()), Some("Templates/M.md")),
            ("Work/Deep", Some(&DocumentType::drawing()), None),
            ("Work/None", None, None),
            ("Work/Gone", None, None),
            ("Work/Other", None, None),
        ] {
            let found = vault.new_note_template(&path(at), document_type).await.unwrap();
            assert_eq!(found, expected.map(path), "{at}");
        }

        let deep = vault.folder_settings(&path("Work/Deep")).await.unwrap();
        let from: Vec<_> = deep.inherited.iter().map(|(of, one)| (&**of, one.folder.as_str())).collect();
        assert_eq!(from, [("markdown", ""), ("typst", "Work")]);
        assert!(deep.settings.templates.is_empty());

        let values = TemplateValues::at("2026-03-07T14:05:09").unwrap();
        let template = path("Templates/Work.typ");
        let child = vault
            .create_child_note_from(&path("Work/Deep/A.typ"), "B", Some((&template, &values)))
            .await
            .unwrap();
        assert_eq!(child.path, path("Work/Deep/A/B.typ"));
        assert_eq!(read(&vault, "Work/Deep/A/B.typ").await.unwrap(), "= B");
    }

    async fn nothing_is_left_of_a_child_whose_template_cannot_be_filled_in() {
        let mut vault = vault(&[("T.typ", "{{ nothing }}"), ("A.typ", "")]).await;
        let values = TemplateValues::at("2026-03-07T14:05:09").unwrap();
        let made = vault
            .create_child_note_from(&path("A.typ"), "B", Some((&path("T.typ"), &values)))
            .await;
        assert!(matches!(made, Err(Error::InvalidTemplate { .. })));
        assert_eq!(names(&vault.tree()), ["A.typ", "T.typ"]);
        assert_eq!(vault.rescan().await.unwrap(), None);
    }

    async fn no_template_is_used_while_templates_are_off() {
        let vault = Vault::open(MemoryStorage::with_files([
            (".rocky/settings.json", &br#"{"enabledPlugins":[]}"#[..]),
            (".rocky.json", br#"{"templates":{"typst":"/T.typ"}}"#),
            ("T.typ", b""),
        ]))
        .await
        .unwrap();
        assert_eq!(vault.new_note_template(&VaultPath::ROOT, None).await.unwrap(), None);
    }
}

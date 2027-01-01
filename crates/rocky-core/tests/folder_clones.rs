//! Files and folders shown in other folders too (issue #159, ADR-0043): paths
//! from the vault's folder in the `items` of a `.rocky.json`. Runs natively and
//! on wasm32.

mod support;

use rocky_core::{
    Error, FolderChanges, MemoryStorage, NodeKind, Storage as _, TreeNode, Vault, VaultPath,
};
use support::async_test;

fn path(path: &str) -> VaultPath {
    VaultPath::new(path).unwrap()
}

async fn vault(files: &[(&str, &str)]) -> Vault<MemoryStorage> {
    let settings = [(".rocky/settings.json", r#"{"enabledPlugins":["markdown"]}"#)];
    let files = settings.iter().chain(files);
    let files = files.map(|(path, text)| (*path, text.as_bytes()));
    Vault::open(MemoryStorage::with_files(files)).await.unwrap()
}

async fn read(vault: &Vault<MemoryStorage>, at: &str) -> Option<String> {
    let bytes = vault.storage().read(&path(at)).await.unwrap();
    bytes.map(|bytes| String::from_utf8(bytes).unwrap())
}

fn folder(vault: &Vault<MemoryStorage>, at: &str) -> TreeNode {
    let mut node = vault.tree();
    for name in at.split('/').filter(|name| !name.is_empty()) {
        let mut inside = node.children.into_iter();
        node = inside
            .find(|child| child.name == name && !child.clone)
            .unwrap();
    }
    node
}

/// What `node` lists, as one line: a clone by its path from the vault's folder.
fn line(node: &TreeNode) -> String {
    let shown = node
        .children
        .iter()
        .filter(|child| child.name != ".rocky.json");
    let shown = shown.map(|child| match child.clone {
        true => format!("/{}", child.path),
        false => child.name.clone(),
    });
    shown.collect::<Vec<_>>().join(" ")
}

async fn edit(
    vault: &mut Vault<MemoryStorage>,
    at: &str,
    from: &str,
    to: &str,
) -> rocky_core::Result<()> {
    let changes: FolderChanges =
        serde_json::from_str(&format!("{{\"items\":{{\"from\":{from},\"to\":{to}}}}}")).unwrap();
    vault.change_folder_settings(&path(at), &changes).await
}

async_test! {
    async fn files_folders_and_notes_of_every_type_show_where_the_folder_says() {
        let vault = vault(&[
            ("P/.rocky.json", r#"{"items":["/A/n.typ","b.typ","/A/m.md",{"path":"/A/Deep","inline":true},"/A/pic.png","/A/d.excalidraw","/Gone.typ","/P/a.typ","/P"]}"#),
            ("P/a.typ", ""), ("P/b.typ", ""),
            ("A/n.typ", ""), ("A/m.md", ""), ("A/pic.png", ""), ("A/d.excalidraw", "{}"),
            ("A/Deep/.rocky.json", r#"{"title":"Depths"}"#), ("A/Deep/x.typ", ""),
        ])
        .await;
        let shown = folder(&vault, "P");
        assert_eq!(line(&shown), "/A/n.typ b.typ /A/m.md /A/Deep /A/pic.png /A/d.excalidraw a.typ");
        assert!(shown.children[0].clone);
        assert_eq!(shown.children[0].clone_parent, Some(path("P")));
        // What is in a folder is told of once, at its home.
        let deep = &shown.children[3];
        assert_eq!((deep.kind, deep.inline, deep.title.as_deref()), (NodeKind::Folder, true, Some("Depths")));
        assert_eq!(deep.children, []);
        assert_eq!(line(&folder(&vault, "A/Deep")), "x.typ");
    }

    async fn a_note_in_several_folders_leaves_one_and_its_text_and_the_others_stay() {
        let text = "/*---\ntitle: Shared\ntags: [keep]\n---*/\nBody stays.";
        let mut vault = vault(&[
            ("Home/n.typ", text), ("Home/Home.typ", ""),
            ("P/.rocky.json", r#"{"items":["/Home/n.typ"]}"#), ("P/P.typ", ""),
            ("Q/.rocky.json", r#"{"items":["/Home/n.typ","/Home/n.typ"]}"#),
        ])
        .await;
        assert_eq!(line(&folder(&vault, "Home")), "n.typ");
        assert_eq!(line(&folder(&vault, "P")), "/Home/n.typ");
        assert_eq!(line(&folder(&vault, "Q")), "/Home/n.typ");

        vault.remove_clone(&path("Home/n.typ"), &path("P")).await.unwrap();
        assert_eq!(line(&folder(&vault, "P")), "");
        assert_eq!(read(&vault, "P/.rocky.json").await, None);
        assert_eq!(line(&folder(&vault, "Home")), "n.typ");
        assert_eq!(line(&folder(&vault, "Q")), "/Home/n.typ");
        assert_eq!(read(&vault, "Home/n.typ").await.unwrap(), text);
        assert!(vault.trashed().await.unwrap().is_empty());
        for not_there in ["P", "Home", "Home/Home.typ", "Gone"] {
            let removed = vault.remove_clone(&path("Home/n.typ"), &path(not_there)).await;
            assert_eq!(removed, Err(Error::NotFound(path(not_there))));
        }
    }

    // A note that names others in `parents`, as Rocky once read it, is where it
    // is and nowhere else, and opening its vault writes nothing.
    async fn parents_place_no_note() {
        let files = [
            ("n.typ", "/*---\nparents:\n  - /P   # there\n  - Plain\n---*/\n"),
            ("m.md", "---\r\nparents: \"[[Plain]]\"\r\n---\r\n"),
            ("P/P.typ", "/*---\nparents: [Gone, /]\n---*/\n"),
            ("Plain.typ", ""),
        ];
        let mut vault = vault(&files).await;
        assert_eq!(vault.rescan().await.unwrap(), None);
        assert_eq!(line(&vault.tree()), "P m.md n.typ Plain.typ");
        assert_eq!(line(&folder(&vault, "P")), "");
        assert!(folder(&vault, "Plain.typ").children.is_empty());
        for (at, text) in files {
            assert_eq!(read(&vault, at).await.unwrap(), text);
        }
        assert_eq!(read(&vault, ".rocky.json").await, None);
        assert_eq!(read(&vault, "P/.rocky.json").await, None);
    }

    // Written by hand: Rocky makes none of these.
    async fn folders_that_show_each_other_or_what_is_not_there_make_a_finite_tree() {
        let vault = vault(&[
            ("A/.rocky.json", r#"{"items":["/B","/Gone.typ"]}"#), ("A/a.typ", ""),
            ("B/.rocky.json", r#"{"items":["/A","/B","/B/b.typ"]}"#), ("B/b.typ", ""),
        ])
        .await;
        assert_eq!(line(&folder(&vault, "A")), "/B a.typ");
        assert_eq!(line(&folder(&vault, "B")), "/A b.typ");
        assert_eq!(folder(&vault, "A").children[0].children, []);
    }

    async fn clones_follow_renames_and_moves_and_nothing_else_changes() {
        let json = r#"{ "items": [ "/A/n.typ",  {"path": "/A/Deep", "mine": 1}, "/A/Deep/x.typ", "/Az.typ"], "x": 1.0 }"#;
        let mut vault = vault(&[
            ("P/.rocky.json", json), (".rocky.json", r#"{"items":["/A/Deep/x.typ"]}"#),
            ("A/n.typ", ""), ("A/Deep/x.typ", ""), ("Az.typ", ""), ("B/y.typ", ""),
        ])
        .await;
        vault.rename(&path("A/n.typ"), "z").await.unwrap();
        vault.move_to(&path("A/Deep"), &path("B")).await.unwrap();
        vault.rename(&path("B"), "C").await.unwrap();
        let now = json.replace("/A/n.typ", "/A/z.typ").replace("/A/Deep", "/C/Deep");
        assert_eq!(read(&vault, "P/.rocky.json").await.unwrap(), now);
        assert_eq!(read(&vault, ".rocky.json").await.unwrap(), r#"{"items":["/C/Deep/x.typ"]}"#);
        // The folder that shows them can move too.
        vault.move_to(&path("P"), &path("A")).await.unwrap();
        assert_eq!(line(&folder(&vault, "A/P")), "/A/z.typ /C/Deep /C/Deep/x.typ /Az.typ");
        // One that comes to live there keeps its place.
        vault.move_to(&path("C/Deep/x.typ"), &path("A/P")).await.unwrap();
        assert_eq!(line(&folder(&vault, "A/P")), "/A/z.typ /C/Deep x.typ /Az.typ");
        assert_eq!(vault.rescan().await.unwrap(), None);
    }

    async fn a_folder_and_its_note_are_followed_as_they_are_renamed_together() {
        let mut vault = vault(&[
            ("P/.rocky.json", r#"{"items":["/X","/X/X.typ"]}"#), ("X/X.typ", ""),
        ])
        .await;
        vault.rename(&path("X/X.typ"), "Y").await.unwrap();
        assert_eq!(line(&folder(&vault, "P")), "/Y /Y/Y.typ");
    }

    async fn a_note_that_gets_a_child_is_the_folder_where_it_is_cloned() {
        let mut vault = vault(&[
            ("P/.rocky.json", r#"{"items":["/A/X.typ"]}"#), ("A/X.typ", ""), ("A/Pic.png", ""), ("A/Pic/p.typ", ""),
            ("Q/.rocky.json", r#"{"items":["/A/X.typ"]}"#),
        ])
        .await;
        vault.create_child_note(&path("A/X.typ"), "child").await.unwrap();
        assert_eq!(line(&folder(&vault, "P")), "/A/X");
        assert_eq!(line(&folder(&vault, "Q")), "/A/X");
        assert_eq!(line(&folder(&vault, "A/X")), "child.typ");
        // A picture is no folder note.
        vault.add_clone(&path("A/Pic.png"), &path("P")).await.unwrap();
        vault.move_to(&path("A/Pic.png"), &path("A/Pic")).await.unwrap();
        assert_eq!(line(&folder(&vault, "P")), "/A/X /A/Pic/Pic.png");
    }

    async fn deleting_the_file_takes_its_clones_and_restoring_does_not_bring_them() {
        let mut vault = vault(&[
            ("P/.rocky.json", r#"{"items":["b.typ","/A/n.typ","/A"]}"#), ("P/b.typ", ""),
            ("A/n.typ", ""), ("A/In/.rocky.json", r#"{"items":["/A/m.typ"]}"#), ("A/m.typ", ""),
        ])
        .await;
        vault.trash(&path("A")).await.unwrap();
        assert_eq!(read(&vault, "P/.rocky.json").await.unwrap(), r#"{"items":["b.typ"]}"#);
        let trashed = vault.trashed().await.unwrap();
        vault.restore(&trashed[0].path).await.unwrap();
        assert_eq!(line(&folder(&vault, "P")), "b.typ");
        // What went along is as it was.
        assert_eq!(line(&folder(&vault, "A/In")), "/A/m.typ");
    }

    async fn an_entry_whose_file_went_outside_rocky_stays_and_shows_again() {
        let json = r#"{"items":["/A/n.typ"]}"#;
        let mut vault = vault(&[("P/.rocky.json", json), ("A/n.typ", ""), ("A/o.typ", "")]).await;
        vault.storage().delete(&path("A/n.typ")).await.unwrap();
        vault.rescan().await.unwrap();
        assert_eq!(line(&folder(&vault, "P")), "");
        assert_eq!(read(&vault, "P/.rocky.json").await.unwrap(), json);
        let details = vault.folder_settings(&path("P")).await.unwrap();
        assert_eq!(serde_json::to_value(details.items).unwrap(), serde_json::json!([{"path":"/A/n.typ"}]));
        // It is only left out when asked for.
        edit(&mut vault, "P", r#"[{"path":"/A/n.typ"}]"#, r#"[{"path":"/A/n.typ"},{"separator":"S"}]"#).await.unwrap();
        let revision = vault.tree_revision();
        vault.write_note(&path("A/n.typ"), "").await.unwrap();
        let told = vault.tree_since(Some(&revision));
        assert!(told.whole.is_some() || told.folders.iter().any(|one| one.path == path("P") && line(one) == "/A/n.typ"));
        edit(&mut vault, "P", r#"[{"path":"/A/n.typ"},{"separator":"S"}]"#, r#"[{"separator":"S"}]"#).await.unwrap();
        assert_eq!(line(&folder(&vault, "P")), "");
    }
}

async_test! {
    async fn a_clone_is_added_at_a_place_and_keeps_it_as_the_folder_is_ordered() {
        let mut vault = vault(&[("P/a.typ", ""), ("P/b.typ", ""), ("A/n.typ", ""), ("A/m.typ", "")]).await;
        let both = r#"[{"path":"a.typ"},{"path":"b.typ"}]"#;
        edit(&mut vault, "P", both, r#"[{"path":"a.typ"},{"path":"/A/n.typ"},{"path":"b.typ"}]"#).await.unwrap();
        assert_eq!(line(&folder(&vault, "P")), "a.typ /A/n.typ b.typ");
        // Someone orders what was there before it.
        edit(&mut vault, "P", both, r#"[{"path":"b.typ"},{"path":"a.typ"}]"#).await.unwrap();
        assert_eq!(line(&folder(&vault, "P")), "b.typ a.typ /A/n.typ");
        // Sorting takes no clone that was not seen.
        assert!(edit(&mut vault, "P", both, "null").await.is_err());
        assert_eq!(line(&folder(&vault, "P")), "b.typ a.typ /A/n.typ");
    }

    async fn show_also_in_writes_only_its_entry() {
        let json = "{\r\n\t\"items\" : [ \"b.typ\",\r\n\t\t\"b.typ\" , {\"x\":1.0} ],\r\n\t\"y\": 1e2 }";
        let mut vault = vault(&[("P/.rocky.json", json), ("P/b.typ", ""), ("A/n.typ", ""), ("Q/q.typ", "")]).await;
        let added = vault.add_clone(&path("A/n.typ"), &path("P")).await.unwrap();
        assert_eq!((added.parent, added.rewrites.len()), (path("P"), 0));
        let now = json.replace("{\"x\":1.0} ]", "{\"x\":1.0}, \"/A/n.typ\" ]");
        assert_eq!(read(&vault, "P/.rocky.json").await.unwrap(), now);
        assert!(vault.add_clone(&path("A/n.typ"), &path("P")).await.is_err());
        assert_eq!(read(&vault, "P/.rocky.json").await.unwrap(), now);
        vault.remove_clone(&path("A/n.typ"), &path("P")).await.unwrap();
        assert_eq!(read(&vault, "P/.rocky.json").await.unwrap(), json);
        assert!(vault.remove_clone(&path("A/n.typ"), &path("P")).await.is_err());

        // A folder without settings, and the vault itself.
        vault.add_clone(&path("A"), &path("Q")).await.unwrap();
        assert_eq!(read(&vault, "Q/.rocky.json").await.unwrap(), "{\n  \"items\": [\n    \"/A\"\n  ]\n}\n");
        vault.add_clone(&path("A/n.typ"), &VaultPath::ROOT).await.unwrap();
        assert_eq!(line(&vault.tree()).split(' ').next(), Some("/A/n.typ"));
        for (what, place) in [("Q/q.typ", "Q"), ("Gone.typ", "P"), ("A/n.typ", "Gone")] {
            assert!(vault.add_clone(&path(what), &path(place)).await.is_err(), "{what} {place}");
        }
    }

    async fn a_plain_note_becomes_a_folder_note_to_show_something() {
        let mut vault = vault(&[
            ("P/.rocky.json", r#"{"items":["X.typ","/A/n.typ"]}"#),
            ("P/X.typ", "[[../A/n]]"), ("A/n.typ", "= N\n[[/P/X.typ]]"),
            ("Q/.rocky.json", r#"{"items":["/P/X.typ"]}"#),
        ])
        .await;
        let added = vault.add_clone(&path("A"), &path("P/X.typ")).await.unwrap();
        assert_eq!(added.parent, path("P/X/X.typ"));
        vault.apply_link_rewrites(&added.rewrites).await.unwrap();
        assert_eq!(line(&folder(&vault, "P")), "X /A/n.typ");
        assert_eq!(line(&folder(&vault, "P/X")), "/A");
        assert_eq!(line(&folder(&vault, "Q")), "/P/X");
        assert!(vault.kind(&path("P/X.typ")).is_none());
        // Once it is one, nothing moves.
        let added = vault.add_clone(&path("A/n.typ"), &path("P/X/X.typ")).await.unwrap();
        assert_eq!(added.parent, path("P/X/X.typ"));
        assert_eq!(line(&folder(&vault, "P/X")), "/A /A/n.typ");
    }

    async fn a_folder_is_never_shown_inside_itself() {
        let mut vault = vault(&[
            ("A/Deep/x.typ", ""), ("A/n.typ", ""), ("B/y.typ", ""), ("C/.rocky.json", r#"{"items":["/A/n.typ"]}"#), ("C/z.typ", ""),
        ])
        .await;
        for place in ["A", "A/Deep", "A/n.typ"] {
            assert!(vault.add_clone(&path("A"), &path(place)).await.is_err(), "{place}");
        }
        assert!(vault.add_clone(&path("A/n.typ"), &path("A/n.typ")).await.is_err());
        // C shows a note that would be the folder that shows it.
        assert!(vault.add_clone(&path("C"), &path("A/n.typ")).await.is_err());
        assert!(vault.kind(&path("A/n.typ")).is_some());

        // Through another clone.
        vault.add_clone(&path("B"), &path("A/Deep")).await.unwrap();
        assert!(vault.add_clone(&path("A"), &path("B")).await.is_err());
        assert!(edit(&mut vault, "B", r#"[{"path":"y.typ"}]"#, r#"[{"path":"y.typ"},{"path":"/A"}]"#).await.is_err());
        assert_eq!(read(&vault, "B/.rocky.json").await, None);
        // And by moving what shows the folder into it.
        assert!(vault.move_to(&path("A"), &path("B")).await.is_err());
        assert!(vault.kind(&path("A/n.typ")).is_some());
        vault.move_to(&path("A"), &path("C")).await.unwrap();
    }

    async fn whoever_shows_the_tree_is_told_of_what_a_clone_shows() {
        let many: Vec<String> = (0..40).map(|at| format!("Z/{at}.typ")).collect();
        let mut files = vec![
            ("P/.rocky.json", r#"{"items":[{"path":"/A/n.typ","showAs":"Mine"},"/A/Deep"]}"#),
            ("A/n.typ", "/*---\ntitle: Mine\n---*/\n"), ("A/Deep/x.typ", ""),
        ];
        files.extend(many.iter().map(|path| (&**path, "")));
        let mut vault = vault(&files).await;
        let told = |vault: &mut Vault<MemoryStorage>, revision: &str| {
            let changes = vault.tree_since(Some(revision));
            assert!(changes.whole.is_none());
            changes.folders.into_iter().find(|one| one.path == path("P")).unwrap()
        };
        assert_eq!(folder(&vault, "P").children[0].show_as.as_deref(), Some("Mine"));
        let revision = vault.tree_revision();
        vault.write_note(&path("A/n.typ"), "").await.unwrap();
        assert_eq!(told(&mut vault, &revision).children[0].show_as, None);
        let revision = vault.tree_revision();
        let title: FolderChanges = serde_json::from_str(r#"{"title":"Depths"}"#).unwrap();
        vault.change_folder_settings(&path("A/Deep"), &title).await.unwrap();
        assert_eq!(told(&mut vault, &revision).children[1].title.as_deref(), Some("Depths"));
    }
}

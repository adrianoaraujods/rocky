//! The order of what is in a folder, with separators and links (issue #158,
//! ADR-0043): the `items` of its `.rocky.json`. Runs natively and on wasm32.

mod support;

use rocky_core::{
    FolderChanges, FolderItem, MemoryStorage, Storage as _, TreeNode, Vault, VaultPath,
};
use support::async_test;

const FILE: &str = "Work/.rocky.json";

fn path(path: &str) -> VaultPath {
    VaultPath::new(path).unwrap()
}

async fn vault(files: &[(&str, &str)]) -> Vault<MemoryStorage> {
    let settings = [(".rocky/settings.json", r#"{"enabledPlugins":["markdown"]}"#)];
    let files = settings.iter().chain(files);
    let files = files.map(|(path, text)| (*path, text.as_bytes()));
    Vault::open(MemoryStorage::with_files(files)).await.unwrap()
}

/// A vault with `items` for the folder `Work`, which has `files`.
async fn work(items: &str, files: &[&str]) -> Vault<MemoryStorage> {
    let settings = format!("{{\"items\":{items}}}");
    let paths: Vec<String> = files.iter().map(|name| format!("Work/{name}")).collect();
    let mut all = vec![(FILE, &*settings)];
    all.extend(paths.iter().map(|path| (&**path, "")));
    vault(&all).await
}

async fn read(vault: &Vault<MemoryStorage>, at: &str) -> Option<String> {
    let bytes = vault.storage().read(&path(at)).await.unwrap();
    bytes.map(|bytes| String::from_utf8(bytes).unwrap())
}

fn folder(vault: &Vault<MemoryStorage>, name: &str) -> TreeNode {
    let mut inside = vault.tree().children.into_iter();
    inside.find(|child| child.name == name).unwrap()
}

/// What `node` lists, as one line: a separator as `-label`, a link by its
/// address, what has another name as `name=other`.
fn line(node: &TreeNode) -> String {
    let mut extras = node.extras.iter().peekable();
    let mut line = Vec::new();
    for at in 0..=node.children.len() {
        while let Some(extra) = extras.next_if(|extra| extra.at == at) {
            line.push(match &extra.item {
                FolderItem::Separator { label } => format!("-{label}"),
                FolderItem::Link { url, .. } => url.clone(),
                other => panic!("{other:?} in the tree"),
            });
        }
        let Some(child) = node.children.get(at) else {
            continue;
        };
        if child.name == ".rocky.json" {
            continue;
        }
        let shown = child.show_as.iter().map(|name| format!("={name}"));
        line.push(format!("{}{}", child.name, shown.collect::<String>()));
    }
    line.join(" ")
}

async fn items(vault: &Vault<MemoryStorage>, folder: &str) -> serde_json::Value {
    let details = vault.folder_settings(&path(folder)).await.unwrap();
    serde_json::to_value(details.items).unwrap()
}

/// Has the user make `to` of `from`.
async fn edit(
    vault: &mut Vault<MemoryStorage>,
    from: &serde_json::Value,
    to: &str,
) -> rocky_core::Result<()> {
    let changes: FolderChanges =
        serde_json::from_str(&format!("{{\"items\":{{\"from\":{from},\"to\":{to}}}}}")).unwrap();
    vault.change_folder_settings(&path("Work"), &changes).await
}

async_test! {
    async fn the_tree_has_the_order_of_the_folder_and_then_what_it_does_not_name() {
        let vault = work(
            r#"["b.typ", {"separator":"Later"}, "Gone.typ", {"link":"https://example.com","title":"Site"}, {"path":"Old"}, {"separator":""}]"#,
            &["a.typ", "b.typ", "New/x.typ", "Old/x.typ", "c.png"],
        )
        .await;
        assert_eq!(
            line(&folder(&vault, "Work")),
            "b.typ -Later https://example.com Old - New a.typ c.png"
        );
    }

    async fn the_vault_itself_has_an_order() {
        let vault = vault(&[(".rocky.json", r#"{"items":["b.typ"]}"#), ("a.typ", ""), ("b.typ", ""), ("C/x.typ", "")]).await;
        assert_eq!(line(&vault.tree()), "b.typ C a.typ");
    }

    async fn what_cannot_be_understood_is_not_shown_and_loses_nothing() {
        let vault = work(
            r#"["b.typ", 5, null, "../a.typ", {"link":"javascript:alert(1)"}, {"path":7}, {"separator":3}, ["a"], "b.typ", {"path":"a.typ","inline":true}]"#,
            &["a.typ", "b.typ", "c.typ"],
        )
        .await;
        let work = folder(&vault, "Work");
        assert_eq!(line(&work), "b.typ a.typ c.typ");
        // Only a folder has contents to show.
        assert!(work.children.iter().all(|child| !child.inline));

        for items in ["{}", "3", "\"a.typ\"", "[]"] {
            let vault = self::work(items, &["b.typ", "a.typ"]).await;
            assert_eq!(line(&folder(&vault, "Work")), "a.typ b.typ", "{items}");
        }
    }

    async fn a_note_is_shown_as_a_name_that_it_has() {
        let mut vault = vault(&[
            (FILE, r#"{"items":[{"path":"b.typ","showAs":"Second"},{"path":"a.typ","showAs":"Alias"},{"path":"c.typ","showAs":"Not mine"}]}"#),
            ("Work/a.typ", "/*---\naliases: [Other, Alias]\n---*/\n"),
            ("Work/b.typ", "/*---\ntitle: Second\n---*/\n"),
            ("Work/c.typ", "/*---\ntitle: Third\n---*/\n"),
            ("X/1.typ", ""), ("X/2.typ", ""), ("X/3.typ", ""), ("X/4.typ", ""), ("X/5.typ", ""),
        ])
        .await;
        assert_eq!(line(&folder(&vault, "Work")), "b.typ=Second a.typ=Alias c.typ");

        // Without that title its name shows, and whoever shows the tree is told.
        let revision = vault.tree_revision();
        vault.write_note(&path("Work/b.typ"), "").await.unwrap();
        let told = vault.tree_since(Some(&revision));
        assert_eq!(line(&told.folders[0]), "b.typ a.typ=Alias c.typ");
    }

    async fn a_folder_can_show_its_contents_in_its_place() {
        let vault = work(r#"[{"path":"In","inline":true}]"#, &["In/x.typ", "a.typ"]).await;
        let work = folder(&vault, "Work");
        assert!(work.children[0].inline);
        assert_eq!(line(&work), "In a.typ");
    }

    async fn a_change_of_the_order_is_told_of() {
        let mut vault = work(r#"["a.typ"]"#, &["a.typ", "b.typ"]).await;
        let revision = vault.tree_revision();
        let settings = path(FILE);
        vault.write_text(&settings, r#"{"items":["b.typ",{"separator":"S"}]}"#).await.unwrap();
        let told = vault.tree_since(Some(&revision));
        let node = match told.whole {
            Some(whole) => whole.children.into_iter().next().unwrap(),
            None => told.folders.into_iter().find(|one| one.path == path("Work")).unwrap(),
        };
        assert_eq!(line(&node), "b.typ -S a.typ");
    }
}

async_test! {
    async fn a_first_order_is_written_whole_without_the_hidden_files() {
        let mut vault = vault(&[
            ("Work/b.typ", ""), ("Work/a.typ", ""), ("Work/Deep/x.typ", ""),
            ("Work/.hidden", ""), ("Work/Work.typ", ""),
        ])
        .await;
        let from = items(&vault, "Work").await;
        assert_eq!(
            from,
            serde_json::json!([{"path":"Deep"},{"path":".hidden"},{"path":"a.typ"},{"path":"b.typ"}])
        );
        // As a page that does not show the hidden one sends it.
        let from = serde_json::json!([{"path":"Deep"},{"path":"a.typ"},{"path":"b.typ"}]);
        edit(
            &mut vault,
            &from,
            r#"[{"path":"b.typ","showAs":"B"},{"separator":"Rest"},{"link":"https://example.com","icon":"globe"},{"path":"Deep","inline":true},{"path":"a.typ"}]"#,
        )
        .await
        .unwrap();
        assert_eq!(
            read(&vault, FILE).await.unwrap(),
            r#"{
  "items": [
    { "path": "b.typ", "showAs": "B" },
    { "separator": "Rest" },
    { "link": "https://example.com", "icon": "globe" },
    { "path": "Deep", "inline": true },
    "a.typ"
  ]
}
"#
        );
        // Sorting by name leaves no order, and here no file.
        let from = items(&vault, "Work").await;
        edit(&mut vault, &from, "null").await.unwrap();
        assert_eq!(read(&vault, FILE).await, None);
    }

    async fn the_rest_of_the_file_stays_byte_for_byte() {
        let before = "\u{feff}{\r\n\t\"mine\" : [1.0],\r\n\t\"items\": [\r\n\t\t{\"path\":\"a.typ\", \"mine\" : 1e2},\r\n\t\t\"\\u0062.typ\",\r\n\t\t{\"clone\":\"/X\"},\r\n\t\t\"Gone.typ\"\r\n\t],\r\n\t\"title\":\"\\u0041\"\r\n}";
        let mut vault = vault(&[(FILE, before), ("Work/a.typ", ""), ("Work/b.typ", "")]).await;
        let from = items(&vault, "Work").await;
        assert_eq!(from[2], serde_json::json!({"other":"{\"clone\":\"/X\"}"}));
        edit(
            &mut vault,
            &from,
            r#"[{"other":"{\"clone\":\"/X\"}"},{"path":"b.typ"},{"path":"a.typ","showAs":"A"}]"#,
        )
        .await
        .unwrap();
        assert_eq!(
            read(&vault, FILE).await.unwrap(),
            before.replace(
                "{\"path\":\"a.typ\", \"mine\" : 1e2},\r\n\t\t\"\\u0062.typ\",\r\n\t\t{\"clone\":\"/X\"},\r\n\t\t\"Gone.typ\"",
                "{\"clone\":\"/X\"},\r\n\t\t\"\\u0062.typ\",\r\n\t\t{\"path\":\"a.typ\", \"mine\" : 1e2, \"showAs\": \"A\"}",
            )
        );
    }

    async fn what_changed_in_the_folder_meanwhile_stays() {
        let start = r#"["a.typ",{"separator":"S"},"b.typ","c.typ"]"#;
        let files = ["a.typ", "b.typ", "c.typ"];
        let from = items(&work(start, &files).await, "Work").await;
        // Each: what the file has by then, what the user made, and what comes of it.
        for (now, to, expected) in [
            // Moved here, a separator and a name there.
            (
                r#"["a.typ",{"separator":"S"},{"separator":"T"},{"path":"b.typ","showAs":"B"},"c.typ"]"#,
                r#"[{"path":"c.typ"},{"path":"a.typ"},{"separator":"S"},{"path":"b.typ"}]"#,
                r#"["c.typ","a.typ",{"separator":"S"},{"separator":"T"},{"path":"b.typ","showAs":"B"}]"#,
            ),
            // Moved there, a separator here.
            (
                r#"["c.typ","b.typ","a.typ",{"separator":"S"}]"#,
                r#"[{"path":"a.typ"},{"separator":"S"},{"path":"b.typ"},{"separator":"T"},{"path":"c.typ"}]"#,
                r#"["c.typ","b.typ",{"separator":"T"},"a.typ",{"separator":"S"}]"#,
            ),
            // Taken out there, renamed here.
            (
                r#"["a.typ","b.typ","c.typ"]"#,
                r#"[{"path":"a.typ"},{"separator":"New"},{"path":"b.typ"},{"path":"c.typ"}]"#,
                r#"["a.typ",{"separator":"New"},"b.typ","c.typ"]"#,
            ),
            // All of the order went.
            (
                "[]",
                r#"[{"path":"b.typ"},{"path":"a.typ"},{"separator":"S"},{"path":"c.typ"}]"#,
                r#"["b.typ","a.typ","c.typ"]"#,
            ),
        ] {
            let mut vault = work(now, &files).await;
            edit(&mut vault, &from, to).await.unwrap();
            let written = read(&vault, FILE).await.unwrap();
            let written: serde_json::Value = serde_json::from_str(&written).unwrap();
            let expected: serde_json::Value = serde_json::from_str(expected).unwrap();
            assert_eq!(written["items"], expected, "{now} {to}");
        }

        // A file that came is after the one before it, and one that went is not back.
        let mut vault = work(start, &["a.typ", "aa.typ", "c.typ"]).await;
        edit(&mut vault, &from, r#"[{"path":"c.typ"},{"path":"b.typ"},{"path":"a.typ"},{"separator":"S"}]"#).await.unwrap();
        assert_eq!(line(&folder(&vault, "Work")), "c.typ aa.typ a.typ -S");
    }

    async fn sorting_by_name_takes_nothing_that_was_not_seen() {
        let from = items(&work(r#"["b.typ"]"#, &["a.typ", "b.typ"]).await, "Work").await;
        let now = r#"["b.typ",{"separator":"S"}]"#;
        let mut vault = work(now, &["a.typ", "b.typ"]).await;
        assert!(edit(&mut vault, &from, "null").await.is_err());
        assert_eq!(read(&vault, FILE).await.unwrap(), format!("{{\"items\":{now}}}"));
    }

    async fn only_links_to_the_web_are_taken() {
        for item in [r#"{"link":"javascript:alert(1)"}"#, r#"{"link":"file:///etc"}"#, r#"{"path":"../a"}"#, r#"{"nothing":1}"#] {
            let json = format!("{{\"items\":{{\"from\":[],\"to\":[{item}]}}}}");
            assert!(serde_json::from_str::<FolderChanges>(&json).is_err(), "{item}");
        }
        // Nor does what is not in the folder, or not in the file.
        let mut vault = work(r#"["b.typ"]"#, &["a.typ", "b.typ"]).await;
        let from = items(&vault, "Work").await;
        edit(&mut vault, &from, r#"[{"path":"x.typ"},{"path":"a.typ"},{"other":"broken"},{"path":"b.typ"}]"#).await.unwrap();
        assert_eq!(read(&vault, FILE).await.unwrap(), r#"{"items":["a.typ","b.typ"]}"#);
    }
}

async_test! {
    async fn an_entry_follows_its_file() {
        let json = r#"{ "items": ["c.typ",  {"path": "a.typ", "mine": 1}, "Deep", "b.typ"], "x": 1.0 }"#;
        let mut vault = vault(&[
            (FILE, json), ("Work/a.typ", ""), ("Work/b.typ", ""), ("Work/c.typ", ""),
            ("Work/Deep/x.typ", ""), ("Other/y.typ", ""),
        ])
        .await;
        vault.rename(&path("Work/a.typ"), "z").await.unwrap();
        vault.rename(&path("Work/Deep"), "Far").await.unwrap();
        let renamed = json.replace("a.typ", "z.typ").replace("Deep", "Far");
        assert_eq!(read(&vault, FILE).await.unwrap(), renamed);

        // A note that has notes in it is the folder there.
        vault.create_child_note(&path("Work/z.typ"), "child").await.unwrap();
        let renamed = renamed.replace("z.typ", "z");
        assert_eq!(read(&vault, FILE).await.unwrap(), renamed);
        assert_eq!(line(&folder(&vault, "Work")), "c.typ z Far b.typ");

        vault.move_to(&path("Work/c.typ"), &path("Other")).await.unwrap();
        let renamed = renamed.replace("\"c.typ\",  ", "");
        assert_eq!(read(&vault, FILE).await.unwrap(), renamed);
        vault.trash(&path("Work/b.typ")).await.unwrap();
        assert_eq!(read(&vault, FILE).await.unwrap(), renamed.replace(", \"b.typ\"", ""));
        vault.trash(&path("Work/Far")).await.unwrap();
        vault.trash(&path("Work/z")).await.unwrap();
        assert_eq!(read(&vault, FILE).await.unwrap(), "{ \"x\": 1.0 }");
        assert_eq!(vault.rescan().await.unwrap(), None);
    }

    async fn an_entry_whose_file_is_back_is_there_once() {
        let mut vault = work(r#"["b.typ","a.typ"]"#, &["a.typ", "x.typ"]).await;
        // `b.typ` went outside Rocky, and another file gets its name.
        vault.rename(&path("Work/a.typ"), "b").await.unwrap();
        assert_eq!(line(&folder(&vault, "Work")), "b.typ x.typ");
    }

    async fn a_note_goes_on_with_its_name_as_a_folder_note() {
        let mut vault = vault(&[
            (FILE, r#"{"items":["b.typ",{"path":"a.typ","showAs":"Mine"}]}"#),
            ("Work/a.typ", "/*---\ntitle: Mine\n---*/\n"),
            ("Work/b.typ", ""),
        ])
        .await;
        vault.create_child_note(&path("Work/a.typ"), "child").await.unwrap();
        assert_eq!(line(&folder(&vault, "Work")), "b.typ a=Mine");
    }
}

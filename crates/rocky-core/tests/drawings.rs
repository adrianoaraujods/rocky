//! Drawings as notes (ADR-0038): `.excalidraw` files, while the Excalidraw
//! plugin is on. Every test runs natively and on wasm32.

mod support;

use rocky_core::{
    DocumentType, Error, HeaderFormat, MemoryStorage, NodeKind, NoteHeader, Properties, Resolution,
    Storage as _, TreeNode, Value, Vault, VaultPath,
};
use support::async_test;

const ON: &str = r#"{ "enabledPlugins": ["markdown", "excalidraw"] }"#;

fn path(path: &str) -> VaultPath {
    VaultPath::new(path).unwrap()
}

fn storage(settings: &str, files: &[(&str, &str)]) -> MemoryStorage {
    let settings = [(".rocky/settings.json", settings)];
    let all = settings.iter().chain(files);
    MemoryStorage::with_files(all.map(|(path, text)| (*path, text.as_bytes())))
}

async fn vault(files: &[(&str, &str)]) -> Vault<MemoryStorage> {
    Vault::open(storage(ON, files)).await.unwrap()
}

async fn text(vault: &Vault<MemoryStorage>, at: &str) -> String {
    let bytes = vault.storage().read(&path(at)).await.unwrap().unwrap();
    String::from_utf8(bytes).unwrap()
}

/// A drawing as Excalidraw writes it, with `properties` (a JSON object, or
/// nothing) and an element for each of `links`.
fn drawing(properties: &str, links: &[&str]) -> String {
    let properties = match properties {
        "" => String::new(),
        properties => format!("  \"properties\": {properties},\n"),
    };
    let elements: Vec<String> = links
        .iter()
        .enumerate()
        .map(|(at, link)| {
            format!(
                "    {{\n      \"id\": \"e{at}\",\n      \"x\": 1.50,\n      \"link\": {link},\n      \"isDeleted\": false\n    }}"
            )
        })
        .collect();
    format!(
        "{{\n{properties}  \"type\": \"excalidraw\",\n  \"version\": 2,\n  \"elements\": [\n{}\n  ],\n  \"files\": {{}}\n}}\n",
        elements.join(",\n")
    )
}

fn node<'a>(tree: &'a TreeNode, at: &str) -> &'a TreeNode {
    fn find<'a>(node: &'a TreeNode, at: &VaultPath) -> Option<&'a TreeNode> {
        if node.path == *at && !node.clone {
            return Some(node);
        }
        node.children.iter().find_map(|child| find(child, at))
    }
    find(tree, &path(at)).unwrap()
}

async fn backlinks(vault: &Vault<MemoryStorage>, target: &str) -> Vec<String> {
    let found = vault.backlinks(&path(target)).await.unwrap();
    found.iter().map(VaultPath::to_string).collect()
}

fn string(text: &str) -> Value {
    Value::String(text.into())
}

async_test! {
    async fn a_drawing_is_a_note_only_while_the_plugin_is_on() {
        let off = r#"{ "enabledPlugins": ["markdown"] }"#;
        let files = [("Plan.excalidraw", &*drawing(r#"{ "aliases": ["Map"] }"#, &[]))];
        let mut vault = Vault::open(storage(off, &files)).await.unwrap();
        let plan = path("Plan.excalidraw");
        assert_eq!(node(&vault.tree(), "Plan.excalidraw").kind, NodeKind::File);
        assert_eq!(vault.resolve_link(&VaultPath::ROOT, "Plan").resolution, Resolution::Missing);

        let mut settings = vault.settings().clone();
        settings.enabled_plugins.push("excalidraw".into());
        vault.write_settings(settings.clone()).await.unwrap();
        assert_eq!(node(&vault.tree(), "Plan.excalidraw").kind, NodeKind::Note);
        assert_eq!(vault.document_type(&plan), Some(&DocumentType::drawing()));
        for name in ["Plan", "map", "Plan.excalidraw"] {
            assert_eq!(
                vault.resolve_link(&VaultPath::ROOT, name).resolution,
                Resolution::Resolved(plan.clone())
            );
        }

        settings.enabled_plugins.retain(|id| id != "excalidraw");
        vault.write_settings(settings).await.unwrap();
        assert_eq!(node(&vault.tree(), "Plan.excalidraw").kind, NodeKind::File);
        assert_eq!(vault.document_type(&plan), None);
    }

    async fn a_drawing_is_listed_with_its_title_and_aliases() {
        let plan = drawing(r#"{ "title": "The plan", "aliases": ["Map", "Sketch"] }"#, &[]);
        let vault = vault(&[("Plan.excalidraw", &plan)]).await;
        let notes = vault.list_notes();
        assert_eq!(notes[0].title.as_deref(), Some("The plan"));
        assert_eq!(notes[0].aliases, ["Map", "Sketch"]);
        assert_eq!(vault.title(&path("Plan.excalidraw")).await.unwrap(), "The plan");
    }

    async fn a_name_shared_with_another_note_is_reported() {
        let vault = vault(&[("Plan.excalidraw", &drawing("", &[])), ("Plan.md", "")]).await;
        assert_eq!(node(&vault.tree(), "Plan.excalidraw").same_name, [path("Plan.md")]);
        assert_eq!(node(&vault.tree(), "Plan.md").same_name, [path("Plan.excalidraw")]);
        assert!(matches!(
            vault.resolve_link(&VaultPath::ROOT, "Plan").resolution,
            Resolution::Ambiguous(found) if found.len() == 2
        ));
    }

    async fn a_new_drawing_is_one_excalidraw_opens() {
        let mut vault = vault(&[]).await;
        let made = vault
            .create_note_of(&VaultPath::ROOT, "Plan", &DocumentType::drawing())
            .await
            .unwrap();
        assert_eq!(made, path("Plan.excalidraw"));
        let header = vault.read_properties(&made).await.unwrap();
        assert_eq!(header.error(), None);
        assert!(text(&vault, "Plan.excalidraw").await.contains("\"type\": \"excalidraw\""));
    }

    async fn drawings_are_never_the_default_note_type() {
        let settings = r#"{ "enabledPlugins": ["excalidraw"], "defaultNoteType": "drawing" }"#;
        let mut vault = Vault::open(storage(settings, &[])).await.unwrap();
        let made = vault.create_note(&VaultPath::ROOT, "Ideas").await.unwrap();
        assert_eq!(made, path("Ideas.typ"));
    }

    async fn a_drawing_is_a_parent_a_clone_and_a_folder_note() {
        let shown = r#"{"items":["/Deep/Map.excalidraw"]}"#;
        let empty = drawing("", &[]);
        let mut vault = vault(&[
            ("Plan.excalidraw", &empty),
            ("Child.md", ""),
            ("Work/.rocky.json", shown),
            ("Work/Work.excalidraw", &empty),
            ("Deep/Map.excalidraw", &empty),
        ])
        .await;
        let clones = |tree: &TreeNode, at: &str| -> Vec<String> {
            let children = node(tree, at).children.iter().filter(|child| child.clone);
            children.map(|child| child.path.to_string()).collect()
        };
        let tree = vault.tree();
        assert_eq!(node(&tree, "Work").folder_note, Some(path("Work/Work.excalidraw")));
        assert_eq!(clones(&tree, "Work"), ["Deep/Map.excalidraw"]);
        vault.remove_clone(&path("Deep/Map.excalidraw"), &path("Work")).await.unwrap();
        assert_eq!(clones(&vault.tree(), "Work"), [""; 0]);
        assert_eq!(text(&vault, "Deep/Map.excalidraw").await, empty);

        // A child makes it a folder note, and so does a clone.
        let child = vault.create_child_note(&path("Plan.excalidraw"), "New").await.unwrap();
        assert_eq!(child.parent, path("Plan/Plan.excalidraw"));
        assert_eq!(node(&vault.tree(), "Plan").folder_note, Some(child.parent));
        let map = path("Deep/Map.excalidraw");
        let shown = vault.add_clone(&path("Child.md"), &map).await.unwrap();
        assert_eq!(shown.parent, path("Deep/Map/Map.excalidraw"));
        assert_eq!(clones(&vault.tree(), "Deep/Map"), ["Child.md"]);
    }

    async fn links_on_elements_and_in_properties_are_backlinks() {
        let plan = drawing(
            r#"{ "up": "[[Rome]]" }"#,
            &[
                r#""[[Ideas#Next|the ideas]]""#,
                r#""../Other%20note.md""#,
                r#"" Paper ""#,
                r#""https://example.com/Web""#,
                r#""Caf\u00e9""#,
                "null",
            ],
        );
        let gone = drawing("", &[r#""[[Gone]]""#]).replace("\"isDeleted\": false", "\"isDeleted\": true");
        let vault = vault(&[
            ("Work/Plan.excalidraw", &plan),
            ("Work/Old.excalidraw", &gone),
            ("Ideas.md", "[[Plan]]\n"),
            ("Other note.md", ""),
            ("Paper.typ", ""),
            ("Rome.md", ""),
            ("Web.md", ""),
            ("Café.md", ""),
            ("Gone.md", ""),
        ])
        .await;
        for note in ["Ideas.md", "Other note.md", "Paper.typ", "Rome.md", "Café.md"] {
            assert_eq!(backlinks(&vault, note).await, ["Work/Plan.excalidraw"], "{note}");
        }
        for note in ["Web.md", "Gone.md"] {
            assert_eq!(backlinks(&vault, note).await, Vec::<String>::new(), "{note}");
        }
        assert_eq!(backlinks(&vault, "Work/Plan.excalidraw").await, ["Ideas.md"]);
    }

    async fn a_rename_changes_only_the_links_in_a_drawing() {
        let plan = drawing(
            r#"{ "up": "see [[Ideas]]", "parents": ["Ideas", "[[Ideas]]"], "size": 1.50 }"#,
            &[
                r#""[[Ideas#Next|say \"hi\"]]""#,
                r#""\u00e9 Ideas""#,
                r#""!\u005b[Ideas]]""#,
                r#""Ideas.md""#,
                r#""[[Others]]""#,
            ],
        );
        let mut vault = vault(&[
            ("Plan.excalidraw", &plan),
            ("Ideas.md", ""),
            ("Others.md", ""),
        ])
        .await;
        let rewrites = vault.rename_rewrites(&path("Ideas.md"), "Big (new) thoughts").await.unwrap();
        vault.rename(&path("Ideas.md"), "Big (new) thoughts").await.unwrap();
        vault.apply_link_rewrites(&rewrites).await.unwrap();

        let expected = plan
            .replace("see [[Ideas]]", "see [[Big (new) thoughts]]")
            .replace(r#"["Ideas", "[[Ideas]]"]"#, r#"["Ideas", "[[Big (new) thoughts]]"]"#)
            .replace("[[Ideas#Next", "[[Big (new) thoughts#Next")
            .replace(r#"[Ideas]]""#, r#"[Big (new) thoughts]]""#)
            .replace(r#""Ideas.md""#, r#""Big%20%28new%29%20thoughts.md""#);
        assert_eq!(text(&vault, "Plan.excalidraw").await, expected);
        assert_eq!(backlinks(&vault, "Big (new) thoughts.md").await, ["Plan.excalidraw"]);
    }

    async fn a_link_names_a_drawing_as_it_is_renamed_and_moved() {
        let mut vault = vault(&[
            ("Plan.excalidraw", &drawing("", &[r#""./Ideas.md""#])),
            ("Ideas.md", "[[Plan]] ![[Plan.excalidraw]]\n"),
            ("Work/a.md", ""),
        ])
        .await;
        let rewrites = vault.rename_rewrites(&path("Plan.excalidraw"), "Map").await.unwrap();
        let map = vault.rename(&path("Plan.excalidraw"), "Map").await.unwrap();
        vault.apply_link_rewrites(&rewrites).await.unwrap();
        assert_eq!(map, path("Map.excalidraw"));
        assert_eq!(text(&vault, "Ideas.md").await, "[[Map.excalidraw]] ![[Map.excalidraw]]\n");

        // Its own relative links still lead where they did.
        let rewrites = vault.move_rewrites(&map, &path("Work")).await.unwrap();
        vault.move_to(&map, &path("Work")).await.unwrap();
        vault.apply_link_rewrites(&rewrites).await.unwrap();
        assert_eq!(backlinks(&vault, "Ideas.md").await, ["Work/Map.excalidraw"]);
    }

    async fn a_picture_from_the_vault_is_a_backlink_and_follows_its_file() {
        let connected = |file: &str| {
            format!(
                r#"null, "type": "image", "customData": {{ "other": [1.50], "rocky": {{ "x":  1, "file": {file} }} }}"#
            )
        };
        let plan = |file: &str| drawing("", &[&connected(file), r#""[[Ideas]]""#]);
        // Not a picture, and a picture from nowhere.
        let others = drawing(
            "",
            &[
                &connected(r#""/Images/The \"old\" caf\u00e9.png""#).replace("image", "rectangle"),
                &connected("3"),
                &connected(r#""/../secret.png""#),
                r#"null, "type": "image", "customData": "rocky""#,
            ],
        );
        let before = plan(r#""/Images/The old caf\u00e9.png""#);
        let mut vault = vault(&[
            ("Work/Plan.excalidraw", &before),
            ("Work/Others.excalidraw", &others),
            ("Images/The old café.png", "png"),
            ("Ideas.md", ""),
            ("Work/a.md", ""),
        ])
        .await;
        let image = path("Images/The old café.png");
        assert_eq!(backlinks(&vault, image.as_str()).await, ["Work/Plan.excalidraw"]);
        assert_eq!(backlinks(&vault, "Ideas.md").await, ["Work/Plan.excalidraw"]);

        let rewrites = vault.rename_rewrites(&image, "50% [new]").await.unwrap();
        let renamed = vault.rename(&image, "50% [new]").await.unwrap();
        vault.apply_link_rewrites(&rewrites).await.unwrap();
        assert_eq!(text(&vault, "Work/Plan.excalidraw").await, plan(r#""/Images/50% [new].png""#));

        let rewrites = vault.move_rewrites(&renamed, &path("Work")).await.unwrap();
        let moved = vault.move_to(&renamed, &path("Work")).await.unwrap();
        vault.apply_link_rewrites(&rewrites).await.unwrap();
        assert_eq!(text(&vault, "Work/Plan.excalidraw").await, plan(r#""/Work/50% [new].png""#));

        // Its folder, with the drawing in it.
        let rewrites = vault.rename_rewrites(&path("Work"), "Done").await.unwrap();
        vault.rename(&path("Work"), "Done").await.unwrap();
        vault.apply_link_rewrites(&rewrites).await.unwrap();
        assert_eq!(moved, path("Work/50% [new].png"));
        assert_eq!(text(&vault, "Done/Plan.excalidraw").await, plan(r#""/Done/50% [new].png""#));
        assert_eq!(backlinks(&vault, "Done/50% [new].png").await, ["Done/Plan.excalidraw"]);
        assert_eq!(text(&vault, "Done/Others.excalidraw").await, others);
    }

    async fn search_finds_a_drawing_by_its_text() {
        let plan = drawing(r#"{ "title": "Budget", "tags": ["money", "home"] }"#, &["null"]).replace(
            "\"id\": \"e0\"",
            "\"text\": \"Buy a new\\nboat\", \"originalText\": \"Buy a new boat\\nsoon\"",
        );
        let mut vault = vault(&[("Plan.excalidraw", &plan)]).await;
        // Also when its text does not fit in memory.
        for _ in 0..2 {
            let found = vault.search("NEW BOAT").await.unwrap();
            assert_eq!(found.len(), 1);
            assert_eq!(found[0].path, path("Plan.excalidraw"));
            assert_eq!(found[0].matches[0].context, "Buy a new boat");
            assert_eq!(vault.search("budget").await.unwrap().len(), 1);
            assert_eq!(vault.search("money").await.unwrap().len(), 1);
            // The JSON around it is not its text.
            assert!(vault.search("elements").await.unwrap().is_empty());
            vault.set_text_budget(0);
        }
    }

    async fn a_file_that_cannot_be_read_is_listed_reported_and_left_alone() {
        for broken in ["{ \"type\": \"excalidraw\", ", "[1, 2]", "{\"type\": \"other\", \"elements\": []}"] {
            let mut vault = vault(&[("Broken.excalidraw", broken), ("Ideas.md", "")]).await;
            let at = path("Broken.excalidraw");
            assert_eq!(node(&vault.tree(), "Broken.excalidraw").kind, NodeKind::Note);
            let header = vault.read_properties(&at).await.unwrap();
            assert!(header.error().is_some(), "{broken}");
            let tags = Properties::from_entries([("tags".to_owned(), string("a"))]);
            assert!(matches!(
                vault.write_properties(&at, &tags).await,
                Err(Error::InvalidProperties(_))
            ));
            vault.rename(&at, "Still broken").await.unwrap();
            assert_eq!(text(&vault, "Still broken.excalidraw").await, broken);
        }
    }
}

fn read(text: &str) -> NoteHeader {
    NoteHeader::parse_as(text, HeaderFormat::Drawing)
}

/// `text` with the property `key` set, or removed.
fn edited(text: &str, key: &str, value: Option<Value>) -> String {
    let header = read(text);
    assert_eq!(header.error(), None);
    let mut properties = header.into_properties();
    match value {
        Some(value) => properties.set(key, value),
        None => {
            properties.remove(key);
        }
    }
    properties.write_as(text, HeaderFormat::Drawing).unwrap()
}

async_test! {
    async fn properties_come_first_and_go_without_a_trace() {
        let plain = drawing("", &["null"]);
        let one = edited(&plain, "title", Some(string("The \"plan\"")));
        assert_eq!(
            one,
            drawing("{\n    \"title\": \"The \\\"plan\\\"\"\n  }", &["null"])
        );
        let tags = Value::List(vec![string("a"), string("b")]);
        let two = edited(&one, "tags", Some(tags));
        assert_eq!(
            two,
            drawing(
                "{\n    \"title\": \"The \\\"plan\\\"\",\n    \"tags\": [\n      \"a\",\n      \"b\"\n    ]\n  }",
                &["null"]
            )
        );
        assert_eq!(edited(&two, "tags", None), one);
        assert_eq!(edited(&one, "title", None), plain);
        assert_eq!(edited(&plain, "title", None), plain);
    }

    async fn a_property_can_be_moved() {
        let before = drawing("{\n    \"b\": 1.50,\n    \"a\": [1e3]\n  }", &["null"]);
        let mut entries: Vec<_> = NoteHeader::parse_as(&before, HeaderFormat::Drawing)
            .properties()
            .entries()
            .map(|(key, value)| (key.to_owned(), value.clone()))
            .collect();
        entries.reverse();
        assert_eq!(
            Properties::from_entries(entries).write_as(&before, HeaderFormat::Drawing).unwrap(),
            drawing("{\n    \"a\": [1e3],\n    \"b\": 1.50\n  }", &["null"])
        );
    }

    async fn an_edit_keeps_the_properties_around_it_as_they_are_written() {
        let before = drawing("{ \"b\": 1.50,\n  \"2024\": [1e3, null], \"a\": {\"x\":  1} }", &[]);
        let after = edited(&before, "a", Some(Value::Bool(true)));
        assert_eq!(
            after,
            drawing(
                "{\n    \"b\": 1.50,\n    \"2024\": [1e3, null],\n    \"a\": true\n  }",
                &[]
            )
        );
        assert_eq!(edited(&before, "b", Some(Value::Float(1.5))), before);
    }

    async fn a_drawing_on_one_line_and_one_with_windows_line_ends_keep_their_layout() {
        let line = r#"{"type":"excalidraw","elements":[]}"#;
        let with = edited(line, "tags", Some(Value::List(vec![string("a")])));
        assert_eq!(with, r#"{"properties":{"tags":["a"]},"type":"excalidraw","elements":[]}"#);
        assert_eq!(edited(&with, "tags", None), line);

        let windows = drawing("", &["null"]).replace('\n', "\r\n");
        let with = edited(&windows, "tags", Some(Value::List(vec![string("a")])));
        assert_eq!(with.matches('\n').count(), with.matches("\r\n").count());
        assert_eq!(edited(&with, "tags", None), windows);
    }

    // As JavaScript hands them back: whole, and rounded.
    async fn numbers_that_were_not_edited_stay_as_written() {
        let text = drawing(r#"{"id": 9007199254740993, "scale": 4.0, "title": "A"}"#, &[]);
        let edited = [
            ("id", Value::Integer(9_007_199_254_740_992)),
            ("scale", Value::Integer(4)),
            ("title", Value::String("B".into())),
        ];
        let edited = Properties::from_entries(edited.map(|(key, value)| (key.to_owned(), value)));
        let written = edited.write_as(&text, HeaderFormat::Drawing).unwrap();
        let header = NoteHeader::parse_as(&written, HeaderFormat::Drawing);
        assert_eq!(header.properties().get("id"), Some(&Value::Integer(9_007_199_254_740_993)));
        assert!(written.contains("\"scale\": 4.0"), "{written}");
        assert!(written.contains("\"title\": \"B\""), "{written}");
    }

    async fn properties_elsewhere_in_the_file_stay_there() {
        let last = r#"{"type":"excalidraw","elements":[],"properties":{"a":1}}"#;
        assert_eq!(
            edited(last, "a", Some(Value::Integer(2))),
            r#"{"type":"excalidraw","elements":[],"properties":{"a":2}}"#
        );
        assert_eq!(edited(last, "a", None), r#"{"type":"excalidraw","elements":[]}"#);
    }

    async fn an_empty_file_is_an_empty_drawing() {
        assert_eq!(read("").error(), None);
        let text = edited("", "title", Some(string("Plan")));
        assert_eq!(read(&text).properties().title(), Some("Plan"));
        assert_eq!(edited("", "title", None), "");
    }

    async fn properties_that_are_not_keys_and_values_are_reported_and_kept() {
        let odd = drawing("[1, 2]", &[]);
        assert!(read(&odd).error().is_some());
        let title = Properties::from_entries([("title".to_owned(), string("a"))]);
        assert!(title.write_as(&odd, HeaderFormat::Drawing).is_err());
        let wrong = read(&drawing(r#"{ "title": 3 }"#, &[]));
        assert_eq!(wrong.error().unwrap().message, "`title` must be text");
    }
}

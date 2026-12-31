//! The type of each property key in the whole vault (issue #155): what its
//! notes use, what Obsidian has and what the user chose; and which are hidden
//! (issue #156). Runs natively and on wasm32.

mod support;

use rocky_core::{
    MemoryStorage, PropertyHiding, PropertyType, PropertyTypes, Storage, Vault, VaultPath,
};
use support::async_test;

const ON: &str = r#"{ "enabledPlugins": ["markdown", "excalidraw"] }"#;
const FILE: &str = ".rocky/properties.json";

async fn vault(files: &[(&str, &str)]) -> Vault<MemoryStorage> {
    let settings = [(".rocky/settings.json", ON)];
    let files = settings.iter().chain(files);
    let files = files.map(|(path, text)| (*path, text.as_bytes()));
    Vault::open(MemoryStorage::with_files(files)).await.unwrap()
}

async fn types(vault: &Vault<MemoryStorage>) -> Vec<PropertyTypes> {
    vault.property_types().await.unwrap()
}

/// What the notes use for each key, as `key 2: Date`.
async fn used(vault: &Vault<MemoryStorage>) -> Vec<String> {
    let line = |one: PropertyTypes| match one.used {
        Some(used) => format!("{} {}: {used:?}", one.key, one.notes),
        None => format!("{} {}", one.key, one.notes),
    };
    types(vault).await.into_iter().map(line).collect()
}

async fn read(vault: &Vault<MemoryStorage>, path: &str) -> Option<String> {
    let bytes = vault
        .storage()
        .read(&VaultPath::new(path).unwrap())
        .await
        .unwrap();
    bytes.map(|bytes| String::from_utf8(bytes).unwrap())
}

async_test! {
    async fn a_key_has_the_type_that_most_notes_use() {
        let vault = vault(&[
            ("A.typ", "/*---\ndue: 2026-12-30\npeople: [Bo]\ndone: true\nrate: 1\nmixed: a\n---*/\n"),
            ("B.md", "---\ndue: '2026-02-28'\npeople: Ana\ndone: 'yes'\nrate: 4.5\nmixed: 5\n---\n"),
            ("C.md", "---\ndue: soon\npeople: []\ndone: false\nempty:\nat: 2026-12-30T09:15\n---\n"),
            (
                "D.excalidraw",
                r#"{"type":"excalidraw","properties":{"due":null,"size":{"w":1}},"elements":[]}"#,
            ),
            (".tools/E.md", "---\nhidden: 1\n---\n"),
        ])
        .await;

        assert_eq!(
            used(&vault).await,
            [
                "at 1: DateTime",
                "done 3: Checkbox",
                "due 4: Date",
                "empty 1",
                // As many text as numbers: text can hold both.
                "mixed 2: Text",
                "people 3: List",
                "rate 2: Number",
                "size 1",
            ],
        );
    }
}

async_test! {
    async fn only_real_days_and_times_are_dates() {
        for (value, expected) in [
            ("2024-02-29", PropertyType::Date),
            ("2026-02-29", PropertyType::Text),
            ("1900-02-29", PropertyType::Text),
            ("2026-13-01", PropertyType::Text),
            ("2026-04-31", PropertyType::Text),
            ("2026-4-01", PropertyType::Text),
            ("+026-04-01", PropertyType::Text),
            ("2026-04-01T23:59:59", PropertyType::DateTime),
            ("2026-04-01T24:00", PropertyType::Text),
            ("2026-04-01T14:30Z", PropertyType::Text),
            ("2026-04-01 14:30", PropertyType::Text),
            ("2026-04-é", PropertyType::Text),
        ] {
            let vault = vault(&[("A.md", &format!("---\nat: '{value}'\n---\n"))]).await;
            assert_eq!(types(&vault).await[0].used, Some(expected), "{value}");
        }
    }
}

async_test! {
    async fn a_chosen_type_is_kept_in_its_file_and_nothing_else_changes() {
        let note = "---\ndue:   2026-12-30 # soon\n---\nBody\n";
        let kept = r#"{ "other": ["x"], "types": { "odd": "colour" } }"#;
        let mut vault = vault(&[("A.md", note), (FILE, kept)]).await;

        vault.set_property_type("due", Some(PropertyType::Text)).await.unwrap();
        vault.set_property_type("new", Some(PropertyType::DateTime)).await.unwrap();
        assert_eq!(
            types(&vault)
                .await
                .into_iter()
                .map(|one| (one.key, one.notes, one.chosen, one.used))
                .collect::<Vec<_>>(),
            [
                ("due".into(), 1, Some(PropertyType::Text), Some(PropertyType::Date)),
                ("new".into(), 0, Some(PropertyType::DateTime), None),
            ],
        );
        let saved: serde_json::Value =
            serde_json::from_str(&read(&vault, FILE).await.unwrap()).unwrap();
        assert_eq!(
            saved,
            serde_json::json!({
                "other": ["x"],
                "types": { "odd": "colour", "due": "text", "new": "datetime" },
            }),
        );

        vault.set_property_type("due", None).await.unwrap();
        assert_eq!(types(&vault).await[0].chosen, None);
        assert_eq!(read(&vault, "A.md").await.unwrap(), note);
        assert_eq!(read(&vault, ".rocky/settings.json").await.unwrap(), ON);
    }
}

async_test! {
    async fn automatic_makes_no_file_and_a_reserved_key_has_no_type() {
        let mut vault = vault(&[("A.md", "---\ntags: [a]\n---\n")]).await;
        vault.set_property_type("due", None).await.unwrap();
        assert_eq!(read(&vault, FILE).await, None);
        assert!(vault.set_property_type("tags", Some(PropertyType::Text)).await.is_err());
        assert_eq!(read(&vault, FILE).await, None);
        assert_eq!(types(&vault).await, []);
    }
}

async_test! {
    async fn a_file_that_cannot_be_read_is_not_written_over() {
        for broken in ["{ \"types\": ", "[]", r#"{ "types": 5 }"#] {
            let mut vault = vault(&[("A.md", "---\ndue: soon\n---\n"), (FILE, broken)]).await;
            assert_eq!(used(&vault).await, ["due 1: Text"]);
            assert!(vault.set_property_type("due", Some(PropertyType::Date)).await.is_err());
            assert_eq!(read(&vault, FILE).await.unwrap(), broken);
        }
    }
}

async_test! {
    async fn obsidians_types_are_read_and_never_written() {
        const OBSIDIAN: &str = ".obsidian/types.json";
        let theirs = r#"{ "types": {
            "people": "multitext", "at": "datetime", "due": "date", "n": "number",
            "ok": "checkbox", "about": "text", "tags": "tags", "aliases": "aliases", "odd": "new"
        } }"#;
        let mut vault = vault(&[("A.md", "---\ndue: soon\n---\n"), (OBSIDIAN, theirs)]).await;
        vault.set_property_type("due", Some(PropertyType::Text)).await.unwrap();
        assert_eq!(
            types(&vault)
                .await
                .into_iter()
                .map(|one| (one.key, one.obsidian.unwrap()))
                .collect::<Vec<_>>(),
            [
                ("about".into(), PropertyType::Text),
                ("at".into(), PropertyType::DateTime),
                ("due".into(), PropertyType::Date),
                ("n".into(), PropertyType::Number),
                ("ok".into(), PropertyType::Checkbox),
                ("people".into(), PropertyType::List),
            ],
        );
        assert_eq!(types(&vault).await[2].chosen, Some(PropertyType::Text));
        assert_eq!(read(&vault, OBSIDIAN).await.unwrap(), theirs);
    }
}

async_test! {
    async fn hiding_a_property_is_kept_with_the_types_and_changes_no_note() {
        let note = "---\ndue:   2026-12-30 # soon\ntags: [a]\n---\nBody\n";
        let kept = r#"{ "other": 1, "types": { "due": "text" }, "hidden": { "odd": "weekends" } }"#;
        let mut vault = vault(&[("A.md", note), (FILE, kept)]).await;

        vault.set_property_hidden("due", Some(PropertyHiding::Empty)).await.unwrap();
        // A reserved property can be hidden too, and one that no note has.
        vault.set_property_hidden("tags", Some(PropertyHiding::Always)).await.unwrap();
        vault.set_property_hidden("new", Some(PropertyHiding::Always)).await.unwrap();
        let hidden = |all: Vec<PropertyTypes>| {
            all.into_iter().map(|one| (one.key, one.notes, one.hidden)).collect::<Vec<_>>()
        };
        assert_eq!(
            hidden(types(&vault).await),
            [
                ("due".into(), 1, Some(PropertyHiding::Empty)),
                ("new".into(), 0, Some(PropertyHiding::Always)),
                ("tags".into(), 0, Some(PropertyHiding::Always)),
            ],
        );
        // Neither choice undoes the other.
        vault.set_property_type("due", Some(PropertyType::Date)).await.unwrap();
        let saved: serde_json::Value =
            serde_json::from_str(&read(&vault, FILE).await.unwrap()).unwrap();
        assert_eq!(
            saved,
            serde_json::json!({
                "other": 1,
                "types": { "due": "date" },
                "hidden": { "odd": "weekends", "due": "empty", "tags": "always", "new": "always" },
            }),
        );

        vault.set_property_hidden("tags", None).await.unwrap();
        vault.set_property_hidden("due", None).await.unwrap();
        assert_eq!(
            hidden(types(&vault).await),
            [("due".into(), 1, None), ("new".into(), 0, Some(PropertyHiding::Always))],
        );
        assert_eq!(read(&vault, "A.md").await.unwrap(), note);
    }
}

async_test! {
    async fn showing_what_is_not_hidden_makes_no_file_and_a_broken_one_is_kept() {
        let mut clean = vault(&[]).await;
        clean.set_property_hidden("due", None).await.unwrap();
        assert_eq!(read(&clean, FILE).await, None);
        for broken in ["{ \"hidden\": ", r#"{ "hidden": ["due"] }"#] {
            let mut vault = vault(&[(FILE, broken)]).await;
            assert_eq!(types(&vault).await, []);
            assert!(vault.set_property_hidden("due", Some(PropertyHiding::Always)).await.is_err());
            assert_eq!(read(&vault, FILE).await.unwrap(), broken);
        }
    }
}

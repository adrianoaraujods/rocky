//! What the vault's notes hold in their properties (issue #146), for the
//! suggestions in the properties panel. Runs natively and on wasm32.

mod support;

use rocky_core::{MemoryStorage, PropertyUse, Vault, VaultPath};
use support::async_test;

const ON: &str = r#"{ "enabledPlugins": ["markdown", "excalidraw"] }"#;

async fn vault(files: &[(&str, &str)]) -> Vault<MemoryStorage> {
    let settings = [(".rocky/settings.json", ON)];
    let files = settings.iter().chain(files);
    let files = files.map(|(path, text)| (*path, text.as_bytes()));
    Vault::open(MemoryStorage::with_files(files)).await.unwrap()
}

/// Each key as `key 2: value 2, other 1`.
fn lines(uses: &[PropertyUse]) -> Vec<String> {
    let line = |property: &PropertyUse| {
        let values = property.values.iter();
        let values: Vec<_> = values
            .map(|used| format!("{} {}", used.value, used.notes))
            .collect();
        format!("{} {}: {}", property.key, property.notes, values.join(", "))
    };
    uses.iter().map(line).collect()
}

async_test! {
    async fn each_key_has_its_values_with_the_notes_that_use_them_the_most_used_first() {
        let vault = vault(&[
            ("A.typ", "/*---\nstatus: draft\npeople: [Bo, Ana, Bo]\n---*/\n"),
            ("B.md", "---\nstatus: done\npeople: [Ana]\nrating: 5\n---\n"),
            ("C.md", "---\nstatus: done\nrating: 4.5\nopen: false\n---\n"),
            (
                "D.excalidraw",
                r#"{"type":"excalidraw","properties":{"status":"Done"},"elements":[]}"#,
            ),
            ("E.md", "status: no property\n"),
        ])
        .await;

        assert_eq!(
            lines(&vault.list_properties()),
            [
                "status 4: done 2, Done 1, draft 1",
                "people 2: Ana 2, Bo 1",
                "rating 2: 4.5 1, 5 1",
                "open 1: false 1",
            ],
        );
    }
}

async_test! {
    async fn what_does_not_fit_in_a_field_is_no_value_but_its_key_is_there() {
        let long = "word ".repeat(100);
        let vault = vault(&[(
            "A.md",
            &format!(
                "---\nempty:\nblank: ' '\nsize: {{ width: 5 }}\nlist: [one, [two]]\nlong: {long}\nlines: |\n  one\n  two\n---\n"
            ),
        )])
        .await;

        assert_eq!(
            lines(&vault.list_properties()),
            ["blank 1: ", "empty 1: ", "lines 1: ", "list 1: one 1", "long 1: ", "size 1: "],
        );
    }
}

async_test! {
    async fn it_follows_what_is_written_and_leaves_hidden_notes_out() {
        let mut vault = vault(&[
            ("A.md", "---\nstatus: draft\n---\n"),
            (".tools/B.md", "---\nname: helper\n---\n"),
        ])
        .await;
        assert_eq!(lines(&vault.list_properties()), ["status 1: draft 1"]);

        let note = VaultPath::new("A.md").unwrap();
        vault.write_note(&note, "---\nstage: final\n---\n").await.unwrap();
        assert_eq!(lines(&vault.list_properties()), ["stage 1: final 1"]);
    }
}

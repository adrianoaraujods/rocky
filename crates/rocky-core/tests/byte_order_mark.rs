//! Seam 1 (spec #38, Testing Decisions) for the UTF-8 byte order mark some
//! editors start a file with: Rocky keeps it in the file, and shows and reads
//! the text without it. Every test runs natively and on wasm32.

mod support;

use rocky_core::{MemoryStorage, Resolution, Storage, Vault, VaultPath};
use support::async_test;

fn path(path: &str) -> VaultPath {
    VaultPath::new(path).unwrap()
}

async fn vault(files: &[(&str, &str)]) -> (Vault<MemoryStorage>, MemoryStorage) {
    let settings = (
        ".rocky/settings.json",
        r#"{ "enabledPlugins": ["markdown"] }"#,
    );
    let storage = MemoryStorage::with_files(
        files
            .iter()
            .chain([&settings])
            .map(|(path, text)| (*path, text.as_bytes())),
    );
    (Vault::open(storage.clone()).await.unwrap(), storage)
}

async fn stored(storage: &MemoryStorage, file: &str) -> String {
    let bytes = storage.read(&path(file)).await.unwrap().unwrap();
    String::from_utf8(bytes).unwrap()
}

async_test! {
    async fn a_note_is_read_without_its_mark_and_saved_with_it() {
        for note in ["Ideas.typ", "Ideas.md"] {
            let (mut vault, storage) = vault(&[(note, "\u{feff}one")]).await;
            assert_eq!(vault.read_note(&path(note)).await.unwrap(), "one");

            for text in ["two", "", "three"] {
                vault.write_note(&path(note), text).await.unwrap();
                assert_eq!(stored(&storage, note).await, format!("\u{feff}{text}"));
                assert_eq!(vault.read_note(&path(note)).await.unwrap(), text);
            }
            vault.write_text(&path(note), "four").await.unwrap();
            assert_eq!(stored(&storage, note).await, "\u{feff}four");
            assert_eq!(vault.rescan().await.unwrap(), None);
        }
    }

    async fn a_text_file_is_saved_with_its_mark() {
        let (mut vault, storage) = vault(&[("main.rs", "\u{feff}one")]).await;

        vault.write_text(&path("main.rs"), "two").await.unwrap();

        assert_eq!(stored(&storage, "main.rs").await, "\u{feff}two");
        assert_eq!(vault.rescan().await.unwrap(), None);
    }

    async fn a_mark_is_never_added_nor_doubled() {
        let (mut vault, storage) =
            vault(&[("Ideas.typ", "one"), ("main.rs", "one"), ("Marked.typ", "\u{feff}one")]).await;

        vault.write_note(&path("Ideas.typ"), "two").await.unwrap();
        vault.write_note(&path("New.typ"), "two").await.unwrap();
        vault.write_text(&path("main.rs"), "two").await.unwrap();
        vault.write_note(&path("Marked.typ"), "\u{feff}two").await.unwrap();

        for file in ["Ideas.typ", "New.typ", "main.rs"] {
            assert_eq!(stored(&storage, file).await, "two", "{file}");
        }
        assert_eq!(stored(&storage, "Marked.typ").await, "\u{feff}two");
    }

    // What a plugin saves as bytes is the whole file.
    async fn bytes_are_saved_as_they_are() {
        let (mut vault, storage) =
            vault(&[("Ideas.typ", "\u{feff}one"), ("data.bin", "\u{feff}one")]).await;

        for file in ["Ideas.typ", "data.bin"] {
            vault.write_file(&path(file), b"two").await.unwrap();
            assert_eq!(stored(&storage, file).await, "two", "{file}");
        }
    }

    async fn what_a_note_says_on_its_first_line_is_read() {
        let (vault, _) = vault(&[
            ("Heading.typ", "\u{feff}= Intro <start>\nfind me"),
            ("Heading.md", "\u{feff}# Intro\nfind me"),
            ("Titled.typ", "\u{feff}/*---\ntitle: One\naliases: [Uno]\n---*/\n"),
            ("Marked.md", "\u{feff}---\ntitle: Two\naliases: [Dos]\n---\n"),
        ])
        .await;

        for note in ["Heading.typ", "Heading.md"] {
            assert_eq!(vault.note_headings(&path(note))[0].text, "Intro", "{note}");
        }
        assert_eq!(vault.title(&path("Titled.typ")).await.unwrap(), "One");
        assert_eq!(vault.title(&path("Marked.md")).await.unwrap(), "Two");
        for (alias, note) in [("Uno", "Titled.typ"), ("Dos", "Marked.md")] {
            assert_eq!(
                vault.resolve_link(&path("Heading.typ"), alias).resolution,
                Resolution::Resolved(path(note))
            );
        }
        for query in ["= intro", "# intro", "find me"] {
            for result in vault.search(query).await.unwrap() {
                let found = &result.matches[0];
                assert_eq!(found.line, if query == "find me" { 2 } else { 1 });
                assert!(!found.context.contains('\u{feff}'), "{query}");
            }
        }
    }

    // A search reads the notes whose text is not kept.
    async fn a_note_read_for_a_search_has_no_mark() {
        let (mut vault, _) = vault(&[("Heading.typ", "\u{feff}= Intro")]).await;
        vault.set_text_budget(0);

        let found = vault.search("intro").await.unwrap();

        assert_eq!(found[0].matches[0].context, "= Intro");
    }

    async fn updated_links_properties_and_clones_keep_the_mark() {
        let (mut vault, storage) = vault(&[
            ("A.typ", "\u{feff}/*---\nparents: [Rome, Milan]\n---*/\n#link(\"Rome\")[é]"),
            ("B.md", "\u{feff}---\nparents: [Rome, Milan]\n---\n[[Rome]] é\n"),
            ("Rome.typ", ""),
            ("Milan.typ", ""),
        ])
        .await;

        let rewrites = vault.rename_rewrites(&path("Rome.typ"), "Roma").await.unwrap();
        vault.rename(&path("Rome.typ"), "Roma").await.unwrap();
        vault.apply_link_rewrites(&rewrites).await.unwrap();

        assert_eq!(
            stored(&storage, "A.typ").await,
            "\u{feff}/*---\nparents: [Roma, Milan]\n---*/\n#link(\"Roma\")[é]"
        );
        assert_eq!(
            stored(&storage, "B.md").await,
            "\u{feff}---\nparents: [Roma, Milan]\n---\n[[Roma.typ]] é\n"
        );
        assert_eq!(vault.rescan().await.unwrap(), None);
        for note in ["A.typ", "B.md"] {
            vault.remove_clone(&path(note), &path("Milan.typ")).await.unwrap();
            let text = stored(&storage, note).await;
            assert!(text.starts_with('\u{feff}') && text.contains("parents: [Roma]\n"), "{text}");
        }
        // One without properties gets its header after the mark.
        storage.write(&path("C.typ"), "\u{feff}Text".as_bytes()).await.unwrap();
        vault.rescan().await.unwrap();
        let mut properties = vault.read_properties(&path("C.typ")).await.unwrap().into_properties();
        properties.set("title", rocky_core::Value::String("Sea".to_owned()));
        vault.write_properties(&path("C.typ"), &properties).await.unwrap();
        assert_eq!(stored(&storage, "C.typ").await, "\u{feff}/*---\ntitle: Sea\n---*/\nText");
    }

    async fn a_note_that_moves_to_have_children_keeps_its_mark() {
        let (mut vault, storage) = vault(&[
            ("Hub.typ", "\u{feff}/*---\nparents: [./Plain]\n---*/\n"),
            ("Plain.typ", ""),
        ])
        .await;

        vault.create_child_note(&path("Hub.typ"), "Garden").await.unwrap();

        assert_eq!(
            stored(&storage, "Hub/Hub.typ").await,
            "\u{feff}/*---\nparents: [Plain]\n---*/\n"
        );
    }
}

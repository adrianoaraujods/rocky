//! Properties (ADR-0020) through the `rocky-core` public API against the
//! in-memory storage backend. Every test runs natively and on wasm32.

mod support;

use rocky_core::{Error, MemoryStorage, NoteHeader, Properties, Value, Vault, VaultPath};
use support::async_test;

fn path(path: &str) -> VaultPath {
    VaultPath::new(path).unwrap()
}

async fn vault(files: &[(&str, &str)]) -> Vault<MemoryStorage> {
    Vault::open(MemoryStorage::with_files(
        files.iter().map(|(path, text)| (*path, text.as_bytes())),
    ))
    .await
    .unwrap()
}

async_test! {
    async fn a_header_splits_into_reserved_properties_and_attributes() {
        let vault = vault(&[(
            "Tips.typ",
            "/*---\ntitle: \"C# tips\"\naliases: [csharp]\ntags: [work, dotnet]\nparents: [Languages]\ncssclasses: [wide]\nstatus: draft\nrating: 4\n---*/\n= Tips\n",
        )])
        .await;

        let header = vault.read_properties(&path("Tips.typ")).await.unwrap();
        let properties = header.properties();

        assert_eq!(header.error(), None);
        assert_eq!(properties.title(), Some("C# tips"));
        assert_eq!(properties.aliases(), ["csharp"]);
        assert_eq!(properties.tags(), ["work", "dotnet"]);
        assert_eq!(properties.parents(), ["Languages"]);
        assert_eq!(properties.cssclasses(), ["wide"]);
        assert_eq!(
            properties.attributes().collect::<Vec<_>>(),
            [
                ("status", &Value::String("draft".into())),
                ("rating", &Value::Integer(4)),
            ]
        );
    }

    async fn the_title_property_is_the_display_title_else_the_note_name() {
        let vault = vault(&[
            ("Work/Tips.typ", "/*---\ntitle: C# tips\n---*/\n= Tips\n"),
            ("Work/Ideas.typ", "= Ideas\n"),
            ("Work/Plain.typ", "/*---\ntags: [x]\n---*/\n"),
        ])
        .await;

        assert_eq!(vault.title(&path("Work/Tips.typ")).await.unwrap(), "C# tips");
        assert_eq!(vault.title(&path("Work/Ideas.typ")).await.unwrap(), "Ideas");
        assert_eq!(vault.title(&path("Work/Plain.typ")).await.unwrap(), "Plain");
    }

    async fn invalid_yaml_is_reported_where_it_is_and_the_note_still_reads() {
        let text = "/*---\ntitle: Ideas\ntags: [work\n---*/\n= Ideas\n";
        let vault = vault(&[("Ideas.typ", text)]).await;

        let header = vault.read_properties(&path("Ideas.typ")).await.unwrap();
        let error = header.error().expect("an error");

        assert!(!error.message.is_empty());
        let yaml = 6..text.find("---*/").unwrap();
        assert!(yaml.start <= error.range.start && error.range.end <= yaml.end, "{error:?}");
        assert_eq!(header.range(), Some(0..text.find("---*/").unwrap() + 5));
        assert_eq!(vault.read_note(&path("Ideas.typ")).await.unwrap(), text);
        assert_eq!(vault.title(&path("Ideas.typ")).await.unwrap(), "Ideas");
    }

    async fn reserved_properties_of_the_wrong_kind_are_reported_on_their_line() {
        let text = "/*---\ntitle: [a, b]\ntags: work\n---*/\n";
        let header = NoteHeader::parse(text);

        let error = header.error().expect("an error");
        assert_eq!(&text[error.range.clone()], "title: [a, b]");
        assert_eq!(header.properties().title(), None);
        // A single tag is a list of one.
        assert_eq!(header.properties().tags(), ["work"]);
    }

    async fn a_header_that_is_not_keys_and_values_is_reported() {
        let header = NoteHeader::parse("/*---\n- a\n- b\n---*/\n");
        assert!(header.error().is_some());
        assert!(header.properties().is_empty());
    }

    async fn comment_delimiters_inside_the_header_are_reported() {
        for (text, delimiter) in [
            ("/*---\nglob: src/*.typ\n---*/\n", "/*"),
            ("/*---\nnote: a */ b\n---*/\n", "*/"),
        ] {
            let header = NoteHeader::parse(text);
            let error = header.error().expect("an error");
            assert_eq!(&text[error.range.clone()], delimiter);
        }
    }

    async fn an_unclosed_header_is_reported_and_reads_as_no_properties() {
        let header = NoteHeader::parse("/*---\ntitle: Ideas\n= Ideas\n");
        assert_eq!(header.error().map(|error| error.range.clone()), Some(0..5));
        assert_eq!(header.range(), None);
        assert!(header.properties().is_empty());
    }

    async fn text_without_a_header_has_no_properties() {
        for text in ["", "= Ideas", "/* a comment */\n= Ideas", " /*---\na: 1\n---*/"] {
            let header = NoteHeader::parse(text);
            assert_eq!(header, NoteHeader::default(), "{text:?}");
        }
    }

    async fn edited_properties_are_written_back_as_yaml_in_the_header() {
        let body = "= Tips\n\nUse `var`.\n";
        let mut vault = vault(&[(
            "Tips.typ",
            &format!("/*---\ntitle: Tips\ntags: [work]\nstatus: draft\n---*/\n{body}"),
        )])
        .await;
        let tips = path("Tips.typ");

        let mut properties = vault.read_properties(&tips).await.unwrap().into_properties();
        properties.set("title", Value::String("C# tips: \"var\" & #hash".into()));
        properties.set("tags", Value::List(vec![Value::String("work".into()), Value::String("dotnet".into())]));
        properties.remove("status");
        properties.set("rating", Value::Integer(5));
        vault.write_properties(&tips, &properties).await.unwrap();

        let text = vault.read_note(&tips).await.unwrap();
        assert!(text.starts_with("/*---\n"), "{text}");
        assert!(text.ends_with(&format!("---*/\n{body}")), "{text}");
        assert_compiles_as_plain_typst(&text);
        let header = vault.read_properties(&tips).await.unwrap();
        assert_eq!(header.error(), None);
        assert_eq!(header.properties(), &properties);
        assert_eq!(vault.title(&tips).await.unwrap(), "C# tips: \"var\" & #hash");
    }

    async fn properties_written_to_a_note_without_a_header_add_one_on_top() {
        let mut vault = vault(&[("Ideas.typ", "= Ideas\n")]).await;
        let ideas = path("Ideas.typ");

        let properties = Properties::from_entries([("title".to_owned(), Value::String("Big ideas".into()))]);
        vault.write_properties(&ideas, &properties).await.unwrap();

        assert_eq!(
            vault.read_note(&ideas).await.unwrap(),
            "/*---\ntitle: Big ideas\n---*/\n= Ideas\n"
        );
    }

    async fn writing_no_properties_removes_the_header() {
        let mut vault = vault(&[("Ideas.typ", "/*---\ntitle: Ideas\n---*/\n= Ideas\n")]).await;
        let ideas = path("Ideas.typ");

        vault.write_properties(&ideas, &Properties::default()).await.unwrap();

        assert_eq!(vault.read_note(&ideas).await.unwrap(), "= Ideas\n");
    }

    async fn properties_that_would_break_the_typst_comment_are_refused() {
        let mut vault = vault(&[("Ideas.typ", "= Ideas\n")]).await;
        let ideas = path("Ideas.typ");

        for value in ["a */ b", "src/*.typ"] {
            let properties = Properties::from_entries([("glob".to_owned(), Value::String(value.into()))]);
            let error = vault.write_properties(&ideas, &properties).await.unwrap_err();
            assert!(matches!(error, Error::InvalidProperties(_)), "{error:?}");
        }
        assert_eq!(vault.read_note(&ideas).await.unwrap(), "= Ideas\n");
    }

    async fn properties_are_not_written_over_an_unclosed_header() {
        let text = "/*---\ntitle: Ideas\n= Ideas\n";
        let mut vault = vault(&[("Ideas.typ", text)]).await;
        let ideas = path("Ideas.typ");

        let error = vault.write_properties(&ideas, &Properties::default()).await.unwrap_err();
        assert!(matches!(error, Error::InvalidProperties(_)), "{error:?}");
        assert_eq!(vault.read_note(&ideas).await.unwrap(), text);
    }
}

/// The text parses as Typst without errors, its header a single comment.
fn assert_compiles_as_plain_typst(text: &str) {
    let root = typst_syntax::parse(text);
    let (errors, _) = root.errors_and_warnings();
    assert!(errors.is_empty(), "{errors:?}");
    let first = root.children().next().expect("a first node");
    assert_eq!(first.kind(), typst_syntax::SyntaxKind::BlockComment);
    assert!(text[..first.len()].ends_with("---*/"), "{first:?}");
}

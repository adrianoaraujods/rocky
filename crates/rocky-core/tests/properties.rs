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
        assert_eq!(properties.cssclasses(), ["wide"]);
        assert_eq!(
            properties.attributes().collect::<Vec<_>>(),
            [
                ("parents", &Value::List(vec![Value::String("Languages".into())])),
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

/// Edits to a header that already has properties change only what was edited
/// (issue: the panel dropped the YAML's comments), in both kinds of note.
mod in_place {
    use rocky_core::{Error, HeaderFormat, NoteHeader, Properties, Value};

    fn text(value: &str) -> Value {
        Value::String(value.into())
    }

    fn list(items: &[&str]) -> Value {
        Value::List(items.iter().map(|item| text(item)).collect())
    }

    fn write(
        yaml: &str,
        (open, close, format): (&str, &str, HeaderFormat),
        eol: &str,
        edit: impl Fn(&mut Properties),
    ) -> Result<String, Error> {
        let note = format!("{open}\n{yaml}{close}\nBody\n").replace('\n', eol);
        let mut properties = NoteHeader::parse_as(&note, format).into_properties();
        edit(&mut properties);
        let written = properties.write_as(&note, format)?;
        let read = NoteHeader::parse_as(&written, format);
        assert_eq!(
            read.properties().entries().count(),
            properties.entries().count()
        );
        assert!(
            read.properties()
                .entries()
                .map(|(key, _)| key)
                .eq(properties.entries().map(|(key, _)| key)),
            "the order in {written}"
        );
        for (key, value) in properties.entries() {
            assert_eq!(
                read.properties().get(key),
                Some(value),
                "{key} in {written}"
            );
        }
        Ok(written)
    }

    const FORMATS: [(&str, &str, HeaderFormat); 3] = [
        ("/*---", "---*/", HeaderFormat::Typst),
        ("---", "---", HeaderFormat::Markdown),
        ("---  ", "... ", HeaderFormat::Markdown),
    ];

    /// `edit` on a header of `before` leaves `after`, whatever holds it.
    #[track_caller]
    fn check(before: &str, edit: impl Fn(&mut Properties), after: &str) {
        for note in FORMATS {
            for eol in ["\n", "\r\n"] {
                assert_eq!(
                    write(before, note, eol, &edit).unwrap(),
                    format!("{}\n{after}{}\nBody\n", note.0, note.1).replace('\n', eol),
                );
            }
        }
    }

    const YAML: &str = "\
# About this note
title: \"C# tips\"   # shown in the tree
tags: [work,  'dot net']

# Set by hand
date:   2026-01-05
rating: 4.0
nested: {b: 1, a: [x]} # odd order
notes: |
  # not a comment
  two
# last words
";

    #[test]
    fn writing_what_was_read_changes_nothing() {
        check(YAML, |_| {}, YAML);
    }

    #[test]
    fn a_changed_value_leaves_every_other_entry_and_comment_as_it_was() {
        check(
            YAML,
            |p| p.set("title", text("Tips")),
            &YAML.replace("\"C# tips\"", "Tips"),
        );
        check(
            YAML,
            |p| p.set("notes", text("short")),
            &YAML.replace("|\n  # not a comment\n  two", "short"),
        );
        check(
            "a: # to do\nb:\nc: 1\n",
            |p| {
                p.set("a", text("x"));
                p.set("b", text("z"));
            },
            "a: x # to do\nb: z\nc: 1\n",
        );
    }

    #[test]
    fn a_new_property_goes_last() {
        check(
            YAML,
            |p| p.set("status", text("draft")),
            &format!("{YAML}status: draft\n"),
        );
        check(
            "#only this\n",
            |p| p.set("a", text("b")),
            "#only this\na: b\n",
        );
        check("", |p| p.set("a", text("b")), "a: b\n");
        check(
            "  a: 1\n",
            |p| p.set("tags", list(&["x"])),
            "  a: 1\n  tags:\n  - x\n",
        );
    }

    #[test]
    fn a_removed_property_leaves_its_comments() {
        check(
            YAML,
            |p| {
                p.remove("title");
                p.remove("notes");
            },
            &YAML
                .replace("title: \"C# tips\"   ", "")
                .replace("notes: |\n  # not a comment\n  two\n", ""),
        );
        check(
            "tags: # mine\n  - a # why\n  # b\n  - c\nx: 1\n",
            |p| {
                p.remove("tags");
            },
            "# mine\n# why\n# b\nx: 1\n",
        );
        check(
            "a: 1 #keep\n",
            |p| {
                p.remove("a");
            },
            "#keep\n",
        );
    }

    /// In Markdown they could be a heading between two rules (`markdown_notes.rs`).
    #[test]
    fn a_typst_header_of_comments_alone_needs_no_mark() {
        let left = write("a: 1 # keep\n", FORMATS[0], "\n", |p| {
            p.remove("a");
        })
        .unwrap();
        assert_eq!(left, "/*---\n# keep\n---*/\nBody\n");
        let mut one = Properties::default();
        one.set("a", text("b"));
        assert_eq!(
            one.write_to(&left).unwrap(),
            "/*---\n# keep\na: b\n---*/\nBody\n"
        );
    }

    #[test]
    fn a_changed_list_keeps_its_style_and_its_items() {
        let block = "tags: # mine\n  - one # first\n  # about two\n  - 'two'\n  - three\nx: 1\n";
        check(
            block,
            |p| p.set("tags", list(&["one", "two", "three", "four"])),
            &block.replace("- three\n", "- three\n  - four\n"),
        );
        check(
            block,
            |p| p.set("tags", list(&["zero", "one", "2", "three"])),
            &block
                .replace("  - one", "  - zero\n  - one")
                .replace("'two'", "\"2\""),
        );
        check(
            block,
            |p| p.set("tags", list(&["two", "three"])),
            &block.replace("- one # first", "# first"),
        );
        check(
            block,
            |p| p.set("tags", list(&[])),
            "# mine\n# first\n# about two\ntags: []\nx: 1\n",
        );
        check(
            "tags:\n- a\n- b\n",
            |p| p.set("tags", list(&["b"])),
            "tags:\n- b\n",
        );

        let flow = "tags: [one,  'two', three] # mine\n";
        check(
            flow,
            |p| p.set("tags", list(&["one", "two", "three", "a, b"])),
            "tags: [one,  'two', three,  \"a, b\"] # mine\n",
        );
        check(
            flow,
            |p| p.set("tags", list(&["two", "three"])),
            "tags: ['two', three] # mine\n",
        );
        check(flow, |p| p.set("tags", list(&[])), "tags: [] # mine\n");
        check(
            "tags: []\n",
            |p| p.set("tags", list(&["a", "b"])),
            "tags: [a, b]\n",
        );
        check(
            "tags: [\n  a, # first\n  b\n]\n",
            |p| p.set("tags", list(&["a"])),
            "# first\ntags:\n- a\n",
        );
    }

    #[test]
    fn a_value_of_several_lines_does_not_swallow_the_comment_beside_it() {
        check(
            "a: 1 # why\nb: 2\n",
            |p| p.set("a", list(&["x", "z"])),
            "# why\na:\n- x\n- z\nb: 2\n",
        );
        let written = write("a: x # why\nb: 2\n", FORMATS[1], "\n", |p| {
            p.set("a", text("one\ntwo"));
        })
        .unwrap();
        assert!(written.starts_with("---\n# why\na: "), "{written}");
    }

    /// The panel hands back every value as JavaScript holds it.
    #[test]
    fn a_number_the_panel_cannot_hold_exactly_is_not_rewritten() {
        let yaml = "id: 9007199254740993\nrating: 4.0\ntitle: A # x\n";
        let note = format!("---\n{yaml}---\n");
        let written = Properties::from_entries([
            ("id".into(), Value::Integer(9_007_199_254_740_992)),
            ("rating".into(), Value::Integer(4)),
            ("title".into(), text("B")),
        ])
        .write_as(&note, HeaderFormat::Markdown)
        .unwrap();
        assert_eq!(written, note.replace("title: A", "title: B"));
    }

    #[test]
    fn plain_values_keep_the_way_they_are_written() {
        let yaml = "tags:\n  - a\n# keep\nphone: +5531\nzip: 01234\nversion: 1.10\ndate: 2024-01-02\nyes: on\nempty:\n";
        check(
            yaml,
            |p| p.set("tags", list(&["b"])),
            &yaml.replace("- a", "- b"),
        );
    }

    #[test]
    fn an_empty_reserved_property_is_nothing_yet_and_can_be_filled() {
        let yaml = "title:\naliases:\ntags: # none\n";
        let header = NoteHeader::parse(&format!("/*---\n{yaml}---*/\n"));
        assert_eq!(header.error(), None);
        assert_eq!(header.properties().title(), None);
        assert!(header.properties().aliases().is_empty());
        check(
            yaml,
            |p| p.set("aliases", list(&["a"])),
            "title:\naliases:\n- a\ntags: # none\n",
        );
    }

    #[test]
    fn a_changed_date_keeps_its_quotes_or_goes_without() {
        let yaml = "a: 2026-12-24 # plain\nb: '2026-12-24'\nc: \"2026-12-24T14:30\" # c\nd: 2026-12-24T14:30:15\n";
        check(
            yaml,
            |p| {
                p.set("a", text("2027-01-02"));
                p.set("b", text("2027-01-02T08:00"));
                p.set("c", text("2027-01-02"));
                p.set("d", text("2027-01-02T14:30:15"));
            },
            "a: 2027-01-02 # plain\nb: '2027-01-02T08:00'\nc: \"2027-01-02\" # c\nd: 2027-01-02T14:30:15\n",
        );
        check(
            yaml,
            |p| {
                p.set("a", Value::Null);
                p.set("c", Value::Null);
            },
            "a: # plain\nb: '2026-12-24'\nc: # c\nd: 2026-12-24T14:30:15\n",
        );
        check(
            "a: 1\n",
            |p| p.set("due", text("2026-12-24T14:30")),
            "a: 1\ndue: 2026-12-24T14:30\n",
        );
        for yaml in ["a: !!str 2026-12-24\n", "a: &d 2026-12-24\n"] {
            for note in FORMATS {
                let cleared = write(yaml, note, "\n", |p| p.set("a", Value::Null));
                let kept = yaml.trim_end().trim_end_matches("2026-12-24");
                assert!(cleared.map_or(true, |text| text.contains(kept)));
            }
        }
    }

    /// JavaScript lists an object's number-like keys first, in order.
    #[test]
    fn a_nested_mapping_in_another_order_is_not_rewritten() {
        let note = "---\ntitle: A\nyears:\n  2025: 4 # best\n  2024: 5\n---\n";
        let written = Properties::from_entries([
            ("title".into(), text("B")),
            (
                "years".into(),
                Value::Map(vec![
                    ("2024".into(), Value::Integer(5)),
                    ("2025".into(), Value::Integer(4)),
                ]),
            ),
        ])
        .write_as(note, HeaderFormat::Markdown)
        .unwrap();
        assert_eq!(written, note.replace("title: A", "title: B"));
    }

    #[test]
    fn a_list_with_an_empty_item_can_be_edited() {
        let yaml = "# mine\ntags:\n-\nx: 1\n";
        check(
            yaml,
            |p| p.set("tags", list(&["a"])),
            "# mine\ntags:\n- a\nx: 1\n",
        );
        check(
            yaml,
            |p| {
                p.remove("tags");
            },
            "# mine\nx: 1\n",
        );
    }

    #[test]
    fn a_header_that_cannot_be_edited_in_place_is_rewritten_or_refused_never_cut() {
        // Nothing but its layout is lost.
        check(
            "{a: 1, b: 2}\n",
            |p| p.set("a", Value::Integer(3)),
            "a: 3\nb: 2\n",
        );
        // An anchor another entry uses, and an unreadable header.
        for yaml in [
            "a: &x 1 # why\nb: *x\n",
            "{a: 1, # why\nb: 2}\n",
            "a: [1\n",
            "- a\n",
        ] {
            for note in FORMATS {
                let result = write(yaml, note, "\n", |p| p.set("a", Value::Integer(3)));
                assert!(
                    matches!(result, Err(Error::InvalidProperties(_))),
                    "{yaml}: {result:?}"
                );
            }
        }
        // The entry that uses the anchor can still be changed.
        check(
            "a: &x 1 # why\nb: *x\n",
            |p| p.set("b", Value::Integer(3)),
            "a: &x 1 # why\nb: 3\n",
        );
    }

    /// Puts the property `key` before `next`, or last.
    fn place(properties: &mut Properties, key: &str, next: Option<&str>) {
        let mut entries: Vec<(String, Value)> = properties
            .entries()
            .map(|(key, value)| (key.to_owned(), value.clone()))
            .collect();
        let from = entries.iter().position(|(name, _)| name == key).unwrap();
        let moved = entries.remove(from);
        let to = next.map_or(entries.len(), |next| {
            entries.iter().position(|(name, _)| name == next).unwrap()
        });
        entries.insert(to, moved);
        *properties = Properties::from_entries(entries);
    }

    #[track_caller]
    fn check_move(before: &str, key: &str, next: Option<&str>, after: &str) {
        check(before, |p| place(p, key, next), after);
    }

    #[test]
    fn a_moved_property_takes_its_text_and_its_comments_along() {
        const DATE: &str = "# Set by hand\ndate:   2026-01-05\n";
        check_move(
            YAML,
            "date",
            Some("title"),
            &YAML
                .replace(DATE, "")
                .replace("# About", &format!("{DATE}# About")),
        );
        check_move(
            YAML,
            "date",
            None,
            &YAML
                .replace(DATE, "")
                .replace("# last", &format!("{DATE}# last")),
        );
        const NOTES: &str = "notes: |\n  # not a comment\n  two\n";
        check_move(
            YAML,
            "notes",
            Some("tags"),
            &YAML
                .replace(NOTES, "")
                .replace("tags:", &format!("{NOTES}tags:")),
        );
        // What is indented below a property is its own, as a list's items are.
        check_move(
            "a:\n  # why\n  - 1 # one\n  # - 2\n# of b\nb: x\n",
            "b",
            Some("a"),
            "# of b\nb: x\na:\n  # why\n  - 1 # one\n  # - 2\n",
        );
        check_move(
            "a:\n- 1\n- 2\nb:\nc: 3\n",
            "a",
            None,
            "b:\nc: 3\na:\n- 1\n- 2\n",
        );
    }

    #[test]
    fn comments_and_blank_lines_on_their_own_stay_when_a_property_moves() {
        check_move(
            "# This note\n\na: 1\nb: 2\n\n# Dates\n\nc: 3\nd: 4\n\n# end\n",
            "a",
            None,
            "# This note\n\nb: 2\n\n# Dates\n\nc: 3\nd: 4\na: 1\n\n# end\n",
        );
        // These blank lines are part of the text.
        check_move(
            "a: |+\n  x\n\n\nb: 2\nc: 3\n",
            "a",
            None,
            "b: 2\nc: 3\na: |+\n  x\n\n\n",
        );
        check_move(
            "a: |+\n  x\n\n\nb: 2\nc: 3\n",
            "c",
            Some("a"),
            "c: 3\na: |+\n  x\n\n\nb: 2\n",
        );
    }

    #[test]
    fn a_property_can_move_and_others_change_in_one_write() {
        check(
            "a: 1 # one\nb: 'x'\nc: 3\n",
            |p| {
                place(p, "c", Some("a"));
                p.set("b", text("z"));
                p.set("d", Value::Bool(true));
                p.remove("a");
            },
            "c: 3\n# one\nb: z\nd: true\n",
        );
    }

    #[test]
    fn a_move_that_would_change_what_the_header_says_is_refused() {
        for (yaml, key, next) in [
            // The anchor would come after its use, or another one between them.
            ("a: &x 1\nb: *x\n", "a", None),
            ("a: &x 1\nb: *x\nc: &x 2\n", "c", Some("b")),
            // It would have to be written anew.
            ("{a: 1, b: 2}\n", "b", Some("a")),
            ("? a\n: 1\nb: 2\n", "b", Some("a")),
        ] {
            for note in FORMATS {
                let result = write(yaml, note, "\n", |p| place(p, key, next));
                assert!(
                    matches!(result, Err(Error::InvalidProperties(_))),
                    "{yaml}: {result:?}"
                );
            }
        }
        // One that no use depends on moves.
        check_move(
            "a: &x 1\nb: *x\nc: 3\n",
            "b",
            None,
            "a: &x 1\nc: 3\nb: *x\n",
        );
    }
}

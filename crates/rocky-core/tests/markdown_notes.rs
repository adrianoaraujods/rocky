//! Seam 1 (spec #76, issue #96): Markdown notes in the vault, through the
//! `rocky-core` public API against the in-memory storage backend. Every test
//! runs natively and on wasm32. The Markdown plugin is off by default; a
//! vault turns it on with `enabledPlugins` (ADR-0029, ADR-0031).

mod support;

use rocky_core::{DocumentType, Error, MemoryStorage, NodeKind, TreeNode, Vault, VaultPath};
use support::async_test;

fn path(path: &str) -> VaultPath {
    VaultPath::new(path).unwrap()
}

const ON: &str = r#"{ "enabledPlugins": ["image", "code", "markdown"] }"#;

fn storage(files: &[(&str, &str)]) -> MemoryStorage {
    MemoryStorage::with_files(files.iter().map(|(path, text)| (*path, text.as_bytes())))
}

/// A vault whose Markdown plugin is on, holding `files`.
fn with_plugin(files: &[(&str, &str)]) -> MemoryStorage {
    let mut all = vec![(".rocky/settings.json", ON)];
    all.extend_from_slice(files);
    storage(&all)
}

fn find<'a>(node: &'a TreeNode, path: &VaultPath) -> &'a TreeNode {
    fn maybe<'a>(node: &'a TreeNode, path: &VaultPath) -> Option<&'a TreeNode> {
        if node.path == *path {
            return Some(node);
        }
        node.children.iter().find_map(|child| maybe(child, path))
    }
    maybe(node, path).unwrap_or_else(|| panic!("missing tree node {path}"))
}

async_test! {
    async fn with_the_plugin_on_md_files_are_notes() {
        let vault = Vault::open(with_plugin(&[("Ideas.md", "# Ideas"), ("Plan.typ", "= Plan")]))
            .await
            .unwrap();

        assert_eq!(vault.document_type(&path("Ideas.md")), Some(&DocumentType::new("markdown")));
        assert_eq!(find(&vault.tree(), &path("Ideas.md")).kind, NodeKind::Note);
        assert_eq!(vault.read_note(&path("Ideas.md")).await.unwrap(), "# Ideas");
    }

    async fn with_the_plugin_off_md_files_are_unregistered_files() {
        let vault = Vault::open(storage(&[("Ideas.md", "# Ideas")])).await.unwrap();

        assert_eq!(vault.document_type(&path("Ideas.md")), None);
        assert_eq!(find(&vault.tree(), &path("Ideas.md")).kind, NodeKind::File);
    }

    async fn turning_the_plugin_on_or_off_reindexes_md_files() {
        let mut vault = Vault::open(storage(&[("Ideas.md", "# Ideas")])).await.unwrap();
        let mut settings = vault.settings().clone();

        settings.enabled_plugins.push("markdown".to_owned());
        vault.write_settings(settings.clone()).await.unwrap();
        assert_eq!(find(&vault.tree(), &path("Ideas.md")).kind, NodeKind::Note);

        settings.enabled_plugins.retain(|id| id != "markdown");
        vault.write_settings(settings).await.unwrap();
        assert_eq!(find(&vault.tree(), &path("Ideas.md")).kind, NodeKind::File);
    }

    async fn a_md_note_beside_a_typ_note_with_the_same_name_is_a_collision() {
        let vault = Vault::open(with_plugin(&[("Ideas.md", ""), ("Ideas.typ", "")]))
            .await
            .unwrap();
        let tree = vault.tree();

        assert_eq!(find(&tree, &path("Ideas.md")).same_name, [path("Ideas.typ")]);
        assert_eq!(find(&tree, &path("Ideas.typ")).same_name, [path("Ideas.md")]);
    }
}

mod properties {
    use rocky_core::{HeaderFormat, NoteHeader, Properties, Value};

    const NOTE: &str =
        "---\ntitle: Big Ideas\naliases:\n  - Thoughts\ntags: [a, b]\nowner: Ana\n---\n# Body\n";

    #[test]
    fn frontmatter_between_dashes_is_the_markdown_header() {
        let header = NoteHeader::parse_as(NOTE, HeaderFormat::Markdown);
        let properties = header.properties();

        assert!(header.error().is_none());
        assert_eq!(properties.title(), Some("Big Ideas"));
        assert_eq!(properties.aliases(), ["Thoughts"]);
        assert_eq!(properties.tags(), ["a", "b"]);
        assert_eq!(properties.attributes().count(), 1);
        // The header covers both `---` lines and nothing after them.
        assert_eq!(
            &NOTE[header.range().unwrap()],
            "---\ntitle: Big Ideas\naliases:\n  - Thoughts\ntags: [a, b]\nowner: Ana\n---"
        );
    }

    #[test]
    fn a_closing_line_of_three_dots_closes_it_too() {
        let header = NoteHeader::parse_as("---\ntitle: A\n...\nbody", HeaderFormat::Markdown);
        assert_eq!(header.properties().title(), Some("A"));
        assert!(header.error().is_none());
    }

    #[test]
    fn dashes_that_do_not_start_the_first_line_are_not_a_header() {
        let header = NoteHeader::parse_as("\n---\ntitle: A\n---\n", HeaderFormat::Markdown);
        assert!(header.properties().is_empty());
        assert!(header.range().is_none());
        assert!(header.error().is_none());
    }

    #[test]
    fn a_typst_header_is_not_markdown_frontmatter_and_the_reverse() {
        let typst = "/*---\ntitle: A\n---*/\nbody";
        assert!(
            NoteHeader::parse_as(typst, HeaderFormat::Markdown)
                .properties()
                .is_empty()
        );
        assert!(
            NoteHeader::parse_as(NOTE, HeaderFormat::Typst)
                .properties()
                .is_empty()
        );
        assert_eq!(NoteHeader::parse(typst).properties().title(), Some("A"));
    }

    #[test]
    fn frontmatter_never_closed_is_an_error_but_the_note_still_reads() {
        let header = NoteHeader::parse_as("---\ntitle: A\nbody", HeaderFormat::Markdown);
        assert!(header.error().unwrap().message.contains("never closed"));
    }

    #[test]
    fn a_reserved_property_of_the_wrong_type_is_an_error() {
        let header = NoteHeader::parse_as("---\ntags: 4\n---\n", HeaderFormat::Markdown);
        assert!(header.error().unwrap().message.contains("tags"));
    }

    #[test]
    fn comment_delimiters_are_fine_in_markdown_frontmatter() {
        let header = NoteHeader::parse_as("---\nnote: a /* b */ c\n---\n", HeaderFormat::Markdown);
        assert!(header.error().is_none());
    }

    #[test]
    fn writing_properties_adds_replaces_and_removes_the_frontmatter() {
        let mut properties = Properties::default();
        properties.set("title", Value::String("Hi".into()));

        let added = properties
            .write_as("# Body\n", HeaderFormat::Markdown)
            .unwrap();
        assert_eq!(added, "---\ntitle: Hi\n---\n# Body\n");

        properties.set("tags", Value::List(vec![Value::String("x".into())]));
        let replaced = properties.write_as(NOTE, HeaderFormat::Markdown).unwrap();
        assert!(replaced.starts_with("---\ntitle: Hi\ntags: [x]\n---\n# Body"));
        assert!(replaced.ends_with("# Body\n"));

        let removed = Properties::default()
            .write_as(&added, HeaderFormat::Markdown)
            .unwrap();
        assert_eq!(removed, "# Body\n");
    }

    /// The live preview reads the same cases (`frontmatter.test.ts`).
    #[test]
    fn headings_between_two_rules_are_not_frontmatter() {
        let cases: Vec<(String, usize)> =
            serde_json::from_str(include_str!("support/frontmatter.json")).unwrap();
        for (text, length) in cases {
            let header = NoteHeader::parse_as(&text, HeaderFormat::Markdown);
            let end = header.range().map_or(0, |range| {
                let rest = &text[range.end..];
                range.end + rest.find('\n').map_or(rest.len(), |at| at + 1)
            });
            assert_eq!(end, length, "{text:?}");
            // Only what is never closed is an error.
            assert_eq!(header.error().is_some(), text.ends_with("Title\nBody\n"));
        }
    }

    #[test]
    fn properties_go_above_headings_between_two_rules_and_leave_them_when_removed() {
        for eol in ["\n", "\r\n", "\r"] {
            let text = "---\n# Title\n---\nBody\n".replace('\n', eol);
            let mut properties = Properties::default();
            let write = |properties: &Properties, text: &str| {
                properties.write_as(text, HeaderFormat::Markdown).unwrap()
            };
            assert_eq!(write(&properties, &text), text);
            properties.set("a", Value::Integer(1));
            let added = write(&properties, &text);
            assert!(added.starts_with("---"), "{added:?}");
            assert!(added.ends_with(&text), "{added:?}");
            assert_eq!(write(&Properties::default(), &added), text);
        }
    }

    #[test]
    fn comments_left_by_the_last_property_stay_frontmatter() {
        for eol in ["\n", "\r\n"] {
            let lines = |text: &str| text.replace('\n', eol);
            let write = |properties: &Properties, text: &str| {
                properties.write_as(text, HeaderFormat::Markdown).unwrap()
            };
            let none = Properties::default();
            let left = write(
                &none,
                &lines("---\n# About\ntitle: A # shown\n---\n# Body\n"),
            );
            assert_eq!(left, lines("---\n# About\n# shown\n{}\n---\n# Body\n"));
            let header = NoteHeader::parse_as(&left, HeaderFormat::Markdown);
            assert!(header.range().is_some());
            assert!(header.error().is_none());
            assert_eq!(write(&none, &left), left);

            let mut one = Properties::default();
            one.set("a", Value::Integer(1));
            assert_eq!(
                write(&one, &left),
                lines("---\n# About\n# shown\na: 1\n---\n# Body\n")
            );
        }
        // Nothing here could be a heading.
        assert_eq!(
            Properties::default()
                .write_as("---\n#about\na: 1\n---\n", HeaderFormat::Markdown)
                .unwrap(),
            "---\n#about\n---\n"
        );
    }

    #[test]
    fn writing_properties_keeps_a_crlf_note_crlf() {
        let mut properties = Properties::default();
        properties.set("title", Value::String("Hi".into()));

        for text in ["---\r\ntitle: A\r\n---\r\n# Body\r\n", "# Body\r\n"] {
            assert_eq!(
                properties.write_as(text, HeaderFormat::Markdown).unwrap(),
                "---\r\ntitle: Hi\r\n---\r\n# Body\r\n"
            );
        }
        assert_eq!(
            properties.write_to("= Body\r\n").unwrap(),
            "/*---\r\ntitle: Hi\r\n---*/\r\n= Body\r\n"
        );
    }

    #[test]
    fn writing_into_never_closed_frontmatter_is_refused() {
        let mut properties = Properties::default();
        properties.set("title", Value::String("Hi".into()));
        assert!(
            properties
                .write_as("---\ntitle: A\nbody", HeaderFormat::Markdown)
                .is_err()
        );
    }
}

async_test! {
    async fn frontmatter_drives_the_title_aliases_and_parents_of_a_md_note() {
        let vault = Vault::open(with_plugin(&[
            ("Projects/Plan.md", "---\ntitle: The Plan\naliases: [Roadmap]\nparents: [Hub]\n---\n# Plan\n"),
            ("Hub.typ", ""),
            ("Index.typ", "#link(\"Roadmap\")[go]"),
        ]))
        .await
        .unwrap();

        assert_eq!(vault.title(&path("Projects/Plan.md")).await.unwrap(), "The Plan");
        // The alias resolves, and the clone parent shows the note under it.
        assert!(matches!(
            vault.resolve_link(&path("Index.typ"), "Roadmap").resolution,
            rocky_core::Resolution::Resolved(found) if found == path("Projects/Plan.md")
        ));
        let tree = vault.tree();
        let hub = find(&tree, &path("Hub.typ"));
        assert!(hub.children.iter().any(|node| node.path == path("Projects/Plan.md") && node.clone));
    }

    async fn properties_of_a_md_note_are_read_and_written_as_frontmatter() {
        let mut vault = Vault::open(with_plugin(&[("Ideas.md", "# Ideas\n")])).await.unwrap();

        let mut properties = rocky_core::Properties::default();
        properties.set("title", rocky_core::Value::String("Big".into()));
        vault.write_properties(&path("Ideas.md"), &properties).await.unwrap();

        assert_eq!(vault.read_note(&path("Ideas.md")).await.unwrap(), "---\ntitle: Big\n---\n# Ideas\n");
        assert_eq!(vault.title(&path("Ideas.md")).await.unwrap(), "Big");
        let read = vault.read_properties(&path("Ideas.md")).await.unwrap();
        assert_eq!(read.properties().title(), Some("Big"));
    }
}

mod links {
    use rocky_core::{LinkSyntax, extract_markdown_links};

    /// `(target, source text at the range, syntax)` of every link in `text`.
    fn read(text: &str) -> Vec<(String, String, LinkSyntax)> {
        extract_markdown_links(text)
            .into_iter()
            .map(|link| (link.target, text[link.range].to_owned(), link.syntax))
            .collect()
    }

    fn targets(text: &str) -> Vec<String> {
        read(text)
            .into_iter()
            .map(|(target, _, _)| target)
            .collect()
    }

    #[test]
    fn references_respect_exclusions_external_definitions_and_escaped_labels() {
        let text = "%%\n[hidden]: Wrong.md\n%%\n$$\n[math]: Wrong.md\n$$\n[ext]: https://example.com\n[ext]: Wrong.md\n[a\\]b]: <Right.md> \"title\"\n\n[hidden] [math] [ext] [label][a\\]b] [a\\]b]";
        assert_eq!(targets(text), ["Right.md", "Right.md"]);
        for link in extract_markdown_links(text) {
            assert_eq!(&text[link.range], "Right.md");
        }
    }

    /// The sorted `(target, source text at the range)` pairs, for assertions
    /// that do not depend on the order links were found in.
    fn found(text: &str) -> Vec<(String, String)> {
        let mut found: Vec<_> = extract_markdown_links(text)
            .into_iter()
            .map(|link| (link.target, text[link.range].to_owned()))
            .collect();
        found.sort();
        found
    }

    #[test]
    fn escaped_brackets_in_labels_match_by_their_unescaped_text_in_every_reference_form() {
        let text = "[a\\]b]: Right.md\n[c\\[d]: Other.md\n[Foo   Bar]: Third.md\n\n[x][a\\]b] [a\\]b][] [c\\[d] [A\\]B] [foo bar] [a]b] [a\\]";
        assert_eq!(
            targets(text),
            ["Right.md", "Right.md", "Other.md", "Right.md", "Third.md"]
        );
        for link in extract_markdown_links(text) {
            assert!(matches!(
                &text[link.range],
                "Right.md" | "Other.md" | "Third.md"
            ));
        }
    }

    #[test]
    fn nested_brackets_in_link_text_do_not_hide_or_invent_links() {
        // Balanced brackets inside inline link text, an image inside a link, and a
        // wikilink inside link text all keep every destination.
        assert_eq!(
            found("[a [b] c](Ideas.md)"),
            [("Ideas.md".to_owned(), "Ideas.md".to_owned())]
        );
        assert_eq!(
            found("[![pic](Pic.png)](Ideas.md)"),
            [
                ("Ideas.md".to_owned(), "Ideas.md".to_owned()),
                ("Pic.png".to_owned(), "Pic.png".to_owned()),
            ]
        );
        assert_eq!(
            found("[see [[Ideas#Top|x]]](Other.md)"),
            [
                ("Ideas#Top".to_owned(), "Ideas#Top".to_owned()),
                ("Other.md".to_owned(), "Other.md".to_owned()),
            ]
        );
        // An unclosed outer bracket leaves the inner link alone.
        assert_eq!(targets("[a [b](Ideas.md)"), ["Ideas.md"]);
        // Nested brackets are text when nothing follows them.
        assert!(targets("[a [b] c] [d]").is_empty());
    }

    #[test]
    fn nested_brackets_in_reference_text_resolve_through_the_outer_label() {
        let text = "[outer [inner] text][ref] [x [y]][]\n\n[ref]: Right.md\n[x [y]]: Wrong.md\n\n[inner]: Wrong2.md\n";
        // `[inner]` is itself a shortcut reference, so Wrong2.md is a link too; the
        // outer `[x [y]][]` has no valid label and `[x [y]]: …` defines nothing.
        assert_eq!(
            found(text),
            [
                ("Right.md".to_owned(), "Right.md".to_owned()),
                ("Wrong2.md".to_owned(), "Wrong2.md".to_owned()),
            ]
        );
    }

    #[test]
    fn a_label_with_an_unescaped_bracket_defines_nothing() {
        let text = "[a [b]: Wrong.md\n[c]d]: Wrong.md\n\n[b] [a [b] [c]d] [c]";
        assert!(targets(text).is_empty());
    }

    /// The live preview reads the same cases (`markdown-maths.test.ts`).
    #[test]
    fn links_beside_math_are_the_ones_the_preview_shows() {
        let cases: Vec<(String, Vec<String>)> =
            serde_json::from_str(include_str!("support/maths-links.json")).unwrap();
        let wrong: Vec<_> = cases
            .iter()
            .map(|(text, links)| (text, links, targets(text)))
            .filter(|(_, links, found)| *links != found)
            .collect();
        assert!(wrong.is_empty(), "text, links, found: {wrong:#?}");
    }

    /// The live preview reads the same cases (`markdown-html.test.ts`).
    #[test]
    fn links_in_html_are_the_ones_the_preview_shows() {
        let cases: Vec<(String, Vec<String>)> =
            serde_json::from_str(include_str!("support/html-links.json")).unwrap();
        for (text, links) in cases {
            assert_eq!(targets(&text), links, "{text:?}");
        }
    }

    /// The live preview reads the same cases (`markdown-blocks.test.ts`).
    #[test]
    fn links_in_blocks_are_the_ones_the_preview_shows() {
        let cases: Vec<(String, Vec<String>)> =
            serde_json::from_str(include_str!("support/block-links.json")).unwrap();
        for (text, links) in cases {
            assert_eq!(targets(&text), links, "{text:?}");
            assert_eq!(targets(&text.replace('\n', "\r\n")), links, "{text:?}");
        }
    }

    #[test]
    fn the_range_of_a_link_in_nested_blocks_is_where_it_is_written() {
        let text = "> - <div title=\"[[é]]\">\r\n>   [a][ref] <a\r\n>   href='My%20Note.md#A'>\r\n>   </div>\r\n>\r\n>   [ref]: Ref.md\r\n";
        assert_eq!(
            read(text),
            [
                ("é".into(), "é".into(), LinkSyntax::Wikilink),
                ("Ref.md".into(), "Ref.md".into(), LinkSyntax::Markdown),
                (
                    "./My Note.md#A".into(),
                    "My%20Note.md#A".into(),
                    LinkSyntax::Html
                ),
            ]
        );
    }

    #[test]
    fn links_in_the_html_of_a_table_are_read() {
        let text = "| <!-- [[Ideas]] --> | <img src=\"a.png\" alt=\"[[Alt\\|b]]\"> |\n|---|---|\n| <a href=B.md>c</a> | `<a href=C.md>` |";
        assert_eq!(targets(text), ["Ideas", "./a.png", "Alt", "./B.md"]);
    }

    /// The preview shows it cut in two, but a rename still follows it.
    #[test]
    fn a_wikilink_that_the_bar_of_its_text_cuts_in_a_table_is_read() {
        let text = "| a | b |\n|---|---|\n| [[Ideas|c]] | $5 | [[Plan]] | 6$ |";
        assert_eq!(targets(text), ["Ideas", "Plan"]);
    }

    #[test]
    fn a_heading_between_two_rules_holds_links_and_is_a_heading() {
        let text = "---\n# About [[Ideas]]\n---\n";
        assert_eq!(targets(text), ["Ideas"]);
        assert_eq!(
            rocky_core::extract_markdown_headings(text)[0].text,
            "About Ideas"
        );
    }

    /// The preview gives a table as one thing, so these are not shared.
    #[test]
    fn a_price_in_a_table_ends_with_its_cell() {
        for dollars in ["$", "$$"] {
            let text = format!("a | b\n--|--\n{dollars}5 | [[Ideas]] {dollars}6\n");
            assert_eq!(targets(&text), ["Ideas"], "{text}");
        }
        assert_eq!(
            targets("|a|\n|-|\n|$x \\| [[Hidden]]$ [[Ideas]]|"),
            ["Ideas"]
        );
    }

    #[test]
    fn ordinary_dollars_do_not_suppress_links_but_real_math_still_does() {
        assert_eq!(targets("Price $5; see [[Ideas]]; budget $10"), ["Ideas"]);
        assert_eq!(
            targets("$5 and $10 and [a](Ideas.md) and $ 20 $"),
            ["Ideas.md"]
        );
        assert_eq!(targets("Cost \\$5 [[Ideas]] \\$6"), ["Ideas"]);
        // Inline math holds none, a space after the opener or a digit after the
        // closer makes it prices, and display math holds none across lines.
        assert!(targets("$x [[Hidden]] y$").is_empty());
        assert_eq!(targets("$x [[Hidden]] y$ [[Shown]]"), ["Shown"]);
        assert_eq!(
            targets("$ x $ [[Shown]] $y$5 [[Shown2]]"),
            ["Shown", "Shown2"]
        );
        assert!(targets("$$\n[[Hidden]]\n$$").is_empty());
        assert_eq!(targets("$$\n[[Hidden]]\n$$\n[[Shown]]"), ["Shown"]);
        // As in the preview, math may go on over the lines of a paragraph.
        assert!(targets("$5\n[[Hidden]]\n5$").is_empty());
        // The cells of a table are read one by one.
        assert_eq!(
            targets("| a | b | c |\n|---|---|---|\n| $5 | [[Ideas]] | 6$ |"),
            ["Ideas"]
        );
        assert_eq!(
            targets("Item | Cost\n--- | ---\nA | $5\n[[Ideas]] | 5$"),
            ["Ideas"]
        );
        // Definitions between prices are still definitions.
        assert_eq!(targets("$5 [x] $10\n\n[x]: Ideas.md\n"), ["Ideas.md"]);
    }

    #[test]
    fn a_line_inside_multiline_link_text_is_not_a_definition() {
        let text = "[outer\n[ref]: Ideas.md\n](Other.md)\n\n[ref]";
        assert_eq!(
            found(text),
            [("Other.md".to_owned(), "Other.md".to_owned())]
        );
        // The same line after a blank line is a real definition.
        let text = "[outer\n\n[ref]: Ideas.md\n\n[ref]";
        assert_eq!(
            found(text),
            [("Ideas.md".to_owned(), "Ideas.md".to_owned())]
        );
        // A wikilink or image text spanning lines is no different.
        let text = "![alt\n[ref]: Ideas.md\n](Pic.png)\n\n[ref]";
        assert_eq!(found(text), [("Pic.png".to_owned(), "Pic.png".to_owned())]);
    }

    #[test]
    fn crlf_definitions_resolve_with_ranges_that_exclude_the_line_ending() {
        let text = "[ref]\r\n\r\n[ref]: Ideas.md\r\n";
        assert_eq!(
            read(text),
            [(
                "Ideas.md".to_owned(),
                "Ideas.md".to_owned(),
                LinkSyntax::Markdown
            )]
        );
        let text =
            "[a][ref] [ref][]\r\n\r\n[ref]: <Ideas.md> \"t\"\r\n[b]: Other.md \r\n\r\n[b]\r\n";
        assert_eq!(targets(text), ["Ideas.md", "Ideas.md", "Other.md"]);
        for link in extract_markdown_links(text) {
            assert!(matches!(&text[link.range], "Ideas.md" | "Other.md"));
        }
    }

    #[test]
    fn indented_lines_in_lists_and_paragraphs_are_not_code_but_indented_code_is() {
        // Obsidian nests list items with a tab; four spaces work as well.
        assert_eq!(
            targets("- a\n\t- [[Tab]]\n\t\t- [[Deeper]]"),
            ["Tab", "Deeper"]
        );
        assert_eq!(targets("- a\n    - [[Spaces]]"), ["Spaces"]);
        assert_eq!(
            targets("1. a\n\n    [[Para]]\n\n    - [[Nested]]"),
            ["Para", "Nested"]
        );
        // An indented line continues the paragraph above it.
        assert_eq!(targets("text\n    [[Continued]]"), ["Continued"]);
        // After a blank line (and no list) it is code, blank lines inside included.
        assert!(targets("para\n\n    [[Code]]\n\n    [[More]]").is_empty());
        assert!(targets("    [[Code]]").is_empty());
        assert!(targets("\t[[Code]]\n").is_empty());
        // The list ended with the paragraph after it, so the next one is code.
        assert_eq!(
            targets("- a\n\nplain\n\n    [[Code]]\n\n[[Shown]]"),
            ["Shown"]
        );
        // Windows line endings do not make blank lines non-blank.
        assert!(targets("para\r\n\r\n    [[Code]]\r\n").is_empty());
        assert_eq!(targets("- a\r\n\t- [[Tab]]\r\n"), ["Tab"]);
    }

    #[test]
    fn definitions_in_blockquotes_and_lists_are_read() {
        let text = "> [q]: Quote.md\n- [l]: List.md\n  > [n]: Nested.md\n\n[q] [l] [n]";
        assert_eq!(targets(text), ["Quote.md", "List.md", "Nested.md"]);
        for link in extract_markdown_links(text) {
            assert!(text[link.range].ends_with(".md"));
        }
        // A task list item is not a definition.
        assert_eq!(targets("- [x] done [[Real]]"), ["Real"]);
    }

    #[test]
    fn non_ascii_text_and_crlf_keep_ranges_on_the_destination_bytes() {
        let text = "café $5 [[Idées]] 日本 $10\r\n[é🎉][ref] \\é [a](Ünï.md)\r\n\r\n[ref]: <Ünï%20x.md> \"t\"\r\n";
        assert_eq!(
            read(text),
            [
                ("Idées".to_owned(), "Idées".to_owned(), LinkSyntax::Wikilink),
                (
                    "Ünï x.md".to_owned(),
                    "Ünï%20x.md".to_owned(),
                    LinkSyntax::Markdown
                ),
                (
                    "Ünï.md".to_owned(),
                    "Ünï.md".to_owned(),
                    LinkSyntax::Markdown
                ),
            ]
        );
        // Labels match across case in non-ASCII text.
        assert_eq!(targets("[CAFÉ]\n\n[café]: C.md"), ["C.md"]);
    }

    #[test]
    fn a_markdown_link_is_a_note_link_and_its_range_is_the_destination() {
        assert_eq!(
            read("See [the ideas](Ideas.md) now."),
            [("Ideas.md".into(), "Ideas.md".into(), LinkSyntax::Markdown)]
        );
    }

    #[test]
    fn percent_escapes_and_angle_brackets_name_spaces() {
        assert_eq!(
            read("[a](My%20Note.md) [b](<My Note.md>)"),
            [
                (
                    "My Note.md".into(),
                    "My%20Note.md".into(),
                    LinkSyntax::Markdown
                ),
                (
                    "My Note.md".into(),
                    "My Note.md".into(),
                    LinkSyntax::Markdown
                ),
            ]
        );
    }

    #[test]
    fn a_heading_fragment_stays_in_the_target() {
        assert_eq!(
            targets("[a](Ideas.md#Big%20Plan) [b](#Here)"),
            ["Ideas.md#Big Plan", "#Here"]
        );
    }

    #[test]
    fn titles_and_nested_parentheses_do_not_end_the_destination_early() {
        assert_eq!(
            targets("[a](Ideas.md \"The title\") [b](Odd(1).md)"),
            ["Ideas.md", "Odd(1).md"]
        );
    }

    #[test]
    fn links_with_a_scheme_are_external() {
        assert_eq!(
            targets("[a](https://example.com) [b](mailto:a@b.c) [c](rocky:Ideas) [d](Ideas.md)"),
            ["Ideas.md"]
        );
    }

    #[test]
    fn images_are_links_to_files() {
        assert_eq!(targets("![diagram](img/d.png)"), ["img/d.png"]);
    }

    #[test]
    fn wikilinks_are_note_links_with_the_target_before_the_alias() {
        assert_eq!(
            read(
                "[[Ideas]] [[Ideas#Big Plan]] [[Ideas|the ideas]] [[Ideas#^abc123]] [[Paper.typ]]"
            ),
            [
                ("Ideas".into(), "Ideas".into(), LinkSyntax::Wikilink),
                (
                    "Ideas#Big Plan".into(),
                    "Ideas#Big Plan".into(),
                    LinkSyntax::Wikilink
                ),
                ("Ideas".into(), "Ideas".into(), LinkSyntax::Wikilink),
                (
                    "Ideas#^abc123".into(),
                    "Ideas#^abc123".into(),
                    LinkSyntax::Wikilink
                ),
                ("Paper.typ".into(), "Paper.typ".into(), LinkSyntax::Wikilink),
            ]
        );
    }

    #[test]
    fn a_wikilink_in_a_table_cell_ends_at_the_escaped_pipe() {
        assert_eq!(read("| [[Ideas\\|the ideas]] |")[0].1, "Ideas");
    }

    #[test]
    fn embeds_link_to_their_target_too() {
        assert_eq!(targets("![[Ideas]] ![[pic.png|300]]"), ["Ideas", "pic.png"]);
    }

    #[test]
    fn code_comments_and_frontmatter_hold_no_links() {
        let text = "---\nsource: [[Front]]\n---\n`[[Inline]]` and ``[x](A.md)``\n\n```md\n[[Fenced]]\n```\n\n~~~\n[b](B.md)\n~~~\n%% [[Comment]] %%\n[[Real]] \\[[Escaped]]\n";
        assert_eq!(targets(text), ["Real"]);
    }

    #[test]
    fn a_wikilink_that_fills_an_inline_footnote_is_a_link() {
        assert_eq!(
            read("Ana went^[[[Rome]]] and^[see [[Milan|there]]] ^[[t](Pisa.md)] ^[[[A]] [[B]]]"),
            [
                ("Rome".into(), "Rome".into(), LinkSyntax::Wikilink),
                ("Milan".into(), "Milan".into(), LinkSyntax::Wikilink),
                ("Pisa.md".into(), "Pisa.md".into(), LinkSyntax::Markdown),
                ("A".into(), "A".into(), LinkSyntax::Wikilink),
                ("B".into(), "B".into(), LinkSyntax::Wikilink),
            ]
        );
        // Not footnotes: never closed, or escaped.
        assert_eq!(targets("^[[Rome]] \\^[[Milan]]"), ["Rome", "Milan"]);
    }

    #[test]
    fn a_wikilink_in_a_property_is_a_link_however_it_is_quoted() {
        let text = concat!(
            "---\r\n",
            "up: \"[[Rome]]\" # [[Comment]]\r\n",
            "\"[[Key]]\": x\r\n",
            "related: ['[[Ana''s trip#Day 1|trip]]', \"[[A \\\"b\\\" \\u00e9]]\"]\r\n",
            "map:\r\n  - at: see [[Pisa]] and [[Bari]]\r\n",
            "text: |\r\n  In [[Turin]]\r\n",
            "long: \"[[New\r\n  York]]\"\r\n",
            "nested: [[List]]\r\n",
            "---\r\n[[Body]]\r\n",
        );
        let found: Vec<(String, String)> = read(text)
            .into_iter()
            .map(|(target, source, _)| (target, source))
            .collect();
        let expected = [
            ("Rome", "Rome"),
            ("Ana's trip#Day 1", "Ana''s trip#Day 1"),
            ("A \"b\" é", "A \\\"b\\\" \\u00e9"),
            ("Pisa", "Pisa"),
            ("Bari", "Bari"),
            ("Turin", "Turin"),
            ("New York", "New\r\n  York"),
            ("Body", "Body"),
        ];
        assert_eq!(found, expected.map(|(a, b)| (a.to_owned(), b.to_owned())));
    }

    #[test]
    fn a_lone_carriage_return_ends_a_line() {
        let text = "%%x%%\r```\r[[Code]]\r```\r[[Open\rnext]] [t][ref]\r\r[ref]: Ideas.md\r\r    [[Indented]]\r";
        assert_eq!(
            read(text),
            [("Ideas.md".into(), "Ideas.md".into(), LinkSyntax::Markdown)]
        );
    }

    #[test]
    fn a_fence_stays_open_to_its_matching_close_only() {
        let text = "````\n```\n[[Inside]]\n```\n````\n[[Outside]]\n";
        assert_eq!(targets(text), ["Outside"]);
    }

    #[test]
    fn an_unclosed_bracket_or_wikilink_is_text() {
        assert_eq!(
            targets("[[Open\nnext line]] [a](b.md"),
            Vec::<String>::new()
        );
    }

    #[test]
    fn empty_targets_are_not_links() {
        assert_eq!(targets("[[]] [a]() [[|alias]]"), Vec::<String>::new());
    }
}

mod headings {
    use rocky_core::{extract_markdown_headings, extract_markdown_links, match_markdown_heading};

    #[test]
    fn a_fence_ends_with_the_html_or_the_quote_it_is_in() {
        for text in [
            "<div>\n```\n# Hidden\n</div>\n\n# Shown\n",
            "> ```\n> x\n\n# Shown\n",
            "- ```\n  # Hidden\n  ```\n\n# Shown\n",
            "<details><summary>a</summary>\n```\n# Hidden\n```\n</details>\n\n# Shown\n",
            "%%\n```\n# Hidden\n```\n%%\n# Shown\n",
            "a\n$$\n# Hidden\n$$\n# Shown\n",
            "%%\n# Hidden\n%% a\r\n# Shown\n",
        ] {
            assert_eq!(texts(text), [("Shown".to_owned(), None)], "{text:?}");
        }
    }

    fn texts(text: &str) -> Vec<(String, Option<String>)> {
        extract_markdown_headings(text)
            .into_iter()
            .map(|heading| (heading.text, heading.label))
            .collect()
    }

    #[test]
    fn atx_and_setext_headings_are_read_with_their_pandoc_ids() {
        let text = "# Title\n\n## Big Plan {#plan}\n\n### Closed ###\n\nSetext one\n==========\n\nSetext two\n---\n";
        assert_eq!(
            texts(text),
            [
                ("Title".into(), None),
                ("Big Plan".into(), Some("plan".into())),
                ("Closed".into(), None),
                ("Setext one".into(), None),
                ("Setext two".into(), None),
            ]
        );
    }

    #[test]
    fn code_frontmatter_and_non_headings_are_skipped() {
        let text = "---\n# not a heading\ntitle: A\n---\n```\n# nor this\n```\n#hashtag\n    # indented code\n# Real\n";
        assert_eq!(texts(text), [("Real".into(), None)]);
    }

    #[test]
    fn inline_markup_is_dropped_from_the_text() {
        assert_eq!(
            texts("# A **bold** [link](x.md) and `code`\n"),
            [("A bold link and code".into(), None)]
        );
    }

    #[test]
    fn the_offset_counts_utf16_units_to_the_start_of_the_heading() {
        let headings = extract_markdown_headings("日本 😀\n\n## Here\n");
        // "日本 😀" is 2 + 1 + 2 UTF-16 units, plus two newlines.
        assert_eq!(headings[0].offset, 7);
    }

    #[test]
    fn a_fragment_matches_the_id_then_the_text_then_the_github_slug() {
        let headings = extract_markdown_headings(
            "# Big Plan\n\n# Other {#big-plan}\n\n# Ünï Cödé: a test!\n\n# Same\n\n# Same\n",
        );
        let found = |fragment: &str| match_markdown_heading(&headings, fragment).map(|h| h.offset);

        // The id wins over the slug of another heading.
        assert_eq!(found("big-plan"), Some(headings[1].offset));
        assert_eq!(found("Big Plan"), Some(headings[0].offset));
        assert_eq!(found("ünï-cödé-a-test"), Some(headings[2].offset));
        assert_eq!(found("same-1"), Some(headings[4].offset));
        assert_eq!(found("Missing"), None);
        // A nested heading fragment names the last one.
        assert_eq!(found("Big Plan#Other"), Some(headings[1].offset));
        assert_eq!(found("Big Plan#Big Plan"), Some(headings[0].offset));
    }

    #[test]
    fn a_fragment_matches_the_text_whatever_its_case_and_punctuation() {
        let headings = extract_markdown_headings(
            "## The end: Part two\n\n## [[Rome|the city]] $\\frac{a}{b}$[^1]\n\n## a-b\n\n## A b\n\n## C# (tips)\n",
        );
        let found = |fragment: &str| {
            match_markdown_heading(&headings, fragment)
                .and_then(|h| headings.iter().position(|other| other == h))
        };

        assert_eq!(found("The end Part two"), Some(0));
        assert_eq!(found("the end: part  TWO"), Some(0));
        // As Obsidian writes a link to a heading with markup in it.
        assert_eq!(found("Rome the city $ frac{a}{b}$[ 1]"), Some(1));
        assert_eq!(found("the city $\\frac{a}{b}$[^1]"), Some(1));
        // A hyphen is not dropped, and comes before a slug.
        assert_eq!(found("A-B"), Some(2));
        assert_eq!(found("a b"), Some(3));
        assert_eq!(found("C tips"), Some(4));
        assert_eq!(found("The end"), None);
        assert_eq!(found("?!"), None);
        // A block, not a heading.
        assert_eq!(found("^A b"), None);
        assert_eq!(found(""), None);
    }

    #[test]
    fn a_lone_carriage_return_ends_a_heading() {
        let text = "# T\n\r###### 1\rFirst.\r\r###### 2\rSecond.\n\rSetext\r===\r\n";
        assert_eq!(
            texts(text),
            ["T", "1", "2", "Setext"].map(|text| (text.to_owned(), None))
        );
        let at = extract_markdown_headings(text)[2].offset;
        assert!(text[at..].starts_with("###### 2"));
    }

    #[test]
    fn hostile_text_never_panics() {
        for text in [
            "",
            "[",
            "[[",
            "[[]",
            "![",
            "](",
            "[a](",
            "[a](<",
            "[a](<b",
            "[a](b \"c",
            "`",
            "``` ",
            "%%",
            "$$",
            "---\n",
            "---",
            "\\",
            "[a](b)(c)",
            "[[a|b|c]]",
            "日本[[日本]]😀[日本](日本.md)",
            "# ",
            "#",
            "{#x}",
            "# {#x}",
            "Title\n===\n===\n",
            "[a]\n\n(b)",
            "[a](\n\nb)",
            "![[",
            "[[a\\",
            "%",
            "%2",
            "[a](%E6%97)",
            "^[",
            "^[[[",
            "^[[[a]]",
            "\r",
            "\r\r\n\r",
            "---\na: \"[[\"\n---\n",
            "---\na: \"[[b\n---\n",
            "---\na: \"[[b\\\\|c]]\"\n---\n",
            "---\n? [[[[\n: ]]\n---\n",
            "---\na: 日本[[日本]]😀\n---\n",
        ] {
            let _ = extract_markdown_links(text);
            let _ = extract_markdown_headings(text);
        }
    }
}

mod vault_links {
    use super::*;
    use rocky_core::{Resolution, ResolvedLink};

    fn resolved(link: &ResolvedLink) -> Option<String> {
        match &link.resolution {
            Resolution::Resolved(found) => Some(found.to_string()),
            _ => None,
        }
    }

    async fn vault(files: &[(&str, &str)]) -> Vault<MemoryStorage> {
        Vault::open(with_plugin(files)).await.unwrap()
    }

    async_test! {
        async fn markdown_links_and_wikilinks_resolve_with_the_scheme_less_grammar() {
            let vault = vault(&[
                ("Notes/Plan.md", ""),
                ("Notes/My Note.md", ""),
                ("Work/Ideas.md", ""),
                ("Paper.typ", ""),
                ("From.md", ""),
            ])
            .await;
            let from = path("From.md");
            let at = |target: &str| resolved(&vault.resolve_link(&from, target));

            assert_eq!(at("Plan.md").as_deref(), Some("Notes/Plan.md"));
            assert_eq!(at("Plan").as_deref(), Some("Notes/Plan.md"));
            assert_eq!(at("My Note.md").as_deref(), Some("Notes/My Note.md"));
            assert_eq!(at("/Work/Ideas.md").as_deref(), Some("Work/Ideas.md"));
            assert_eq!(at("./Paper.typ").as_deref(), Some("Paper.typ"));
            assert_eq!(at("Paper.typ").as_deref(), Some("Paper.typ"));
            assert_eq!(at("Missing"), None);
        }

        async fn a_name_shared_by_a_typ_and_a_md_note_is_ambiguous_never_nearest_the_root() {
            let vault = vault(&[("Ideas.md", ""), ("Ideas.typ", ""), ("Work/Plan.md", ""), ("Plan.md", ""), ("From.md", "")]).await;
            let from = path("From.md");

            assert_eq!(
                vault.resolve_link(&from, "Ideas").resolution,
                Resolution::Ambiguous(vec![path("Ideas.md"), path("Ideas.typ")])
            );
            // With the extension it is one note.
            assert_eq!(resolved(&vault.resolve_link(&from, "Ideas.md")).as_deref(), Some("Ideas.md"));
            // The shallower Plan.md does not win over Work/Plan.md for the bare name.
            assert!(matches!(vault.resolve_link(&from, "Plan").resolution, Resolution::Ambiguous(_)));
        }

        async fn a_fragment_matches_a_markdown_note_by_id_then_text_then_slug() {
            let vault = vault(&[("Ideas.md", "# Big Plan {#plan}\n\n## Other Topic\n"), ("From.md", "")]).await;
            let from = path("From.md");

            for fragment in ["plan", "Big Plan", "other-topic", "Other Topic"] {
                let link = vault.resolve_link(&from, &format!("Ideas#{fragment}"));
                assert!(link.heading.is_some(), "{fragment} should match a heading");
            }
            // A block id points at the note itself: no heading.
            let block = vault.resolve_link(&from, "Ideas#^abc");
            assert_eq!(resolved(&block).as_deref(), Some("Ideas.md"));
            assert!(block.heading.is_none());
            assert_eq!(vault.note_headings(&path("Ideas.md")).len(), 2);
        }

        async fn reference_links_update_backlinks_without_comment_or_external_false_positives() {
            let vault = vault(&[
                ("Ideas.md", ""),
                ("Wrong.md", ""),
                ("From.md", "[label][ref] [outside] [hidden]\n\n[ref]: Ideas.md\n[outside]: https://example.com\n[outside]: Wrong.md\n%%\n[hidden]: Wrong.md\n%%\n"),
            ]).await;
            assert_eq!(vault.backlinks(&path("Ideas.md")).await.unwrap(), [path("From.md")]);
            assert!(vault.backlinks(&path("Wrong.md")).await.unwrap().is_empty());
        }

        async fn escaped_labels_and_nested_brackets_feed_backlinks_without_false_positives() {
            let vault = vault(&[
                ("Ideas.md", ""),
                ("Other.md", ""),
                ("Wrong.md", ""),
                ("Quiet.md", ""),
                (
                    "From.md",
                    "[x][a\\]b] [outer [inner] text][n] [a [b] [b]\n\n[a\\]b]: Ideas.md\n[n]: Other.md\n[a [b]: Wrong.md\n",
                ),
                ("Nested.md", "[a [b] c](Quiet.md) [see [[Ideas]]](Other.md)"),
            ])
            .await;

            assert_eq!(
                vault.backlinks(&path("Ideas.md")).await.unwrap(),
                [path("From.md"), path("Nested.md")]
            );
            assert_eq!(
                vault.backlinks(&path("Other.md")).await.unwrap(),
                [path("From.md"), path("Nested.md")]
            );
            assert_eq!(vault.backlinks(&path("Quiet.md")).await.unwrap(), [path("Nested.md")]);
            assert!(vault.backlinks(&path("Wrong.md")).await.unwrap().is_empty());
        }

        async fn prices_multiline_link_text_and_crlf_definitions_feed_backlinks() {
            let vault = vault(&[
                ("Ideas.md", ""),
                ("Other.md", ""),
                ("Crlf.md", ""),
                ("Math.md", ""),
                ("Price.md", "Price $5; see [[Ideas]]; budget $10"),
                ("Multi.md", "[outer\n[ref]: Ideas.md\n](Other.md)\n\n[ref]"),
                ("Windows.md", "[ref]\r\n\r\n[ref]: Crlf.md\r\n"),
                ("Hidden.md", "$x [[Math]] y$ and $$\n[[Math]]\n$$"),
            ])
            .await;

            assert_eq!(vault.backlinks(&path("Ideas.md")).await.unwrap(), [path("Price.md")]);
            assert_eq!(vault.backlinks(&path("Other.md")).await.unwrap(), [path("Multi.md")]);
            assert_eq!(vault.backlinks(&path("Crlf.md")).await.unwrap(), [path("Windows.md")]);
            assert!(vault.backlinks(&path("Math.md")).await.unwrap().is_empty());
        }

        async fn nested_list_items_and_block_definitions_feed_backlinks_but_indented_code_does_not() {
            let vault = vault(&[
                ("Ideas.md", ""),
                ("Other.md", ""),
                ("Code.md", ""),
                ("Quote.md", ""),
                ("Nested.md", "- a\n\t- [[Ideas]]\n    - [b](Other.md)\n"),
                ("CodeNote.md", "para\n\n    [[Code]]\n"),
                ("Block.md", "[q]\n\n> [q]: Quote.md\n"),
            ])
            .await;
            assert_eq!(vault.backlinks(&path("Ideas.md")).await.unwrap(), [path("Nested.md")]);
            assert_eq!(vault.backlinks(&path("Other.md")).await.unwrap(), [path("Nested.md")]);
            assert_eq!(vault.backlinks(&path("Quote.md")).await.unwrap(), [path("Block.md")]);
            assert!(vault.backlinks(&path("Code.md")).await.unwrap().is_empty());
        }

        async fn typst_and_markdown_notes_link_to_each_other_and_show_in_each_others_backlinks() {
            let vault = vault(&[
                ("Typst.typ", "#link(\"Mark.md\")[to md]"),
                ("Mark.md", "A [link](Typst.typ) and a wikilink [[Typst.typ]]"),
                ("Wiki.md", "[[Mark]] and [[Typst.typ#Intro]]"),
                ("Unlinked.md", "[[Nothing]] `[[Mark]]`"),
            ])
            .await;

            assert_eq!(vault.backlinks(&path("Mark.md")).await.unwrap(), [path("Typst.typ"), path("Wiki.md")]);
            assert_eq!(vault.backlinks(&path("Typst.typ")).await.unwrap(), [path("Mark.md"), path("Wiki.md")]);
            let links = vault.links(&path("Mark.md")).await.unwrap();
            assert_eq!(links.len(), 2);
        }

        async fn markdown_notes_have_no_dependencies() {
            let vault = vault(&[("A.md", "![[pic.png]] ![x](pic.png)"), ("pic.png", "x")]).await;
            assert!(vault.used_by(&path("pic.png")).is_empty());
        }

        async fn linking_to_a_md_note_while_the_plugin_is_off_finds_a_file_not_a_note() {
            let vault = Vault::open(storage(&[("Ideas.md", ""), ("From.typ", "")])).await.unwrap();
            // The file is still reachable by its full name, as any file is.
            assert_eq!(resolved(&vault.resolve_link(&path("From.typ"), "Ideas.md")).as_deref(), Some("Ideas.md"));
            assert!(vault.backlinks(&path("Ideas.md")).await.is_err() || vault.backlinks(&path("Ideas.md")).await.unwrap().is_empty());
        }
    }
}

mod link_targets {
    use super::*;
    use rocky_core::MarkdownLinks;

    async fn vault(settings: &str, files: &[(&str, &str)]) -> Vault<MemoryStorage> {
        let mut all = vec![(".rocky/settings.json", settings)];
        all.extend_from_slice(files);
        Vault::open(storage(&all)).await.unwrap()
    }

    const WIKI: &str = r#"{ "enabledPlugins": ["markdown"] }"#;
    const MARKDOWN: &str = r#"{ "enabledPlugins": ["markdown"], "markdown.links": "markdown" }"#;
    const FILES: &[(&str, &str)] = &[
        ("From.md", ""),
        ("Notes/Plan.md", ""),
        ("Work/Plan.md", ""),
        ("Paper.typ", ""),
        ("Ideas.md", ""),
        ("Ideas.typ", ""),
        ("Notes/My Note.md", ""),
        ("report.pdf", ""),
    ];

    async fn targets(settings: &str, from: &str, to: &[&str]) -> Vec<String> {
        let vault = vault(settings, FILES).await;
        to.iter()
            .map(|to| vault.link_target(&path(from), &path(to)))
            .collect()
    }

    #[test]
    fn the_syntax_setting_defaults_to_wikilinks() {
        assert_eq!(
            rocky_core::Settings::default().markdown_links,
            MarkdownLinks::Wikilink
        );
    }

    async_test! {
        async fn wikilinks_leave_out_md_and_keep_other_extensions() {
            assert_eq!(
                targets(WIKI, "From.md", &["Notes/My Note.md", "Paper.typ", "Ideas.md", "Work/Plan.md", "report.pdf"]).await,
                ["My Note", "Paper.typ", "Ideas.md", "Work/Plan", "report.pdf"]
            );
        }

        async fn markdown_links_write_the_targets_own_extension() {
            assert_eq!(
                targets(MARKDOWN, "From.md", &["Notes/My Note.md", "Paper.typ", "Ideas.md", "Ideas.typ", "Work/Plan.md", "report.pdf"]).await,
                ["My Note.md", "Paper.typ", "Ideas.md", "Ideas.typ", "Work/Plan.md", "report.pdf"]
            );
        }

        async fn the_vault_root_and_relative_styles_apply_to_both_syntaxes() {
            let root = r#"{ "enabledPlugins": ["markdown"], "linkTarget": "vault-root" }"#;
            let relative = r#"{ "enabledPlugins": ["markdown"], "linkTarget": "relative", "markdown.links": "markdown" }"#;
            assert_eq!(targets(root, "From.md", &["Notes/Plan.md", "Paper.typ", "Ideas.md"]).await, ["/Notes/Plan", "/Paper.typ", "/Ideas.md"]);
            assert_eq!(targets(relative, "Notes/Plan.md", &["Work/Plan.md", "Notes/My Note.md"]).await, ["../Work/Plan.md", "./My Note.md"]);
        }

        async fn typst_notes_keep_their_own_link_style_toward_md_notes() {
            assert_eq!(
                targets(WIKI, "Paper.typ", &["Notes/My Note.md", "Ideas.md", "Ideas.typ"]).await,
                ["My Note", "Ideas.md", "Ideas.typ"]
            );
        }
    }
}

mod rewrites {
    use super::*;

    /// Renames `from` to `name` the way the app does: plan, rename, apply.
    async fn rename(vault: &mut Vault<MemoryStorage>, from: &str, name: &str) {
        let rewrites = vault.rename_rewrites(&path(from), name).await.unwrap();
        vault.rename(&path(from), name).await.unwrap();
        vault.apply_link_rewrites(&rewrites).await.unwrap();
    }

    async fn text(vault: &Vault<MemoryStorage>, at: &str) -> String {
        vault.read_note(&path(at)).await.unwrap()
    }

    async_test! {
        async fn renaming_a_md_note_rewrites_typst_links_markdown_links_and_wikilinks() {
            let mut vault = Vault::open(with_plugin(&[
                ("Ideas.md", "# Big Plan\n"),
                ("Typst.typ", "#link(\"Ideas.md#Big Plan\")[t]"),
                (
                    "Mark.md",
                    "[a](Ideas.md) [b](Ideas.md#Big%20Plan) [c](<Ideas.md>) [[Ideas]] [[Ideas#Big Plan|text]] ![[Ideas]] `[[Ideas]]`",
                ),
            ]))
            .await
            .unwrap();

            rename(&mut vault, "Ideas.md", "Plans").await;

            assert_eq!(
                text(&vault, "Mark.md").await,
                "[a](Plans.md) [b](Plans.md#Big%20Plan) [c](<Plans.md>) [[Plans]] [[Plans#Big Plan|text]] ![[Plans]] `[[Ideas]]`"
            );
            assert_eq!(text(&vault, "Typst.typ").await, "#link(\"Plans#Big Plan\")[t]");
        }

        async fn links_in_html_and_in_a_heading_between_two_rules_follow_a_rename() {
            let original = "---\n# On [[Ideas]]\n---\n<div>\n[[Ideas]] [a](Ideas.md)\n</div>\n\n<!-- [[Ideas|b]] -->\n";
            let mut vault = Vault::open(with_plugin(&[("Ideas.md", ""), ("Mark.md", original)]))
                .await.unwrap();
            rename(&mut vault, "Ideas.md", "Plans").await;
            assert_eq!(text(&vault, "Mark.md").await, original.replace("Ideas", "Plans"));
        }

        async fn addresses_in_html_follow_a_rename_as_they_are_written() {
            let original = concat!(
                "<a href=\"Ideas.md#Big%20Plan\">a</a> <a href='./Ideas.md'>b</a> <a href=Ideas.md>c</a>\n\n",
                "<img src=\"My Files/a%2Bb.md\"> <img src=\"My%20Files/a+b.md\">\n\n",
                "<img src=\"Caf%C3%A9/a.md\"> <img src=\"Café/a.md\">\n\n",
                "<a href=\"https://x.example/Ideas.md\">d</a> <img src=\"data:Ideas.md\"> <a href=\"/Ideas.md\">e</a> Ideas.md\n",
            );
            let mut vault = Vault::open(with_plugin(&[
                ("Work/Ideas.md", "# Big Plan\n"),
                ("Work/My Files/a+b.md", ""),
                ("Work/Café/a.md", ""),
                ("Work/Mark.md", original),
            ]))
            .await
            .unwrap();
            assert_eq!(vault.backlinks(&path("Work/Ideas.md")).await.unwrap().len(), 1);

            rename(&mut vault, "Work/Ideas.md", "Ana's 100% idea").await;
            rename(&mut vault, "Work/My Files/a+b.md", "c & d").await;
            rename(&mut vault, "Work/Café/a.md", "é").await;

            let expected = concat!(
                "<a href=\"Ana's%20100%25%20idea.md#Big%20Plan\">a</a> <a href='./Ana%27s%20100%25%20idea.md'>b</a> <a href=Ana%27s%20100%25%20idea.md>c</a>\n\n",
                "<img src=\"My Files/c %26 d.md\"> <img src=\"My%20Files/c%20%26%20d.md\">\n\n",
                "<img src=\"Caf%C3%A9/%C3%A9.md\"> <img src=\"Café/é.md\">\n\n",
                "<a href=\"https://x.example/Ideas.md\">d</a> <img src=\"data:Ideas.md\"> <a href=\"/Ideas.md\">e</a> Ideas.md\n",
            );
            assert_eq!(text(&vault, "Work/Mark.md").await, expected);
        }

        async fn addresses_in_html_are_paths_from_the_note_that_follow_its_moves() {
            let original = "<img src=\"pictures/a.png\"> <a href=\"../Top.md\">t</a> <a href=\"Top.md\">none</a>";
            let mut vault = Vault::open(with_plugin(&[
                ("Work/pictures/a.png", ""),
                ("Top.md", ""),
                ("Work/Mark.md", original),
            ]))
            .await
            .unwrap();
            let (from, to) = (path("Work/Mark.md"), VaultPath::ROOT);
            let rewrites = vault.move_rewrites(&from, &to).await.unwrap();
            vault.move_to(&from, &to).await.unwrap();
            vault.apply_link_rewrites(&rewrites).await.unwrap();

            assert_eq!(
                text(&vault, "Mark.md").await,
                "<img src=\"Work/pictures/a.png\"> <a href=\"Top.md\">t</a> <a href=\"Top.md\">none</a>"
            );
        }

        async fn links_after_a_fence_left_open_in_html_follow_a_rename() {
            let original = "<div>\n```\n[[Ideas]]\n</div>\n\n[[Ideas]]\n";
            let mut vault = Vault::open(with_plugin(&[("Ideas.md", ""), ("Mark.md", original)]))
                .await.unwrap();
            rename(&mut vault, "Ideas.md", "Plans").await;
            assert_eq!(
                text(&vault, "Mark.md").await,
                "<div>\n```\n[[Ideas]]\n</div>\n\n[[Plans]]\n"
            );
        }

        async fn reference_definitions_rewrite_once_and_preserve_surrounding_text() {
            let original = "[one][ref] [ref]\n\n[ref]: <Ideas.md> \"title\"\n%%\n[hidden]: Ideas.md\n%%\n";
            let mut vault = Vault::open(with_plugin(&[("Ideas.md", ""), ("Mark.md", original)]))
                .await.unwrap();
            rename(&mut vault, "Ideas.md", "Plans").await;
            assert_eq!(text(&vault, "Mark.md").await,
                "[one][ref] [ref]\n\n[ref]: <Plans.md> \"title\"\n%%\n[hidden]: Ideas.md\n%%\n");
        }

        async fn escaped_labels_and_nested_brackets_rewrite_only_the_destinations() {
            let original = "[a [b] c](Ideas.md) [see [[Ideas]]](Other.md) [![pic](Ideas.md)](Ideas.md)\n\n[x][a\\]b] [A\\]B][] [outer [inner] text][a\\]b]\n\n[a\\]b]: <Ideas.md> \"t\"\n[a [b]: Ideas.md\n";
            let mut vault = Vault::open(with_plugin(&[
                ("Ideas.md", ""),
                ("Other.md", ""),
                ("Mark.md", original),
            ]))
            .await
            .unwrap();

            rename(&mut vault, "Ideas.md", "Plans").await;

            // Every real destination changes once; the labels, the invalid
            // `[a [b]: …` line and all other text stay byte for byte.
            assert_eq!(
                text(&vault, "Mark.md").await,
                "[a [b] c](Plans.md) [see [[Plans]]](Other.md) [![pic](Plans.md)](Plans.md)\n\n[x][a\\]b] [A\\]B][] [outer [inner] text][a\\]b]\n\n[a\\]b]: <Plans.md> \"t\"\n[a [b]: Ideas.md\n"
            );
        }

        async fn prices_multiline_link_text_and_crlf_definitions_rewrite_exactly() {
            let price = "Price $5; see [[Ideas]]; budget $10\n\n$5, see [[Ideas]] and $x$\n\n$x [[Ideas]] y$";
            let multi = "[outer\n[ref]: Ideas.md\n](Other.md) [[Ideas]]\n\n[ref]";
            let crlf = "[ref] [[Ideas]]\r\n\r\n[ref]: Ideas.md \"t\"\r\n";
            let mut vault = Vault::open(with_plugin(&[
                ("Ideas.md", ""),
                ("Other.md", ""),
                ("Price.md", price),
                ("Multi.md", multi),
                ("Windows.md", crlf),
            ]))
            .await
            .unwrap();

            rename(&mut vault, "Ideas.md", "Plans").await;

            // Only real links change: not the math, nor the line inside link text.
            assert_eq!(
                text(&vault, "Price.md").await,
                "Price $5; see [[Plans]]; budget $10\n\n$5, see [[Plans]] and $x$\n\n$x [[Ideas]] y$"
            );
            assert_eq!(
                text(&vault, "Multi.md").await,
                "[outer\n[ref]: Ideas.md\n](Other.md) [[Plans]]\n\n[ref]"
            );
            assert_eq!(
                text(&vault, "Windows.md").await,
                "[ref] [[Plans]]\r\n\r\n[ref]: Plans.md \"t\"\r\n"
            );
        }

        async fn nested_lists_non_ascii_and_crlf_rewrite_only_the_real_destinations() {
            let nested = "- a\n\t- [[Ideas]]\n    - [b](Ideas.md)\n\npara\n\n    [[Ideas]]\n";
            let unicode = "café $5 [[Ideas]] 日本 $10 é🎉 [t](Ideas.md)\r\n\r\n> [é]: <Ideas.md>\r\n\r\n[É] [é]\r\n";
            let mut vault = Vault::open(with_plugin(&[
                ("Ideas.md", ""),
                ("Nested.md", nested),
                ("Unicode.md", unicode),
            ]))
            .await
            .unwrap();

            rename(&mut vault, "Ideas.md", "Plans").await;

            assert_eq!(
                text(&vault, "Nested.md").await,
                "- a\n\t- [[Plans]]\n    - [b](Plans.md)\n\npara\n\n    [[Ideas]]\n"
            );
            assert_eq!(
                text(&vault, "Unicode.md").await,
                "café $5 [[Plans]] 日本 $10 é🎉 [t](Plans.md)\r\n\r\n> [é]: <Plans.md>\r\n\r\n[É] [é]\r\n"
            );
        }

        async fn spaces_in_the_new_name_are_escaped_per_syntax() {
            let mut vault = Vault::open(with_plugin(&[
                ("Ideas.md", ""),
                ("Mark.md", "[a](Ideas.md) [[Ideas]]"),
                ("Typst.typ", "#link(\"Ideas\")[t]"),
            ]))
            .await
            .unwrap();

            rename(&mut vault, "Ideas.md", "My Plans").await;

            assert_eq!(text(&vault, "Mark.md").await, "[a](My%20Plans.md) [[My Plans]]");
            assert_eq!(text(&vault, "Typst.typ").await, "#link(\"My Plans\")[t]");
        }

        async fn renaming_a_typst_note_rewrites_the_links_in_markdown_notes_and_keeps_its_extension() {
            let mut vault = Vault::open(with_plugin(&[
                ("Paper.typ", "= Intro\n"),
                ("Mark.md", "[a](Paper.typ) [[Paper.typ#Intro]] [[Paper.typ|the paper]]"),
            ]))
            .await
            .unwrap();

            rename(&mut vault, "Paper.typ", "Thesis").await;

            assert_eq!(
                text(&vault, "Mark.md").await,
                "[a](Thesis.typ) [[Thesis.typ#Intro]] [[Thesis.typ|the paper]]"
            );
        }

        async fn moving_a_note_only_rewrites_links_that_stop_resolving() {
            let mut vault = Vault::open(with_plugin(&[
                ("Ideas.md", ""),
                ("Mark.md", "[[Ideas]] [a](./Ideas.md)"),
                ("Dest/placeholder.md", ""),
            ]))
            .await
            .unwrap();

            let rewrites = vault.move_rewrites(&path("Ideas.md"), &path("Dest")).await.unwrap();
            vault.move_to(&path("Ideas.md"), &path("Dest")).await.unwrap();
            vault.apply_link_rewrites(&rewrites).await.unwrap();

            // The bare wikilink keeps resolving; the relative path is repaired
            // in the workspace's link style.
            assert_eq!(rewrites.len(), 1);
            assert_eq!(text(&vault, "Mark.md").await, "[[Ideas]] [a](Ideas.md)");
        }

        async fn links_in_footnotes_and_properties_follow_a_rename_and_nothing_else_changes() {
            let original = "---\r\n# a comment\r\nup:   \"[[Rome]]\"  # [[Rome]]\r\nrelated: [ '[[rome#History|R]]' ]\r\nnote: plain [[Rome]]\r\ntags: [a,  b]\r\n---\r\n\r\nAna went^[[[Rome]]] and\rback^[see [[Rome|there]]].\n";
            let mut vault = Vault::open(with_plugin(&[("Rome.md", ""), ("Trip.md", original)]))
                .await
                .unwrap();
            assert_eq!(vault.backlinks(&path("Rome.md")).await.unwrap(), [path("Trip.md")]);

            rename(&mut vault, "Rome.md", "Ana's Rome").await;

            assert_eq!(
                text(&vault, "Trip.md").await,
                "---\r\n# a comment\r\nup:   \"[[Ana's Rome]]\"  # [[Rome]]\r\nrelated: [ '[[Ana''s Rome#History|R]]' ]\r\nnote: plain [[Ana's Rome]]\r\ntags: [a,  b]\r\n---\r\n\r\nAna went^[[[Ana's Rome]]] and\rback^[see [[Ana's Rome|there]]].\n"
            );
            assert_eq!(vault.backlinks(&path("Ana's Rome.md")).await.unwrap(), [path("Trip.md")]);
        }

        async fn a_link_that_would_not_survive_its_new_name_is_kept_and_reported() {
            let mut vault = Vault::open(with_plugin(&[
                ("Rome.md", ""),
                ("Trip.md", "[[Rome]] [a](Rome.md)"),
                ("Other.md", "[b](Rome.md)"),
            ]))
            .await
            .unwrap();
            let rewrites = vault.rename_rewrites(&path("Rome.md"), "Rome [1]").await.unwrap();
            vault.rename(&path("Rome.md"), "Rome [1]").await.unwrap();

            // `[[Rome [1]]]` would end at its first `]]`.
            assert_eq!(
                vault.apply_link_rewrites(&rewrites).await,
                Err(Error::LinksNotUpdated { links: 1, notes: vec![path("Trip.md")], cause: None })
            );
            assert_eq!(text(&vault, "Trip.md").await, "[[Rome]] [a](Rome%20%5B1%5D.md)");
            assert_eq!(text(&vault, "Other.md").await, "[b](Rome%20%5B1%5D.md)");
        }

        async fn a_link_that_moved_or_cannot_be_read_is_reported_and_the_others_are_updated() {
            let files = [
                (".rocky/settings.json", ON.as_bytes()),
                ("Rome.md", b"".as_slice()),
                ("A latin.md", b"caf\xe9 [[Rome]]".as_slice()),
                ("Moved.md", b"[[Rome]]".as_slice()),
                ("Trip.md", b"[[Rome]]".as_slice()),
            ];
            let mut vault = Vault::open(MemoryStorage::with_files(files)).await.unwrap();
            let rewrites = vault.rename_rewrites(&path("Rome.md"), "Roma").await.unwrap();
            assert_eq!(rewrites.len(), 3);
            vault.rename(&path("Rome.md"), "Roma").await.unwrap();
            vault.write_note(&path("Moved.md"), "Now later: [[Rome]]").await.unwrap();

            assert_eq!(
                vault.apply_link_rewrites(&rewrites).await,
                Err(Error::LinksNotUpdated {
                    links: 2,
                    notes: vec![path("A latin.md"), path("Moved.md")],
                    cause: Some("storage error: \"A latin.md\" is not UTF-8 text".to_owned()),
                })
            );
            assert_eq!(text(&vault, "Trip.md").await, "[[Roma]]");
        }

        async fn a_bare_name_stays_bare_when_a_note_in_a_folder_is_renamed() {
            let mut vault = Vault::open(with_plugin(&[
                ("Places/Rome.md", ""),
                ("Work/Bari.md", ""),
                ("Mark.md", "[[Rome]] [a](Rome.md) [[Places/Rome]] #link"),
                ("Typst.typ", "#link(\"Rome\")[t]"),
            ]))
            .await
            .unwrap();

            rename(&mut vault, "Places/Rome.md", "Roma").await;
            assert_eq!(text(&vault, "Mark.md").await, "[[Roma]] [a](Roma.md) [[Roma]] #link");
            assert_eq!(text(&vault, "Typst.typ").await, "#link(\"Roma\")[t]");

            // The name alone would be ambiguous.
            rename(&mut vault, "Places/Roma.md", "Bari").await;
            assert_eq!(
                text(&vault, "Mark.md").await,
                "[[Places/Bari]] [a](Places/Bari.md) [[Places/Bari]] #link"
            );
        }

        async fn a_rewritten_link_that_reads_as_another_did_is_not_reported() {
            let mut vault = Vault::open(with_plugin(&[
                ("God.md", ""),
                ("Spirit.md", "---\naliases: [Lord]\n---\n"),
                ("Mark.md", "[[God]] [[Lord]]"),
            ]))
            .await
            .unwrap();

            rename(&mut vault, "God.md", "Lord").await;

            assert_eq!(text(&vault, "Mark.md").await, "[[Lord]] [[Spirit]]");
        }

        async fn links_follow_a_rename_that_only_changes_case() {
            let mut vault = Vault::open(with_plugin(&[
                ("Places/rome.md", "---\naliases: [Urbs]\n---\n"),
                ("Mark.md", "[[rome]] [[Rome]] [a](./Places/rome.md) [[Urbs]]"),
            ]))
            .await
            .unwrap();

            rename(&mut vault, "Places/rome.md", "Rome").await;

            assert_eq!(
                text(&vault, "Mark.md").await,
                "[[Rome]] [[Rome]] [a](Rome.md) [[Urbs]]"
            );
        }

        async fn a_link_by_name_follows_a_rename_even_when_the_old_name_is_an_alias() {
            let mut vault = Vault::open(with_plugin(&[
                ("Rome.md", "---\naliases: [Rome, Urbs]\n---\n"),
                ("Mark.md", "[[Rome]] [[Urbs]]"),
            ]))
            .await
            .unwrap();

            rename(&mut vault, "Rome.md", "Roma").await;

            assert_eq!(text(&vault, "Mark.md").await, "[[Roma]] [[Urbs]]");
        }

        async fn frontmatter_of_lone_carriage_returns_is_read() {
            let vault = Vault::open(with_plugin(&[
                ("City.md", "---\raliases: [Rome]\rup: \"[[Mark]]\"\r---\r# Body\r"),
                ("Mark.md", "[[Rome]]"),
            ]))
            .await
            .unwrap();

            assert_eq!(vault.backlinks(&path("City.md")).await.unwrap(), [path("Mark.md")]);
            assert_eq!(vault.backlinks(&path("Mark.md")).await.unwrap(), [path("City.md")]);
            assert_eq!(vault.note_headings(&path("City.md")).len(), 1);
        }

        async fn a_link_that_an_alias_or_a_second_name_would_catch_is_rewritten() {
            let mut vault = Vault::open(with_plugin(&[
                ("God.md", ""),
                ("Spirit.md", "---\naliases: [God]\n---\n"),
                ("Work/Lord.md", ""),
                ("Mark.md", "[[God]] [a](God.md) [[Lord]]"),
            ]))
            .await
            .unwrap();

            rename(&mut vault, "God.md", "Lord").await;

            assert_eq!(text(&vault, "Mark.md").await, "[[/Lord]] [a](/Lord.md) [[Work/Lord]]");
        }

        async fn a_stale_markdown_rewrite_is_skipped() {
            let mut vault = Vault::open(with_plugin(&[("Ideas.md", ""), ("Mark.md", "[a](Ideas.md)")]))
                .await
                .unwrap();
            let rewrites = vault.rename_rewrites(&path("Ideas.md"), "Plans").await.unwrap();
            vault.rename(&path("Ideas.md"), "Plans").await.unwrap();
            vault.write_note(&path("Mark.md"), "edited: [a](Other.md)").await.unwrap();

            vault.apply_link_rewrites(&rewrites).await.unwrap();

            assert_eq!(text(&vault, "Mark.md").await, "edited: [a](Other.md)");
        }
    }
}

//! Seam 1 (spec #76, issue #96): Markdown notes in the vault, through the
//! `rocky-core` public API against the in-memory storage backend. Every test
//! runs natively and on wasm32. The Markdown plugin is off by default; a
//! vault turns it on with `enabledPlugins` (ADR-0029, ADR-0031).

mod support;

use rocky_core::{DocumentType, MemoryStorage, NodeKind, TreeNode, Vault, VaultPath};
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

    const NOTE: &str = "---\ntitle: Big Ideas\naliases:\n  - Thoughts\ntags: [a, b]\nowner: Ana\n---\n# Body\n";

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
        assert_eq!(&NOTE[header.range().unwrap()], "---\ntitle: Big Ideas\naliases:\n  - Thoughts\ntags: [a, b]\nowner: Ana\n---");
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
        assert!(NoteHeader::parse_as(typst, HeaderFormat::Markdown).properties().is_empty());
        assert!(NoteHeader::parse_as(NOTE, HeaderFormat::Typst).properties().is_empty());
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

        let added = properties.write_as("# Body\n", HeaderFormat::Markdown).unwrap();
        assert_eq!(added, "---\ntitle: Hi\n---\n# Body\n");

        properties.set("tags", Value::List(vec![Value::String("x".into())]));
        let replaced = properties.write_as(NOTE, HeaderFormat::Markdown).unwrap();
        assert!(replaced.starts_with("---\ntitle: Hi\ntags:\n- x\n---\n# Body"));
        assert!(replaced.ends_with("# Body\n"));

        let removed = Properties::default().write_as(&added, HeaderFormat::Markdown).unwrap();
        assert_eq!(removed, "# Body\n");
    }

    #[test]
    fn writing_into_never_closed_frontmatter_is_refused() {
        let mut properties = Properties::default();
        properties.set("title", Value::String("Hi".into()));
        assert!(properties.write_as("---\ntitle: A\nbody", HeaderFormat::Markdown).is_err());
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

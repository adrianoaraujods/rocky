//! Files that are hard to read: a vault of code projects has some that a tool
//! made or that are no notes at all, and one of them must not keep the vault
//! from opening. Nothing here looks at a clock. Where each mark is looked for
//! through the rest of the text, every one of these takes a minute or more.

mod support;

use rocky_core::{
    MemoryStorage, Vault, VaultPath, extract_markdown_headings, extract_markdown_links,
};
use support::async_test;

const ON: &str = r#"{ "enabledPlugins": ["markdown", "excalidraw", "spreadsheet"] }"#;

fn vault_of(files: &[(&str, &str)]) -> MemoryStorage {
    let settings = (".rocky/settings.json", ON.as_bytes());
    let files = files.iter().map(|(path, text)| (*path, text.as_bytes()));
    MemoryStorage::with_files(std::iter::once(settings).chain(files))
}

/// About 100 KB of `unit`.
fn many(unit: &str) -> String {
    unit.repeat(100_000 / unit.len())
}

async_test! {
    async fn what_opens_in_markdown_and_never_closes() {
        let openers = [
            "[", "[a ", "[[", "[[a ", "![", "[a](", "[a](<", "[a](b (", "[a][", "[a](b)[", "[`", "[$",
            "<!-- ", "<?", "<![CDATA[", "<!A ", "<a b=\"c\" ", "<a b", "`` ` ", "$$ $", "|[[a",
            "%%a", "%%a\n", "[a]: b (\n", "[a]: b\n%%\n", "- ", "+ - * ", "> ", "$$a\n", "# [[a",
        ];
        for opener in openers {
            for before in ["", "a ", "<a ", "[a ", "<div>\n", "|a|\n|-|\n|"] {
                let text = format!("{before}{}", many(opener));
                extract_markdown_links(&text);
                extract_markdown_headings(&text);
            }
        }
    }

    async fn lines_deep_in_lists_and_quotes() {
        let deep = 2_000;
        let list = format!("{}a\n", "- ".repeat(deep));
        let quote = format!("{}a\n", "> ".repeat(deep));
        let indented = format!("{}a\n", "  ".repeat(deep));
        for text in [
            format!("{list}{}", "\n".repeat(100_000)),
            format!("{list}{}", indented.repeat(25)),
            format!("{quote}{}", many("a\n")),
            format!("{quote}{}", quote.repeat(25)),
        ] {
            assert_eq!(extract_markdown_links(&text), []);
        }
        // Still in the innermost item, after all those blank lines.
        let text = format!("{list}{}{}[[Ideas]]", "\n".repeat(1_000), "  ".repeat(deep));
        assert_eq!(extract_markdown_links(&text).len(), 1);
    }

    async fn many_of_a_kind_in_one_note() {
        let nested = format!("{}{}", "[".repeat(20_000), "](Ideas)".repeat(20_000));
        assert_eq!(extract_markdown_links(&nested).len(), 20_000);
        let row = format!("|a|b|\n|-|-|\n{}]]", "|[[a".repeat(20_000));
        assert_eq!(extract_markdown_links(&row).len(), 1);
        let definitions: String = (0..5_000).map(|at| format!("[n{at}]: N{at}\n")).collect();
        let html = "<!--\n[x]: Ideas\n-->\n\n".repeat(5_000);
        assert_eq!(extract_markdown_links(&format!("{definitions}\n{html}[n7]")).len(), 1);
    }

    async fn thousands_of_properties() {
        let keys: String = (0..20_000).map(|at| format!("key{at}: 1\n")).collect();
        let note = format!("---\n{keys}title: Ideas\nkey7: 2\n---\n");
        let storage = vault_of(&[("Ideas.md", &note)]);
        let vault = Vault::open(storage).await.unwrap();
        // One key twice: YAML that is refused, and a note that is there.
        assert_eq!(vault.list_notes().len(), 1);
        let entries: String = (0..20_000).map(|at| format!("\"key{at}\": 1,")).collect();
        let drawing = format!(
            r#"{{"type":"excalidraw","elements":[],"properties":{{{entries}"title":"Plan"}}}}"#
        );
        let vault = Vault::open(vault_of(&[("Plan.excalidraw", &drawing)])).await.unwrap();
        assert_eq!(vault.list_notes()[0].title.as_deref(), Some("Plan"));
    }

    async fn a_typst_note_as_deep_as_it_is_long() {
        let link = "= Heading\n#link(\"Ideas\")\n";
        for chain in [".a", "+1", "(a)", "[a]", " and a", "!=a"] {
            let header = "/*---\ntitle: Deep down\naliases: [Below]\n---*/\n";
            let text = format!("{header}{link}#(a{})\n", chain.repeat(50_000));
            let storage = vault_of(&[("Ideas.typ", ""), ("Deep.typ", &text)]);
            let vault = Vault::open(storage).await.unwrap();
            let [ideas, deep] = ["Ideas.typ", "Deep.typ"].map(|path| VaultPath::new(path).unwrap());
            let unread = vault.unread_links();
            if cfg!(target_arch = "wasm32") {
                // There is no room for it, and whoever renames a note is told.
                assert_eq!(unread[0].path, deep);
                assert_eq!(unread[0].reason, "is nested too deeply");
                assert_eq!(vault.unreadable()[0].path, deep);
            } else {
                assert!(unread.is_empty());
                assert_eq!(vault.backlinks(&ideas).await.unwrap(), std::slice::from_ref(&deep));
            }
            assert_eq!(vault.search("heading").await.unwrap().len(), 1);
            assert_eq!(vault.title(&deep).await.unwrap(), "Deep down");
            assert!(vault.list_notes().iter().any(|note| note.aliases == ["Below"]));
        }
    }

    async fn thousands_of_files_and_aliases_with_one_name() {
        let mut files = Vec::new();
        for at in 0..1_500 {
            let text = format!(
                "---\naliases: [same]\nparents: [README]\n---\n[[README]] [[same]] [[P{at}/readme]] [x](LICENSE)"
            );
            files.push((format!("p{at}/README.md"), text));
            files.push((format!("p{at}/LICENSE"), String::new()));
        }
        let files: Vec<_> = files.iter().map(|(path, text)| (path.as_str(), text.as_str())).collect();
        let mut vault = Vault::open(vault_of(&files)).await.unwrap();
        let [one, other] = ["p1/README.md", "p2/README.md"].map(|path| VaultPath::new(path).unwrap());
        assert_eq!(vault.backlinks(&one).await.unwrap(), []);
        assert_eq!(vault.rename_rewrites(&one, "Plans").await.unwrap().len(), 1);
        // What a name leads to is known only until a file comes or goes.
        vault.write_note(&other, "[[p1/README]] [[p3/Plans]]").await.unwrap();
        assert_eq!(vault.backlinks(&one).await.unwrap(), std::slice::from_ref(&other));
        let gone = VaultPath::new("p1").unwrap();
        vault.trash(&gone).await.unwrap();
        assert_eq!(vault.backlinks(&one).await.unwrap(), []);
    }

    async fn notes_that_are_all_under_each_other() {
        let parents: String = (0..40).map(|at| format!("  - n{at}\n")).collect();
        let note = format!("---\nparents:\n{parents}---\n");
        let names: Vec<String> = (0..40).map(|at| format!("n{at}.md")).collect();
        let files: Vec<_> = names.iter().map(|name| (name.as_str(), note.as_str())).collect();
        let vault = Vault::open(vault_of(&files)).await.unwrap();
        let tree = vault.tree();
        let (mut nodes, mut cut) = (0, 0);
        let mut left = vec![&tree];
        while let Some(node) = left.pop() {
            nodes += 1;
            cut += usize::from(node.cut_short);
            assert!(!node.cut_short || node.children.is_empty());
            left.extend(&node.children);
        }
        assert!((40..25_000).contains(&nodes), "{nodes}");
        assert!(cut > 0);
    }

    async fn a_folder_as_deep_as_a_path_can_be() {
        let folder = "a/".repeat(2_000);
        let files = [("Ideas.md", "[[Deep]]"), (&format!("{folder}Deep.md"), "[[Ideas]]")];
        let vault = Vault::open(vault_of(&files)).await.unwrap();
        assert_eq!(vault.backlinks(&VaultPath::new("Ideas.md").unwrap()).await.unwrap().len(), 1);
        let tree = vault.tree();
        let (mut node, mut deep) = (&tree, 0);
        while let Some(folder) = node.children.iter().find(|child| child.name == "a") {
            (node, deep) = (folder, deep + 1);
        }
        assert_eq!((deep, node.children[0].name.as_str()), (2_000, "Deep.md"));
    }

    async fn thousands_of_links_to_a_renamed_note_and_one_that_cannot_follow() {
        // A `[[…]]` cannot hold the new name, and a link with `<…>` can.
        let links = 3_000;
        let text = format!("{}[[Ideas]]\n{}", "[a](Ideas.md)\n".repeat(links), "[a](Ideas.md)\n".repeat(links));
        let mut vault = Vault::open(vault_of(&[("Ideas.md", ""), ("Links.md", &text)])).await.unwrap();
        let ideas = VaultPath::new("Ideas.md").unwrap();
        let rewrites = vault.rename_rewrites(&ideas, "a]] b").await.unwrap();
        assert_eq!(rewrites.len(), 2 * links + 1);
        vault.rename(&ideas, "a]] b").await.unwrap();
        let error = vault.apply_link_rewrites(&rewrites).await.unwrap_err();
        assert!(error.to_string().starts_with("1 link still"), "{error}");
        let links_to = vault.read_note(&VaultPath::new("Links.md").unwrap()).await.unwrap();
        assert_eq!(links_to.matches("Ideas").count(), 1);
    }

    async fn a_typst_note_with_megabytes_of_numbers() {
        // More marks than a chain may be long, in a tree of a few levels.
        let numbers = if cfg!(target_arch = "wasm32") { 5_000 } else { 100_000 };
        let text = format!("#link(\"Ideas\")\n#let data = (\n{})\n", "  (1.25, -3.5),\n".repeat(numbers));
        let vault = Vault::open(vault_of(&[("Ideas.typ", ""), ("Data.typ", &text)])).await.unwrap();
        assert!(vault.unread_links().is_empty());
        assert_eq!(vault.backlinks(&VaultPath::new("Ideas.typ").unwrap()).await.unwrap().len(), 1);
    }
}

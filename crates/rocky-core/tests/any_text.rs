//! A vault holds files from anywhere, and whatever is in one of them, reading
//! it must not fail the vault: a panic there ends the whole app.

mod support;

use rocky_core::{
    MemoryStorage, Storage as _, Vault, VaultPath, extract_markdown_headings,
    extract_markdown_links,
};
use support::async_test;

/// What a note is made of, and characters of every length in UTF-8.
const PIECES: &[&str] = &[
    "é",
    "и",
    "😀",
    "\u{2028}",
    "\u{a0}",
    "\u{feff}",
    "\0",
    "\n",
    "\n",
    "\n\n",
    "\r\n",
    "> ",
    "- ",
    "1. ",
    "    ",
    "\t",
    "# ",
    "= ",
    "==",
    "*",
    "_",
    "~~",
    "`",
    "```",
    "~~~",
    "$",
    "$$",
    "%%",
    "[",
    "]",
    "[[",
    "]]",
    "(",
    ")",
    "](",
    "![[",
    "|",
    "\\",
    "<",
    "</",
    ">",
    "<!--",
    "-->",
    "<script>",
    "</script>",
    "<div>",
    "<pre>",
    "</pre>",
    "<img src=\"",
    "<a href=",
    "\"",
    "'",
    "[x]: ",
    "^",
    "{#",
    "}",
    "http://",
    "a",
    "word ",
    "---\n",
    "===",
    "/*---\n",
    "---*/\n",
    "parents: ",
    "aliases: [",
    "title: ",
    "links: [[",
    "&amp;",
    "%20",
    "%",
    "//",
    "/*",
    "*/",
    "#link(\"",
    "#import \"",
    "#image(",
    "<label>",
    "{\"type\":\"excalidraw\",\"elements\":[",
    "\",",
];

const ON: &str = r#"{ "enabledPlugins": ["markdown", "excalidraw", "spreadsheet"] }"#;

async_test! {
    async fn a_note_that_ends_in_html_and_a_character_of_several_bytes() {
        for text in ["<div>é", "text\n\n<p>© 2026 Ребята", "> <div>😀", "<!-- é"] {
            assert_eq!(extract_markdown_headings(text), []);
            assert_eq!(extract_markdown_links(text), []);
        }
    }

    async fn a_vault_opens_whatever_its_files_say() {
        // xorshift, so that a failure comes back.
        let mut state = 88_172_645_463_325_252_u64;
        let mut below = |limit: usize| {
            state ^= state << 13;
            state ^= state >> 7;
            state ^= state << 17;
            usize::try_from(state % limit as u64).unwrap()
        };
        for _ in 0..100 {
            let storage = MemoryStorage::with_files([(".rocky/settings.json", ON.as_bytes())]);
            for file in 0..40 {
                let text: String = (0..=below(25)).map(|_| PIECES[below(PIECES.len())]).collect();
                let extension = ["md", "md", "typ", "excalidraw", "csv"][file % 5];
                let path = VaultPath::new(&format!("folder/{file}.{extension}")).unwrap();
                storage.write(&path, text.as_bytes()).await.unwrap();
            }
            let vault = Vault::open(storage).await.unwrap();
            assert_eq!(vault.tree().children[0].children.len(), 40);
            for note in vault.list_notes() {
                vault.backlinks(&note.path).await.unwrap();
            }
        }
    }
}

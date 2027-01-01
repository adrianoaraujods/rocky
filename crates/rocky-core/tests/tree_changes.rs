//! What is sent of the tree after a change (`Vault::tree_since`): only the
//! folders that list something else, which make the same tree as all of it.
//! Runs natively and on wasm32.

mod support;

use std::collections::BTreeMap;

use rocky_core::{
    MemoryStorage, NodeKind, Settings, Storage as _, TreeChanges, TreeNode, Vault, VaultPath,
};
use support::async_test;

fn path(path: &str) -> VaultPath {
    VaultPath::new(path).unwrap()
}

fn storage(files: &[(&str, &str)]) -> MemoryStorage {
    MemoryStorage::with_files(files.iter().map(|(path, text)| (*path, text.as_bytes())))
}

/// A page that shows the tree: `tree.ts` in `@rocky/client` does the same.
struct Page {
    revision: String,
    tree: TreeNode,
}

impl Page {
    fn new(vault: &mut Vault<MemoryStorage>) -> Self {
        let TreeChanges {
            revision, whole, ..
        } = vault.tree_since(None);
        Self {
            revision,
            tree: whole.unwrap(),
        }
    }

    /// Takes the changes; gives the folders that were sent, or `None` when all
    /// of the tree was.
    fn update(&mut self, vault: &mut Vault<MemoryStorage>) -> Option<Vec<String>> {
        let changes = vault.tree_since(Some(&self.revision));
        self.revision = changes.revision;
        let sent = changes.folders.iter().map(|f| f.path.to_string()).collect();
        let whole = changes.whole.is_some();
        if let Some(tree) = changes.whole {
            self.tree = tree;
        }
        for folder in changes.folders {
            let known = at(&mut self.tree, &folder.path);
            let mut inside: BTreeMap<_, _> = std::mem::take(&mut known.children)
                .into_iter()
                .filter(is_home)
                .map(|child| (child.path, (child.children, child.extras)))
                .collect();
            known.children = folder.children;
            known.extras = folder.extras;
            for child in &mut known.children {
                if is_home(child) {
                    assert!(child.children.is_empty());
                    (child.children, child.extras) = inside.remove(&child.path).unwrap_or_default();
                }
            }
        }
        (!whole).then_some(sent)
    }
}

/// Whether `node` is a folder with what is in it: a clone comes without.
fn is_home(node: &TreeNode) -> bool {
    node.kind == NodeKind::Folder && !node.clone
}

fn at<'a>(node: &'a mut TreeNode, path: &VaultPath) -> &'a mut TreeNode {
    if node.path == *path {
        return node;
    }
    let child = node
        .children
        .iter_mut()
        .find(|child| is_home(child) && path.starts_with(&child.path))
        .expect("outer folders come first");
    at(child, path)
}

/// Pseudo-random numbers, the same each time.
struct Random(u64);

impl Random {
    fn below(&mut self, end: usize) -> usize {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        (self.0 % end as u64) as usize
    }

    fn of<'a>(&mut self, items: &[&'a str]) -> &'a str {
        items[self.below(items.len())]
    }
}

async_test! {
    async fn an_added_file_sends_its_folder_alone() {
        let files: Vec<_> = (0..200).map(|n| format!("Area {}/{n}.js", n / 10)).collect();
        let files: Vec<_> = files.iter().map(|file| (file.as_str(), "")).collect();
        let storage = storage(&files);
        let mut vault = Vault::open(storage.clone()).await.unwrap();
        let mut page = Page::new(&mut vault);
        assert_eq!(page.update(&mut vault), Some(vec![]));

        storage.write(&path("Area 3/new.js"), b"").await.unwrap();
        vault.rescan().await.unwrap();

        assert_eq!(page.update(&mut vault).unwrap(), ["Area 3"]);
        assert_eq!(page.tree, vault.tree());
        assert_eq!(page.update(&mut vault), Some(vec![]));
    }

    // Other programs save files far more often than they add any.
    async fn a_changed_file_sends_nothing() {
        let storage = storage(&[("a/main.js", ""), ("Ideas.typ", "= Ideas"), ("b/x.js", "")]);
        let mut vault = Vault::open(storage.clone()).await.unwrap();
        let mut page = Page::new(&mut vault);

        storage.write(&path("a/main.js"), b"new").await.unwrap();
        storage.write(&path("Ideas.typ"), b"= Plans").await.unwrap();
        vault.rescan().await.unwrap();
        vault.write_note(&path("Ideas.typ"), "= More").await.unwrap();

        assert_eq!(page.update(&mut vault), Some(vec![]));
    }

    // Each of them names a few of the others.
    async fn a_name_many_notes_have_sends_only_the_folder_it_came_to() {
        let files: Vec<_> = (0..300).map(|n| format!("p{n:03}/Read.typ")).collect();
        let files: Vec<_> = files.iter().map(|file| (file.as_str(), "")).collect();
        let storage = storage(&files);
        let mut vault = Vault::open(storage.clone()).await.unwrap();
        let mut page = Page::new(&mut vault);

        storage.write(&path("p100/lib/Read.typ"), b"").await.unwrap();
        vault.rescan().await.unwrap();

        assert_eq!(page.update(&mut vault).unwrap(), ["p100", "p100/lib"]);
        assert_eq!(page.tree, vault.tree());

        // One of those that the others name.
        storage.delete(&path("p004/Read.typ")).await.unwrap();
        vault.rescan().await.unwrap();
        page.update(&mut vault);
        assert_eq!(page.tree, vault.tree());
    }

    async fn a_note_named_as_the_file_of_another_does_not_share_its_name() {
        let more: Vec<_> = (0..20).map(|n| format!("More/{n}.js")).collect();
        let mut files: Vec<_> = more.iter().map(|file| (file.as_str(), "")).collect();
        files.push((".rocky/settings.json", r#"{"enabledPlugins":["markdown"]}"#));
        files.extend([("a/Plan.md", ""), ("b/Plan.md.typ", "")]);
        let storage = storage(&files);
        let mut vault = Vault::open(storage.clone()).await.unwrap();
        assert_eq!(vault.list_notes().len(), 2);
        let mut page = Page::new(&mut vault);

        storage.write(&path("b/new.js"), b"").await.unwrap();
        vault.rescan().await.unwrap();

        assert_eq!(page.update(&mut vault).unwrap(), ["b"]);
        assert_eq!(page.tree, vault.tree());
    }

    async fn a_revision_of_another_opening_gets_the_whole_tree() {
        let storage = storage(&[("a/main.js", ""), ("Ideas.typ", "")]);
        let mut vault = Vault::open(storage.clone()).await.unwrap();
        let mut page = Page::new(&mut vault);

        let mut again = Vault::open(storage).await.unwrap();
        assert_eq!(page.update(&mut again), None);
        for unknown in ["", "nonsense", "1:2", ":", &format!("{}9", page.revision)] {
            assert!(again.tree_since(Some(unknown)).whole.is_some(), "{unknown}");
        }
    }

    // Which files are notes, and which there are, follows the settings.
    async fn changed_settings_send_the_whole_tree() {
        let storage = storage(&[("a/Ideas.md", ""), ("b/Ideas.md", "")]);
        let mut vault = Vault::open(storage).await.unwrap();
        let mut page = Page::new(&mut vault);

        let settings = Settings { ignore: vec!["b".into()], ..vault.settings().clone() };
        vault.write_settings(settings).await.unwrap();

        assert_eq!(page.update(&mut vault), None);
        assert_eq!(page.tree, vault.tree());
    }

    async fn what_the_page_can_tell_by_itself_is_not_sent() {
        let vault = Vault::open(storage(&[
            ("A/x.js", ""),
            ("A/Ideas.typ", ""),
            ("B/.rocky.json", r#"{"items":["/A/Ideas.typ"]}"#),
        ]))
        .await
        .unwrap();

        let sent = serde_json::to_value(vault.tree_since(None).whole).unwrap();

        assert_eq!(
            sent,
            serde_json::json!({
                "name": "", "path": "", "kind": "folder", "children": [
                    { "name": "A", "kind": "folder", "children": [
                        { "name": "Ideas.typ", "kind": "note" },
                        { "name": "x.js" },
                    ] },
                    { "name": "B", "kind": "folder", "children": [
                        // It is not where its name says.
                        {
                            "name": "Ideas.typ", "path": "A/Ideas.typ", "kind": "note",
                            "clone": true, "cloneParent": "B",
                        },
                        { "name": ".rocky.json" },
                    ] },
                ],
            })
        );
    }

    async fn a_note_is_listed_with_its_icon() {
        let vault = Vault::open(storage(&[
            (".rocky/settings.json", r#"{ "enabledPlugins": ["markdown", "excalidraw"] }"#),
            ("Book.typ", "/*---\nicon: ' book-open '\n---*/\n"),
            ("Flag.md", "---\nicon: \u{1f1e7}\u{1f1f7}\n---\n"),
            (
                "Plan.excalidraw",
                r#"{ "properties": { "icon": "map" }, "type": "excalidraw", "elements": [] }"#,
            ),
            ("A/A.typ", "/*---\nicon: Hello World\n---*/\n"),
            ("Empty.md", "---\nicon: ' '\n---\n"),
            ("List.md", "---\nicon: [a]\n---\n"),
            ("None.md", ""),
            ("Number.md", "---\nicon: 5\n---\n"),
        ]))
        .await
        .unwrap();

        let sent = serde_json::to_value(vault.tree_since(None).whole).unwrap();

        assert_eq!(
            sent["children"],
            serde_json::json!([
                {
                    "name": "A", "kind": "folder",
                    "folderNote": "A/A.typ", "folderNoteIcon": "Hello World",
                },
                { "name": "Book.typ", "kind": "note", "icon": "book-open" },
                { "name": "Empty.md", "kind": "note" },
                { "name": "Flag.md", "kind": "note", "icon": "\u{1f1e7}\u{1f1f7}" },
                { "name": "List.md", "kind": "note" },
                { "name": "None.md", "kind": "note" },
                { "name": "Number.md", "kind": "note" },
                { "name": "Plan.excalidraw", "kind": "note", "icon": "map" },
            ])
        );
    }

    async fn a_changed_icon_sends_the_folders_that_list_the_note() {
        let files: Vec<_> = (0..200).map(|n| format!("Area {}/{n}.js", n / 10)).collect();
        let mut files: Vec<_> = files.iter().map(|file| (file.as_str(), "")).collect();
        files.push(("Area 3/Ideas.typ", ""));
        files.push(("Area 5/.rocky.json", r#"{"items":["/Area 3/Ideas.typ"]}"#));
        let mut vault = Vault::open(storage(&files)).await.unwrap();
        let mut page = Page::new(&mut vault);
        let ideas = path("Area 3/Ideas.typ");

        let with_icon = "/*---\nicon: map\n---*/\n";
        vault.write_note(&ideas, with_icon).await.unwrap();
        let sent = page.update(&mut vault).unwrap();
        assert!(["Area 3", "Area 5"].iter().all(|folder| sent.iter().any(|s| s == folder)));
        assert!(sent.len() < 5, "{sent:?}");
        assert_eq!(page.tree, vault.tree());

        vault.write_note(&ideas, &format!("{with_icon}more")).await.unwrap();
        assert_eq!(page.update(&mut vault), Some(vec![]));
    }

    async fn the_changes_always_make_the_same_tree() {
        const FOLDERS: &[&str] =
            &["", "A", "A/A", "A/B", "B", "B/C", "B/C/A", "A-1", "Ideas", "Ideas/Deep"];
        const NAMES: &[&str] = &[
            "A.typ", "B.typ", "C.typ", "ideas.typ", "Ideas.typ", "Deep.typ", "x.js", "y.js",
            "what?.typ",
        ];
        const TEXTS: &[&str] = &[
            "", "", "",
            "/*---\naliases: [other]\n---*/\n",
            "/*---\ntitle: Mine\naliases: [A]\n---*/\n",
            "/*---\nicon: map\n---*/\n",
            "/*---\ntitle: Mine\nicon: hi\n---*/\n",
        ];
        const SETTINGS: &[&str] = &[
            r#"{"items":["/A","/B/B.typ","/Ideas.typ"]}"#,
            r#"{"items":["/A/B","A.typ","/Ideas/Deep","/x.js"]}"#,
            r#"{"items":[{"path":"/A/A.typ","showAs":"Mine"},"/B/C/ideas.typ"]}"#,
            r#"{"items":["/Ideas",{"separator":"More"}],"index":"C.typ"}"#,
            r#"{"title":"Depths","icon":"map"}"#,
        ];
        let mut parts = 0;
        for seed in 1..=30 {
            let mut random = Random(seed * 0x9e37_79b9);
            // Enough that a change is not most of it.
            let more: Vec<_> = (0..60).map(|n| format!("More {}/{n}.js", n / 6)).collect();
            let storage = storage(&more.iter().map(|m| (m.as_str(), "")).collect::<Vec<_>>());
            let mut vault = Vault::open_listed(storage.clone()).await.unwrap();
            let mut pages = [Page::new(&mut vault), Page::new(&mut vault)];
            for step in 0..40 {
                for _ in 0..=random.below(3) {
                    let folder = random.of(FOLDERS);
                    let file = path(&format!("{folder}/{}", random.of(NAMES)).replace("//", "/"));
                    let text = random.of(TEXTS);
                    // Those that cannot be done change nothing.
                    match random.below(11) {
                        0..3 => drop(storage.write(&file, text.as_bytes()).await),
                        3 => drop(storage.delete(&file).await),
                        4 if !folder.is_empty() => drop(storage.delete(&path(folder)).await),
                        5 => drop(vault.move_to(&file, &path(random.of(FOLDERS))).await),
                        6 => drop(vault.rename(&path(folder), random.of(&["A", "C", "Ideas"])).await),
                        7 => drop(vault.trash(&file).await),
                        8 | 9 => {
                            let settings = path(&format!("{folder}/.rocky.json"));
                            let text = random.of(SETTINGS);
                            drop(storage.write(&settings, text.as_bytes()).await);
                        }
                        _ => drop(vault.write_note(&file, text).await),
                    }
                }
                if random.below(4) > 0 {
                    vault.rescan().await.unwrap();
                }
                // One of them looks less often.
                for (index, page) in pages.iter_mut().enumerate() {
                    if index == 0 || random.below(3) == 0 {
                        parts += usize::from(page.update(&mut vault).is_some());
                        assert_eq!(page.tree, vault.tree(), "seed {seed}, step {step}");
                    }
                }
            }
            // What the index kept up to date is what it would read now.
            vault.rescan().await.unwrap();
            let fresh = Vault::open(storage).await.unwrap();
            assert_eq!(vault.tree(), fresh.tree(), "seed {seed}");
        }
        assert!(parts > 500, "only {parts} were sent in part");
    }
}

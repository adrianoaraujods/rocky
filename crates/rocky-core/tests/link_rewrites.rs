//! Seam 1 (spec #38, Testing Decisions): rename-safe links (issue #67) —
//! planning the link rewrites a rename or move would make, previewing them
//! on a storage-less copy of the index, and applying them, through the
//! `rocky-core` public API against the in-memory storage backend. Every test
//! runs natively and on wasm32.

mod support;

use rocky_core::{Error, LinkRewrite, MemoryStorage, Storage, Vault, VaultPath};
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

async fn markdown_vault(files: &[(&str, &str)]) -> Vault<MemoryStorage> {
    let settings = (
        ".rocky/settings.json",
        r#"{ "enabledPlugins": ["markdown"] }"#,
    );
    vault(&[files, &[settings]].concat()).await
}

async fn read(vault: &Vault<MemoryStorage>, note: &str) -> String {
    vault.read_note(&path(note)).await.unwrap()
}

/// Renames and updates the links, as the app does.
async fn rename(
    vault: &mut Vault<MemoryStorage>,
    from: &str,
    name: &str,
) -> rocky_core::Result<()> {
    let rewrites = vault.rename_rewrites(&path(from), name).await?;
    vault.rename(&path(from), name).await?;
    vault.apply_link_rewrites(&rewrites).await
}

async fn move_to(vault: &mut Vault<MemoryStorage>, from: &str, to: &str) -> rocky_core::Result<()> {
    let rewrites = vault.move_rewrites(&path(from), &path(to)).await?;
    vault.move_to(&path(from), &path(to)).await?;
    vault.apply_link_rewrites(&rewrites).await
}

/// Gives the note at `parent` a child and updates the links, as the app does.
async fn add_child(vault: &mut Vault<MemoryStorage>, parent: &str, name: &str) {
    let child = vault.create_child_note(&path(parent), name).await.unwrap();
    vault.apply_link_rewrites(&child.rewrites).await.unwrap();
}

fn home_link(target: &str) -> String {
    format!("#link(\"{target}\")[link]")
}

fn rewrite(note: &str, range: std::ops::Range<usize>, old: &str, new: &str) -> LinkRewrite {
    LinkRewrite {
        note: path(note),
        range,
        old_target: old.to_owned(),
        new_target: new.to_owned(),
    }
}

async_test! {
    // A note linked by its bare name: the rewrite carries the link's range
    // in the note and the new name as its target.
    async fn a_renamed_notes_bare_link_is_rewritten_to_the_new_name() {
        let vault = vault(&[("Home.typ", &home_link("Ideas")), ("Ideas.typ", "")]).await;
        let rewrites = vault
            .rename_rewrites(&path("Ideas.typ"), "Thoughts")
            .await
            .unwrap();
        assert_eq!(
            rewrites,
            vec![rewrite("Home.typ", 7..12, "Ideas", "Thoughts")]
        );
    }

    // A note linked by a vault-root path, with the link-target setting on
    // vault-root: the rewrite carries the new root path.
    async fn a_moved_notes_vault_root_link_is_rewritten_to_the_new_root_path() {
        let mut vault = vault(&[
            (".rocky/settings.json", r#"{ "linkTarget": "vault-root" }"#),
            ("Home.typ", &home_link("/A/Note.typ")),
            ("A/Note.typ", ""),
        ])
        .await;
        vault
            .create_folder(&VaultPath::ROOT, "B")
            .await
            .unwrap();
        let rewrites = vault
            .move_rewrites(&path("A/Note.typ"), &path("B"))
            .await
            .unwrap();
        assert_eq!(rewrites.len(), 1);
        assert_eq!(rewrites[0].note, path("Home.typ"));
        assert_eq!(rewrites[0].old_target, "/A/Note.typ");
        assert_eq!(rewrites[0].new_target, "/B/Note.typ");
        vault.move_to(&path("A/Note.typ"), &path("B")).await.unwrap();
        vault.apply_link_rewrites(&rewrites).await.unwrap();
        assert_eq!(
            vault.read_note(&path("Home.typ")).await.unwrap(),
            home_link("/B/Note.typ")
        );
    }

    // A relative link from a note that moves with its folder: the link
    // climbs out of the folder, so moving the folder deeper breaks it, and
    // the rewrite carries the shortest target in the new place.
    async fn a_relative_link_from_a_note_moved_with_its_folder_is_rewritten() {
        let mut vault = vault(&[
            ("A/Home.typ", &home_link("../B/Ideas.typ")),
            ("B/Ideas.typ", ""),
        ])
        .await;
        vault
            .create_folder(&VaultPath::ROOT, "Deep")
            .await
            .unwrap();
        let rewrites = vault.move_rewrites(&path("A"), &path("Deep")).await.unwrap();
        assert_eq!(rewrites.len(), 1);
        assert_eq!(rewrites[0].note, path("Deep/A/Home.typ"));
        assert_eq!(rewrites[0].old_target, "../B/Ideas.typ");
        assert_eq!(rewrites[0].new_target, "Ideas");
        vault.move_to(&path("A"), &path("Deep")).await.unwrap();
        vault.apply_link_rewrites(&rewrites).await.unwrap();
        assert_eq!(
            vault
                .read_note(&path("Deep/A/Home.typ"))
                .await
                .unwrap(),
            home_link("Ideas")
        );
    }

    // A link with a `#heading` fragment: the rewrite keeps the fragment.
    async fn a_link_with_a_heading_fragment_keeps_it() {
        let vault = vault(&[
            ("Home.typ", &home_link("Ideas#intro")),
            ("Ideas.typ", "= Intro"),
        ])
        .await;
        let rewrites = vault
            .rename_rewrites(&path("Ideas.typ"), "Thoughts")
            .await
            .unwrap();
        assert_eq!(rewrites.len(), 1);
        assert_eq!(rewrites[0].old_target, "Ideas#intro");
        assert_eq!(rewrites[0].new_target, "Thoughts#intro");
    }

    // A bare, unique name still resolves after the move: no rewrite.
    async fn a_link_to_a_spreadsheet_keeps_its_sheet_range() {
        let mut vault = markdown_vault(&[
            (
                "Home.md",
                "![[Costs.xlsx]] ![[Costs.xlsx#'A#1!B2'!A1:C3|x]] [[Costs.xlsx#Wow!!A1]]\n\n\
                 ![](Costs.xlsx#'My%20#1'!A1) [[#A1]]\n",
            ),
            ("Work/Costs.xlsx", ""),
        ])
        .await;
        rename(&mut vault, "Work/Costs.xlsx", "Spent")
            .await
            .unwrap();
        assert_eq!(
            read(&vault, "Home.md").await,
            "![[Spent.xlsx]] ![[Spent.xlsx#'A#1!B2'!A1:C3|x]] [[Spent.xlsx#Wow!!A1]]\n\n\
             ![](Spent.xlsx#'My%20#1'!A1) [[#A1]]\n",
        );
    }

    async fn a_link_that_still_resolves_after_a_move_is_not_rewritten() {
        let mut vault = vault(&[("Home.typ", &home_link("Ideas")), ("Ideas.typ", "")]).await;
        vault
            .create_folder(&VaultPath::ROOT, "Work")
            .await
            .unwrap();
        let rewrites = vault
            .move_rewrites(&path("Ideas.typ"), &path("Work"))
            .await
            .unwrap();
        assert!(rewrites.is_empty());
    }

    // Applying rewrites after a rename updates the note's text, and skips
    // a rewrite whose note no longer carries its old target at that range
    // (edited outside Rocky in the meantime).
    async fn apply_link_rewrites_updates_the_text_and_skips_a_stale_rewrite() {
        let mut vault = vault(&[("Home.typ", &home_link("Ideas")), ("Ideas.typ", "")]).await;
        let rewrites = vault
            .rename_rewrites(&path("Ideas.typ"), "Thoughts")
            .await
            .unwrap();
        vault.rename(&path("Ideas.typ"), "Thoughts").await.unwrap();
        vault.apply_link_rewrites(&rewrites).await.unwrap();
        assert_eq!(
            vault.read_note(&path("Home.typ")).await.unwrap(),
            home_link("Thoughts")
        );
        // The link is edited outside Rocky in the meantime: the rewrite is
        // stale, and applying it changes nothing.
        vault
            .write_note(&path("Home.typ"), &home_link("Other"))
            .await
            .unwrap();
        vault.apply_link_rewrites(&rewrites).await.unwrap();
        assert_eq!(
            vault.read_note(&path("Home.typ")).await.unwrap(),
            home_link("Other")
        );
    }

    // ADR-0037: a wikilink in a Typst note's properties is a link, as in a
    // Markdown note's. One in its body, in a comment or without quotes is not.
    async fn wikilinks_in_typst_properties_are_backlinks_and_follow_a_rename() {
        let trip = "/*---\r\nup:   \"[[Rome]]\"  # [[Rome]]\r\nrelated: [ '[[Rome#History|R]]', b ]\r\nnote: plain [[Rome]]\r\n---*/\r\n[[Rome]] /* [[Rome]] */ #link(\"Rome\")[Rome]\r\n";
        let mut vault = markdown_vault(&[
            ("Rome.typ", ""),
            ("Trip.typ", trip),
            ("Body.typ", "[[Rome]]\n"),
            ("List.typ", "/*---\nup: [[Rome]]\n---*/\n"),
            ("Open.typ", "/*---\nup: \"[[Rome]]\"\n"),
        ])
        .await;
        assert_eq!(vault.backlinks(&path("Rome.typ")).await.unwrap(), [path("Trip.typ")]);

        rename(&mut vault, "Rome.typ", "Ana's Rome").await.unwrap();

        assert_eq!(
            read(&vault, "Trip.typ").await,
            "/*---\r\nup:   \"[[Ana's Rome]]\"  # [[Rome]]\r\nrelated: [ '[[Ana''s Rome#History|R]]', b ]\r\nnote: plain [[Ana's Rome]]\r\n---*/\r\n[[Rome]] /* [[Rome]] */ #link(\"Ana's Rome\")[Rome]\r\n"
        );
        assert_eq!(read(&vault, "Body.typ").await, "[[Rome]]\n");
        assert_eq!(read(&vault, "List.typ").await, "/*---\nup: [[Rome]]\n---*/\n");
        assert_eq!(vault.backlinks(&path("Ana's Rome.typ")).await.unwrap(), [path("Trip.typ")]);
    }

    // A folder from elsewhere may have a name that would end the comment.
    async fn a_property_link_that_would_break_the_typst_comment_is_kept_and_reported() {
        let trip = "/*---\nup: \"[[Old/Rome]]\"\n---*/\n";
        let mut vault = vault(&[
            ("Old/Rome.typ", ""),
            ("New*/Milan.typ", ""),
            ("Trip.typ", trip),
            (".rocky/settings.json", r#"{ "linkTarget": "vault-root" }"#),
        ])
        .await;

        assert_eq!(
            move_to(&mut vault, "Old/Rome.typ", "New*").await,
            Err(Error::LinksNotUpdated { links: 1, notes: vec![path("Trip.typ")], cause: None })
        );
        assert_eq!(read(&vault, "Trip.typ").await, trip);
    }

    // It is a property as any other: a name in it is text, and a link a link.
    async fn only_the_links_in_parents_follow_and_are_backlinks() {
        let typst = "/*---\nparents:\n  - Rome   # Rome\n  - '[[Rome]]'\n  - /Rome.md\n---*/\nRome";
        let markdown = "---\r\nparents: [ \"[[./Rome|R]]\",  Rome ]\r\n---\r\n";
        let named = "/*---\nparents: [Rome, ./Rome]\n---*/\n";
        let mut vault = markdown_vault(&[
            ("Trip.typ", typst),
            ("Walk.md", markdown),
            ("Named.typ", named),
            ("Rome.md", ""),
        ])
        .await;
        let linking = [path("Trip.typ"), path("Walk.md")];
        assert_eq!(vault.backlinks(&path("Rome.md")).await.unwrap(), linking);

        rename(&mut vault, "Rome.md", "Roma").await.unwrap();

        assert_eq!(read(&vault, "Trip.typ").await, typst.replace("[[Rome]]", "[[Roma]]"));
        assert_eq!(read(&vault, "Walk.md").await, markdown.replace("[[./Rome|", "[[Roma|"));
        assert_eq!(read(&vault, "Named.typ").await, named);
        assert_eq!(vault.backlinks(&path("Roma.md")).await.unwrap(), linking);

        // Nor does a name in it hold up the first child of its note.
        add_child(&mut vault, "Named.typ", "Kid").await;
        assert_eq!(read(&vault, "Named/Named.typ").await, named);
    }

    // More notes than are written at once, some edited outside Rocky since the
    // index last looked.
    async fn many_notes_are_updated_and_the_index_follows() {
        let mut files: Vec<(String, String)> = (0..200)
            .map(|at| (format!("N{at}.typ"), home_link("Rome")))
            .collect();
        files.push(("Rome.typ".into(), String::new()));
        let storage = MemoryStorage::with_files(
            files.iter().map(|(path, text)| (path.as_str(), text.as_bytes())),
        );
        let mut vault = Vault::open(storage.clone()).await.unwrap();
        let edited = format!("Later. {}", home_link("Rome"));
        storage.write(&path("N150.typ"), edited.as_bytes()).await.unwrap();

        rename(&mut vault, "Rome.typ", "Roma").await.unwrap();

        assert_eq!(vault.backlinks(&path("Roma.typ")).await.unwrap().len(), 200);
        assert_eq!(read(&vault, "N199.typ").await, home_link("Roma"));
        assert_eq!(read(&vault, "N150.typ").await, format!("Later. {}", home_link("Roma")));
        assert_eq!(vault.rescan().await.unwrap(), None);
    }

    // The files of a folder are copied many at a time, and those too large for
    // that on their own.
    async fn a_moved_folder_keeps_every_file() {
        let mut files: Vec<(String, Vec<u8>)> = (0..150)
            .map(|at| (format!("Big/Sub {}/N{at}.typ", at % 7), vec![b'a'; at]))
            .collect();
        files.push(("Big/Sub 1/image.png".into(), vec![1; 40 * 1024 * 1024]));
        files.push(("Big/Sub 1/T.typ".into(), b"#import \"../../Lib.typ\"".to_vec()));
        files.push(("Dest/x.typ".into(), Vec::new()));
        let storage = MemoryStorage::with_files(
            files.iter().map(|(path, bytes)| (path.as_str(), bytes.as_slice())),
        );
        let mut vault = Vault::open(storage.clone()).await.unwrap();
        move_to(&mut vault, "Big", "Dest").await.unwrap();
        for (file, bytes) in &files {
            let moved = file.replace("Big/", "Dest/Big/");
            assert!(storage.read(&path(&moved)).await.unwrap().as_ref() == Some(bytes), "{moved}");
        }
        assert_eq!(storage.stat(&path("Big")).await.unwrap(), None);
        assert_eq!(vault.used_by(&path("Dest/Lib.typ")), [path("Dest/Big/Sub 1/T.typ")]);
        assert_eq!(vault.rescan().await.unwrap(), None);
    }

    // A plain note that gets its first child moves into a folder of its own
    // (ADR-0025): the links by its path, and its own by theirs, follow.
    async fn links_by_path_follow_a_note_that_gets_its_first_child() {
        let mut vault = markdown_vault(&[
            ("Work/Hub.md", "[[Hub]] [[#Top]] [n](Near.md) ![[Near]] ![p](pics/p.png) [u](../Up.md) [[Work/Near]]\n# Top"),
            ("Work/Near.md", "[h](Hub.md) [t](Hub.md#Top) [[./Hub|x]]"),
            ("Work/pics/p.png", ""),
            ("Up.md", "[[Work/Hub]] ![[Work/Hub#Top]] [[Hub]] [h](Work/Hub.md) [r](/Work/Hub.md)"),
            ("Paper.typ", "#link(\"/Work/Hub.md\")[a] #link(\"Work/Hub\")[b] #link(\"Hub\")[c]"),
            ("Props.md", "---\nabout: \"[[Work/Hub]]\"\n---\n"),
        ])
        .await;

        add_child(&mut vault, "Work/Hub.md", "Kid").await;

        assert_eq!(
            read(&vault, "Work/Hub/Hub.md").await,
            "[[Hub]] [[#Top]] [n](Near.md) ![[Near]] ![p](pics/p.png) [u](Up.md) [[Work/Near]]\n# Top"
        );
        assert_eq!(read(&vault, "Work/Near.md").await, "[h](Hub.md) [t](Hub.md#Top) [[Hub|x]]");
        assert_eq!(
            read(&vault, "Up.md").await,
            "[[Hub]] ![[Hub#Top]] [[Hub]] [h](Hub.md) [r](Hub.md)"
        );
        assert_eq!(
            read(&vault, "Paper.typ").await,
            "#link(\"Hub\")[a] #link(\"Hub\")[b] #link(\"Hub\")[c]"
        );
        assert_eq!(read(&vault, "Props.md").await, "---\nabout: \"[[Hub]]\"\n---\n");
        assert_eq!(vault.backlinks(&path("Work/Hub/Hub.md")).await.unwrap().len(), 4);
    }

    async fn links_by_path_follow_a_typst_note_that_gets_its_first_child() {
        let mut vault = vault(&[
            (".rocky/settings.json", r#"{ "linkTarget": "relative" }"#),
            ("Hub.typ", &home_link("./Near.typ")),
            ("Near.typ", &home_link("./Hub.typ")),
        ])
        .await;

        add_child(&mut vault, "Hub.typ", "Kid").await;

        assert_eq!(read(&vault, "Hub/Hub.typ").await, home_link("../Near.typ"));
        assert_eq!(read(&vault, "Near.typ").await, home_link("./Hub/Hub.typ"));
    }

    // The new child may have the name of a note the moved one links to.
    async fn a_moved_notes_links_are_not_taken_by_its_first_child() {
        let mut vault = markdown_vault(&[
            ("Hub.md", "---\nup: \"[[./Near]]\"\n---\n[n](./Near.md) [[Near]]"),
            ("Near.md", ""),
            ("Other.md", "[[Near]]"),
        ])
        .await;

        add_child(&mut vault, "Hub.md", "Near").await;

        assert_eq!(
            read(&vault, "Hub/Hub.md").await,
            "---\nup: \"[[Near.md]]\"\n---\n[n](Near.md) [[Near.md]]"
        );
        // As with any new note, a name two notes have is the user's to tell apart.
        assert_eq!(read(&vault, "Other.md").await, "[[Near]]");
    }

    async fn a_child_that_moves_nothing_rewrites_nothing() {
        let mut vault = markdown_vault(&[
            ("Hub/Hub.md", "[n](../Near.md)"),
            ("Near.md", "[h](Hub/Hub.md)"),
        ])
        .await;
        for (parent, name) in [("Hub/Hub.md", "A"), ("Hub", "B"), ("", "C")] {
            let child = vault.create_child_note(&path(parent), name).await.unwrap();
            assert!(child.rewrites.is_empty(), "{parent}");
        }
    }
}

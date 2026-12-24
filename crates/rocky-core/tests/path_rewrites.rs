//! The files Typst notes name by path (`#import`, `#include`, `image("…")`
//! and the functions that read data) follow a rename or move as links do, and
//! so do the pictures and embeds of Markdown notes. Through the `rocky-core`
//! public API against the in-memory storage backend, natively and on wasm32.

mod support;

use rocky_core::{MemoryStorage, Resolution, Vault, VaultPath};
use support::async_test;

fn path(path: &str) -> VaultPath {
    VaultPath::new(path).unwrap()
}

async fn vault(files: &[(&str, &str)]) -> Vault<MemoryStorage> {
    let settings = (
        ".rocky/settings.json",
        r#"{ "enabledPlugins": ["markdown"], "ignore": ["build"] }"#,
    );
    let files = [&[settings], files].concat();
    Vault::open(MemoryStorage::with_files(
        files.iter().map(|(path, text)| (*path, text.as_bytes())),
    ))
    .await
    .unwrap()
}

async fn read(vault: &Vault<MemoryStorage>, note: &str) -> String {
    vault.read_note(&path(note)).await.unwrap()
}

/// Renames and updates the paths, as the app does. Returns how many changed.
async fn rename(vault: &mut Vault<MemoryStorage>, from: &str, name: &str) -> usize {
    let rewrites = vault.rename_rewrites(&path(from), name).await.unwrap();
    vault.rename(&path(from), name).await.unwrap();
    vault.apply_link_rewrites(&rewrites).await.unwrap();
    assert_eq!(vault.rescan().await.unwrap(), None);
    rewrites.len()
}

async fn move_to(vault: &mut Vault<MemoryStorage>, from: &str, to: &str) -> usize {
    let rewrites = vault.move_rewrites(&path(from), &path(to)).await.unwrap();
    vault.move_to(&path(from), &path(to)).await.unwrap();
    vault.apply_link_rewrites(&rewrites).await.unwrap();
    assert_eq!(vault.rescan().await.unwrap(), None);
    rewrites.len()
}

async_test! {
    async fn a_moved_notes_paths_still_name_the_same_files() {
        let mut vault = vault(&[
            (
                "Work/Note.typ",
                "#import \"lib.typ\": *\n#include \"./parts/a.typ\"\n#image(\"../pic.png\", width: 2cm)\n",
            ),
            ("Work/lib.typ", ""),
            ("Work/parts/a.typ", ""),
            ("pic.png", ""),
            ("Old/2024/x.typ", ""),
        ])
        .await;
        assert_eq!(move_to(&mut vault, "Work/Note.typ", "Old/2024").await, 3);
        assert_eq!(
            read(&vault, "Old/2024/Note.typ").await,
            "#import \"../../Work/lib.typ\": *\n#include \"../../Work/parts/a.typ\"\n#image(\"../../pic.png\", width: 2cm)\n"
        );
        assert_eq!(vault.used_by(&path("Work/lib.typ")), [path("Old/2024/Note.typ")]);
        assert_eq!(vault.used_by(&path("pic.png")), [path("Old/2024/Note.typ")]);
        // And back: a path to a file beside the note has no `./` of its own.
        move_to(&mut vault, "Old/2024/Note.typ", "Work").await;
        assert_eq!(
            read(&vault, "Work/Note.typ").await,
            "#import \"lib.typ\": *\n#include \"parts/a.typ\"\n#image(\"../pic.png\", width: 2cm)\n"
        );
    }

    async fn a_path_written_with_a_dot_keeps_it() {
        let mut vault = vault(&[
            ("A/Note.typ", "#include \"./b.typ\""),
            ("A/b.typ", ""),
            ("A/Sub/c.typ", ""),
        ])
        .await;
        move_to(&mut vault, "A/b.typ", "A/Sub").await;
        assert_eq!(read(&vault, "A/Note.typ").await, "#include \"./Sub/b.typ\"");
    }

    async fn paths_follow_the_file_they_name() {
        let mut vault = vault(&[
            ("Home.typ", "#import \"lib/base.typ\"\n#image(\"img/a.png\")\n#csv(\"data.csv\")"),
            ("Work/Note.typ", "#import \"/lib/base.typ\": x\n#image(\"../img/a.png\")\n"),
            ("lib/base.typ", ""),
            ("img/a.png", ""),
            ("data.csv", ""),
            ("Other/x.typ", ""),
        ])
        .await;
        assert_eq!(rename(&mut vault, "lib/base.typ", "core x").await, 2);
        move_to(&mut vault, "img/a.png", "Other").await;
        move_to(&mut vault, "data.csv", "Other").await;
        assert_eq!(
            read(&vault, "Home.typ").await,
            "#import \"lib/core x.typ\"\n#image(\"Other/a.png\")\n#csv(\"Other/data.csv\")"
        );
        assert_eq!(
            read(&vault, "Work/Note.typ").await,
            "#import \"/lib/core x.typ\": x\n#image(\"../Other/a.png\")\n"
        );
    }

    async fn paths_follow_a_renamed_folder() {
        let mut vault = vault(&[
            ("Home.typ", "#include \"Parts/Parts.typ\"\n#image(\"/Parts/a.png\")"),
            ("Parts/Parts.typ", "#include \"b.typ\"\n#include \"../Home.typ\""),
            ("Parts/b.typ", ""),
            ("Parts/a.png", ""),
        ])
        .await;
        assert_eq!(rename(&mut vault, "Parts", "Pieces").await, 2);
        assert_eq!(
            read(&vault, "Home.typ").await,
            "#include \"Pieces/Pieces.typ\"\n#image(\"/Pieces/a.png\")"
        );
        // Inside the folder nothing changes.
        assert_eq!(
            read(&vault, "Pieces/Pieces.typ").await,
            "#include \"b.typ\"\n#include \"../Home.typ\""
        );
    }

    async fn paths_out_of_a_moved_folder_and_into_it_follow() {
        let mut vault = vault(&[
            ("Home.typ", "#include \"A/n.typ\""),
            ("A/n.typ", "#import \"../lib.typ\"\n#import \"m.typ\"\n#image(\"/A/p.png\")"),
            ("A/m.typ", ""),
            ("A/p.png", ""),
            ("lib.typ", ""),
            ("B/x.typ", ""),
        ])
        .await;
        assert_eq!(move_to(&mut vault, "A", "B").await, 3);
        assert_eq!(read(&vault, "Home.typ").await, "#include \"B/A/n.typ\"");
        assert_eq!(
            read(&vault, "B/A/n.typ").await,
            "#import \"../../lib.typ\"\n#import \"m.typ\"\n#image(\"/B/A/p.png\")"
        );
    }

    async fn paths_follow_a_note_that_gets_its_first_child() {
        let mut vault = vault(&[
            ("Home.typ", "#include \"Trip.typ\""),
            ("Trip.typ", "/*---\nparents: [./Home]\n---*/\n#image(\"a.png\")\n#include \"/b.typ\""),
            ("a.png", ""),
            ("b.typ", ""),
        ])
        .await;
        let child = vault.create_child_note(&path("Trip.typ"), "Day 1").await.unwrap();
        vault.apply_link_rewrites(&child.rewrites).await.unwrap();
        assert_eq!(read(&vault, "Home.typ").await, "#include \"Trip/Trip.typ\"");
        assert!(
            read(&vault, "Trip/Trip.typ")
                .await
                .ends_with("#image(\"../a.png\")\n#include \"/b.typ\"")
        );
        assert_eq!(vault.rescan().await.unwrap(), None);
    }

    async fn every_function_that_reads_a_file_counts() {
        let calls = |folder: &str| {
            format!(
                "#read(\"{folder}f\") #csv(\"{folder}f\") #json(\"{folder}f\") #yaml(\"{folder}f\") \
                 #toml(\"{folder}f\") #xml(\"{folder}f\") #cbor(\"{folder}f\") #plugin(\"{folder}f\") \
                 #bibliography(\"{folder}f\") #bibliography((\"{folder}f\", \"{folder}g\"), style: \"{folder}s.csl\") \
                 #set bibliography(style: \"{folder}s.csl\"); #image(width: 1cm, icc: \"{folder}f\", \"{folder}f\") #std.image(\"{folder}f\") $#image(\"{folder}f\")$ \
                 #{{ import (\"{folder}g\"): a }}"
            )
        };
        let mut vault = vault(&[
            ("Note.typ", &calls("")),
            ("f", ""),
            ("g", ""),
            ("s.csl", ""),
            ("Sub/x.typ", ""),
        ])
        .await;
        assert_eq!(move_to(&mut vault, "Note.typ", "Sub").await, 18);
        assert_eq!(read(&vault, "Sub/Note.typ").await, calls("../"));
    }

    async fn everything_else_stays_as_it_is() {
        let text = "#import \"@preview/f:0.1.0\": x\n// #include \"f\"\n/* #image(\"f\") */\n\
                    ```typ\n#image(\"f\")\n```\n`#read(\"f\")`\n#image(\"/f\")\n#image(\"\" + \"f\")\n\
                    #let p = \"f\"\n#image(p)\n#text(\"f\")\n#csv(\"g\", delimiter: \"f\")\n\
                    #data.read(\"f\")\n#image(\"missing.png\")\n\"f\"\n\
                    #set bibliography(style: \"f\")\n";
        let mut vault = vault(&[
            ("Note.typ", text),
            ("f", ""),
            ("@preview/f:0.1.0", ""),
            ("Sub/x.typ", ""),
        ])
        .await;
        assert_eq!(move_to(&mut vault, "Note.typ", "Sub").await, 0);
        assert_eq!(read(&vault, "Sub/Note.typ").await, text);
    }

    async fn a_function_of_the_notes_own_is_not_typsts() {
        let text = |folder: &str| {
            format!(
                "#let read(name) = [I read #name]\n#let csv = name => name\n#import \"/l.typ\": json, a as xml\n\
                 #read(\"f\") #csv(\"f\") #json(\"f\") #xml(\"f\") #std.read(\"{folder}f\")\n\
                 #let image = image.with(width: 1cm)\n#image(\"{folder}f\")\n"
            )
        };
        let mut vault = vault(&[
            ("Note.typ", &text("")),
            ("l.typ", ""),
            ("f", ""),
            ("Sub/x.typ", ""),
        ])
        .await;
        assert_eq!(move_to(&mut vault, "Note.typ", "Sub").await, 2);
        assert_eq!(read(&vault, "Sub/Note.typ").await, text("../"));
    }

    // The index does not list it, but it is there.
    async fn a_path_to_an_ignored_file_follows() {
        let mut vault = vault(&[
            ("Note.typ", "#image(\"build/plot.svg\")"),
            ("build/plot.svg", ""),
            ("Sub/x.typ", ""),
        ])
        .await;
        move_to(&mut vault, "Note.typ", "Sub").await;
        assert_eq!(read(&vault, "Sub/Note.typ").await, "#image(\"../build/plot.svg\")");
    }

    async fn links_and_paths_in_one_note_all_follow() {
        let mut vault = vault(&[
            ("Note.typ", "#image(\"é.png\") #link(\"./a.typ\")[a] #include \"a.typ\" #link(\"b\")[b]"),
            ("é.png", ""),
            ("a.typ", ""),
            ("b.typ", ""),
            ("Sub/x.typ", ""),
        ])
        .await;
        assert_eq!(move_to(&mut vault, "Note.typ", "Sub").await, 3);
        assert_eq!(
            read(&vault, "Sub/Note.typ").await,
            "#image(\"../é.png\") #link(\"a\")[a] #include \"../a.typ\" #link(\"b\")[b]"
        );
        assert_eq!(vault.backlinks(&path("a.typ")).await.unwrap(), [path("Sub/Note.typ")]);
    }

    async fn an_include_is_not_a_backlink() {
        let vault = vault(&[("Note.typ", "#include \"a.typ\""), ("a.typ", "")]).await;
        assert!(vault.backlinks(&path("a.typ")).await.unwrap().is_empty());
        assert!(vault.links(&path("Note.typ")).await.unwrap().is_empty());
    }

    async fn pictures_and_embeds_in_markdown_notes_follow_a_move() {
        let mut vault = vault(&[
            (
                "Work/Note.md",
                "![a](../img/a%20b.png \"t\") ![b](<../img/a b.png>) ![[../img/a b.png|200]]\n\
                 ![[../Other.md#Top]] ![c][ref] ![d](./here.png)\n\n[ref]: ../img/a%20b.png\n",
            ),
            ("Other.md", "# Top\n"),
            ("img/a b.png", ""),
            ("img2/a b.png", ""),
            ("Work/here.png", ""),
            ("Work/Deep/er/x.typ", ""),
        ])
        .await;
        move_to(&mut vault, "Work/Note.md", "Work/Deep/er").await;
        assert_eq!(rename(&mut vault, "img", "Pictures").await, 4);
        assert_eq!(
            read(&vault, "Work/Deep/er/Note.md").await,
            "![a](Pictures/a%20b.png \"t\") ![b](<Pictures/a%20b.png>) ![[Pictures/a b.png|200]]\n\
             ![[Other#Top]] ![c][ref] ![d](here.png)\n\n[ref]: Pictures/a%20b.png\n"
        );
        let note = path("Work/Deep/er/Note.md");
        for link in vault.links(&note).await.unwrap() {
            let found = vault.resolve_link(&note, &link.target).resolution;
            assert!(matches!(found, Resolution::Resolved(_)), "{link:?}");
        }
    }
}

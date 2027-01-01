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
            "#import \"lib/core x.typ\" as base\n#image(\"Other/a.png\")\n#csv(\"Other/data.csv\")"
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
            ("Trip.typ", "/*---\nup: \"[[./Home]]\"\n---*/\n#image(\"a.png\")\n#include \"/b.typ\""),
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

    // Typst 0.15's other ways to name a file: the `path` type, a file attached
    // to the PDF, and the themes and syntaxes of raw text.
    async fn path_values_attachments_themes_and_syntaxes_follow() {
        let calls = |folder: &str| {
            format!(
                "#let logo = path(\"{folder}f\")\n#image(path(\"{folder}f\"))\n#std.path(\"{folder}f\")\n\
                 #pdf.attach(\"{folder}f\", description: \"f\")\n#std.pdf.attach(\"{folder}f\")\n\
                 #raw(\"f\", lang: \"f\", theme: \"{folder}f\", syntaxes: \"{folder}f\")\n\
                 #set raw(theme: path(\"{folder}f\"), syntaxes: (\"{folder}f\", \"{folder}g\"))\n\
                 #cite(<f>, style: \"{folder}s.csl\")\n#set cite(style: \"{folder}s.csl\")\n#set cite(style: \"f\")\n\
                 #pdf.attach(\"f\", bytes(\"a\"))\n#set raw(theme: none)\n#data.attach(\"f\")\n#pdf.other(\"f\")\n"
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
        // The note may show what a path names, as it does an image.
        assert_eq!(vault.used_by(&path("f")), [path("Note.typ")]);
        assert_eq!(move_to(&mut vault, "Note.typ", "Sub").await, 12);
        assert_eq!(read(&vault, "Sub/Note.typ").await, calls("../"));
    }

    // `#import "lib.typ"` calls the module after its file.
    async fn an_import_keeps_the_name_the_note_uses() {
        for (name, before, after) in [
            // The note uses the old name.
            ("tools", "#import \"lib.typ\"\n#lib.x", "#import \"tools.typ\" as lib\n#lib.x"),
            ("tools", "#{ import \"lib.typ\"; lib.x }", "#{ import \"tools.typ\" as lib; lib.x }"),
            ("tools", "#import \"lib.typ\"\n$lib.x$", "#import \"tools.typ\" as lib\n$lib.x$"),
            ("my tools", "#import \"lib.typ\"\n#lib.x", "#import \"my tools.typ\" as lib\n#lib.x"),
            // It does not.
            ("tools", "#import \"lib.typ\"\nlib", "#import \"tools.typ\"\nlib"),
            (
                "tools",
                "#let lib = 1\n#lib\n#import \"lib.typ\"\n#data.lib $data.lib$ #f(lib: 1) #(lib: 1)",
                "#let lib = 1\n#lib\n#import \"tools.typ\"\n#data.lib $data.lib$ #f(lib: 1) #(lib: 1)",
            ),
            // The new name can't be one, or is something else's.
            ("my tools", "#import \"lib.typ\"", "#import \"my tools.typ\" as lib"),
            ("text", "#import \"lib.typ\"\n#text[a]", "#import \"text.typ\" as lib\n#text[a]"),
            (
                "tools",
                "#let tools = 1\n#import \"lib.typ\"",
                "#let tools = 1\n#import \"tools.typ\" as lib",
            ),
            // The import gives its own names.
            (
                "my tools",
                "#import \"lib.typ\": x\n#import \"lib.typ\": *\n#import \"lib.typ\" as l\n#include \"lib.typ\"\n#lib",
                "#import \"my tools.typ\": x\n#import \"my tools.typ\": *\n#import \"my tools.typ\" as l\n#include \"my tools.typ\"\n#lib",
            ),
        ] {
            let mut vault = vault(&[("Note.typ", before), ("lib.typ", "#let x = 1")]).await;
            rename(&mut vault, "lib.typ", name).await;
            assert_eq!(read(&vault, "Note.typ").await, after);
        }
    }

    async fn an_import_moved_without_a_new_name_needs_no_as() {
        let mut vault = vault(&[
            ("Note.typ", "#import \"lib.typ\"\n#lib.x"),
            ("lib.typ", ""),
            ("Sub/x.typ", ""),
        ])
        .await;
        move_to(&mut vault, "lib.typ", "Sub").await;
        assert_eq!(read(&vault, "Note.typ").await, "#import \"Sub/lib.typ\"\n#lib.x");
    }

    // A file that got a name no import can call it by gets a good one again.
    async fn an_import_that_had_no_name_gets_the_files() {
        let mut vault = vault(&[("Note.typ", "#import \"my lib.typ\""), ("my lib.typ", "")]).await;
        rename(&mut vault, "my lib.typ", "lib").await;
        assert_eq!(read(&vault, "Note.typ").await, "#import \"lib.typ\"");
    }

    // What a note imports is also its own to give to others.
    async fn an_import_keeps_a_name_that_another_note_takes_from_it() {
        let mut vault = vault(&[
            ("Base.typ", "#import \"lib.typ\""),
            ("Between.typ", "#import \"Base.typ\": *"),
            ("Home.typ", "#import \"Between.typ\": lib\n#lib.x"),
            ("Alone.typ", "#import \"lib.typ\""),
            ("lib.typ", ""),
        ])
        .await;
        rename(&mut vault, "lib.typ", "tools").await;
        assert_eq!(read(&vault, "Base.typ").await, "#import \"tools.typ\" as lib");
        assert_eq!(read(&vault, "Alone.typ").await, "#import \"tools.typ\"");
    }

    async fn a_pdf_or_path_of_the_notes_own_is_not_typsts() {
        for binding in [
            "#import \"/pdf.typ\"",
            "#import \"/l.typ\" as pdf",
            "#import \"/l.typ\": a as pdf",
            "#let pdf = (:)",
        ] {
            let text = format!(
                "{binding}\n#pdf.attach(\"f\")\n#let path(name) = emph(name)\n#path(\"f\")"
            );
            let mut vault = vault(&[
                ("Note.typ", &text),
                ("f", ""),
                ("pdf.typ", ""),
                ("l.typ", ""),
                ("Sub/x.typ", ""),
            ])
            .await;
            assert!(vault.used_by(&path("f")).is_empty());
            assert_eq!(move_to(&mut vault, "Note.typ", "Sub").await, 0, "{binding}");
        }
    }

    async fn a_module_named_after_a_keyword_can_still_be_imported() {
        let mut vault = vault(&[("Note.typ", "#import \"none.typ\""), ("none.typ", "")]).await;
        rename(&mut vault, "none.typ", "my tools").await;
        assert_eq!(read(&vault, "Note.typ").await, "#import \"my tools.typ\" as none_");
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

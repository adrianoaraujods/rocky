//! Seam 1 (spec #38, Testing Decisions): link extraction and every
//! link-target form (ADR-0021), through the `rocky-core` public API against
//! the in-memory storage backend. Every test runs natively and on wasm32.

mod support;

use rocky_core::{
    Heading, MemoryStorage, Resolution, Vault, VaultPath, extract_headings, extract_links,
    match_heading,
};
use support::async_test;

fn heading(text: &str, label: Option<&str>) -> Heading {
    heading_at(text, label, 0)
}

fn heading_at(text: &str, label: Option<&str>, offset: usize) -> Heading {
    Heading {
        text: text.to_owned(),
        offset,
        label: label.map(str::to_owned),
        written: None,
    }
}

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

fn storage(files: &[(&str, &str)]) -> MemoryStorage {
    MemoryStorage::with_files(files.iter().map(|(path, text)| (*path, text.as_bytes())))
}

/// What `target`, linked from `from`, resolves to.
fn resolve(vault: &Vault<MemoryStorage>, from: &str, target: &str) -> Resolution {
    vault.resolve_link(&path(from), target).resolution
}

fn resolved(target: &str) -> Resolution {
    Resolution::Resolved(path(target))
}

fn ambiguous(candidates: &[&str]) -> Resolution {
    Resolution::Ambiguous(candidates.iter().map(|candidate| path(candidate)).collect())
}

/// Each extracted link's target, and the source text its range covers.
fn targets(text: &str) -> Vec<(String, String)> {
    extract_links(text)
        .into_iter()
        .map(|link| (link.target, text[link.range].to_owned()))
        .collect()
}

async_test! {
    // Issue #88 (ADR-0030): links are scheme-less — `#link("Ideas")` is a
    // vault link, and a destination with a URL scheme is external.
    async fn schemeless_links_are_extracted_with_where_their_target_is() {
        let text = "= Ideas\n\nSee #link(\"Plans\")[the plans] and \
            #link(\"Work/Ideas#intro\")[intro].\n";

        assert_eq!(
            targets(text),
            [
                ("Plans".to_owned(), "Plans".to_owned()),
                ("Work/Ideas#intro".to_owned(), "Work/Ideas#intro".to_owned()),
            ]
        );
    }

    async fn only_links_without_a_url_scheme_are_vault_links() {
        let text = "#link(\"https://typst.app\")[Typst] \
            #link(\"mailto:team@rocky.app\")[mail] \
            #link(\"rocky:Ideas\")[the retired scheme] \
            #link(<intro>)[here] \
            `#link(\"InRaw\")` \
            // #link(\"InComment\")\n\
            \"InText\"\n";

        assert_eq!(targets(text), Vec::<(String, String)>::new());
    }

    async fn links_are_found_inside_code_content_and_named_arguments() {
        let text = "#let go = link(\"Code\")\n\
            #emph[#link(\"Content\")[x]]\n\
            #link(dest: \"Named\", [y])\n";

        assert_eq!(
            targets(text)
                .into_iter()
                .map(|(target, _)| target)
                .collect::<Vec<_>>(),
            ["Code", "Content", "Named"]
        );
    }

    async fn an_escaped_target_is_unescaped_and_its_range_is_the_source() {
        let text = "#link(\"Say \\\"hi\\\"\")[x]\n";

        assert_eq!(
            targets(text),
            [("Say \"hi\"".to_owned(), "Say \\\"hi\\\"".to_owned())]
        );
    }

    async fn a_vault_lists_the_links_in_a_note() {
        let vault = vault(&[
            ("Ideas.typ", "#link(\"Plans\")[plans]\n"),
            ("Plans.typ", "= Plans\n"),
        ])
        .await;

        let links = vault.links(&path("Ideas.typ")).await.unwrap();

        assert_eq!(
            links.into_iter().map(|link| link.target).collect::<Vec<_>>(),
            ["Plans"]
        );
    }

    async fn a_bare_note_name_resolves_to_the_note_wherever_it_is() {
        // Issue #88 (ADR-0030): a bare name reaches a note however deep it
        // is nested, as in Obsidian.
        let vault = vault(&[
            ("Ideas.typ", ""),
            ("Work/Plans/Plans.typ", ""),
            ("A/B/C/D/Deep/Deep.typ", ""),
        ])
        .await;

        assert_eq!(resolve(&vault, "Ideas.typ", "Plans"), resolved("Work/Plans/Plans.typ"));
        assert_eq!(resolve(&vault, "Work/Plans/Plans.typ", "Ideas"), resolved("Ideas.typ"));
        assert_eq!(resolve(&vault, "Ideas.typ", "Deep"), resolved("A/B/C/D/Deep/Deep.typ"));
        assert_eq!(
            resolve(&vault, "A/B/C/D/Deep/Deep.typ", "Ideas"),
            resolved("Ideas.typ")
        );
    }

    async fn a_bare_name_also_matches_aliases() {
        let vault = vault(&[
            ("Ideas.typ", ""),
            ("Tips.typ", "/*---\naliases: [csharp, \"C sharp\"]\n---*/\n= Tips\n"),
        ])
        .await;

        assert_eq!(resolve(&vault, "Ideas.typ", "csharp"), resolved("Tips.typ"));
        assert_eq!(resolve(&vault, "Ideas.typ", "C sharp"), resolved("Tips.typ"));
    }

    async fn a_target_that_matches_nothing_is_missing() {
        let vault = vault(&[("Ideas.typ", "")]).await;

        for target in ["Nowhere", "Work/Nowhere", "/Nowhere.typ", "../Nowhere.typ", ""] {
            assert_eq!(resolve(&vault, "Ideas.typ", target), Resolution::Missing, "{target:?}");
        }
    }

    async fn a_name_shared_by_several_notes_is_ambiguous_never_resolved_silently() {
        let vault = vault(&[
            ("Work/Ideas.typ", ""),
            ("Home/Ideas.typ", ""),
            ("Brainstorm.typ", "/*---\naliases: [Ideas]\n---*/\n"),
            ("Plans.typ", ""),
        ])
        .await;

        assert_eq!(
            resolve(&vault, "Plans.typ", "Ideas"),
            ambiguous(&["Home/Ideas.typ", "Work/Ideas.typ"])
        );
    }

    async fn a_notes_own_name_wins_over_another_notes_alias() {
        let vault = vault(&[
            ("Places/Rome.typ", ""),
            ("Italy.typ", "/*---\naliases: [Rome, Boot]\n---*/\n"),
            ("Shoes.typ", "/*---\naliases: [Boot]\n---*/\n"),
        ])
        .await;

        assert_eq!(resolve(&vault, "Italy.typ", "Rome"), resolved("Places/Rome.typ"));
        // Two notes with one alias, and no note with the name.
        assert_eq!(resolve(&vault, "Rome.typ", "Boot"), ambiguous(&["Italy.typ", "Shoes.typ"]));
    }

    async fn case_only_matters_to_tell_names_apart() {
        let vault = vault(&[
            ("Places/Rome.typ", "/*---\naliases: [Eternal City]\n---*/\n"),
            ("A/Élan.typ", ""),
            ("B/élan.typ", ""),
            ("Home.typ", "/*---\naliases: [rome]\n---*/\n"),
        ])
        .await;

        for target in ["rome", "ROME.TYP", "places/rome", "/places/rome.typ", "./places/Rome", "eternal city"] {
            assert_eq!(resolve(&vault, "Home.typ", target), resolved("Places/Rome.typ"), "{target:?}");
        }
        assert_eq!(resolve(&vault, "Home.typ", "Élan"), resolved("A/Élan.typ"));
        assert_eq!(resolve(&vault, "Home.typ", "élan"), resolved("B/élan.typ"));
        assert_eq!(resolve(&vault, "Home.typ", "ÉLAN"), ambiguous(&["A/Élan.typ", "B/élan.typ"]));
    }

    async fn the_shortest_unique_path_tells_notes_with_one_name_apart() {
        let vault = vault(&[
            ("Work/Ideas.typ", ""),
            ("Home/Ideas.typ", ""),
            ("Old/Work/Ideas.typ", ""),
            ("Plans.typ", ""),
        ])
        .await;

        assert_eq!(resolve(&vault, "Plans.typ", "Home/Ideas"), resolved("Home/Ideas.typ"));
        assert_eq!(
            resolve(&vault, "Plans.typ", "Old/Work/Ideas"),
            resolved("Old/Work/Ideas.typ")
        );
        assert_eq!(
            resolve(&vault, "Plans.typ", "Work/Ideas"),
            ambiguous(&["Old/Work/Ideas.typ", "Work/Ideas.typ"])
        );
        // A path matches whole folder names, not the end of one.
        assert_eq!(resolve(&vault, "Plans.typ", "ork/Ideas"), Resolution::Missing);
    }

    async fn a_vault_root_path_names_one_file() {
        let vault = vault(&[
            ("Work/Ideas.typ", ""),
            ("Old/Work/Ideas.typ", ""),
            ("Plans.typ", ""),
        ])
        .await;

        assert_eq!(resolve(&vault, "Plans.typ", "/Work/Ideas.typ"), resolved("Work/Ideas.typ"));
        assert_eq!(resolve(&vault, "Plans.typ", "/Work/Ideas"), resolved("Work/Ideas.typ"));
        assert_eq!(resolve(&vault, "Plans.typ", "/Ideas.typ"), Resolution::Missing);
    }

    async fn a_relative_path_starts_from_the_linking_note() {
        let vault = vault(&[
            ("Work/Ideas.typ", ""),
            ("Work/Drafts/Plan.typ", ""),
            ("Home/Ideas.typ", ""),
        ])
        .await;

        let from = "Work/Drafts/Plan.typ";
        assert_eq!(resolve(&vault, from, "../Ideas.typ"), resolved("Work/Ideas.typ"));
        assert_eq!(resolve(&vault, from, "../../Home/Ideas.typ"), resolved("Home/Ideas.typ"));
        assert_eq!(resolve(&vault, from, "./Plan.typ"), resolved("Work/Drafts/Plan.typ"));
        assert_eq!(resolve(&vault, "Work/Ideas.typ", "./Drafts/Plan"), resolved("Work/Drafts/Plan.typ"));
        // Climbing out of the vault reaches nothing.
        assert_eq!(resolve(&vault, from, "../../../Ideas.typ"), Resolution::Missing);
    }

    async fn path_links_reach_files_that_are_not_notes() {
        let vault = vault(&[
            ("Work/Ideas.typ", ""),
            ("Work/report.pdf", "%PDF"),
            ("Old/report.pdf", "%PDF"),
            ("Old/diagram.png", "PNG"),
        ])
        .await;

        let from = "Work/Ideas.typ";
        assert_eq!(resolve(&vault, from, "./report.pdf"), resolved("Work/report.pdf"));
        assert_eq!(resolve(&vault, from, "/Old/report.pdf"), resolved("Old/report.pdf"));
        assert_eq!(resolve(&vault, from, "Old/report.pdf"), resolved("Old/report.pdf"));
        assert_eq!(resolve(&vault, from, "diagram.png"), resolved("Old/diagram.png"));
        assert_eq!(
            resolve(&vault, from, "report.pdf"),
            ambiguous(&["Old/report.pdf", "Work/report.pdf"])
        );
    }

    async fn a_heading_fragment_matches_the_heading_and_is_kept_apart_from_the_target() {
        let vault = vault(&[
            ("Ideas.typ", "= Introduction <intro>\n"),
            ("Plans.typ", "= Introduction <intro>\n"),
        ])
        .await;

        let link = vault.resolve_link(&path("Ideas.typ"), "Plans#intro");
        assert_eq!(link.resolution, resolved("Plans.typ"));
        assert_eq!(
            link.heading,
            Some(heading("Introduction", Some("intro")))
        );

        let link = vault.resolve_link(&path("Ideas.typ"), "Plans");
        assert_eq!(link.heading, None);

        // A heading alone points into the linking note.
        let link = vault.resolve_link(&path("Ideas.typ"), "#Introduction");
        assert_eq!(link.resolution, resolved("Ideas.typ"));
        assert_eq!(
            link.heading,
            Some(heading("Introduction", Some("intro")))
        );
    }

    async fn a_fragment_matches_a_heading_label_first_then_text() {
        let vault = vault(&[(
            "Plans.typ",
            "= Overview <intro>\n= intro\n= Introduction\n",
        )])
        .await;

        // The label wins over another heading's text.
        let link = vault.resolve_link(&path("Ideas.typ"), "Plans#intro");
        assert_eq!(
            link.heading,
            Some(heading("Overview", Some("intro")))
        );

        // With no label matching, the heading's text matches.
        let link = vault.resolve_link(&path("Ideas.typ"), "Plans#Introduction");
        assert_eq!(link.heading, Some(heading_at("Introduction", None, 27)));

        // A fragment matching no heading resolves the note without one.
        let link = vault.resolve_link(&path("Ideas.typ"), "Plans#nowhere");
        assert_eq!(link.resolution, resolved("Plans.typ"));
        assert_eq!(link.heading, None);
    }

    async fn heading_matching_follows_writes_and_renames() {
        let mut vault = vault(&[("Plans.typ", "")]).await;
        assert_eq!(
            vault.resolve_link(&path("Ideas.typ"), "Plans#intro").heading,
            None
        );

        vault
            .write_note(&path("Plans.typ"), "= Intro <intro>\n")
            .await
            .unwrap();
        assert_eq!(
            vault.resolve_link(&path("Ideas.typ"), "Plans#intro").heading,
            Some(heading("Intro", Some("intro")))
        );

        let renamed = vault.rename(&path("Plans.typ"), "Hints").await.unwrap();
        assert_eq!(
            vault.resolve_link(&path("Ideas.typ"), "Plans#intro").heading,
            None
        );
        assert_eq!(
            vault.resolve_link(&path("Ideas.typ"), "Hints#intro").heading,
            Some(heading("Intro", Some("intro")))
        );
        assert_eq!(renamed.as_str(), "Hints.typ");
    }

    async fn resolution_follows_edits_renames_and_new_notes() {
        let mut vault = vault(&[("Ideas.typ", ""), ("Tips.typ", "= Tips\n")]).await;

        assert_eq!(resolve(&vault, "Ideas.typ", "csharp"), Resolution::Missing);
        vault
            .write_note(&path("Tips.typ"), "/*---\naliases: [csharp]\n---*/\n= Tips\n")
            .await
            .unwrap();
        assert_eq!(resolve(&vault, "Ideas.typ", "csharp"), resolved("Tips.typ"));

        let renamed = vault.rename(&path("Tips.typ"), "Hints").await.unwrap();
        assert_eq!(resolve(&vault, "Ideas.typ", "Tips"), Resolution::Missing);
        assert_eq!(resolve(&vault, "Ideas.typ", "Hints"), resolved(renamed.as_str()));
        assert_eq!(resolve(&vault, "Ideas.typ", "csharp"), resolved("Hints.typ"));

        vault.create_folder(&VaultPath::ROOT, "Work").await.unwrap();
        vault.create_note(&path("Work"), "Plans").await.unwrap();
        assert_eq!(resolve(&vault, "Ideas.typ", "Plans"), resolved("Work/Plans.typ"));
        vault.rename(&path("Work"), "Jobs").await.unwrap();
        assert_eq!(resolve(&vault, "Ideas.typ", "Plans"), resolved("Jobs/Plans.typ"));
        assert_eq!(resolve(&vault, "Ideas.typ", "csharp"), resolved("Hints.typ"));
    }

    async fn new_links_take_the_shortest_target_by_default() {
        let vault = vault(&[
            ("Ideas.typ", ""),
            ("Work/Plans.typ", ""),
            ("A/Dup.typ", ""),
            ("B/Dup.typ", ""),
            ("docs/report.pdf", ""),
        ])
        .await;

        // A unique name is used bare, without the `.typ`.
        assert_eq!(
            vault.link_target(&path("Home.typ"), &path("Ideas.typ")),
            "Ideas"
        );
        // An ambiguous name falls back to the shortest unique path.
        assert_eq!(
            vault.link_target(&path("Home.typ"), &path("A/Dup.typ")),
            "A/Dup"
        );
        assert_eq!(
            vault.link_target(&path("Work/Plans.typ"), &path("B/Dup.typ")),
            "B/Dup"
        );
        // A file is linked by its own name.
        assert_eq!(
            vault.link_target(&path("Home.typ"), &path("docs/report.pdf")),
            "report.pdf"
        );
        // So is a note in a folder.
        assert_eq!(
            vault.link_target(&path("Home.typ"), &path("Work/Plans.typ")),
            "Plans"
        );
    }

    async fn a_new_link_to_a_nested_note_is_its_name_in_every_syntax() {
        let files = [
            ("Home.md", ""),
            ("Home.typ", ""),
            ("Work/Deep/Plan.md", ""),
            ("Work/Deep/Paper.typ", ""),
            ("Work/a:b.md", ""),
        ];
        for (style, plan, paper) in [("wikilink", "Plan", "Paper.typ"), ("markdown", "Plan.md", "Paper.typ")] {
            let settings = format!(r#"{{ "enabledPlugins": ["markdown"], "markdown.links": "{style}" }}"#);
            let settings = [(".rocky/settings.json", settings.as_str())];
            let vault = Vault::open(storage(&[&files[..], &settings].concat())).await.unwrap();
            let target = |from: &str, to: &str| vault.link_target(&path(from), &path(to));
            assert_eq!(target("Home.md", "Work/Deep/Plan.md"), plan);
            assert_eq!(target("Home.md", "Work/Deep/Paper.typ"), paper);
            assert_eq!(target("Home.typ", "Work/Deep/Plan.md"), "Plan");
            assert_eq!(target("Home.typ", "Work/Deep/Paper.typ"), "Paper");
            // `a:b` alone reads as a link out of the vault.
            assert_eq!(target("Home.typ", "Work/a:b.md"), "Work/a:b");
        }
    }

    async fn a_new_link_is_never_ambiguous() {
        let vault = vault(&[
            ("Hints.typ", "/*---\naliases: [Plans]\n---*/\n"),
            ("Work/Plans.typ", ""),
            ("Ideas.typ", ""),
            ("Work/Ideas.typ", ""),
        ])
        .await;

        let target = |to: &str| vault.link_target(&path("Home.typ"), &path(to));
        assert_eq!(target("Work/Plans.typ"), "Plans");
        assert_eq!(target("Hints.typ"), "Hints");
        assert_eq!(target("Work/Ideas.typ"), "Work/Ideas");
        // No end of the path is unique: it is named from the vault root.
        assert_eq!(target("Ideas.typ"), "/Ideas.typ");
        assert_eq!(resolve(&vault, "Work/Ideas.typ", "/Ideas.typ"), resolved("Ideas.typ"));
    }

    async fn link_targets_can_be_vault_root_or_relative() {
        let settings = r#"{ "linkTarget": "vault-root" }"#;
        let root = Vault::open(storage(&[
            (".rocky/settings.json", settings),
            ("Work/Ideas.typ", ""),
            ("Ideas.typ", ""),
        ]))
        .await
        .unwrap();
        assert_eq!(root.link_target(&path("Home.typ"), &path("Work/Ideas.typ")), "/Work/Ideas.typ");

        let settings = r#"{ "linkTarget": "relative" }"#;
        let relative = Vault::open(storage(&[
            (".rocky/settings.json", settings),
            ("Work/Ideas.typ", ""),
            ("Notes/Home.typ", ""),
            ("Notes/Draft.typ", ""),
        ]))
        .await
        .unwrap();
        assert_eq!(
            relative.link_target(&path("Notes/Home.typ"), &path("Work/Ideas.typ")),
            "../Work/Ideas.typ"
        );
        assert_eq!(
            relative.link_target(&path("Notes/Home.typ"), &path("Notes/Draft.typ")),
            "./Draft.typ"
        );
    }

    async fn a_link_target_setting_with_an_invalid_value_keeps_the_default() {
        let settings = r#"{ "linkTarget": "sideways" }"#;
        let vault = Vault::open(storage(&[(".rocky/settings.json", settings), ("Ideas.typ", "")]))
            .await
            .unwrap();

        assert_eq!(vault.link_target(&path("Home.typ"), &path("Ideas.typ")), "Ideas");
    }

    async fn headings_are_extracted_with_their_labels() {
        let text = "= Introduction <intro>\n= Details\n== Sub <sub>\nno heading here\n";
        assert_eq!(
            extract_headings(text),
            [
                heading_at("Introduction", Some("intro"), 0),
                heading_at("Details", None, 23),
                heading_at("Sub", Some("sub"), 33),
            ]
        );
        assert_eq!(extract_headings("plain text"), Vec::<Heading>::new());
    }

    async fn a_heading_offset_is_utf16_code_units() {
        // The editor positions are UTF-16 code units, not UTF-8 bytes: "héllo"
        // takes 8 bytes but 6 code units, so the heading below starts at 6.
        let text = "héllo\n= Details\n";
        assert_eq!(extract_headings(text), [heading_at("Details", None, 6)]);
    }

    async fn a_fragment_matches_a_label_first_then_text() {
        let headings = [
            heading("Overview", Some("intro")),
            heading("intro", None),
        ];
        // The label wins over another heading's text.
        assert_eq!(match_heading(&headings, "intro"), Some(&headings[0]));
        // A heading's own text matches it.
        assert_eq!(match_heading(&headings, "Overview"), Some(&headings[0]));
        assert_eq!(match_heading(&headings, "intro"), Some(&headings[0]));
        let headings = [heading("Details", None)];
        assert_eq!(match_heading(&headings, "Details"), Some(&headings[0]));
        assert_eq!(match_heading(&headings, "nowhere"), None);
        assert_eq!(match_heading(&[], "intro"), None);
    }

    async fn a_heading_links_by_its_label_when_it_has_one() {
        assert_eq!(heading("Introduction", Some("intro")).link_form(), "intro");
        assert_eq!(heading("Details", None).link_form(), "Details");
    }

    async fn note_headings_lists_the_headings_of_the_note_at_a_path() {
        let vault = vault(&[
            ("Work/Ideas.typ", "= Intro <intro>\n= Details\n"),
            ("Plain.typ", "just text, no headings\n"),
        ])
        .await;
        assert_eq!(
            vault.note_headings(&path("Work/Ideas.typ")),
            vec![heading_at("Intro", Some("intro"), 0), heading_at("Details", None, 16)]
        );
        // A note without headings has none, and so does anything that is not
        // a note or not there at all.
        assert_eq!(vault.note_headings(&path("Plain.typ")), Vec::new());
        assert_eq!(vault.note_headings(&path("photo.png")), Vec::new());
        assert_eq!(vault.note_headings(&path("Nowhere.typ")), Vec::new());
    }

    async fn note_headings_follow_writes() {
        let mut vault = vault(&[("Ideas.typ", "= Old\n")]).await;
        assert_eq!(
            vault.note_headings(&path("Ideas.typ")),
            vec![heading("Old", None)]
        );
        vault
            .write_note(&path("Ideas.typ"), "= New <new>\n")
            .await
            .unwrap();
        assert_eq!(
            vault.note_headings(&path("Ideas.typ")),
            vec![heading("New", Some("new"))]
        );
        vault
            .write_note(&path("Ideas.typ"), "no headings left\n")
            .await
            .unwrap();
        assert_eq!(vault.note_headings(&path("Ideas.typ")), Vec::new());
    }
}

#[cfg(not(target_arch = "wasm32"))]
#[test]
fn a_resolution_serializes_as_the_client_reads_it() {
    let vault = pollster::block_on(vault(&[
        ("Work/Ideas.typ", "= Intro <intro>\n"),
        ("Home/Ideas.typ", ""),
    ]));
    let json = |target: &str| {
        serde_json::to_value(vault.resolve_link(&path("Work/Ideas.typ"), target)).unwrap()
    };

    assert_eq!(
        json("Work/Ideas#intro"),
        serde_json::json!({
            "status": "resolved",
            "path": "Work/Ideas.typ",
            "heading": { "text": "Intro", "offset": 0, "label": "intro" },
        })
    );
    assert_eq!(
        json("Nowhere"),
        serde_json::json!({ "status": "missing", "heading": null })
    );
    assert_eq!(
        json("Ideas"),
        serde_json::json!({
            "status": "ambiguous",
            "candidates": ["Home/Ideas.typ", "Work/Ideas.typ"],
            "heading": null,
        })
    );
}

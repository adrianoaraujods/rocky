//! Seam 1 (spec #38, Testing Decisions): link extraction and every
//! link-target form (ADR-0021), through the `rocky-core` public API against
//! the in-memory storage backend. Every test runs natively and on wasm32.

mod support;

use rocky_core::{MemoryStorage, Resolution, Vault, VaultPath, extract_links};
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
    async fn rocky_links_are_extracted_with_where_their_target_is() {
        let text = "= Ideas\n\nSee #link(\"rocky:Plans\")[the plans] and \
            #link(\"rocky:Work/Ideas#intro\")[intro].\n";

        assert_eq!(
            targets(text),
            [
                ("Plans".to_owned(), "Plans".to_owned()),
                ("Work/Ideas#intro".to_owned(), "Work/Ideas#intro".to_owned()),
            ]
        );
    }

    async fn only_rocky_links_are_extracted() {
        let text = "#link(\"https://typst.app\")[Typst] \
            #link(<intro>)[here] \
            `#link(\"rocky:InRaw\")` \
            // #link(\"rocky:InComment\")\n\
            \"rocky:InText\"\n";

        assert_eq!(targets(text), Vec::<(String, String)>::new());
    }

    async fn links_are_found_inside_code_content_and_named_arguments() {
        let text = "#let go = link(\"rocky:Code\")\n\
            #emph[#link(\"rocky:Content\")[x]]\n\
            #link(dest: \"rocky:Named\", [y])\n";

        assert_eq!(
            targets(text)
                .into_iter()
                .map(|(target, _)| target)
                .collect::<Vec<_>>(),
            ["Code", "Content", "Named"]
        );
    }

    async fn an_escaped_target_is_unescaped_and_its_range_is_the_source() {
        let text = "#link(\"rocky:Say \\\"hi\\\"\")[x]\n";

        assert_eq!(
            targets(text),
            [("Say \"hi\"".to_owned(), "Say \\\"hi\\\"".to_owned())]
        );
    }

    async fn a_vault_lists_the_links_in_a_note() {
        let vault = vault(&[
            ("Ideas.typ", "#link(\"rocky:Plans\")[plans]\n"),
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
        let vault = vault(&[
            ("Ideas.typ", ""),
            ("Work/Plans/Plans.typ", ""),
        ])
        .await;

        assert_eq!(resolve(&vault, "Ideas.typ", "Plans"), resolved("Work/Plans/Plans.typ"));
        assert_eq!(resolve(&vault, "Work/Plans/Plans.typ", "Ideas"), resolved("Ideas.typ"));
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
            ambiguous(&["Brainstorm.typ", "Home/Ideas.typ", "Work/Ideas.typ"])
        );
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

    async fn a_heading_after_the_hash_is_kept_apart_from_the_target() {
        let vault = vault(&[("Ideas.typ", ""), ("Plans.typ", "")]).await;

        let link = vault.resolve_link(&path("Ideas.typ"), "Plans#intro");
        assert_eq!(link.resolution, resolved("Plans.typ"));
        assert_eq!(link.heading.as_deref(), Some("intro"));

        let link = vault.resolve_link(&path("Ideas.typ"), "Plans");
        assert_eq!(link.heading, None);

        // A heading alone points into the linking note.
        let link = vault.resolve_link(&path("Ideas.typ"), "#Introduction");
        assert_eq!(link.resolution, resolved("Ideas.typ"));
        assert_eq!(link.heading.as_deref(), Some("Introduction"));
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
            "docs/report.pdf"
        );
    }

    async fn an_alias_can_make_a_bare_name_ambiguous() {
        let vault = vault(&[
            ("Hints.typ", "/*---\naliases: [Plans]\n---*/\n"),
            ("Work/Plans.typ", ""),
        ])
        .await;

        // "Plans" matches the note named Plans and the note aliased Plans.
        assert_eq!(
            vault.link_target(&path("Home.typ"), &path("Work/Plans.typ")),
            "Work/Plans"
        );
        assert_eq!(
            vault.link_target(&path("Home.typ"), &path("Hints.typ")),
            "Hints"
        );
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
}

#[cfg(not(target_arch = "wasm32"))]
#[test]
fn a_resolution_serializes_as_the_client_reads_it() {
    let vault = pollster::block_on(vault(&[("Work/Ideas.typ", ""), ("Home/Ideas.typ", "")]));
    let json = |target: &str| {
        serde_json::to_value(vault.resolve_link(&path("Work/Ideas.typ"), target)).unwrap()
    };

    assert_eq!(
        json("Work/Ideas#intro"),
        serde_json::json!({ "status": "resolved", "path": "Work/Ideas.typ", "heading": "intro" })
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

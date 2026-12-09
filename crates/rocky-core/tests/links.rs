//! Seam 1 (spec #38, Testing Decisions): link extraction and every
//! link-target form (ADR-0021), through the `rocky-core` public API against
//! the in-memory storage backend. Every test runs natively and on wasm32.

mod support;

use rocky_core::{MemoryStorage, Vault, VaultPath, extract_links};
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
}

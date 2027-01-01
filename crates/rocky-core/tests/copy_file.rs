//! "Make a copy": a copy of a file, byte for byte, next to it, under the first
//! numbered name that is free (issue #141).

mod support;

use rocky_core::{Error, MemoryStorage, NodeKind, Storage as _, Vault, VaultPath};
use support::async_test;

fn path(path: &str) -> VaultPath {
    VaultPath::new(path).unwrap()
}

async fn vault(files: &[(&str, &[u8])]) -> (Vault<MemoryStorage>, MemoryStorage) {
    let storage = MemoryStorage::with_files(files.iter().copied());
    (Vault::open(storage.clone()).await.unwrap(), storage)
}

/// The path of the copy of `from`, in a vault of these files.
async fn copied(files: &[&str], from: &str) -> String {
    let files: Vec<(&str, &[u8])> = files.iter().map(|path| (*path, b"".as_slice())).collect();
    let (mut vault, _) = vault(&files).await;
    vault.copy_file(&path(from)).await.unwrap().to_string()
}

async_test! {
    async fn a_copy_has_the_bytes_of_the_original_whatever_they_are() {
        let files: [(&str, &[u8]); 5] = [
            ("Work/Marked.typ", b"\xEF\xBB\xBF= Marked\r\nText\n"),
            ("Work/Latin.typ", b"caf\xE9"),
            ("Work/Budget.xlsx", include_bytes!("support/workbook.xlsx")),
            ("Work/Film.unknown", b"\x00\xFF\xFE\r\n\x00"),
            ("Work/Empty.pdf", b""),
        ];
        let (mut vault, storage) = vault(&files).await;

        for (from, bytes) in files {
            let copy = vault.copy_file(&path(from)).await.unwrap();

            assert_eq!(copy.to_string(), from.replace('.', " 1."));
            assert_eq!(storage.read(&copy).await.unwrap().as_deref(), Some(bytes), "{copy}");
            assert_eq!(storage.read(&path(from)).await.unwrap().as_deref(), Some(bytes), "{from}");
            assert_eq!(vault.kind(&copy), vault.kind(&path(from)));
        }
        // It is Rocky's own write: not reported back as an external change.
        assert_eq!(vault.rescan().await.unwrap(), None);
    }

    async fn a_copied_note_is_a_note_of_its_own() {
        let (mut vault, _) = vault(&[("Work/Plan.typ", b"= Plan\n#link(\"./Ideas.typ\")[i]"), ("Work/Ideas.typ", b"")]).await;

        let copy = vault.copy_file(&path("Work/Plan.typ")).await.unwrap();

        assert_eq!(vault.kind(&copy), Some(NodeKind::Note));
        assert_eq!(
            vault.backlinks(&path("Work/Ideas.typ")).await.unwrap(),
            [path("Work/Plan 1.typ"), path("Work/Plan.typ")]
        );
        vault.write_note(&copy, "= Other").await.unwrap();
        assert!(vault.read_note(&path("Work/Plan.typ")).await.unwrap().starts_with("= Plan"));
    }

    async fn a_copy_gets_the_first_free_number() {
        assert_eq!(copied(&["Ideas.typ"], "Ideas.typ").await, "Ideas 1.typ");
        assert_eq!(copied(&["Ideas.typ", "Ideas 1.typ"], "Ideas.typ").await, "Ideas 2.typ");
        assert_eq!(copied(&["Ideas 1.typ"], "Ideas 1.typ").await, "Ideas 2.typ");
        assert_eq!(copied(&["a.png", "a 1.png", "a 3.png"], "a 3.png").await, "a 2.png");
        // No number to go on from, or nothing but one.
        assert_eq!(copied(&["Ideas1.typ"], "Ideas1.typ").await, "Ideas1 1.typ");
        assert_eq!(copied(&["2026.typ"], "2026.typ").await, "2026 1.typ");
    }

    async fn a_year_at_the_end_of_a_name_is_part_of_it() {
        assert_eq!(copied(&["Budget 2026.typ"], "Budget 2026.typ").await, "Budget 2026 1.typ");
        assert_eq!(copied(&["Budget 2026 1.xlsx"], "Budget 2026 1.xlsx").await, "Budget 2026 2.xlsx");
        assert_eq!(copied(&["a 999.png"], "a 999.png").await, "a 1.png");
    }

    async fn a_file_without_an_extension_gets_the_number_at_its_end() {
        assert_eq!(copied(&["Makefile"], "Makefile").await, "Makefile 1");
        assert_eq!(copied(&[".gitignore"], ".gitignore").await, ".gitignore 1");
    }

    async fn a_note_name_is_free_only_when_no_note_in_the_vault_has_it() {
        let settings = br#"{"enabledPlugins":["markdown"]}"#.as_slice();
        let (mut vault, _) = vault(&[
            (".rocky/settings.json", settings),
            ("Ideas.typ", b""),
            ("Work/ideas 1.md", b""),
            ("Ideas 2.png", b""),
        ])
        .await;

        assert_eq!(vault.copy_file(&path("Ideas.typ")).await.unwrap(), path("Ideas 2.typ"));
        // A picture has no note name: only its own folder counts.
        assert_eq!(vault.copy_file(&path("Ideas 2.png")).await.unwrap(), path("Ideas 1.png"));
    }

    async fn a_copy_does_not_become_the_note_of_its_folder() {
        assert_eq!(copied(&["Week 1/Week.typ"], "Week 1/Week.typ").await, "Week 1/Week 2.typ");
    }

    async fn nothing_the_tree_does_not_show_is_replaced() {
        let settings = br#"{"ignore":["* 1.typ"]}"#.as_slice();
        let (mut vault, storage) = vault(&[
            (".rocky/settings.json", settings),
            ("Ideas.typ", b"= Ideas"),
            ("Ideas 1.typ", b"kept"),
        ])
        .await;

        assert_eq!(vault.copy_file(&path("Ideas.typ")).await.unwrap(), path("Ideas 2.typ"));
        assert_eq!(storage.read(&path("Ideas 1.typ")).await.unwrap(), Some(b"kept".to_vec()));
    }

    async fn only_a_file_of_the_vault_is_copied() {
        let (mut vault, storage) = vault(&[("Work/Plan.typ", b""), ("Gone.pdf", b""), (".rocky/layout.json", b"{}")]).await;
        storage.delete(&path("Gone.pdf")).await.unwrap();

        assert!(vault.copy_file(&path("Work")).await.is_err());
        for missing in ["Missing.typ", ".rocky/layout.json", "Gone.pdf"] {
            assert_eq!(vault.copy_file(&path(missing)).await, Err(Error::NotFound(path(missing))));
        }
    }

    async fn a_file_without_an_extension_becomes_what_its_new_name_says() {
        let (mut vault, _) = vault(&[("draft", b"= Draft")]).await;

        let renamed = vault.rename(&path("draft"), "Draft.typ").await.unwrap();

        assert_eq!(vault.kind(&renamed), Some(NodeKind::Note));
        assert_eq!(vault.read_note(&renamed).await.unwrap(), "= Draft");
    }

    async fn a_copy_of_any_file_can_be_renamed() {
        let (mut vault, _) = vault(&[("Plan.pdf", b"%PDF"), ("Makefile", b""), (".env", b"")]).await;

        for (from, to) in [("Plan.pdf", "Next.pdf"), ("Makefile", "Next"), (".env", "Next 2")] {
            let copy = vault.copy_file(&path(from)).await.unwrap();
            let name = to.trim_end_matches(".pdf");
            assert_eq!(vault.rename(&copy, name).await.unwrap(), path(to));
        }
    }
}

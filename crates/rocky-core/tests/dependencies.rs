mod support;

use rocky_core::{MemoryStorage, Vault, VaultPath};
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

fn strings(paths: &[VaultPath]) -> Vec<String> {
    paths.iter().map(|found| found.to_string()).collect()
}

async_test! {
    async fn import_include_and_image_edges_are_indexed() {
        let vault = vault(&[
            // A rooted import points at the vault root, a relative import at
            // the note's own folder, and an image call at a relative file.
            ("Home.typ", "#import \"/lib/base.typ\": *\n#include \"parts/intro.typ\"\n#image(\"assets/logo.png\")\n"),
            ("lib/base.typ", "= Base\n"),
            ("parts/intro.typ", "= Intro\n"),
            ("assets/logo.png", ""),
        ])
        .await;
        assert_eq!(
            strings(&vault.used_by(&path("lib/base.typ"))),
            ["Home.typ"]
        );
        assert_eq!(
            strings(&vault.used_by(&path("parts/intro.typ"))),
            ["Home.typ"]
        );
        assert_eq!(
            strings(&vault.used_by(&path("assets/logo.png"))),
            ["Home.typ"]
        );
    }

    async fn editing_a_note_to_drop_its_import_removes_the_edge() {
        let mut vault = vault(&[("Home.typ", "#import \"lib.typ\"\n")]).await;
        assert_eq!(strings(&vault.used_by(&path("lib.typ"))), ["Home.typ"]);
        vault.write_note(&path("Home.typ"), "no imports here\n").await.unwrap();
        assert!(vault.used_by(&path("lib.typ")).is_empty());
    }

    async fn dependents_are_transitive() {
        let vault = vault(&[
            ("A.typ", "#import \"B.typ\"\n"),
            ("B.typ", "#import \"C.typ\"\n"),
            ("C.typ", "= C\n"),
            ("Unrelated.typ", "= Unrelated\n"),
        ])
        .await;
        // Editing C invalidates B (which imports it) and A (which imports B).
        assert_eq!(
            strings(&vault.dependents(&path("C.typ"))),
            ["A.typ", "B.typ"]
        );
        assert_eq!(strings(&vault.dependents(&path("B.typ"))), ["A.typ"]);
        assert!(vault.dependents(&path("Unrelated.typ")).is_empty());
    }

    async fn a_file_a_note_reads_has_dependents_there_or_not() {
        let vault = vault(&[
            ("Home.typ", "#import \"lib/table.typ\": table\n"),
            ("lib/table.typ", "#let table = csv(\"/data/table.csv\")\n"),
            ("Other.typ", "#json(\"data/other.json\")\n"),
            ("data/other.json", "{}"),
        ])
        .await;
        assert_eq!(strings(&vault.used_by(&path("data/table.csv"))), ["lib/table.typ"]);
        assert_eq!(
            strings(&vault.dependents(&path("data/table.csv"))),
            ["Home.typ", "lib/table.typ"]
        );
        assert_eq!(strings(&vault.dependents(&path("data/other.json"))), ["Other.typ"]);
    }

    async fn the_dependents_of_a_folder_are_those_of_everything_in_it() {
        let vault = vault(&[
            ("Home.typ", "#include \"parts/deep/a.typ\"\n"),
            ("Other.typ", "#csv(\"parts/missing.csv\")\n"),
            ("Unrelated.typ", "#csv(\"parts.csv\")\n"),
            ("parts/deep/a.typ", "= A\n"),
        ])
        .await;
        assert_eq!(
            strings(&vault.dependents(&path("parts"))),
            ["Home.typ", "Other.typ"]
        );
    }

    async fn dependents_terminate_on_cycles_and_never_include_the_path() {
        let vault = vault(&[
            ("A.typ", "#import \"B.typ\"\n"),
            ("B.typ", "#import \"A.typ\"\n"),
            ("Self.typ", "#import \"Self.typ\"\n"),
        ])
        .await;
        assert_eq!(strings(&vault.dependents(&path("A.typ"))), ["B.typ"]);
        assert_eq!(strings(&vault.dependents(&path("B.typ"))), ["A.typ"]);
        assert!(vault.dependents(&path("Self.typ")).is_empty());
    }

    async fn moving_a_note_re_resolves_its_relative_imports() {
        let mut vault = vault(&[
            ("notes/a.typ", "#import \"b.typ\"\n"),
            ("notes/b.typ", "= B\n"),
        ])
        .await;
        assert_eq!(strings(&vault.used_by(&path("notes/b.typ"))), ["notes/a.typ"]);
        vault
            .create_folder(&VaultPath::ROOT, "elsewhere")
            .await
            .unwrap();
        // After the move, `b.typ` in the note's text now points at the new
        // folder's `b.typ`, not the old one's.
        vault
            .move_to(&path("notes/a.typ"), &path("elsewhere"))
            .await
            .unwrap();
        assert!(vault.used_by(&path("notes/b.typ")).is_empty());
        assert_eq!(
            strings(&vault.used_by(&path("elsewhere/b.typ"))),
            ["elsewhere/a.typ"]
        );
    }

    async fn package_imports_are_not_dependencies() {
        let vault = vault(&[
            ("Home.typ", "#import \"@preview/skia:0.1.0\": pdf\n"),
        ])
        .await;
        assert!(vault.used_by(&path("@preview/skia.typ")).is_empty());
        assert!(vault.dependents(&path("@preview/skia.typ")).is_empty());
    }

    async fn rescan_rebuilds_the_dependency_index() {
        let mut vault = vault(&[("Home.typ", "#import \"lib.typ\"\n")]).await;
        assert_eq!(strings(&vault.used_by(&path("lib.typ"))), ["Home.typ"]);
        vault
            .write_note(&path("Home.typ"), "#import \"other.typ\"\n")
            .await
            .unwrap();
        // The rescan clears and rebuilds the index from storage, and the
        // dependency edges come back with it.
        assert!(vault.rescan().await.unwrap().is_none());
        assert!(vault.used_by(&path("lib.typ")).is_empty());
        assert_eq!(strings(&vault.used_by(&path("other.typ"))), ["Home.typ"]);
    }
}

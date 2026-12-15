mod support;

use rocky_core::{Error, MemoryStorage, NodeKind, Storage as _, Vault, VaultPath};
use support::async_test;

fn path(path: &str) -> VaultPath {
    VaultPath::new(path).unwrap()
}

async fn vault(files: &[(&str, &str)]) -> (Vault<MemoryStorage>, MemoryStorage) {
    let storage =
        MemoryStorage::with_files(files.iter().map(|(path, text)| (*path, text.as_bytes())));
    (Vault::open(storage.clone()).await.unwrap(), storage)
}

async_test! {
    async fn write_file_keeps_bytes_that_are_not_text() {
        // A plugin's binary file (an .xlsx is a zip: "PK", then any bytes).
        let (mut vault, storage) = vault(&[("Budget.xlsx", "")]).await;
        let bytes = [0x50, 0x4b, 0x03, 0x04, 0xff, 0x00, 0xfe];

        vault.write_file(&path("Budget.xlsx"), &bytes).await.unwrap();

        assert_eq!(storage.read(&path("Budget.xlsx")).await.unwrap(), Some(bytes.to_vec()));
        assert_eq!(vault.read_file(&path("Budget.xlsx")).await.unwrap(), Some(bytes.to_vec()));
        assert_eq!(vault.rescan().await.unwrap(), None);
    }

    async fn write_file_replaces_the_bytes_of_an_indexed_non_note_file() {
        let (mut vault, storage) = vault(&[("main.rs", "fn main() {}")]).await;

        vault.write_file(&path("main.rs"), "fn main() { run() }".as_bytes()).await.unwrap();

        assert_eq!(
            storage.read(&path("main.rs")).await.unwrap(),
            Some(b"fn main() { run() }".to_vec())
        );
        assert_eq!(
            vault.read_file(&path("main.rs")).await.unwrap(),
            Some(b"fn main() { run() }".to_vec())
        );
        assert_eq!(
            vault.tree().children.iter().find(|node| node.path == path("main.rs")).unwrap().kind,
            NodeKind::File
        );
    }

    async fn write_file_is_not_reported_as_an_external_change() {
        let (mut vault, _) = vault(&[("main.rs", "a")]).await;

        vault.write_file(&path("main.rs"), b"b").await.unwrap();

        assert_eq!(vault.rescan().await.unwrap(), None);
    }

    async fn write_file_on_a_note_keeps_the_index_in_step_like_write_note() {
        let (mut vault, _) = vault(&[("Ideas.typ", "= Ideas")]).await;

        vault
            .write_file(&path("Ideas.typ"), b"/*---\naliases: [Thoughts]\n---*/\n= Ideas")
            .await
            .unwrap();

        assert_eq!(
            vault.resolve_link(&path("Ideas.typ"), "Thoughts").resolution,
            rocky_core::Resolution::Resolved(path("Ideas.typ"))
        );
        assert_eq!(vault.rescan().await.unwrap(), None);
    }

    async fn write_file_refuses_missing_folder_and_ignored_paths() {
        let (mut vault, _) = vault(&[
            (".rocky/settings.json", r#"{ "ignore": ["build"] }"#),
            ("build/out.txt", "ignored"),
            ("Notes/todo.txt", "x"),
        ])
        .await;

        for refused in ["Notes", "Missing.txt", "build/out.txt", ".rocky/settings.json"] {
            assert!(
                matches!(
                    vault.write_file(&path(refused), b"x").await,
                    Err(Error::NotFound(p)) if p == path(refused)
                ),
                "{refused} must be refused"
            );
        }
    }
}

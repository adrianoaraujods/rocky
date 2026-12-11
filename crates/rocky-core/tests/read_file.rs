mod support;

use rocky_core::{MemoryStorage, Storage as _, Vault, VaultPath};
use support::async_test;

fn path(path: &str) -> VaultPath {
    VaultPath::new(path).unwrap()
}

async fn vault(files: &[(&str, &[u8])]) -> Vault<MemoryStorage> {
    Vault::open(MemoryStorage::with_files(
        files.iter().map(|(path, bytes)| (*path, *bytes)),
    ))
    .await
    .unwrap()
}

async_test! {
    async fn read_file_returns_a_notes_bytes() {
        let vault = vault(&[("Ideas.typ", b"= Ideas\n")]).await;

        assert_eq!(
            vault.read_file(&path("Ideas.typ")).await.unwrap(),
            Some(b"= Ideas\n".to_vec())
        );
    }

    async fn read_file_returns_an_images_bytes() {
        let png = [0x89u8, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
        let vault = vault(&[("logo.png", &png)]).await;

        assert_eq!(
            vault.read_file(&path("logo.png")).await.unwrap(),
            Some(png.to_vec())
        );
    }

    async fn read_file_of_a_missing_path_is_none() {
        let vault = vault(&[("Notes/Ideas.typ", b"= Ideas\n")]).await;

        assert_eq!(vault.read_file(&path("Nowhere.typ")).await.unwrap(), None);
        // A folder is no file, whatever the index holds under that name.
        assert_eq!(vault.read_file(&path("Notes")).await.unwrap(), None);
    }

    async fn read_file_of_a_deleted_file_is_none() {
        let gone: [(&str, &[u8]); 1] = [("Gone.typ", b"= Gone\n")];
        let files = MemoryStorage::with_files(gone);
        let vault = Vault::open(files.clone()).await.unwrap();

        assert!(vault.read_file(&path("Gone.typ")).await.unwrap().is_some());
        files.delete(&path("Gone.typ")).await.unwrap();

        assert_eq!(vault.read_file(&path("Gone.typ")).await.unwrap(), None);
    }

    async fn read_file_never_reads_rocky_or_ignored_files() {
        let vault = vault(&[
            (".rocky/settings.json", br#"{ "ignore": ["build"] }"#),
            (".rocky/trash/Old.typ", b"= Old\n"),
            ("build/out.pdf", b"%PDF-"),
            ("Kept.typ", b"= Kept\n"),
        ])
        .await;

        assert_eq!(
            vault.read_file(&path(".rocky/settings.json")).await.unwrap(),
            None
        );
        assert_eq!(
            vault.read_file(&path(".rocky/trash/Old.typ")).await.unwrap(),
            None
        );
        assert_eq!(vault.read_file(&path("build/out.pdf")).await.unwrap(), None);
        assert!(vault.read_file(&path("Kept.typ")).await.unwrap().is_some());
    }
}

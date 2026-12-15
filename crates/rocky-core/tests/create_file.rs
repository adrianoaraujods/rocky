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
    async fn create_file_writes_a_non_note_file_the_index_knows() {
        let (mut vault, storage) = vault(&[("Work/Plan.typ", "= Plan")]).await;

        let created = vault
            .create_file(&path("Work"), "Sketch.excalidraw", b"{}")
            .await
            .unwrap();

        assert_eq!(created, path("Work/Sketch.excalidraw"));
        assert_eq!(storage.read(&created).await.unwrap(), Some(b"{}".to_vec()));
        assert_eq!(vault.read_file(&created).await.unwrap(), Some(b"{}".to_vec()));
        let work = vault.tree().children.into_iter().find(|node| node.path == path("Work")).unwrap();
        let file = work.children.iter().find(|node| node.path == created).unwrap();
        assert_eq!(file.kind, NodeKind::File);
        // It is Rocky's own write: not reported back as an external change.
        assert_eq!(vault.rescan().await.unwrap(), None);
        // And a frame can save it afterwards.
        vault.write_file(&created, b"{\"a\":1}").await.unwrap();
    }

    async fn create_file_refuses_what_create_note_and_create_folder_refuse() {
        let (mut vault, _) = vault(&[("Taken.txt", "x"), ("Work/Plan.typ", "")]).await;

        assert!(matches!(
            vault.create_file(&VaultPath::ROOT, "Taken.txt", b"y").await,
            Err(Error::AlreadyExists(p)) if p == path("Taken.txt")
        ));
        assert!(matches!(
            vault.create_file(&path("Missing"), "a.txt", b"").await,
            Err(Error::NotFound(p)) if p == path("Missing")
        ));
        assert!(matches!(
            vault.create_file(&VaultPath::ROOT, "a/b.txt", b"").await,
            Err(Error::InvalidName { .. })
        ));
        assert!(matches!(
            vault.create_file(&VaultPath::ROOT, "", b"").await,
            Err(Error::InvalidName { .. })
        ));
    }

    async fn create_file_leaves_notes_to_create_note() {
        let (mut vault, storage) = vault(&[]).await;

        assert!(vault.create_file(&VaultPath::ROOT, "Idea.typ", b"= Idea").await.is_err());
        assert_eq!(storage.read(&path("Idea.typ")).await.unwrap(), None);
    }
}

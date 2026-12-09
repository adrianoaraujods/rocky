//! Seam 1 again, for the native filesystem backend: vaults in a real folder
//! on the device (desktop, Android, the server). Native only.
#![cfg(not(target_arch = "wasm32"))]

use std::fs;
use std::path::Path;

use rocky_core::{FolderStorage, NodeKind, Storage, TreeNode, Vault, VaultPath};

fn path(path: &str) -> VaultPath {
    VaultPath::new(path).unwrap()
}

/// A temporary folder holding `files` (vault paths and contents).
fn folder(files: &[(&str, &str)]) -> tempfile::TempDir {
    let dir = tempfile::tempdir().unwrap();
    for (file, text) in files {
        let file = dir.path().join(file);
        fs::create_dir_all(file.parent().unwrap()).unwrap();
        fs::write(file, text).unwrap();
    }
    dir
}

fn open(root: &Path) -> Vault<FolderStorage> {
    pollster::block_on(Vault::open(FolderStorage::new(root).unwrap())).unwrap()
}

fn names(node: &TreeNode) -> Vec<(String, NodeKind)> {
    node.children
        .iter()
        .map(|child| (child.name.clone(), child.kind))
        .collect()
}

#[test]
fn a_folder_on_the_device_opens_as_a_vault() {
    let dir = folder(&[
        ("Ideas.typ", "= Ideas"),
        ("Projects/Rocky.typ", "= Rocky"),
        ("Projects/plan.pdf", "%PDF"),
        (".rocky/settings.json", r#"{ "ignore": ["drafts"] }"#),
        ("drafts/Secret.typ", ""),
    ]);
    fs::create_dir(dir.path().join("Empty")).unwrap();

    let vault = open(dir.path());

    assert_eq!(
        names(&vault.tree()),
        [
            ("Empty".to_owned(), NodeKind::Folder),
            ("Projects".to_owned(), NodeKind::Folder),
            ("Ideas.typ".to_owned(), NodeKind::Note),
        ]
    );
    assert_eq!(
        names(&vault.tree().children[1]),
        [
            ("plan.pdf".to_owned(), NodeKind::File),
            ("Rocky.typ".to_owned(), NodeKind::Note),
        ]
    );
    assert_eq!(
        pollster::block_on(vault.read_note(&path("Projects/Rocky.typ"))).unwrap(),
        "= Rocky"
    );
}

#[test]
fn saving_a_note_writes_the_real_file_and_its_folders() {
    let dir = folder(&[("Ideas.typ", "= Ideas")]);
    let mut vault = open(dir.path());

    pollster::block_on(vault.write_note(&path("Ideas.typ"), "= Ideas\n\nEdited.")).unwrap();
    pollster::block_on(vault.write_note(&path("Daily/2026-12-09.typ"), "= Today")).unwrap();

    assert_eq!(
        fs::read_to_string(dir.path().join("Ideas.typ")).unwrap(),
        "= Ideas\n\nEdited."
    );
    assert_eq!(
        fs::read_to_string(dir.path().join("Daily/2026-12-09.typ")).unwrap(),
        "= Today"
    );
    // Nothing else is left behind by the save.
    let mut files: Vec<_> = fs::read_dir(dir.path())
        .unwrap()
        .map(|entry| entry.unwrap().file_name().into_string().unwrap())
        .collect();
    files.sort();
    assert_eq!(files, ["Daily", "Ideas.typ"]);
}

#[test]
fn trashing_moves_the_file_into_the_vault_trash_on_disk() {
    let dir = folder(&[("Projects/Rocky.typ", "= Rocky")]);
    let storage = FolderStorage::new(dir.path()).unwrap();

    pollster::block_on(storage.trash(&path("Projects/Rocky.typ"))).unwrap();

    assert!(!dir.path().join("Projects/Rocky.typ").exists());
    assert_eq!(
        fs::read_to_string(dir.path().join(".rocky/trash/Projects/Rocky.typ")).unwrap(),
        "= Rocky"
    );
}

#[test]
fn renaming_moves_the_folder_in_place_on_disk() {
    let dir = folder(&[
        ("Projects/Rocky.typ", "= Rocky"),
        ("Projects/plan.pdf", "%PDF"),
    ]);
    #[cfg(unix)]
    let inode = {
        use std::os::unix::fs::MetadataExt;
        fs::metadata(dir.path().join("Projects/Rocky.typ"))
            .unwrap()
            .ino()
    };
    let mut vault = open(dir.path());

    let renamed = pollster::block_on(vault.rename(&path("Projects"), "Work")).unwrap();

    assert_eq!(renamed, path("Work"));
    assert!(!dir.path().join("Projects").exists());
    assert_eq!(
        fs::read_to_string(dir.path().join("Work/Rocky.typ")).unwrap(),
        "= Rocky"
    );
    assert_eq!(
        fs::read_to_string(dir.path().join("Work/plan.pdf")).unwrap(),
        "%PDF"
    );
    // The same file, moved rather than copied.
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        let moved = fs::metadata(dir.path().join("Work/Rocky.typ"))
            .unwrap()
            .ino();
        assert_eq!(moved, inode);
    }
    assert_eq!(
        pollster::block_on(vault.read_note(&path("Work/Rocky.typ"))).unwrap(),
        "= Rocky"
    );
}

#[test]
fn renaming_never_replaces_what_is_already_there() {
    let dir = folder(&[("Ideas.typ", "= Ideas"), ("Plans.typ", "= Plans")]);
    let storage = FolderStorage::new(dir.path()).unwrap();

    let error = pollster::block_on(storage.rename(&path("Ideas.typ"), &path("Plans.typ")));

    assert_eq!(
        error,
        Err(rocky_core::Error::AlreadyExists(path("Plans.typ")))
    );
    assert_eq!(
        fs::read_to_string(dir.path().join("Ideas.typ")).unwrap(),
        "= Ideas"
    );
    assert_eq!(
        fs::read_to_string(dir.path().join("Plans.typ")).unwrap(),
        "= Plans"
    );
}

#[test]
fn renaming_something_missing_fails_with_not_found() {
    let dir = folder(&[("Ideas.typ", "")]);
    let storage = FolderStorage::new(dir.path()).unwrap();

    assert_eq!(
        pollster::block_on(storage.rename(&path("Gone.typ"), &path("Here.typ"))),
        Err(rocky_core::Error::NotFound(path("Gone.typ")))
    );
    assert!(!dir.path().join("Here.typ").exists());
}

#[test]
fn only_an_existing_folder_opens_as_a_vault() {
    let dir = folder(&[("Ideas.typ", "")]);

    assert!(FolderStorage::new(dir.path().join("Missing")).is_err());
    assert!(FolderStorage::new(dir.path().join("Ideas.typ")).is_err());
}

/// Native shells run the vault behind async commands on a thread pool, so
/// its futures must be `Send`.
#[test]
fn a_folder_vault_can_be_used_from_any_thread() {
    fn send<T: Send>(value: T) -> T {
        value
    }
    let dir = folder(&[("Ideas.typ", "= Ideas")]);
    let mut vault =
        pollster::block_on(send(Vault::open(FolderStorage::new(dir.path()).unwrap()))).unwrap();

    let text = pollster::block_on(send(vault.read_note(&path("Ideas.typ")))).unwrap();
    pollster::block_on(send(vault.write_note(&path("Ideas.typ"), &text))).unwrap();
    let vault = std::thread::spawn(move || vault).join().unwrap();
    assert_eq!(vault.tree().children.len(), 1);
}

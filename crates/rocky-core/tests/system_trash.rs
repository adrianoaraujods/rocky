//! Seam 1 for the desktop: a device-folder vault set to use the operating
//! system's trash (ADR-0019). Linux only, against a FreeDesktop trash in a
//! temporary folder: the test runs itself again with `XDG_DATA_HOME` there,
//! so the user's real trash is never touched.
#![cfg(target_os = "linux")]

use std::fs;
use std::path::Path;
use std::process::Command;

use rocky_core::{FolderStorage, NodeKind, Vault, VaultPath};

const CHILD: &str = "ROCKY_SYSTEM_TRASH_TEST_DIR";

fn path(path: &str) -> VaultPath {
    VaultPath::new(path).unwrap()
}

/// Runs `test` (this file's test of that name) in a child process whose
/// trash lives in `dir/data/Trash`, with its vault at `dir/vault`.
fn in_isolated_trash(test: &str, dir: &Path) {
    let status = Command::new(std::env::current_exe().unwrap())
        .args([test, "--exact", "--nocapture", "--test-threads=1"])
        .env("XDG_DATA_HOME", dir.join("data"))
        .env(CHILD, dir)
        .status()
        .unwrap();
    assert!(status.success(), "{test} failed in its isolated trash");
}

#[test]
fn deleting_on_the_desktop_sends_files_to_the_system_trash() {
    let Some(dir) = std::env::var_os(CHILD) else {
        let dir = tempfile::tempdir().unwrap();
        fs::create_dir_all(dir.path().join("data")).unwrap();
        fs::create_dir_all(dir.path().join("vault/Projects")).unwrap();
        fs::write(dir.path().join("vault/Projects/Rocky.typ"), "= Rocky").unwrap();
        fs::write(dir.path().join("vault/Ideas.typ"), "= Ideas").unwrap();
        in_isolated_trash(
            "deleting_on_the_desktop_sends_files_to_the_system_trash",
            dir.path(),
        );
        return;
    };
    let dir = Path::new(&dir);
    let vault_dir = dir.join("vault");
    let storage = FolderStorage::new(&vault_dir).unwrap().with_system_trash();
    let mut vault = pollster::block_on(Vault::open(storage)).unwrap();
    assert!(vault.uses_system_trash());

    pollster::block_on(vault.trash(&path("Projects"))).unwrap();

    assert!(!vault_dir.join("Projects").exists());
    assert!(
        !vault_dir.join(".rocky").exists(),
        "the fallback trash is unused"
    );
    assert_eq!(
        fs::read_to_string(dir.join("data/Trash/files/Projects/Rocky.typ")).unwrap(),
        "= Rocky"
    );
    let info = fs::read_to_string(dir.join("data/Trash/info/Projects.trashinfo")).unwrap();
    assert!(info.contains("vault/Projects"), "{info}");
    let names: Vec<_> = vault
        .tree()
        .children
        .iter()
        .map(|node| (node.name.clone(), node.kind))
        .collect();
    assert_eq!(names, [("Ideas.typ".to_owned(), NodeKind::Note)]);
    assert_eq!(pollster::block_on(vault.trashed()).unwrap(), []);
}

#[test]
fn a_device_folder_uses_the_fallback_trash_unless_told_otherwise() {
    // Android and the server open folders this way.
    let dir = tempfile::tempdir().unwrap();
    fs::write(dir.path().join("Ideas.typ"), "= Ideas").unwrap();
    let mut vault =
        pollster::block_on(Vault::open(FolderStorage::new(dir.path()).unwrap())).unwrap();
    assert!(!vault.uses_system_trash());

    pollster::block_on(vault.trash(&path("Ideas.typ"))).unwrap();

    assert_eq!(
        fs::read_to_string(dir.path().join(".rocky/trash/Ideas.typ")).unwrap(),
        "= Ideas"
    );
    let restored = pollster::block_on(vault.restore(&path(".rocky/trash/Ideas.typ"))).unwrap();
    assert_eq!(
        fs::read_to_string(dir.path().join(restored.as_str())).unwrap(),
        "= Ideas"
    );
}

/// The library that moves things to the system's trash goes on for ever with a
/// link to a folder that has to be copied to another disk.
#[test]
fn a_link_to_a_folder_does_not_go_to_a_trash_on_another_disk() {
    let Some(dir) = std::env::var_os(CHILD) else {
        // Elsewhere there is only one disk to test with.
        let Ok(disk) = tempfile::tempdir_in("/dev/shm") else {
            return;
        };
        let dir = tempfile::tempdir().unwrap();
        fs::create_dir_all(dir.path().join("vault")).unwrap();
        fs::create_dir_all(dir.path().join("outside")).unwrap();
        fs::write(dir.path().join("outside/Ideas.typ"), "= Ideas").unwrap();
        let link = dir.path().join("vault/Link");
        std::os::unix::fs::symlink(dir.path().join("outside"), link).unwrap();
        std::os::unix::fs::symlink(disk.path(), dir.path().join("data")).unwrap();
        in_isolated_trash(
            "a_link_to_a_folder_does_not_go_to_a_trash_on_another_disk",
            dir.path(),
        );
        return;
    };
    let dir = Path::new(&dir);
    let storage = FolderStorage::new(&dir.join("vault"))
        .unwrap()
        .with_system_trash();
    let mut vault = pollster::block_on(Vault::open(storage)).unwrap();
    pollster::block_on(vault.trash(&path("Link"))).unwrap();
    assert!(dir.join("vault/Link").symlink_metadata().is_err());
    assert!(dir.join("outside/Ideas.typ").exists());
    assert!(!dir.join("data/Trash/files/Link").exists());
}

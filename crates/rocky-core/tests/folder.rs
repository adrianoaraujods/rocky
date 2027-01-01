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

/// The path of every file in the tree.
#[cfg(unix)]
fn files(node: &TreeNode) -> Vec<String> {
    let inside = node.children.iter().flat_map(files);
    let own = (node.kind != NodeKind::Folder).then(|| node.path.to_string());
    own.into_iter().chain(inside).collect()
}

#[cfg(unix)]
#[test]
fn a_linked_folder_is_listed_once_however_many_links_lead_to_it() {
    use std::os::unix::fs::symlink;

    // As pnpm links packages: each one uses all those before it, so the paths
    // to their files double with every package.
    let dir = folder(&[("packages/0/file.js", ""), ("Notes.typ", "= Notes")]);
    let packages = dir.path().join("packages");
    for package in 1..12 {
        let uses = packages.join(format!("{package}/uses"));
        fs::create_dir_all(&uses).unwrap();
        fs::write(packages.join(format!("{package}/file.js")), "").unwrap();
        for other in 0..package {
            symlink(
                packages.join(other.to_string()),
                uses.join(other.to_string()),
            )
            .unwrap();
        }
    }
    // Round in circles, and to a folder that has the vault in it.
    symlink(dir.path(), dir.path().join("self")).unwrap();
    symlink("/", dir.path().join("everything")).unwrap();
    // A linked file is no more work than any other.
    symlink("Notes.typ", dir.path().join("Linked.typ")).unwrap();

    let mut found = files(&open(dir.path()).tree());
    found.retain(|path| !path.starts_with("packages/"));
    assert_eq!(found, ["Linked.typ", "Notes.typ"]);
    assert_eq!(files(&open(dir.path()).tree()).len(), 12 + 2);
}

#[cfg(unix)]
#[test]
fn a_linked_folder_from_elsewhere_is_in_the_vault() {
    use std::os::unix::fs::symlink;

    let elsewhere = folder(&[("app/main.js", ""), ("lib/deep/lib.js", "")]);
    symlink("../lib", elsewhere.path().join("app/lib")).unwrap();
    symlink("../../app", elsewhere.path().join("lib/deep/app")).unwrap();
    let dir = folder(&[]);
    symlink(elsewhere.path(), dir.path().join("Code")).unwrap();
    symlink(elsewhere.path().join("app"), dir.path().join("App")).unwrap();

    // Each link from the vault is followed. What it leads to is not listed
    // again from inside, and `lib` is no part of `app`.
    assert_eq!(
        files(&open(dir.path()).tree()),
        [
            "App/lib/deep/lib.js",
            "App/main.js",
            "Code/app/main.js",
            "Code/lib/deep/lib.js"
        ]
    );
}

#[cfg(unix)]
#[test]
fn a_link_to_an_ignored_folder_is_the_only_way_to_it() {
    use std::os::unix::fs::symlink;

    let dir = folder(&[
        (".rocky/settings.json", r#"{ "ignore": ["archive"] }"#),
        ("archive/2026/Plan.typ", "= Plan"),
    ]);
    symlink("archive/2026", dir.path().join("Current")).unwrap();
    symlink("..", dir.path().join("archive/2026/back")).unwrap();

    assert_eq!(files(&open(dir.path()).tree()), ["Current/Plan.typ"]);
}

#[cfg(unix)]
#[test]
fn a_trashed_folder_takes_along_what_it_links_to() {
    use std::os::unix::fs::symlink;

    let dir = folder(&[("Shared/logo.svg", "<svg/>"), ("Project/Ideas.typ", "")]);
    symlink("../Shared", dir.path().join("Project/assets")).unwrap();
    let mut vault = open(dir.path());

    pollster::block_on(vault.trash(&path("Project"))).unwrap();
    let trashed = pollster::block_on(vault.trashed()).unwrap();
    pollster::block_on(vault.restore(&trashed[0].path)).unwrap();

    let logo = dir.path().join("Project/assets/logo.svg");
    assert_eq!(fs::read_to_string(logo).unwrap(), "<svg/>");
}

/// A file of 40 GB takes no room on the disk, but none can hold it in memory.
#[cfg(unix)]
#[test]
fn a_huge_file_that_keeps_changing_is_followed_without_reading_it() {
    let dir = folder(&[("Ideas.typ", "= Ideas")]);
    let film = dir.path().join("Film.mp4");
    let grow = |size| {
        let file = fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(&film)
            .unwrap();
        file.set_len(size).unwrap();
    };
    grow(40 << 30);

    let mut vault = open(dir.path());
    assert_eq!(files(&vault.tree()), ["Film.mp4", "Ideas.typ"]);
    assert_eq!(pollster::block_on(vault.rescan()).unwrap(), None);

    grow(41 << 30);
    let delta = pollster::block_on(vault.rescan()).unwrap().unwrap();
    assert_eq!(delta.changed, [path("Film.mp4")]);
}

/// Programs leave these in their folders to be talked to. Reading a pipe waits
/// until something is written to it.
#[cfg(unix)]
#[test]
fn a_pipe_or_a_socket_is_no_file_of_the_vault() {
    let dir = folder(&[("Ideas.typ", "= Ideas")]);
    let pipe = dir.path().join("Pipe.typ");
    let made = std::process::Command::new("mkfifo").arg(&pipe).status();
    assert!(made.unwrap().success());
    let _socket = std::os::unix::net::UnixListener::bind(dir.path().join("Socket.typ")).unwrap();
    std::os::unix::fs::symlink(&pipe, dir.path().join("Link.typ")).unwrap();

    let vault = open(dir.path());

    assert_eq!(files(&vault.tree()), ["Ideas.typ"]);
    assert!(vault.unreadable().is_empty());
    // One that took the place of a file since that was listed.
    let read = pollster::block_on(vault.storage().read(&path("Pipe.typ")));
    assert_eq!(read, Ok(None));
}

/// It may be listed, but nothing in it looked at.
#[cfg(unix)]
#[test]
fn a_folder_that_may_not_be_entered_keeps_what_was_known_of_it() {
    use std::os::unix::fs::PermissionsExt as _;

    let dir = folder(&[("Ideas.typ", ""), ("data/One.typ", "")]);
    let mut vault = open(dir.path());
    let data = dir.path().join("data");
    let allow = |mode| fs::set_permissions(&data, fs::Permissions::from_mode(mode)).unwrap();
    allow(0o644);
    if fs::metadata(data.join("One.typ")).is_ok() {
        return; // Run by root, whom nothing is refused.
    }

    assert_eq!(pollster::block_on(vault.rescan()).unwrap(), None);

    assert_eq!(vault.unreadable()[0].path, path("data"));
    assert_eq!(files(&vault.tree()), ["data/One.typ", "Ideas.typ"]);
    allow(0o755);
}

/// A name that no vault path can have, in a folder with others: files made on
/// an old system, or unpacked from an archive of one.
#[cfg(target_os = "linux")]
fn unlisted(dir: &Path) -> std::path::PathBuf {
    use std::os::unix::ffi::OsStrExt as _;
    dir.join(std::ffi::OsStr::from_bytes(b"caf\xe9.txt"))
}

#[cfg(target_os = "linux")]
#[test]
fn a_trashed_folder_keeps_what_cannot_be_listed_or_read() {
    use std::os::unix::fs::{PermissionsExt as _, symlink};

    let dir = folder(&[("Old/a.typ", "a"), ("Old/locked.txt", "locked")]);
    let old = dir.path().join("Old");
    fs::write(unlisted(&old), "kept").unwrap();
    symlink("nowhere", old.join("broken")).unwrap();
    fs::set_permissions(old.join("locked.txt"), fs::Permissions::from_mode(0o0)).unwrap();
    let mut vault = open(dir.path());

    pollster::block_on(vault.trash(&path("Old"))).unwrap();
    assert!(!old.exists());
    pollster::block_on(vault.restore(&path(".rocky/trash/Old"))).unwrap();
    assert_eq!(files(&vault.tree()), ["Old/a.typ", "Old/locked.txt"]);

    assert_eq!(fs::read_to_string(unlisted(&old)).unwrap(), "kept");
    assert!(fs::symlink_metadata(old.join("broken")).is_ok());
    fs::set_permissions(old.join("locked.txt"), fs::Permissions::from_mode(0o600)).unwrap();
    assert_eq!(
        fs::read_to_string(old.join("locked.txt")).unwrap(),
        "locked"
    );
}

/// The trash is on another disk, so a folder is copied there and then deleted.
#[cfg(target_os = "linux")]
#[test]
fn a_folder_that_cannot_be_copied_whole_to_the_trash_stays_whole() {
    use std::os::unix::fs::{MetadataExt as _, PermissionsExt as _, symlink};

    let dir = folder(&[("Old/a.typ", "a"), ("Old/Deep/b.typ", "b")]);
    let Ok(disk) = tempfile::tempdir_in("/dev/shm") else {
        return;
    };
    let device = |path: &Path| fs::metadata(path).unwrap().dev();
    if device(disk.path()) == device(dir.path()) {
        return;
    }
    fs::create_dir(dir.path().join(".rocky")).unwrap();
    symlink(disk.path(), dir.path().join(".rocky/trash")).unwrap();
    let deep = dir.path().join("Old/Deep");
    let mut vault = open(dir.path());
    let mut refused = |why: &str| {
        let error = pollster::block_on(vault.trash(&path("Old"))).unwrap_err();
        assert!(error.to_string().contains(why), "{error}");
        assert_eq!(files(&vault.tree()), ["Old/Deep/b.typ", "Old/a.typ"]);
        for file in ["Old/a.typ", "Old/Deep/b.typ"] {
            assert!(dir.path().join(file).exists(), "{file}");
        }
        assert!(!disk.path().join("Old").exists());
        assert_eq!(pollster::block_on(vault.trashed()).unwrap(), []);
    };

    fs::write(unlisted(&deep), "kept").unwrap();
    refused("its name is not valid UTF-8");
    assert_eq!(fs::read_to_string(unlisted(&deep)).unwrap(), "kept");
    fs::remove_file(unlisted(&deep)).unwrap();

    symlink("nowhere", deep.join("broken")).unwrap();
    refused("it is a broken link");
    fs::remove_file(deep.join("broken")).unwrap();

    symlink("..", deep.join("up")).unwrap();
    refused("it is a link to a folder of this vault");
    fs::remove_file(deep.join("up")).unwrap();

    let locked = deep.join("b.typ");
    fs::set_permissions(&locked, fs::Permissions::from_mode(0o0)).unwrap();
    if fs::read(&locked).is_err() {
        refused("Permission denied");
    }
    fs::set_permissions(&locked, fs::Permissions::from_mode(0o600)).unwrap();

    pollster::block_on(vault.trash(&path("Old"))).unwrap();
    assert!(!dir.path().join("Old").exists());
    assert!(disk.path().join("Old/Deep/b.typ").exists());

    pollster::block_on(vault.restore(&path(".rocky/trash/Old"))).unwrap();
    assert_eq!(files(&vault.tree()), ["Old/Deep/b.typ", "Old/a.typ"]);
    assert!(!disk.path().join("Old").exists());

    symlink("nowhere", deep.join("broken")).unwrap();
    pollster::block_on(vault.trash(&path("Old/Deep"))).unwrap_err();
    assert_eq!(pollster::block_on(vault.trashed()).unwrap(), []);
}

/// A folder goes to the trash with its broken links.
#[cfg(unix)]
#[test]
fn what_is_trashed_later_takes_another_name_than_a_broken_link_there() {
    let dir = folder(&[("Old/data", "new")]);
    fs::create_dir_all(dir.path().join(".rocky/trash/Old")).unwrap();
    let link = dir.path().join(".rocky/trash/Old/data");
    std::os::unix::fs::symlink("nowhere", &link).unwrap();
    let mut vault = open(dir.path());

    pollster::block_on(vault.trash(&path("Old/data"))).unwrap();

    assert!(fs::symlink_metadata(&link).unwrap().is_symlink());
    let trashed = pollster::block_on(vault.trashed()).unwrap();
    assert_eq!(trashed.len(), 1);
    assert_eq!(trashed[0].path, path(".rocky/trash/Old/data (2)"));
    assert_eq!(trashed[0].original, path("Old/data"));
}

/// The folders that only held a restored file in the trash go too, but this one
/// holds more than its listing says.
#[cfg(target_os = "linux")]
#[test]
fn restoring_leaves_what_cannot_be_listed_in_the_trash() {
    let dir = folder(&[(".rocky/trash/Old/a.typ", "a")]);
    let left = unlisted(&dir.path().join(".rocky/trash/Old"));
    fs::write(&left, "kept").unwrap();
    let mut vault = open(dir.path());

    pollster::block_on(vault.restore(&path(".rocky/trash/Old/a.typ"))).unwrap();

    assert_eq!(fs::read_to_string(&left).unwrap(), "kept");
}

#[cfg(unix)]
#[test]
fn renaming_never_replaces_a_link_that_leads_nowhere() {
    let dir = folder(&[("Ideas.typ", "")]);
    let link = dir.path().join("Plan.typ");
    std::os::unix::fs::symlink("not there now", &link).unwrap();
    let mut vault = open(dir.path());

    let renamed = pollster::block_on(vault.rename(&path("Ideas.typ"), "Plan"));

    assert!(renamed.is_err());
    assert!(fs::symlink_metadata(&link).unwrap().is_symlink());
}

#[cfg(unix)]
#[test]
fn copying_never_writes_over_or_through_a_link_that_leads_nowhere() {
    let dir = folder(&[("Ideas.typ", "= Ideas")]);
    let link = dir.path().join("Ideas 1.typ");
    std::os::unix::fs::symlink("not there now", &link).unwrap();
    let mut vault = open(dir.path());

    let copy = pollster::block_on(vault.copy_file(&path("Ideas.typ"))).unwrap();

    assert_eq!(copy, path("Ideas 2.typ"));
    assert!(fs::symlink_metadata(&link).unwrap().is_symlink());
    assert!(!dir.path().join("not there now").exists());
}

#[cfg(unix)]
#[test]
fn a_copied_script_can_still_be_run() {
    use std::os::unix::fs::PermissionsExt as _;
    let dir = folder(&[("run.sh", "#!/bin/sh")]);
    fs::set_permissions(dir.path().join("run.sh"), fs::Permissions::from_mode(0o755)).unwrap();
    let mut vault = open(dir.path());

    pollster::block_on(vault.copy_file(&path("run.sh"))).unwrap();

    let copy = fs::metadata(dir.path().join("run 1.sh")).unwrap();
    assert_eq!(copy.permissions().mode() & 0o777, 0o755);
    assert_eq!(
        fs::read_to_string(dir.path().join("run 1.sh")).unwrap(),
        "#!/bin/sh"
    );
}

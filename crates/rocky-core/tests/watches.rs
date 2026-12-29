//! A vault whose storage tells where something changed (`Storage::changes`)
//! finds what one that is looked at everywhere does, and looks nowhere else.
#![cfg(target_os = "linux")]

use std::cell::RefCell;
use std::fs;
use std::os::unix::fs::symlink;
use std::path::Path;
use std::rc::Rc;
use std::time::Duration;

use pollster::block_on;
use rocky_core::{
    Changes, DirEntry, FolderStorage, IndexDelta, Result, Stat, Storage, SweepStep, TreeNode,
    Vault, VaultPath,
};

fn path(path: &str) -> VaultPath {
    VaultPath::new(path).unwrap()
}

/// A watched folder that records which folders are listed.
#[derive(Clone)]
struct Listed {
    folder: FolderStorage,
    lists: Rc<RefCell<Vec<String>>>,
}

impl Listed {
    fn new(root: &Path) -> Self {
        Self {
            folder: FolderStorage::new(root).unwrap().watched(),
            lists: Rc::default(),
        }
    }

    fn lists(&self) -> Vec<String> {
        let mut lists = self.lists.take();
        lists.sort();
        lists
    }
}

impl Storage for Listed {
    async fn read(&self, path: &VaultPath) -> Result<Option<Vec<u8>>> {
        self.folder.read(path).await
    }
    async fn write(&self, path: &VaultPath, bytes: &[u8]) -> Result<()> {
        self.folder.write(path, bytes).await
    }
    async fn create_folder(&self, path: &VaultPath) -> Result<()> {
        self.folder.create_folder(path).await
    }
    async fn delete(&self, path: &VaultPath) -> Result<()> {
        self.folder.delete(path).await
    }
    async fn list(&self, path: &VaultPath) -> Result<Vec<DirEntry>> {
        self.lists.borrow_mut().push(path.to_string());
        self.folder.list(path).await
    }
    async fn stat(&self, path: &VaultPath) -> Result<Option<Stat>> {
        self.folder.stat(path).await
    }
    fn changes(&self) -> Changes {
        self.folder.changes()
    }
}

fn sweep<S: Storage>(vault: &mut Vault<S>) -> Option<IndexDelta> {
    loop {
        if let SweepStep::Done(delta) = block_on(vault.sweep_step()).unwrap() {
            return delta;
        }
    }
}

/// The paths added, changed and removed.
fn told(delta: Option<IndexDelta>) -> [Vec<String>; 3] {
    let delta = delta.unwrap_or_default();
    [delta.added, delta.changed, delta.removed]
        .map(|paths| paths.iter().map(ToString::to_string).collect())
}

fn vault_in(files: &[&str]) -> (tempfile::TempDir, Listed, Vault<Listed>) {
    let root = tempfile::tempdir().unwrap();
    for file in files {
        write(&root.path().join(file), "= One");
    }
    let storage = Listed::new(root.path());
    let mut vault = block_on(Vault::open(storage.clone())).unwrap();
    // The first sweep looks everywhere, and watches from then on.
    assert_eq!(sweep(&mut vault), None);
    storage.lists();
    (root, storage, vault)
}

fn write(at: &Path, text: &str) {
    fs::create_dir_all(at.parent().unwrap()).unwrap();
    fs::write(at, text).unwrap();
}

#[test]
fn a_sweep_lists_the_folders_that_something_changed_in_and_no_other() {
    let (root, storage, mut vault) = vault_in(&["a/One.typ", "b/c/Two.typ", "b/Three.typ"]);

    assert_eq!(sweep(&mut vault), None);
    assert_eq!(storage.lists(), [""; 0]);
    assert_eq!(
        vault.pause_after(Duration::ZERO, false),
        Duration::from_millis(250)
    );

    write(&root.path().join("b/c/Two.typ"), "= Changed");
    assert_eq!(
        told(sweep(&mut vault)),
        [vec![], vec!["b/c/Two.typ".to_owned()], vec![]]
    );
    assert_eq!(storage.lists(), ["b/c"]);

    write(&root.path().join("a/new/deep/Four.typ"), "");
    fs::remove_dir_all(root.path().join("b/c")).unwrap();
    assert_eq!(
        told(sweep(&mut vault)),
        [
            vec![
                "a/new".into(),
                "a/new/deep".into(),
                "a/new/deep/Four.typ".into()
            ],
            vec![],
            vec!["b/c".to_owned(), "b/c/Two.typ".into()],
        ]
    );
    assert_eq!(storage.lists(), ["a", "a/new", "a/new/deep", "b", "b/c"]);
    assert_eq!(sweep(&mut vault), None);
    assert_eq!(storage.lists(), [""; 0]);

    // One that is asked for looks everywhere.
    assert_eq!(block_on(vault.rescan()).unwrap(), None);
    assert_eq!(storage.lists().len(), 5);
}

#[test]
fn a_folder_or_link_that_takes_the_place_of_another_is_listed_with_all_inside() {
    let (root, _, mut vault) = vault_in(&["now/in/Old.typ", "next/in/New.typ"]);
    let at = |path: &str| root.path().join(path);
    let elsewhere = tempfile::tempdir().unwrap();
    for release in ["1", "2"] {
        write(&elsewhere.path().join(release).join("in/Same.typ"), release);
        write(
            &elsewhere
                .path()
                .join(release)
                .join(format!("in/{release}.typ")),
            "",
        );
    }
    symlink(elsewhere.path().join("1"), at("current")).unwrap();
    sweep(&mut vault);

    fs::rename(at("now"), at("before")).unwrap();
    fs::rename(at("next"), at("now")).unwrap();
    symlink(elsewhere.path().join("2"), at("link")).unwrap();
    fs::rename(at("link"), at("current")).unwrap();

    let [added, changed, removed] = told(sweep(&mut vault));
    assert_eq!(
        added,
        [
            "before",
            "before/in",
            "before/in/Old.typ",
            "current/in/2.typ",
            "now/in/New.typ"
        ]
    );
    assert_eq!(changed, ["current/in/Same.typ"]);
    assert_eq!(
        removed,
        [
            "current/in/1.typ",
            "next",
            "next/in",
            "next/in/New.typ",
            "now/in/Old.typ"
        ]
    );
    // It is watched where it is now.
    write(&elsewhere.path().join("2/in/2.typ"), "= Two");
    write(&at("now/in/New.typ"), "= Two");
    assert_eq!(
        told(sweep(&mut vault))[1],
        ["current/in/2.typ", "now/in/New.typ"]
    );
}

#[test]
fn a_link_made_before_the_folder_it_leads_to_is_looked_at_once() {
    let (root, storage, mut vault) = vault_in(&["node_modules/a.js"]);
    let at = |path: &str| root.path().join(path);
    symlink(at("store/package"), at("node_modules/package")).unwrap();
    assert_eq!(sweep(&mut vault), None);

    write(&at("store/package/One.typ"), "");
    assert_eq!(
        told(sweep(&mut vault))[0],
        ["store", "store/package", "store/package/One.typ"]
    );
    storage.lists();
    assert_eq!(sweep(&mut vault), None);
    assert_eq!(storage.lists(), [""; 0]);
}

#[test]
fn a_file_whose_name_no_path_can_have_is_left_out_alone() {
    let (root, storage, mut vault) = vault_in(&["units/One.typ", "other/Two.typ"]);
    storage.lists();
    write(&root.path().join("units/disk\\x2duuid.swap"), "");
    write(&root.path().join("units/Three.typ"), "");

    assert_eq!(told(sweep(&mut vault))[0], ["units/Three.typ"]);
    assert_eq!(storage.lists(), ["units"]);
    assert_eq!(vault.unreadable(), []);
}

#[test]
fn a_change_in_a_file_that_a_link_leads_to_is_found() {
    let (root, _, mut vault) = vault_in(&["a/One.typ"]);
    let elsewhere = tempfile::tempdir().unwrap();
    let real = elsewhere.path().join("Real.typ");
    write(&real, "= One");
    symlink(&real, root.path().join("a/Link.typ")).unwrap();
    assert_eq!(told(sweep(&mut vault))[0], ["a/Link.typ"]);

    write(&real, "= Two");
    assert_eq!(told(sweep(&mut vault))[1], ["a/Link.typ"]);

    // As many editors save.
    for text in ["= Three", "= Four"] {
        let beside = elsewhere.path().join("beside");
        write(&beside, text);
        fs::rename(&beside, &real).unwrap();
        assert_eq!(told(sweep(&mut vault))[1], ["a/Link.typ"]);
    }
}

#[test]
fn a_folder_that_may_be_read_again_is() {
    use std::os::unix::fs::PermissionsExt as _;
    let (root, _, mut vault) = vault_in(&["a/One.typ", "a/b/Two.typ"]);
    let a = root.path().join("a");
    let allow = |mode| fs::set_permissions(&a, fs::Permissions::from_mode(mode)).unwrap();
    allow(0);
    if fs::read_dir(&a).is_ok() {
        return; // Run by root, whom nothing is refused.
    }
    assert_eq!(sweep(&mut vault), None);
    assert_eq!(vault.unreadable().len(), 1);
    // Something else changing does not make it readable.
    write(&root.path().join("Three.typ"), "");
    sweep(&mut vault);
    assert_eq!(vault.unreadable().len(), 1);

    allow(0o755);
    write(&a.join("Four.typ"), "");

    assert_eq!(told(sweep(&mut vault))[0], ["a/Four.typ"]);
    assert_eq!(vault.unreadable(), []);
}

fn paths(tree: &TreeNode) -> Vec<String> {
    let inside = tree.children.iter().flat_map(paths);
    let own = format!("{:?} {}", tree.kind, tree.path);
    std::iter::once(own).chain(inside).collect()
}

/// Numbers that look random, and are the same each time.
struct Dice(u64);

impl Dice {
    fn roll(&mut self, sides: usize) -> usize {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        usize::try_from(self.0 % sides as u64).unwrap()
    }

    /// A path of up to three folders, of few enough names to meet others.
    fn path(&mut self) -> String {
        let deep = self.roll(3) + 1;
        let names: Vec<_> = (0..deep)
            .map(|_| ["a", "b", "c", "d"][self.roll(4)])
            .collect();
        names.join("/")
    }
}

/// Changes something in the vault at `root` as another program would.
fn change(root: &Path, elsewhere: &Path, dice: &mut Dice) {
    let at = root.join(dice.path());
    let file = |dice: &mut Dice| ["One.typ", "Two.typ", "data.txt", "b"][dice.roll(4)];
    // What cannot be done does not matter.
    let _: Result<(), std::io::Error> = match dice.roll(10) {
        0 | 1 => fs::create_dir_all(&at),
        2..=4 => fs::write(at.join(file(dice)), format!("= {}", dice.roll(1000))),
        5 => fs::rename(&at, root.join(dice.path())),
        6 => fs::remove_dir_all(&at),
        7 => fs::remove_file(at.join(file(dice))),
        8 => symlink(elsewhere.join(["x", "y", "x/One.typ"][dice.roll(3)]), &at),
        _ => fs::write(
            elsewhere.join(["x", "y"][dice.roll(2)]).join(file(dice)),
            format!("= {}", dice.roll(1000)),
        ),
    };
}

#[test]
fn sweeps_of_what_changed_keep_the_vault_as_it_would_open() {
    for seed in 1..=60_u64 {
        let mut dice = Dice(seed.wrapping_mul(0x9e37_79b9_7f4a_7c15));
        let (root, elsewhere) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
        for folder in ["x", "y/z"] {
            fs::create_dir_all(elsewhere.path().join(folder)).unwrap();
        }
        for _ in 0..30 {
            change(root.path(), elsewhere.path(), &mut dice);
        }
        let mut vault = block_on(Vault::open(Listed::new(root.path()))).unwrap();
        for round in 0..12 {
            for _ in 0..=dice.roll(6) {
                change(root.path(), elsewhere.path(), &mut dice);
            }
            // More happens while it looks, in Rocky too.
            for _ in 0..dice.roll(4) {
                let _ = block_on(vault.sweep_step()).unwrap();
                if dice.roll(2) == 0 {
                    change(root.path(), elsewhere.path(), &mut dice);
                } else {
                    let note = path(&format!("{}/One.typ", dice.path()));
                    let _ = block_on(vault.write_note(&note, "= Rocky"));
                }
            }
            // The one under way, and one of all that happened since it began.
            sweep(&mut vault);
            sweep(&mut vault);

            let fresh = block_on(Vault::open(FolderStorage::new(root.path()).unwrap())).unwrap();
            let at = format!("seed {seed}, round {round}");
            assert_eq!(paths(&vault.tree()), paths(&fresh.tree()), "{at}");
            assert_eq!(vault.tree(), fresh.tree(), "{at}");
            for note in fresh.list_notes() {
                let headings = fresh.note_headings(&note.path);
                assert_eq!(
                    vault.note_headings(&note.path),
                    headings,
                    "{at}, {}",
                    note.path
                );
            }
        }
        assert_eq!(
            vault.pause_after(Duration::ZERO, false),
            Duration::from_millis(250),
            "it was watched all along"
        );
    }
}

//! What a sweep costs: `rescan` reads only the files whose version changed,
//! and still sees every change that matters. Runs natively and on wasm32.

mod support;

use std::cell::{Cell, RefCell};
use std::collections::{BTreeMap, BTreeSet};
use std::rc::Rc;

use rocky_core::{
    DirEntry, Error, FileVersion, IndexDelta, MemoryStorage, NodeKind, Result, Stat, Storage,
    Unreadable, Vault, VaultPath,
};
use support::async_test;

fn path(path: &str) -> VaultPath {
    VaultPath::new(path).unwrap()
}

/// Memory storage with file versions, that records which files are read.
#[derive(Clone)]
struct Versioned {
    files: MemoryStorage,
    clock: Rc<Cell<u64>>,
    modified: Rc<RefCell<BTreeMap<VaultPath, u64>>>,
    settled: Rc<Cell<bool>>,
    offline: Rc<Cell<bool>>,
    /// The files and folders that may not be read.
    locked: Rc<RefCell<BTreeSet<VaultPath>>>,
    reads: Rc<RefCell<Vec<String>>>,
}

impl Versioned {
    fn new(files: &[(&str, &str)]) -> Self {
        Self {
            files: MemoryStorage::with_files(
                files.iter().map(|(path, text)| (*path, text.as_bytes())),
            ),
            clock: Rc::new(Cell::new(1)),
            modified: Rc::default(),
            settled: Rc::new(Cell::new(true)),
            offline: Rc::default(),
            locked: Rc::default(),
            reads: Rc::default(),
        }
    }

    fn check(&self, path: &VaultPath) -> Result<()> {
        if self.locked.borrow().contains(path) {
            return Err(Error::Storage(format!("\"{path}\": Permission denied")));
        }
        Ok(())
    }

    fn lock(&self, paths: &[&str]) {
        *self.locked.borrow_mut() = paths.iter().map(|locked| path(locked)).collect();
    }

    /// The vault files read since the last call, in order.
    fn reads(&self) -> Vec<String> {
        let mut reads = self.reads.take();
        reads.retain(|path| !path.starts_with(".rocky"));
        reads.sort();
        reads
    }
}

impl Storage for Versioned {
    async fn read(&self, path: &VaultPath) -> Result<Option<Vec<u8>>> {
        self.reads.borrow_mut().push(path.to_string());
        self.check(path)?;
        self.files.read(path).await
    }

    async fn write(&self, path: &VaultPath, bytes: &[u8]) -> Result<()> {
        self.clock.set(self.clock.get() + 1);
        self.modified
            .borrow_mut()
            .insert(path.clone(), self.clock.get());
        self.files.write(path, bytes).await
    }

    async fn create_folder(&self, path: &VaultPath) -> Result<()> {
        self.files.create_folder(path).await
    }

    async fn delete(&self, path: &VaultPath) -> Result<()> {
        self.files.delete(path).await
    }

    async fn list(&self, folder: &VaultPath) -> Result<Vec<DirEntry>> {
        if self.offline.get() {
            return Err(Error::Storage("offline".to_owned()));
        }
        self.check(folder)?;
        let mut entries = self.files.list(folder).await?;
        for entry in &mut entries {
            let path = folder.join(&entry.name)?;
            let size = self.files.stat(&path).await?.map_or(0, |stat| stat.size);
            entry.version = Some(FileVersion {
                size,
                modified: self.modified.borrow().get(&path).copied().unwrap_or(0),
                changed: 0,
                settled: self.settled.get(),
            });
        }
        Ok(entries)
    }

    async fn stat(&self, path: &VaultPath) -> Result<Option<Stat>> {
        self.files.stat(path).await
    }
}

fn changed(paths: &[&str]) -> Option<IndexDelta> {
    Some(IndexDelta {
        changed: paths.iter().map(|changed| path(changed)).collect(),
        ..IndexDelta::default()
    })
}

async_test! {
    // Until a type's first text is kept, its files are not read by a sweep, so
    // the index does not know what the text would be of.
    async fn text_extracted_from_a_file_changed_since_waits_for_the_sweep() {
        let storage = Versioned::new(&[("Paper.pdf", "one")]);
        let mut vault = Vault::open(storage.clone()).await.unwrap();
        let hash = vault.content_hash(&path("Paper.pdf")).await.unwrap().unwrap();
        storage.write(&path("Paper.pdf"), b"two").await.unwrap();

        vault.set_text(&path("Paper.pdf"), vec!["old words".into()], &hash).await.unwrap();

        assert!(vault.search("old words").await.unwrap().is_empty());
        assert_eq!(vault.rescan().await.unwrap(), changed(&["Paper.pdf"]));
        assert_eq!(vault.pending_text("pdf"), [path("Paper.pdf")]);
    }

    async fn opening_reads_the_notes_and_no_other_files() {
        let storage = Versioned::new(&[("Ideas.typ", "= Ideas"), ("Film.mp4", "huge")]);
        let _vault = Vault::open(storage.clone()).await.unwrap();
        assert_eq!(storage.reads(), ["Ideas.typ"]);
    }

    async fn a_sweep_reads_only_what_changed() {
        let storage = Versioned::new(&[("A.typ", "a"), ("B.typ", "b"), ("c.png", "c")]);
        let mut vault = Vault::open(storage.clone()).await.unwrap();
        storage.reads();

        assert_eq!(vault.rescan().await.unwrap(), None);
        assert!(storage.reads().is_empty());

        storage.write(&path("B.typ"), b"#link(\"A\")[a]").await.unwrap();
        assert_eq!(vault.rescan().await.unwrap(), changed(&["B.typ"]));
        assert_eq!(storage.reads(), ["B.typ"]);
        assert_eq!(vault.backlinks(&path("A.typ")).await.unwrap(), [path("B.typ")]);
    }

    // A file Rocky never read has no content to compare: its version decides.
    async fn an_edited_file_is_reported_without_being_read() {
        let storage = Versioned::new(&[("photo.png", "old")]);
        let mut vault = Vault::open(storage.clone()).await.unwrap();

        storage.write(&path("photo.png"), b"new").await.unwrap();

        assert_eq!(vault.rescan().await.unwrap(), changed(&["photo.png"]));
        assert_eq!(vault.rescan().await.unwrap(), None);
        assert!(storage.reads().is_empty());
    }

    // Two writes within one tick of the storage's clock look the same, so a
    // file that has just changed is compared by content until it settles.
    async fn a_file_that_just_changed_is_compared_by_content() {
        let storage = Versioned::new(&[("A.typ", "one"), ("photo.png", "one")]);
        storage.settled.set(false);
        let mut vault = Vault::open(storage.clone()).await.unwrap();

        storage.files.write(&path("A.typ"), b"two").await.unwrap();
        storage.files.write(&path("photo.png"), b"two").await.unwrap();
        assert_eq!(vault.rescan().await.unwrap(), changed(&["A.typ", "photo.png"]));

        storage.settled.set(true);
        storage.reads();
        assert_eq!(vault.rescan().await.unwrap(), None);
        assert_eq!(storage.reads(), ["A.typ", "photo.png"]);
        assert_eq!(vault.rescan().await.unwrap(), None);
        assert!(storage.reads().is_empty());
    }

    // Renaming by copying gives the file a new modification time.
    async fn rockys_own_moves_and_writes_of_files_are_not_external_changes() {
        let storage = Versioned::new(&[("photo.png", "p"), ("a.txt", "a"), ("Work/B.typ", "b")]);
        let mut vault = Vault::open(storage.clone()).await.unwrap();

        vault.move_to(&path("photo.png"), &path("Work")).await.unwrap();
        vault.write_file(&path("a.txt"), b"b").await.unwrap();
        vault.create_file(&VaultPath::ROOT, "new.txt", b"n").await.unwrap();

        assert_eq!(vault.rescan().await.unwrap(), None);
        storage.write(&path("Work/photo.png"), b"q").await.unwrap();
        assert_eq!(vault.rescan().await.unwrap(), changed(&["Work/photo.png"]));
    }

    async fn a_failed_sweep_keeps_the_index_and_loses_no_change() {
        let storage = Versioned::new(&[("A.typ", "a")]);
        let mut vault = Vault::open(storage.clone()).await.unwrap();
        storage.write(&path("A.typ"), b"b").await.unwrap();

        storage.offline.set(true);
        assert!(vault.rescan().await.is_err());
        assert_eq!(vault.tree().children.len(), 1);

        storage.offline.set(false);
        assert_eq!(vault.rescan().await.unwrap(), changed(&["A.typ"]));
    }

    // As what a container made for itself in a project.
    async fn what_may_not_be_read_does_not_keep_the_rest_from_opening() {
        let files = [
            ("Ideas.typ", "= Ideas"),
            ("Secret.typ", "#link(\"Ideas\")[i] words"),
            ("app/data/base.db", ""),
            ("app/main.js", ""),
        ];
        let storage = Versioned::new(&files);
        storage.lock(&["Secret.typ", "app/data"]);
        let unreadable = |path: &str| Unreadable {
            path: VaultPath::new(path).unwrap(),
            reason: "Permission denied".to_owned(),
        };

        let listed = Vault::open_listed(storage.clone()).await.unwrap();
        assert_eq!(listed.unreadable(), [unreadable("app/data")]);
        let mut vault = Vault::open(storage.clone()).await.unwrap();

        assert_eq!(vault.unreadable(), [unreadable("Secret.typ"), unreadable("app/data")]);
        assert_eq!(vault.kind(&path("app/main.js")), Some(NodeKind::File));
        assert_eq!(vault.kind(&path("app/data")), Some(NodeKind::Folder));
        assert!(vault.read_note(&path("Secret.typ")).await.is_err());
        assert!(vault.search("words").await.unwrap().is_empty());
        assert_eq!(vault.rescan().await.unwrap(), None);

        storage.lock(&[]);
        let delta = vault.rescan().await.unwrap().unwrap();
        assert_eq!(delta.added, [path("app/data/base.db")]);
        assert_eq!(delta.changed, [path("Secret.typ")]);
        assert_eq!(vault.backlinks(&path("Ideas.typ")).await.unwrap(), [path("Secret.typ")]);
        assert!(vault.unreadable().is_empty());
    }

    // Its files are still there, and tabs show them.
    async fn what_can_no_longer_be_read_stays_as_it_was() {
        let files = [("Ideas.typ", ""), ("Home.typ", "#link(\"Ideas\")[i]"), ("app/main.js", "")];
        let storage = Versioned::new(&files);
        let mut vault = Vault::open(storage.clone()).await.unwrap();

        storage.write(&path("Home.typ"), b"new").await.unwrap();
        storage.lock(&["Home.typ", "app"]);
        assert_eq!(vault.rescan().await.unwrap(), None);
        assert_eq!(vault.unreadable().len(), 2);
        assert_eq!(vault.kind(&path("app/main.js")), Some(NodeKind::File));
        assert_eq!(vault.backlinks(&path("Ideas.typ")).await.unwrap(), [path("Home.typ")]);

        storage.lock(&[]);
        assert_eq!(vault.rescan().await.unwrap(), changed(&["Home.typ"]));
        assert!(vault.unreadable().is_empty());
    }

    async fn a_folder_with_a_note_that_may_not_be_read_can_be_renamed() {
        let storage = Versioned::new(&[("Work/secret.typ", ""), ("Work/Ideas.typ", "")]);
        // This storage reads what it moves, unlike a folder on the device.
        storage.lock(&["Archive/secret.typ"]);
        let mut vault = Vault::open(storage.clone()).await.unwrap();

        assert_eq!(vault.rename(&path("Work"), "Archive").await, Ok(path("Archive")));

        assert_eq!(vault.rescan().await.unwrap(), None);
        assert_eq!(vault.unreadable()[0].path, path("Archive/secret.typ"));
    }

    async fn backlinks_and_a_rename_preview_read_only_the_notes_to_rewrite() {
        let storage = Versioned::new(&[
            ("Ideas.typ", ""),
            ("Links.typ", "#link(\"Ideas\")[i]"),
            ("Other.typ", "#link(\"Links\")[l]"),
        ]);
        let vault = Vault::open(storage.clone()).await.unwrap();
        storage.reads();

        assert_eq!(vault.backlinks(&path("Ideas.typ")).await.unwrap(), [path("Links.typ")]);
        assert!(storage.reads().is_empty());

        let rewrites = vault.rename_rewrites(&path("Ideas.typ"), "Plans").await.unwrap();
        assert_eq!(rewrites.len(), 1);
        assert_eq!(rewrites[0].new_target, "Plans");
        assert_eq!(storage.reads(), ["Links.typ"]);
    }

    async fn a_restored_note_is_indexed_in_full() {
        let storage = Versioned::new(&[
            ("Ideas.typ", "/*---\naliases: [thoughts]\n---*/\n"),
            ("Home.typ", "#link(\"thoughts\")[t]"),
        ]);
        let mut vault = Vault::open(storage.clone()).await.unwrap();
        vault.trash(&path("Ideas.typ")).await.unwrap();
        assert!(vault.backlinks(&path("Ideas.typ")).await.unwrap().is_empty());

        let entry = vault.trashed().await.unwrap().remove(0);
        vault.restore(&entry.path).await.unwrap();

        assert_eq!(vault.backlinks(&path("Ideas.typ")).await.unwrap(), [path("Home.typ")]);
    }

    async fn notes_are_listed_with_their_titles_and_aliases() {
        let storage = Versioned::new(&[
            ("Ideas.typ", "/*---\ntitle: Big ideas\naliases: [thoughts]\n---*/\n"),
            ("Work/Work.typ", ""),
            ("photo.png", ""),
        ]);
        let vault = Vault::open(storage.clone()).await.unwrap();
        let notes = vault.list_notes();
        assert_eq!(notes.len(), 2);
        assert_eq!(notes[0].title.as_deref(), Some("Big ideas"));
        assert_eq!(notes[0].aliases, ["thoughts"]);
        assert_eq!((&notes[1].path, &notes[1].title), (&path("Work/Work.typ"), &None));
    }

    async fn the_text_of_many_files_is_all_kept() {
        let files: Vec<_> = (0..40).map(|n| (format!("{n}.pdf"), format!("%PDF {n}"))).collect();
        let files: Vec<_> = files.iter().map(|(p, t)| (p.as_str(), t.as_str())).collect();
        let storage = Versioned::new(&files);
        let mut vault = Vault::open(storage.clone()).await.unwrap();
        for file in vault.pending_text("pdf") {
            let hash = vault.content_hash(&file).await.unwrap().unwrap();
            vault.set_text(&file, vec![format!("words of {file}")], &hash).await.unwrap();
        }

        let reopened = Vault::open(storage).await.unwrap();
        assert!(reopened.pending_text("pdf").is_empty());
        assert_eq!(reopened.search("words of").await.unwrap().len(), 40);
    }

    async fn a_listed_vault_shows_its_files_and_reads_them_in_the_first_sweep() {
        let storage = Versioned::new(&[
            ("Work/Ideas.typ", "= Ideas"),
            ("Home.typ", "#link(\"Ideas\")[i]"),
            ("photo.png", ""),
        ]);
        let whole = Vault::open(storage.clone()).await.unwrap();
        storage.reads();

        let mut vault = Vault::open_listed(storage.clone()).await.unwrap();
        assert!(storage.reads().is_empty());
        assert_eq!(vault.tree(), whole.tree());
        assert_eq!(vault.read_note(&path("Work/Ideas.typ")).await.unwrap(), "= Ideas");
        storage.reads();

        assert_eq!(vault.rescan().await.unwrap(), None);
        assert_eq!(storage.reads(), ["Home.typ", "Work/Ideas.typ"]);
        assert_eq!(
            vault.backlinks(&path("Work/Ideas.typ")).await.unwrap(),
            [path("Home.typ")]
        );
        assert_eq!(vault.rescan().await.unwrap(), None);
        assert!(storage.reads().is_empty());
    }

    // Most of a vault of code is never read, only its version kept.
    async fn a_file_that_is_no_note_is_followed_from_the_first_sweep_on() {
        let storage = Versioned::new(&[("Home.typ", ""), ("app/a.js", "a"), ("app/b.js", "b")]);
        let mut vault = Vault::open_listed(storage.clone()).await.unwrap();
        assert!(!vault.is_indexed());

        assert_eq!(vault.rescan().await.unwrap(), None);
        assert!(vault.is_indexed());
        assert_eq!(storage.reads(), ["Home.typ"]);

        storage.write(&path("app/a.js"), b"new").await.unwrap();
        assert_eq!(vault.rescan().await.unwrap(), changed(&["app/a.js"]));
    }

    // What is open in the app was read before the index looked at it.
    async fn an_edit_between_reading_and_indexing_is_reported() {
        let storage = Versioned::new(&[("A.typ", "a"), ("B.typ", "b"), ("c.png", "c"), ("d.png", "d")]);
        let mut vault = Vault::open_listed(storage.clone()).await.unwrap();
        vault.read_note(&path("A.typ")).await.unwrap();
        vault.read_file(&path("B.typ")).await.unwrap();
        vault.read_file(&path("c.png")).await.unwrap();

        storage.write(&path("A.typ"), b"new").await.unwrap();
        vault.read_note(&path("A.typ")).await.unwrap();
        storage.write(&path("c.png"), b"new").await.unwrap();
        storage.write(&path("New.typ"), b"").await.unwrap();
        storage.delete(&path("d.png")).await.unwrap();

        let delta = vault.rescan().await.unwrap().unwrap();
        assert_eq!(delta.changed, [path("A.typ"), path("c.png")]);
        assert_eq!(delta.added, [path("New.typ")]);
        assert_eq!(delta.removed, [path("d.png")]);
    }

    async fn a_note_saved_before_the_first_sweep_keeps_its_new_text() {
        let storage = Versioned::new(&[("A.typ", "a"), ("B.typ", "b")]);
        let mut vault = Vault::open_listed(storage.clone()).await.unwrap();
        vault.read_note(&path("A.typ")).await.unwrap();
        vault.write_note(&path("A.typ"), "#link(\"B\")[b]").await.unwrap();

        assert_eq!(vault.rescan().await.unwrap(), None);
        assert_eq!(vault.backlinks(&path("B.typ")).await.unwrap(), [path("A.typ")]);
    }

    async fn the_first_sweep_tells_that_the_tree_got_clones() {
        let storage = Versioned::new(&[
            ("Ideas.typ", ""),
            ("Work/.rocky.json", r#"{"items":["/Ideas.typ"]}"#),
        ]);
        let mut vault = Vault::open_listed(storage.clone()).await.unwrap();
        let listed = vault.tree();

        assert_eq!(vault.rescan().await.unwrap(), Some(IndexDelta::default()));
        assert_ne!(vault.tree(), listed);
        assert_eq!(vault.rescan().await.unwrap(), None);
    }

    async fn the_first_sweep_tells_that_the_tree_got_icons() {
        let storage = Versioned::new(&[("Ideas.typ", "/*---\nicon: map\n---*/\n")]);
        let mut vault = Vault::open_listed(storage.clone()).await.unwrap();
        let listed = vault.tree_revision();
        assert_eq!(vault.tree().children[0].icon, None);

        assert_eq!(vault.rescan().await.unwrap(), Some(IndexDelta::default()));
        let changes = vault.tree_since(Some(&listed));
        assert_eq!(changes.whole.unwrap().children[0].icon.as_deref(), Some("map"));
        assert_eq!(vault.rescan().await.unwrap(), None);
    }
}

// The real filesystem: versions come from `stat`.
#[cfg(unix)]
#[test]
fn an_edit_that_keeps_size_and_modification_time_is_seen() {
    use std::fs::{self, File};
    use std::time::{Duration, SystemTime};

    use pollster::block_on;
    use rocky_core::FolderStorage;

    let folder = tempfile::tempdir().unwrap();
    let file = folder.path().join("Notes.typ");
    let old = SystemTime::now() - Duration::from_secs(3600);
    let write = |text: &str| {
        fs::write(&file, text).unwrap();
        let handle = File::options().write(true).open(&file).unwrap();
        handle.set_modified(old).unwrap();
    };
    write("= One");
    let storage = FolderStorage::new(folder.path()).unwrap();
    let mut vault = block_on(Vault::open(storage.clone())).unwrap();
    let version = || {
        block_on(storage.list(&VaultPath::ROOT)).unwrap()[0]
            .version
            .unwrap()
    };
    std::thread::sleep(Duration::from_millis(FileVersion::SETTLED_AFTER_MS + 100));
    assert!(version().settled);
    assert_eq!(block_on(vault.rescan()).unwrap(), None);

    write("= Two");

    assert!(!version().settled);
    assert_eq!(block_on(vault.rescan()).unwrap(), changed(&["Notes.typ"]));
}
